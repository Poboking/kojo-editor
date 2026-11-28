import { ERB_BODY_PRIMARY_EXTENSION } from '@kojo/plugin-api';

/**
 * Untitled 文档的唯一表示约定（ERB-first 批）。
 *
 * 逻辑路径 `__untitled__/<n>.erb` 只用于内存：不是磁盘路径、不得交给任何 IO。
 * Monaco URI 单独走 `inmemory://editor/untitled/<n>.erb`，永不与 `file:` 撞车。
 * 所有识别 / 命名都问本模块；消费方不得自己写 startsWith。
 */
const UNTITLED_PREFIX = '__untitled__/';

export const NEW_FILE_COMMAND = 'workbench.newFile';
export const OPEN_FILE_COMMAND = 'workbench.openFile';

function untitledSequence(path: string): number | null {
  const lower = path.toLowerCase();
  if (!lower.startsWith(UNTITLED_PREFIX) || !lower.endsWith(ERB_BODY_PRIMARY_EXTENSION)) return null;
  const raw = path.slice(UNTITLED_PREFIX.length, -ERB_BODY_PRIMARY_EXTENSION.length);
  if (!/^[1-9]\d*$/.test(raw)) return null;
  const sequence = Number(raw);
  return Number.isSafeInteger(sequence) ? sequence : null;
}

export function isUntitledPath(path: string): boolean {
  return untitledSequence(path) !== null;
}

export function untitledPathFor(sequence: number): string {
  if (!Number.isSafeInteger(sequence) || sequence < 1) throw new Error('Untitled 序号必须为正整数');
  return `${UNTITLED_PREFIX}${sequence}${ERB_BODY_PRIMARY_EXTENSION}`;
}

/** 会话内单调分配，跳过已打开 / 已恢复关闭的序号；不复用已 dispose 的编号。 */
export function nextUntitledPath(usedPaths: Iterable<string>): string {
  const used = new Set<number>();
  for (const path of usedPaths) {
    const sequence = untitledSequence(path);
    if (sequence !== null) used.add(sequence);
  }
  let sequence = 1;
  while (used.has(sequence)) sequence += 1;
  return untitledPathFor(sequence);
}

export function untitledUriString(path: string): string {
  const sequence = untitledSequence(path);
  if (sequence === null) throw new Error(`不是 Untitled 文档：${path}`);
  return `inmemory://editor/untitled/${sequence}${ERB_BODY_PRIMARY_EXTENSION}`;
}

export function untitledDisplayName(path: string): string {
  const sequence = untitledSequence(path);
  return sequence === null ? path : `Untitled-${sequence}${ERB_BODY_PRIMARY_EXTENSION}`;
}
