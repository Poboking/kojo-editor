import { splitEolLines } from '@kojo/plugin-api/eol';
import type {
  EditorCallHierarchyGroup,
  EditorCallHierarchySite,
  EditorCallHierarchySymbol,
  EditorRenameEdit,
  EditorRenameRelated,
  EditorRenameResult,
  EditorRenameTarget,
  EditorRenameTargetResult,
  EditorCodeLens,
  EditorSymbolLocation,
  EditorWorkspaceSymbol,
  EnclosingMode,
  ErbFile,
  ErbFunction,
  ErbFunctionRef,
  ErbIndex,
  ErbLabel,
  ErbReference,
  ErbScopeStamp,
} from '@kojo/plugin-api';
import {
  CANDIDATE_BUDGETS,
  MODEL_TOKEN_CLASS,
  basename,
  candidateBudget,
  candidateRank,
  enclosingAt,
  enclosingChainAt,
  pathInScope,
  symbolTokenAt,
} from '@kojo/plugin-api';
import { isErbDimNameChar, parseDimDeclaration, parseErbText, parseLabelDefinition } from './scanner';
import {
  codeViewOf,
  dimNameRunAt,
  dimReferencesOf,
  erbReferenceLocationsAt,
  dimNameShapesOf,
  forEachDimRef,
  functionNameTokenAt,
  referencesOf,
  scanDimRefs,
  visibleCodeLines,
} from './references';
import { dimDeclarationSitesOf, localDimShadowSpansOf } from './dim-index';
import { LABEL_NAME_CHAR_RE } from './completion';

/**
 * 位置 → 符号（B0，2026-10-15 语言服务批）。
 *
 * 全仓此前**没有任何**"位置 → 符号"的方法——definition / hover / highlight 三条线
 * 都得先回答"光标处是哪个函数"。本模块把这件事做成**纯函数**：索引进、符号出，
 * 不读盘、不碰工程状态，因此可被单测钉死，也可同时跑在 Node 与 WebView。
 *
 * 两条口径都刻意**复用 `ErbIndex` 既有结构**（不新造第二张表——第二张表就是漂移源）：
 * - 包围反查走 `files[path].functions` 的 `startLine/endLine`（`endLine` 由 scanner
 *   收紧成"下一个定义前一行"，故区间**互不重叠**）；判据本身**不在这里写**
 *   （W7 NAV-SCOPE：单源 `plugin-api/semantic-locate.ts` 的 `enclosingAt`）；
 * - 引用反查走 `byName`（"未定义函数"的判据 = `byName` 缺失，不另立标准）。
 */

/**
 * 包围该行的函数定义（1 基行号）。找不到 → `undefined`。
 *
 * **归属判据不在本文件**：区间包含与平局折法单源于 `@kojo/plugin-api` 的
 * `enclosingAt`（W7 NAV-SCOPE 批：同一行此前有四份判据四个答案，见该文件头注）。
 * 本模块只做**索引通道**的接线——按路径取文件、将 `mode` 原样传下去。
 *
 * 边界（逐条有测试）：
 * - `line` 非有限数 / 小于 1 → `undefined`（**不夹取**：把过期行号静默夹到附近，
 *   会把"位置失效"伪装成"命中旁边那个函数"，比不给答案更危险）；
 * - 行号超过文件行数 / 文件不在索引里 / 空文件（无 `@`）→ `undefined`；
 * - 一行落在两个区间上（理论上不发生——区间互不重叠）时取 `startLine` **较大**者
 *   （最近的 enclosing 定义，即 `innermost` 模式），保留为防御性口径。
 *
 * `mode` 是**显式模式参数**而不是第二份实现：大纲/跳状态/调用层级要最内层（缺省），
 * "这一行属于哪个外层块"那类消费者传 `outermost`。
 */
export function functionAt(
  index: ErbIndex,
  path: string,
  line: number,
  mode: EnclosingMode = 'innermost',
): ErbFunction | undefined {
  if (!Number.isFinite(line)) return undefined;
  const n = Math.trunc(line);
  if (n < 1) return undefined;
  const file = index?.files?.get(path);
  if (!file) return undefined;
  return functionInFile(file, n, mode);
}

/**
 * 单个解析结果内包围该行的函数（`functionAt` 的**唯一**内核，2026-10-16 语言服务批
 * 起同时服务标签导航——`definitionTargetsAt` 的输入是**缓冲区文本**（脏缓冲也要给
 * 正确答案），包围判定对"索引里的那份"与"刚 parse 出来的这份"必须是同一条逻辑）。
 */
export function functionInFile(
  file: ErbFile,
  line: number,
  mode: EnclosingMode = 'innermost',
): ErbFunction | undefined {
  return enclosingAt(file?.functions ?? [], line, mode);
}

/**
 * 归属**链**（外→内）：一次解析结果里包住该行的全部函数定义。
 * 面包屑与吸顶那类"要完整链"的消费者从这里取，别再去扫 `file.functions`
 * （扫一遍就是第五份判据）。
 */
export function functionChainInFile(file: ErbFile, line: number): ErbFunction[] {
  return enclosingChainAt(file?.functions ?? [], line);
}

/**
 * 跳转系语句：行首关键字后的**第一个记号**是标签目标（`*CALLFORM` 与变量世界不在此列）。
 * 导出给 `label-lens.ts`（T12 标签引用计数）——"哪条语句的槽位是标签名"只有这一张表，
 * 转到定义（`labelTargetAt`）与引用计数各写一份必然漂移（表现："转定义跳得过去、
 * 引用数却是 0"）。
 */
export const JUMP_FAMILY: ReadonlySet<string> = new Set(['JUMP', 'GOTO', 'TRYJUMP', 'TRYGOTO']);

/**
 * 行首跳转系关键字的结束偏移（0 基；非跳转行 = -1）。
 * 缩进口径与 `scanFileRefs` 的 `keywordEnd` 同一条（行首空白 + 关键字长度）。
 */
function jumpKeywordEndOf(lineText: string): number {
  const indent = lineText.length - lineText.trimStart().length;
  const lead = /^[A-Za-z_]+/.exec(lineText.slice(indent));
  if (!lead || !JUMP_FAMILY.has(lead[0]!.toUpperCase())) return -1;
  return indent + lead[0]!.length;
}

/**
 * 标签槽名字尺：与定义侧（`parseLabelDefinition`）/ 补全标签槽同一枚真源
 * （`completion.ts` 的 `LABEL_NAME_CHAR_RE`，非空白、非 `;`）。**不**用契约
 * `MODEL_TOKEN_CLASS` 记号尺——它在全角 `＿` / `「」` / `！` 等标签合法字符处下刀，
 * 把全名截成前缀（转定义落空、引用计数 0）。`LABEL_NAME_FULL`（下方）仍记号尺，
 * 只服务改名判据（着色 / 改名腿不动）。
 *
 * 懒构造：`completion.ts` 反向引用本模块（`dimDeclarationOf` 等），存在模块循环；
 * 顶层就读 `LABEL_NAME_CHAR_RE` 会在初始化序上拿到未绑定值，故跑名正则在调用时现造。
 */
