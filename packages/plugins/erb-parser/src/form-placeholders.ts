/**
 * ERB 文本域诊断（ERBDIAG-FMT 车道 · U3）：`PRINTFORM` 族格式串里 `%N%` 序号占位符
 * 与实参表对账。U4（`$标签` 跳转目标）属另一单，接缝同属 `offload.ts` 的 fmt SLOT 块。
 *
 * ## 对账口径
 *
 * 一行 `PRINTFORM… <格式串>[, <实参1>[, <实参2> …]]`：格式串 = 关键字后顶层半角
 * 逗号前第一段，其后每段是一个位置实参。占位符两形：`%N%` 与 `%N:M%`（`M` 是宽度，
 * **不是第二个实参**）；混用 `%1%` 与 `%1:4%` 同序号去重，不重复计数。四档可证错误：
 * 缺参（N > 实参数）/ 多余实参（实参数 > 最大被引序号）/ 断号（1..max 内不连续）/
 * 序号非法（序号 0；占位符 1 基）。
 *
 * ## 影子先行
 *
 * 每条产出 `shadow: true`：能算、进返回值、测试 / MCP 可读，宿主不画波浪线；治理
 * （U1 抑制 / U2 开关 + baseline）落地后统一翻闸。
 *
 * ## 全静态 fail-open（不可证即整条不报；下列每一类都列出）
 *
 * 1. 行首关键字不在 `PRINTFORM` 直系族（以 `PRINTFORM` 开头的引擎指令）；
 *    `PRINTPLAINFORM` / `PRINTSINGLEFORM*` / `DATAFORM` / `DRAWLINEFORM` 等变体不建模；
 * 2. 跨行 / 边界不可定：只判单行；行连接（`{` `}` 续行）、未闭合引号 / 括号 / 方括号 / 花括号；
 * 3. 格式段含变量 / 表达式插值：命名占位符 `%NAME%` / `%NAME:MEMBER%`、逗号宽度形
 *    `%N,10,LEFT%`、花括号 `{…}`、`@"…"`、`\@…\@` 三目、未闭合 `%` / `{`；
 * 4. 实参不是静态原子：含运算符（`+ - * / & ' | ^ < > = ! ~`）、调用括号 `(…)`、
 *    下标 `[…]`、`@` / `%` / `#` / `$` 记号、花括号；静态原子只认空槽、数字字面量、
 *    闭合双引号串、裸名 / 族:名（`NAME` / `ARG:0` / `CALLNAME:TARGET`）；
 * 5. 格式段无序号占位符：纯文本 / 仅命名插值，实参对应关系不可证，不报「多余实参」；
 * 6. `#DEFINE` 宏展开 / 预处理替换：本层不展开，替换后形状不可证；
 * 7. 非 ERB 方言路径、整行注释 / `#` / `$` / `@` 定义行 / `[SKIPSTART]` 死区——由
 *    `visibleCodeLines` 先滤掉。
 *
 * ## 切分纪律
 *
 * 实参只在顶层半角逗号切分；全角逗号 `，` 留文本段（台词散文）。引号 / 括号 / 方括号 /
 * 花括号嵌套感知，反斜杠转义跳过下一码元。行尾 `;` 在 PRINT 族是文本，不当注释截断。
 *
 * 纯函数：文本进、诊断数组出；不读盘、不碰工程状态。
 */
import type { LineDecoration } from '@kojo/plugin-api';
import { isErbDialectPath } from '@kojo/plugin-api';
import { visibleCodeLines, type VisibleCodeLine } from './references';
import { ERB_INSTRUCTION_NAMES } from './instructions';

/** 诊断码（问题面板 / 工具提示分组；稳定标识，不许带来源限定词） */
export const ERB_FORM_PLACEHOLDER_MISSING = 'ERB_FORM_PLACEHOLDER_MISSING' as const;
export const ERB_FORM_PLACEHOLDER_EXTRA = 'ERB_FORM_PLACEHOLDER_EXTRA' as const;
export const ERB_FORM_PLACEHOLDER_GAP = 'ERB_FORM_PLACEHOLDER_GAP' as const;
export const ERB_FORM_PLACEHOLDER_INDEX = 'ERB_FORM_PLACEHOLDER_INDEX' as const;

