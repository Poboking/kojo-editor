/**
 * ERB **数据流**诊断（ERBDIAG-FLOW 车道；U5 未使用局部 + U6 未赋值先读 + U7 不可达代码）。
 *
 * 现状：**U5**（未使用局部 `#DIM`，BOARD ①）与 **U6**（未赋值先读，BOARD ②）已落；
 * U7（不可达代码）是后续单。两条腿在 `offload.ts` 的 flow 块里各自独立 `try/catch`，
 * 本模块按"同一文件内独立导出函数"组织，不为某一条规则钉死结构。
 *
 * ## U5 判定口径
 *
 * 某个 `#DIM` 声明的变量，**在它所属的函数体内零读**才报：
 * - 函数体外（顶层 / 全局）声明的一律不报（全局变量不归局部规则管）；
 * - 同名变量在别的函数里有读时**不猜**、不救本函数——只读所属函数体，不跨文件、不跨函数合并；
 * - 与 `#FUNCTION` 形参同名 ⇒ 形参遮蔽，局部声明不独立成立，不报。
 *
 * ## U6 判定口径（definite assignment）
 *
 * 候选只限「函数内 `#DIM` 纯标量、声明行**无初值**」；形参、带初值声明、全局 / 函数外声明
 * 视为已赋值。只报**读发生在本函数内、且此前没有任何必经赋值路径**的位置。
 *
 * ### U6 fail-open 汇合点（不可证即放行，逐条对应 `collectDefiniteAssignmentDiagnostics` 分支）
 * 1. **分支汇合**：`IF/ELSEIF/ELSE`、`SELECTCASE/CASE`——只在某一支赋过值，块出口不外溢为
 *    必经赋值，后续读到一律放行；
 * 2. **循环体**：`FOR/NEXT`、`WHILE/WEND`、`REPEAT/REND`、`DO/LOOP`——可能零次迭代或中途
 *    退出，块内赋值不外溢；
 * 3. **TRY/CATCH 一族**：异常支可能在 TRY 体未跑完时接管，汇合点放行；
 * 4. **跳转 / 退出**：`GOTO`/`JUMP` 及其 FORM/STR 动态档、`TRYGOTO`/`TRYJUMP` 族、`BREAK`/
 *    `CONTINUE`/`RETURN`/`RESTART`/`THROW`——跨层跳转后路径不可证，整体放行；
 * 5. **间接调用**：`CALLFORM` 族、`CALLSTR`、`TRYCALL`/`TRYCCALL` 族等——别名 / 全局侧效
 *    改写本层无法证伪，命中即放行；
 * 6. **存档装载族**：`SAVEDATA`/`LOADDATA`/`SAVEGLOBAL`/`LOADGLOBAL`/`LOADVAR`/`LOADCHARA`/
 *    `SAVECHARA`——列名可能被引擎按别名持久化改写，命中即放行；
 * 7. **`%NAME%` 成对展开 / 插值串 `@"…%NAME%…"`**：表达式段里的引用按放行处理；
 * 8. **解析不成确定语句的行**：关键字取不到的行，记号命中即放行，不替作者猜。
 *
 * ### U6 明记不做
 * 跨函数数据流、返回值语义、数组元素级、`REF`/`DYNAMIC` 别名形态。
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

/** U6：函数内局部标量在被读取前没有一条必经赋值路径 */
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
const COLON_HALF = 0x3a;
const COLON_FULL = 0xff1a;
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

/* ============================== U6：未赋值先读（definite assignment） ============================== */

/**
 * 跨层跳转 / 退出语句：之后的赋值路径本层不可证，命中即把未赋值候选整体放行。
 * 名单口径：`symbols.ts` 的 `JUMP_FAMILY` 为底，补 FORM/STR 动态档与循环 / 函数退出词；
 * 不收 `TRYCCALL` 等开块异常语句（走块汇合快照，见下）。
 */
