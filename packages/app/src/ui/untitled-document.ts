import { ERB_BODY_PRIMARY_EXTENSION } from '@kojo/plugin-api';

// Untitled 逻辑路径只在内存；Monaco URI 与真实 file: 分离。
const UNTITLED_PREFIX = '__untitled__/';
const allocatedSequences = new Set<number>();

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

/** 模型 URI 在另存为后仍保留，逻辑路径迁走也必须永久占住这一枚序号。 */
export function reserveUntitledPath(path: string): void {
  const sequence = untitledSequence(path);
  if (sequence !== null) allocatedSequences.add(sequence);
}

/** 会话内单调分配，跳过已打开 / 已恢复关闭 / 已迁成真实文件的序号。 */
export function nextUntitledPath(usedPaths: Iterable<string>): string {
  for (const path of usedPaths) reserveUntitledPath(path);
  let sequence = 1;
  while (allocatedSequences.has(sequence)) sequence += 1;
  reserveUntitledPath(untitledPathFor(sequence));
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
