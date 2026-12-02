/**
 * 可搬运任务（并行运输层；2026-10-12「内核优化」批 · 例 1 之"首次加载也要快"）。
 *
 * ## 为什么
 *
 * 索引构建的墙钟时间由**纯 CPU 的解析**主导：真实语料 2,317 文件 / 362 万行，
 * `parseErbText` 串行耗时实测约 **2.6 s**（探针：读盘+解析 4,290 ms，其中读盘为
 * `readFileSync` 串行）。切片让路只能改善"卡不卡"，改不了"要等多久"——
 * **要真提速必须多线程并行**。
 *
 * ## 分工（铁律：IO 不搬）
 *
 * - 主线程：`walkDir` + `stat` + `readText`（Tauri IPC 留主线程——worker 内 invoke
 *   的可用性未经本仓库验证，不值得赌；见 `docs/archive/PERF-REVIEW-2026-10-11.md` §四）；
 * - 并行通道：**只搬纯解析**（`text` → `ErbFile`，纯数据进、纯数据出）。
 *
 * ## 单一真源
 *
 * 任务表由本模块导出，**宿主侧 `registerTask`（本地实现/回退）与 worker 入口
 * （`handleComputeRequest`）共用同一份**——避免两侧映射漂移（kind 写错会静默退化为
 * "unknown compute task kind"）。
 */
import type {
  ComputeTaskTable,
  ControlFlowStatement,
  EditorDecoratePayload,
  EditorDecoratorBulkPayload,
  EditorDecoratorBulkResult,
  EditorTextEdit,
  ErbIndex,
  ErbParam,
  LineDecoration,
} from '@kojo/plugin-api';
import {
  ERB_ENGINE_RESERVED_IDENTIFIERS,
  ERB_ENGINE_STRING_IDENTIFIERS,
  NATIVE_SEMANTIC_CODES,
  isErbDialectPath,
} from '@kojo/plugin-api';
import { splitEolLines } from '@kojo/plugin-api/eol';
import type { ArityCatalog } from './arity';
import { agreedParamsOf, arityParamsOf, collectArityDiagnostics } from './arity';
import { BUILTIN_FUNCTION_NAMES, collectBuiltinArgDiagnostics } from './builtins';
import { projectDeclaredNames } from './dim-index';
import {
  collectDataflowDiagnostics,
  collectDefiniteAssignmentDiagnostics,
  collectUnreachableCodeDiagnostics,
} from './dataflow';
import { collectFormPlaceholderDiagnostics } from './form-placeholders';
import { collectLabelTargetDiagnostics } from './label-targets';
import { collectTypeCheckDiagnostics } from './type-check';
import { parseErbText, scanControlFlow } from './scanner';
import { collectUndefinedNameDiagnostics, type UndefinedNameDiagnosticsInput } from './undefined-name';
import { checkStructureReport, MAX_STRUCTURE_ISSUES, STRUCTURE_TRUNCATED_CODE } from './structure';
import { structureDiagnostic } from './structure-fix';
import {
  dimNameShapesOf,
  scanFileNames,
  splitErbLines,
  visibleCodeLineList,
  type FileDimRefs,
  type FileRefs,
} from './references';

/** 任务 kind：纯解析一个 ERB 文件 */
export const PARSE_FILE_TASK = 'erb.parseFile';
/** 任务 kind：控制流骨架扫描（条件抽取的 CPU 主段） */
export const SCAN_FLOW_TASK = 'erb.scanControlFlow';
/**
 * 任务 kind（2026-10-16 装饰热路径批）：**结构波浪线整条链**（全文体检 + 诊断成形）。
 *
 * 这是 `ui.editor.decorator`（id `erb-structure`）的可搬运实现——编辑器每 250ms 停顿
 * 就把整份文件重扫一遍，纯 CPU、纯数据，正是该搬进 worker 的那一类。
 */
export const STRUCTURE_DECORATIONS_TASK = 'erb.structureDecorations';
/**
 * 任务 kind（REFS-WORKER，2026-10-21）：**反向引用批量扫描**（一批正文 + 项目名录 → 逐文件 `FileRefs`）。
 *
 * 这一段此前是全仓最后一块"整棵语料的纯 CPU 扫描留在主线程"的账（真语料快照未命中轮
 * `refs scan 7,388ms`，见 STATE §二）。判据本体 `scanFileRefs` 一个字都不改，本文件只做
 * "把 `hasName` 闭包换成**名录数据**"这一件事：worker 拿名录建 Set、按同一个 `hasName` 谓词扫。
 */
export const SCAN_REFS_TASK = 'erb.scanRefs';
/**
 * 任务 kind（R4b，2026-10-29）：**整项目扫描的三条语义诊断腿，一批文件一次算**。
 *
 * 与 `erb.structureDecorations`（编辑器，一次一份）的区别只在粒度：整轮扫描 400 文件时，
 * 逐文件搬运要把**跨文件上下文**（声明名表 / 实参目录 / 影子函数集）序列化 400 遍，
 * 而它属于整份项目态、与文件内容无关。批量载荷让这份上下文**每批只序列化一次**。
 *
 * 判据本体仍是 `semantic-diagnostics.ts` 的 `collectErbSemanticDiagnostics` 一处；
 * 本任务只做"把序列化快照折成它认识的三处事实"这一件事（`isUserFunction` 与
 * `arityCatalog` 都是它的既有注入位，R4b 没有新增分支）。
 */
export const SEMANTIC_DIAGNOSTICS_TASK = 'erb.semanticDiagnosticsBulk';

export interface ParseFilePayload {
  text: string;
  path: string;
}

/**
 * `erb.parseFile` 的**通道回传形态**：解析结果以 JSON 文本回传，而不是 `ErbFile` 对象图。
 *
 * 真机冷开那一帧 `Worker.onmessage`（2.1–2.2s）落点**早于 `kojo.functionChanged`** ⇒ 量的是索引阶段
 * 2,120 条 `parseFile` 的收结果。`ErbFile` 是"80k 浅对象 + 每对象若干字符串"，而结构化克隆按条数
 * 计价（同源读数见 `ScanRefsPayload` 头注）；同形载荷 99k 函数实测：对象图 1,232ms / `JSON.parse` 293ms。
 */
export interface ParseFileWire {
  /** `ErbFile` 的 JSON 文本（worker 内 `stringify`） */
  fileJson: string;
}

export interface ScanFlowPayload {
  text: string;
}

/** 引用批扫的连接符（名字是 `\p{L}\p{N}_` 记号串，按判据不可能含换行；含了会被下面的条数自证抓住） */
const NAME_JOIN = '\n';

/**
 * `erb.scanRefs` 的载荷（REFS-WORKER）。
 *
 * **名录为什么走"连接串 + 条数"而不是 `string[]`**：结构化克隆 99,030 枚字符串的**主线程序列化**
 * 实测每次 8.6ms（整轮 37 块 ≈ 318ms），而 5.8MiB 单串只 1.4ms（整轮 ≈ 52ms）；整轮正文
 * （183.5MiB / 96.2M 码元）本身序列化只 169ms ⇒ 名录才是那笔可省的固定税。
 * 串到 worker 侧要 `split` + 建 Set（本机实测 190–300ms/槽，受后台负载影响），
 * 按名录指纹缓存后**每槽每代只付一次**（4 槽并行摊到关键路径 ≈ 一次）。
 * `namesCount` 是**条数自证**：拆出来条数不符（名字里真混进了连接符）就抛错 ⇒ 调用方回退内联老路径，
 * 绝不用一份残缺名录去扫（宁慢不错，且不静默）。
 */
export interface ScanRefsPayload {
  /** 名录摘要（与快照溯源位同一把尺：`snapshot.nameSetDigest`）；worker 侧按它缓存 Set */
  namesFp: number;
  /** 名录条数（split 后自证） */
  namesCount: number;
  /** 归一化名录，`\\n` 连接 */
  namesJoined: string;
  /** 全局变量名（`#DIM` 族）摘要（v17；与函数名录分开——两张表失效条件不同） */
  dimNamesFp: number;
  dimNamesCount: number;
  /** 归一化全局变量名，`\\n` 连接（空表合法：项目里一个全局声明都没有） */
  dimNamesJoined: string;
  /** 待扫正文（与调用方给的路径数组同序；空串是"读失败位"，由调用方就地剔掉，不进本载荷） */
  texts: string[];
}

/**
 * 单文件的批扫产出（REFS-PROVENANCE，2026-10-22）：refs 之外**顺带**交回该文件的
 * 候选记号集（问过 `hasName` 的一切记号，'\n' 连接；'' = 没有候选）。
 *
 * 为什么搭这趟车：候选收集只在**重扫那批文件**上发生（复用文件自带盘上候选位），
 * 而重扫本来就要走这条通道——让 worker 与内联老路径产出**同形**（调用方逐位对拍），
 * 溯源巡检就能把"名录变掉的名字 ∩ 候选集"的判定落到每份文件上，全树重扫就此退役。
 * 记号判据是 `\p{L}\p{N}_` ⇒ 候选**不可能含连接符**（真语料 3971 文件 / 170 万候选实测
 * `sepSafe=true`），仍由调用方的形状自证兜底。
 */
export interface ScanRefsFileResult {
  refs: FileRefs;
  /** 该文件的候选记号集，`\\n` 连接（归一化大写；顺序 = 扫描序，无语义） */
  candidates: string;
  /** 该文件的变量提及流水（v17，步长 `DIM_REF_STRIDE`；空数组 = 扫过、确实没有） */
  dimRefs: FileDimRefs;
}

/** 名录 Set 的跨请求缓存（单槽一份；指纹变了自然作废） */
let refsNameCache: { fp: number; set: ReadonlySet<string> } | null = null;
/** 变量名录 Set 的跨请求缓存（v17；与函数名录分开，两者清单不同、失效条件也不同） */
let dimNameCache: { fp: number; set: ReadonlySet<string>; shapes: ReadonlySet<number> } | null = null;

