/**
 * ERB **数据流**诊断（ERBDIAG-FLOW 车道；U5 未使用局部 + U6 未赋值先读〔退役〕+ U7 不可达代码）。
 *
 * 三条腿在 `offload.ts` 的 flow 块里各自独立 `try/catch`；本模块按"同一文件内独立导出
 * 函数"组织，不为某一条规则钉死结构。
 *
 * ## U5 判定口径（未使用局部 `#DIM`，BOARD ①）
 *
 * 某个 `#DIM` 声明的变量，**在它所属的函数体内零读**才报：
 * - 函数体外（顶层 / 全局）声明的一律不报；同名变量在别的函数里有读时不猜、不救本函数；
 * - 与 `#FUNCTION` 形参同名 ⇒ 形参遮蔽，不报；
 * - 下标槽（`ARRAY:INDEX` / `CALLNAME:DADDY`）里的 INDEX / DADDY 按已读计。
 *
 * ## U6 判定口径（未赋值先读，definite assignment）——【退役 · 永不翻闸】
 *
 * 判据前提（未赋值先读是缺陷）在本方言引擎语义下不成立：未赋值变量读到数值 0 / 字串 ""
 * 是引擎正常行为。收集器永久零产出，证据见 `collectDefiniteAssignmentDiagnostics` 头注；
 * 码常量 `ERB_READ_BEFORE_ASSIGN` 仅保留给既有测试 / 历史引用，不进诊断登记表、不挂启用路径。
 *
 * ## U7 判定口径（不可达代码，BOARD ③）
 *
 * 同一分支内 RETURN 之后仍有可执行语句才报；分支栈隔离兄弟分支（一支 RETURN 不毒化
 * ELSEIF/ELSE 兄弟支与块后代码）；SIF 单行条件紧随的 RETURN 是条件返回，不置无条件
 * 返回标记。fail-open 放行面见收集器头注。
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
import { DIM_MODIFIERS, DIM_RE, classifyControlFlow } from '@kojo/erb-vocab/control-flow';

/** 诊断码（问题面板 / 工具提示分组；稳定标识，不许带来源限定词） */
export const ERB_UNUSED_LOCAL_DIM = 'ERB_UNUSED_LOCAL_DIM' as const;

/** 【退役】未赋值先读：判据前提不成立，永久零产出；常量仅保留给既有测试 / 历史引用 */
export const ERB_READ_BEFORE_ASSIGN = 'ERB_READ_BEFORE_ASSIGN' as const;

/** U7：同层 RETURN 之后仍有可执行语句（直线执行到不了） */
export const ERB_UNREACHABLE_CODE = 'ERB_UNREACHABLE_CODE' as const;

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
const DOUBLE_QUOTE = 0x22;
const BACKSLASH = 0x5c;
const SEMICOLON = 0x3b;
const PERCENT = 0x25;

/** 一枚声明的形态判据（U5 / U6 共用一份，不另起第二份解析） */
interface DeclShape {
  /** 可判：纯标量局部声明，未落入声明侧 fail-open 形态 */
  readonly reportable: boolean;
  /** 声明行带初值（`#DIM X = …`）；U6 视为已赋值 */
  readonly hasInit: boolean;
  /** 声明名（归一化前原文写法） */
  readonly name: string;
}

/**
 * 声明形态判据（U5 声明侧 fail-open 总闸，U6 候选筛选复用）。
 *
 * `reportable = false` = 这条声明带别名 / 间接写入 / 数组 / 常量等本层不可证的形态，整条不判。
 * 判据与头注「声明侧」清单逐条对应；放宽一条都要先回头改那份清单。
 */