const JUMP_EXIT = new Set([
  'GOTO', 'GOTOFORM', 'JUMP', 'JUMPFORM', 'JUMPSTR',
  'TRYGOTO', 'TRYGOTOFORM', 'TRYJUMP', 'TRYJUMPFORM', 'TRYJUMPSTR',
  'TRYCGOTO', 'TRYCJUMP', 'TRYCJUMPFORM', 'TRYCJUMPSTR',
  'BREAK', 'CONTINUE', 'RETURN', 'RETURNF', 'RETURNFORM', 'RESTART', 'THROW',
]);

/** 间接调用族：调用方 / 被调方通过别名或全局侧效改写，本层无法证伪，命中即放行 */
const INDIRECT_CALL = new Set([
  'CALLFORM', 'CALLFORML', 'CALLFORMS', 'CALLFORMF', 'CALLFORMC', 'CALLSTR', 'CALLTRAIN',
  'TRYCALL', 'TRYCALLFORM', 'TRYCALLSTR', 'TRYCALLF',
  'TRYCCALL', 'TRYCCALLFORM', 'TRYCCALLSTR',
  'CALLEVENT', 'CALLSHARP',
]);

/** 存档 / 装载族：列名可能被引擎按别名持久化改写，命中即放行 */
const STORAGE_FAMILY = new Set([
  'SAVEDATA', 'LOADDATA', 'SAVEGLOBAL', 'LOADGLOBAL', 'LOADVAR', 'LOADCHARA', 'SAVECHARA',
]);

/** 行首 ASCII 语句关键字（大写归一；取不到 = 解析不成确定语句的行） */
function leadingKeyword(raw: string): string {
  const indent = raw.length - raw.trimStart().length;
  const m = /^[A-Za-z_][A-Za-z0-9_]*/.exec(raw.slice(indent));
  return m === null ? '' : m[0]!.toUpperCase();
}

/**
 * U6 收集器：函数内「无初值局部标量，被读取前没有一条必经赋值路径」。
 *
 * 与 U5 同一套函数域归集与记号扫描，不另起第二份；两条腿在 `offload.ts` 的 flow 块里
 * 各自独立 `try/catch`。本入口只产 U6 语义，不复用 `ERB_UNUSED_LOCAL_DIM`。
 *
 * ### 口径
 * - 候选：函数内 `#DIM` 纯标量、声明行**无初值**；形参、带初值声明、全局 / 函数外声明视为已赋值；
 * - 直线路径上，赋值左值在右侧读取判过之后才提升为「已赋值」；
 * - 块汇合（IF/ELSE、SELECTCASE、FOR/WHILE/REPEAT/DO、TRY/CATCH）按快照保守处理：
 *   块内赋值不外溢到块外；分支之间互不继承；块出口取不到必经赋值 ⇒ 放行；
 * - 跳转 / 退出、间接调用、存档族、`%NAME%` 成对展开 / 插值串、解析不成句的行：
 *   候选记号命中即放行（fail-open，不猜）。
 *
 * ### 明记不做
 * 跨函数数据流、返回值语义、数组元素级、`REF` / `DYNAMIC` 别名形态。
 */