/** 本车道吃的东西：与 `offload.ts` 已算好的扫描产物同一份（不重复切行）。 */
export interface FormPlaceholderDiagnosticsInput {
  readonly path: string;
  readonly text: string;
  /** 全文按 EOL 切好的行（0 基数组，`lines[i]` = 第 i+1 行原文）；不传则本模块就地切 */
  readonly lines?: readonly string[];
  /** 可判行（字符串内容与行内注释等长刷白后的代码视野）；不传则本模块摊平 */
  readonly visible?: readonly VisibleCodeLine[];
}

/** `PRINTFORM` 直系族：引擎指令名里以 `PRINTFORM` 开头的全部变体（大写归一比对）。 */
const PRINTFORM_FAMILY: ReadonlySet<string> = new Set(
  ERB_INSTRUCTION_NAMES.filter((name) => name.startsWith('PRINTFORM')).map((name) => name.toUpperCase()),
);

/** 一个序号占位符（列坐标 = 行内 0 基，产出时再换算 1 基）。 */
interface Placeholder {
  /** 序号（1 基；0 = 非法档） */
  readonly index: number;
  /** 占位符起点（0 基、UTF-16 码元） */
  readonly start: number;
  /** 占位符终点（不含） */
  readonly end: number;
  /** 原文占位符（消息里按作者写法显示） */
  readonly raw: string;
}

/** 一段实参 / 格式串的行内 0 基半开区间（相对 `rest`）。 */
interface Span {
  readonly start: number;
  readonly end: number;
}

/** 行首语句关键字（只认 ASCII 字母下划线；与 `arity.ts` 同形）。 */
const LEADING_KEYWORD_RE = /^[\t \u3000]*([A-Za-z_]+)/;

/** 序号占位符：`%N%` 或 `%N:M%`（M 为纯数字宽度）。 */
const POSITIONAL_PLACEHOLDER_RE = /^(\d+)(?::(\d+))?$/;

/** 闭合双引号串（转义引号已被 `\\` 跳过）。 */
const QUOTED_LITERAL_RE = /^"(?:[^"\\]|\\.)*"$/;

/** 数字字面量（含正负号）。 */
const NUMERIC_LITERAL_RE = /^[-+]?\d+$/;

/** 裸名 / 族:名原子：字母数字下划线打头，段内只许字母数字下划线与半 / 全角冒号。 */
const BARE_ATOM_RE = /^[\p{L}\p{N}_][\p{L}\p{N}_:：]*$/u;

/**
 * 顶层半角逗号切分（引号 / 括号 / 方括号 / 花括号嵌套感知；反斜杠转义跳过下一码元）。
 *
 * 返回 `null` = 未闭合引号 / 括号 / 方括号 / 花括号，边界不可定 ⇒ 整条 fail-open。
 * 全角逗号不切（台词散文）；`;` 在 PRINT 族里是文本，不当注释截断。
 */
function splitTopLevel(rest: string): Span[] | null {
  const spans: Span[] = [];
  let start = 0;
  let depthParen = 0;
  let depthBracket = 0;
  let depthBrace = 0;
  let inStr = false;
  for (let i = 0; i < rest.length; i++) {
    const ch = rest[i]!;
    if (inStr) {
      if (ch === '\\') {
        i++;
        continue;
      }
      if (ch === '"') inStr = false;
      continue;
    }
    if (ch === '"') {
      inStr = true;
      continue;
    }
    if (ch === '(') depthParen++;
    else if (ch === ')') {
      depthParen--;
      if (depthParen < 0) return null;
    } else if (ch === '[') depthBracket++;
    else if (ch === ']') {
      depthBracket--;
      if (depthBracket < 0) return null;
    } else if (ch === '{') depthBrace++;
    else if (ch === '}') {
      depthBrace--;
      if (depthBrace < 0) return null;
    } else if (ch === ',' && depthParen === 0 && depthBracket === 0 && depthBrace === 0) {
      spans.push({ start, end: i });
      start = i + 1;
    }
  }
  if (inStr || depthParen !== 0 || depthBracket !== 0 || depthBrace !== 0) return null;
  spans.push({ start, end: rest.length });
  return spans;
}

