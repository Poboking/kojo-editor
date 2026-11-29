/**
 * ERB **数据流**诊断（ERBDIAG-FLOW 车道；U5 未使用局部 + U6 未赋值先读 + U7 不可达代码）。
 *
 * 本单只做 **U5：未使用局部 `#DIM`**（BOARD ERBDIAG-FLOW ①）。U6 / U7 是后续单；
 * 模块结构按"同一文件内独立导出函数"留位，不把设计钉成只能跑 U5。
 *
 * ## U5 判定口径
 *
 * 某个 `#DIM` 声明的变量，**在它所属的函数体内零读**才报：
 * - 函数体外（顶层 / 全局）声明的一律不报（全局变量不归局部规则管）；
 * - 同名变量在别的函数里有读时**不猜**、不救本函数——只读所属函数体，不跨文件、不跨函数合并；
 * - 与 `#FUNCTION` 形参同名 ⇒ 形参遮蔽，局部声明不独立成立，不报。
 *
 * ## 路径可证才报，不可证即不报（fail-open 清单，逐条对应下面分支）
 *
 * ### 声明侧：整条声明不判（`declarationReportable`）
 * 1. **非 `#DIM` 族指令**：`#DIMS` / `#DIMF` / `#DIMSTR` / `#DIMCHAR` / `#DEFINE`
 *    —— 字符串 / 数组 / 常量形态，别名与间接写入语义静态层拿不到证据；
 * 2. **带修饰词**：`REF`（引用别名）/ `DYNAMIC`（动态数组）/ `OUT` / `CHARA` /
 *    `CHARADATA` / `GLOBAL` / `STATIC` / `LOCAL` / `CONST` / `NOINIT` / `SAVEDATA`
 *    —— 修饰词承载持久化 / 实体绑定 / 别名等本层不可证的语义；
 * 3. **数组 / 下标 / 逗号尺寸槽**：`ARR[10]` / `MAP:10:20` / `CHARA, 人物上限`；
 * 4. **顶层声明**：归属不到任何函数区间的 `#DIM`（全局 / 事件块外）；
 * 5. **形参同名**：声明名与本函数形参撞名（写位被形参遮蔽）。
 *
 * ### 读侧：出现即按已读（保守方向，宁漏勿误报）
 * 变量名落在下列任一「可能是读」的位置，都记为已读：
 * - `%NAME%` 成对展开；表达式 / 条件 / 赋值右侧内的引用；
 * - `#DIM` 声明行初始化表内对另一局部的引用（`#DIM OTHER = PEER` 里的 `PEER`）；
 * - 插值串 `@"…%NAME%…"` 内的引用（串体刷白、插值表达式段保留，判据同 `undefined-name.ts`）；
 * - `CALLFORM` / `TRYCALLFORM` 动态拼接行；`TRYCALL` / `TRYCCALL` 一族实参位；
 * - `SAVEDATA` / `LOADDATA` / `SAVEGLOBAL` / `LOADGLOBAL` 等存档装载族列名；
 * - 任何解析不成确定语句的行：记号命中即按已读（不替作者猜这行是不是散文）。
 *
 * 唯一明确不算读的位置：**纯标量赋值的左值基名**（`X = 0` / `X += 1` 的 `X`）。
 * 数组元素写位（`ARR[0] = 1`）所在的声明已在声明侧按数组形态 fail-open，不会走到这一步。
 *
 * ## 明记不做
 *
 * - **「未使用函数」不可证**：引擎按名直调 `@SYSTEM_TITLE` 一类，删了就断流程；
 *   本车道**不许**产函数级可达性诊断（U7 只做函数体内不可达代码，不做未使用函数）。
 *
 * ## 影子与登记纪律
 *
 * 1. **影子先行**：每条产出都带 `shadow: true`（宿主不画波浪线，测试 / MCP 可读），
 *    治理（U1 抑制 / U2 规则开关 + baseline）落地后才翻闸；
 * 2. 新码只加在 `diagnostic-copy.ts` 的 `LANE: flow` 段，并**同批**在本模块导出同名常量；
 * 3. 真语料误报读数必须过；本机语料不在盘时回执写「未实测」，合成夹具只证判据正确性，
 *    不许冒充真语料。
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
import { DIM_MODIFIERS, DIM_RE } from '@kojo/erb-vocab/control-flow';

/** 诊断码（问题面板 / 工具提示分组；稳定标识，不许带来源限定词） */
export const ERB_UNUSED_LOCAL_DIM = 'ERB_UNUSED_LOCAL_DIM' as const;