function nameSetOf(fp: number, count: number, joined: string): ReadonlySet<string> {
  // 空名录是合法输入（这一轮项目里一个函数都没有）；`''.split('\n')` 会得 `['']`，
  // 所以条数自证要在**空表**上单独判，不能拿 split 的结果去比。
  const parts = count === 0 ? [] : joined.split(NAME_JOIN);
  if (parts.length !== count) {
    throw new Error(`refs name set unusable: split produced ${parts.length} entries for namesCount ${count}`);
  }
  return new Set(parts);
}

function refsNameSetOf(payload: ScanRefsPayload): ReadonlySet<string> {
  if (refsNameCache !== null && refsNameCache.fp === payload.namesFp) return refsNameCache.set;
  const set = nameSetOf(payload.namesFp, payload.namesCount, payload.namesJoined);
  refsNameCache = { fp: payload.namesFp, set };
  return set;
}

function dimNameSetOf(payload: ScanRefsPayload): { set: ReadonlySet<string>; shapes: ReadonlySet<number> } {
  if (dimNameCache !== null && dimNameCache.fp === payload.dimNamesFp) return dimNameCache;
  const set = nameSetOf(payload.dimNamesFp, payload.dimNamesCount, payload.dimNamesJoined);
  // 形状键集**必须与名录同一份**（`DimNameScan.shapes` 的契约）：现拼而不是再传一份载荷。
  dimNameCache = { fp: payload.dimNamesFp, set, shapes: dimNameShapesOf(set) };
  return dimNameCache;
}

/**
 * 批量引用扫描（**纯函数**，两侧共用同一份 ⇒ 有 worker / 无 worker 同产出）。
 *
 * `hasName` / `dims.has` 由两张名录 Set 现拼，谓词与主线程侧 `byName.has(upper)` /
 * `globalDimNames.has(upper)` 逐位同判据；扫描本体是 `references.ts:scanFileNames`，
 * 本函数不掺任何判据（等价对拍见 `tests/refs-offload-equiv.test.ts`）。
 */
export function scanRefsBatch(payload: ScanRefsPayload): ScanRefsFileResult[] {
  const names = refsNameSetOf(payload);
  const dimNames = dimNameSetOf(payload);
  return payload.texts.map((text) => {
    const candidates = new Set<string>();
    const dimRefs: (string | number)[] = [];
    const refs = scanFileNames(text, {
      hasName: (upper: string) => names.has(upper),
      collect: (u: string) => {
        candidates.add(u);
      },
      dims: {
        has: (upper: string) => dimNames.set.has(upper),
        shapes: dimNames.shapes,
        emit: (name: string, line: number, column: number) => {
          dimRefs.push(name, line, column);
        },
      },
    });
    return { refs, candidates: [...candidates].join(NAME_JOIN), dimRefs };
  });
}

/** 观测面：当前槽是否已持有名录 Set（一次性取证用，不参与判据） */
export function refsNameCacheState(): { fp: number; size: number } | null {
  return refsNameCache === null ? null : { fp: refsNameCache.fp, size: refsNameCache.set.size };
}

/** 载荷的名录三位（每轮构建算一次、逐块复用同一枚串，不逐块重连） */
export type ScanRefsNamesPart = Pick<
  ScanRefsPayload,
  'namesFp' | 'namesCount' | 'namesJoined' | 'dimNamesFp' | 'dimNamesCount' | 'dimNamesJoined'
>;

/**
 * 名录组装（**连接符与条数只在这一处定形**，宿主与 worker 不许各写一遍）。
 *
 * `names` 传索引的 `byName.keys()`、`dimNames` 传全局 `#DIM` 名集；调用方按轮缓存返回值
 * 再逐块 `{ ...names, texts }` —— 99,030 名 `join` 一次约 5ms，逐块重连会把这条税
 * 又交回主线程（实测见交付读数）。
 */
export function scanRefsNamesOf(
  namesFp: number,
  names: Iterable<string>,
  dimNamesFp: number,
  dimNames: Iterable<string>,
): ScanRefsNamesPart {
  const parts = [...names];
  const dimParts = [...dimNames];
  return {
    namesFp,
    namesCount: parts.length,
    namesJoined: parts.join(NAME_JOIN),
    dimNamesFp,
    dimNamesCount: dimParts.length,
    dimNamesJoined: dimParts.join(NAME_JOIN),
  };
}

/**
 * 结构波浪线的**单一真源**（契约 `ui.editor.decorator` 的 `decorate` 与任务实现共用它）。
 *
 * 两处各写一遍必然漂移——漂移的表现是"有并行通道时波浪线一种、通道挂了另一种"，
 * 那种不一致比慢十倍更糟。适用性判据（方言扩展名 / 空文本）也在这一份里。
 *
 * **走的是全量入口 `checkStructureReport(text, path)` 而不是只跑配对那一趟**（2026-10-26 A4，
 * D04b 起换成报告版——判据与 `checkStructure` 同一处，额外的只是"压掉了多少条"）：
 * 声明面两类（`#DIM` 硬规则 / `#FUNCTION` 收尾）与头文件形态此前只到服务面，编辑器
 * 一条都看不到——`checkStructure` 的头注写着"宿主只认一个答案"，而当时宿主根本没调它。
 * 判据（`dim-invalid` / `return-form` / `erh-invalid`）都已按"只在拿得准的地方说话"
 * 收过真语料（8 盘：`#DIM` 族 143,167 行 0 命中、`.ERH` 648 份 0 命中），
 * 所以这里不会把假红带上屏。带 `path` 的另一个用途：`.ERH` 的专属判据要靠扩展名分派。
 */
export function erbStructureDecorations({ path, text }: EditorDecoratePayload): LineDecoration[] {
  if (!isErbDialectPath(path) || text.length === 0) return [];
  // 逐字段的形状只住在 `structureDiagnostic` 一处：💡 那边给出的"我修的是哪条诊断"
  // 用的就是同一个函数 ⇒ 波浪线与快速修复不可能对不上（B9 的关联键全靠它）。
  // `source`（产出贡献的 id）也住在那里——盖在调用点就等于只给装饰器一路盖章。
  const { issues, truncated } = checkStructureReport(text, path);
  const decorations = issues.map((issue) => structureDiagnostic(issue));
  // 截断必须出声（D04b）：`structure.ts` 的显示预算到顶后**不再追加**条目，那句
  // "还有多少条没列出来"就归这里补——它是本贡献产出的一件事，所以 `source` 与其余
  // 结构诊断同一个 `erb-structure`；档位 `info` 因为它不是又一处缺陷，而是**列表不完整**。
  if (truncated > 0) decorations.push(truncationDecoration(truncated));
  return decorations;
}

/**
 * 「这张列表不完整」那一条（D04b）——**不是**一条结构发现，故不经过 `structureDiagnostic`。
 *
 * 为什么必须与 `structureDiagnostic` 分开：那一份是"发现 ↔ 💡 修复"的关联键，五字段
 * 逐字相等才有意义；本条目没有可修的东西（`truncated` 描述的是"没上屏的条目有多少"，
 * 不是某一行的错），若借用同一个形状，作者会在 `Ctrl+.` 里看到一个修不了的动作。
 * `structure-fix.ts` 的输入是 `ErbStructureIssue`，本条不是发现 ⇒ 💡 面天然看不到它。
 *
 * 行号固定第 1 行：它是整份文件的一句话，与"诊断规则本轮执行失败"那条失败账同一种落点。
 */
function truncationDecoration(truncated: number): LineDecoration {
  return {
    line: 1,
    severity: 'info',
    message: `这个文件的结构问题太多：只列出前 ${MAX_STRUCTURE_ISSUES} 条，另有 ${truncated} 条没列出来。`,
    code: STRUCTURE_TRUNCATED_CODE,
    source: 'erb-structure',
  };
}

/**
 * 整项目扫描的**跨文件上下文**（`erb.semanticDiagnosticsBulk` 的载荷头；R4b）。
 *
 * 三处事实就是 `collectErbSemanticDiagnostics` 对项目态的全部依赖：
 * 声明名（`#DIM` 族，未定义名腿）、实参目录（实参腿）、影子函数集（内建实参腿）。
 *
 * **为什么名录走"连接串 + 条数"而不是 `string[]`**：与 `ScanRefsPayload` 的同一条理由
 * （见那边的读数）——结构化克隆按条数计价，整轮扫描要把这份上下文**每批**送一次
 * （400 文件 / 16 一批 = 25 次），`string[]` 的每枚字符串都是一笔税，单串只按字节算。
 * `*Count` 是**条数自证**：拆出来条数不符就抛错 ⇒ 调用方回退逐文件（宁慢不错，不静默）。
 *
 * `arityJoined` 每行一枚函数：`名字\t形参1,形参2*`（`*` = 有默认值）。只收**多处定义
 * 一致**的那些名字（判据 = `agreedParamsOf`），其余名字在 worker 侧查不到 = `null` =
 * 与 `arityParamsOf` 给出 `null` 逐位同义（都表示"证明不了 ⇒ 一条不报"）。
 *
 * `shadowed` 只装**与内建签名表同名**的项目函数：内建诊断只在它认识的名字上问
 * `isUserFunction`，其余名字过滤掉是等价变换，不是近似。
 */
export interface SemanticBulkContext {
  /** 上下文指纹（每次从索引重建都换号）；worker 侧按它缓存解析结果 */
  fp: number;
  dimsCount: number;
  dimsJoined: string;
  stringsCount: number;
  stringsJoined: string;
  arityCount: number;
  arityJoined: string;
  /** 归一化（大写）的内建同名项目函数 */
  shadowed: readonly string[];
}

