/**
 * ERB **类型**诊断（ERBDIAG-TYPE 车道；U8 赋值 + U9 二元运算 + U10 实参↔形参 + U11 实参档解锁）。
 *
 * 现状：**U8**（赋值类型不符，BOARD ①）已落；U9（二元运算两侧）/ U10（实参↔形参对位）/
 * U11（实参档解锁）是后续单。各步在本文件以**独立导出函数**组织，入口契约不动，
 * 三条腿在 `offload.ts` 的 `LANE-SLOT: type` 块里各自独立调用、可独立回退。
 *
 * ## U8 判定口径（赋值）
 *
 * - **左值类型真源** = 本文件 `parseErbText` 收集的 `#DIM` 族声明指令（引擎侧既有事实，
 *   不在本层另起第二份类型推断）：`DIM` / `DIMF` ⇒ 数值；`DIMS` / `DIMSTR` / `DIMCHAR`
 *   ⇒ 文字列；`DEFINE` 及其余指令 ⇒ 不可证。
 * - **右值只认可证常量形态**：整数字面量、浮点字面量、闭合 `"…"` 字符串字面量、
 *   以及「类型已知的变量」。
 * - 只报两类：文字列变量 ← 数值；数值变量 ← 文字列。**整数 ↔ 浮点同属数值口径，互赋不报**；
 *   两侧同类型不报。
 *
 * ### U8 fail-open 清单（不可证即放行，逐条对应下面分支）
 * 1. **左值未在本文件声明**（形参 / 跨文件全局 / 未定义名）⇒ 类型表查不到，跳过；
 * 2. **同名重复声明且类型口径冲突**（如一处 `#DIMS`、一处 `#DIM`）⇒ 歧义条目不入表，跳过；
 * 3. **声明带修饰词**：`REF` / `DYNAMIC` / `OUT` / `CHARA` / `CHARADATA` / `GLOBAL` /
 *    `STATIC` / `LOCAL` / `CONST` / `NOINIT` / `SAVEDATA`——别名 / 持久化 / 动态形态
 *    本层不可证，声明形态闸跳过；
 * 4. **数组 / 下标 / 多维尺寸槽**：`ARR[10]` / `MAP:10:20` / `名, 尺寸`——元素级类型不判；
 * 5. **`#DEFINE` 宏名 / 指令不在类型表** ⇒ 不可证，跳过；
 * 6. **复合赋值**（`+=` / `-=` / `*=` …）⇒ 运算后类型不可证，赋值解析闸跳过；
 * 7. **右值是复合表达式**：算术 / 位运算符、函数调用 `NAME(…)`、下标 `[…]`、成员 `:…`、
 *    逗号槽 ⇒ 右值分类拒认；
 * 8. **右值是格式化串 `@"…"`、`%NAME%` 成对展开 / 插值段** ⇒ 拒认；
 * 9. **右值引号未闭合、串后还带内容（拼接）** ⇒ 拒认；
 * 10. **右值是类型未知的变量**（未声明 / 歧义 / 修饰词形态）⇒ 查表不到，拒认；
 * 11. **整数 ↔ 浮点互赋** ⇒ 同类，不报；
 * 12. **非方言路径 / 空文本** ⇒ 空数组；
 * 13. **解析不成确定赋值句**（行首不是名字、没有裸 `=`）⇒ 跳过；
 * 14. **控制流块头 / 条件行**（`IF` / `ELSEIF` / `SELECTCASE` / `FOR` / `WHILE` / `UNTIL` 等）
 *     ⇒ 比较号与循环头不按赋值句判，跳过。
 *
 * ### U8 明记不做
 * 跨文件 / 跨函数同名变量的类型合并；数组元素级类型；`REF` / `DYNAMIC` 别名形态；
 * 运行期类型收敛；U9 二元运算两侧、U10 实参↔形参对位（后续在本文件加独立导出函数）。
 *
 * ## 纪律（写实现前必读，判据在 `docs/BOARD.md` ERBDIAG-TYPE）
 *
 * 1. **影子先行**：每条产出都带 `shadow: true`，治理（U1 / U2）落地后才翻闸；
 * 2. **只报可证常量形态**（字面量 / 类型已知的变量）；三步各自独立可回退、互不依赖；
 * 3. 变量类型表以 `#DIM` 族尺寸/类型真源为准，内建形参位只读 `builtins.ts`（禁改）；
 * 4. 新诊断走**新 code**，绝不复用既有码（`ERB_BUILTIN_ARG_TYPE` 的语义不扩）；
 * 5. 只报可证、不可证即不报；fail-open 面逐条写进本头注；
 * 6. 新码只加在 `diagnostic-copy.ts` 的 `LANE: type` 段，并**同批**在本模块导出同名常量。
 */