/** 本车道吃的东西：与 `offload.ts` 已算好的扫描产物同一份（不重复切行）。 */
export interface DataflowDiagnosticsInput {
  readonly path: string;
  readonly text: string;
  /** 全文按 EOL 切好的行（0 基数组，`lines[i]` = 第 i+1 行原文）；缺省由文本切出 */
  readonly lines?: readonly string[];
  /** 可判行（字符串内容与行内注释等长刷白后的代码视野）；缺省由行数组摊平 */
  readonly visible?: readonly VisibleCodeLine[];
}

/** 一枚归集到某函数下的可判局部声明 */
interface LocalDecl {
  /** 归一化大写名（查表键） */
  readonly upper: string;
  /** 原文写法（消息里展示） */
  readonly display: string;
  /** 声明行（1 基） */
  readonly line: number;
  /** 声明行原文（列区间定位用） */
  readonly raw: string;
}

const AT_SIGN = 0x40;
const COLON_HALF = 0x3a;
const COLON_FULL = 0xff1a;
const DOUBLE_QUOTE = 0x22;
const BACKSLASH = 0x5c;
const SEMICOLON = 0x3b;
const PERCENT = 0x25;

/**
 * 声明形态是否可判（U5 声明侧 fail-open 总闸）。
 *
 * 返回 `false` = 这条声明带别名 / 间接写入 / 数组 / 常量等本层不可证的形态，整条不判。
 * 判据与头注「声明侧」清单逐条对应；放宽一条都要先回头改那份清单。
 */