/** 连接符：声明名与函数名都是 `\p{L}\p{N}_` 记号串，按判据不可能含换行/制表/逗号 */
const LIST_JOIN = '\n';
const ARITY_FIELD = '\t';
const PARAM_JOIN = ',';
const DEFAULT_MARK = '*';

/** 形参表编码（`P1,P2*`；空表 = 空串，与"没这一项"靠行内制表位区分） */
export function encodeArityParams(params: readonly ErbParam[]): string {
  let out = '';
  for (let i = 0; i < params.length; i++) {
    if (i > 0) out += PARAM_JOIN;
    out += params[i]!.hasDefault ? params[i]!.name + DEFAULT_MARK : params[i]!.name;
  }
  return out;
}

function decodeArityParams(encoded: string): ErbParam[] {
  if (encoded === '') return [];
  return encoded.split(PARAM_JOIN).map((raw) => {
    const hasDefault = raw.endsWith(DEFAULT_MARK);
    return { name: hasDefault ? raw.slice(0, -1) : raw, hasDefault };
  });
}

/** 上下文解析后的形状（worker 侧每次进程只解析一次，按 `fp` 缓存） */
interface SemanticContextView {
  readonly dims: readonly string[];
  readonly strings: readonly string[];
  readonly arity: ArityCatalog;
  readonly isUserFunction: (normalizedName: string) => boolean;
}

/** 上下文缓存的**唯一一份**（单槽一份；指纹或三项条数变了自然作废） */
let semanticCtxCache:
  | {
      fp: number;
      dimsCount: number;
      stringsCount: number;
      arityCount: number;
      shadowedCount: number;
      view: SemanticContextView;
    }
  | null = null;

function splitWithCount(joined: string, count: number, what: string): string[] {
  // 空表是合法输入（这一轮项目里一个声明都没有）；`''.split('\n')` 会得 `['']`，
  // 所以条数自证要在空表上单独判，不能拿 split 的结果去比。
  const parts = count === 0 ? [] : joined.split(LIST_JOIN);
  if (parts.length !== count) {
    throw new Error(`semantic bulk ctx unusable: ${what} split produced ${parts.length} entries for count ${count}`);
  }
  return parts;
}

function semanticViewOf(ctx: SemanticBulkContext): SemanticContextView {
  // 命中条件不止指纹：三项条数也一起比。`fp` 由本侧发号，正常路径上不可能撞；
  // 但"指纹对、内容被换过"这种上下文**必须**在 O(1) 里被识别出来（否则缓存会把
  // 上一批的名录继续喂给下一批——错得悄无声息，比慢一百倍糟）。
  if (
    semanticCtxCache !== null &&
    semanticCtxCache.fp === ctx.fp &&
    semanticCtxCache.dimsCount === ctx.dimsCount &&
    semanticCtxCache.stringsCount === ctx.stringsCount &&
    semanticCtxCache.arityCount === ctx.arityCount &&
    semanticCtxCache.shadowedCount === ctx.shadowed.length
  ) {
    return semanticCtxCache.view;
  }
  const dims = splitWithCount(ctx.dimsJoined, ctx.dimsCount, 'dims');
  const strings = splitWithCount(ctx.stringsJoined, ctx.stringsCount, 'strings');
  const lines = ctx.arityCount === 0 ? [] : ctx.arityJoined.split(LIST_JOIN);
  if (lines.length !== ctx.arityCount) {
    throw new Error(`semantic bulk ctx unusable: arity split produced ${lines.length} entries for count ${ctx.arityCount}`);
  }
  const arityMap = new Map<string, ErbParam[]>();
  for (const line of lines) {
    const cut = line.indexOf(ARITY_FIELD);
    if (cut <= 0) throw new Error(`semantic bulk ctx unusable: arity line without separator`);
    arityMap.set(line.slice(0, cut), decodeArityParams(line.slice(cut + 1)));
  }
  const shadowed = new Set(ctx.shadowed);
  const view: SemanticContextView = {
    dims,
    strings,
    arity: (normalizedName: string) => arityMap.get(normalizedName) ?? null,
    isUserFunction: (normalizedName: string) => shadowed.has(normalizedName),
  };
  semanticCtxCache = {
    fp: ctx.fp,
    dimsCount: ctx.dimsCount,
    stringsCount: ctx.stringsCount,
    arityCount: ctx.arityCount,
    shadowedCount: ctx.shadowed.length,
    view,
  };
  return view;
}

/** 观测面：worker 槽当前缓存的上下文指纹（一次性取证用，不参与判据） */
export function semanticBulkCacheState(): { fp: number } | null {
  return semanticCtxCache === null ? null : { fp: semanticCtxCache.fp };
}

/** 上下文指纹的发号器（每次从索引重建 +1；worker 侧按它判缓存新旧） */
let bulkCtxSeq = 0;
/** 上下文按索引对象缓存：索引重建即换键，天然失效（与 `projectDeclaredNames` 同一把尺） */
const bulkCtxCache = new WeakMap<object, SemanticBulkContext>();

/**
 * 从项目索引**一次成型**整轮扫描的上下文（R4b；主线程调用，每索引对象只算一次）。
 *
 * 三处事实都从索引现读，但**回查方式与 `arityParamsOf` 逐位等价**而复杂度不同：
 * `arityParamsOf` 逐名 `find` 一遍函数表是 O(名字数 × 函数数)，整项目一次成型时
 * 这里预建 `startLine → 形参表`，逐名回查降到 O(1)；判据本体仍只 `agreedParamsOf` 一处。
 *
 * 只收 `agreedParamsOf` 给出结论的名字：那些"证明不了"的函数在 worker 侧查不到 ⇒
 * `null` ⇒ 与活索引路径逐位同义（都表示这一条不报），不是近似。
 */
export function buildSemanticBulkContext(index: ErbIndex): SemanticBulkContext {
  const cached = bulkCtxCache.get(index);
  if (cached !== undefined) return cached;
  const declared = projectDeclaredNames(index);
  // 每份文件的 startLine → 形参表（`params === undefined` 的条目**不建键**：
  // 缺席与"没有形参"是两件事，前者必须让 `agreedParamsOf` 判成"证明不了"）
  const paramAt = new Map<string, Map<number, readonly ErbParam[]>>();
  for (const [path, file] of index.files) {
    const at = new Map<number, readonly ErbParam[]>();
    for (const fn of file.functions) {
      if (fn.params !== undefined) at.set(fn.startLine, fn.params);
    }
    paramAt.set(path, at);
  }
  const arityLines: string[] = [];
  for (const name of index.byName.keys()) {
    const agreed = agreedParamsOf(index.byName.defsOf(name), (ref) => paramAt.get(ref.filePath)?.get(ref.startLine));
    if (agreed !== null) arityLines.push(name + ARITY_FIELD + encodeArityParams(agreed));
  }
  const ctx: SemanticBulkContext = {
    fp: ++bulkCtxSeq,
    dimsCount: declared.dims.length,
    dimsJoined: declared.dims.join(LIST_JOIN),
    stringsCount: declared.strings.length,
    stringsJoined: declared.strings.join(LIST_JOIN),
    arityCount: arityLines.length,
    arityJoined: arityLines.join(LIST_JOIN),
    // 内建诊断只在 `BUILTIN_SIGNATURES` 认识的名字上问 `isUserFunction` ⇒ 其余名字
    // 过滤掉是等价变换（见 `ErbSemanticDiagnosticsOptions.isUserFunction`）
    shadowed: BUILTIN_FUNCTION_NAMES.filter((n) => index.byName.has(n)),
  };
  bulkCtxCache.set(index, ctx);
  return ctx;
}

/**
 * 整项目扫描的语义诊断（**批量纯函数**；R4b）。
 *
 * `ctx === null` 与"索引为 null"**逐条等价**：实参腿 fail-open、声明名只有文本自身的、
 * 影子函数无从谈起——就是 `decorate` 在未开项目时的那一档。
 *
 * `maxSuggestions: 0` 是 R4a 的结论（扫描那一轮不算 did-you-mean），与
 * `decorate({..., bulk: true})` 传的是同一枚旋钮 ⇒ 两条路径的 `message` 也逐字相同。
 */
export function semanticDiagnosticsBulk(payload: EditorDecoratorBulkPayload): EditorDecoratorBulkResult {
  const ctx = (payload.ctx ?? null) as SemanticBulkContext | null;
  const view = ctx === null ? null : semanticViewOf(ctx);
  /**
   * `maxSuggestions: 0` **与上下文无关**（R4a 的结论）：扫描那一轮不算 did-you-mean，
   * 未开项目时也一样 ⇒ 这一格必须无条件在，否则"没有项目态"的那一档会和
   * `decorate({..., bulk: true})` 的文案分叉（差的就是尾巴那句"你是不是想写「X」"）。
   */
  const undefinedNames = {
    builtinNames: ERB_ENGINE_RESERVED_IDENTIFIERS,
    engineStringNames: ERB_ENGINE_STRING_IDENTIFIERS,
    maxSuggestions: 0,
    ...(view === null ? {} : { dimNames: view.dims, stringNames: view.strings }),
  };
  const options =
    view === null ? { undefinedNames } : { undefinedNames, arityCatalog: view.arity, isUserFunction: view.isUserFunction };
  const perFile = payload.files.map((file) =>
    collectErbSemanticDiagnostics({ path: file.path, text: file.text }, null, options).decorations,
  );
  return { perFile };
}

/** 本插件导出的可搬运任务表（宿主与 worker 侧共用） */
export const erbParserTasks: ComputeTaskTable = {
  [PARSE_FILE_TASK]: ((payload: ParseFilePayload): ParseFileWire => ({
    fileJson: JSON.stringify(parseErbText(payload.text, payload.path)),
  })) as never,
  [SCAN_FLOW_TASK]: ((payload: ScanFlowPayload): ControlFlowStatement[] => scanControlFlow(payload.text)) as never,
  [SCAN_REFS_TASK]: ((payload: ScanRefsPayload): ScanRefsFileResult[] => scanRefsBatch(payload)) as never,
  [STRUCTURE_DECORATIONS_TASK]: ((payload: EditorDecoratePayload): LineDecoration[] =>
    erbStructureDecorations(payload)) as never,
  [SEMANTIC_DIAGNOSTICS_TASK]: ((payload: EditorDecoratorBulkPayload): EditorDecoratorBulkResult =>
    semanticDiagnosticsBulk(payload)) as never,
};