import type { LineDecoration } from '@kojo/plugin-api';
import { isErbDialectPath } from '@kojo/plugin-api';
import {
  splitErbLines,
  visibleCodeLineList,
  normalizedUpper,
  type VisibleCodeLine,
} from './references';
import {
  parseErbText,
  parseDimDeclaration,
  forEachDimNameRun,
  erbCodePrefixLength,
} from './scanner';
import { DIM_MODIFIERS, DIM_RE, classifyControlFlow } from '@kojo/erb-vocab/control-flow';

/** U8：文字列变量被赋了数值（整 / 浮点字面量或数值变量） */
export const ERB_ASSIGN_STR_FROM_NUMBER = 'ERB_ASSIGN_STR_FROM_NUMBER' as const;

/** U8：数值变量被赋了文字列（闭合字符串字面量或文字列变量） */
export const ERB_ASSIGN_NUM_FROM_STRING = 'ERB_ASSIGN_NUM_FROM_STRING' as const;

/** 本车道吃的东西：与 `offload.ts` 已算好的扫描产物同一份（不重复切行）。 */
export interface TypeCheckDiagnosticsInput {
  readonly path: string;
  readonly text: string;
  /** 全文按 EOL 切好的行（0 基数组，`lines[i]` = 第 i+1 行原文）；缺省由文本切出 */
  readonly lines?: readonly string[];
  /** 可判行（字符串内容与行内注释等长刷白后的代码视野）；缺省由行数组摊平 */
  readonly visible?: readonly VisibleCodeLine[];
}

/** 可证的值类型：数值族（`#DIM` / `#DIMF`）与文字列族（`#DIMS` / `#DIMSTR` / `#DIMCHAR`） */
type ValueType = 'num' | 'str';

/** 声明指令 → 值类型（真源 = 扫描器 `directive` 事实；不在此做表达式类型推断） */
const DIRECTIVE_TYPE: ReadonlyMap<string, ValueType> = new Map([
  ['DIM', 'num'],
  ['DIMF', 'num'],
  ['DIMS', 'str'],
  ['DIMSTR', 'str'],
  ['DIMCHAR', 'str'],
]);

/** 一枚可入类型表的本文件声明 */
interface ProvenDecl {
  /** 归一化大写名（查表键） */
  readonly upper: string;
  /** 原文写法（消息里展示） */
  readonly display: string;
  readonly type: ValueType;
}

const BLANK_CHARS = new Set([' ', '\t', '　']);

