import type * as Monaco from './entry';

/**
 * COMPL-SHARED · `.kojo` 补全的**行内位置判据**（字符串 / 注释 / 插值 / 名字段）。
 *
 * `.kojo` 各 source 判的是同一件事："光标这一处是不是一个可补全的名字位"。此前每个 source
 * 自持一份字符集与扫描——本模块把它收成**一份**，各 source 只**引用**不**再造**。
 *
 * 旧 kojo1 糖词表驱动的「行首关键字锚」装配器（`kojoKeywordAnchor` / `TIMING_ANCHOR` /
 * `timingHeadParts` / `nameSlotAfterAnchor`）已随糖语言删除；本模块只保留 ERB 与 Kojo 2.0
 * 共用的中性位置判据（`lineAt` / `col0Of` / `isAllBlank` / `insideInterpolation` 等）。
 */

/**
 * 空白判据**单源**：字符集与 `kojo-sugar` lexer 逐字一致（它处处接受 `[ \t\u3000]+`，
 * `时机　本番：` 这类全角缩进/分隔能编译）。此前补全侧四套写法并存（`[ \t]` / `\s` / 自持全角），
 * 口径以"能编译的那一套"为准 ⇒ 只此一份。
 * NBSP 一类**故意不收**：lexer 不认，补全也不能认（否则补得上、编译炸）。
 *
 * B3c 车道 2：这四枚**实现**搬进语言面库 `@kojo/kojo-lang/completion`——2.0 补全的供方从这一批
 * 起是插件（`@kojo/plugin-kojo-lang`），插件读不到 `packages/app/src/**`，而它组装候选时判的
 * "行首 / 槽位空白"必须和这里同一份（两份字符集 = 补全按一种算、转译器按另一种编，上屏就是
 * "补得上、编译炸"）。宿主这文件因此改成**原样 re-export**，v1 侧全部 import 点一字不改
 * （与 `isNameChar` / `insideInterpolation` 当年同一条纪律），本地**不留第二份**。
 */
import { BLANK_CLASS_STR, BLANK_RE, isAllBlank, isBlank } from '@kojo/kojo-lang/completion';

export { BLANK_CLASS_STR, BLANK_RE, isAllBlank, isBlank };

/**
 * 字符类由各段**码位区间**拼出（与 `kojo-sugar` 的 `identifier-chars.ts` 同口径）：
 * 转义写法在编辑往返里极易错位，码位区间只有一处真相。
 *
 * B1 起**标识符字符集搬进语言面库**（`@kojo/kojo-lang` 的 `name-chars`）：它同时是
 * `kojo2-declarations` 切声明名的判据，而语言面库不能反过来 import 宿主。
 * 本模块只保留"行内位置"这一层（字符串 / 注释 / 插值 / 名字段 / 关键字锚；空白那四枚见上面
 * 那段，B3c 起也住包），
 * `isNameChar` 与 `isCjk` 按原样 re-export，既有 15 个 import 点一字不改。
 */
import { NAME_CHAR_CLASS, isCjk, isNameChar } from '@kojo/kojo-lang/name-chars';
/**
 * B2 起**文本面判读**（插值 / 字符串与注释）也搬进语言面库：转定义、悬停、语义着色、
 * 调用层级四条腿都要问同一句"这一格是代码还是台词"，而它们正陆续搬进
 * `@kojo/plugin-kojo-lang`——包看不见宿主，判据必须先在包里。这里原样 re-export，
 * 既有 import 点一行不动（与 `isNameChar` 搬迁时同一条纪律）。
 */
import { insideInterpolation, insideStringOrComment } from '@kojo/kojo-lang/interpolation';
/**
 * 「1 基列 → 行内 0 基下标」的**唯一实现**在 core `lower/column-fold.ts::clampLogicalOffset`
 * （与诊断折回共用同一套越界夹取）。本文件只加一层"非法列 ⇒ `null`"的判据外衣，
 * 不再自持 `Math.min(column - 1, line.length)`。
 */
import { clampLogicalOffset } from '@kojo/kojo-core';

export { isCjk, isNameChar, insideInterpolation, insideStringOrComment };