/* ==================== 语义诊断的合并出口（批次十 S19；R4b 2026-10-29 从 `plugin.ts` 搬来） ====================

   这里是"同一份文件的三条腿合成一张诊断表"的唯一真源：实参个数（`arity.ts`）、未定义名
   （`undefined-name.ts`）、内建函数实参（`builtins.ts`）。两个消费者住在本模块与 `plugin.ts`：

   - `plugin.ts` 的装饰贡献 `erb-semantics`（编辑器那一轮，就地同步）；
   - 本文件的批量任务 `erb.semanticDiagnosticsBulk`（整项目扫描那一轮，worker 侧）。

   `plugin.ts` 已经在 import 本文件（任务表），判据若留在 `plugin.ts`，批量任务就得反向
   import 回去——那是一个真的模块环。搬到这里，两个消费者都只依赖它，环消失，而"两条路径
   共用同一个判据"由模块图本身保证，不靠注释提醒。

   为什么并进 `offload.ts` 而不独立一个模块（2026-10-31 并入主干时定）：独立模块会作为
   **第 200 枚**进开机图，而 `ps10-eager-graph` 的文件闸顶格是 199（"下一枚进图模块仍须先
   挪一枚出去"）。这一层的唯一消费者就是本文件的任务表与 `plugin.ts` 的贡献，没有第二个
   使用场景值得为它花掉那格额度。 */

/** 规则执行失败的可读诊断码（问题面板可定位；不改写既有两码） */
export const ERB_DIAGNOSTICS_RULE_FAILED = 'ERB_DIAGNOSTICS_RULE_FAILED';

/**
 * 未定义名诊断是否默认启用。
 *
 * true 的依据与读数见上方接线注②（批次十一收窄后语料误报可逐条解释）；
 * 关闭可由调用方显式传 `enableUndefinedNames: false`。
 */
export const UNDEFINED_NAME_DIAGNOSTICS_ENABLED = true;

/** 逐规则失败的记账形状（与校验器 `report.failedRules` 同一语义：不静默） */
export interface ErbDiagnosticsRuleFailure {
  /** 三条既有腿 + ERBDIAG 三车道（2026-11-29 铺轨时立的名，逐字进失败账文案） */
  readonly rule:
    | 'arity'
    | 'undefined-name'
    | 'builtin-args'
    | 'form-placeholders'
    | 'label-targets'
    | 'dataflow'
    | 'dataflow-assign'
    | 'dataflow-unreachable'
    | 'type-check';
  readonly message: string;
}

/**
 * 语义诊断的接线选项（默认值即生产口径；测试可覆盖目录/开关）。
 *
 * 三处事实（声明名 / 实参目录 / 用户函数谓词）都留了覆盖位：索引路径从 `index` 现读，
 * worker 路径从序列化快照拼——**判据分支一个都不多**（`collectErbSemanticDiagnostics`
 * 里没有 "if (worker)" 这一档，差别只在传进来的函数与数组）。
 */
export interface ErbSemanticDiagnosticsOptions {
  /** 覆盖未定义名默认开关 */
  readonly enableUndefinedNames?: boolean;
  /** 覆盖实参目录（测试注入；缺省由索引的 `arityParamsOf` 构造） */
  readonly arityCatalog?: ArityCatalog;
  /** 追加给未定义名的已知名集（适配器接入前留的 additive 口） */
  readonly undefinedNames?: Omit<UndefinedNameDiagnosticsInput, 'text' | 'path' | 'lines' | 'visible'>;
  /**
   * 覆盖"这个名字是不是本项目的用户函数"（additive，2026-10-29 R4b）。
   *
   * 唯一的消费者是内建实参诊断的**影子函数让位**：项目里存在同名用户函数时该名字整体不判
   * （用户定义优先，猜错边就是满屏假红）。索引在手的路径缺省由 `index.byName` 现读；
   * worker 路径传一份**只含内建同名的影子集**——判据只在 `BUILTIN_SIGNATURES` 认识的名字上
   * 被问，所以过滤掉其余名字**是等价的**，不是近似。
   */
  readonly isUserFunction?: (normalizedName: string) => boolean;
  /**
   * 是否把用户函数「少给必需」这一档定罪上屏（additive，D02 2026-11-24）。
   *
   * 缺省跟随 `arity.ts` 的 `MISSING_REQUIRED_DIAGNOSABLE_BY_DEFAULT`（= false）：
   * eraTW 语料该档 473 处命中全部落在"函数体内 `#DIM` 的私有数组当形参"这一不可证形态，
   * 引擎替作者合成默认值 ⇒ 上屏即假红。判据分档不受此开关影响（`arityOutcomeOf` 照旧）。
   * 这里只做**结构化转发**，不再有按消息子串筛的老机制。
   */
  readonly diagnoseMissingRequired?: boolean;
  /**
   * 覆盖跳转标签集（additive，U4）：当前函数内的 `$标签` 名快照。
   *
   * 索引在手路径缺省由 `index.files.get(path)` 的解析事实按函数行区间现读；worker / 批量
   * 快照路径暂未携带标签事实 ⇒ 缺席即 fail-open（缺数据 ≠ 目标不存在），不另起文本扫描兜底。
   */
  readonly labelNames?: readonly string[];
  /**
   * 诊断治理态（ERBDIAG-GOV U2，additive）：规则/码开关策略 + 基线棘轮。
   * 缺省 = 空策略 + 空基线：与改动前逐字同形，开关只提供能力，不为先上屏默认打开任何一项。
   */
  readonly governance?: {
    readonly policy?: RuleSwitchPolicy;
    readonly baseline?: DiagnosticBaseline;
  };
}

export interface ErbSemanticDiagnosticsResult {
  readonly decorations: LineDecoration[];
  readonly failedRules: readonly ErbDiagnosticsRuleFailure[];
  /**
   * 被规则 / 码开关关闭的诊断（ERBDIAG-GOV U2，additive）。
   *
   * 铁律四：被关掉的检查不许"凭空消失"——这份账把关闭动作到底吃掉了哪几条逐条留在
   * 结果里，供问题面板治理读数 / MCP / 测试核对。不进上屏波浪线流。
   */
  readonly disabledByPolicy: readonly LineDecoration[];
  /**
   * 命中基线的诊断（ERBDIAG-GOV U2 baseline，additive）。
   *
   * 基线内零红：这些条目不进新红计数；仍整份留在结果里供治理读数，不静默丢弃。
   */
  readonly baselineMatched: readonly LineDecoration[];
}

const SEVERITY_ORDER: Record<LineDecoration['severity'], number> = { error: 0, warning: 1, info: 2 };

/** 码/文案比较用码元序（不用 localeCompare：排序结果不随运行环境语言变化） */
function compareText(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
}

/**
 * 去重 + 稳定排序：行 → 起始列 → 结束列 → 严重度 → 码 → 文案。
 *
 * 两个模块各自的区间口径已一致（1 基、UTF-16、结束列不含端点）；同一位置同一码的
 * 重复项只留第一条（不同模块理论上不会重合，但索引重建/规则演化的路上留一道闸）。
 */
function sortAndDedupe(decorations: readonly LineDecoration[]): LineDecoration[] {
  const seen = new Set<string>();
  const out: LineDecoration[] = [];
  for (const d of decorations) {
    const key = `${d.line}\u0001${d.startColumn ?? ''}\u0001${d.endColumn ?? ''}\u0001${d.severity}\u0001${d.code ?? ''}\u0001${d.message}`;
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(d);
  }
  out.sort(
    (a, b) =>
      a.line - b.line ||
      (a.startColumn ?? 0) - (b.startColumn ?? 0) ||
      (a.endColumn ?? 0) - (b.endColumn ?? 0) ||
      SEVERITY_ORDER[a.severity] - SEVERITY_ORDER[b.severity] ||
      compareText(a.code ?? '', b.code ?? '') ||
      compareText(a.message, b.message),
  );
  return out;
}

/**
 * 合并三条语义诊断腿（**纯函数**：文本 + 索引 + 选项进、诊断/失败账出）。
 *
 * 索引为 null 时实参腿 fail-open（目录不可证 ⇒ 一条不报）；未定义名腿若被显式打开，
 * 仍可用文本自身的 `#DIM` / 形参判定（与模块缺省语义一致）。
 *
 * 三处事实的取法（R4b 起）：`options.arityCatalog` / `options.undefinedNames.dimNames`
 * / `options.isUserFunction` 显式给了就用给的，没给才回落到 `index` —— 于是"worker 拿着一份
 * 序列化快照"与"编辑器拿着活索引"走的是**同一串判据**，没有第二份实现。
 */
