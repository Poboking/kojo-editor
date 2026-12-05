/**
 * 全角空格（`U+3000`）与"含全角空格的行"判据。
 *
 * 这两个导出原住在 kojo1 的 `sugar.ts` 里（v1 格式化器与预览面板并用）；kojo1 退场后
 * 判据本身与语言无关——ERB 的格式化、保存前规范化、问题面板都还在问同一个问题，
 * 所以搬到这里继续供数。字符值仍是契约层唯一出处。
 */

/** 全角空格（`U+3000`） */
export const FULLWIDTH_SPACE = '\u3000';

/**
 * 含全角空格（`U+3000`）的源行号（1 基，按升序）。
 *
 * 判据与既有面板一致：**行内任一位置**出现 `U+3000` 即计入（不做"仅行首"收窄）。
 */
export function fullwidthSpaceLines(source: string): number[] {
  const out: number[] = [];
  const lines = source.split('\n');
  for (let i = 0; i < lines.length; i++) {
    if (lines[i]!.includes(FULLWIDTH_SPACE)) out.push(i + 1);
  }
  return out;
}
