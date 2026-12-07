import { kojoNativeMarkSlotAt } from '@kojo/kojo-vocab/native-marks';
import { classifyKojoLine } from './kojo-native-zone';
import { col0Of, insideInterpolation, insideStringOrComment } from './kojo-completion-position';

/**
 * QSUG-1 · `.kojo` 快建议（`quickSuggestions`）的**代码位门**（中性残留）。
 *
 * `quickSuggestions` 全局打开后，Monaco 会在每次键入后调用 provider；`.erb` 有
 * `erbCompletionGate` 把字符串 / `;` 注释清零，而 `.kojo` 还多一类 Monaco 不认识的东西：
 * **台词 / 旁白行**。它们语义上是打印给玩家的正文，不是代码；在这些行里弹候选是纯噪声。
 *
 * 判据：
 * 1. `comment` ⇒ 不供；
 * 2. `heartText` ⇒ 只放行 `{…}` 插值（心形行正文同样是台词）；
 * 3. `text` ⇒ 只放行 `{…}` 插值与行首原生标记位（`#` / `[` / 大写指令前缀）；
 * 4. 其余（`blank` / 头部声明 / 各类块头 / 赋值 / 原生直通行…）⇒ 代码位；
 *    其中真正的字符串 / `;` 注释仍按 `.kojo` 既有判据清零。
 *
 * 旧 kojo1 糖词表驱动的「行首语句关键字前缀 / 关键字锚」放行段（`SUGAR_LEXICON_WORDS` /
 * `STATEMENT_FUNCTIONS` / `kojoKeywordAnchor`）已随糖语言删除；本门只保留与 Kojo 2.0 原生区
 * 共用的中性位置判据。纯函数、零 IO；`column` 为 Monaco 的 1 基列，非法列一律判否（不猜）。
 */

/**
 * 光标处是否属于 `.kojo` 的**代码视野**（`quickSuggestions` / 手动补全共用）。
 * `false` = 本轮整轮零候选（台词 / 旁白 / 注释），provider 直接返回空列表。
 */
export function kojoCodePositionAt(line: string, column: number): boolean {
  const col0 = col0Of(line, column);
  if (col0 === null) return false;

  const cls = classifyKojoLine(line);
  if (cls.kind === 'comment') return false;

  if (cls.kind === 'heartText') {
    // 心形行：整行是台词，只有 `{…}` 插值算代码
    return insideInterpolation(line, col0);
  }

  if (cls.kind === 'text') {
    // 台词 / 旁白：插值放行；行首原生标记位（`#` / `[` / 大写指令前缀）还没写完整整行时仍算代码位，
    // 否则「敲 `#` 看 `#DIM`、敲 `[` 看 `[IF]`」这一瞬整轮零候选。
    if (insideInterpolation(line, col0)) return true;
    if (kojoNativeMarkSlotAt(line, col0) !== null) return true;
    return false;
  }

  // 其余行类都是代码位；真正的字符串 / 行注释仍按 `.kojo` 既有判据清零
  return !insideStringOrComment(line, col0);
}