export function collectErbSemanticDiagnostics(
  file: { readonly path: string; readonly text: string },
  index: ErbIndex | null,
  options: ErbSemanticDiagnosticsOptions = {},
): ErbSemanticDiagnosticsResult {
  if (!isErbDialectPath(file.path) || file.text.length === 0) {
    return { decorations: [], failedRules: [], disabledByPolicy: [], baselineMatched: [] };
  }

  // 四家消费方共用一份扫描产物：切行一次、可见行摊平一次（此前各家各扫一遍，24k 行 16.8 ms/遍）
  const lines = splitErbLines(file.text);
  const visible = visibleCodeLineList(lines);

  const decorations: LineDecoration[] = [];
  const failedRules: ErbDiagnosticsRuleFailure[] = [];

  const catalog =
    options.arityCatalog ?? (index === null ? null : (normalizedName: string) => arityParamsOf(index, normalizedName));
  if (catalog !== null) {
    try {
      // D02 之后这里**没有过滤器**：`arity.ts` 只产出引擎真会失败的那一档
      // （`arityOutcomeOf` 的 `missing-required`），接线层拿文案子串筛判据的老机制已删。
      //
      // U11 投影闸：显式调用选项 > 项目治理显式放行（影子档 `arity/missing-required`）>
      // 编译期缺省（false）。判据分档不受影响——开关只决定这一档上不上屏，不按文案筛。
      const missingRequiredOptIn =
        options.diagnoseMissingRequired ??
        (options.governance?.policy ?? EMPTY_RULE_SWITCH_POLICY).missingRequiredEnabled;
      decorations.push(
        ...collectArityDiagnostics({
          path: file.path,
          text: file.text,
          catalog,
          visible,
          ...(missingRequiredOptIn === undefined ? {} : { diagnoseMissingRequired: missingRequiredOptIn }),
        }),
      );
    } catch (err) {
      failedRules.push({ rule: 'arity', message: String(err) });
    }
  }

  if (options.enableUndefinedNames ?? UNDEFINED_NAME_DIAGNOSTICS_ENABLED) {
    try {
      const declared = index === null ? { dims: [], strings: [] } : projectDeclaredNames(index);
      decorations.push(
        ...collectUndefinedNameDiagnostics({
          text: file.text,
          path: file.path,
          lines,
          visible,
          dimNames: declared.dims,
          stringNames: declared.strings,
          ...options.undefinedNames,
        }),
      );
    } catch (err) {
      failedRules.push({ rule: 'undefined-name', message: String(err) });
    }
  }

  /* ---------------- 内建函数实参诊断（A1 · exmeth 静态签名表） ----------------

     第三条腿，与用户函数两条腿的差异都是有意的：

     1. **不依赖索引**：签名表是静态数据 ⇒ 未打开项目 / 索引还没建好也判
        （`collectErbSemanticDiagnostics` 的索引可空，这一腿照常出）；
     2. **影子函数让位**：项目里存在同名用户函数时该名字整体不判——用户定义优先，
         猜错边就是满屏假红（`isUserFunction` 由调用点按索引现读，或由批量快照给）；
     3. **独立诊断码**（`ERB_BUILTIN_ARGS` / `ERB_BUILTIN_ARG_TYPE`）：问题面板可按码
        过滤，也不与用户函数那一路（`arity.ts` 只产 `missing-required`）互相污染。 */
  const isUserFunction =
    options.isUserFunction ?? (index === null ? undefined : (upper: string) => index!.byName.has(upper));
  try {
    decorations.push(
      ...collectBuiltinArgDiagnostics({
        path: file.path,
        text: file.text,
        visible,
        ...(isUserFunction === undefined ? {} : { isUserFunction }),
      }),
    );
  } catch (err) {
    failedRules.push({ rule: 'builtin-args', message: String(err) });
  }

  /* ==================== LANE-SLOT: fmt ====================
     见 `docs/BOARD.md` ERBDIAG-FMT（U3 占位符对账 / U4 跳转目标）。
     三车道唯一接缝之一：本车道的实现只改**本块**与 `form-placeholders.ts`，
     不碰下面两个 SLOT、不重排本函数既有腿、不改 ps10（由组长统一归因）。
     影子约定：本车道产出的每一条都带 `shadow: true`（宿主不画波浪线，MCP / 测试可读），
     U1/U2 落地后由治理开关统一翻闸——不许为"先上屏"绕过治理。 */
  try {
    decorations.push(
      ...collectFormPlaceholderDiagnostics({ path: file.path, text: file.text, lines, visible }),
    );
  } catch (err) {
    failedRules.push({ rule: 'form-placeholders', message: String(err) });
  }

  // U4 跳转目标存在性：与占位符腿各自独立 try/catch——一条炸了只记自己的失败账，不拖死另一条。
  // 标签集两条来源：活索引现读本文件解析结果；快照覆盖位 `options.labelNames`。两者都缺席 ⇒ fail-open。
  try {
    const indexedFile = index === null ? null : (index.files.get(file.path) ?? null);
    decorations.push(
      ...collectLabelTargetDiagnostics({
        path: file.path,
        text: file.text,
        lines,
        visible,
        ...(indexedFile === null ? {} : { file: indexedFile }),
        ...(options.labelNames === undefined ? {} : { labelNames: options.labelNames }),
      }),
    );
  } catch (err) {
    failedRules.push({ rule: 'label-targets', message: String(err) });
  }

  // 三个车道块各自独立 try/catch：一条腿炸了只跳这一类（失败照旧上屏，铁律四）。

  /* ==================== LANE-SLOT: flow ====================
     见 `docs/BOARD.md` ERBDIAG-FLOW（U5 未使用局部 / U6 未赋值先读 / U7 不可达代码）。
     只改本块与 `dataflow.ts`；影子与翻闸纪律同 fmt 块。 */
  try {
    decorations.push(
      ...collectDataflowDiagnostics({ path: file.path, text: file.text, lines, visible }),
    );
  } catch (err) {
    failedRules.push({ rule: 'dataflow', message: String(err) });
  }

  // U6 未赋值先读：与 U5 同模块、独立腿；炸了只跳这一类，失败账单列 rule 名。
  try {
    decorations.push(
      ...collectDefiniteAssignmentDiagnostics({ path: file.path, text: file.text, lines, visible }),
    );
  } catch (err) {
    failedRules.push({ rule: 'dataflow-assign', message: String(err) });
  }

  // U7 不可达代码：与 U5/U6 同模块、独立腿；炸了只跳这一类，失败账单列 rule 名。
  try {
    decorations.push(
      ...collectUnreachableCodeDiagnostics({ path: file.path, text: file.text, lines, visible }),
    );
  } catch (err) {
    failedRules.push({ rule: 'dataflow-unreachable', message: String(err) });
  }

  // 车道块的顺序不是优先级：三块互不依赖，产出最终由 sortAndDedupe 统一排序。

  /* ==================== LANE-SLOT: type ====================
     见 `docs/BOARD.md` ERBDIAG-TYPE（U8 赋值 / U9 二元运算 / U10 实参↔形参 / U11 档位解锁）。
     只改本块与 `type-check.ts`；影子与翻闸纪律同 fmt 块。 */
  try {
    decorations.push(
      ...collectTypeCheckDiagnostics({ path: file.path, text: file.text, lines, visible }),
    );
  } catch (err) {
    failedRules.push({ rule: 'type-check', message: String(err) });
  }

  // 铁律四：失败要上屏，不能只在控制台留一行后当没发生
  for (const failure of failedRules) {
    decorations.push({
      line: 1,
      severity: 'warning',
      message: `诊断规则「${failure.rule}」本轮执行失败，这一类结果已跳过：${failure.message}`,
      code: ERB_DIAGNOSTICS_RULE_FAILED,
    });
  }

  /* --- GOV-PURGE: 单条抑制（ERBDIAG-GOV U1） ---
     治理段：在 sortAndDedupe 之前按行指令逐条过滤（按 code 匹配）。
     三个 LANE-SLOT 块与本函数既有诊断腿一字未动、未重排；`failedRules` 失败账
     不受抑制影响（治理账码本身也永不被抑制，见本文件末尾「抑制指令」段头注）。 */
  const suppress = parseSuppressDirectives(lines);
  decorations.push(...suppress.invalid);
  const purgedDecorations = applySuppression(decorations, suppress.directives);

  /* --- GOV-PURGE: 规则/码开关 + baseline（ERBDIAG-GOV U2） ---
     抑制之后、排序之前再过两道治理闸：开关吃掉被点名的码/规则；基线命中的条目
     折进 `baselineMatched`（零红、不计新红），其余进新红流。被开关吃掉的条目逐条
     留在 `disabledByPolicy` 账上（铁律四：不许检查凭空消失），并折成一条 info
     治理诊断上屏说明本项目关了哪几类。三个 LANE-SLOT 块依旧一字未动。 */
  const policy = options.governance?.policy ?? EMPTY_RULE_SWITCH_POLICY;
  const baseline = options.governance?.baseline ?? EMPTY_DIAGNOSTIC_BASELINE;
  const switchedDecorations = applyRuleSwitch(purgedDecorations, policy);
  const disabledByPolicy = purgedDecorations.filter((d) => !switchedDecorations.includes(d));
  const classified = classifyByGovernance(file.path, switchedDecorations, baseline);
  const switchVisibility = policyVisibilityDecoration(disabledByPolicy);

  const active =
    switchVisibility === null ? classified.active : [...classified.active, switchVisibility];

  // `source` = 本腿在 `plugin.ts` 注册的贡献 id 逐字（三条子腿 + 失败账都在这一格上屏，出处只有一个）
  return {
    decorations: sortAndDedupe(active).map((d) => ({ ...d, source: 'erb-semantics' })),
    failedRules,
    disabledByPolicy,
    baselineMatched: classified.baseline,
  };
}