function inspectDecl(rawLine: string): DeclShape {
  const skip: DeclShape = { reportable: false, hasInit: false, name: '' };
  const outer = rawLine.trim();
  const prefixLen = erbCodePrefixLength(outer);
  const trimmed = prefixLen === 0 ? outer : outer.slice(prefixLen);
  const matched = DIM_RE.exec(trimmed);
  if (matched === null) return skip;
  // 清单 1：非 `#DIM` 族指令整族不判
  if (matched[1]!.toUpperCase() !== 'DIM') return skip;

  const rest = matched[2]!.trim();
  // 清单 2：带修饰词（REF / DYNAMIC / OUT / CHARA / …）即 fail-open
  if (DIM_MODIFIERS.test(rest)) return skip;

  const parsed = parseDimDeclaration(trimmed);
  if (parsed === null) return skip;
  const name = parsed.name;
  const nameIdx = rest.indexOf(name);
  if (nameIdx < 0) return skip;
  // 清单 3：名字头之后紧跟 `[` / `:` / `,`（数组下标 / 多维尺寸 / 逗号尺寸槽）
  const after = rest.slice(nameIdx + name.length);
  if (/^\s*[\[:，,]/.test(after)) return skip;
  const initEq = after.search(/=(?![=])/);
  return { reportable: true, hasInit: initEq >= 0, name };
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

/** 行首 ASCII 语句关键字（大写归一；取不到 = 解析不成确定语句的行） */
function leadingKeyword(raw: string): string {
  const indent = raw.length - raw.trimStart().length;
  const m = /^[A-Za-z_][A-Za-z0-9_]*/.exec(raw.slice(indent));
  return m === null ? '' : m[0]!.toUpperCase();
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
    if (!inspectDecl(raw).reportable) continue; // 清单 1–3：fail-open 形态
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
          // `@NAME` 是函数调用写法；下标槽（`ARRAY:INDEX` / `CALLNAME:DADDY`）里的
          // INDEX / DADDY 是对局部的读，按已读计（与写位 `名:下标` 口径对齐）
          if (prev === AT_SIGN) return;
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

/* ============================== U6：未赋值先读 —— 判据不成立，退役（永不翻闸） ============================== */

/**
 * 【退役 · 永不翻闸】`ERB_READ_BEFORE_ASSIGN` 的前提是「未赋值先读是缺陷」，本方言
 * 引擎语义不支持这个前提，收集器永久零产出；码常量保留仅为闭集对账，不挂任何启用路径。
 *
 * ### 证据（仓内可查）
 * 1. `erb-parser/src/arity.ts:329-337` 引擎装载期口径：canDef 形参槽未写 `= 值`
 *    时，`ErbLoader` 合成 `SingleLongTerm(0)`（数值→0.0、字串→""）——作者不写初值，
 *    引擎替他补默认值；
 * 2. `eratw-adapter/src/conventions.ts:489,529` 调用槽口径：拿不到转发值的槽
 *    「永远是引擎默认 0 / 空串」；
 * 3. Emuera 官方文档《自作関数における引数指定》：省略初值时数值型→0、文字列型→
 *    空文字列（未设初值的默认代入）；
 * 4. 真语料普查（4,258 文件 / 437 万行）：459 命中 / 141 文件，抽样 20 条
 *    **19 误报 / 0 真阳 / 1 未决**；误报全是合法惯用法——守卫标志
 *    （`IF !FIRST_DRAW` / `IF GID`，读默认 0）、FOR 循环头计数器、
 *    `SPLIT` / `REGEXPMATCH` 输出槽、`VARSET` 复位、`DATAFORM` 三态文本插值。
 *
 * 数值读到 0、字串读到 "" 是引擎正常行为，不是可静态定罪的缺陷；治理通道也不许再翻闸。
 *
 * ### 明记不做（退役原因本身即结论）
 * 跨函数数据流、返回值语义、数组元素级、`REF` / `DYNAMIC` 别名形态。
 */
export function collectDefiniteAssignmentDiagnostics(_input: DataflowDiagnosticsInput): LineDecoration[] {
  return [];
}

/* ============================== U7：不可达代码（同层 RETURN 之后） ============================== */

/** RETURN 族：函数正常返回出口（RETURNF / RETURNFORM 同语义） */
const RETURN_FAMILY = new Set(['RETURN', 'RETURNF', 'RETURNFORM']);

/**
 * 不建边族：出现即整函数放行——跨层跳转 / TRY 异常跳转与清单族让「直线执行」假设失效。
 * 沿用既有保守口径：TRYGOTO / TRYJUMP / TRYCCALL 一族不建控制流边。
 */
const NON_LINEAR_FAMILY = new Set([
  'GOTO', 'GOTOFORM', 'JUMP', 'JUMPFORM', 'JUMPSTR',
  'TRYGOTO', 'TRYGOTOFORM', 'TRYJUMP', 'TRYJUMPFORM', 'TRYJUMPSTR',
  'TRYCGOTO', 'TRYCJUMP', 'TRYCJUMPFORM', 'TRYCJUMPSTR',
  'TRYCCALL', 'TRYCCALLFORM', 'TRYCCALLSTR',
  'TRYCALLLIST', 'TRYGOTOLIST', 'TRYJUMPLIST',
]);

/** 行内首枚记号的 1 基半开列区间；取不到记号则整行兜底 */
function firstTokenColumns(code: string): { start: number; end: number } {
  const holder: { cols: { start: number; end: number } | null } = { cols: null };
  forEachDimNameRun(code, (s, e) => {
    if (holder.cols === null) holder.cols = { start: s + 1, end: e + 1 };
  });
  if (holder.cols !== null) return holder.cols;
  const trimmed = code.trimEnd();
  return { start: 1, end: Math.max(1, trimmed.length) };
}

/**
 * U7 收集器：同一块（同层）内 RETURN 之后仍有可执行语句 → 报不可达。
 *
 * 与 U5/U6 同一套函数域归集与可见行扫描，不另起第二份；第三条腿在 `offload.ts` 的 flow
 * 块里独立 `try/catch`。本入口只产 U7 语义，不复用 `ERB_UNUSED_LOCAL_DIM` /
 * `ERB_READ_BEFORE_ASSIGN`。
 *
 * ### 口径
 * - 只报**同层直线可证**一类：同一分支内 RETURN 之后还有非空、非注释、非块收束
 *   （`ENDIF`/`NEXT`/`LOOP`/`WEND`/`ENDCATCH` 等）的语句；
 * - **分支栈**：每个开块压一枚分支状态；`ELSEIF`/`ELSE`/`CASE`/`CATCH` 开新兄弟分支，
 *   重置返回标记——一支里 RETURN **不毒化**兄弟分支，也不毒化块后代码；
 * - **SIF 单行条件**：`SIF <条件>` 只管紧随的那一行；紧随其后的 RETURN 是条件返回，
 *   不置无条件返回标记，之后同层语句可达；
 * - 分支词（ELSEIF/ELSE/CASE/CATCH）、收束词与下一枚 RETURN 出口本身不算不可达语句。
 *
 * ### fail-open 放行面（不可证即不报，逐条对应下面分支）
 * 1. **TRY 一族不建边**：`TRYGOTO`/`TRYJUMP`/`TRYCCALL` 及 FORM/STR/清单档——异常跳转
 *    让直线执行假设失效，函数内出现即整函数放行；
 * 2. **GOTO/JUMP 直跳**：跳转不是返回，本单不判，出现即放行；
 * 3. **RETURN 在分支块内**：仅毒化本分支，兄弟分支与块外语句不判（分支栈自然隔离）；
 * 4. **SELECTCASE/CASE 分支族**：分支汇合不可证，整函数放行；
 * 5. **解析不成确定语句的行**：关键字取不到，不替作者猜；
 * 6. **`[SKIPSTART]` 死区**：由可见行扫描整体剔除，不进本收集器。
 *
 * ### 明记不做
 * 跨函数可达性、未使用函数、循环回边后的不可达、`GOTO` 标签反查、返回值语义。
 */
export function collectUnreachableCodeDiagnostics(input: DataflowDiagnosticsInput): LineDecoration[] {
  const { path, text } = input;
  if (text.length === 0) return [];
  if (path !== undefined && !isErbDialectPath(path)) return [];

  const lines = input.lines ?? splitErbLines(text);
  const visible = input.visible ?? visibleCodeLineList(lines);
  const parsed = parseErbText(text, path ?? '<memory>', lines);
  if (parsed.functions.length === 0) return [];

  const out: LineDecoration[] = [];

  for (const fn of parsed.functions) {
    /** 分支栈：栈顶 = 当前所在分支；`returned` = 本分支是否已命中无条件 RETURN */
    const stack: Array<{ returned: boolean }> = [{ returned: false }];
    /** 被 fail-open 汇合点放行：后续不再判本函数 */
    let released = false;
    /** 上一枚可见行是 SIF 单行条件 → 紧随其后的 RETURN 按条件返回处理 */
    let pendingSif = false;

    for (const lineInfo of visible) {
      if (lineInfo.line < fn.startLine || lineInfo.line > fn.endLine) continue;
      if (lineInfo.isDefinition) continue;

      const kind = leadingKeyword(lineInfo.raw);
      const flow = classifyControlFlow(kind);

      // 解析不成确定语句的行：不猜，整函数放行
      if (kind === '') { released = true; pendingSif = false; continue; }
      // 跨层跳转 / TRY 一族：直线假设失效，整函数放行
      if (NON_LINEAR_FAMILY.has(kind)) { released = true; pendingSif = false; continue; }
      // SELECTCASE / CASE 分支族：分支汇合不可证，整函数放行
      if (flow !== null && flow.pair === 'select') { released = true; pendingSif = false; continue; }

      if (flow?.role === 'open') {
        stack.push({ returned: false });
      } else if (flow?.role === 'branch') {
        // 兄弟分支：前一支的 RETURN 不继承过来
        stack[stack.length - 1] = { returned: false };
      } else if (flow?.role === 'close') {
        if (stack.length > 1) stack.pop();
      }

      if (released) { pendingSif = false; continue; }

      const top = stack[stack.length - 1]!;
      // 本分支 RETURN 之后：分支词、收束词与下一枚 RETURN 出口本身不算不可达语句
      if (
        top.returned &&
        flow?.role !== 'branch' &&
        flow?.role !== 'close' &&
        !RETURN_FAMILY.has(kind)
      ) {
        const cols = firstTokenColumns(lineInfo.codeView());
        out.push({
          line: lineInfo.line,
          severity: 'warning',
          message: '这条语句位于同层 RETURN 之后，直线执行到不了这里；若是预留的跳转 / 异常分支，请核对控制流写法。',
          startColumn: cols.start,
          endColumn: cols.end,
          code: ERB_UNREACHABLE_CODE,
          shadow: true,
        });
      }

      // SIF 紧随的 RETURN 是条件返回：不置无条件返回标记
      if (RETURN_FAMILY.has(kind) && !pendingSif) top.returned = true;
      pendingSif = kind === 'SIF';
    }
  }

  out.sort((a, b) => a.line - b.line || (a.startColumn ?? 0) - (b.startColumn ?? 0));
  return out;
}