/** 文档词补全的逐行切词器（字符类与 {@link isNameChar} 同源；`+` = 连续段，入口重置 `lastIndex`） */
const NAME_WORD_RE = new RegExp(`[${NAME_CHAR_CLASS}]+`, 'g');

/** 一行里的全部连续标识符段（供文档词索引；不判语义、不做长度过滤） */
export function nameWordsOf(line: string): string[] {
  NAME_WORD_RE.lastIndex = 0;
  const out: string[] = [];
  for (let m = NAME_WORD_RE.exec(line); m !== null; m = NAME_WORD_RE.exec(line)) {
    if (m[0].length > 0) out.push(m[0]);
  }
  return out;
}

/**
 * 光标是否落在行内**字符串 / 注释**里 —— 实现已搬 `@kojo/kojo-lang/interpolation`
 * （见本文件头注的 import 段），此处不保留第二份。
 */

/** 光标是否在 `{ … }` 插值内 —— 实现已搬 `@kojo/kojo-lang/interpolation`。 */

/** 一个名字段（0 基、左含右不含；`prefix` = 光标前已输入部分） */
export interface KojoNameField {
  readonly start: number;
  readonly end: number;
  readonly prefix: string;
}

/**
 * 光标处的**连续标识符段**（左右至少一侧是标识符字符才算名字位，否则 `null`）。
 * 替换范围只覆盖这一段，绝不越过分隔符。
 */
export function identifierFieldAt(line: string, col0: number): KojoNameField | null {
  const left = col0 > 0 ? line[col0 - 1]! : undefined;
  const right = col0 < line.length ? line[col0]! : undefined;
  const onLeft = left !== undefined && isNameChar(left);
  const onRight = right !== undefined && isNameChar(right);
  if (!onLeft && !onRight) return null;
  let start = col0;
  let end = col0;
  while (start > 0 && isNameChar(line[start - 1]!)) start--;
  while (end < line.length && isNameChar(line[end]!)) end++;
  return { start, end, prefix: line.slice(start, col0) };
}

/**
 * 名字段的**终止字符**：`( ) , ， ;` + 半角空格 / 制表 / 全角空格
 * （糖的实参列表与语句界标；全角空格是中文输入的常规分隔）。
 */
const NAME_TERMINATOR_RE = new RegExp(`[(),;${String.fromCharCode(0xff0c)}${BLANK_CLASS_STR}]`);

/**
 * 关键字**之后**的名字槽（行首 `调用 X` / `函数 X(` 那一类）：自 `boundStart` 起连续吃到终止字符
 * 为止；光标越过槽右界 ⇒ `null`（那已经不是名字位，不猜）；槽里混进非名字字符 ⇒ `null`。
 */
export function nameFieldAfter(line: string, col0: number, boundStart: number): KojoNameField | null {
  if (col0 < boundStart) return null;
  let slotEnd = boundStart;
  while (slotEnd < line.length && !NAME_TERMINATOR_RE.test(line[slotEnd]!)) slotEnd++;
  if (col0 > slotEnd) return null;
  const section = line.slice(boundStart, col0);
  if (![...section].every(isNameChar)) return null;
  let start = col0;
  let end = col0;
  while (start > boundStart && isNameChar(line[start - 1]!)) start--;
  while (end < slotEnd && isNameChar(line[end]!)) end++;
  return { start, end, prefix: line.slice(start, col0) };
}

/** 取行文本（桩 model 缺 `getLineContent` ⇒ 空串：一切判据落空，而不是抛） */
export function lineAt(model: Monaco.editor.ITextModel, lineNumber: number): string {
  const read = (model as { getLineContent?: (n: number) => string | undefined }).getLineContent;
  return typeof read === 'function' ? read.call(model, lineNumber) ?? '' : '';
}

/**
 * 列 → 0 基下标（夹进线内；非法列 ⇒ `null`，判据一律落空而不抛）。
 *
 * 夹取实现是 core 的 `clampLogicalOffset`（POS-UTIL 收口；诊断折回与补全判读同一把尺子）。
 */
export function col0Of(line: string, column: number): number | null {
  if (!Number.isFinite(column) || column < 1) return null;
  return clampLogicalOffset(column, line.length);
}