/* ============================================================================
 * 单条抑制：行尾 `; kojo:ignore` 指令（ERBDIAG-GOV U1，2026-11-29）
 *
 * ## 抑制清单随文件走
 *
 * 抑制不进任何外部配置 / 项目态：它写在**源文件自身的 ERB 行尾注释**里。文件搬到哪、
 * 复制给谁，抑制规则跟着走；删掉注释就回到不抑制。本仓没有第二份持久忽略清单。
 *
 * ## 指令语法（本文件是唯一真源；作者可见文案见各诊断 message）
 *
 * 注释从引号外的第一个 `;` 起头（与 `references.codeViewOf` 同一把引号尺：串内的 `;`
 * 不当注释起点；未闭合引号按"到行尾都是字符串"处理，安全方向）。
 *
 * - `; kojo:ignore` —— **整行全部**可抑制诊断在这一行失效（wildcard 整行抑制）；
 * - `; kojo:ignore <码>` —— 只点名那一枚码；多枚用逗号或空白分隔：
 *   `; kojo:ignore ERB_UNDEFINED_NAME, ERB_ARITY_MISMATCH`；
 * - 码写法 = `ERB_` 开头的 SCREAMING_SNAKE（`ERB_UNDEFINED_NAME` 一族）。可点名的码
 *   以契约层 `NATIVE_SEMANTIC_CODES` 登记集为准；治理账码除外（见下）。
 *
 * ## 写错不许静默吞
 *
 * 下列形态一律产出新诊断码 {@link ERB_INVALID_SUPPRESS_DIRECTIVE}，指出行与列：
 * - 点名了登记集里没有的码名（未知码名）；
 * - `ignore` 后面跟了不是合法码写法的残片；
 * - 注释里写了 `kojo:` 开头但本模块不认识的动词（typo 不静默通过）。
 *
 * 一条指令里**合法码照常抑制、残片单独报**——残片不把整份指令一起吞掉。
 *
 * ## 永不被抑制的治理账
 *
 * - `ERB_INVALID_SUPPRESS_DIRECTIVE`（非法指令自身：否则写错可以自我隐藏）；
 * - `ERB_DIAGNOSTICS_RULE_FAILED`（检查规则本轮失败的账：铁律四，失败必须可见）。
 *
 * ## 预留：按规则关闭（U2 本单不做，路不堵死）
 *
 * 本批只做「按码 / 整行」抑制。{@link SuppressionDirective} 预留规则位：下一单
 * （规则开关 + baseline）在同一匹配入口加 `rule` 维即可，过滤腿与动作层不用返工。
 *
 * 纯函数：不读盘、不碰工程状态；列口径与其余诊断一致（1 基、UTF-16 码元、终点不含）。
 * 落在本文件而非新模块：避免给开机静态图再添一枚 eager 文件（ps10 闸余量极小）；
 * 过滤腿本就在 `collectErbSemanticDiagnostics` 内，动作计划是同一份抑制判据的改写面。
 * ========================================================================== */

/** 诊断码：写不出 / 认不全的抑制指令本身（问题面板 / 工具提示分组用稳定标识） */
export const ERB_INVALID_SUPPRESS_DIRECTIVE = 'ERB_INVALID_SUPPRESS_DIRECTIVE' as const;

/** 永不被抑制的治理账码（抑制指令自身 + 规则失败账） */
const NON_SUPPRESSIBLE_CODES: ReadonlySet<string> = new Set([
  ERB_INVALID_SUPPRESS_DIRECTIVE,
  'ERB_DIAGNOSTICS_RULE_FAILED',
]);

/**
 * 可点名的码集（大写归一；单一真源 = 契约层登记 roster）。
 *
 * 新语义码进 `NATIVE_SEMANTIC_CODES` 后自动可被点名，这里不抄第二份名单。
 */
const SUPPRESSIBLE_CODES: ReadonlySet<string> = new Set(
  NATIVE_SEMANTIC_CODES.filter((code) => !NON_SUPPRESSIBLE_CODES.has(code)).map((code) =>
    code.toUpperCase(),
  ),
);

/** 合法码写法：`ERB_` + 大写字母 / 数字 / 下划线 */
const CODE_TOKEN_RE = /^ERB_[A-Z0-9_]+$/u;

/** 注释里的 `kojo:<verb>` 起头（`;` 与 `kojo:` 之间容许空白） */
const VERB_RE = /^\s*kojo:([A-Za-z]+)\b/i;

/** 码名单分隔符：半/全角逗号或空白 */
const TOKEN_SPLIT_RE = /[,，\s]+/;

/** 一条行内抑制指令的判定结果 */
export interface SuppressionDirective {
  /** 1 基行号 */
  readonly line: number;
  /** true = 整行全部可抑制码（`; kojo:ignore` 无码名单） */
  readonly wildcard: boolean;
  /** 点名的码集合（大写归一）；wildcard 时为空 */
  readonly codes: ReadonlySet<string>;
}

/** 解析一轮全文的产物：逐行指令 + 认不出的指令诊断 */
export interface SuppressionParseResult {
  readonly directives: ReadonlyMap<number, SuppressionDirective>;
  readonly invalid: LineDecoration[];
}

/** 引号感知地找行内注释起点：串外第一个 `;` 的下标；没有则 -1 */
function commentStartOf(line: string): number {
  let inStr = false;
  for (let i = 0; i < line.length; i++) {
    const code = line.charCodeAt(i);
    if (inStr) {
      if (code === 34 /* " */) inStr = false;
      continue;
    }
    if (code === 34) inStr = true;
    else if (code === 59 /* ; */) return i;
  }
  return -1;
}

/** 拼一条「无法解析的抑制指令」诊断（列 = 1 基 UTF-16 码元，终点不含） */
function invalidDirective(line: number, startColumn: number, message: string): LineDecoration {
  return {
    line,
    severity: 'warning',
    message,
    startColumn,
    endColumn: startColumn + 1,
    code: ERB_INVALID_SUPPRESS_DIRECTIVE,
  };
}

/**
 * 解析全文每一行的抑制指令（纯函数、确定性输出）。
 *
 * 产出两段：`directives` 供过滤腿按行取指令；`invalid` 是认不出的指令，
 * 照常进诊断流上屏——写错不许静默吞。
 */
export function parseSuppressDirectives(lines: readonly string[]): SuppressionParseResult {
  const directives = new Map<number, SuppressionDirective>();
  const invalid: LineDecoration[] = [];

  lines.forEach((raw, idx) => {
    const line = idx + 1;
    const semi = commentStartOf(raw);
    if (semi < 0) return;
    const comment = raw.slice(semi + 1);
    const verbMatch = VERB_RE.exec(comment);
    if (verbMatch === null) return; // 普通备注，不是抑制指令

    const verb = verbMatch[1]!.toLowerCase();
    if (verb !== 'ignore') {
      // `kojo:xxx` 起头但动词不认识：typo 也要报，不许静默通过
      const col = semi + 1 + (verbMatch.index ?? 0) + 1;
      invalid.push(
        invalidDirective(
          line,
          col,
          `无法解析的抑制指令：未认识的写法「kojo:${verb}」——目前只支持「kojo:ignore」（行尾注释里的单条抑制）。`,
        ),
      );
      return;
    }

    const rest = comment.slice(verbMatch[0].length);
    const tokens = rest.split(TOKEN_SPLIT_RE).filter((token) => token.length > 0);
    if (tokens.length === 0) {
      directives.set(line, { line, wildcard: true, codes: new Set() });
      return;
    }

    const codes = new Set<string>();
    for (const token of tokens) {
      const upper = token.toUpperCase();
      if (!CODE_TOKEN_RE.test(upper)) {
        const col = semi + 1 + verbMatch[0].length + rest.indexOf(token) + 1;
        invalid.push(
          invalidDirective(
            line,
            col,
            `无法解析的抑制指令：「${token}」不是合法的诊断码写法（应为 ERB_ 开头的大写码，如 ERB_UNDEFINED_NAME）。`,
          ),
        );
        continue;
      }
      if (!SUPPRESSIBLE_CODES.has(upper)) {
        const col = semi + 1 + verbMatch[0].length + rest.indexOf(token) + 1;
        invalid.push(
          invalidDirective(
            line,
            col,
            `无法解析的抑制指令：码名「${token}」不在可抑制的诊断码里（只能点名本文件会上屏的语义诊断码）。`,
          ),
        );
        continue;
      }
      codes.add(upper);
    }
    // 只有残片、没有一条合法码 ⇒ 不登记空指令（它什么都不抑制；空名单与 wildcard 不同）
    if (codes.size > 0) directives.set(line, { line, wildcard: false, codes });
  });

  return { directives, invalid };
}

/**
 * 一条诊断是否被该行指令抑制。
 *
 * 治理账码（非法指令自身 / 规则失败账）永不被抑制；无指令或无码 ⇒ 不抑制。
 * 预留 U2：按规则关闭时在这一格加 `rule` 维匹配即可，调用方不改。
 */
export function isCodeSuppressed(
  directive: SuppressionDirective | undefined,
  code: string | undefined,
): boolean {
  if (directive === undefined || code === undefined) return false;
  if (NON_SUPPRESSIBLE_CODES.has(code)) return false;
  return directive.wildcard || directive.codes.has(code);
}

/**
 * 源头过滤：按行指令剔除被点名的诊断。
 *
 * 与「宿主画的时候跳过」的差别：这里剔掉之后，结果下传就是干净的——MCP / 测试 /
 * 问题面板读到的都不再含被抑制项；宿主两处影子闸（`kojo-language.ts` / `EditorPane.tsx`）
 * 只管 `shadow` 标记，不重复做这件事。`failedRules` 失败账不受本过滤影响。
 */
export function applySuppression(
  decorations: readonly LineDecoration[],
  directives: ReadonlyMap<number, SuppressionDirective>,
): LineDecoration[] {
  return decorations.filter((d) => !isCodeSuppressed(directives.get(d.line), d.code));
}

/* ------------------------------ 💡 忽略动作（改写计划） ------------------------------ */

/** 一条「忽略此条诊断」动作：把点名码写进行尾指令，幂等合并 */
export interface SuppressAction {
  /** 1 基行号 */
  readonly line: number;
  /** 被忽略的诊断码 */
  readonly code: string;
  /** 动作标题（进 💡 列表，中文、说落点） */
  readonly title: string;
  /** 这条动作消解的那条波浪线（与请求诊断同形，供宿主挂 CodeAction.diagnostics） */
  readonly diagnostic: LineDecoration;
  /** 整行替换计划（宿主合并成一次可撤销编辑） */
  readonly edits: readonly EditorTextEdit[];
}