/**
 * 扫格式段：收序号占位符；命中任一变量 / 表达式插值形状即判不可证（`staticOk = false`）。
 *
 * `base` = 格式段在整行原文里的 0 基偏移（占位符列坐标换算用）。
 */
function scanFormat(format: string, base: number): { readonly staticOk: boolean; readonly placeholders: readonly Placeholder[] } {
  const placeholders: Placeholder[] = [];
  let i = 0;
  while (i < format.length) {
    const ch = format[i]!;
    if (ch === '\\') {
      // `\%` / `\@` 等转义：下一码元按字面量处理
      i += 2;
      continue;
    }
    if (ch === '{') return { staticOk: false, placeholders }; // 花括号插值 `{…}`
    if (ch === '@' && format[i + 1] === '"') return { staticOk: false, placeholders }; // `@"…"` 插值串
    if (ch === '%') {
      const close = format.indexOf('%', i + 1);
      if (close < 0) return { staticOk: false, placeholders }; // 未闭合占位符
      const inner = format.slice(i + 1, close);
      const m = POSITIONAL_PLACEHOLDER_RE.exec(inner);
      if (m === null) return { staticOk: false, placeholders }; // 命名 / 表达式 / 逗号宽度形
      const index = Number(m[1]);
      placeholders.push({
        index,
        start: base + i,
        end: base + close + 1,
        raw: format.slice(i, close + 1),
      });
      i = close + 1;
      continue;
    }
    i++;
  }
  // `\@…\@` 三目三元标记（反斜杠已被上面跳过，单独扫一遍原形序列）
  if (format.includes('\\@')) return { staticOk: false, placeholders };
  return { staticOk: true, placeholders };
}

/** 实参段是否是静态原子（空槽 / 数字 / 闭合引号串 / 裸名族:名）；其余表达式形状一律 false。 */
function argIsStatic(segment: string): boolean {
  const trimmed = segment.trim();
  if (trimmed.length === 0) return true;
  if (QUOTED_LITERAL_RE.test(trimmed)) return true;
  if (NUMERIC_LITERAL_RE.test(trimmed)) return true;
  return BARE_ATOM_RE.test(trimmed);
}

/** 实参槽个数：末位空槽是书写尾巴剔除，中间空槽照样占位（与 `arity.ts` 同一口径）。 */
function countArgs(rest: string, spans: readonly Span[]): number {
  const remaining = [...spans];
  while (remaining.length > 0) {
    const last = remaining[remaining.length - 1]!;
    if (rest.slice(last.start, last.end).trim().length > 0) break;
    remaining.pop();
  }
  return remaining.length;
}

