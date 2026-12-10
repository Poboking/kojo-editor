/**
 * 普通文件夹的「允许编辑此文件夹」授权（EDW-P0-AUTH，2026-12-01）。
 *
 * ## 修的是哪两条死胡同
 *
 * 1. **独立文件**（Ctrl+O / 拖入单文件 / 欢迎页最近文件）只按父目录建**普通文件夹会话**
 *    （`openFileByParentFolder` → `openFolderSession({folderOnly})`），那条会话刻意不交付
 *    写允许域 ⇒ 文件进得来、永远存不了；
 * 2. 只读态点状态栏徽章（`requestReauth`）时，文件夹会话原来只回一句「不会自动授予写权限」，
 *    没有下文——作者被卡在"要改自己的笔记却没有任何入口"。
 *
 * 这一格把两者接上：**授权走 App 内确认框**（2026-12-11 去原生弹窗批：宿主 `describe_*`
 * 校验落点并交回逐字路径 → 作者点「允许写入」→ `confirm_*` 复查并登记），授权落地后把
 * **这一个文件夹**装进内核 io 的写根，保存链路当场通。
 *
 * ## 为什么还要一层"哪三类落点不许授权"
 *
 * 同一颗按钮在东家那里能点，在游戏目录里点一下就是把**整段游戏目录（含存档）**变可写——
 * 那会直接推翻铁律 5。所以授权前先核：
 * - **游戏根**（最近打开过的游戏项目）：落点与它重叠（在里面 / 是它的上级）⇒ 拒绝。
 *   只有真正打开游戏项目、按「写权限」逐项批准才是改游戏文件的合法路径；
 * - **编辑器自己的数据目录**（未保存快照 / 备份 / 工作区都在这里）：本来就只由编辑器写，
 *   不需要再授权一次，也不接受；
 * - **当前工作区的附加根**：它随工作区一起只读浏览；逐根授权是另一张卡（EDW-WS-MODEL）
 *   的事，这里不偷偷替它开。
 *
 * 判据是纯函数、零 React、零桥：单测拿假 confirm / 假 register 就能把四条出路（放行 / 取消 /
 * 拒绝 / 越权）全钉住，真壳那条只验"对话框真的弹了、点了是之后真能存"。
 */

import { errorText, isPathUnder } from '@kojo/plugin-api';

/** 授权前要核的事实（全部由调用方现取，本模块不读内核、不读盘） */
export interface FolderWriteFacts {
  /** 目标文件夹（普通文件夹会话的根） */
  readonly dir: string;
  /** 本机已知的游戏根（欢迎页「最近」那一份：内核只把真正认领成功的游戏目录记进去） */
  readonly gameRoots: readonly string[];
  /** 当前会话的附加根（`extraRoots`） */
  readonly extraRoots: readonly string[];
  /** 编辑器自己的数据目录（内核 `io.appDataDir()`）；取不到传 null ⇒ 这一条不参与判定 */
  readonly appDataDir: string | null;
}

export interface FolderWriteRefusal {
  readonly reason: string;
}

/** 路径的最后一段（只用于把话说得像人话；判等一律走 isPathUnder） */
function tailOf(p: string): string {
  const m = /[^\\/]+$/.exec(p.replace(/[\\/]+$/, ''));
  return m?.[0] ?? p;
}

/**
 * 这个落点能不能授权（null = 可以）。三类重叠全部拒绝，**重叠按双向算**：
 * 落点在游戏目录里 ⇒ 给游戏目录子树开写；落点是游戏目录的上级 ⇒ 一次点击把整段游戏也开成
 * 可写。两个方向都是同一个洞，只是入口不同。
 */
