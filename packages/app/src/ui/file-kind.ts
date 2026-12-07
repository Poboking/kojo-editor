/**
 * 文件类型与行区间的**零 Monaco 纯判定**（可单测；从已删除的升糖预览模块里留下与语言无关的那半）。
 *
 * `isErbLike` 的判据仍只有一份：`@kojo/plugin-api/erb-ext`（FT-2 收口，2026-10-14）。
 * 本模块只做转发，别处不许再抄扩展名清单——口径含 `.ERH`（引擎预载白名单认它）。
 */

import { isErbDialectPath } from '@kojo/plugin-api';

/** 是否 ERB 方言正文文件（`.ERB` / `.ERH` …；大小写不敏感）。 */
export function isErbLike(path: string): boolean {
  return isErbDialectPath(path);
}

/**
 * 区间归一（夹到 [1, maxLine]，并保证 from ≤ to）。
 *
 * 越界输入来自"算出的行号与用户刚编辑过的文档之间"的竞态——夹取而非报错，
 * 保证显示层不因陈旧行号而崩。
 */
export function clampRange(
  fromLine: number,
  toLine: number,
  maxLine: number,
): { fromLine: number; toLine: number } {
  const m = Math.max(1, maxLine);
  const from = Math.min(Math.max(1, Math.trunc(fromLine) || 1), m);
  const to = Math.min(Math.max(from, Math.trunc(toLine) || from), m);
  return { fromLine: from, toLine: to };
}