/** 单行对账；不可证形状返回空数组（fail-open）。 */
function analyzeLine(line: VisibleCodeLine): LineDecoration[] {
  const raw = line.raw;
  const lead = LEADING_KEYWORD_RE.exec(raw);
  if (lead === null) return [];
  const keyword = lead[1]!.toUpperCase();
  if (!PRINTFORM_FAMILY.has(keyword)) return [];

  const restStart = lead[0]!.length;
  const rest = raw.slice(restStart);
  const spans = splitTopLevel(rest);
  if (spans === null || spans.length === 0) return [];

  const formatSpan = spans[0]!;
  const format = rest.slice(formatSpan.start, formatSpan.end);
  const scan = scanFormat(format, restStart + formatSpan.start);
  if (!scan.staticOk) return [];

  const argSpans = spans.slice(1);
  for (const span of argSpans) {
    if (!argIsStatic(rest.slice(span.start, span.end))) return [];
  }

  const placeholders = scan.placeholders;
  if (placeholders.length === 0) return []; // 纯文本 / 无可证占位符：不猜

  // 同序号去重（`%1%` 与 `%1:4%` 指向同一实参，只留首枚供落点）
  const byIndex = new Map<number, Placeholder>();
  const invalid: Placeholder[] = [];
  for (const ph of placeholders) {
    if (ph.index <= 0) {
      invalid.push(ph);
      continue;
    }
    if (!byIndex.has(ph.index)) byIndex.set(ph.index, ph);
  }

  const given = countArgs(rest, argSpans);
  const out: LineDecoration[] = [];

  for (const ph of invalid) {
    out.push({
      line: line.line,
      severity: 'warning',
      message: `占位符「${ph.raw}」的序号非法：格式占位符从 1 开始编号（如 %1%），0 号序号读不到对应实参。`,
      startColumn: ph.start + 1,
      endColumn: ph.end + 1,
      code: ERB_FORM_PLACEHOLDER_INDEX,
      shadow: true,
    });
  }

  const indices = [...byIndex.keys()].sort((a, b) => a - b);
  if (indices.length === 0) return out;
  const maxReferenced = indices[indices.length - 1]!;
  const referenced = new Set(indices);

  // 缺参：被引用序号 > 实参个数
  for (const n of indices) {
    if (n <= given) continue;
    const ph = byIndex.get(n)!;
    out.push({
      line: line.line,
      severity: 'warning',
      message: `格式占位符「${ph.raw}」缺第 ${n} 个实参：格式串用到了 %${n}%，但这一行只给了 ${given} 个实参；在格式串后面按序号补上这一位。`,
      startColumn: ph.start + 1,
      endColumn: ph.end + 1,
      code: ERB_FORM_PLACEHOLDER_MISSING,
      shadow: true,
    });
  }

  // 断号：1..max 内存在未被引用的序号
  let gapAt: number | null = null;
  for (let k = 1; k <= maxReferenced; k++) {
    if (!referenced.has(k)) {
      gapAt = k;
      break;
    }
  }
  if (gapAt !== null) {
    // 落点 = 越过断号的那枚占位符（序号大于 gapAt 的首枚）
    const jump = placeholders.find((ph) => ph.index > gapAt)!;
    out.push({
      line: line.line,
      severity: 'warning',
      message: `占位符序号断号：第 ${gapAt} 位没有被任何占位符引用，格式串从前面的序号直接跳到了 ${jump.raw}；核对是不是漏写了占位符，或实参对错了位。`,
      startColumn: jump.start + 1,
      endColumn: jump.end + 1,
      code: ERB_FORM_PLACEHOLDER_GAP,
      shadow: true,
    });
  }

  // 多余实参：实参个数 > 被引用的最大序号
  if (given > maxReferenced) {
    const extraSpan = argSpans[maxReferenced]; // 第 maxReferenced+1 个实参（0 基下标 maxReferenced）
    const firstExtra = extraSpan ?? argSpans[argSpans.length - 1]!;
    out.push({
      line: line.line,
      severity: 'warning',
      message: `多出 ${given - maxReferenced} 个实参：格式串最多用到第 ${maxReferenced} 位，第 ${maxReferenced + 1} 个之后的实参没有被任何占位符引用；核对占位符序号，或删掉多余实参。`,
      startColumn: restStart + firstExtra.start + 1,
      endColumn: restStart + firstExtra.end + 1,
      code: ERB_FORM_PLACEHOLDER_EXTRA,
      shadow: true,
    });
  }

  return out;
}

/**
 * 收集整篇缓冲区的占位符对账诊断（**纯函数**：文本进、诊断数据出）。
 *
 * 非 ERB 方言路径与空文本 ⇒ 空数组。产出按行、列升序；同一行多枚诊断互不吞并。
 */
export function collectFormPlaceholderDiagnostics(input: FormPlaceholderDiagnosticsInput): LineDecoration[] {
  if (!isErbDialectPath(input.path) || input.text.length === 0) return [];
  const visible = input.visible ?? [...visibleCodeLines(input.text)];
  const out: LineDecoration[] = [];
  for (const line of visible) {
    if (line.isDefinition) continue;
    out.push(...analyzeLine(line));
  }
  out.sort((a, b) => a.line - b.line || (a.startColumn ?? 0) - (b.startColumn ?? 0));
  return out;
}