/**
 * 把一枚码合并进行尾既有指令；返回改写后的整行。
 *
 * - 已有 `kojo:ignore` 指令：新码并入同一条，不堆第二条；既有名单已含该码 ⇒ 返回 `null`
 *   （幂等：重复执行不产生重复指令，也不给空动作）；
 * - 没有指令：代码部分去尾空白后另起一条 `; kojo:ignore <码>`；既有普通备注原样保留。
 */
function mergeDirective(raw: string, code: string): string | null {
  const semi = commentStartOf(raw);
  const codePart = semi >= 0 ? raw.slice(0, semi) : raw;
  const commentPart = semi >= 0 ? raw.slice(semi) : '';

  const existing = /kojo:ignore\b/i.exec(commentPart);
  if (existing !== null) {
    const before = commentPart.slice(0, existing.index ?? 0);
    const existingRest = commentPart.slice((existing.index ?? 0) + existing[0].length);
    const tokens = existingRest.split(TOKEN_SPLIT_RE).filter((token) => token.length > 0);
    const codes = [...new Set(tokens.map((token) => token.toUpperCase()))];
    if (codes.includes(code)) return null;
    codes.push(code);
    const rebuiltDirective = `kojo:ignore ${codes.join(', ')}`;
    // 既有名单已折进 codes，尾段不再保留（旧码不残留；指令之后若有自由备注，按语法属残片，不回写）
    return `${codePart}${before}${rebuiltDirective}`;
  }

  const trimmedCode = codePart.replace(/\s+$/, '');
  const head = trimmedCode === '' ? '' : `${trimmedCode} `;
  // 既有普通备注原样保留，抑制指令另起在注释尾
  const preservedComment = commentPart === '' ? '' : `${commentPart} `;
  return `${head}${preservedComment}; kojo:ignore ${code}`;
}

/**
 * 为本次请求的诊断产出忽略动作（纯函数）。
 *
 * 门槛（不确定就不给动作）：
 * - 治理账码（失败账 / 非法指令自身）不出动作；
 * - 无码诊断不出动作；
 * - 给了 `cursorLine` 时只应答那一行（与结构修复同一位置判据）；`scope:'document'`
 *   的整篇批量请求不传行号，逐条诊断自行认领。
 * 同一行同一码去重：重复请求只出一条动作。
 */
export function buildSuppressActions(
  text: string,
  requested: readonly LineDecoration[],
  cursorLine?: number,
): SuppressAction[] {
  const lines = splitEolLines(text);
  const out: SuppressAction[] = [];
  const seen = new Set<string>();

  for (const diagnostic of requested) {
    const code = diagnostic.code;
    if (code === undefined || code === '') continue;
    if (NON_SUPPRESSIBLE_CODES.has(code)) continue;
    if (cursorLine !== undefined && diagnostic.line !== cursorLine) continue;

    const key = `${diagnostic.line}\u0000${code}`;
    if (seen.has(key)) continue;
    const raw = lines[diagnostic.line - 1];
    if (raw === undefined) continue;

    const rebuilt = mergeDirective(raw, code);
    if (rebuilt === null) continue; // 已点名 ⇒ 幂等，无动作

    seen.add(key);
    out.push({
      line: diagnostic.line,
      code,
      title: `忽略此条诊断（行尾注释：${code}）`,
      diagnostic,
      edits: [{ fromLine: diagnostic.line, toLine: diagnostic.line, newText: rebuilt }],
    });
  }
  return out;
}

/** 把动作落到文本上（测试与"改完复检"用；宿主走 Monaco，不经过这里） */
export function applySuppressAction(text: string, action: SuppressAction): string {
  const lines = splitEolLines(text);
  const from = Math.min(Math.max(1, action.line), lines.length);
  lines.splice(from - 1, 1, action.edits[0]!.newText);
  return lines.join('\n');
}

/* ============================================================================
 * 规则开关 + baseline（ERBDIAG-GOV U2，2026-11-29）
 *
 * ## 两道治理闸的分工
 *
 * 1. **规则 / 码开关**：作者按一枚码、或一整条规则（规则粒度 = 现有诊断腿的 rule 键）
 *    关闭检查。关闭只影响被点名的那一码 / 那一规则；同文件其余码一字不变（A/B 逐码
 *    对拍钉死）。治理账码（非法指令自身 / 规则失败账）永不被关闭。
 * 2. **baseline 棘轮**：存量诊断冻结成基线，基线内零红、基线外新增即红。形态照
 *    `tools/audit-language.mjs` 的基线机制：键 → 配额计数，只拦增长、放行收敛；
 *    基线缺失按空基线处理（fail-open 面在判据层，与既有未开项目 fail-open 同向）。
 *
 * ## 持久化口径
 *
 * 开关与基线是**项目级状态**，不写进任何一份源文件的行尾注释（那是 U1 单条抑制的
 * 语义：清单随文件走）。记录走插件存储域（`ctx.storage`，kernel 全局 store JSON），
 * 按 `pathKey(rootDir)` 分项目记账；写盘只经内核存储服务，不开放任意目标路径参数。
 * 本文件只出纯函数（解析 / 清洗 / 对账 / 折算），落盘调度在 `plugin.ts`。
 *
 * ## 可见性（铁律四）
 *
 * 被关掉的检查不许凭空消失：`disabledByPolicy` 逐条留在结果账上；本文件确实被关掉
 * 过的码 / 规则另折成一条 {@link ERB_GOVERNANCE_SWITCH_ACTIVE} info 诊断上屏。
 * 基线命中条目留在 `baselineMatched`，供面板治理读数，不静默丢弃。
 * ========================================================================== */

/** 诊断码：项目级开关在生效（本文件有检查被按码 / 按规则关闭） */
export const ERB_GOVERNANCE_SWITCH_ACTIVE = 'ERB_GOVERNANCE_SWITCH_ACTIVE' as const;

/**
 * 规则键 = 现有诊断腿在失败账里的 rule 名（与 `ErbDiagnosticsRuleFailure.rule` 同集）。
 * `type-check` 腿暂无产出码（SLOT 占位），登记空表即可；新腿进码表时在这张表补映射。
 */
export const DIAGNOSTIC_RULE_KEYS = [
  'arity',
  'undefined-name',
  'builtin-args',
  'form-placeholders',
  'dataflow',
  'type-check',
] as const;

export type DiagnosticRuleKey = (typeof DIAGNOSTIC_RULE_KEYS)[number];

/** 规则 → 该规则产出的诊断码（单一真源；码名与各生产方导出常量逐字对账） */
export const RULE_DIAGNOSTIC_CODES: Readonly<Record<DiagnosticRuleKey, readonly string[]>> = {
  arity: ['ERB_ARITY_MISMATCH'],
  'undefined-name': ['ERB_UNDEFINED_NAME'],
  'builtin-args': ['ERB_BUILTIN_ARGS', 'ERB_BUILTIN_ARG_TYPE', 'ERB_BUILTIN_ARG_RANGE'],
  'form-placeholders': [
    'ERB_FORM_PLACEHOLDER_MISSING',
    'ERB_FORM_PLACEHOLDER_EXTRA',
    'ERB_FORM_PLACEHOLDER_GAP',
    'ERB_FORM_PLACEHOLDER_INDEX',
  ],
  dataflow: ['ERB_UNUSED_LOCAL_DIM'],
  'type-check': [],
};

/** 码 → 规则反向索引（未登记的码：治理账 / 结构码 / 调用目标线等，不归任何语义规则腿） */
const CODE_TO_RULE: ReadonlyMap<string, DiagnosticRuleKey> = new Map(
  DIAGNOSTIC_RULE_KEYS.flatMap((rule) => RULE_DIAGNOSTIC_CODES[rule].map((code) => [code, rule] as const)),
);

/** 一枚码归属哪条规则；未登记 ⇒ undefined */
export function ruleOfCode(code: string | undefined): DiagnosticRuleKey | undefined {
  return code === undefined || code === '' ? undefined : CODE_TO_RULE.get(code);
}

/** 规则开关策略（项目级；缺省 = 全不关闭） */
export interface RuleSwitchPolicy {
  /** 被按码关闭的码集合（大写归一） */
  readonly disabledCodes: ReadonlySet<string>;
  /** 被按规则关闭的规则集合 */
  readonly disabledRules: ReadonlySet<DiagnosticRuleKey>;
  /**
   * 影子档位 `arity/missing-required` 是否被项目治理显式打开（U11）。
   *
   * 这一档默认不上屏（编译期常量 {@link MISSING_REQUIRED_DIAGNOSABLE_BY_DEFAULT} = false）：
   * 现有事实区分不开「函数体私有数组当形参」与「真全局数组元素」两类，开启前整档不可证。
   * 与关闭名单方向相反：这里是**显式放行**一个默认关的影子档，缺省 false。
   */
  readonly missingRequiredEnabled: boolean;
}

/** 空策略：与改动前逐字同形（开关只提供能力，不为先上屏默认打开任何一项） */
export const EMPTY_RULE_SWITCH_POLICY: RuleSwitchPolicy = {
  disabledCodes: new Set<string>(),
  disabledRules: new Set<DiagnosticRuleKey>(),
  missingRequiredEnabled: false,
};

/**
 * 一枚码是否被策略关闭。
 *
 * 治理账码（非法指令自身 / 规则失败账）永不被关闭——与单条抑制同一口径：否则写错
 * 指令可以自我隐藏、规则失败可以自我抹除。无码诊断不参与按码 / 按规则关闭。
 */
export function isCodeDisabledByPolicy(policy: RuleSwitchPolicy, code: string | undefined): boolean {
  if (code === undefined || code === '') return false;
  if (NON_SUPPRESSIBLE_CODES.has(code)) return false;
  if (policy.disabledCodes.has(code)) return true;
  const rule = ruleOfCode(code);
  return rule !== undefined && policy.disabledRules.has(rule);
}