const labelNameRunRe = (): RegExp => new RegExp(`^${LABEL_NAME_CHAR_RE.source}+`, 'u');
/** 改名新名字形校验（记号尺：字母 / 数字 / 半角下划线；改名腿口径本批不动） */
const LABEL_NAME_FULL = new RegExp(`^${MODEL_TOKEN_CLASS}+$`, 'u');
/** 纯数字名字不认：`GOTO 123` 在引擎里与行号目标有歧义，不替作者裁决 */
const LABEL_NAME_DIGITS = /^\p{N}+$/u;
/** 前导动态记号：目标第一位就是表达式 / 调用 / 串记号 ⇒ 不是裸标签名，不猜（与 `label-targets.ts` 同口径） */
const LABEL_LEADING_DYNAMIC_RE = /^[@%"'({[]/u;
/** 跑名内部的动态边界记号：成员访问冒号、调用 / 花括号 / 方括号、串 / 插值记号；切到记号前交 after 守卫。 */
const LABEL_DYNAMIC_BOUNDARY_RE = /[(){[\]"%@:：]/u;

/** 行内一段裸标识符（0 基半开区间） */
interface LineToken {
  readonly text: string;
  readonly start: number;
  readonly end: number;
}

/**
 * 关键字结束偏移之后的**裸标签目标**（行内 0 基区间）：之后只许空白，目标必须是整段标签名。
 * 动态形态（`(X)` / `{X}` / `%X%` / `"X"`）与成员访问（`FLAG:X`）一律 `null`——不猜。
 * 切分尺 = 标签槽真源 `LABEL_NAME_CHAR_RE`（与 `label-targets.ts` 同一套边界守卫）。
 */
function labelSlotTokenAt(lineText: string, keywordEnd: number): LineToken | null {
  let i = keywordEnd;
  while (i < lineText.length) {
    const ch = lineText[i]!;
    if (ch !== ' ' && ch !== '\t' && ch !== '\u3000') break;
    i++;
  }
  const run = labelNameRunRe().exec(lineText.slice(i));
  if (!run) return null;
  const boundaryRel = run[0]!.search(LABEL_DYNAMIC_BOUNDARY_RE);
  const end = i + (boundaryRel >= 0 ? boundaryRel : run[0]!.length);
  const name = lineText.slice(i, end);
  if (LABEL_LEADING_DYNAMIC_RE.test(name)) return null;
  const after = lineText[end];
  if (after === ':' || after === '：') return null;
  if (after === '(' || after === ')' || after === '{' || after === '}' || after === '[' || after === ']' || after === '"' || after === '%' || after === '@') return null;
  return { text: name, start: i, end };
}

/**
 * 跳转系语句的**裸标签目标**（行内 0 基区间）。
 * 动态形态（`(X)` / `{X}` / `%X%` / `"X"`）与成员访问（`FLAG:X`）一律 `null`——不猜。
 */
function jumpSlotOf(lineText: string): LineToken | null {
  const keywordEnd = jumpKeywordEndOf(lineText);
  if (keywordEnd < 0) return null;
  return labelSlotTokenAt(lineText, keywordEnd);
}

/** 光标是否落在跳转槽的目标记号上（含词尾后一格） */
function jumpSlotAt(lineText: string, column: number): LineToken | null {
  if (!Number.isFinite(column)) return null;
  const slot = jumpSlotOf(lineText);
  if (!slot) return null;
  const col0 = Math.trunc(column) - 1;
  return col0 >= slot.start && col0 <= slot.end ? slot : null;
}

/**
 * 光标是否落在 `$` 定义行的标签名上（含词尾后一格；名字形状不设限——判"这里不是函数名"
 * 不该依赖名字能不能作跳转目标）。
 */
function labelDefinitionAt(lineText: string, column: number): LineToken | null {
  if (!Number.isFinite(column)) return null;
  const indent = lineText.length - lineText.trimStart().length;
  const trimmed = lineText.trimStart();
  if (!trimmed.startsWith('$')) return null;
  const name = parseLabelDefinition(trimmed);
  if (name === undefined) return null;
  // parseLabelDefinition 允许 `$ NAME`：名字起点 = `$` 之后第一个非空白列（与其 trim 口径一致）
  let start = indent + 1;
  while (start < lineText.length && /\s/.test(lineText[start]!)) start++;
  const end = start + name.length;
  if (lineText.slice(start, end) !== name) return null;
  const col0 = Math.trunc(column) - 1;
  return col0 >= start && col0 <= end ? { text: name, start, end } : null;
}

/** 一处标签出现（定义或跳转目标）；行列 1 基、`endColumn` 不含端点（与 Monaco Range 同口径） */
export interface ErbLabelOccurrence {
  /** 原文（大小写随各处写法） */
  readonly name: string;
  readonly normalizedName: string;
  readonly filePath: string;
  readonly line: number;
  readonly column: number;
  readonly endColumn: number;
  /** `definition` = `$` 定义行；`jump` = JUMP/GOTO 系的目标槽 */
  readonly kind: 'definition' | 'jump';
}

/** 标签入口的两种形态 */
export type ErbLabelEntry = 'definition' | 'jump';

/**
 * 光标是否落在**标签入口**上（不要求标签真的存在）：
 * - `definition`：`$` 定义行的名字上（名字形状不设限）；
 * - `jump`：跳转系关键字之后的整个目标一侧（含 `(X)` / `FLAG:X` 这类动态目标）。
 *
 * 改名与转到定义都用它挡住"跳转目标被当成函数名"——`GOTO (ALPHA)` 里的 ALPHA
 * 是表达式不是函数引用，哪怕 ALPHA 恰好是函数名（跳转目标不猜，宁可不改）。
 */
export function labelEntryAt(lineText: string, column: number): ErbLabelEntry | null {
  if (labelDefinitionAt(lineText, column) !== null) return 'definition';
  if (jumpSlotAt(lineText, column) !== null) return 'jump';
  const keywordEnd = jumpKeywordEndOf(lineText);
  if (keywordEnd < 0 || !Number.isFinite(column)) return null;
  return Math.trunc(column) - 1 >= keywordEnd ? 'jump' : null;
}

/**
 * 光标处标签的**函数局部作用域读数**：同名定义与跳转目标的全部出现。
 *
 * 入口只有两个（都能证明"这个记号是标签"）：
 * - `$` 定义行上的名字；
 * - JUMP/GOTO 系目标槽里的裸标识符，且**本函数内确有**同名标签。
 *
 * 跳转目标无同名标签（动态表达式 / 拼错 / 跨函数）⇒ `null`，调用方给空结果——标签是
 * 函数局部作用域，跨函数同名各归各的；`GOTO ALPHA` 与函数 `ALPHA` 毫无关系。
 * `siblingNames` 供改名查重（同函数内其它标签，大小写不敏感、去重、保留原形）。
 */
export interface ErbLabelScope {
  /** 命中的标签名（定义侧原形，无定义时来自跳转目标） */
  readonly name: string;
  readonly normalizedName: string;
  /** 所属函数定义行（1 基）——标签作用域的唯一边界 */
  readonly functionStartLine: number;
  readonly occurrences: readonly ErbLabelOccurrence[];
  /** 同函数内其它标签名（不含自己；改名不能撞上它们） */
  readonly siblingNames: readonly string[];
}

/**
 * 光标处标签 → 本函数内的全部出现（**纯函数**：缓冲区文本进、作用域出；脏缓冲也正确）。
 *
 * 数据面只有 `parseErbText` 的 `labels`（定义）+ 同一函数行区间内的跳转槽（目标），
 * `[SKIPSTART]…[SKIPEND]` 一律不计（引擎不编译）。位置不构成标签入口 / 本函数没有
 * 同名标签 ⇒ `null`，**不猜、不抛**。
 */
export function labelScopeAt(
  text: string,
  path: string,
  line: number,
  column: number,
): ErbLabelScope | null {
  if (!Number.isFinite(line) || !Number.isFinite(column)) return null;
  const n = Math.trunc(line);
  if (n < 1) return null;
  const lines = splitEolLines(text);
  const lineText = lines[n - 1];
  if (lineText === undefined) return null;
  const entry = labelDefinitionAt(lineText, column) ?? jumpSlotAt(lineText, column);
  if (!entry) return null;
  // 形状不整的名字（前导 / 内含动态边界记号）与裸数字（引擎里与行号目标有歧义）无从证明跳转，
  // 也不该改：不认。标签槽切分跟定义侧标签尺（含全角 `＿` / `「」` / `！`），不借记号尺。
  if (
    LABEL_NAME_DIGITS.test(entry.text) ||
    LABEL_LEADING_DYNAMIC_RE.test(entry.text) ||
    LABEL_DYNAMIC_BOUNDARY_RE.test(entry.text)
  ) {
    return null;
  }
  const upper = entry.text.toUpperCase();
  const file = parseErbText(text, path);
  const fn = functionInFile(file, n);
  if (!fn) return null;
  const sameFunction = (file.labels ?? []).filter((label) => label.functionStartLine === fn.startLine);
  const own = sameFunction.find((label) => label.name.toUpperCase() === upper);
  if (!own) return null;

  const occurrences: ErbLabelOccurrence[] = [];
  const seen = new Set<string>();
  const push = (kind: ErbLabelOccurrence['kind'], atLine: number, token: LineToken): void => {
    const key = `${atLine}\u0000${token.start}`;
    if (seen.has(key)) return;
    seen.add(key);
    occurrences.push({
      name: token.text,
      normalizedName: upper,
      filePath: path,
      line: atLine,
      column: token.start + 1,
      endColumn: token.end + 1,
      kind,
    });
  };

  // 定义：同函数内同名（重复声明各算一条）
  for (const label of sameFunction) {
    if (label.name.toUpperCase() !== upper) continue;
    const raw = lines[label.line - 1];
    if (raw === undefined) continue;
    const indent = raw.length - raw.trimStart().length;
    const at = raw.indexOf(label.name, indent + 1);
    if (at < 0) continue;
    push('definition', label.line, { text: label.name, start: at, end: at + label.name.length });
  }

  // 跳转目标：本函数行区间内的可见行（跳过区 / 注释 / 指令行 / 定义行一概不进）
  let inSkipBlock = false;
  const lastLine = Math.min(fn.endLine, lines.length);
  for (let i = fn.startLine; i <= lastLine; i++) {
    const raw = lines[i - 1]!;
    const trimmed = raw.trim();
    if (inSkipBlock) {
      if (trimmed === '[SKIPEND]') inSkipBlock = false;
      continue;
    }
    if (trimmed === '[SKIPSTART]') {
      inSkipBlock = true;
      continue;
    }
    if (trimmed.length === 0) continue;
    const first = trimmed[0]!;
    if (first === ';' || first === '#' || first === '$' || first === '@') continue;
    const slot = jumpSlotOf(raw);
    if (!slot || slot.text.toUpperCase() !== upper) continue;
    push('jump', i, slot);
  }

  occurrences.sort((a, b) => a.line - b.line || a.column - b.column);

  const siblingNames: string[] = [];
  const seenSiblings = new Set<string>();
  for (const label of sameFunction) {
    const sibling = label.name.toUpperCase();
    if (sibling === upper || seenSiblings.has(sibling)) continue;
    seenSiblings.add(sibling);
    siblingNames.push(label.name);
  }
  return {
    name: own.name,
    normalizedName: upper,
    functionStartLine: fn.startLine,
    occurrences,
    siblingNames,
  };
}

/**
 * 光标下的函数**引用** → 定义位置列表（转到定义的数据面）。
 *
 * 三条腿（2026-10-19 W-2 起）：
 * - **标签定义腿**：光标在 `$` 定义行名字上 → 本函数内同名标签（重复定义全给）；
 * - **标签跳转腿**：记号在 JUMP/GOTO 系语句的名字槽里（裸标识符）→ 当前函数内的同名
 *   `$` 标签（函数局部作用域；找不到 = 空数组，不猜、也不落函数名——`GOTO ALPHA`
 *   是跳转不是调用）；
 * - **函数腿**（原有）：记号整串在项目索引 `byName` 里 → 它的**全部**定义（重名函数
 *   多处定义都给，由宿主/Monaco 呈现；此处不替作者裁决哪一个是"对的那个"）。
 *
 * **未收录 → 空数组**（"未定义函数"的判据就是 `byName` 缺失，不猜、不新造表）。
 * 因此本函数对"变量名 / 关键字 / 散文"一律不给答案：那些记号根本不在 `byName` 里。
 *
 * 取词尺 = `references.ts` 的 `functionNameTokenAt`（契约 `MODEL_TOKEN_CLASS` 那把 Unicode
 * 尺 + 成员冒号退让，**与 `erbReferenceLocationsAt` 是同一个函数**，不是"同一把尺子"的
 * 两种写法）。F12-TOKEN 2026-10-19 起不再用 ASCII 尺：真实语料 25,003 条含 CJK 的
 * `@` 定义名上，ASCII 尺在 50,006 个名字点位里只答得出 61 次（0.12%）——中文函数名的
 * F12 事实上是瞎的；中文散文那一侧的代价是 1,269,664 个散文点位里新增 1,384 次可跳
 * （0.11%），而每一次的落点都是"光标下那一整串恰好是某个函数的名字"。
 * 优先序仍由本函数的**一条链**裁决：标签腿 →（标签入口但作用域不成立 ⇒ 不给）→ 函数腿。
 *
 * 纯函数：只读入参索引，`text` 只用来切行与（仅标签入口命中时）parse 出标签表。
 */
export function definitionTargetsAt(
  index: ErbIndex,
  path: string,
  text: string,
  line: number,
  column: number,
): ErbFunctionRef[] {
  const lineText = lineTextOf(text, line);
  if (lineText === undefined) return [];
  const scope = labelScopeAt(text, path, line, column);
  if (scope) {
    return scope.occurrences
      .filter((occurrence) => occurrence.kind === 'definition')
      .map((occurrence) => ({
        name: occurrence.name,
        normalizedName: occurrence.normalizedName,
        filePath: path,
        startLine: occurrence.line,
        endLine: occurrence.line,
        // 标签出现点本来就带列（`labelScopeAt` 算的），此前在这里被丢掉 ⇒ 同一次 F12
        // 走函数腿有列、走标签腿没列。结束列 = column + 名字长度，与 `occurrence.endColumn`
        // 恒等（同一把尺子的两种写法），所以这里只带起点列。
        nameColumn: occurrence.column,
      }));
  }
  // 标签入口（定义名 / 跳转目标一侧）但作用域不成立 ⇒ 空数组：`$FOO` 不是函数引用，
  // 哪怕 FOO 恰好是函数名；`GOTO NOWHERE` / `GOTO (X)` 也不落函数名那把尺子
  if (labelEntryAt(lineText, column) !== null) return [];
  const token = functionNameTokenAt(lineText, column);
  if (!token) return [];
  return index.byName.defsOf(token.text.toUpperCase());
}

/** 取 1 基行号的原文（越界 → undefined；不做补空格之类的"宽容"假数据） */
function lineTextOf(text: string, line: number): string | undefined {
  if (!Number.isFinite(line)) return undefined;
  const n = Math.trunc(line);
  if (n < 1) return undefined;
  const lines = text.split(/\r\n?|\n/);
  return lines[n - 1];
}

/* 本地名字（`#DIM` 声明名 / `$` 标签名）的落点判据 —— `erb-definition` 的本地两腿。
 * 2026-10-30 从 `@kojo/erb-lang/definition` 折回本插件：常驻包静态引库叶子会把整包拖进首屏。 */

/** `.kojo` 是派生文本（行号不属于原文 ⇒ 不答）；比 `isErbDialectPath` 多认 `.erd` */
const LOCAL_NAME_DIALECT_RE = /\.(?:erb|erh|erd)$/i;

export function isErbDefinitionPath(path: string): boolean {
  return LOCAL_NAME_DIALECT_RE.test(path);
}

/** 行首 `#DIM*`（名字与修饰词的切分以 `parseDimDeclaration` 为准） */
const DIM_HEAD_RE = /^#(?:DIMSTR|DIMCHAR|DIMS|DIM)\b/i;
const DIM_MODIFIERS = new Set(['CONST', 'SAVEDATA', 'GLOBAL', 'REF', 'NOINIT', 'CHARA']);

/** 一条 `#DIM*` 声明（`nameStart` = 行内 0 基列偏移） */
export interface ErbDimDeclaration {
  readonly directive: string;
  readonly name: string;
  readonly nameStart: number;
}

/**
 * 名字字符集**已迁到 `scanner.ts`**（2026-11-04 ERH 批）：切名与取词必须同一把尺子，
 * 而 `parseDimDeclaration` 住在扫描器里、又不能反向 import 本文件。这里只原样再导出，
 * 对外形态（`@kojo/plugin-erb-parser` 的 `isErbDimNameChar`）不变。
 */
export { isErbDimNameChar };

/** 归一变行后切行（1 基行号 = 下标 + 1；与解析器同规则） */
const linesOf = (text: string): string[] => splitEolLines(text);

/** 一行 `#DIM*`：名字与指令取 `parseDimDeclaration`，本函数只补名字起始列 */
export function dimDeclarationOf(line: string): ErbDimDeclaration | null {
  const trimmed = line.trim();
  const parsed = parseDimDeclaration(trimmed);
  const head = parsed === null ? null : DIM_HEAD_RE.exec(trimmed);
  if (!parsed || !head) return null;
  const indent = line.length - line.trimStart().length;
  let i = head[0].length;
  let nameStart = -1;
  while (i < trimmed.length) {
    while (i < trimmed.length && /\s/.test(trimmed[i]!)) i++;
    const start = i;
    // 词的右边界与切名同一份字符集（此前写的是 `[\s,=[\]]`，冒号形态 `#DIM MAP:10:20`
    // 会整段被当成一个词、`nameStart` 落在 `M` 上但取出的名字带尾巴）
    while (i < trimmed.length && isErbDimNameChar(trimmed[i])) i++;
    if (start === i) break;
    if (!DIM_MODIFIERS.has(trimmed.slice(start, i).toUpperCase())) {
      nameStart = start;
      break;
    }
  }
  if (nameStart < 0) return null;
  // `parsed.name` 已经是裸名（数组维度与二维尺寸在扫描器里就被切掉），这里不再剥一次
  const name = parsed.name;
  if (name.length === 0 || !trimmed.startsWith(name, nameStart)) return null;
  return { directive: parsed.directive, name, nameStart: indent + nameStart };
}

/** 本文件全部 `#DIM*`（跳过 `[SKIPSTART]…[SKIPEND]`，与解析器同口径） */
export function dimDeclarationsOf(text: string): { line: number; dim: ErbDimDeclaration }[] {
  const out: { line: number; dim: ErbDimDeclaration }[] = [];
  let inSkipBlock = false;
  const lines = linesOf(text);
  for (let i = 0; i < lines.length; i++) {
    const trimmed = lines[i]!.trim();
    if (inSkipBlock) {
      if (trimmed === '[SKIPEND]') inSkipBlock = false;
      continue;
    }
    if (trimmed === '[SKIPSTART]') {
      inSkipBlock = true;
      continue;
    }
    const dim = dimDeclarationOf(lines[i]!);
    if (dim) out.push({ line: i + 1, dim });
  }
  return out;
}

/**
 * 光标处变量名 → 声明落点：**本文件**逐行精确定位，本文件没有时才查**项目索引**。
 *
 * 为什么要有跨文件这一腿：`.ERH` 不是"被 include 的头文件"——引擎把 `.erb` / `.erh` 一起
 * 预载（8 盘语料 0 处 `#INCLUDE`），`#DIM` 写在 `DIM.ERH`、用在上百份 `.ERB` 里是常态。
 * 只吃当前文件文本时，作者在 `.ERB` 的引用上按 F12 得到"没有定义"。
 *
 * 两腿的分工（**不合并成一条**，因为手上的事实不同）：
 * - 本文件命中：现有逻辑逐字不变（列精确到名字首列、带 `span`）；
 * - 跨文件命中：落点来自 `dimDeclarationSitesOf` 的索引事实，**列恒 1、不给 `span`**——
 *   索引只有行没有列，编一个列号会让光标停在名字中间（`dim-index.ts` 头注同一条纪律）；
 * - 本文件命中时**不再追加**跨文件落点：同名声明就在眼前，把别处的同名常量一起塞进
 *   F12 列表会让"我去哪一行"变成一道选择题。
 *
 * `index` 缺省（`undefined` / `null`）⇒ 与加这一腿之前**逐字等价**：老调用方零感知，
 * 也不因为"没传索引"而少答本文件那一腿。
 */
export function resolveErbDimDefinition(
  text: string,
  line: number,
  column: number,
  filePath: string | null,
  index?: ErbIndex | null,
): EditorSymbolLocation[] {
  if (!filePath || !isErbDefinitionPath(filePath)) return [];
  if (!Number.isFinite(line) || !Number.isFinite(column)) return [];
  const lineText = linesOf(text)[Math.trunc(line) - 1];
  if (lineText === undefined) return [];
  const token = symbolTokenAt(codeViewOf(lineText), column, isErbDimNameChar);
  if (!token) return [];
  const want = token.text.toUpperCase();
  const out: EditorSymbolLocation[] = [];
  for (const { line: atLine, dim } of dimDeclarationsOf(text)) {
    if (dim.name.toUpperCase() !== want) continue;
    out.push({
      filePath,
      line: atLine,
      column: dim.nameStart + 1,
      span: { columnStart: dim.nameStart + 1, columnEnd: dim.nameStart + 1 + dim.name.length },
    });
  }
  if (out.length > 0) return out;
  // `index === undefined` 就是"这次没给索引"（老调用方 / 投影面腿），走旧结论。
  if (index === undefined || index === null) return out;
  // 只带 `byName` 的合成索引（只关心函数腿的调用方、测试桩）没有 `files`：跨文件声明
  // 需要那份事实，缺席即弃权——不让一次越界读把整条 F12 打成空答案。
  if ((index as Partial<ErbIndex>).files === undefined) return out;
  // 跨文件落点：全给（同名常量散在多份 `.ERH` 是常态），列恒 1、不给 `span`。
  return dimDeclarationSitesOf(index, token.text).map((site) => ({
    filePath: site.filePath,
    line: site.line,
    column: site.column,
  }));
}

/** 落点投影只要标签出现的这五格（作用域其余字段与投影无关） */
type LabelSpanFacts = Pick<ErbLabelOccurrence, 'filePath' | 'line' | 'column' | 'endColumn' | 'kind'>;

/** 一处标签出现 → 落点（零宽那一格不给区间：硬拼 `{n,n}` 是给下游发假区间） */
function labelLocation(occurrence: LabelSpanFacts, kind: EditorSymbolLocation['kind']): EditorSymbolLocation {
  return {
    filePath: occurrence.filePath,
    line: occurrence.line,
    column: occurrence.column,
    ...(occurrence.endColumn > occurrence.column
      ? { span: { columnStart: occurrence.column, columnEnd: occurrence.endColumn } }
      : {}),
    kind,
  };
}

/** 作用域里的 `$` 定义 → 导航落点（F12 自跳；重复定义全部保留） */
export function labelDefinitionLocations(scope: { readonly occurrences: readonly LabelSpanFacts[] }): EditorSymbolLocation[] {
  return scope.occurrences
    .filter((occurrence) => occurrence.kind === 'definition')
    .map((occurrence) => labelLocation(occurrence, 'definition'));
}

/** 作用域里的全部出现 → 引用落点（Shift+F12）；跳转目标记 `mention`（`GOTO` 不是调用） */
export function labelReferenceLocations(scope: { readonly occurrences: readonly LabelSpanFacts[] }): EditorSymbolLocation[] {
  return scope.occurrences.map((occurrence) =>
    labelLocation(occurrence, occurrence.kind === 'definition' ? 'definition' : 'mention'),
  );
}

/** 路径判等形态（`\` → `/`，大小写折叠）：两条腿的 `filePath` 来源不同，裸比会留下两份同一落点 */
export function normalizePathKey(p: string): string {
  return p.replace(/\\/g, '/').toLowerCase();
}

/** 合并两批位置（`primary` 在前），按 `路径(归一) + 行 + 区间起点` 去重；同处先到者没区间、后到者补上 */
export function mergeSymbolLocations(
  primary: readonly EditorSymbolLocation[],
  secondary: readonly EditorSymbolLocation[],
): EditorSymbolLocation[] {
  const out: EditorSymbolLocation[] = [];
  const at = new Map<string, number>();
  for (const loc of [...primary, ...secondary]) {
    const start = loc.span?.columnStart ?? loc.column ?? 0;
    const key = `${normalizePathKey(loc.filePath)}\u0000${loc.line}\u0000${start}`;
    const seenAt = at.get(key);
    if (seenAt === undefined) {
      at.set(key, out.length);
      out.push(loc);
      continue;
    }
    const kept = out[seenAt]!;
    if (!kept.span && loc.span) out[seenAt] = { ...kept, span: loc.span };
    if (kept.column === undefined && loc.column !== undefined) out[seenAt] = { ...out[seenAt]!, column: loc.column };
  }
  return out;
}

/** 三腿优先序：`$` 标签 → `#DIM` 声明 → 槽腿；收成一条链，F12 与 Shift+F12 不会各写一份 */
export function mergeNavigationLegs(
  labels: readonly EditorSymbolLocation[],
  dims: readonly EditorSymbolLocation[],
  slot: readonly EditorSymbolLocation[],
): EditorSymbolLocation[] {
  return mergeSymbolLocations(labels, mergeSymbolLocations(dims, slot));
}

/* ============================== 查找引用判据（LAU-4 引用腿） ============================== */

/**
 * 本文件里某个变量名的提及点（**缓冲区本地腿**）。
 *
 * 判据不再住在这里：2026-11-05 起与项目级索引腿共用 `references.ts` 的
 * {@link scanDimRuns}（可见行 `visibleCodeLines` + 变量名字符集 `isErbDimNameChar` +
 * 成员访问退让）。此前这里自带一份 `dimCodeLinesOf` + 手写切段，而索引腿用的是函数
 * 记号尺（`MODEL_TOKEN_CLASS`）——两把尺子在 `楽譜最大数（シリーズ毎）` 这类真名字上
 * 不一致，表现就是"索引建好与没建好，同一处按 Shift+F12 给出不同答案"。
 */
function localDimMentionsOf(
  text: string,
  want: string,
): { line: number; start: number; length: number }[] {
  const out: { line: number; start: number; length: number }[] = [];
  const runs = scanDimRefs(text, (normalized) => normalized === want, dimNameShapesOf([want]));
  forEachDimRef(runs, (name, atLine, column) => {
    out.push({ line: atLine, start: column - 1, length: name.length });
  });
  return out;
}

/**
 * 一处项目级变量提及是否被**同文件函数内的局部声明遮蔽**（`@F` 里 `#DIM CFLAG` ⇒
 * `@F` 体内的 `CFLAG` 是那个局部变量，不是全局那个）。
 *
 * 为什么在**查询时**判而不是建索引时剔：遮蔽是当前文件事实，作者随时会加一行 `#DIM`；
 * 建索引时剔会把"这行不算引用"冻进快照，改回来还得靠重扫（`dim-index.ts` 的
 * `localDimShadowSpansOf` 头注同一条理由）。判据本身也只有一处——那张区间表。
 *
 * 用 `ref.filePath` 直接查 `index.files`：那串路径就是 `ErbFile.path` 的同一枚实例
 * （`buildDimReferenceIndex` 逐字复用），不需要归一化比较。
 */
function shadowedDimMentionAt(index: ErbIndex, filePath: string, line: number, name: string): boolean {
  const files: Map<string, ErbFile> | undefined = index.files;
  const file = files === undefined ? undefined : files.get(filePath);
  if (file === undefined) return false;
  for (const span of localDimShadowSpansOf(file)) {
    if (line < span.from || line > span.to) continue;
    return span.names.has(name);
  }
  return false;
}

/**
 * 光标所在的**全局**变量 → 项目级出现点全集；返回 `null` = "这一腿不答"（调用方退回本文件）。
 *
 * 两条入口，判据不同但都不引入第二套作用域口径：
 * - `definition`：光标在 `#DIM` 声明行的名字上 ⇒ 要求**这一行正是索引记着的全局声明点**。
 *   函数体内的局部 `#DIM` 不进表；同名全局变量存在时也不能把它的落点算到局部变量头上。
 * - `mention`：光标在可见代码里的变量提及上 ⇒ 要求这一处**没被同文件函数内的局部声明
 *   遮蔽**（`shadowedDimMentionAt`）；遮蔽了就说明光标指的是局部变量，退回本文件腿。
 *
 * 两条共同弃权（都落 `null`）：没有索引 / 没有 `dimReferences`（未建、或增量更新后待修复）
 * ⇒ 降级为 2026-11-05 之前的"只看本文件"，而不是给一个空答案；名字不在表里（局部声明
 * 天然不在——表只收全局名）⇒ 同上。
 *
 * 全局与否正是索引自己记下的事实（`dim-index.ts` 从 `files[].functions` 派生，函数体内的
 * 声明根本不进表）。若改用"向下扫最近的 `@` 行"之类文本判据，就多出一份可能和索引打架
 * 的作用域口径——一旦打架，表现是"引用面板列出别处的同名变量"或"只列本文件"，两种都难复现。
 */
function projectDimReferencesAt(
  index: ErbIndex | null | undefined,
  filePath: string,
  line: number,
  name: string,
  entry: 'definition' | 'mention',
): EditorSymbolLocation[] | null {
  if (index === null || index === undefined) return null;
  const refs = dimReferencesOf(index, name);
  if (refs.length === 0) return null;
  const atLine = Math.trunc(line);
  if (entry === 'definition') {
    const key = normalizePathKey(filePath);
    let declaredHere = false;
    for (const ref of refs) {
      if (ref.kind !== 'definition' || ref.line !== atLine) continue;
      if (normalizePathKey(ref.filePath) !== key) continue;
      declaredHere = true;
      break;
    }
    if (!declaredHere) return null;
  } else if (shadowedDimMentionAt(index, filePath, atLine, name)) {
    return null;
  }

  const out: EditorSymbolLocation[] = [];
  for (const ref of refs) {
    if (ref.kind === 'mention' && shadowedDimMentionAt(index, ref.filePath, ref.line, name)) continue;
    // 声明点不给 `span`：契约里它根本没有 `endColumn`（索引只有行，没有列事实）。
    // 与 `resolveErbDimDefinition` 的跨文件腿同一条诚实口径。
    out.push(
      ref.kind === 'definition'
        ? { filePath: ref.filePath, line: ref.line, column: ref.column, kind: 'definition' }
        : {
            filePath: ref.filePath,
            line: ref.line,
            column: ref.column,
            span: { columnStart: ref.column, columnEnd: ref.endColumn },
            kind: 'mention',
          },
    );
  }
  return out;
}

/**
 * `#DIM` 声明族名字上的查找引用（Shift+F12）——**声明行与提及位置都可命中**。
 *
 * 取词只有两处、且不各写一份判据：
 * - 声明行：解析器的 `dimDeclarationOf`（列精确到名字首列）；
 * - 其余位置：`dimNameRunAt`（`references.ts`，与索引扫描共用同一条可见代码视图与
 *   变量切段尺）。字符串内容、注释、`[SKIPSTART]` 区、成员访问（`FLAG:名字`）一律
 *   取不到词 ⇒ 不误报。首版把提及位置整条弃权是基于"会卷进同名散文"的顾虑，
 *   而 `codeViewOf` 本来就刷白了那些位置——少答不是判据，看得见才答才是。
 *
 * 只答"确实是 `#DIM` 声明过的名字"：本文件声明（含函数内局部）或项目全局表里有，
 * 否则整腿弃权，把光标让给函数腿——这是不把普通关键字 / 函数名卷进来的那道闸。
 * 大小写按 `toUpperCase()` 归一（与 `dimDeclarationsOf`、`normalizedUpper` 同一把尺子）。
 *
 * **两条腿**（2026-11-05 项目级索引批）：
 * - 全局声明 / 未被遮蔽的全局提及，且索引里建好了 `dimReferences` ⇒ 答项目级
 *   （跨文件全部落点，按 {@link projectDimReferencesAt} 的两条入口判据）；
 * - 否则（局部声明 / 局部提及 / 没索引 / 索引还没建好）⇒ 本文件逐行，
 *   **与加这一腿之前逐字等价**。
 *
 * 为什么局部变量不跨文件：`#DIM` 在函数体内是调用栈局部的（真语料 67.7% 的声明都是这种），
 * 跨函数同名互不相干——把它当项目级名字，A 函数的局部变量就会被算到 B 头上。
 *
 * `index` 是可选参数（与 `resolveErbDimDefinition` 同形）：不传 ⇒ 老行为，老调用方零感知。
 */
export function erbDimReferencesAt(
  text: string,
  line: number,
  column: number,
  filePath: string | null,
  index?: ErbIndex | null,
): EditorSymbolLocation[] {
  if (!filePath || !isErbDefinitionPath(filePath)) return [];
  if (!Number.isFinite(line) || !Number.isFinite(column)) return [];
  const atLine = Math.trunc(line);
  const lineText = linesOf(text)[atLine - 1];
  if (lineText === undefined) return [];
  const col0 = Math.trunc(column) - 1;

  // ① 取词：声明行走解析器口径；其余走可见代码视图里的变量段（与索引同一把尺）
  const decl = dimDeclarationOf(lineText);
  let want: string;
  let entry: 'definition' | 'mention';
  // Monaco 的光标是"字符之间"：名字末尾那一列（nameStart + len）也算落在名字上
  if (decl !== null && col0 >= decl.nameStart && col0 <= decl.nameStart + decl.name.length) {
    want = decl.name.toUpperCase();
    entry = 'definition';
  } else {
    const run = dimNameRunAt(text, atLine, col0);
    if (run === null) return [];
    want = run.name;
    entry = 'mention';
  }

  // ② 只有 #DIM 声明过的名字才归变量腿（本文件含局部 / 项目全局表），否则让给函数腿
  const declaredHere = dimDeclarationsOf(text).some(({ dim }) => dim.name.toUpperCase() === want);
  const inProject = index !== null && index !== undefined && dimReferencesOf(index, want).length > 0;
  if (!declaredHere && !inProject) return [];

  // ③ 项目级优先；弃权则退回本文件腿（与 2026-11-05 之前逐字等价）
  const project = projectDimReferencesAt(index, filePath, atLine, want, entry);
  if (project !== null) return project;
  const out: EditorSymbolLocation[] = [];
  const seen = new Set<string>();
  const push = (atLine: number, start: number, length: number, kind: 'definition' | 'mention'): void => {
    const key = `${atLine}\u0000${start}`;
    if (seen.has(key)) return;
    seen.add(key);
    out.push({
      filePath,
      line: atLine,
      column: start + 1,
      span: { columnStart: start + 1, columnEnd: start + 1 + length },
      kind,
    });
  };
  for (const { line: atLine, dim } of dimDeclarationsOf(text)) {
    if (dim.name.toUpperCase() === want) push(atLine, dim.nameStart, dim.name.length, 'definition');
  }
  for (const mention of localDimMentionsOf(text, want)) {
    push(mention.line, mention.start, mention.length, 'mention');
  }
  out.sort((a, b) => a.line - b.line || (a.column ?? 0) - (b.column ?? 0));
  return out;
}

/** 标签入口的廉价前置：只有 `$` 定义行与跳转系语句才可能承载标签入口（免得每次 F12 全文 parse） */
const LABEL_ENTRY_RE = /^\s*(?:\$|(?:JUMP|GOTO|TRYJUMP|TRYGOTO)\b)/i;

/**
 * 查找引用的**三腿合一**（`$` 标签 → `#DIM` 声明 → 反向索引；LAU-4 引用腿，2026-10-31）。
 *
 * 前两条腿是**缓冲区局部**事实（与项目开闭无关），第三条腿是项目反向索引（跨文件）。
 * 优先序与去重单源 {@link mergeNavigationLegs}（与 F12 转到定义同一条裁决），因此
 * "面板说有一处、F12 跳空"这类漂移不可能发生。
 *
 * 三态留在供方（`plugin.ts`）：方言不符 / 索引缺席且本地两腿空 ⇒ `undefined`（不答），
 * 其余一律**作答**——本地两腿是本包独有的事实，不该因"名录还没建好"而一起消失。
 *
 * `index` 缺席时第三腿按空处理；`path` 的方言闸分两条：本地两腿认 `isErbDefinitionPath`
 * （`erb/erh/erd`，与搬到本包前逐字相同），索引腿认 `isErbDialectPath`（`erb/erm/erh`）——
 * `.erm` 今天由索引腿应答、本地两腿不参与，行为与搬家前一致。
 */
export function erbReferencesAt(
  index: ErbIndex | null,
  text: string,
  path: string,
  line: number,
  column: number,
): EditorSymbolLocation[] {
  const lineText = linesOf(text)[Math.trunc(line) - 1];
  const labelScope =
    isErbDefinitionPath(path) && lineText !== undefined && LABEL_ENTRY_RE.test(lineText)
      ? labelScopeAt(text, path, line, column)
      : null;
  const labels = labelScope === null ? [] : labelReferenceLocations(labelScope);
  const dims = erbDimReferencesAt(text, line, column, path, index);
  const slot = index === null ? [] : erbReferenceLocationsAt(index, text, line, column);
  return mergeNavigationLegs(labels, dims, slot);
}

/* ============================== 改名判据（LAU-4 改名腿） ============================== */

/**
 * ERB 改名判据（函数名 / `$` 标签两条腿）——LAU-4 从宿主 `monaco/erb-rename.ts` 整块搬来；
 * 宿主从此只剩「model/位置 → 请求」「契约 → Monaco 形状」与**落盘通道**（写允许域 / 写前备份 /
 * 双通道送达：宿主事实，不是语言判据）。
 *
 * 三态：`undefined` = 本包不认这个文件 / 语言（弃权）；索引未建、反向索引缺席、别家证据
 * `unprovable` 非空 ⇒ **拒绝**（可见理由，漏一处就是同名分叉）；拒绝时 `edits` 必为空。
 * 其它语言证据由宿主当**数据**递进来（供方之间不能互问），"判据缺席 ⇒ 整次拒绝"在这里裁决。
 */

/** 标识字符集（Unicode 字母 / 数字 / 下划线，与反向索引同口径；真语料 21% 函数名含 CJK） */
const IDENT_RE = /[\p{L}\p{N}_]/u;

function isIdentPart(ch: string | undefined): boolean {
  return ch !== undefined && IDENT_RE.test(ch);
}

/** 光标列（0 基）→ 所在词 `[start, end)`；贴着词尾后一格也算在词上（同 Monaco 行为） */
export function wordAtColumn(lineText: string, col0: number): { start: number; end: number } | null {
  if (!Number.isFinite(col0) || col0 < 0) return null;
  const at = Math.min(Math.trunc(col0), lineText.length);
  const anchor = isIdentPart(lineText[at - 1]) ? at - 1 : isIdentPart(lineText[at]) ? at : -1;
  if (anchor < 0) return null;
  let start = anchor;
  while (start > 0 && isIdentPart(lineText[start - 1])) start--;
  let end = anchor + 1;
  while (end < lineText.length && isIdentPart(lineText[end])) end++;
  return { start, end };
}

/** 名字判定的产物：命中（1 基区间 + 归一化名）或拒绝（给作者看的理由） */
export type RenameNameTarget =
  | { readonly kind: 'hit'; readonly startColumn: number; readonly endColumn: number; readonly normalizedName: string }
  | { readonly kind: 'reject'; readonly reason: string };

/** 光标处词 → 是否可重命名（`column` 1 基；`hasName` = 索引里有没有这个名字） */
export function resolveRenameName(
  lineText: string,
  column: number,
  hasName: (normalizedName: string) => boolean,
): RenameNameTarget {
  const col0 = Math.min(Math.max(0, column - 1), lineText.length);
  const word = wordAtColumn(lineText, col0);
  if (!word) return { kind: 'reject', reason: '光标处没有可重命名的名字' };
  const raw = lineText.slice(word.start, word.end);
  const normalizedName = raw.toUpperCase();
  if (!hasName(normalizedName)) {
    return {
      kind: 'reject',
      reason: `「${raw}」当前项目里没有这个名字的函数，不能重命名（$ 标签与 #DIM 局部名不在射程）——先把函数补上，或改到已有的名字上重命名。`,
    };
  }
  return { kind: 'hit', startColumn: word.start + 1, endColumn: word.end + 1, normalizedName };
}

/* -------- `$` 标签改名判据（单文件、函数局部） -------- */

/** 标签名字符集 / 纯数字判据复用上面的 `LABEL_NAME_FULL`、`LABEL_NAME_DIGITS`（同源一处） */

/** 标签新名判定（`null` = 可用；字符串 = 给作者看的拒绝理由；只改大小写合法） */
export function labelRenameRejection(
  scope: Pick<ErbLabelScope, 'name' | 'normalizedName' | 'siblingNames'>,
  newName: string,
): string | null {
  if (!LABEL_NAME_FULL.test(newName)) return `标签名只能用字母、数字、下划线（「${newName}」含其它字符）`;
  if (LABEL_NAME_DIGITS.test(newName)) return `标签名不能是纯数字（「${newName}」会与行号跳转混淆）`;
  const upper = newName.toUpperCase();
  if (upper === scope.normalizedName) return null;
  const clash = scope.siblingNames.find((name) => name.toUpperCase() === upper);
  return clash === undefined ? null : `本函数里已有标签「${clash}」，不能改成「${newName}」（标签名不区分大小写）`;
}

/** 光标是否落在作用域中的某一处（含词尾后一格） */
function occurrenceAt(scope: ErbLabelScope, line: number, column: number): ErbLabelOccurrence | undefined {
  return scope.occurrences.find(
    (occurrence) => occurrence.line === line && column >= occurrence.column && column <= occurrence.endColumn,
  );
}

/**
 * `.kojo` 源里是否有同名标签的**可证明引用面**（只认行首写法：`标签 <名>` / `跳到 <名>` /
 * 原生直通 `$名` / `JUMP|GOTO|TRYJUMP|TRYGOTO <名>`）。命中 ⇔ 只改 `.erb` 会被下一次保存盖回去。
 */
export function kojoLabelMentions(text: string, normalizedName: string): boolean {
  const want = normalizedName.toUpperCase();
  for (const raw of splitEolLines(text)) {
    const code = raw.replace(/;.*$/, '').trim();
    if (code.length === 0) continue;
    const sugar = /^(?:标签|跳到)\s+(\S+)/.exec(code);
    const rawLabel = sugar === null ? /^\$(\S+)/.exec(code) : null;
    const rawJump = sugar === null && rawLabel === null ? /^(?:JUMP|GOTO|TRYJUMP|TRYGOTO)\s+(\S+)/i.exec(code) : null;
    const name = (sugar ?? rawLabel ?? rawJump)?.[1]?.replace(/^[$*]/, '');
    if (name !== undefined && name.toUpperCase() === want) return true;
  }
  return false;
}

/* -------- 求值（`resolveRenameLocation` 那一步） -------- */

/** 求值三态：`hit` = 可改名；`reject` = 认这个位置但不改；`none` = 本包不答 */
export type ErbRenameResolution =
  | { readonly kind: 'hit'; readonly target: EditorRenameTarget }
  | { readonly kind: 'reject'; readonly reason: string }
  | { readonly kind: 'none' };

/**
 * 光标处 → 可改名的原词：`$` 标签腿优先（文件局部事实，索引未建也能改），其次函数名腿。
 * 标签入口但作用域不成立 ⇒ 拒绝，**绝不落函数名腿**（`GOTO ALPHA` 不是调用 ALPHA）。
 */
export function resolveErbRenameAt(
  index: ErbIndex | null,
  path: string,
  text: string,
  line: number,
  column: number,
): ErbRenameResolution {
  if (!Number.isFinite(line) || !Number.isFinite(column) || line < 1) return { kind: 'none' };
  const lines = splitEolLines(text);
  const lineText = lines[Math.trunc(line) - 1] ?? '';
  const scope = labelScopeAt(text, path, Math.trunc(line), Math.trunc(column));
  const labelHit = scope === null ? undefined : occurrenceAt(scope, Math.trunc(line), Math.trunc(column));
  if (scope !== null && labelHit !== undefined) {
    return {
      kind: 'hit',
      target: {
        line: labelHit.line,
        startColumn: labelHit.column,
        endColumn: labelHit.endColumn,
        text: lineText.slice(labelHit.column - 1, labelHit.endColumn - 1),
        scope: 'label',
      },
    };
  }
  const entry: ErbLabelEntry | null = labelEntryAt(lineText, Math.trunc(column));
  if (entry !== null) {
    return {
      kind: 'reject',
      reason:
        entry === 'jump'
          ? '跳转目标在当前函数里找不到同名 `$` 标签，不按函数名重命名（不猜）'
          : '这不是可重命名的 `$` 标签名（标签名只能是字母、数字、下划线）',
    };
  }
  if (index === null) return { kind: 'none' };
  const target = resolveRenameName(lineText, Math.trunc(column), (name) => index.byName.has(name));
  if (target.kind === 'reject') return { kind: 'reject', reason: target.reason };
  return {
    kind: 'hit',
    target: {
      line: Math.trunc(line),
      startColumn: target.startColumn,
      endColumn: target.endColumn,
      text: lineText.slice(target.startColumn - 1, target.endColumn - 1),
      scope: 'symbol',
    },
  };
}

/* -------- 编辑集（`provideRenameEdits` 那一步） -------- */

/** 一份文件的编辑组（宿主按 `resourcePath` 分组送达；组序 = 索引出现序） */
function editOf(
  reference: {
    readonly filePath: string;
    readonly line: number;
    readonly column: number;
    readonly endColumn: number;
    readonly kind?: ErbReference['kind'];
  },
  requestPath: string,
  newName: string,
): EditorRenameEdit {
  return {
    line: reference.line,
    startColumn: reference.column,
    endColumn: reference.endColumn,
    newText: newName,
    ...(reference.filePath === requestPath ? {} : { resourcePath: reference.filePath }),
    ...(reference.kind === undefined ? {} : { occurrenceKind: reference.kind }),
  };
}

/**
 * 别家供方证明过的位置 → 编辑（`endColumn` = `column + 名字长度`，与反向索引同一条派生纪律）。
 * **不标** `occurrenceKind`：那是"散文跳过"的入口，只对 ERB 词法面有意义——跨语言腿的点是真引用。
 */
function relatedEdits(
  locations: readonly EditorSymbolLocation[] | undefined,
  requestPath: string,
  normalizedName: string,
  newName: string,
): EditorRenameEdit[] {
  const out: EditorRenameEdit[] = [];
  for (const location of locations ?? []) {
    if (!Number.isFinite(location.line) || location.line < 1) continue;
    const column = location.column ?? location.span?.columnStart ?? 1;
    if (!Number.isFinite(column) || column < 1) continue;
    const endColumn = location.span?.columnEnd ?? column + normalizedName.length;
    out.push({
      line: location.line,
      startColumn: column,
      endColumn,
      newText: newName,
      ...(location.filePath === requestPath ? {} : { resourcePath: location.filePath }),
    });
  }
  return out;
}

/**
 * 一次改名的完整判据：成功 = 编辑集 + 原名；失败 = 空编辑 + 可读理由。顺序即语义：
 * 标签腿先走 → 别家证据 `unprovable` 非空整次拒绝 → 函数腿（索引 / 反向索引缺席、引用集空
 * 都拒绝）→ 编辑集 = 本语言引用全集 + 别家证据（同一份全或无）。
 */
export function planErbRename(
  index: ErbIndex | null,
  requestPath: string,
  text: string,
  line: number,
  column: number,
  newName: string,
  related?: EditorRenameRelated,
): EditorRenameResult {
  const reject = (rejectReason: string): EditorRenameResult => ({ kind: 'rename', edits: [], rejectReason });
  const resolution = resolveErbRenameAt(index, requestPath, text, line, column);
  if (resolution.kind === 'none') return reject('ERB 函数索引未建，暂不可重命名');
  if (resolution.kind === 'reject') return reject(resolution.reason);

  const target = resolution.target;
  const normalizedName = target.text.toUpperCase();

  if (target.scope === 'label') {
    // 看不见 `.kojo` 源（宿主枚举抛错）⇒ 无从证明有没有同名标签写法 ⇒ 整次拒绝
    const unprovable = related?.unprovable ?? [];
    if (unprovable.length > 0) {
      return reject(`无法检查 .kojo 源里的同名标签（${unprovable.join('、')}）——为免只改一半，整次重命名取消`);
    }
    const scope = labelScopeAt(text, requestPath, line, column);
    if (scope === null) return reject('当前位点的 `$` 标签作用域已变化，请重按 F2 重试');
    const rejection = labelRenameRejection(scope, newName);
    if (rejection !== null) return reject(rejection);
    let kojoHits = 0;
    for (const source of related?.sources ?? []) {
      if (kojoLabelMentions(source.text, scope.normalizedName)) kojoHits++;
    }
    if (kojoHits > 0) {
      return reject(
        `${kojoHits} 份 .kojo 源里也写着标签「${scope.name}」。保存 .kojo 时会按同名重新生成 .erb，` +
          '只改这一处会留下两份不一致的标签，故整次重命名取消。请先在 .kojo 源里改名。',
      );
    }
    return {
      kind: 'rename',
      edits: scope.occurrences.map((occurrence) => ({
        line: occurrence.line,
        startColumn: occurrence.column,
        endColumn: occurrence.endColumn,
        newText: newName,
      })),
      oldName: scope.name,
    };
  }

  const unprovable = related?.unprovable ?? [];
  if (unprovable.length > 0) {
    return reject(
      `${normalizedName} 的改名需要连带 .kojo 源，但 ${unprovable.length} 项 .kojo 侧判据缺席：` +
        unprovable.join('、') +
        '。无法证明这些记号是否指向本函数——' +
        '只改 .erb 会被下一次保存 .kojo 冲掉，故整次重命名取消（不静默改一半）。' +
        '请先在对应 .kojo 源内改名，或由宿主接入 ui.editor.languageService 的引用判读',
    );
  }
  if (index === null) return reject('ERB 函数索引未建，暂不可重命名');
  if (index.references === undefined) {
    return reject('反向引用索引缺席，无法全项目收集引用（不猜，不部分改）');
  }
  const refs = referencesOf(index, normalizedName);
  if (refs.length === 0) {
    return reject('反向引用索引缺席，无法全项目收集引用（不猜，不部分改）');
  }
  const edits: EditorRenameEdit[] = refs.map((ref) => editOf(ref, requestPath, newName));
  edits.push(...relatedEdits(related?.occurrences, requestPath, normalizedName, newName));
  return { kind: 'rename', edits, oldName: target.text };
}

/* -------- 槽供方（两枚成员） -------- */

/** `renameTarget` 供方：非方言 / 索引未建 ⇒ `undefined`（弃权）；拒绝理由原样交回 */
export function provideRenameTarget(
  index: ErbIndex | null,
  request: { readonly path: string; readonly text: string; readonly line: number; readonly column: number },
  isDialect: (path: string) => boolean,
): EditorRenameTargetResult | undefined {
  if (!isDialect(request.path)) return undefined;
  const resolution = resolveErbRenameAt(index, request.path, request.text, request.line, request.column);
  if (resolution.kind === 'none') return undefined;
  if (resolution.kind === 'reject') return { kind: 'renameTarget', rejectReason: resolution.reason };
  return { kind: 'renameTarget', target: resolution.target };
}

/** `rename` 供方：非方言 ⇒ `undefined`；编辑集或拒绝理由二选一（契约全或无） */
export function provideRename(
  index: ErbIndex | null,
  request: {
    readonly path: string;
    readonly text: string;
    readonly line: number;
    readonly column: number;
    readonly newName: string;
    readonly related?: EditorRenameRelated;
  },
  isDialect: (path: string) => boolean,
): EditorRenameResult | undefined {
  if (!isDialect(request.path)) return undefined;
  return planErbRename(index, request.path, request.text, request.line, request.column, request.newName, request.related);
}

/* ============================== 调用层级（LAU-4 调用层级腿，2026-10-31） ============================== */

/**
 * 调用层级的**语言判据**——从宿主 `monaco/erb-call-hierarchy.ts` 整块搬进常驻解析器插件，
 * 口径一条未改（宿主只留面板渲染、请求组装与契约→形状翻译）。
 *
 * - 引用判据**单源**：什么叫一次"调用"由 `references.ts` 落表的 `ErbReference.kind` 说
 *   （`call` = CALL 直系族名字槽里那个记号；`mention` = 表达式 / 条件 / 实参里的同名词），
 *   这里**只按 kind 过滤**，绝不抄第二份正则；
 * - 入边 = `bySymbol` 里该名的全部引用点（剔除 `definition`）→ 逐条反查所属调用者；
 * - 出边 = `bySymbol` 全表里 `kind === 'call'` 且落在本函数区间内的点——正向扫函数体会
 *   重写一遍"什么算 CALL 引用"，而反向索引里的每一枚 `call` 都已是那条判据的产物；
 * - 所属函数反查走 `functionAt` 通道（"行 → 函数"单一真源）的**三态**，缺席才退化到
 *   同一份索引上的同一把尺子 `enclosingAt(..., 'innermost')`；
 * - fail-open：反查不了（顶层代码 / 行号漂移出索引缝）⇒ 跳过那一条，不猜归属；
 *   索引未建 / 名字不在名录 ⇒ 空结果，不猜。
 * - **不可证点位不静默**（REFAC 调用层级批）：被清单剔除的可枚举点位（入边归属不到
 *   调用者、出边目标不在项目名录）由 {@link incomingUnprovable} / {@link outgoingUnprovable}
 *   逐条记一句给作者看的话，经契约 `unprovable` 上交；动态拼接 / 变量名作函数名这类
 *   形态反向索引根本不收（见 `references.ts` 头注），面板的扫描边界说明统一交代。
 *
 * 陈旧索引：只读不写、与现场文本之间没有锁。刚改过的行可能坐标漂移，反查不了就少一条边
 * ——文本复核那套是 rename 的**写前**判据，只读展示用不上。
 */

/**
 * `functionAt` 通道的三态形状：命中 ⇒ 函数；`undefined` ⇒ 通道在场、权威答"不在此函数内"
 * （尊重，不退化）；`null` ⇒ 通道不存在（服务 / 方法缺席）⇒ 调用方退化到索引自扫。
 */
export type ErbFunctionAtResolver = (path: string, line: number) => ErbFunction | null | undefined;

/** 取一枚可调用体的坐标事实（`nameColumn` 缺席就不给：不补 1 冒充列） */
export function callHierarchySymbolOf(fact: {
  readonly name: string;
  readonly normalizedName: string;
  readonly filePath: string;
  readonly startLine: number;
  readonly endLine: number;
  readonly nameColumn?: number;
}): EditorCallHierarchySymbol {
  return {
    name: fact.name,
    normalizedName: fact.normalizedName,
    filePath: fact.filePath,
    startLine: fact.startLine,
    endLine: fact.endLine,
    ...(fact.nameColumn === undefined ? {} : { nameColumn: fact.nameColumn }),
  };
}

/**
 * 位置 → 包围函数（fail-open，反查不了返回 `undefined`）。
 *
 * `functionAt` 在场时它是终局（答 `undefined` 就是权威答案，不夹取）；答 `null`（通道缺席）
 * 或抛错才退化自扫——两套判据只在"通道根本没接上"时兜底，不叠加制造漂移面。
 */
export function resolveEnclosingFunction(
  index: ErbIndex,
  functionAt: ErbFunctionAtResolver | null,
  filePath: string,
  line: number,
  mode: EnclosingMode = 'innermost',
): ErbFunction | undefined {
  if (functionAt) {
    try {
      const hit = functionAt(filePath, line);
      if (hit !== null) return hit ?? undefined;
    } catch {
      // 通道抛错 ⇒ 退化到本地区间判断（不把一次查询带崩）
    }
  }
  const file = index?.files?.get(filePath);
  if (!file) return undefined;
  return enclosingAt(file.functions, line, mode);
}

/**
 * 入边收集：`归一化名` 的全部引用点 → 逐条反查所属函数 → 按调用者分组。
 *
 * - `definition` 类引用是函数定义行自身，不是"被谁调用"，剔除；
 * - 引用点不在任何函数体内（顶层代码 / 行号漂移出索引缝）⇒ 跳过该条，不猜归属；
 * - 分组按首现序（索引本身按 构建序→行→列 确定排序，组间天然稳定）。
 */
export function incomingCalls(
  index: ErbIndex,
  functionAt: ErbFunctionAtResolver | null,
  normalizedName: string,
): EditorCallHierarchyGroup[] {
  const refs = index.references?.bySymbol.get(normalizedName.toUpperCase());
  if (!refs || refs.length === 0) return [];
  const groups: EditorCallHierarchyGroup[] = [];
  const byCaller = new Map<string, { symbol: EditorCallHierarchySymbol; sites: EditorCallHierarchySite[] }>();
  for (const ref of refs) {
    if (ref.kind === 'definition') continue;
    const caller = resolveEnclosingFunction(index, functionAt, ref.filePath, ref.line);
    if (!caller) continue;
    let group = byCaller.get(caller.normalizedName);
    if (!group) {
      group = { symbol: callHierarchySymbolOf(caller), sites: [] };
      byCaller.set(caller.normalizedName, group);
      groups.push({ symbol: group.symbol, sites: group.sites });
    }
    group.sites.push(ref);
  }
  return groups;
}

/**
 * 出边收集：反向索引全表里 `kind === 'call'` 且落在本函数定义区间内的调用点 →
 * 按被调名分组（组间按各组首个调用行排序 = 函数体里的阅读序）。
 *
 * 代价是一次全表遍历（真语料 5 万级调用点 ≈ 毫秒级），只在请求到达时发生。
 * 反向索引缺席（提供方未建 / 增量后保守失效）⇒ 空数组——出边与入边同源，
 * 索引没有就都没有，由宿主据契约的 `referencesAvailable` 给可见说明。
 */
export function outgoingCalls(
  index: ErbIndex,
  def: { readonly filePath: string; readonly startLine: number; readonly endLine: number },
): EditorCallHierarchyGroup[] {
  const bySymbol = index.references?.bySymbol;
  if (!bySymbol) return [];
  const groups: EditorCallHierarchyGroup[] = [];
  for (const [calleeName, refs] of bySymbol) {
    const sites = refs.filter(
      (r) =>
        r.kind === 'call' &&
        r.filePath === def.filePath &&
        r.line >= def.startLine &&
        r.line <= def.endLine,
    );
    if (sites.length === 0) continue;
    const callee = index.byName.firstOf(calleeName);
    if (!callee) continue;
    groups.push({ symbol: callHierarchySymbolOf(callee), sites });
  }
  // sites 已是 行→列 序 ⇒ 每组首元素就是该组最早调用行
  groups.sort((a, b) => a.sites[0]!.line - b.sites[0]!.line);
  return groups;
}

/**
 * 入边里"无法归属调用者"的点位说明（REFAC 调用层级批；不可证 / 未计入）。
 *
 * 与 {@link incomingCalls} 同一条反向索引遍历、同一把剔除 `definition` 的尺子；区别只在
 * 反查不到所属函数的那几条：**不猜归属、不丢进清单**，逐条记一句给作者看的话（位置 +
 * 原因）。序与入边清单同序（构建序 → 行 → 列）。反向索引缺席 ⇒ 空数组（与入边同源）。
 */
export function incomingUnprovable(
  index: ErbIndex,
  functionAt: ErbFunctionAtResolver | null,
  normalizedName: string,
): readonly string[] {
  const refs = index.references?.bySymbol.get(normalizedName.toUpperCase());
  if (!refs || refs.length === 0) return [];
  const notes: string[] = [];
  for (const ref of refs) {
    if (ref.kind === 'definition') continue;
    const caller = resolveEnclosingFunction(index, functionAt, ref.filePath, ref.line);
    if (caller) continue;
    notes.push(
      `${basename(ref.filePath)}:${ref.line}:${ref.column} — 引用点不在任何函数体内，无法归属调用者，未计入被调用清单。`,
    );
  }
  return notes;
}

/**
 * 出边里"目标不是项目内已登记函数"的点位说明（REFAC 调用层级批；不可证 / 未计入）。
 *
 * 与 {@link outgoingCalls} 同一区间过滤（本文件 + 本函数体）；常量名调用点但 `byName`
 * 查不到定义的（引擎内置指令 / 未登记目标 / 外部库符号），**不猜它落到哪枚函数**——逐条记
 * 一句。动态拼接 / 变量或表达式作函数名这类形态根本不进反向索引（口径见 `references.ts`
 * 头注），这里无从逐条枚举，由面板的扫描边界说明统一交代。反向索引缺席 ⇒ 空数组。
 */
export function outgoingUnprovable(
  index: ErbIndex,
  def: { readonly filePath: string; readonly startLine: number; readonly endLine: number },
): readonly string[] {
  const bySymbol = index.references?.bySymbol;
  if (!bySymbol) return [];
  const sites: { line: number; column: number; note: string }[] = [];
  for (const [calleeName, refs] of bySymbol) {
    for (const r of refs) {
      if (r.kind !== 'call' || r.filePath !== def.filePath) continue;
      if (r.line < def.startLine || r.line > def.endLine) continue;
      if (index.byName.firstOf(calleeName)) continue;
      sites.push({
        line: r.line,
        column: r.column,
        note: `${basename(r.filePath)}:${r.line}:${r.column} — 调用目标「${calleeName}」在项目函数名录里没有定义（内置指令 / 未登记 / 外部库），未计入调用清单。`,
      });
    }
  }
  // 与出边清单同序：点位 行 → 列
  return [...sites].sort((a, b) => a.line - b.line || a.column - b.column).map((s) => s.note);
}

/* ============================== 工作区符号（原 workspace-symbols.ts；守 199 文件闸并入，2026-10-31） ============================== */

/**
 * 工作区符号查询（D2，2026-10-15 工作区符号批）——`byName` 的**只读投影**。
 *
 * ## 为什么判据只能住在这里
 *
 * "工作区里谁叫这个名字"的唯一真源是 `ErbIndex.byName`（归一化名 → 定义列表），
 * 而索引的主人只有解析器。放进宿主 = 宿主得认识 ERB 的名字口径；放进别的插件 =
 * 同一份判据抄第二遍。所以本模块是**纯函数**（索引进、符号出，不读盘不写盘），
 * 注册成 `ui.editor.languageService` 的 `workspaceSymbol` 应答方即可。
 *
 * ## 十万条名字的钱怎么花（实测见 `tests/workspace-symbols.test.ts`）
 *
 * 语料规模 99,104 个函数 / 2,316 个文件，故**一次查询只允许两趟线性扫**：
 * 1. `byName` 键（≈ 名字总数）——一次 `includes`，命中才展开 refs；
 * 2. `files` 键（≈ 文件数）——一次 `includes`，命中才展开该文件的 functions。
 *
 * 三条纪律都为此而设：
 * - **产出预算**（`limit`）：命中桶满后只**计数不再造对象**（计数是 `++`，造对象是
 *   字符串拼接 + 对象分配，量级差一个数量级）；总数照常给宿主显示"另有 N 条未列出"，
 *   所以上限是渲染预算，不是把结果丢掉（铁律 4）。预算档位与兜底单源
 *   `CANDIDATE_BUDGETS` / `candidateBudget`（W7 NAV-SCOPE：此前 100/200/200/50 四个
 *   裸数字分散在四个文件里，谁是谁的上一档没人说得出）。
 * - **名字命中与路径命中天然不相交**：路径段**跳过**名字已命中的函数，于是两段
 *   结果无需去重集（10 万条的 `Set` 插入本身就是一次可感代价）。
 * - **空查询不给全表**：返回空。VSCode 的 `Ctrl+T` 同样是"先打字再出项"；
 *   宿主此时显示提示文案，不是"按了没反应"。
 *
 * ## 排序与范围（W7 NAV-SCOPE）
 *
 * - **比较器只有一份**：桶序由 `candidateRank`（契约层）给出，宿主 `pickWorkspaceSymbols`
 *   用同一个函数——两侧同桶同序，宿主不再"按自己的口径重排一次"。
 * - **范围戳只有一份**：`scope` 参数（宿主给的当前选择）或 `index.scope`（同一选择
 *   的派生索引视图）走同一个 `pathInScope`；范围外的定义不进产出**也不进命中总数**。
 *
 * ## 匹配口径
 *
 * 归一化用 `toUpperCase()`（与 `ErbFunction.normalizedName` 同源：Emuera 函数名
 * **大小写不敏感**，索引键本就是大写形态）。中文函数名不受大小写影响，因此
 * 中文名与原生大写名走同一条 `includes`——这是本域最高频的检索入口，两者都必须
 * 查得到（逐条断言在测试里）。
 */

/** 提供方侧缺省产出预算（宿主另给 `limit` 时以宿主为准；档位单源 `CANDIDATE_BUDGETS`） */
export const DEFAULT_WORKSPACE_SYMBOL_LIMIT = CANDIDATE_BUDGETS.providerQuery;

/** 一次查询的产出：至多 `limit` 条 + **命中总数**（可更大 = 被预算截断） */
export interface WorkspaceSymbolQueryResult {
  readonly symbols: readonly EditorWorkspaceSymbol[];
  readonly totalMatched: number;
  /**
   * 本次查询**实际生效**的范围戳（W7 NAV-SCOPE）。
   * `null` = 未收窄。原样回显给宿主：面板要能说"这轮只看了哪个范围"，
   * 而那句范围话只能由真正按它过滤过的那一侧给出（宿主自己再说一遍就是第二份口径）。
   */
  readonly scope: ErbScopeStamp | null;
}

const NO_RESULT: WorkspaceSymbolQueryResult = { symbols: [], totalMatched: 0, scope: null };

/**
 * 按查询串在索引里找符号定义。
 *
 * 排序（调用方拿到的**即最终顺序**）：走契约里那一份 `candidateRank`
 * （精确名 → 前缀名 → 名含子串 → 仅路径命中 → 认不出；四通道同一个比较器，
 * 同桶内保持索引插入序 = 确定序，重跑一致）。
 * 空 / 全空白查询 → 空结果（见头注「空查询不给全表」）。
 *
 * **范围收窄发生在扫描当时**（`scope.roots` 或索引自带的 `index.scope` 戳，后者是
 * 前者的派生视图 ⇒ 同一个判据）：范围外的定义**连计数都不进** `totalMatched`——
 * 把"被范围挡掉的"报成"溢出未列出"是假读数（铁律 4）。
 */
export function workspaceSymbolsInIndex(
  index: ErbIndex,
  query: string,
  limit: number = DEFAULT_WORKSPACE_SYMBOL_LIMIT,
  scope?: ErbScopeStamp | null,
): WorkspaceSymbolQueryResult {
  const norm = query.trim().toUpperCase();
  const stamp = scope ?? index?.scope ?? null;
  const roots = stamp?.roots ?? [];
  if (norm.length === 0 || !index) return { ...NO_RESULT, scope: stamp };
  const cap = candidateBudget('providerQuery', limit);

  /** 五个排序桶（`candidateRank` 的取值域）；桶内保持插入序 */
  const buckets: EditorWorkspaceSymbol[][] = [[], [], [], [], []];
  let matched = 0;

  /* ---- 第一段：名字命中（`byName` 键，一趟线性扫） ---- */
  // 走 `keys()` + 命中后再 `defsOf()`，**不要** `entries()`：后者会为全部 11 万个名字
  // 各造一组 `ErbFunctionRef` 数组（本查询是热路径，命中通常个位数）。
  for (const key of index.byName.keys()) {
    // 一次 `includes` 挡掉绝大多数键（实测比"先比相等再比前缀"省一半——热路径是**不命中**的那条）
    if (!key.includes(norm)) continue;
    for (const ref of index.byName.defsOf(key)) {
      // 命中总数与产出**同一条范围判据**（`pathInScope` 单源），不在范围内的一条都不算
      if (!pathInScope(ref.filePath, roots)) continue;
      matched++;
      // `candidateRank` 的取值域闭集 0..4，与 `buckets` 逐一对应（越界是契约破口，不是这里的分支）
      const bucket = buckets[candidateRank(ref.name, ref.filePath, query)]!;
      // 桶满 = 预算用完；后面只累计总数，不再造对象
      if (bucket.length >= cap) continue;
      bucket.push({
        kind: 'function',
        name: ref.name,
        filePath: ref.filePath,
        line: ref.startLine,
      });
    }
  }

  /* ---- 第二段：路径命中（命中文件名/目录、但**名字没命中**的那些函数） ---- */
  for (const [path, file] of index.files) {
    if (!path.toUpperCase().includes(norm)) continue;
    if (!pathInScope(path, roots)) continue;
    for (const fn of file.functions) {
      // 与第一段互斥：名字已命中的定义在上一段给过了（省掉一个 10 万级 Set）
      if (fn.normalizedName.includes(norm)) continue;
      matched++;
      const bucket = buckets[candidateRank(fn.name, fn.filePath, query)]!;
      if (bucket.length >= cap) continue;
      bucket.push({ kind: 'function', name: fn.name, filePath: fn.filePath, line: fn.startLine });
    }
  }

  const ranked = buckets.flat();
  return {
    symbols: ranked.slice(0, cap),
    totalMatched: matched,
    scope: stamp,
  };
}

/* ============================== 行上内联注解（原 usage-lens.ts；守 199 文件闸并入，2026-10-31） ============================== */

/**
 * 行上内联注解（B8，2026-10-16 行内注解批）——函数定义行「被谁用到」这一句话的**纯逻辑**。
 *
 * ## 为什么这条判据住在本包（而不是任何 UI 插件）
 *
 * 这句话只用两件事实：缓冲区里有哪些定义（`parseErbText`）、某个名字被谁用到
 * （`index.references` / `referencesOf`）。两件都是**本包私产**，其中反向边的口径
 * （什么算引用、什么不算：注释 / 字符串内容 / `[SKIPSTART]` / `*CALLFORM` 参数）逐条写在
 * 契约 `plugin-api/erb.ts` 的 `ErbReference.kind` 与 `./references.ts` 头注里。
 * 搬到别的插件就得把那套口径抄第二遍，而抄的那份永远不知道原件什么时候改过——
 * 与本包 `erb-definition` / `erb-workspace-symbols` 两枚注册的取舍同一条理由。
 *
 * `referencesTo` 自 H2 批交付以来在测试之外**零消费者**；本批是它的第一个。
 *
 * ## 为什么是「被 N 处用到」这一条信号（逐一对照过既有呈现面：同一状态只在一处显示）
 *
 * | 面 | 答的问题 | 与本批的关系 |
 * |---|---|---|
 * | 悬停（`app/src/monaco/kojo-hover.ts`） | 光标下这个**记号**的中文名是什么 | 正向词义，零重叠 |
 * | 转到定义 / Peek（D4，`kojo-definition.ts`） | 这个名字**定义在哪** | **正向**边；本批给**反向**边（谁用到了我） |
 * | 文档大纲 B3 / 折叠 D3 / 面包屑 D1 | 这篇文档的**结构** | 本批不动结构，只在结构行上补一句话 |
 * | 工作区符号 D2（`ctrl+T` / `Palette.tsx`） | 全项目里**谁叫这个名字** | 名字→定义；本批是 定义→用量 |
 * | 问题面板 / 波浪线（B9） | 这一行**写错了**吗 | 用量不是对错 |
 * | 条件矩阵面板 | 这个函数**在什么条件下会走到** | 已有一处权威呈现，本批刻意不在行上重复 |
 * | 函数树面板（`ui-kojo-navigator`） | 项目里**有哪些函数** | 名录不含用量 |
 *
 * 一句话：**「这一处定义被用了几次」此前哪一面都给不出**。
 */

/* 口径一：**「没人调用」不说**。真实语料 110,123 个唯一定义里 **70,612 个（64.1%）**拿不到任何反向
 * 引用——`*CALLFORM` 的参数、`JUMP`/`GOTO` 目标、CSV 数据驱动的派发都在引用口径之外
 * （契约 `ErbReference.kind` 的「已知排除」）。那不是「没人调用」，是「我证明不了有人调用」；
 * 把后一句写成前一句等于给三分之二的函数扣一顶帽子，而且**每两个函数点一个**——满屏标记
 * 不是信息。⇒ 只在有可证明的东西可说时开口：一条引用都没有 ⇒ 这一行闭嘴。
 * 缺席 =「无话可说」这一个含义必须保住，所以下面那条大数降噪用「换个说法」而不是「闭嘴」。
 *
 * 重名函数同样不计数：反向边按**名字**聚合，两处定义无从分账，给谁都是猜。
 * 实测全库 12 个重名、涉及 71 处定义（占定义 0.06%）⇒ 让开这 0.1% 换「每条注解都可核对」。
 */

/* 口径二：**大数不报精确数**。语料 39,511 个可标注名字的处数分布 P50=1 / P90=1 / P99=31 /
 * P99.9=495 / P99.99=3,003 / max=67,302（`HPH_PRINT`；次位 `FIRSTTIME` 15,174，再 3,326 /
 * 3,003 / 2,983 / 2,839……）。这条尾巴是**引擎级工具函数**与**作者手写口上函数**的分界，
 * 不是连续体的两端：五位数的「被 67302 处用到」对作者没有动作含义（他既改不动也不该改），
 * 但「这条是系统级、满项目都在用」确实是信息。
 * ⇒ 处数严格大于 {@link USAGE_LENS_BIG_COUNT} 就改报 `1000+`。界线取 P99.9（495）的**下一个
 * 数量级** ⇒ 手写函数（99.9% 的名字）一律拿到真数，全库只有 16 个名字（占可标注 0.04%）
 * 进这一档，标签最宽五个数字，不会撑破那一行。
 * 刻意**不消音**：消音会让「这一行没有注解」同时表示「证明不了」与「用得太多了」两件事，
 * 而作者无从分辨——宿主那侧「预算全有或全无」护的是同一条不变量（缺席只许有一个含义）。
 * 这条口径住在**本包**：什么算「系统级」是 ERB 反向索引的事实，宿主 UI 不许认识 `HPH_*`（铁律 1）。
 */

/**
 * 「大数」界线：处数**严格大于**它才改报 `+`（读数与取舍见上一段）。
 * 1,000 = 语料 P99.9（495）的下一个数量级，故作者手写的函数一律拿到精确数。
 */
export const USAGE_LENS_BIG_COUNT = 1000;

/** 计数判据要问的两件事（都只读已建好的项目索引；缺席即不答，见注册注） */
export interface UsageLensSource {
  /** 这个**归一化**名字在项目里有几处定义（`0` = 缓冲区里刚写出来、索引还不认识） */
  definitionsOf(normalizedName: string): number;
  /** 这个**原样**名字的全部出现（含定义行自身；口径见契约 `ErbReference.kind`） */
  referencesOf(normalizedName: string): readonly ErbReference[];
}

/** 一处使用的去重键：同一文件同一行写两遍（`PRINT F, F`）算**一处**——标签说的是「处」 */
const siteKey = (ref: ErbReference): string => `${ref.filePath}\u0000${ref.line}`;

/**
 * 定义列表 → 行上注解（**纯函数**）。
 *
 * 只给「有非定义引用」且「全项目只此一处定义」的名字说话（两条口径见文件头）。
 * 落点取该名字**第一条**可证明的使用处（索引序 = 文件遍历序 → 行 → 列，确定）——
 * 作者是「从这个函数出发去看谁在用它」，第一处就是入口；余下由点击后继续 F12 / 搜索走。
 * 计数在越过 {@link USAGE_LENS_BIG_COUNT} 后**立即早停**：那里只想知道「过没过界」，
 * 于是最坏一名（`HPH_PRINT` 67,303 个引用点）也只建 1,001 个键，不再为无意义的精确数
 * 走完整张表。
 */
export function usageLenses(functions: readonly ErbFunction[], source: UsageLensSource): EditorCodeLens[] {
  const out: EditorCodeLens[] = [];
  for (const fn of functions) {
    // 只有一处定义才谈得上「这一处被用了几次」
    if (source.definitionsOf(fn.normalizedName) !== 1) continue;
    let count = 0;
    let first: ErbReference | undefined;
    const seen = new Set<string>();
    for (const ref of source.referencesOf(fn.name)) {
      if (ref.kind === 'definition') continue;
      const key = siteKey(ref);
      if (seen.has(key)) continue;
      seen.add(key);
      count++;
      first ??= ref;
      if (count > USAGE_LENS_BIG_COUNT) break; // 只要知道过没过界
    }
    if (!first) continue; // 只有定义行自身 = 证明不了有人用它 ⇒ 闭嘴
    out.push({
      line: fn.startLine,
      label: count > USAGE_LENS_BIG_COUNT ? `被 ${USAGE_LENS_BIG_COUNT}+ 处用到` : `被 ${count} 处用到`,
      target: { filePath: first.filePath, line: first.line, column: first.column },
    });
  }
  return out.sort((a, b) => a.line - b.line);
}

/* ============================== `$` 标签行上注解（原 label-lens.ts；守 201 文件闸并入，2026-11-02） ============================== */


/**
 * `$` 标签行上注解（T12，2026-10-16 erb-deep 批）：**这个标签在函数内被跳了几次**。
 *
 * 与函数行的「被 N 处用到」（`usage-lens.ts`）同一呈现面、同一宿主预算，只是判据不同：
 * 标签是**函数局部作用域**（契约 `ErbLabel.functionStartLine`），引用 = 同一函数内
 * `JUMP` / `GOTO` / `TRYJUMP` / `TRYGOTO` 行首关键字后的**裸**标签名（`JUMP_FAMILY`
 * 单一真源在 `symbols.ts`——转到定义的标签腿用它，这里逐字复用，不开第二把尺子；
 * 漂移的表现会是"转定义跳得过去、引用数却是 0"）。
 *
 * 判据边界（fail-open / 错标比不标危险）：
 * - 名字与关键字之间有非空白字符（`TRYGOTOFORM` 那类动态形态本就不在
 *   `JUMP_FAMILY` 里；槽位不裸 = 不算）；
 * - 变量成员访问（`:` 紧邻）不算标签名；
 * - 注释、字符串内容、`[SKIPSTART]` 区、`$` / `@` / `#` 行由 `visibleCodeLines`
 *   的屏蔽面统一挡掉；
 * - 跨函数的 `JUMP 同名` 不算（标签不是全局的——引擎语义）。
 *
 * **0 引用也开口**（与函数注解的"没人调用不说"刻意不同）：标签引用面是**可证明闭集**
 * （跳转只可能是 JUMP 系裸名，没有 `*CALLFORM` / CSV 派发那种口径外的形态），
 * "未引用"是确定事实而不是"证明不了"——它对作者的含义是"可清理"，正是这条注解的价值。
 * 删除动作不做（那是 Quick Fix 的领地，本条只说事实）。
 *
 * 纯函数：缓冲区进、注解出；标签是本文件事实（`parseErbText` 的 `labels`），
 * 项目索引零参与——与文档大纲 / 标签转定义同款口径。
 */

/** 一个标签的引用聚合（按"处"计：同一条 JUMP 行算一处） */
interface LabelAgg {
  count: number;
  seenLines: Set<number>;
  first?: EditorSymbolLocation;
}

/** 聚合键：函数局部作用域 ⇒ (所属函数定义行, 归一化标签名) */
const labelKey = (functionStartLine: number, upperName: string): string =>
  `${functionStartLine}\u0000${upperName}`;

/**
 * 单文件的标签行上注解（**纯函数**）。
 * `file` 来自 `parseErbText`（脏缓冲跟着编辑走），`text` 是同一份缓冲区文本。
 */
export function labelLenses(file: ErbFile, text: string): EditorCodeLens[] {
  const labels = file.labels;
  if (!labels || labels.length === 0 || text.length === 0) return [];
  // 定义表：键 → 标签（跳转扫描只认"确实定义过的"，未定义跳转目标不归本条管）
  const defined = new Map<string, ErbLabel>();
  for (const l of labels) defined.set(labelKey(l.functionStartLine, l.name.toUpperCase()), l);
  const aggs = new Map<string, LabelAgg>();

  /** 1 基行 → 所属函数定义行（`@` 行按序遍历时维护；第一个 `@` 之前 = -1） */
  const startByLine = new Map<number, number>();
  for (const fn of file.functions) startByLine.set(fn.startLine, fn.startLine);
  let currentFuncStart = -1;

  for (const { line, raw, codeView, isDefinition } of visibleCodeLines(text)) {
    if (isDefinition) {
      const s = startByLine.get(line);
      if (s !== undefined) currentFuncStart = s;
      continue;
    }
    // 行首 JUMP 系判定（与 symbols.ts 的 jumpKeywordEndOf 同一写法、同一张表）
    const indent = raw.length - raw.trimStart().length;
    const lead = /^[A-Za-z_]+/.exec(raw.slice(indent));
    if (!lead || !JUMP_FAMILY.has(lead[0]!.toUpperCase())) continue;
    const keywordEnd = indent + lead[0]!.length;
    // 代码视野是惰性方法（2026-10-16 LS-R6 批）：只在确定是跳转行时才付这趟钱
    const code = codeView();
    // 槽位切分与 `jumpSlotOf` 同一张表（标签尺 + 动态 / 成员访问守卫；裸名，动态形态不猜）
    const slot = labelSlotTokenAt(code, keywordEnd);
    if (slot === null) continue;
    const key = labelKey(currentFuncStart, slot.text.toUpperCase());
    const label = defined.get(key);
    if (label === undefined) continue; // 跳向未定义标签 / 跨函数同名：不归本条管
    if (currentFuncStart !== label.functionStartLine) continue; // 防御：函数区间外不归
    let agg = aggs.get(key);
    if (agg === undefined) {
      agg = { count: 0, seenLines: new Set() };
      aggs.set(key, agg);
    }
    if (agg.seenLines.has(line)) continue;
    agg.seenLines.add(line);
    agg.count++;
    agg.first ??= { filePath: file.path, line, column: slot.start + 1 };
  }

  const out: EditorCodeLens[] = [];
  for (const l of labels) {
    const agg = aggs.get(labelKey(l.functionStartLine, l.name.toUpperCase()));
    const count = agg?.count ?? 0;
    out.push(
      count > 0
        ? { line: l.line, label: `${count} 处引用`, target: agg!.first }
        : { line: l.line, label: '未引用' },
    );
  }
  return out.sort((a, b) => a.line - b.line);
}