/** 整数字面量（含正负号） */
const INT_RE = /^[+-]?\d+$/;
/** 浮点字面量（含正负号、小数尾数、科学计数） */
const FLOAT_RE = /^[+-]?(\d+\.\d*|\.\d+)([Ee][+-]?\d+)?$/;
/** 复合形态拒认：运算符 / 调用括号 / 下标 / 成员 / 逗号槽（串外出现即不可证） */
const COMPOUND_RE = /[+\-*/%&|^(),:\[]/;

/**
 * 声明形态闸（U8 左值 / 右值变量共用一份判据）。
 *
 * 返回 `null` = 这条声明落入 fail-open 形态（修饰词 / 数组尺寸 / 类型表外指令），
 * 整条不入类型表。判据与头注清单 3 / 4 / 5 逐条对应；放宽一条都要先回头改那份清单。
 */
function inspectProvenDecl(rawLine: string): ProvenDecl | null {
  const outer = rawLine.trim();
  const prefixLen = erbCodePrefixLength(outer);
  const trimmed = prefixLen === 0 ? outer : outer.slice(prefixLen);
  const matched = DIM_RE.exec(trimmed);
  if (matched === null) return null;
  const directive = matched[1]!.toUpperCase();
  const type = DIRECTIVE_TYPE.get(directive);
  // 清单 5：`#DEFINE` 及其余不在类型表的指令 ⇒ 不可证
  if (type === undefined) return null;

  const rest = matched[2]!.trim();
  // 清单 3：带修饰词（REF / DYNAMIC / OUT / CHARA / …）即 fail-open
  if (DIM_MODIFIERS.test(rest)) return null;

  const parsed = parseDimDeclaration(trimmed);
  if (parsed === null) return null;
  const name = parsed.name;
  const nameIdx = rest.indexOf(name);
  if (nameIdx < 0) return null;
  // 清单 4：名字头之后紧跟 `[` / `:` / `,`（下标 / 多维尺寸 / 逗号尺寸槽）
  const after = rest.slice(nameIdx + name.length);
  if (/^\s*[\[:，,]/.test(after)) return null;

  return { upper: normalizedUpper(name), display: name, type };
}

/** 行尾 `;` 注释剥除（引号感知；未闭合引号按"到行尾都是串"处理，安全方向） */
function stripTrailingComment(body: string): string {
  let inStr = false;
  for (let i = 0; i < body.length; i++) {
    const c = body[i]!;
    if (c === '\\') {
      i++;
      continue;
    }
    if (c === '"') {
      inStr = !inStr;
      continue;
    }
    if (!inStr && c === ';') return body.slice(0, i);
  }
  return body;
}

/** 行首语句关键字（大写归一；取不到 = 解析不成确定语句的行） */
function leadingKeyword(body: string): string {
  const m = /^[A-Za-z_][A-Za-z0-9_]*/.exec(body);
  return m === null ? '' : m[0]!.toUpperCase();
}

/** 一枚赋值句的左值 / 右值区间（0 基半开，相对剥过前缀的代码体）；不成句返回 `null` */
interface AssignSite {
  readonly lhsStart: number;
  readonly lhsEnd: number;
  readonly rhsStart: number;
  readonly rhsEnd: number;
  readonly lhsUpper: string;
}

/**
 * 解析行首赋值句：左值基名 → 裸 `=` → 右值。
 * 复合赋值、数组 / 成员写位、行首不是名字、没有裸 `=` 一律返回 `null`（清单 4 / 6 / 13）。
 */
function parseAssignSite(body: string): AssignSite | null {
  const holder: { base: { start: number; end: number } | null } = { base: null };
  forEachDimNameRun(body, (s, e) => {
    // `forEachDimNameRun` 不支持回调中止：只记第一枚记号，后续轮次不许覆盖
    if (holder.base === null) holder.base = { start: s, end: e };
  });
  const base = holder.base;
  if (base === null) return null;

  let i = base.end;
  const n = body.length;
  while (i < n && BLANK_CHARS.has(body[i]!)) i++;
  // 清单 4：名字头之后紧跟 `[` / `:` ⇒ 数组元素或成员写位，不判
  if (body[i] === '[' || body[i] === ':') return null;
  while (i < n && BLANK_CHARS.has(body[i]!)) i++;

  const op = body[i];
  const isPlainAssign = op === '=' && body[i + 1] !== '=';
  const isCompoundAssign = op !== undefined && '+-*/%&|^'.includes(op) && body[i + 1] === '=';
  if (!isPlainAssign) return null;
  // 清单 6：复合赋值（`+=` / `-=` …）运算后类型不可证，放行
  if (isCompoundAssign) return null;

  return {
    lhsStart: base.start,
    lhsEnd: base.end,
    rhsStart: i + 1,
    rhsEnd: n,
    lhsUpper: normalizedUpper(body.slice(base.start, base.end)),
  };
}

/** 整段是否一枚闭合 `"…"` 字面量（转义感知；串后不许再有内容） */
function closedStringLiteral(text: string): boolean {
  if (text[0] !== '"') return false;
  for (let i = 1; i < text.length; i++) {
    const c = text[i]!;
    if (c === '\\') {
      i++;
      continue;
    }
    if (c === '"') return i === text.length - 1;
  }
  return false;
}

/** 右值可证类型；判不出 ⇒ `null`（fail-open，不替作者猜） */
interface RhsType {
  readonly type: ValueType;
  readonly start: number;
  readonly end: number;
}

/**
 * 右值分类（U8）。只认：整 / 浮点字面量、闭合字符串字面量、类型已知的变量；
 * 表达式 / 调用 / 拼接 / 下标 / 成员 / 格式化串 / `%…%` 展开 / 未知变量一律 `null`。
 */
function classifyRhs(
  code: string,
  start: number,
  end: number,
  declMap: ReadonlyMap<string, ProvenDecl>,
): RhsType | null {
  let s = start;
  let e = end;
  while (s < e && BLANK_CHARS.has(code[s]!)) s++;
  while (e > s && BLANK_CHARS.has(code[e - 1]!)) e--;
  if (s >= e) return null;
  const text = code.slice(s, e);

  // 清单 8：`@"…"` 格式化串、`%NAME%` 成对展开 / 插值段
  if (text.startsWith('@') || text.includes('%')) return null;
  if (closedStringLiteral(text)) return { type: 'str', start: s, end: e };
  if (INT_RE.test(text) || FLOAT_RE.test(text)) return { type: 'num', start: s, end: e };
  const up = text.toUpperCase();
  if (up === 'TRUE' || up === 'FALSE') return { type: 'num', start: s, end: e };
  // 清单 7：运算符 / 调用 / 下标 / 成员 / 逗号槽
  if (COMPOUND_RE.test(text)) return null;

  // 清单 10：整段是一枚名字且类型已知，才认作变量右值
  const runs: Array<{ start: number; end: number; needsFold: boolean }> = [];
  forEachDimNameRun(text, (rs, re, _exact, needsFold) => {
    runs.push({ start: rs, end: re, needsFold });
  });
  if (runs.length !== 1 || runs[0]!.start !== 0 || runs[0]!.end !== text.length) return null;
  const upper = normalizedUpper(text, runs[0]!.needsFold);
  const decl = declMap.get(upper);
  if (decl === undefined) return null;
  return { type: decl.type, start: s, end: e };
}

/**
 * U8 收集器：赋值类型不符（**纯函数**：文本 + 已算好的行 / 可见行进、波浪线数据出）。
 *
 * 与后续 U9 / U10 腿同文件、独立导出；本入口只产 U8 语义，不复用既有码。
 */
export function collectAssignmentTypeDiagnostics(input: TypeCheckDiagnosticsInput): LineDecoration[] {
  const { path, text } = input;
  if (text.length === 0) return [];
  if (path !== undefined && !isErbDialectPath(path)) return [];

  const lines = input.lines ?? splitErbLines(text);
  const visible = input.visible ?? visibleCodeLineList(lines);
  const parsed = parseErbText(text, path ?? '<memory>', lines);

  // 类型真源归集：同名重复声明先记类型集，口径冲突（清单 2）的条目不入表
  const byName = new Map<string, { types: Set<ValueType>; display: string }>();
  for (const dim of parsed.dims) {
    const raw = lines[dim.line - 1] ?? '';
    const decl = inspectProvenDecl(raw);
    if (decl === null) continue;
    const hit = byName.get(decl.upper);
    if (hit === undefined) {
      byName.set(decl.upper, { types: new Set([decl.type]), display: decl.display });
    } else {
      hit.types.add(decl.type);
      hit.display = decl.display;
    }
  }
  const declMap = new Map<string, ProvenDecl>();
  for (const [upper, hit] of byName) {
    if (hit.types.size === 1) {
      declMap.set(upper, { upper, display: hit.display, type: [...hit.types][0]! });
    }
  }

  const out: LineDecoration[] = [];

  for (const lineInfo of visible) {
    if (lineInfo.isDefinition) continue;

    const outer = lineInfo.raw.trim();
    const prefixLen = erbCodePrefixLength(outer);
    const body = prefixLen === 0 ? outer : outer.slice(prefixLen);
    const code = stripTrailingComment(body);
    // 清单 14：控制流块头 / 条件行不按赋值句判
    const kind = leadingKeyword(body);
    if (kind !== '' && classifyControlFlow(kind) !== null) continue;
    const site = parseAssignSite(code);
    if (site === null) continue;

    const lhs = declMap.get(site.lhsUpper);
    // 清单 1 / 2：左值类型不可证 ⇒ 跳过
    if (lhs === undefined) continue;
    const rhs = classifyRhs(code, site.rhsStart, site.rhsEnd, declMap);
    if (rhs === null) continue;
    // 清单 11：同类（含整数 ↔ 浮点）不报
    if (lhs.type === rhs.type) continue;

    const wsLen = lineInfo.raw.length - outer.length;
    const columnOf = (index: number): number => wsLen + prefixLen + index + 1;
    const strFromNum = lhs.type === 'str' && rhs.type === 'num';
    const decoration = {
      line: lineInfo.line,
      severity: 'warning' as const,
      message: strFromNum
        ? `文字列变量「${lhs.display}」被赋了数值：声明口径它是 #DIMS 文字列，右边是整 / 浮点数值或数值变量；新版引擎不再静默把数值转成文字列，请核对类型。`
        : `数值变量「${lhs.display}」被赋了文字列：声明口径它是 #DIM / #DIMF 数值，右边是闭合字符串字面量或文字列变量；新版引擎不再静默把文字列转成数值，请核对类型。`,
      startColumn: columnOf(rhs.start),
      endColumn: columnOf(rhs.end),
      shadow: true,
    };
    if (strFromNum) {
      out.push({ ...decoration, code: ERB_ASSIGN_STR_FROM_NUMBER });
    } else {
      out.push({ ...decoration, code: ERB_ASSIGN_NUM_FROM_STRING });
    }
  }

  out.sort((a, b) => a.line - b.line || (a.startColumn ?? 0) - (b.startColumn ?? 0));
  return out;
}

/**
 * 类型诊断总入口（`offload.ts` 的 `LANE-SLOT: type` 块调用它）。
 *
 * 当前只挂 U8 赋值腿；U9（二元运算）/ U10（实参↔形参）后续在本文件加独立导出函数，
 * 在此追加 `...collectXxxDiagnostics(input)`，不改输入契约。
 */
export function collectTypeCheckDiagnostics(input: TypeCheckDiagnosticsInput): LineDecoration[] {
  return collectAssignmentTypeDiagnostics(input);
}