export function collectDefiniteAssignmentDiagnostics(input: DataflowDiagnosticsInput): LineDecoration[] {
  const { path, text } = input;
  if (text.length === 0) return [];
  if (path !== undefined && !isErbDialectPath(path)) return [];

  const lines = input.lines ?? splitErbLines(text);
  const visible = input.visible ?? visibleCodeLineList(lines);
  const parsed = parseErbText(text, path ?? '<memory>', lines);

  if (parsed.functions.length === 0) return [];

  const paramsByFn = new Map<number, Set<string>>();
  for (const fn of parsed.functions) {
    const set = new Set<string>();
    for (const param of fn.params) set.add(param.name.toUpperCase());
    paramsByFn.set(fn.startLine, set);
  }

  const ownerOf = (line: number) =>
    parsed.functions.find((fn) => fn.startLine <= line && line <= fn.endLine);

  // U6 候选按函数归集：可判标量且无初值、不与形参撞名
  const candidatesByFn = new Map<number, LocalDecl[]>();
  for (const dim of parsed.dims) {
    const owner = ownerOf(dim.line);
    if (owner === undefined) continue;
    const raw = lines[dim.line - 1] ?? '';
    const shape = inspectDecl(raw);
    if (!shape.reportable || shape.hasInit) continue;
    const upper = dim.name.toUpperCase();
    if (paramsByFn.get(owner.startLine)?.has(upper)) continue;
    const list = candidatesByFn.get(owner.startLine) ?? [];
    list.push({ upper, display: dim.name, line: dim.line, raw });
    candidatesByFn.set(owner.startLine, list);
  }

  const out: LineDecoration[] = [];

  for (const fn of parsed.functions) {
    const candidates = candidatesByFn.get(fn.startLine);
    if (candidates === undefined || candidates.length === 0) continue;

    const candidateSet = new Set(candidates.map((decl) => decl.upper));
    const displayByUpper = new Map(candidates.map((decl) => [decl.upper, decl.display]));
    /** 本路径上已被必经赋值的候选 */
    let assigned = new Set<string>();
    /** 被 fail-open 汇合点放行的候选：后续不再判 */
    const released = new Set<string>();
    /** 块快照栈：开块时存进入口赋值集，分支 / 块出口按快照保守回滚 */
    const blockStack: Array<Set<string>> = [];

    const releaseUnassigned = () => {
      for (const decl of candidates) {
        if (!assigned.has(decl.upper)) released.add(decl.upper);
      }
    };

    for (const lineInfo of visible) {
      if (lineInfo.line < fn.startLine || lineInfo.line > fn.endLine) continue;
      if (lineInfo.isDefinition) continue;

      const kind = leadingKeyword(lineInfo.raw);
      const role = classifyControlFlow(kind)?.role;
      if (role === 'open') {
        blockStack.push(new Set(assigned));
      } else if (role === 'branch') {
        const snap = blockStack[blockStack.length - 1];
        assigned = snap !== undefined ? new Set(snap) : new Set();
      } else if (role === 'close') {
        blockStack.pop();
        // 块汇合点：只在块内赋过值的候选不外溢为「必经赋值」，后续读到一律放行
        releaseUnassigned();
      }

      // 跳转 / 退出：之后路径不可证 ⇒ 整体放行，本行不再继续判读
      if (JUMP_EXIT.has(kind)) {
        releaseUnassigned();
        continue;
      }
      // 间接调用 / 存档族：候选命中即放行
      if (INDIRECT_CALL.has(kind) || STORAGE_FAMILY.has(kind)) releaseUnassigned();

      const code = maskInterpolationLiterals(lineInfo.raw) ?? lineInfo.codeView();
      const lhsUpper = leadingAssignBaseUpper(code);
      let callSlotTaken = !lineInfo.isCallLine;
      forEachDimNameRun(code, (s, e, _exact, needsFold) => {
        if (lineInfo.isCallLine && s < lineInfo.keywordEnd) return;
        if (!callSlotTaken) {
          callSlotTaken = true;
          return;
        }
        if (s > 0) {
          const prev = code.charCodeAt(s - 1);
          if (prev === AT_SIGN || prev === COLON_HALF || prev === COLON_FULL) return;
        }
        const upper = normalizedUpper(code.slice(s, e), needsFold);
        if (!candidateSet.has(upper)) return;
        if (lhsUpper === upper) return; // 写位，不算读
        if (released.has(upper)) return;

        const prevCh = s > 0 ? code.charCodeAt(s - 1) : 0;
        const nextCh = e < code.length ? code.charCodeAt(e) : 0;
        // `%NAME%` 成对展开 / 插值段：放行
        if (prevCh === PERCENT || nextCh === PERCENT) {
          released.add(upper);
          return;
        }
        // 解析不成确定语句的行：不猜，放行
        if (kind === '') {
          released.add(upper);
          return;
        }
        if (INDIRECT_CALL.has(kind) || STORAGE_FAMILY.has(kind)) {
          released.add(upper);
          return;
        }
        if (!assigned.has(upper)) {
          out.push({
            line: lineInfo.line,
            severity: 'warning',
            message: `局部变量「${displayByUpper.get(upper) ?? upper}」在被读取前，本函数体内没有一条必经的赋值路径；分支 / 循环 / 异常 / 跳转等汇合点本检查不猜，若确有赋值请核对写法。`,
            startColumn: s + 1,
            endColumn: e + 1,
            code: ERB_READ_BEFORE_ASSIGN,
            shadow: true,
          });
        }
      });

      // 赋值左值在右侧读取判过之后提升为已赋值
      if (lhsUpper !== null && candidateSet.has(lhsUpper)) assigned.add(lhsUpper);
    }
  }

  out.sort((a, b) => a.line - b.line || (a.startColumn ?? 0) - (b.startColumn ?? 0));
  return out;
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
 * - 只报**同层直线可证**一类：同一块（同层）内 RETURN 之后还有非空、非注释、非块收束
 *   （`ENDIF`/`NEXT`/`LOOP`/`WEND`/`ENDCATCH` 等）的语句；
 * - 块深度按 `classifyControlFlow` 的 open/branch/close 角色维护；RETURN 记录所在深度，
 *   深度回落过该深度即重置；分支词（ELSEIF/ELSE/CASE/CATCH）与收束词不算不可达语句。
 *
 * ### fail-open 放行面（不可证即不报，逐条对应下面分支）
 * 1. **TRY 一族不建边**：`TRYGOTO`/`TRYJUMP`/`TRYCCALL` 及 FORM/STR/清单档——异常跳转
 *    让直线执行假设失效，函数内出现即整函数放行；
 * 2. **GOTO/JUMP 直跳**：跳转不是返回，本单不判，出现即放行；
 * 3. **RETURN 在分支块内**：IF 支里的 RETURN 不影响块外语句（深度模型自然隔离，不另报）；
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
    let depth = 0;
    /** 最近一枚 RETURN 所在深度；-1 = 尚未出现 RETURN */
    let returnDepth = -1;
    /** 被 fail-open 汇合点放行：后续不再判本函数 */
    let released = false;

    for (const lineInfo of visible) {
      if (lineInfo.line < fn.startLine || lineInfo.line > fn.endLine) continue;
      if (lineInfo.isDefinition) continue;

      const kind = leadingKeyword(lineInfo.raw);
      const flow = classifyControlFlow(kind);

      // 解析不成确定语句的行：不猜，整函数放行
      if (kind === '') { released = true; continue; }
      // 跨层跳转 / TRY 一族：直线假设失效，整函数放行
      if (NON_LINEAR_FAMILY.has(kind)) { released = true; continue; }
      // SELECTCASE / CASE 分支族：分支汇合不可证，整函数放行
      if (flow !== null && flow.pair === 'select') { released = true; continue; }

      if (flow?.role === 'open') {
        depth++;
      } else if (flow?.role === 'close') {
        depth = Math.max(0, depth - 1);
        if (depth < returnDepth) returnDepth = -1;
      }

      if (released) continue;

      // 同层 RETURN 之后：分支词、收束词与下一枚 RETURN 出口本身不算不可达语句
      if (
        returnDepth >= 0 &&
        depth === returnDepth &&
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

      if (RETURN_FAMILY.has(kind)) returnDepth = depth;
    }
  }

  out.sort((a, b) => a.line - b.line || (a.startColumn ?? 0) - (b.startColumn ?? 0));
  return out;
}
