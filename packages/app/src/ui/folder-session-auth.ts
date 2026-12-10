/**
 * 普通文件夹会话的授权编排（EDW-P0-AUTH，2026-12-01）。
 *
 * **为什么单独成文件、并且只在点下「授权」那一刻才 `import()`**：`use-project-session` 在
 * 开机静态图里，PS-10 的体积闸（≤3602KB）是按静态闭包算的——把这一簇编排（连同
 * `folder-write-auth` 与标签色轨门铃）挂进去，闸当场红。而它只在作者真去授权的那一拍
 * 用得上，懒加载零损失（同一手法见 App 的懒面板）。
 *
 * 这里只做"把宿主与内核凑成一次授权"：判定（三类越权红线）与四条出路在
 * `folder-write-auth.ts`，本文件不复制任何判据。
 */

import type { Kernel } from '@kojo/kernel';
import { invoke } from '../bridge/invoke';
import { grantFolderWrite, type FolderWriteGrant } from './folder-write-auth';
import { askWriteDomainGrant } from './write-domain-prompt';

export interface FolderSessionAuthDeps {
  readonly kernel: Kernel;
  /** 普通文件夹会话的根 */
  readonly dir: string;
  readonly extraRoots: readonly string[];
  readonly setWritable: (writable: boolean) => void;
  readonly notify: (notice: { readonly kind: 'info' | 'error'; readonly message: string }) => void;
}

/** 本文件是「普通文件夹授权」的唯一漏斗：同一根在途时，第二趟直接并回第一趟。 */
const IN_FLIGHT = new Map<string, Promise<FolderWriteGrant>>();

/** 只用于认同一个根：去掉尾部分隔符（大小写不折——拼错大小写是另一个落点，让用户再看一眼） */
function inFlightKey(dir: string): string {
  return dir.replace(/[\\/]+$/, '');
}

/**
 * 走一次「允许编辑此文件夹」；成功时摇一声可写性门铃（编辑器 readOnly 与标签色轨吃它）。
 *
 * **在途闸**（2026-12-10 真壳实拍）：连点状态栏徽章、或徽章与「去授权」通知同拍按下，
 * 会各走一趟 `grantFolderWrite` ⇒ 两枚一模一样的确认框叠着弹（要连点两次「允许写入」）。
 * 授权是单向副作用动作：同一个根在途时第二趟并回第一趟，不排队、不重弹、不补通知。
 *
 * 闸只罩住「弹框 → 登记 → 装写根」这一段（`grantFolderWrite` 全程）：
 * 门铃在闸外，谁看见 `granted` 谁摇——门铃本身幂等（只是让编辑器重算一次可编辑态）。
 */
export async function authorizeFolderSession(deps: FolderSessionAuthDeps): Promise<void> {
  const key = inFlightKey(deps.dir);
  const result = await oncePerDir(key, () => runGrant(deps));
  // 活动文件没变、可写性变了：不摇这声门铃，作者会处在"存得下、打不了字"的怪态
  if (result === 'granted') {
    const mod = await import('./editor-editability');
    mod.notifyEditabilityChange();
  }
}

/** 把宿主与内核凑成一次 `grantFolderWrite`（判定与四条出路全在 `folder-write-auth.ts`） */
function runGrant(deps: FolderSessionAuthDeps): Promise<FolderWriteGrant> {
  const { kernel } = deps;
  return grantFolderWrite({
    dir: deps.dir,
    facts: async () => ({
      dir: deps.dir,
      // 游戏根现取「最近打开过的游戏项目」——它们是内核真正认领成功过的游戏目录；
      // 取不到（存储读失败）就让整趟失败，不拿空表冒充"没有游戏根"
      gameRoots: (await kernel.project.recent()).map((r) => r.rootDir),
      extraRoots: deps.extraRoots,
      // 数据目录问不出 ⇒ 那一条不参与判定（只用于"拒绝授权自己的数据目录"这一句）
      appDataDir: await kernel.io.appDataDir().catch(() => null),
    }),
    confirm: (root) => askWriteDomainGrant(root),
    register: (root) => invoke<null>('register_write_domain', { root }).then(() => undefined),
    armWritableRoots: (roots) => {
      if (typeof kernel.setSessionWriteRoots !== 'function') {
        throw new Error('当前宿主没有给文件夹开写的入口');
      }
      kernel.setSessionWriteRoots([...roots]);
    },
    setWritable: deps.setWritable,
    notify: deps.notify,
  });
}

/** 同一 key 在途时复用同一趟；`finally` 里撤闸（失败也撤，下一趟还能再试） */
function oncePerDir(
  key: string,
  run: () => Promise<FolderWriteGrant>,
): Promise<FolderWriteGrant> {
  const running = IN_FLIGHT.get(key);
  if (running !== undefined) return running;
  const p = run().finally(() => {
    IN_FLIGHT.delete(key);
  });
  IN_FLIGHT.set(key, p);
  return p;
}