function declarationReportable(rawLine: string): boolean {
  const outer = rawLine.trim();
  const prefixLen = erbCodePrefixLength(outer);
  const trimmed = prefixLen === 0 ? outer : outer.slice(prefixLen);
  const matched = DIM_RE.exec(trimmed);
  if (matched === null) return false;
  // 清单 1：非 `#DIM` 族指令整族不判
  if (matched[1]!.toUpperCase() !== 'DIM') return false;

  const rest = matched[2]!.trim();
  // 清单 2：带修饰词（REF / DYNAMIC / OUT / CHARA / …）即 fail-open
  if (DIM_MODIFIERS.test(rest)) return false;

  const parsed = parseDimDeclaration(trimmed);
  if (parsed === null) return false;
  const name = parsed.name;
  const nameIdx = rest.indexOf(name);
  if (nameIdx < 0) return false;
  // 清单 3：名字头之后紧跟 `[` / `:` / `,`（数组下标 / 多维尺寸 / 逗号尺寸槽）
  const after = rest.slice(nameIdx + name.length);
  if (/^\s*[\[:，,]/.test(after)) return false;
  return true;
}

/**
 * 赋值行左值基名的归一化名；不是赋值形返回 `null`。
 *
 * 只认行首基名：允许其后紧跟索引链（`[..]` / `:..`），再之后是 `=` 或 `+=` 一类复合赋值。
 * 左值基名是**写位**，U5 不计为读；右侧 / 条件里的同名记号另行走读侧判定。
 */
function leadingAssignBaseUpper(code: string): string | null {
  const holder: { base: { start: number; end: number } | null } = { base: null };
  forEachDimNameRun(code, (s, e) => {
    // `forEachDimNameRun` 不支持回调中止：只记第一枚记号，后续轮次不许覆盖
    if (holder.base === null) holder.base = { start: s, end: e };
  });
  const base = holder.base;
  if (base === null) return null;

  let i = base.end;
  const n = code.length;
  while (i < n) {
    const c = code[i]!;
    if (c === ' ' || c === '\t' || c === '　') {
      i++;
      continue;
    }
    if (c === '[') {
      const close = code.indexOf(']', i);
      i = close >= 0 ? close + 1 : n;
      continue;
    }
    if (c === ':') {
      i++;
      continue;
    }
    break;
  }
  while (i < n && (code[i] === ' ' || code[i] === '\t' || code[i] === '　')) i++;

  const op = code[i];
  const isPlainAssign = op === '=' && code[i + 1] !== '=';
  const isCompoundAssign =
    op !== undefined && '+-*/%&|^'.includes(op) && code[i + 1] === '=';
  if (!isPlainAssign && !isCompoundAssign) return null;
  return normalizedUpper(code.slice(base.start, base.end));
}

/** 从 `open`（指向双引号）跳到闭引号**之后**；`\` 转义跳过下一字符；未闭合返回行尾 */
function skipQuoted(raw: string, open: number): number {
  for (let i = open + 1; i < raw.length; i++) {
    const code = raw.charCodeAt(i);
    if (code === BACKSLASH) {
      i++;
      continue;
    }
    if (code === DOUBLE_QUOTE) return i + 1;
  }
  return raw.length;
}

/** 把 `[from, to)` 刷成等长空格（列坐标口径不变） */
function blankRange(chars: string[], from: number, to: number): void {
  for (let i = from; i < to; i++) chars[i] = ' ';
}

/**
 * 行内字符串的**补齐屏蔽**：普通 `"…"` 整段刷白；`@"…%NAME%…"` 插值串只刷白串体，
 * `%…%` 插值表达式段保留为代码——插值里的变量引用按已读处理（判据与
 * `undefined-name.ts` 的 `maskQuotedLiterals` 同源；本层只复用同一套走位，不另立尺）。
 *
 * 行内 `;` 注释尾巴同样刷白；未闭合引号按"到行尾都是字符串"处理（那种文本引擎编译不过，
 * 刷白是安全方向）。返回 `null` = 本行既无转义串也无插值串，交给 `codeView()` 快路径。
 */
function maskInterpolationLiterals(raw: string): string | null {
  if (!raw.includes('\\"') && !raw.includes('@"')) return null;
  const chars = raw.split('');
  let i = 0;
  while (i < raw.length) {
    const code = raw.charCodeAt(i);
    if (code === SEMICOLON) {
      blankRange(chars, i, raw.length);
      break;
    }
    if (code !== DOUBLE_QUOTE) {
      i++;
      continue;
    }
    const interpolated = i > 0 && raw.charCodeAt(i - 1) === AT_SIGN;
    if (!interpolated) {
      const after = skipQuoted(raw, i);
      blankRange(chars, i + 1, after);
      i = after;
      continue;
    }
    // `@"…"`：串体刷白，`%…%` 插值段保留为代码（段内字符串照常刷白）
    let j = i + 1;
    let contentStart = j;
    while (j < raw.length) {
      const inner = raw.charCodeAt(j);
      if (inner === BACKSLASH) {
        j += 2;
        continue;
      }
      if (inner === PERCENT) {
        blankRange(chars, contentStart, j);
        j++;
        while (j < raw.length) {
          const exprCode = raw.charCodeAt(j);
          if (exprCode === DOUBLE_QUOTE) {
            const after = skipQuoted(raw, j);
            blankRange(chars, j + 1, after);
            j = after;
            continue;
          }
          j++;
          if (exprCode === PERCENT) break;
        }
        contentStart = j;
        continue;
      }
      if (inner === DOUBLE_QUOTE) {
        blankRange(chars, contentStart, j);
        j++;
        break;
      }
      j++;
    }
    if (j >= raw.length) blankRange(chars, contentStart, raw.length);
    i = j;
  }
  return chars.join('');
}

/** 在声明行原文里定位名字的 1 基半开列区间；定位不到则回落整行 */
function nameColumns(raw: string, upper: string): { start: number; end: number } {
  const holder: { found: { start: number; end: number } | null } = { found: null };
  forEachDimNameRun(raw, (s, e, _exact, needsFold) => {
    if (normalizedUpper(raw.slice(s, e), needsFold) === upper) {
      holder.found = { start: s, end: e };
      return false;
    }
  });
  const found = holder.found;
  if (found !== null) return { start: found.start + 1, end: found.end + 1 };
  return { start: 1, end: raw.length };
}

/**
 * 收集数据流诊断（**纯函数**：文本 + 已算好的行 / 可见行进、波浪线数据出）。
 *
 * 当前只产出 U5 一类；U6（未赋值先读）/ U7（不可达代码）后续在本模块加独立导出函数，
 * 不改动本入口的输入契约。
 */
export function collectDataflowDiagnostics(input: DataflowDiagnosticsInput): LineDecoration[] {
  const { path, text } = input;
  if (text.length === 0) return [];
  if (path !== undefined && !isErbDialectPath(path)) return [];

  const lines = input.lines ?? splitErbLines(text);
  const visible = input.visible ?? visibleCodeLineList(lines);
  const parsed = parseErbText(text, path ?? '<memory>', lines);

  if (parsed.functions.length === 0) return [];

  // 形参名集（按函数起始行归集；形参同名的局部声明在声明侧排除）
  const paramsByFn = new Map<number, Set<string>>();
  for (const fn of parsed.functions) {
    const set = new Set<string>();
    for (const param of fn.params) set.add(param.name.toUpperCase());
    paramsByFn.set(fn.startLine, set);
  }

  /** 归属函数：声明行落在 [startLine, endLine] 闭区间内；找不到 = 顶层 / 全局 */
  const ownerOf = (line: number) =>
    parsed.functions.find((fn) => fn.startLine <= line && line <= fn.endLine);

  // 可判局部声明按函数归集
  const localsByFn = new Map<number, LocalDecl[]>();
  for (const dim of parsed.dims) {
    const owner = ownerOf(dim.line);
    if (owner === undefined) continue; // 清单 4：顶层 / 全局不报
    const raw = lines[dim.line - 1] ?? '';
    if (!declarationReportable(raw)) continue; // 清单 1–3：fail-open 形态
    const upper = dim.name.toUpperCase();
    if (paramsByFn.get(owner.startLine)?.has(upper)) continue; // 清单 5：形参遮蔽
    const list = localsByFn.get(owner.startLine) ?? [];
    list.push({ upper, display: dim.name, line: dim.line, raw });
    localsByFn.set(owner.startLine, list);
  }

  const out: LineDecoration[] = [];

  for (const fn of parsed.functions) {
    const locals = localsByFn.get(fn.startLine);
    if (locals === undefined || locals.length === 0) continue;

    const localSet = new Set(locals.map((decl) => decl.upper));
    const read = new Set<string>();

    // 趟 1：函数体可见行扫描——任何可能是读的记号命中即记已读
    for (const lineInfo of visible) {
      if (lineInfo.line < fn.startLine || lineInfo.line > fn.endLine) continue;
      if (lineInfo.isDefinition) continue;
      const code = maskInterpolationLiterals(lineInfo.raw) ?? lineInfo.codeView();
      const lhsUpper = leadingAssignBaseUpper(code);
      // CALL 直系族：关键字后第一枚记号是被调函数名槽，不是变量读
      let callSlotTaken = !lineInfo.isCallLine;
      forEachDimNameRun(code, (s, e, _exact, needsFold) => {
        if (lineInfo.isCallLine && s < lineInfo.keywordEnd) return;
        if (!callSlotTaken) {
          callSlotTaken = true;
          return;
        }
        if (s > 0) {
          const prev = code.charCodeAt(s - 1);
          // `@NAME` 是函数调用写法；`:NAME` 是成员名（基名仍在上一枚记号上）
          if (prev === AT_SIGN || prev === COLON_HALF || prev === COLON_FULL) return;
        }
        const upper = normalizedUpper(code.slice(s, e), needsFold);
        if (!localSet.has(upper)) return;
        if (lhsUpper === upper) return; // 纯标量赋值左值：写位，不算读
        read.add(upper);
      });
    }

    // 趟 2：声明行初始化表内引用（`#` 行不在 visible 里，单独扫原文）
    for (const decl of locals) {
      forEachDimNameRun(decl.raw, (s, e, _exact, needsFold) => {
        const upper = normalizedUpper(decl.raw.slice(s, e), needsFold);
        if (upper === decl.upper) return;
        if (localSet.has(upper)) read.add(upper);
      });
    }

    // 趟 3：零读的局部声明出诊断
    for (const decl of locals) {
      if (read.has(decl.upper)) continue;
      const cols = nameColumns(decl.raw, decl.upper);
      out.push({
        line: decl.line,
        severity: 'warning',
        message: `局部变量「${decl.display}」在本函数体内声明后一直没有被读取：只写不读的变量可以删掉；若它由别名、动态数组等间接方式写入，请检查声明写法。`,
        startColumn: cols.start,
        endColumn: cols.end,
        code: ERB_UNUSED_LOCAL_DIM,
        shadow: true,
      });
    }
  }

  out.sort((a, b) => a.line - b.line || (a.startColumn ?? 0) - (b.startColumn ?? 0));
  return out;
}
