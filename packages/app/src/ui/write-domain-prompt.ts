/**
 * 「允许编辑器写入这个文件夹」的 App 内确认编排（2026-12-11 去原生弹窗批）。
 *
 * 三段：宿主 `describe_*` 校验落点并把要逐字给作者看的路径 / 后果交回来 → App 自己的确认框
 * （`askConfirm`）→ 作者点「允许写入」后 `confirm_*` **再校验一遍并登记**。
 *
 * 原先这条链的两端都住在宿主的一条命令里（`rfd::AsyncMessageDialog` + 登记），框不可描边，
 * 与编辑器两张皮。现在框搬进渲染进程；宿主侧的落点闸（存在 / 非整卷根 / 非 UNC /
 * 非受保护目录）在 describe 与 confirm 各跑一次，失败即整趟拒绝（fail-closed）。
 *
 * 本文件只做编排：不复制任何判据、不读盘、不 import 内核。
 */

import { invoke } from '../bridge/invoke';
import { askConfirm } from './app-confirm';

/** `describe_write_domain` / `describe_extra_root` 的返回（Rust `WriteDomainPromptDto`） */
export interface WriteDomainPrompt {
  /** 给人看的落点（已剥掉 `\\?\` 判定前缀） */
  readonly path: string;
  /** 后果说明（确认后能写什么、什么仍只读） */
  readonly description: string;
}

export type WriteDomainGrantKind = 'write' | 'extra';

export interface AskWriteDomainOptions {
  /** `write` = 项目根（普通文件夹 / 最近项目）；`extra` = 工作区附加根升可写 */
  readonly kind?: WriteDomainGrantKind;
  /** `kind='extra'` 时随命令带给宿主：与这些根重叠即拒（游戏目录 / 口上域 / 存档） */
  readonly forbidRoots?: readonly string[];
  readonly title?: string;
  readonly confirmLabel?: string;
}

/**
 * 弹一次 App 内确认；`true` = 已确认且宿主登记成功，`false` = 作者取消。
 * 宿主拒了落点 / 登记失败会**抛错**（调用方照旧折成"这一趟没成"，不假装可写）。
 */
export async function askWriteDomainGrant(
  root: string,
  options: AskWriteDomainOptions = {},
): Promise<boolean> {
  const kind: WriteDomainGrantKind = options.kind ?? 'write';
  const forbid = [...(options.forbidRoots ?? [])];
  const prompt =
    kind === 'extra'
      ? await invoke<WriteDomainPrompt>('describe_extra_root', { root, forbidRoots: forbid })
      : await invoke<WriteDomainPrompt>('describe_write_domain', { root });
  const accepted = await askConfirm({
    title: options.title ?? '允许编辑器写入这个文件夹？',
    message: prompt.path,
    detail: prompt.description,
    confirmLabel: options.confirmLabel ?? '允许写入',
    cancelLabel: '取消',
  });
  if (!accepted) return false;
  if (kind === 'extra') {
    await invoke<null>('confirm_extra_root', { root, forbidRoots: forbid });
  } else {
    await invoke<null>('confirm_write_domain', { root });
  }
  return true;
}