export function folderWriteRefusal(facts: FolderWriteFacts): FolderWriteRefusal | null {
  for (const root of facts.gameRoots) {
    if (root === '' || facts.dir === '') continue;
    if (isPathUnder(root, facts.dir) || isPathUnder(facts.dir, root)) {
      return {
        reason:
          `「${tailOf(facts.dir)}」和游戏目录「${tailOf(root)}」重叠：游戏目录整体只读（存档也在里面），` +
          '编辑器不会把它或它的上级目录开成可写。要改游戏里的文件，请先打开游戏项目，再按「写权限」逐项批准。',
      };
    }
  }
  const appData = facts.appDataDir;
  if (appData !== null && appData !== '' && facts.dir !== '') {
    if (isPathUnder(appData, facts.dir) || isPathUnder(facts.dir, appData)) {
      return {
        reason:
          '这是编辑器自己的数据目录（未保存快照与备份都住在那里）：它本来就只能由编辑器写，' +
          '不需要也不接受再授权一次。',
      };
    }
  }
  for (const root of facts.extraRoots) {
    if (root === '' || facts.dir === '') continue;
    if (isPathUnder(root, facts.dir) || isPathUnder(facts.dir, root)) {
      return {
        reason:
          `「${tailOf(facts.dir)}」和当前工作区的附加文件夹「${tailOf(root)}」重叠：` +
          '附加文件夹随工作区一起只读浏览，要写它请把它单独作为文件夹打开后再授权。',
      };
    }
  }
  return null;
}

/** 一次授权的结论（`blocked` = 越权落点，一次对话框都不弹；`refused` = 弹了但没成） */
export type FolderWriteGrant = 'granted' | 'cancelled' | 'blocked' | 'failed';

export interface GrantFolderWriteDeps {
  readonly dir: string;
  /** 现取三类重叠事实（数据目录要问内核，因此是异步） */
  readonly facts: () => Promise<FolderWriteFacts>;
  /** App 内确认框（`describe_write_domain` + 确认 + `confirm_write_domain`）；`false` = 作者取消 */
  readonly confirm: (dir: string) => Promise<boolean>;
  /** 宿主登记为准入根（`register_write_domain`）：只有上一步为 true 才会走到这里 */
  readonly register: (dir: string) => Promise<void>;
  /** 把写根装进内核 io（`setWritableRoots`）——TS 那半边闸，缺它保存仍被拒 */
  readonly armWritableRoots: (roots: readonly string[]) => void;
  /** 宿主可写态（App 的 `setWritable`）：状态栏徽章、保存按钮都吃这一份 */
  readonly setWritable: (writable: boolean) => void;
  readonly notify: (notice: { readonly kind: 'info' | 'error'; readonly message: string }) => void;
}

/**
 * 走一次「允许编辑此文件夹」：核落点 → App 内确认 → 宿主登记 → 装写根 → 翻可写态。
 *
 * 取消**不出声**（对话框本身就是这一问的回答，再补一条通知只是噪音）；
 * 越权与失败都出声，且都不改任何状态（fail-closed：没成就照旧只读）。
 */
export async function grantFolderWrite(deps: GrantFolderWriteDeps): Promise<FolderWriteGrant> {
  let facts: FolderWriteFacts;
  try {
    facts = await deps.facts();
  } catch (e: unknown) {
    deps.notify({ kind: 'error', message: `授权前核对文件夹失败：${errorText(e)}` });
    return 'failed';
  }
  const refusal = folderWriteRefusal({ ...facts, dir: deps.dir });
  if (refusal !== null) {
    deps.notify({ kind: 'info', message: refusal.reason });
    return 'blocked';
  }

  let allowed: boolean;
  try {
    allowed = await deps.confirm(deps.dir);
  } catch (e: unknown) {
    // 确认框起不来（宿主 describe 拒了落点 / 确认调用失败）：这一趟没交付成功，如实说
    deps.notify({ kind: 'error', message: `没能打开写入确认框：${errorText(e)}` });
    return 'failed';
  }
  if (!allowed) return 'cancelled';

  try {
    await deps.register(deps.dir);
  } catch (e: unknown) {
    deps.notify({
      kind: 'error',
      message: `「${tailOf(deps.dir)}」还没交给编辑器写入：${errorText(e)}`,
    });
    return 'failed';
  }

  try {
    deps.armWritableRoots([deps.dir]);
  } catch (e: unknown) {
    // 宿主登记成功但本地写根装不上（宿缺这条接口）：不翻可写态，照旧只读并如实说
    deps.notify({ kind: 'error', message: `写权限已确认，但编辑器没能启用它：${errorText(e)}` });
    return 'failed';
  }
  deps.setWritable(true);
  deps.notify({
    kind: 'info',
    message: `已允许编辑器写入「${tailOf(deps.dir)}」：这个文件夹里的文件现在可以直接保存了。`,
  });
  return 'granted';
}