/** 源头过滤：剔除被码 / 规则开关关闭的诊断；其余条目一字不动 */
export function applyRuleSwitch(
  decorations: readonly LineDecoration[],
  policy: RuleSwitchPolicy,
): LineDecoration[] {
  return decorations.filter((d) => !isCodeDisabledByPolicy(policy, d.code));
}

/** 基线记录：诊断身份键 → 命中配额（棘轮：同一键当前命中数不允许超过配额） */
export interface DiagnosticBaseline {
  readonly entries: ReadonlyMap<string, number>;
}

/** 空基线：没有任何存量被冻结，全部条目都算新红 */
export const EMPTY_DIAGNOSTIC_BASELINE: DiagnosticBaseline = { entries: new Map() };

/**
 * 一条诊断的基线身份键：路径 ⊕ 码 ⊕ 行 ⊕ 列区间 ⊕ 文案。
 *
 * 不含消息以外的易变字段（来源 / 严重级随判据演化）；同位置同码同文案复现即视为
 * 存量。配额按键计数，与 audit-language 基线的 per-file 计数同一把棘轮尺。
 */
export function baselineKeyOf(
  path: string,
  d: Pick<LineDecoration, 'code' | 'line' | 'startColumn' | 'endColumn' | 'message'>,
): string {
  return [path, d.code ?? '', d.line, d.startColumn ?? '', d.endColumn ?? '', d.message].join('\u0001');
}

/**
 * 基线对账：命中配额内的条目折进 `baseline`（零红），超出 / 未命中的进 `active`（新红）。
 *
 * 配额在本次对账内逐键扣减：同一键出现 N 次、配额 Q 条时，前 Q 条算存量、第 Q+1 条起
 * 算新增——与 audit-language「只拦增长」同向。不改入参。
 */
export function classifyByGovernance(
  path: string,
  decorations: readonly LineDecoration[],
  baseline: DiagnosticBaseline,
): { active: LineDecoration[]; baseline: LineDecoration[] } {
  const quota = new Map(baseline.entries);
  const active: LineDecoration[] = [];
  const matched: LineDecoration[] = [];
  for (const d of decorations) {
    const key = baselineKeyOf(path, d);
    const left = quota.get(key) ?? 0;
    if (left > 0) {
      quota.set(key, left - 1);
      matched.push(d);
    } else {
      active.push(d);
    }
  }
  return { active, baseline: matched };
}

/** 进入基线快照的一条诊断（调用方从问题账汇总；字段与 `LineDecoration` 对齐） */
export interface BaselineProblem {
  readonly path: string;
  readonly code?: string;
  readonly line: number;
  readonly startColumn?: number;
  readonly endColumn?: number;
  readonly message: string;
}

/** 把一批当前诊断折成基线快照（键 → 计数）；空输入 ⇒ 空表 */
export function buildBaselineFrom(problems: readonly BaselineProblem[]): Record<string, number> {
  const entries: Record<string, number> = {};
  for (const p of problems) {
    const key = baselineKeyOf(p.path, p);
    entries[key] = (entries[key] ?? 0) + 1;
  }
  return entries;
}

/* ---------------- 持久化记录（纯函数；落盘调度在 plugin.ts） ---------------- */

/** 插件存储域里这份治理记录的键（版本嵌在键内，换代新键必然不存在） */
export const GOVERNANCE_STORAGE_KEY = 'diagnostic-governance-v1';

/** 单个项目的治理记录（开关名单 + 基线快照 + 影子档位放行） */
export interface GovernanceProjectRecord {
  readonly disabledCodes: readonly string[];
  readonly disabledRules: readonly DiagnosticRuleKey[];
  readonly baseline: Readonly<Record<string, number>>;
  /** 影子档 `arity/missing-required` 显式放行；缺省 / 非布尔 ⇒ false */
  readonly missingRequiredEnabled?: boolean;
}

/** 整份治理记录：键 = `pathKey(rootDir)`，与会话恢复记录同一把归一尺 */
export interface GovernanceRecord {
  readonly v: 1;
  readonly projects: Readonly<Record<string, GovernanceProjectRecord>>;
}

/** 空记录（读不到 / 损坏时的保守回退：不关闭任何检查、基线为空） */
export function emptyGovernanceRecord(): GovernanceRecord {
  return { v: 1, projects: {} };
}

function sanitizeCodeList(raw: unknown): string[] {
  if (!Array.isArray(raw)) return [];
  const out: string[] = [];
  for (const item of raw) {
    if (typeof item !== 'string' || item === '') continue;
    const upper = item.toUpperCase();
    if (NON_SUPPRESSIBLE_CODES.has(upper)) continue; // 治理账码不许进关闭名单
    if (!out.includes(upper)) out.push(upper);
  }
  return out;
}

function sanitizeRuleList(raw: unknown): DiagnosticRuleKey[] {
  if (!Array.isArray(raw)) return [];
  const known = new Set<string>(DIAGNOSTIC_RULE_KEYS);
  const out: DiagnosticRuleKey[] = [];
  for (const item of raw) {
    if (typeof item !== 'string' || !known.has(item)) continue;
    const rule = item as DiagnosticRuleKey;
    if (!out.includes(rule)) out.push(rule);
  }
  return out;
}

function sanitizeBaselineMap(raw: unknown): Record<string, number> {
  if (typeof raw !== 'object' || raw === null) return {};
  const out: Record<string, number> = {};
  for (const [key, value] of Object.entries(raw as Record<string, unknown>)) {
    if (typeof key !== 'string' || key === '') continue;
    const n = typeof value === 'number' && Number.isFinite(value) && value > 0 ? Math.floor(value) : 0;
    if (n > 0) out[key] = n;
  }
  return out;
}

/** 清洗一份读盘记录：形状不对 / 单条目损坏一律跳过，绝不抛（会话数据丢了可重设，不能炸启动） */
export function sanitizeGovernanceRecord(raw: unknown): GovernanceRecord {
  if (typeof raw !== 'object' || raw === null) return emptyGovernanceRecord();
  const r = raw as Record<string, unknown>;
  if (r.v !== 1 || typeof r.projects !== 'object' || r.projects === null) return emptyGovernanceRecord();
  const projects: Record<string, GovernanceProjectRecord> = {};
  for (const [rootKey, value] of Object.entries(r.projects as Record<string, unknown>)) {
    if (typeof rootKey !== 'string' || rootKey === '' || typeof value !== 'object' || value === null) continue;
    const t = value as Record<string, unknown>;
    projects[rootKey] = {
      disabledCodes: sanitizeCodeList(t.disabledCodes),
      disabledRules: sanitizeRuleList(t.disabledRules),
      baseline: sanitizeBaselineMap(t.baseline),
      missingRequiredEnabled: t.missingRequiredEnabled === true,
    };
  }
  return { v: 1, projects };
}

/** 取某项目的治理记录；缺席 = 空记录（不关闭、无基线、影子档全关） */
export function governanceProjectOf(record: GovernanceRecord, rootKey: string): GovernanceProjectRecord {
  return record.projects[rootKey] ?? { disabledCodes: [], disabledRules: [], baseline: {} };
}

/** 记录 → 开关策略（供诊断腿现取；纯折算，不读盘） */
export function policyOfRecord(record: GovernanceProjectRecord): RuleSwitchPolicy {
  return {
    disabledCodes: new Set(record.disabledCodes),
    disabledRules: new Set(record.disabledRules),
    missingRequiredEnabled: record.missingRequiredEnabled === true,
  };
}

/** 记录 → 基线（供诊断腿现取；纯折算，不读盘） */
export function baselineOfRecord(record: GovernanceProjectRecord): DiagnosticBaseline {
  return { entries: new Map(Object.entries(record.baseline)) };
}

/**
 * 折算一份新记录：只改点名项目的开关 / 基线格子，其余项目原样保留（不可变更新）。
 * 传 `undefined` 的格子不动；名单类传入即整体替换。
 */
export function upsertGovernanceRecord(
  record: GovernanceRecord,
  rootKey: string,
  patch: {
    readonly disabledCodes?: readonly string[];
    readonly disabledRules?: readonly DiagnosticRuleKey[];
    readonly baseline?: Readonly<Record<string, number>>;
    readonly missingRequiredEnabled?: boolean;
  },
): GovernanceRecord {
  const prev = governanceProjectOf(record, rootKey);
  const next: GovernanceProjectRecord = {
    disabledCodes: patch.disabledCodes ?? prev.disabledCodes,
    disabledRules: patch.disabledRules ?? prev.disabledRules,
    baseline: patch.baseline ?? prev.baseline,
    missingRequiredEnabled: patch.missingRequiredEnabled ?? prev.missingRequiredEnabled === true,
  };
  return { v: 1, projects: { ...record.projects, [rootKey]: next } };
}

/**
 * 本文件被开关关掉过哪些码 / 规则 → 一条可见性 info 诊断。
 *
 * 没有条目 ⇒ null（不上屏空治理提示）。文案点名关闭落点是「项目诊断治理」，作者要
 * 恢复去那里开回来；原码逐字留在悬停可追溯。
 */
function policyVisibilityDecoration(disabled: readonly LineDecoration[]): LineDecoration | null {
  if (disabled.length === 0) return null;
  const codes = [...new Set(disabled.map((d) => d.code ?? '').filter((c) => c !== ''))].sort();
  const rules = [...new Set(disabled.map((d) => ruleOfCode(d.code)).filter((r) => r !== undefined))].sort();
  const bits: string[] = [];
  if (rules.length > 0) bits.push(`规则 ${rules.join('、')}`);
  if (codes.length > 0) bits.push(`码 ${codes.join('、')}`);
  return {
    line: 1,
    severity: 'info',
    message: `诊断治理：本项目已关闭${bits.join('，')}；被关闭的检查不在此文件出现，恢复请去问题面板的诊断治理读数。`,
    code: ERB_GOVERNANCE_SWITCH_ACTIVE,
  };
}
