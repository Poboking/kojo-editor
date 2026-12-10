import type {
  ComputePool,
  ControlFlowStatement,
  EditorCallHierarchyResult,
  EditorDefinitionResult,
  EditorImplementationResult,
  EditorLanguageServiceRequest,
  EditorSymbolLocation,
  ErbFile,
  ErbFunctionRef,
  ErbIndex,
  ErbDimReferenceIndex,
  ErbIndexFileFailure,
  ErbIndexState,
  ErbParserService,
  ErbReferenceIndex,
  ErbScanSourceFact,
  FileIO,
  FileStat,
  GameAdapter,
  GameProject,
  LineDecoration,
  Plugin,
  SlotRegistry,
  WorkspaceService,
} from '@kojo/plugin-api';
import {
  ERB_ENGINE_RESERVED_IDENTIFIERS,
  ERB_ENGINE_STRING_IDENTIFIERS,
  KernelServices,
  activeGameAdapter,
  isErbDialectPath,
  isPathUnder,
  pathKey,
  projectFingerprintOf,
} from '@kojo/plugin-api';
import { makeLookup } from '@kojo/kojo-vocab/engine';
import { applyIndexDelta, type IncrementalFileUpdate } from './incremental';
import {
  idleIndexState,
  indexStateOf,
  planScanRoots,
  rootsSignature,
  sourceFactsOf,
  type IndexOutcome,
  type ScanRootPlan,
  type SourceReading,
} from './index-state';
import {
  PARSE_FILE_TASK,
  SCAN_FLOW_TASK,
  SCAN_REFS_TASK,
  STRUCTURE_DECORATIONS_TASK,
  erbParserTasks,
  erbStructureDecorations,
  scanRefsNamesOf,
  type ParseFilePayload,
  type ParseFileWire,
  type ScanFlowPayload,
  type ScanRefsFileResult,
  type ScanRefsNamesPart,
  type ScanRefsPayload,
} from './offload';
import { parseErbText, scanControlFlow } from './scanner';
import { checkStructure, erbDocumentSymbols } from './structure';
import { buildStructureFixes, buildSemanticFixes } from './structure-fix';
import { planExtractFunction } from './extract-function';
import { provideErbCompletion, provideErbHover, type ErbHoverAdapterFacts } from './completion';
import { erbFoldingRanges } from './folding';
import { buildDimReferenceIndex, buildReferenceIndex, dimNameShapesOf, erbCallTargetDecorations, erbReferenceLocationsAt, referencesOf, scanFileNames, splitErbLines, visibleCodeLineList, type FileDimRefs, type FileRefs } from './references';
import {
  applyRefsLiveDelta,
  bumpRefsVersion,
  createRefsLiveState,
  markRescanFailures,
  prewarmRefsLive,
  refsViewOf,
  type RefsLiveState,
  type RescanOutcome,
} from './incremental';
import { definitionTargetsAt, erbReferencesAt, functionAt, labelDefinitionLocations, labelLenses, labelScopeAt, mergeSymbolLocations, planErbRename, provideRenameTarget, resolveErbDimDefinition, usageLenses, workspaceSymbolsInIndex } from './symbols';
import {
  callHierarchySymbolOf,
  incomingCalls,
  incomingUnprovable,
  outgoingCalls,
  outgoingUnprovable,
  resolveEnclosingFunction,
} from './symbols';
import { erbSemanticTokens } from './semantic-tokens';
import { callArgumentHints, inlaySlotsOf } from './inlay-hints';
import { arityParamsOf, collectArityDiagnostics, type ArityCatalog } from './arity';
import { collectBuiltinArgDiagnostics } from './builtins';
import { collectUndefinedNameDiagnostics, type UndefinedNameDiagnosticsInput } from './undefined-name';
import {
  baselineOfRecord,
  buildBaselineFrom,
  buildSuppressActions,
  collectErbSemanticDiagnostics,
  DIAGNOSTIC_RULE_KEYS,
  emptyGovernanceRecord,
  GOVERNANCE_STORAGE_KEY,
  governanceProjectOf,
  policyOfRecord,
  sanitizeGovernanceRecord,
  upsertGovernanceRecord,
  type BaselineProblem,
  type DiagnosticRuleKey,
  type ErbSemanticDiagnosticsOptions,
  type ErbSemanticDiagnosticsResult,
  type GovernanceRecord,
  type RuleSwitchPolicy,
} from './offload';
import {
  dimDeclarationSitesOf,
  dimEntriesOfFiles,
  globalDimNamesOfEntries,
  localDimShadowSpansOf,
  projectDeclaredNames,
} from './dim-index';
import {
  REFS_FOLD_VERSION,
  SNAPSHOT_VERSION,
  aggregateIndex,
  attachRefs,
  candidateHash,
  candidateHashesFromTokens,
  candidateSetHits,
  changedNamesBetween,
  coerceSnapshot,
  countEntries,
  createSnapshotSaver,
  diffSnapshot,
  encodeEntries,
  entryNamesOf,
  mergeEntries,
  nameSetDigest,
  pruneSnapshotKeys,
  refsAreReusable,
  refsProvableUnchanged,
  salvageSnapshot,
  snapshotKeyCandidatesFor,
  snapshotKeyFor,
  snapshotStats,
  verifiedDimNamesDigest,
  verifiedNamesDigest,
  type IndexSnapshot,
  type SalvagedSnapshot,
  type SnapshotEntry,
} from './snapshot';

/**
 * erb-parser 插件。
 *
 * - 服务键：`erb.parser`（provides）
 * - 依赖：`kernel.io`（读文件 + 目录遍历；自动处理编码探测）
 * - 零游戏知识：不识别任何 `M_KOJO` 之类的命名约定（那是 game.adapter 的领域）
 *
 * v0.2 —— **索引所有权收敛到解析器**（架构文档 §5.7「响应式，不是中心式流水线」）：
 * 订阅 `project.opened` 自动构建索引并缓存，构建完成发 `kojo.functionChanged`；
 * 消费方（函数树 / 校验器 / 面板）订阅事件或调用 `currentIndex()` / `ensureIndex()`
 * 取用，无需各自重复构建。
 *
 * 2026-10-12「内核优化」批 —— **索引快照 + 增量复扫**（例 1：第二次开项目不用再等）：
 * 文件没变（mtime 一致）时直接复用上次的解析结果，只重扫变过的文件。
 * 设计与纪律见 `./snapshot.ts` 头注（fail-closed / 保守失效 / 顺序确定）。
 *
 * 2026-10-16 PERF-7「快照热载瘦身」批：
 * - 失效判据加 size（mtime 同值替换兜底；`fileSizes` 一并对下游暴露，additive）；
 * - 还原两段化（懒外壳见 `./snapshot.ts`）+ `references` 惰性聚合（首发消费才建 bySymbol）；
 * - prune 语义从"只留当前项目"改为"保留本会话工作集"（交替开项目不再互删，见
 *   `pruneStaleSnapshots` 的取舍注）。
 *
 * 2026-10-19 IDX-ROOT「索引根扩到作者工作区」批：
 * 扫描根从 `project.kojoPaths` 扩成 **`kojoPaths ∪ 工作区全部根`**（`kernel.workspaces`
 * 的 `roots()`，每次现读不缓存），作者在自己「我的口上项目」里写的定义第一次进五条
 * 语言服务腿。根的合成/判等/签名判据全在 `./index-state.ts`（纯函数），这里只有接线；
 * 没有"工作区根变更"事件 ⇒ 在**既有时刻**（`ensureIndex()` / `file.changed` /
 * `editor.activeFileChanged`）活读比对签名，变了就 `generation++` 重扫并走既有广播。
 * 只读行为：本批不碰任何写通道，也不因扩根放宽写允许域（铁律 5/6）。
 */

const IO = 'kernel.io';
/**
 * 「哪些文件算 ERB 方言」一律问契约层的单一真源（`plugin-api/erb-ext`，FT-2 收口）。
 *
 * 2026-10-14 起口径**含 `.ERH`**（引擎预载白名单认它是脚本文件，实测口上根内 31 份、
 * 内容只有 `#DIM` / `#DIMS`）：索引文件数随之增加，而函数树不变——声明文件 0 个 `@` 定义，
 * 这条不变量由 `tests/erh-index.corpus.test.ts` 在真语料上钉死。
 *
 * 2026-10-17 W6 复核（`.kojo` 能力面拉平批）——本别名就是**全包唯一的方言谓词**：
 * - 索引遍历、波浪线、八类语言服务应答一律走它，仓库里不存在第二个"这文件算不算方言"的
 *   写法（`references.ts` / `offload.ts` / `ui-sugar-lift` 同样 import 契约层那一个）；
 * - **族内没有正当请求被挡**：`.erb` / `.erm` / `.erh` 的大小写形态逐个都答，由
 *   `tests/dialect-gate.test.ts` 按 `ERB_DIALECT_EXTENSIONS` **派生**逐个钉（清单不抄进
 *   测试，扩展族时那条自动跟上）；
 * - 拒 `.kojo` 是**对的**，不是缺口：本包交出的行号是方言原文的行号，`.kojo` 缓冲区那些行
 *   是派生文本。缺的是 `.kojo` 自己那一腿的应答方，已落在糖线
 *   （`kojo-sugar/src/langsvc.ts`：拿产物问本包，再把坐标折回源——判据仍只有这里一份）；
 * - `.erd` 是契约里明写的**留位未接线**（`ERB_ENGINE_RESERVED_EXTENSIONS`：基线盘仅 1 份
 *   且在索引根之外）。接线动作 = 并入 `ERB_DECLARATION_EXTENSIONS` 后复跑语料自证，
 *   归 ERB 方言覆盖线，不在本批顺手扩（没有第二份盘可证之前不做没根据的工作）。
 */
const isDialect = isErbDialectPath;

/** 索引三段（walk 之外）的窗口并发度：stat 轻、parse 重 */
const STAT_CONCURRENCY = 32;
/**
 * 解析窗口的并发度 = **计算池容量上限**（宿主装配 `min(16, cores−1)` 个 worker 槽，
 * 见 `app/src/bootstrap.ts` 的 `MAX_COMPUTE_SLOTS`）。旧值 12 是池出现前"内联轮转"
 * 时代的数字：对 4 槽池它只是让载荷提前结构化克隆进队列排着——多付克隆/驻留、
 * 零吞吐增益；内联回退（无通道）时 CPU 在单线程上本来也串。PS-3 对齐到池顶。
 * 2026-12-08 池顶 4→8→16，这里跟着对齐（池小的时候多出来的载荷照样排队，
 * **总工时不变**，只是提前克隆，故不构成小机器上的回退）。
 */
const PARSE_CONCURRENCY = 16;
/** 片预算：半个 60fps 帧（与计算池默认一致） */
const SLICE_MS = 8;
/**
 * 批量读批大小（2026-10-16 批量 IO 批）：一次 `io.readTexts` 带 64 个文件
 * （≈ 一帧 4MB 级 IPC 载荷），解析段/引用段的读盘就此从"每文件两趟 IPC"变成"每批一趟"。
 */
const READ_BATCH = 64;

/**
 * 引用段进并行通道的**最小批量**（REFS-WORKER，2026-10-21）。
 *
 * 真语料 crossover 实测（node 桥、同进程同内存态、名录 99,030 名）：单请求往返
 * 1 棵 64.9ms / 8 棵 42.9ms / 16 棵 58.8ms，同期内联 1.0 / 19.5 / 24.3ms ⇒ 小批进 worker
 * 只多付一次名录序列化，**净亏**；32 棵起内联已到 83ms（主线程），而序列化只 5.5ms。
 * 门槛取 16：热轮"改一棵"（最常见的那一支）留在内联、墙钟零回退，批量巡检走通道。
 */
const REFS_OFFLOAD_MIN_FILES = 16;
/**
 * 引用段的**在途块数**（同上实测：窗 1＝3,522ms 墙钟＝零提速，窗 2＝1,956ms、窗 4＝1,765ms、
 * 窗 8＝1,441ms）。2026-12-08 冷路径批：计算池顶已从 4 抬到 16（`MAX_COMPUTE_SLOTS`），
 * 这里同步抬到 16——严格轮转 + 不排队，窗口太窄时后几枚槽从头闲到尾；真 eraTW 语料
 * 受控 A/B（8 槽 index 6.3–7.8s → 16 槽 5.4–5.5s）已经量过收益。代价是在途载荷
 * 随窗口线性涨，在 44 逻辑核 / 大内存宿主上按"性能至上"取这笔账；窄宿主可走既有
 * offload 开关退回内联。
 */
const REFS_WINDOW = 16;

/** 一趟批量读的产出形态（失败位 null，与逐文件 readText 抛错同语义面） */
type BatchTexts = Awaited<ReturnType<FileIO['readTexts']>>;

/* ---------------- 语义诊断接线（批次十 S19；R4b 起在 `semantic-diagnostics.ts`） ----------------

   三条腿（实参 / 未定义名 / 内建实参）合成一张诊断表的**判据与接线**住在
   `semantic-diagnostics.ts`：那个模块被两个消费方共用——本文件的装饰贡献（编辑器那一轮，
   就地同步）与 `offload.ts` 的 `erb.semanticDiagnosticsBulk`（整项目扫描那一轮，worker 侧）。
   而本文件已经在 import `offload.ts`（任务表），判据若留在这里，批量任务就得反向 import 回来
   ⇒ 一个真的模块环。搬出去之后两个消费者都只依赖那个模块。

   本文件只用它的两个出口（`collectErbSemanticDiagnostics` / `projectDeclaredNames`），
   取舍与读数（多给降 warning、未定义名默认开、规则抛错上屏）都记在那边头注里，不再抄一遍。 */

/**
 * `erb-definition` / `erb-implementation` 的应答体（LAU-4 第二步；槽注册只转一手）。
 *
 * 三条腿一次按序合：`$` 标签（`labelScopeAt`）→ `#DIM` 声明（`resolveErbDimDefinition`）
 * → 函数索引（`definitionTargetsAt`），同处去重保留带 `span` 的那一枚。前两腿是缓冲区事实，
 * 索引缺席也照答；非 ERB 方言弃权（`undefined`），认这门语言总是作答（空数组≠弃权）。
 * 判据折在本插件：语言面库叶子会把整包（含 32 KB 的 `highlight.ts`）拖上首屏。
 *
 * **ERB-PARITY G3（2026-10-31）**：`implementation`（`Ctrl+F12`）与 `definition`（`F12`）
 * 在 ERB 里是**同一件事**——这个名字的定义位。本函数因此同时答两个 `kind`（产出 `kind`
 * 跟随请求），而不是在宿主或别处再写一份"实现"判据。返回序逐字不变
 * （标签 > `#DIM` 声明 > 函数索引），所以两条腿跳到的位置不可能分叉。
 */
export function provideErbDefinition(
  request: EditorLanguageServiceRequest,
  index: ErbIndex | null,
): EditorDefinitionResult | EditorImplementationResult | undefined {
  if (request.kind !== 'definition' && request.kind !== 'implementation') return undefined;
  if (!isDialect(request.path)) return undefined;
  const kind = request.kind;
  try {
    // 序① 标签：作用域在解析器（`labelScopeAt`）、落点投影在语言面库。
    const scope = labelScopeAt(request.text, request.path, request.line, request.column);
    const labels = scope === null ? [] : labelDefinitionLocations(scope);
    // 序② 声明：`#DIM` 族纯判据（库包）。带上 `index` 才有**跨文件**那一腿——`.ERB` 里
    // 用到的常量通常声明在 `.ERH`（同一编译单元，0 处 `#INCLUDE`）。
    const dims = resolveErbDimDefinition(request.text, request.line, request.column, request.path, index);
    const local = mergeSymbolLocations(labels, dims);
    if (index === null) return { kind, locations: local };
    // 序③ 函数索引：沿用 `definitionTargetsAt`（标签入口命中时它自己会让位，不会把
    // `GOTO` 目标当函数名；标签那部分与序①重复，`mergeSymbolLocations` 按同处去重）。
    const refs = definitionTargetsAt(index, request.path, request.text, request.line, request.column);
    return { kind, locations: mergeSymbolLocations(local, functionLocationsOf(refs)) };
  } catch {
    // 判据抛错 ⇒ 空结果（"这篇没有可跳的定义"是作者能读懂的退化）。
    return { kind, locations: [] };
  }
}

/**
 * 函数索引腿的落点映射（**不给假列**：索引里没有列这个事实时只交行，宿主按它的唯一
 * 退化判据落到行首；供方不补 1）。
 */
function functionLocationsOf(refs: readonly ErbFunctionRef[]): EditorSymbolLocation[] {
  return refs.map((ref) => ({
    filePath: ref.filePath,
    line: ref.startLine,
    ...(ref.nameColumn === undefined
      ? {}
      : { column: ref.nameColumn, span: { columnStart: ref.nameColumn, columnEnd: ref.nameColumn + ref.name.length } }),
  }));
}

/**
 * `callHierarchy` 的应答体（LAU-4 调用层级腿；槽注册只转一手）。
 *
 * 三态：非 ERB 方言 / 索引未建 ⇒ `undefined`（弃权——"真没有调用关系"与"我还没有名录"
 * 是两件事，同 `erb-usage-lens` / `erb-workspace-symbols` 的区分）；认这个文件就总是作答，
 * `subject: null` = 这一行不在任何函数体内（不夹取到邻近函数）。判据全在 `symbols.ts`，
 * 与宿主原先那份 `monaco/erb-call-hierarchy.ts` 逐条同义（入边剔 `definition`、出边只认
 * `call`、所属函数反查单源 `enclosingAt(...,'innermost')`、反查不了即跳过）。
 *
 * `referencesAvailable` 必填：增量更新后反向引用保守失效，那一刻"空"不是"没有调用关系"，
 * 宿主据此换一句可见说明（铁律 4 不静默）。
 *
 * `unprovable`（REFAC 调用层级批）：被双向清单剔除的可枚举点位逐条上交一句说明（归属不到
 * 调用者 / 目标不在项目名录），不静默漏掉；动态拼接 / 变量名作函数名等索引不收的形态由
 * 面板扫描边界说明统一交代。空数组 ⇒ 该格缺省不出现。
 */
export function provideErbCallHierarchy(
  request: EditorLanguageServiceRequest,
  index: ErbIndex | null,
): EditorCallHierarchyResult | undefined {
  if (request.kind !== 'callHierarchy') return undefined;
  if (!isDialect(request.path)) return undefined;
  const idx = index;
  if (idx === null) return undefined;
  try {
    // 引用台账这一轮可不可用（惰性 getter：读一次就触发聚合 / 失效后的整扫排期）
    const referencesAvailable = idx.references !== undefined;
    const fact = request.subject ?? resolveEnclosingFunction(idx, null, request.path, request.line);
    if (!fact) {
      return { kind: 'callHierarchy', subject: null, incoming: [], outgoing: [], referencesAvailable };
    }
    const subject = callHierarchySymbolOf(fact);
    const incoming = incomingCalls(idx, null, subject.normalizedName);
    const outgoing = outgoingCalls(idx, subject);
    const unprovable = [
      ...incomingUnprovable(idx, null, subject.normalizedName),
      ...outgoingUnprovable(idx, subject),
    ];
    return {
      kind: 'callHierarchy',
      subject,
      incoming,
      outgoing,
      referencesAvailable,
      ...(unprovable.length > 0 ? { unprovable } : {}),
    };
  } catch {
    // 判据抛错 ⇒ 弃权：宿主那侧可见地报"这一轮没有供方应答"，不把异常伪装成"没有调用关系"。
    return undefined;
  }
}

/**
 * 装配 erb-parser 插件。
 *
 * 引擎保留名取 `@kojo/plugin-api` 的真源（LAU-D2）：诊断规则零词表，词表换代只改一处。
 */
export function createErbParserPlugin(): Plugin {
  return {
    id: 'erb-parser',
    version: '0.2.0',
    provides: ['erb.parser'],
    requires: [IO, KernelServices.Compute],
    activate(ctx) {
      const io = ctx.inject<FileIO>(IO);
      /**
       * 计算池（内核优化批）：索引是"开项目级联"的第一段，2,317 个文件 / 362 万行
       * 的 walk+stat+parse 必须**分片让路**，否则用户开项目后几秒内打字必卡。
       * 用 `concurrency` 保住 IPC 并行度，窗口之间让出主线程。
       */
      const compute = ctx.inject<ComputePool>(KernelServices.Compute);
      // 注册可搬运任务：本地实现 = 无并行通道（或通道失败）时的回退路径；
      // worker 侧由装配层用**同一份表**（`erbParserTasks`）注册，避免映射漂移。
      for (const [kind, impl] of Object.entries(erbParserTasks)) compute.registerTask(kind, impl as never);
      /** 本插件命名空间的存储域：索引快照的落点（`{appData}/store/erb-parser/`）；S16 落盘走去抖后台 */
      const storage = ctx.storage,
        snapshotSaver = createSnapshotSaver(storage.set.bind(storage), ctx.log, pruneStaleSnapshots);

      /**
       * 槽注册表（**软取**，ERB-PARITY G1）——悬停要按当前项目的 adapter 取三张表
       * （变量字典 / 变量 schema / 基础库函数名表），而 adapter 的事实只经槽
       * `game.adapter` 交出（`plugin-api` 的 `activeGameAdapter` 认"当前那枚"）。
       * 软取理由与 `erb.parser` 的消费者同一条：读不到槽只该让"adapter 那三路"退化，
       * 不该让整个解析器 inactive。
       */
      const slotRegistry = (): SlotRegistry | undefined => {
        try {
          return ctx.tryInject<SlotRegistry>(KernelServices.Slots);
        } catch {
          return undefined;
        }
      };

      /**
       * adapter 三张表的**现取**（与宿主 `editorTables` 同一判据：按请求里那份项目的
       * `adapterId` 精确匹配；对不上 ⇒ 只给静态基础库表，与宿主的无项目回退同向）。
       * 每次悬停现取：项目开闭会换 adapter，缓存会把上一个项目的表带过来。
       */
      const adapterTablesOf = (adapterId: string | undefined): ErbHoverAdapterFacts => {
        const slots = slotRegistry();
        if (slots === undefined) return {};
        let contributions: readonly { readonly adapter: GameAdapter }[];
        try {
          contributions = slots.query('game.adapter');
        } catch {
          return {};
        }
        const matched = activeGameAdapter(contributions, adapterId);
        const adapter =
          matched ??
          contributions.find((c) => c.adapter.kojoLibraryTable !== undefined)?.adapter ??
          null;
        if (adapter === null) return {};
        return {
          ...(adapter.variableSchema
            ? { dictionary: makeLookup(adapter.variableSchema), variableSchema: adapter.variableSchema }
            : {}),
          ...(adapter.kojoLibraryTable ? { libraryTable: adapter.kojoLibraryTable } : {}),
        };
      };

      /**
       * 让一次路（宏任务边界）；测试面替身只实现用得到的方法 ⇒ 缺席按"微任务"处理。
       * 为什么要让：热轮无 stale 文件 ⇒ 读批的 `await` 一次都不执行 ⇒ 从 `storage.get()`
       * 的续体一路同步跑到 `bus.emit`，中间没有让路点（实测单帧 701ms）。
       */
      const yieldToMain = async (): Promise<void> => {
        const y = (compute as Partial<ComputePool>).yieldToMain;
        await (y === undefined ? Promise.resolve() : y.call(compute));
      };

      /**
       * 快照原文读的三态（SNAPSHOT-DECODE 批）。
       *
       * `text` 与 `value` 是**同一个"读到了"**的两种形态，差别只在解析发生在哪一拍：
       * - `text`：现代实现（`ScopedStorage.text`）——原文，解析权在调用方；
       * - `value`：旧实现 / 测试替身没有 `text` ⇒ 退回 `get`（解析已经在那一拍做完），
       *   行为与改前逐字一致。**退化路径宁慢勿错**，不假装原文。
       */
      type SnapshotTextState =
        | { readonly kind: 'missing' }
        | { readonly kind: 'unreadable' }
        | { readonly kind: 'text'; readonly text: string }
        | { readonly kind: 'value'; readonly value: unknown };

      /** 大载荷才值得插一次让路：与内核 `decodeEntry` 的 1 MiB 门槛同口径 */
      const SNAPSHOT_PARSE_YIELD_MIN_CHARS = 1 << 20;

      /**
       * 取快照**原文**（不解析）。`storage.text` 缺席 ⇒ 退回 `get`（把解析拉回这一拍，
       * 与改前一致）；读失败不在这里抛，交给 `parseSnapshotText` 统一成"按重建处理"。
       */
      async function readSnapshotText(key: string): Promise<SnapshotTextState> {
        const readText = storage.text?.bind(storage);
        if (readText !== undefined) {
          const r = await readText(key);
          if (r.kind === 'ok') return { kind: 'text', text: r.data };
          return r.kind === 'missing' ? { kind: 'missing' } : { kind: 'unreadable' };
        }
        try {
          const value = await storage.get<unknown>(key);
          return value === undefined ? { kind: 'missing' } : { kind: 'value', value };
        } catch {
          return { kind: 'unreadable' };
        }
      }

      /**
       * 解析点（**walk 之后**才调用）：三态 → 快照原文对象。`undefined` = 没有 / 读不动 /
       * 损坏，三种一律按"从头重建"——与改前 `storage.get` 的投影逐字一致。
       *
       * 损坏那一格照旧出一声（内核 `decodeEntry` 的 `corrupt` 分支同语义），且**不删键**：
       * 改前 `get` 把它咽成 `undefined`（`raw === undefined` ⇒ 跳过删键、只重建），这里
       * 保持同一条收尾判据，不趁机改坏文件的处置。
       */
      async function parseSnapshotText(key: string, state: SnapshotTextState): Promise<unknown> {
        switch (state.kind) {
          case 'value':
            return state.value;
          case 'missing':
            return undefined;
          case 'unreadable':
            // 与内核同口径："读不动"与"没有"必须分得开，读失败一律出声
            throw new Error(`[storage] unreadable erb-parser/${key}（读失败 ≠ 不存在，按重建处理）`);
          default:
            break;
        }
        if (state.text.length >= SNAPSHOT_PARSE_YIELD_MIN_CHARS) await yieldToMain();
        try {
          return JSON.parse(state.text) as unknown;
        } catch (err) {
          ctx.log.warn(`Index snapshot JSON is corrupt; rebuilding from scratch: ${String(err)}`);
          return undefined;
        }
      }

      /** 当前索引（未打开项目 / 未构建时为 null） */
      let index: ErbIndex | null = null;
      /**
       * 最近一轮构建**跨轮保留**的解码后快照（`startBuild` 里的局部 `snapshot` 的对外镜像）。
       *
       * 只为一个用途：量测面（`snapshotForDebug` / `snapshotStatsForDebug`）要能读到它。
       * 它是热载稳态最大的一块常驻（插件靠它做增量合并：文件没变就不重读重扫），
       * 但它原本只活在构建函数的闭包里，外面只能靠"索引总量 − byName"倒推。
       * 语义上与 `index` 同寿命：项目关掉就置空。
       */
      let retainedSnapshot: IndexSnapshot | null = null;
      /**
       * 反向引用边的**常驻增量态**（MCP-PERF-S2，2026-11-06；判据与数据面见 `./refs-live 节`）。
       *
       * 跨整扫/增量轮存活：整扫轮 `prewarmRefsLive` 铺流出账全集（重扫产出 + 快照条目
       * 零拷贝回退），增量轮 `applyRefsLiveDelta` 局部重建受影响名字的组。物化（bySymbol
       * 对象图）时机不变——首次 `index.references` 访问才建；倒排更懒（首次增量轮才铺）。
       * 热载稳态的净增内存 ≈ 倒排（~2MB 真语料口径）+ 序号表（~32KB），在 5% 红线内。
       */
      let refsLive: RefsLiveState = createRefsLiveState();
      /** 在途构建（并发调用 ensureIndex 时共享同一 Promise） */
      let inFlight: Promise<ErbIndex> | null = null;
      /**
       * 冷启首建的**合并窗**（SNAPSHOT-DECODE 批，2026-12-10）。
       *
       * 为什么需要：一次开项目会**分几拍**产出扫描根——会话恢复先交一条现场根
       * （`editor.activeFileChanged` → `refreshScanRoots`），`project.opened` 随后交来项目根。
       * 真壳热开实测两枪相距 **8ms**，而先到那枪会立刻起跑、整棵树走一遍，8ms 后被后到
       * 那枪取代（日志原样：`Index build superseded before settle (walked 4835, …)`）——
       * 那一整棵树是**白走**的，而且它与真正要交的那一轮并发抢同一个过滤驱动。
       *
       * 所以本会话的**第一次**构建（`index === null`）延后 `COLD_SCAN_QUIESCE_MS` 起跑：
       * 窗口内再来一枪只把窗口往后挪，根集合仍在**起跑那一刻活读** ⇒ 起跑时的根集合永远
       * 是当下的真相，最终索引与"两枪都跑"逐字相同，只是少走了一整棵树。
       *
       * 代价与上限（不许退化成"事件一来就推"）：只有冷启首建吃这条窗；窗口可被后续事件
       * 顺延，但从第一枪起算最多顺延到 `COLD_SCAN_MAX_DELAY_MS`（200ms），所以最坏代价
       * 是索引晚 200ms 起跑。已有索引 ⇒ 立即起跑，增量与显式重建一步都不推迟。
       */
      const COLD_SCAN_QUIESCE_MS = 50;
      const COLD_SCAN_MAX_DELAY_MS = 200;
      /** 合并门：窗口内所有调用方共享同一份 Promise（`inFlight` 指向它） */
      let coldGate: {
        readonly promise: Promise<ErbIndex>;
        readonly resolve: (value: ErbIndex) => void;
        readonly reject: (reason: unknown) => void;
        /** 第一枪的时刻：顺延硬上限从这里起算 */
        readonly armedAt: number;
        timer: ReturnType<typeof setTimeout> | null;
      } | null = null;
      /** 当前项目的扫描根（口上根 ∪ 只读基座库根，由 project.opened 提供；**不含**工作区根——那些每次现读） */
      let projectRoots: string[] = [];
      /**
       * 最近一次**起跑构建**所用的扫描根签名（`rootsSignature(planScanRoots().roots)`）。
       * 与"当前活读出来的签名"不一致 ⇒ 根集合变了，必须重扫（判据见 `./index-state`）。
       */
      let activeSignature = '';
      /** 工作区不可用的降级只在**状态翻转**时出声一次（`file.changed` 是高频时刻，逐次刷屏即噪声） */
      let workspaceDegradedLogged = false;
      /**
       * 降级的那句原始原因（IDX-STATE）：出声一次不等于"只说一次"——`ctx.log` 那条为
       * 开发者服务、且只翻转时响一遍，而作者侧的事实面每一轮都得读得出**为什么读不到**。
       * 与 `workspaceDegradedLogged` 同生命周期（可用时复位）。
       */
      let workspaceDegradeReason: string | null = null;
      /**
       * 索引的对外事实（IDX-STATE）。构造与判据全在 `./index-state.ts`（形状判据只那一处），
       * 这里只按**时机**喂读数；过期代际的构建结果既不写它也不落盘（同 `index` 的纪律）。
       */
      let lastIndexState: ErbIndexState = idleIndexState();
      /** 本轮起跑时定下的逐来源事实（`build` 里的进度笔数照它写，免得两处各说各话） */
      let lastSources: readonly ErbScanSourceFact[] = [];
      /** 本轮实际去遍历的根数（起跑即定，进度阶段与收尾阶段读同一枚数） */
      let lastRootsWalked = 0;
      /** 进度读数沿用位：事实面的每一笔都写"截至这一笔的最新已知读数"，绝不回退成 0 */
      let lastFilesScanned = 0;
      let lastFunctions = 0;
      /**
       * 本轮失败文件全表（IDX-SILENT）：只在这里攒，对外条数与样本由 `indexStateOf()` 派生。
       * 这一笔补的正是 `filesScanned − index.files.size` 看不见的那类降级——被上一轮快照
       * 顶替的文件这一轮同样没读成，但索引里仍有旧内容，差值照旧是 0。
       */
      let lastFailures: readonly ErbIndexFileFailure[] = [];
      /** 当前项目根（事件载荷用） */
      let currentRoot = '';
      /**
       * 当前项目的诊断治理态（ERBDIAG-GOV U2）：规则/码开关策略 + 基线棘轮。
       *
       * 缺省空 = 全不关闭、基线为空（与改动前逐字同形；开关只提供能力，不为先上屏
       * 默认打开任何一项）。记录落插件存储域（`storage`），按项目根键归一；读盘 /
       * 写盘调度见下方 `loadGovernance` / `persistGovernance`。
       */
      let governancePolicy: RuleSwitchPolicy = {
        disabledCodes: new Set(),
        disabledRules: new Set(),
        missingRequiredEnabled: false,
      };
      let governanceBaseline = baselineOfRecord(governanceProjectOf(emptyGovernanceRecord(), ''));
      let governanceRecord: GovernanceRecord = emptyGovernanceRecord();
      /** 代际号：项目切换 / 扫描根变更时作废过期构建的结果 */
      let generation = 0;

      /**
       * 治理改态 ⇒ 逐文件装饰失效广播（ERBDIAG-GOV 面板接线批）。
       *
       * 开关 / 基线 / 影子档翻转改的是插件内存态，缓冲区文本版本没变，既有
       * `file.changed` 刷新链不会自然触发；这里对已索引的每份文件发既有事件
       * `editor.decorationsInvalidated`（宿主按路径重算波浪线与问题面板）。
       * 索引未构建 ⇒ 不发、不猜路径。
       */
      function invalidateGovernanceDecorations(): void {
        if (index === null) return;
        for (const path of index.files.keys()) {
          ctx.bus.emit('editor.decorationsInvalidated', { filePath: path });
        }
      }

      /**
       * 作者工作区全部根（IDX-ROOT）。**每次现读、绝不缓存**：`roots()` 同步读内存数组、
       * 零 IO，缓存一次就把"本会话刚经目录对话框授权的那个落点根"永久排除在外——
       * 而那正是作品真正住着的地方。
       *
       * 不可用（无平台数据目录的浏览器开发壳 / 服务键缺席 / `roots()` 自己抛）⇒
       * 返回 `null`，调用点**退化成只有口上根**并记一行 warn（铁律 4：不静默；
       * 沿用本包既有的 `ctx.log` 口径，不新发明错误通道）。
       *
       * 刻意**不**把 `kernel.workspaces` 写进 `requires`：那条硬依赖会让工作区缺席的
       * 环境把整个 erb-parser 打成 `inactive`（runtime 的缺依赖判据），从而**连带掐掉
       * 五条语言服务腿与波浪线**——比"索引少扫工作区"严重一个数量级。
       */
      function workspaceRootsOrNothing(): string[] | null {
        try {
          const got = ctx.inject<WorkspaceService>(KernelServices.Workspaces).roots();
          workspaceDegradedLogged = false;
          workspaceDegradeReason = null;
          return got;
        } catch (err) {
          // 原始原因**每轮都留档**（与"只出声一次"的 log 分流）：事实面要答得出
          // "这一轮为什么少了工作区根"，而不只在看板式的开发者日志里响过一次。
          workspaceDegradeReason = String(err);
          if (!workspaceDegradedLogged) {
            workspaceDegradedLogged = true;
            ctx.log.warn(
              `Workspace roots unavailable; the ERB index will scan only the project's kojo paths: ${String(err)}`,
            );
          }
          return null;
        }
      }

      /**
       * **会话现场根**（2026-12-06）：没有游戏项目的会话（打开文件夹 / 打开单个文件）里
       * 作者直接打开的那棵树。与工作区根分成两条读数，因为"读不到"是两件事：
       * 现场根为空是正常态（欢迎页 / 游戏项目会话），工作区根读不到才是降级。
       *
       * 契约方法可选（旧实现没有）⇒ 按"没有这类根"处理，行为与改前逐字一致。
       * 服务键缺席同样按空处理：没有工作区服务的环境（浏览器开发壳）本来就没有现场根，
       * 把它当降级会让覆盖永远显示 `partial`。
       */
      function sessionRootsOrNothing(): readonly string[] {
        try {
          const svc = ctx.inject<WorkspaceService>(KernelServices.Workspaces);
          const got = svc.sessionRoots?.();
          return Array.isArray(got) ? got : [];
        } catch {
          return [];
        }
      }

      /**
       * 逐来源读数（IDX-STATE 的唯一采集处）：**在这一刻现读**，与 `planScanRoots` 的入参
       * 同源 ⇒ "谁交了几条根 / 谁读不到"与真正走进去的根必然是同一次采集的产物
       * （分两处读就会给出一条降级、一条没降级的假事实）。
       */
      function sourceReadings(workspaceRoots: readonly string[] | null): SourceReading[] {
        return [
          { kind: 'project', roots: projectRoots },
          { kind: 'workspace', roots: workspaceRoots, ...(workspaceDegradeReason === null ? {} : { reason: workspaceDegradeReason }) },
          { kind: 'session', roots: sessionRootsOrNothing() },
        ];
      }

      /**
       * 记一笔对外事实。`gen` 不是当前代际 ⇒ **一律不记**（过期构建的进度/结果不是
       * 当前状态；写进去就是拿上一棵树的数据回答"这一轮怎么样了"）。
       * 后三个读数缺省时沿用上一次的值——失败那一笔不该把"已经扫到 1,234 个文件"抹成 0。
       * `failures` 是**逐文件失败全表**（IDX-SILENT）：条数与样本都在 `indexStateOf()` 里派生。
       */
      function noteState(
        gen: number,
        outcome: IndexOutcome,
        filesScanned: number = lastFilesScanned,
        functions: number = lastFunctions,
        error?: string,
        failures: readonly ErbIndexFileFailure[] = lastFailures,
      ): void {
        if (gen !== generation) return;
        lastFilesScanned = filesScanned;
        lastFunctions = functions;
        lastFailures = failures;
        lastIndexState = indexStateOf({
          outcome,
          sources: lastSources,
          rootsWalked: lastRootsWalked,
          filesScanned,
          functions,
          failures,
          ...(error === undefined ? {} : { error }),
        });
      }

      /**
       * 这一会话有没有**活的现场**（2026-12-06）。
       *
       * 判据只有两条：游戏项目交来的口上根（`projectRoots`），或宿主登记的会话现场根
       * （打开文件夹 / 打开单个文件）。两者皆空 = 欢迎页，**不建索引**——工作区落点根
       * （`roots()`，默认根恒存在）不构成"现场"：它回答"作品能建在哪"，不是"作者正看着
       * 哪棵树"。于是"关掉项目后不会突然去扫整个工作区"这条既有语义原样保留，而
       * "没有游戏项目、但打开了一棵含 `.erb` 的树"这一现场获得了索引。
       */
      function hasActiveSession(): boolean {
        return projectRoots.length > 0 || sessionRootsOrNothing().length > 0;
      }

      /**
       * 当前该扫的根（活读合成；折叠/去重判据见 `./index-state`）。
       *
       * 三类来源并列：游戏项目口上根 ∪ 只读基座库根（`projectRoots`）、作者工作区落点根、
       * **会话现场根**（2026-12-06）。后两类让"没有游戏项目、只打开了一棵含 `.erb` 的树"
       * 这一现场也能建索引——判据是扩展名（walk 的白名单）而不是某个目录名。
       */
      function scanRootPlan(): ScanRootPlan {
        return planScanRoots(projectRoots, [...(workspaceRootsOrNothing() ?? []), ...sessionRootsOrNothing()]);
      }

      /**
       * 活读比对扫描根签名：变了就**作废在途构建**（`generation++`，过期结果在收尾处
       * 被丢弃、也不落盘）并异步重扫，收尾照常广播 `kojo.functionChanged` 让派生缓存
       * 失效——既有机制原样复用，不新开通道、不静默。
       *
       * 返回是否真的起了新一轮构建（测试判据 + 调用点不必解释原因）。
       *
       * 2026-12-06：闸从"有没有游戏项目"改成"**有没有可扫的根**"。此前 `projectRoots`
       * 为空即整条返回 ⇒ 文件夹会话 / 作品会话即便有会话现场根也永远不建索引，
       * 五条语言服务腿退化成单文件。根一条都没有时才返回 false（那一态由
       * `indexStateOf` 报 `nothing-to-scan`，不静默）。
       */
      function refreshScanRoots(): boolean {
        if (!hasActiveSession()) return false;
        const next = rootsSignature(scanRootPlan().roots);
        if (next === activeSignature) return false;
        ctx.log.info('Index scan roots changed; rebuilding the ERB index');
        generation++;
        void startBuild(generation).catch((err: unknown) => {
          ctx.log.error(`Index rebuild after root change failed: ${String(err)}`);
        });
        return true;
      }

      /**
       * 磁盘卫生：索引快照的**保留集 = 本会话工作集**（本会话构建过的各项目键）。
       * 其余索引快照键（含格式升级留下的 `index-v1-*` / `v2-*` 孤儿）回收。
       *
       * 为什么不是"只留当前项目这一份"（上一版语义）：那会让**交替开两个游戏目录**
       * 演变成"每次切换都全冷重建"——A 落盘即删 B 的键，回头开 B 又全冷，往复（实测
       * 合成 A/B 交替 3 轮 6 次全冷）。作者拿两三个版本对拍是真实工作流（三盘语料），
       * 不该拿冷索引（真语料 ~2.3 s）当税。工作集把切换收进内存判据，界 = 一次会话
       * 摸过的项目数（典型 1–3 份快照落盘），"不留无上限磁盘口子"的初衷不破。
       * 纯清理动作，失败只记一行——缓存回收不该影响索引正确性。
       */
      const sessionSnapshotKeys = new Set<string>();
      function pruneStaleSnapshots(): void {
        void (async () => {
          try {
            const doomed = pruneSnapshotKeys(await storage.keys(), [...sessionSnapshotKeys]);
            for (const k of doomed) await storage.delete(k);
            if (doomed.length > 0) ctx.log.info(`Index snapshot store pruned (${doomed.length} stale key(s))`);
          } catch (err) {
            ctx.log.warn(`Index snapshot prune failed (cache hygiene only): ${String(err)}`);
          }
        })();
      }

      /**
       * 构建的**记账外壳**：把 `sources`（本轮的逐来源事实）落到闭包，任何抛出都记成
       * `failed` 一笔并**原样上抛**（失败语义一字未动——照旧由调用方决定怎么处置）。
       * `sources = null` 是 `service.buildIndex()` 那条显式给根清单的路径：调用方没陈述
       * 来源，事实面就如实只陈述"走了几个根"，不编造来源。
       */
      async function build(
        rootsToScan: string[],
        gen: number,
        useSnapshot: boolean,
        sources: readonly ErbScanSourceFact[] | null,
      ): Promise<ErbIndex> {
        lastSources = sources ?? [];
        lastRootsWalked = rootsToScan.length;
        try {
          return await buildWalkAndParse(rootsToScan, gen, useSnapshot);
        } catch (err) {
          noteState(gen, 'failed', undefined, undefined, String(err));
          throw err;
        }
      }

      async function buildWalkAndParse(
        rootsToScan: string[],
        gen: number,
        useSnapshot: boolean,
      ): Promise<ErbIndex> {
        // 耗时拆分（内核优化 L0）：索引是"开项目级联"的第一段，必须在日志里可见。
        // 每段单独计时——上一轮"热启动 stat 872ms"的疑点就是因为快照读盘被并进了 stat 区间。
        const buildStartedAt = Date.now();
        /**
         * 快照读与目录遍历**并行**（PERF-SNAPSHOT-BIN）：当前键的 raw 不依赖 allFiles，
         * 只有 salvage 候选键才需要 `knownPaths`。真语料 walk 1.3–1.9s，而快照 get
         * 281ms — 串行付两段，并行后 get 整段藏进 walk。读失败在这里就地留档而不是
         * 抛裸 Promise（walk 期间没人 await 它会成 unhandled rejection）。
         *
         * **SNAPSHOT-DECODE 批（2026-12-10）：这一拍只预取原文，不解析。**
         * 原来的 `storage.get` 把 `JSON.parse` 塞在同一条 promise 续体里 ⇒ 33 MB 原文的
         * 同步大解析（真语料 221ms，实测于同一份 30.6 M 码元的快照）会与 walk 的 IPC 回包
         * 抢同一根主线程，walk 段因此被量成 1.3–1.6s，而同一命令空闲态只要 0.2–0.3s。
         *
         * **WALK-CHANNEL 批（2026-12-10 三改）：取盘仍与 walk 并行，但"回包体积"两头都瘦过了。**
         * 曾试着把取盘挪到 walk 之后（怕 33 MB 回包与 walk 的回包抢通道），真壳读数反过来：
         * 并行时 `get` 只需 114ms 就能兑现（它早就在跑），串行要 757ms、整轮 1946ms（并行 1607ms）
         * ——抢通道的不是"并行"本身，而是**载荷形态**：walk 侧已改走紧凑帧（4,816 条的
         * JS 侧从 771ms 降到 564ms），快照侧本来就走二进制帧（`readFilesRaw`）。
         * 所以定位保持并行（省一整段串行等待），下面只在**解析**这一拍付钱。
         */
        const prefetchKey = useSnapshot && currentRoot ? snapshotKeyFor(currentRoot) : null;
        const prefetchedText =
          prefetchKey === null
            ? null
            : readSnapshotText(prefetchKey).then(
                (state) => ({ ok: true as const, state }),
                (error: unknown) => ({ ok: false as const, error }),
              );
        if (prefetchKey !== null) sessionSnapshotKeys.add(prefetchKey);
        /**
         * 计时括号从**真正开始走盘**起算（WALK-LANE 批）：旧写法 `walkMs = now - buildStartedAt`
         * 把 pre-walk 的准备（冷闸顺延、根解析、快照预取起跑、进度记账）也算进 walk，
         * 于是"walk 1.4s"里始终混着一截非走查时间，真因被自己的读数盖住。
         * 现在拆成 `prep + walk`，并按根记各自的墙钟——多根并发时哪一根在背争用一眼可见。
         */
        const walkPrepMs = Date.now() - buildStartedAt;
        const walkStartedAt = Date.now();
        const walkRootMs: number[] = [];
        const allFiles: string[] = [];
        // 失败面（IDX-SILENT）从这一轮的**零**起算：进度/收尾每一笔都带它，绝不继承上一轮
        const failures: ErbIndexFileFailure[] = [];
        noteState(gen, 'scanning', 0, 0, undefined, failures);
        /**
         * `walkDir({withMetadata})` 顺带带回的元数据（IMPLEMENTATION-LOG §5.117）：
         * 热开段实测 `stat` 独占 2,038ms / index 2,657ms，全部是 2,285 次逐文件 IPC 往返；
         * 遍历目录时元数据本就在手边，一次带回就把那一整段折进 walk。
         */
        const metaByPath = new Map<string, { mtimeMs: number; size: number }>();
        /**
         * **逐根并发走查**（WALK-BRANCH 批，2026-12-10 四改；2026-12-11 按单闸口径重述）。
         *
         * 各根是彼此独立的子树，串行发问的代价是"前一根的回包落地之后才开口问下一根"：
         * 真壳实测第二根只有 5 条目录，却背着 174ms——那是回包排队，不是走盘。
         * 一次全发出去之后，宿主一侧的走查闸（`WALK_LANE`）把它们按到达先后串起来跑，
         * 每根都按自己的最好速度走完，根与根之间不再有"等上一趟回包"的空档。
         * **合并顺序仍按根序**（索引的定义次序是判据面，重排会让既有索引的次序跟着变），
         * 协作式取消的闸仍在每根开走之前认一次。
         */
        let scannedSoFar = 0;
        const rootWalks = await Promise.all(
          rootsToScan.map(async (root, rootIndex) => {
            if (gen !== generation) return { rootIndex, files: [] as string[], meta: [] as [string, { mtimeMs: number; size: number }][], ms: 0 };
            const rootStartedAt = Date.now();
            const entries = await io.walkDir(root, {
              includeFiles: true,
              includeDirs: false,
              withMetadata: true,
              /**
               * **插队**（`priority: 0`）：这趟走查挡在开项目的关键路径上——索引不落地，
               * 大纲/引用/命令面板全都在等；而文件树、Ctrl+P 那些常态走查晚 0.3s 没人看得出来。
               * 宿主只认"谁先拿到磁盘"，语义与产物一个字都不改。
               */
              priority: 0,
              /**
               * **不再把扩展名白名单下推到桥**（WALK-COALESCE 批，2026-12-10）。
               *
               * 下推省的是"1,500 条非方言条目不进 IPC"，代价是这一趟的枚举面被削窄：
               * 内核的在途覆盖复用（`io.walkDir` 的子树切片）只在"祖趟给得出子问要的每一格"
               * 时成立——带白名单的祖趟给不出不带白名单的子问，于是同一片盘上，
               * 索引走 `…\ERB`（4,072 条）的**同时**文件树/命令面板另起一趟走它里面的
               * `個人口上`（2,406 条），真壳实测两趟各自 0.83s。省那 1,500 条 IPC
               * （约 5ms 序列化）换来一整趟全树，账是反的。
               * 这里的 `filter` 照旧在内核兑现，最终文件集合逐字不变。
               */
              filter: (e) => e.isDirectory || isDialect(e.name),
            });
            const files: string[] = [];
            const meta: [string, { mtimeMs: number; size: number }][] = [];
            for (const e of entries) {
              if (e.isDirectory || !isDialect(e.name)) continue;
              files.push(e.path);
              if (typeof e.mtimeMs === 'number' && typeof e.size === 'number') {
                meta.push([e.path, { mtimeMs: e.mtimeMs, size: e.size }]);
              }
            }
            // 进度读数（IDX-STATE）在**每根落地那一刻**就打：并发之后"扫到多少文件"这一格
            // 仍要跟得上盘面（等所有根都回来才报一次 = 热开的这 0.6s 里那一格永远不动）。
            // 记的是**条数**，与根的先后无关；文件次序另行按根序合并（下面 `sort`）。
            scannedSoFar += files.length;
            noteState(gen, 'scanning', scannedSoFar, 0);
            return { rootIndex, files, meta, ms: Date.now() - rootStartedAt };
          }),
        );
        rootWalks.sort((a, b) => a.rootIndex - b.rootIndex);
        for (const part of rootWalks) {
          // 合并按根序（`rootsToScan` 的顺序 = 定义次序的判据），不按谁先回来
          for (const path of part.files) allFiles.push(path);
          for (const [path, seams] of part.meta) metaByPath.set(path, seams);
          walkRootMs.push(part.ms);
        }
        const walkMs = Date.now() - walkStartedAt;
        /**
         * 协作式取消的**第二道闸**：walk 一落地就认代际，不再往 stat / 快照解析 / 全文解析
         * 里投钱。旧实现只在**全部做完之后**才认（日志里的 `superseded before settle`），
         * 于是被取代那一轮照样把整棵树走完、把能读的都读了一遍——真壳热开实测："两次
         * `Scan roots resolved` 相距 8ms，被取代那次 walked 4835"。
         *
         * 交出的是一份**空索引**而不是构建半成品：结果注定被调用方丢弃（`index` 的赋值
         * 在收尾守卫之后），给它一份"什么都没承诺"的空壳，比给一份残缺索引更难被误用。
         */
        if (gen !== generation) {
          ctx.log.info(`Index build superseded after walk (${allFiles.length} entries, walk ${walkMs}ms); not parsing`);
          return emptyIndex();
        }

        // 体量指纹：mtime（+ size，PERF-7）是增量复扫的判据——两者都没变的文件，解析结果必然不变（纯函数）。
        // 首选 walk 带回的值；**缺项才逐文件 stat 兜底**（桥没实现 withMetadata / 个别取不到），
        // 兜底也不许伪造：拿不到 stat ⇒ null ⇒ 该文件一律判过期（保守）。
        const statStartedAt = Date.now();
        const stats = new Map<string, FileStat | null>();
        const needStat: string[] = [];
        for (const path of allFiles) {
          const meta = metaByPath.get(path);
          if (meta) stats.set(path, { size: meta.size, mtimeMs: meta.mtimeMs, isDirectory: false });
          else needStat.push(path);
        }
        await compute.runSliced(
          needStat,
          { concurrency: STAT_CONCURRENCY, sliceMs: SLICE_MS, priority: 'background', label: 'index.stat' },
          async (path) => {
            try {
              stats.set(path, await io.stat(path));
            } catch {
              stats.set(path, null); // stat 失败 = 判过期（保守）
            }
          },
        );
        const statMs = Date.now() - statStartedAt;
        // 项目体量指纹：stat 已经逐文件做过，这里只是把它汇成一个判据给下游派生缓存
        // （条件抽取 / 约定校验）。任一文件取不到 stat ⇒ null ⇒ 下游一律不命中。
        const fingerprint = projectFingerprintOf(
          allFiles.map((path) => {
            const st = stats.get(path);
            return { path, mtimeMs: st?.mtimeMs ?? null, size: st?.size ?? null };
          }),
        );

        // 快照：只在项目响应式路径启用（service.buildIndex 的显式调用 = 强制重建）
        let snapshot: IndexSnapshot | null = null;
        /** 逐条目 salvage 的产出（非 null = 这一轮的数据来自"作废面"而非当前键的完好快照） */
        let salvaged: SalvagedSnapshot | null = null;
        const snapStartedAt = Date.now();
        let snapGetMs = 0;
        let snapCoerceMs = 0;
        if (useSnapshot && currentRoot) {
          const key = snapshotKeyFor(currentRoot);
          // 本会话摸过的项目入保留集（在首次 await **之前**登记：prune 是异步收尾，
          // 登记先于落盘就位 ⇒ 交替开项目时不会被别的项目的 prune 竞态误删）
          sessionSnapshotKeys.add(key);
          try {
            // 取盘在**走查落地之后**才发（见上面 `prefetchedText` 的注释：并行会同抢一条通道）；
            // **解析落在这一拍**（walk 之后），不再与 walk 的回包抢主线程。
            const getStartedAt = Date.now();
            const fetched =
              prefetchedText !== null && prefetchKey === key
                ? await prefetchedText
                : { ok: true as const, state: await readSnapshotText(key) };
            if (!fetched.ok) throw fetched.error;
            const raw = await parseSnapshotText(key, fetched.state);
            snapGetMs = Date.now() - getStartedAt;
            if (raw !== undefined) {
              const coerceStartedAt = Date.now();
              snapshot = coerceSnapshot(raw, currentRoot);
              snapCoerceMs = Date.now() - coerceStartedAt;
            }
            // 当前键没捡到 / 整体不可用 ⇒ **不是"全树重读"的信号**，而是"逐条目 salvage"的信号：
            // 版本换代（键里嵌着版本，换代后新键必然不存在）、rootDir 写法不符、单条目损坏，
            // 都只该作废**那几条**条目，而不是 2,325 条各自完好、mtime+size 相符的条目。
            // 候选键顺序与成本见 `snapshotKeyCandidatesFor`（当前键已试过，这里跳过）。
            if (snapshot === null) {
              // 候选键第 0 位就是当前键（先就地 salvage：单条目损坏只该重读那一条，不该连坐整棵树），
              // 其余是换代/写法变体的旧键（键里嵌着版本 ⇒ 换代后新键必然不存在，数据躺在旧键那份里）
              for (const candidate of snapshotKeyCandidatesFor(currentRoot)) {
                const cStartedAt = Date.now();
                const craw = candidate === key ? raw : await storage.get<unknown>(candidate);
                snapGetMs += Date.now() - cStartedAt;
                if (craw === undefined) continue;
                const s = salvageSnapshot(craw, { rootDir: currentRoot, key: candidate, knownPaths: allFiles });
                if (s === null) continue;
                if (countEntries(s.entries) === 0) {
                  // 认得这份数据、但一条都读不懂 ⇒ 与"整体弃用"同判：删掉它，别让它反复占读盘时间
                  ctx.log.warn(`Index snapshot candidate unusable (no salvageable entry): ${candidate}`);
                  void storage.delete(candidate).catch(() => undefined);
                  continue;
                }
                salvaged = s;
                snapshot = s;
                break;
              }
              if (snapshot === null && raw !== undefined) {
                // fail-closed 的老规矩：当前键这份连一条都认不出来 → 删除 + 全量重建，绝不"修"快照
                ctx.log.warn('Index snapshot unusable (version/structure/root mismatch); rebuilding from scratch');
                void storage.delete(key).catch(() => undefined);
              }
            }
          } catch (err) {
            ctx.log.warn(`Index snapshot read failed; rebuilding from scratch: ${String(err)}`);
            snapshot = null;
            salvaged = null;
          }
        }
        const snapMs = Date.now() - snapStartedAt;
        /** 换代/损坏/salvage 之后必须把数据**改写回当前键**：否则 salvage 每轮都重付一次读旧键的钱，
         *  而且旧键随后会被 prune 收走 ⇒ 下一轮直接全冷（这是"作废不连坐"能站住的闭环条件） */
        const needsRewrite = salvaged !== null;
        const salvagedSkipped = salvaged?.skipped ?? 0;

        // 让路点 ①：快照那一段（IPC + 解码 + 解析 + 逐条校验）到此为止。热轮里下面一直到
        // `emit` 都没有一次真 await，不让这一下，"解快照"会与"合并/聚合/落盘/级联"算同一帧。
        await yieldToMain();

        const diff = snapshot ? diffSnapshot(snapshot, allFiles, stats) : { reusable: [], stale: allFiles };

        /**
         * PS-3 双缓冲：第 N+1 批的 `io.readTexts` 在第 N 批**处理前**就发出，让 37 趟
         * 串行往返里"读盘/IPC"与"解析/扫描 CPU"两两重叠（旧形态 await 读 → await 处理
         * 轮班，磁盘与 CPU 从不同时干活）。失败语义不变：整批 rejection 照旧向上传播
         * （晚一拍、在下一轮 await 处），逐位失败仍走 null 位的既有告警路径。
         * 每批发出时同步挂兜订阅（`pending?.catch`）：`process` 抛错早退时孤儿批不再漂
         * unhandled rejection（纪律同 compute.ts 的窗口起跑），正常路径拒绝仍由 await 上抛。
         */
        async function readBatchesPipelined(
          paths: readonly string[],
          process: (chunk: readonly string[], texts: BatchTexts) => Promise<void>,
        ): Promise<void> {
          // 协作式取消（真壳取证批）：构建被新一代取代（`generation++`）后，余批读盘
          // **不再发出**。收尾守卫原本就会丢结果，这里省的是读盘/解析本身——真语料实测
          // 被取代的那轮要白付 24s 全量解析（还占着 16 个 worker 槽与级联抢 CPU）。
          if (gen !== generation) return;
          let pending: Promise<BatchTexts> | null =
            paths.length > 0 ? io.readTexts(paths.slice(0, READ_BATCH)) : null;
          // 首发批同样必须有同步订阅者：兜住"循环首轮前即退出"的理论面（同下：只接孤儿、不改传播）。
          void pending?.catch(() => undefined);
          for (let base = 0; base < paths.length; base += READ_BATCH) {
            if (gen !== generation) return; // 取代即弃：在途批的拒绝已有兜订阅（下方），余批停发
            const chunk = paths.slice(base, base + READ_BATCH);
            const texts = await pending!; // eslint 无关：循环结构保证首轮已置
            const nextBase = base + READ_BATCH;
            pending = nextBase < paths.length ? io.readTexts(paths.slice(nextBase, nextBase + READ_BATCH)) : null;
            // 兜订阅（防"漏成 unhandled rejection"，纪律同 kernel/compute.ts:196-200）：
            // 下一批的读已在途，若 `process` 抛错（或循环提前退出）就没有下一轮 `await`
            // 来接它 ⇒ 拒绝无订阅者、宿主侧漂出 unhandledrejection 且整批读白付。
            // 这只吞**早退路径**的孤儿拒绝：正常路径的拒绝仍由下一轮 `await pending`
            // 原样上抛（失败语义一字未动——"不吞错也不漂错"）。
            void pending?.catch(() => undefined);
            await process(chunk, texts);
          }
        }

        const parseStartedAt = Date.now();
        const fresh = new Map<string, SnapshotEntry>();
        /**
         * 批量读 + 分片解析（2026-10-16 批量 IO 批）：每 READ_BATCH 个文件一次 IPC
         * （原：每个文件 readText = 2 趟 IPC，2285 个文件 ≈ 4,570 趟）。
         * PS-3 起读批走 `readBatchesPipelined` 双缓冲（批 N+1 的读盘与批 N 的 CPU 重叠）；
         * **片调度/优先级语义原样保留**（批内仍走 runSliced：
         * PARSE_CONCURRENCY（PS-3 对齐池容量）/ SLICE_MS / background 档见常量注）；
         * 读失败位（null）与旧 readText 抛错同语义：记警告、不留结果。
         */
        await readBatchesPipelined(diff.stale, async (chunk, texts) => {
          await compute.runSliced(
            chunk,
            { concurrency: PARSE_CONCURRENCY, sliceMs: SLICE_MS, priority: 'background', label: 'index.parse' },
            async (path, k) => {
              // 协作式取消：取代即弃，不再把这一片推上 worker（真语料单片 ≈ 1.1s，停发越早省越多）
              if (gen !== generation) return;
              const tf = texts[k];
              if (!tf) {
                // 事实面同步记一笔（IDX-SILENT）：只发一声 warn 的话，作者侧读起来与"盘上没这个文件"
                // 一模一样。被快照旧内容顶替的情形尤其要记——那一类差值仍是 0。
                failures.push({ path, reason: 'read' });
                ctx.log.warn(`Parse skipped (read failed): ${path}`);
                return;
              }
              try {
                // IO 留主线程（worker 内 IPC 未验证），**只把纯解析**搬上并行通道：
                // 有 worker 时是真并行（多槽轮转），无 worker / 通道失败时自动内联回退。
                // 回传是**文本形态**（`ParseFileWire`，见 offload.ts 头注）——对象图结构化克隆
                // 按条数计价，索引阶段那 2 秒长帧就是它；这里只剩一次 `JSON.parse`。
                const payload: ParseFilePayload = { text: tf.text, path };
                const wire = await compute.offload<ParseFileWire>(PARSE_FILE_TASK, payload);
                const file = JSON.parse(wire.fileJson) as ErbFile;
                fresh.set(path, {
                  mtimeMs: tf.mtimeMs,
                  // 双判据的 size 位（PERF-7）：与 mtime 同源口径（walk 顺带 / stat 兜底）
                  size: stats.get(path)?.size ?? null,
                  textLength: tf.text.length,
                  file,
                });
              } catch (err) {
                // 解码失败与解析失败同语义：记一条 parse 失败、不留结果（不静默、不伪造）
                failures.push({ path, reason: 'parse' });
                ctx.log.warn(`Parse failed: ${path}: ${String(err)}`);
              }
            },
          );
        });
        const parseMs = Date.now() - parseStartedAt;

        // 合并：按本次 walk 顺序取数（快照只换"来源"，byName 聚合顺序与全量重建逐位一致）
        const aggStartedAt = Date.now();
        const ordered: ErbFile[] = [];
        // 逐文件 mtime / size 顺手记下来（同源：重扫文件用 readText/stat 的、复用文件用快照的）——
        // 下游条件抽取按文件粒度复用结果时，只有整项目指纹会出现"改一个文件重算全库"；
        // size（PERF-7 additive）给下游的逐文件判据再叠一层"mtime 同值替换"防线。
        const fileMtimes = new Map<string, number | null>();
        const fileSizes = new Map<string, number | null>();
        for (const path of allFiles) {
          const parsed = fresh.get(path);
          if (parsed?.file) {
            ordered.push(parsed.file);
            fileMtimes.set(path, parsed.mtimeMs);
            fileSizes.set(path, parsed.size);
            continue;
          }
          const old = snapshot?.entries[path];
          if (old?.file) {
            ordered.push(old.file);
            fileMtimes.set(path, old.mtimeMs);
            fileSizes.set(path, old.size);
          }
        }
        const { files, byName } = aggregateIndex(ordered);
        const aggMs = Date.now() - aggStartedAt;
        /** 当前名录摘要（refs 溯源判据，见 `snapshot.nameSetDigest`）；随新扫出的 refs 一起落盘 */
        const namesFp = nameSetDigest(byName.keys());
        /**
         * 变量（`#DIM` 族）的项目级引用：声明条目与**全局名字表**一次算好。
         *
         * 全局表只装"文件顶层 / `.ERH` 里声明的名字"——真语料 67.7% 的声明是函数内局部，
         * 它们跨不出函数，收进项目表只会在跨文件查找引用里串味（读数见 `dim-index.ts`）。
         * 摘要进信封（`dimNamesFp`）：变量表变了而文件 mtime 没变时，存量提及流水要判作废。
         */
        const dimEntries = dimEntriesOfFiles(files);
        const globalDimNames = globalDimNamesOfEntries(dimEntries);
        // 形状键集与名录**同一份**（`DimNameScan.shapes` 的契约）：切段时先拿它挡掉九成段。
        const globalDimShapes = dimNameShapesOf(globalDimNames);
        const dimNamesFp = nameSetDigest(globalDimNames);

        // 让路点 ②：聚合（79,841 个函数 52ms）+ 名录摘要（10ms）到此为止——后面是落盘序列化
        // 与 `kojo.functionChanged` 的同步级联（家族名索引 167ms + 条件矩阵 42ms）。
        await yieldToMain();

        /* ---------------- 反向引用扫描（H2 批，判据 = 全局 byName ⇒ 必须排在聚合后） ----------------
         * 只对 **stale 文件**重扫；复用文件直接取快照里的 refs（热构建零额外读盘）。
         * 2026-10-16 批量 IO 批：冷构建的二次文本改走 `io.readTexts` 批量路径——
         * 解析段刚读过的正文还在会话缓存里（mtime+size 判据），这里**零读盘**命中；
         * 万一被缓存上限挤掉，也只付"每批一趟 IPC"而不是每文件两趟。
         *
         * 2026-10-16 PERF-7：**聚合（bySymbol）推迟到首次被消费**（`index.references`
         * 是惰性属性）。消费方只有 find-references / rename 这类按需动作，而聚合要建
         * 全部引用点对象（合成 2,000 文件口径 900k 点 ≈ 170ms + 同量对象）——
         * 热开项目不该替一次可能不发生的查询买单。stale 文件的**扫描**照旧（本轮新读的
         * 文件本来就要扫，且快照落盘需要它们的 refs 一并挂回）。
         *
         * 2026-10-16 PERF-12a：**salvage 轮加一道溯源补正**。存量 refs 是在**当时的名录**下扫出来的，
         * "文件正文没变"只保证记号没变、不保证名录没变——旁处新增一个 `@函数` 会让未变文件的
         * 存量 refs 少一条边。
         * PS-3（本批）把这道洞**补到逐条目闭合**：巡检不再只在 salvage 轮发生——热路径名录变了
         * 同样就地重扫"溯源位对不上/未知"的复用条目（这是**正确性**判据，不是性能旋钮：
         * 改前热轮落盘的是一份"1 条新摘要 + 2,324 条旧摘要"的混账快照，find-references 静默缺边、
         * 下一轮 salvage 再付整树 7.4 s）。信封级 `namesFp`（见 `snapshot.verifiedNamesDigest`）
         * 让"名录没变"这一常见情形退化成一次数比较、整段巡检都不走；变了也只扫差集
         * （摘要跟不上的复用条目），且扫过的条目连同新摘要一起记账 ⇒ **下一轮自动可信**。
         * 代价说清楚：新增/改名一个函数的那一轮开项目，引用段要重读重扫全树未变文件
         * （真语料实测见交付读数；此后轮次照常热）。 */
        const refsStartedAt = Date.now();
        const hasName = (upper: string): boolean => byName.has(upper);
        const refsByPath = new Map<string, FileRefs>();
        /** 本次重扫各文件的候选记号集（'\n' 连接；与 refsByPath 逐路径同锁步，见 dispatchRefsChunk） */
        const candidatesByPath = new Map<string, string>();
        /** 本次重扫各文件的变量提及流水（v17；与 refsByPath 同锁步） */
        const dimRefsByPath = new Map<string, FileDimRefs>();
        const freshToScan = diff.stale.filter((path) => fresh.has(path));
        /**
         * 溯源巡检（REFS-PROVENANCE，2026-10-22）——**逐文件可证免扫**：
         *
         * PS-3 的判据是"条目记的名录摘要 === 当前摘要"，名录一变 ⇒ 全部摘要失配 ⇒ 全树重扫
         * （真语料 3,971 文件实测 7.4 s；REFS-WORKER 后 1.4 s）。本批把判据细化到逐文件：
         * 条目第 11 位记下**候选记号集**（构建 refs 时问过 hasName 的一切记号），而
         * `scanFileRefs` 的产出只取决于"每个候选过不过 hasName"——名录的**对称差**
         * （`changedNamesBetween`）与该文件候选集不相交 ⇒ 每个记号的判定结果不变
         * ⇒ refs 逐字节不变（`refsProvableUnchanged`）⇒ **免扫，只补记新摘要**（盖章）。
         * 真语料实测：改/名一个中等用量名字只牵动个位数文件（见交付读数）。
         *
         * 保守侧（宁可重扫、绝不静默错）：
         * - 候选未知（键缺席 = v10 迁移条目）⇒ 重扫一遍顺带收候选（升级后第一轮付一次全树 refs 重扫，
         *   此后逐轮热——`SNAPSHOT_VERSION` 头注的可见迁移路径）；
         * - salvage 丢过条目（`skipped > 0`）⇒ 条目集不完整 ⇒ 旧名录还原不可信 ⇒ 对称差这条路
         *   整段关掉，退回 PS-3 的全量溯源重扫；
         * - 摘要失配 + 候选命中差集 ⇒ 嫌疑坐实，重扫。
         */
        /**
         * 引用流水的**归一化器代际门**（v18 / `REFS_FOLD_VERSION`）。
         *
         * `snapshot.sourceVersion` 是**盘上**版本：当前键加载 = 18，salvage = 17 / 16 / …
         * v17 及更早的 `refs` / `dimRefs` 是"只折拉丁小写"的 `normalizedUpper` 扫出来的，
         * 含 `α` / `я` / 增平面小写的名字会静默缺边——复用它们等于把本批修的漏答留在盘上。
         * 但**结构、定义、候选三样与归一器无关**，照旧 salvage；只把两条引用腿整树重扫
         * 一次（与 v10 缺候选位同款保守侧），重扫后条目盖上当前名录摘要，下一轮纯热。
         * 缺席 `sourceVersion` ⇒ 保守侧重扫，不许当成当前版本。
         */
        const refsFoldExact = snapshot === null || (snapshot.sourceVersion ?? 0) >= REFS_FOLD_VERSION;
        const provenanceToScan: string[] = [];
        const provenanceClean: string[] = [];
        let changed: ReadonlySet<string> | null = null;
        /**
         * `changed` 的**哈希集**（v12/MEM-6；v15 起 16 位，MEM-15）：`refsProvableUnchanged`
         * 逐枚比对候选哈希，只需要这一份。算一次、全文件共用——别在每条条目里重算 11 万次哈希。
         * 哈希口径**必须**走 `candidateHash`（与候选集同一枚尺子），各写一遍 `>>> 16` 就是第二判据。
         */
        let changedHashes: ReadonlySet<number> | null = null;
        if (snapshot !== null) {
          if (snapshot.namesFp !== namesFp) {
            changed =
              salvaged !== null && salvagedSkipped > 0
                ? null
                : changedNamesBetween(entryNamesOf(snapshot.entries), new Set(byName.keys()));
            if (changed !== null) {
              const hs = new Set<number>();
              for (const n of changed) hs.add(candidateHash(n));
              changedHashes = hs;
            }
          }
          for (const path of diff.reusable) {
            const e = snapshot.entries[path];
            if (e === undefined) continue;
            if (refsFoldExact && refsAreReusable(e, namesFp)) {
              // refs 溯源相符：refs 必然正确。候选未知（v10 迁移）仍要扫一遍收候选——
              // 否则它永远答不了下一轮的免扫判据（每轮都白付重扫）
              if (e.candidateHashes === undefined) provenanceToScan.push(path);
              continue;
            }
            if (refsFoldExact && changedHashes !== null && refsProvableUnchanged(e, changedHashes)) provenanceClean.push(path);
            else provenanceToScan.push(path);
          }
        }
        if (provenanceClean.length > 0 && snapshot !== null) {
          // 盖章（纯函数重建条目）：免扫条目的 refs 原样留用，但溯源位补记当前名录摘要——
          // 连同本轮扫过的条目一起，落盘后全体条目重新记账相符（信封位下一轮照常命中）。
          // 必须在 mergeEntries/attachRefs 之前替换 snapshot：落盘与 referencesBuild 读的都是这份。
          const stampedEntries = { ...snapshot.entries };
          for (const path of provenanceClean) {
            const e = stampedEntries[path]!;
            stampedEntries[path] = { ...e, refsNamesFp: namesFp };
          }
          snapshot = { ...snapshot, entries: stampedEntries };
        }
        /**
         * 变量提及的复用判据（v17）：信封摘要相符**且**该条目确实带 `dimRefs`。
         *
         * 为什么不能只看 mtime：变量表只随**全局** `#DIM` 声明变（真语料 12,020 个名字），
         * 而新增一个全局声明只会让**那一份文件**过期；别处没改过的文件 mtime 不变，
         * 存量提及流水却少边——信封摘要就是为这一刻准备的（与 `namesFp` 同一条纪律）。
         * 判不符 ⇒ 整批 `dimRefs` 判作废，本轮对**全部可复用文件**重扫一遍（只付一次）。
         */
        const dimRefsTrusted = refsFoldExact && snapshot !== null && snapshot.dimNamesFp === dimNamesFp;
        const dimRescan: string[] = [];
        for (const path of diff.reusable) {
          if (dimRefsTrusted && snapshot!.entries[path]?.dimRefs !== undefined) continue;
          dimRescan.push(path);
        }
        const refsToScan =
          dimRescan.length > 0 || provenanceToScan.length > 0
            ? [...new Set([...freshToScan, ...provenanceToScan, ...dimRescan])]
            : freshToScan;
        /* ---------------- REFS-WORKER（2026-10-21）：引用段整块进并行通道 ----------------
         * 扫描本体仍是 `references.ts:scanFileRefs`，**判据一个字没动**：这里只是把
         * `hasName` 那枚闭包换成"名录数据"（`erb.scanRefs` 的 worker 侧用同一份 `byName`
         * 键集建 Set，谓词逐位同 `byName.has(upper)`）。三条路径（有通道 / 无通道 / 通道挂了）
         * 共用 `scanRefsBatch` ⇒ 产出逐条目全等，对拍见 `tests/refs-offload-equiv.test.ts`。
         *
         * - **IO 仍不搬**（铁律同解析段）：读盘走既有 `readBatchesPipelined` 双缓冲；
         * - 在途 `REFS_WINDOW` 块：一块在反序列化时另一块已在 worker 里扫 ⇒ 这才是真并行
         *   （窗 1 实测＝零提速，见常量注）；
         * - 不足 `REFS_OFFLOAD_MIN_FILES` 的块留在主线程内联：热轮"改一棵"那一支**墙钟零回退**；
         * - 任何一环不对（载荷自证不符 / 产出条数不符 / offload 抛）⇒ 该块**原样退回内联老路径**
         *   并出一声 warn（宁慢不错、不静默）；
         * - `refsByPath` 按路径回位 ⇒ 完成顺序不影响聚合（`buildReferenceIndex` 按 walk 序取数）。
         */
        let refsNamesPart: ScanRefsNamesPart | null = null;
        const refsOffloadStat = { offload: 0, inline: 0, fallback: 0, files: 0 };
        const refsInFlight: Promise<void>[] = [];
        const dispatchRefsChunk = async (chunk: readonly string[], texts: BatchTexts): Promise<void> => {
          // 协作式取消：取代即弃，worker 块不再派发（refs 块在途窗有 REFS_WINDOW 个，停得越早省越多）
          if (gen !== generation) return;
          const paths: string[] = [];
          const bodies: string[] = [];
          for (let k = 0; k < chunk.length; k++) {
            const path = chunk[k]!;
            const tf = texts[k];
            if (!tf) {
              ctx.log.warn(`Refs scan skipped (reread failed): ${path}`);
              continue;
            }
            paths.push(path);
            bodies.push(tf.text);
          }
          if (paths.length === 0) return;
          /** 老路径（也是所有回退的落点）：主线程直接扫，谓词就是索引本身。
           * REFS-PROVENANCE：候选收集位与 hasName 判定同源同序——refs 产出与不收集时逐字节相同 */
          const scanInline = (): void => {
            for (let i = 0; i < paths.length; i++) {
              const candidates = new Set<string>();
              const dimRefs: (string | number)[] = [];
              refsByPath.set(
                paths[i]!,
                scanFileNames(bodies[i]!, {
                  hasName,
                  collect: (upper) => {
                    candidates.add(upper);
                  },
                  dims: {
                    has: (upper) => globalDimNames.has(upper),
                    shapes: globalDimShapes,
                    emit: (name, line, column) => {
                      dimRefs.push(name, line, column);
                    },
                  },
                }),
              );
              dimRefsByPath.set(paths[i]!, dimRefs);
              // 记号判据是 \p{L}\p{N}_ ⇒ 候选不含连接符（真语料 3971 文件 / 170 万候选 sepSafe 实测）
              candidatesByPath.set(paths[i]!, [...candidates].join('\n'));
            }
          };
          if (paths.length < REFS_OFFLOAD_MIN_FILES) {
            refsOffloadStat.inline++;
            refsOffloadStat.files += paths.length;
            scanInline();
            return;
          }
          refsNamesPart ??= scanRefsNamesOf(namesFp, byName.keys(), dimNamesFp, globalDimNames);
          refsOffloadStat.offload++;
          refsOffloadStat.files += paths.length;
          const task = compute
            .offload<ScanRefsFileResult[]>(SCAN_REFS_TASK, { ...refsNamesPart, texts: bodies } satisfies ScanRefsPayload)
            .then(
              (batch) => {
                const got: unknown = batch;
                if (!Array.isArray(got) || got.length !== paths.length) {
                  refsOffloadStat.fallback++;
                  ctx.log.warn(
                    `Refs offload returned a mismatched batch (got ${
                      Array.isArray(got) ? String(got.length) : typeof got
                    } for ${paths.length} files); scanned inline`,
                  );
                  scanInline();
                  return;
                }
                // 形状逐条自证（REFS-PROVENANCE / v17）：产出是 {refs, candidates, dimRefs} 三元组；
                // 不符 = 通道产出不可信 ⇒ 原样退回内联老路径（宁慢不错、不静默，纪律同条数自证）
                for (let i = 0; i < got.length; i++) {
                  const item = got[i] as { refs?: unknown; candidates?: unknown; dimRefs?: unknown } | null;
                  if (
                    item === null ||
                    typeof item !== 'object' ||
                    !Array.isArray(item.refs) ||
                    typeof item.candidates !== 'string' ||
                    !Array.isArray(item.dimRefs)
                  ) {
                    refsOffloadStat.fallback++;
                    ctx.log.warn(
                      `Refs offload returned a malformed item at ${i} (expected {refs, candidates, dimRefs}); scanned inline`,
                    );
                    scanInline();
                    return;
                  }
                }
                for (let i = 0; i < paths.length; i++) {
                  const item = got[i] as ScanRefsFileResult;
                  refsByPath.set(paths[i]!, item.refs);
                  candidatesByPath.set(paths[i]!, item.candidates);
                  dimRefsByPath.set(paths[i]!, item.dimRefs);
                }
              },
              (err: unknown) => {
                refsOffloadStat.fallback++;
                ctx.log.warn(
                  `Refs offload failed (${paths.length} file(s), scanned inline): ${String(err)}`,
                );
                scanInline();
              },
            );
          refsInFlight.push(task);
          if (refsInFlight.length >= REFS_WINDOW) await refsInFlight.shift();
        };
        await readBatchesPipelined(refsToScan, async (chunk, texts) => {
          await dispatchRefsChunk(chunk, texts);
        });
        await Promise.all(refsInFlight);
        const refsScanMs = Date.now() - refsStartedAt;

        /**
         * `index.references` 的视图（MCP-PERF-S2 改造）：物化走 `refsLive` 常驻态——
         * 首次访问才建 bySymbol（PERF-7 纪律不变），复用条目的 refs 汇入已由
         * `prewarmRefsLive` 在提交段完成（快照条目零拷贝别名）。构建结果自持缓存；
         * 物化后增量轮就地重建受影响名字的组，不再触发整树重扫。
         * 判据（`hasName` = 聚合后的全局名字表）与冷建逐位同源，"冷建 vs 快照"两条
         * 路径的 bySymbol 逐字节一致（references.test 钉死）。
         */
        const referencesBuild = (): ErbReferenceIndex => {
          const wasMaterialized = refsLive.bySymbol !== null;
          const view = refsViewOf(refsLive, files);
          if (!wasMaterialized) {
            let sites = 0;
            for (const list of view.bySymbol.values()) sites += list.length;
            ctx.log.info(
              `Index references built on demand (${sites} sites; ` +
                `scan ${refsScanMs}ms, rescan ${refsToScan.length})`,
            );
          }
          return view;
        };

        /**
         * 变量引用的惰性聚合（v17）：与 `referencesBuild` 同形同纪律——复用条目的
         * `dimRefs` 就地汇入（零拷贝），首次读 `index.dimReferences` 才建表。
         *
         * 声明侧来自 `dimEntries`（`dim-index.ts` 的**那一份**遍历，含作用域派生），
         * 不在这里再走一遍 `files[].dims`。
         */
        let dimReferencesBuilt: ErbDimReferenceIndex | null = null;
        const dimReferencesBuild = (): ErbDimReferenceIndex => {
          if (dimReferencesBuilt !== null) return dimReferencesBuilt;
          const t0 = Date.now();
          let fromSnapshot = 0;
          for (const path of diff.reusable) {
            if (dimRefsByPath.has(path)) continue;
            const reused = snapshot?.entries[path];
            if (reused?.dimRefs !== undefined) {
              dimRefsByPath.set(path, reused.dimRefs);
              fromSnapshot++;
            }
          }
          dimReferencesBuilt = buildDimReferenceIndex(ordered, dimRefsByPath, dimEntries);
          let sites = 0;
          for (const list of dimReferencesBuilt.byName.values()) sites += list.length;
          ctx.log.info(
            `Index dim references built on demand (${sites} sites, ${Date.now() - t0}ms; ` +
              `names ${globalDimNames.size}, snapshot ${fromSnapshot})`,
          );
          return dimReferencesBuilt;
        };

        const makeIndex = (): ErbIndex => {
          const idx: ErbIndex = { files, byName, fingerprint, fileMtimes, fileSizes, version: refsLive.version };
          // references / dimReferences 惰性装配（enumerable 保持"索引里有这一项"的既有观感）
          Object.defineProperty(idx, 'references', { get: referencesBuild, enumerable: true, configurable: true });
          Object.defineProperty(idx, 'dimReferences', { get: dimReferencesBuild, enumerable: true, configurable: true });
          return idx;
        };

        // 协作式取消（真壳取证批）：已被新一代取代 ⇒ 结果注定被收尾守卫丢弃，
        // 这里**提前收场**——不再打印"Indexed ..."（那会让日志看起来像这轮真的产出了索引），
        // 不排快照落盘（下方 gen 守卫同判），只留一笔"省了多少"的账。
        if (gen !== generation) {
          ctx.log.info(
            `Index build superseded before settle (walked ${allFiles.length}, parsed ${fresh.size}, ` +
              `parse ${parseMs}ms, refs scan ${refsScanMs}ms); discarding`,
          );
          return makeIndex();
        }

        ctx.log.info(
          `Indexed ${files.size} ERB files, ${byName.size} distinct functions from ${rootsToScan.length} root(s) ` +
            `in ${Date.now() - buildStartedAt}ms`,
        );
        ctx.log.info(
          `  index breakdown: walk ${walkMs}ms (prep ${walkPrepMs}ms; roots ${walkRootMs.join('+') || '-'}) · stat ${statMs}ms · snapshot ${snapMs}ms ` +
            `(get ${snapGetMs}ms, coerce ${snapCoerceMs}ms) · read+parse ${parseMs}ms · aggregate ${aggMs}ms · ` +
            `refs scan ${refsScanMs}ms (rescan ${refsToScan.length}, aggregate deferred) · ` +
            `mtime 来源 walk顺带 ${metaByPath.size} / 兜底逐文件 ${needStat.length} · ` +
            `reused ${diff.reusable.length}/${allFiles.length}`,
        );
        /** salvage 单独一行：壳侧日志按 170 字符截断，把作废面的读数挤到第二行才看得见 */
        ctx.log.info(
          `  index salvage: ${salvaged === null ? 0 : countEntries(salvaged.entries)}/${allFiles.length} ` +
            `(丢 ${salvagedSkipped}, 溯源补正 ${provenanceToScan.length}, 候选免扫 ${provenanceClean.length}, ` +
            `旧形态 ${salvaged?.legacy === true ? 1 : 0}, 键 ${salvaged === null ? '-' : salvaged.key})`,
        );

        /**
         * 引用段的**运输面**单独一行（REFS-WORKER）：`refs scan` 那条读数不区分"在主线程扫的"
         * 与"在 worker 里扫的"，而这一区分正是本批的判据面（内联块数 = 小批门槛外还剩多少、
         * 回退块数 = 通道不健康的证据）。零块就是 0，不静默也不刷屏。
         */
        ctx.log.info(
          `  index refs: ${refsOffloadStat.offload} chunk(s) offloaded / ${refsOffloadStat.inline} inline / ` +
            `${refsOffloadStat.fallback} fallback (files ${refsOffloadStat.files} of ${refsToScan.length}, ` +
            `window ${REFS_WINDOW}, min ${REFS_OFFLOAD_MIN_FILES})`,
        );
        // 落盘快照（S16 去抖后台：窗回调才组装/编码/落盘；CRASH 取舍见 tests/snapshot-defer.test.ts）
        const snapshotDirty =
          needsRewrite ||
          fresh.size > 0 ||
          (snapshot !== null && countEntries(snapshot.entries) !== allFiles.length);
        if (useSnapshot && currentRoot && gen === generation) {
          const key = snapshotKeyFor(currentRoot),
            rootAtSave = currentRoot;
          if (snapshotDirty) {
            snapshotSaver.schedule(key, () => {
              const entries = attachRefs(mergeEntries(snapshot, allFiles, fresh), refsByPath, namesFp, candidatesByPath, dimRefsByPath);
              return {
                value: {
                  version: SNAPSHOT_VERSION,
                  rootDir: rootAtSave,
                  savedAt: Date.now(),
                  namesFp: verifiedNamesDigest(entries, namesFp),
                  dimNamesFp: verifiedDimNamesDigest(entries, dimNamesFp),
                  entries: encodeEntries(entries),
                },
                entryCount: countEntries(entries),
              };
            });
          } else {
            pruneStaleSnapshots(); // 没变更也收口（磁盘卫生判据见 pruneStaleSnapshots 文档）
          }
        }

        // 仅在仍是当前代际时提交（避免项目快速切换导致旧结果覆盖新结果）
        if (gen !== generation) return makeIndex();

        // 反向引用边的常驻态换代（MCP-PERF-S2）：版本 +1，铺本轮流出账全集——
        // 重扫产出优先，其余回退快照条目（refs / candidateHashes 都是零拷贝别名）。
        // 快照条目的 refs 在溯源巡检后都已"判过可信"（命中盖章 / 补扫重扫 / 信封命中），
        // 直接收进常驻态是安全的；candidatesByPath 与本轮重扫同锁步，候选必在。
        bumpRefsVersion(refsLive);
        prewarmRefsLive(
          refsLive,
          files,
          (path) => refsByPath.get(path) ?? snapshot?.entries[path]?.refs,
          (path) => {
            if (refsByPath.has(path)) return candidateHashesFromTokens(candidatesByPath.get(path) ?? '');
            return snapshot?.entries[path]?.candidateHashes;
          },
        );

        // 量测面镜像（见 `retainedSnapshot` 的注释）：本轮真正留下的那份条目，供内存归因读
        retainedSnapshot = snapshot;
        const built = makeIndex();
        index = built;
        // 整扫重建了全量 dim 账（惰性聚合）：增量那轮置的"变量引用待修"标记到此了结
        //（dim 腿本批不动：这条修复通道的语义与 WS-05 时代逐字相同）
        referencesRepairPending = false;
        // 收尾事实（IDX-STATE）：`ready` 与 `nothing-to-scan` 的分界由 `coverageOf()` 判，
        // 这里只交读数——一个根都没走到的那一轮永远不会被写成"扫完了"。
        // 失败文件表（IDX-SILENT）随收尾一起交出：`filesScanned` 与 `filesFailed` 是同一批 walk
        // 的两个面，"走了 N 个、其中 M 个没读成"必须一句话读得出来。
        noteState(gen, 'settled', allFiles.length, built.byName.size, undefined, failures);
        ctx.bus.emit('kojo.functionChanged', {
          projectRoot: currentRoot,
          files: [...files.keys()],
        });
        return built;
      }

      /**
       * **立即**起跑一轮构建。扫描根在**起跑这一刻**定下来（含工作区根与会话现场根），
       * 签名必须在任何 await 之前落定：否则在途期间的事件会拿旧签名比出"根变了"、
       * 对着同一份根再开一次全树遍历。
       */
      function startBuildNow(gen: number): Promise<ErbIndex> {
        const wsRoots = workspaceRootsOrNothing();
        const sessionRoots = sessionRootsOrNothing();
        const plan = planScanRoots(projectRoots, [...(wsRoots ?? []), ...sessionRoots]);
        activeSignature = rootsSignature(plan.roots);
        // 来源事实与 plan **同一次采集**（谁交了几条根 / 谁读不到，判的就是这批根）
        const sources = sourceFactsOf(sourceReadings(wsRoots));
        const wsSide = wsRoots === null ? 'workspace unavailable' : `${wsRoots.length} workspace`;
        ctx.log.info(
          `Scan roots resolved: ${plan.roots.length} to walk (` +
            `${projectRoots.length} project + ${wsSide} + ${sessionRoots.length} session, ` +
            `${plan.duplicated} duplicate / ${plan.nested} nested folded)`,
        );
        const p = build(plan.roots, gen, true, sources).finally(() => {
          if (inFlight === p) inFlight = null;
        });
        inFlight = p;
        return p;
      }

      /**
       * 起跑一轮构建。
       *
       * 唯一的时点差异：**还没有项目根**的会话首建（冷启那枪）走合并窗（见
       * `COLD_SCAN_QUIESCE_MS`）——那正是"根集合还会被 `project.opened` 改写"的唯一情形。
       * 一旦有项目根、或已有索引，根集合就是权威的，立即起跑。
       *
       * 返回值语义不变（新一轮的 Promise）；窗口内并发的调用方拿到的是**同一份** Promise
       * （门已经挂在 `inFlight` 上），所以 `ensureIndex()` / `rebuildNow()` 的共享判据照旧成立。
       */
      function startBuild(gen: number): Promise<ErbIndex> {
        // 根集合**已经权威**（已有索引 / 已知项目根）⇒ 立即起跑：这两条路没有"下一枪还会
        // 改写根集合"的可能，延后只是白等。窗口里若还挂着冷启门，就把它的调用方接到这一轮上
        //（同一份结果，绝不让门晚一步再起第二趟）。
        if (index !== null || projectRoots.length > 0) {
          const gate = coldGate;
          const p = startBuildNow(gen);
          if (gate !== null) {
            if (gate.timer !== null) clearTimeout(gate.timer);
            coldGate = null;
            p.then(gate.resolve, gate.reject);
          }
          return p;
        }
        if (coldGate !== null) {
          armColdGate(coldGate);
          inFlight = coldGate.promise;
          return coldGate.promise;
        }
        let resolve!: (value: ErbIndex) => void;
        let reject!: (reason: unknown) => void;
        const promise = new Promise<ErbIndex>((res, rej) => {
          resolve = res;
          reject = rej;
        });
        const gate = {
          promise,
          resolve,
          reject,
          armedAt: Date.now(),
          timer: null as ReturnType<typeof setTimeout> | null,
        };
        coldGate = gate;
        armColdGate(gate);
        inFlight = promise;
        ctx.log.info(`Index build deferred ${COLD_SCAN_QUIESCE_MS}ms at cold start (scan roots still settling)`);
        return promise;
      }

      /** 把合并门的触发点挪到 `now + COLD_SCAN_QUIESCE_MS`，但不超过从第一枪起算的硬上限 */
      function armColdGate(gate: NonNullable<typeof coldGate>): void {
        if (gate.timer !== null) clearTimeout(gate.timer);
        const due = Math.min(Date.now() + COLD_SCAN_QUIESCE_MS, gate.armedAt + COLD_SCAN_MAX_DELAY_MS);
        gate.timer = setTimeout(() => {
          gate.timer = null;
          if (coldGate !== gate) return;
          coldGate = null;
          // 窗口期间会话可能已经没了（关项目 / 关窗：根集合复空且无任何现场根）⇒ 那就不建，
          // 交一份空壳，免得在"已关闭"的状态里又写出一轮收尾事实；期间若已有现成索引
          // （`service.buildIndex` 那条直接路径刚做完）就用现成的，不重复扫。
          // 注意"项目开着、但一个根都没有"是**要建**的（那一轮的事实是 `nothing-to-scan`，
          // 由构建自己记），所以这里按 `currentRoot` 判，而不是按"有没有根"判。
          const ready = index;
          if (ready !== null) gate.resolve(ready);
          else if (currentRoot === '' && !hasActiveSession()) gate.resolve(emptyIndex());
          else startBuildNow(generation).then(gate.resolve, gate.reject);
        }, Math.max(0, due - Date.now()));
      }

      /** 冷启合并门的收摊（插件退场 / 新一轮起跑前）：不许留一枚定时器在空会话里去扫盘 */
      function dropColdGate(): void {
        const gate = coldGate;
        if (gate === null) return;
        if (gate.timer !== null) clearTimeout(gate.timer);
        coldGate = null;
        gate.resolve(index ?? emptyIndex());
      }

      /**
       * "什么都没承诺"的空索引：被取代 / 无会话时交出去的壳（结果注定被丢弃，
       * 给空壳比给残缺索引更难被误用——同 `AggregateIndex([])` 的形状，不另立第二份口径）。
       */
      function emptyIndex(): ErbIndex {
        const empty = aggregateIndex([]);
        return {
          files: empty.files,
          byName: empty.byName,
          fingerprint: '',
          fileMtimes: new Map(),
          fileSizes: new Map(),
          version: refsLive.version,
        };
      }

      /** 盘上改名 / 显式重建共用的**整扫**入口（`rebuildIndex` 与增量的回退都走它） */
      async function rebuildNow(): Promise<ErbIndex> {
        if (!hasActiveSession()) throw new Error('No project or session root is available; cannot rebuild the ERB index');
        if (refreshScanRoots() && inFlight) return inFlight;
        generation++;
        return startBuild(generation);
      }

      /* ---------------- 盘上增量（WS-05）：外部改动去抖收集 + 内部动作直调 ---------------- */

      /**
       * 增量去抖窗口（250–400ms 档）。一次保存常炸出多条事件（原子写的临时文件 + rename、
       * 连写几份档），逐条重读是白付；但也不能等 60s 整轮——作者按下 Ctrl+S 后
       * 函数树 / Ctrl+T 应当立刻跟上。
       */
      const INCREMENTAL_DEBOUNCE_MS = 300;
      /** 待增量处理的路径（pathKey → 原文；判等一律 pathKey，与事件纪律同口径） */
      const pendingChanged = new Map<string, string>();
      const pendingRemoved = new Map<string, string>();
      let pendingTimer: ReturnType<typeof setTimeout> | null = null;
      /**
       * 增量把**变量引用**（`dimReferences`，dim 腿）标成"不可用"（见
       * {@link attachIncrementalReferenceViews}）：置位后**下一次读 `index.dimReferences`**
       * 才把整扫排上——函数引用（`references`）已由 `refs-live 节` 增量接管，不再走这条路；
       * dim 腿本批不动（MCP-PERF-S2 刻意取舍：`#DIM` 对称差的巡检判据与函数腿不同源）。
       */
      let referencesRepairPending = false;

      function clearPendingFileChanges(): void {
        if (pendingTimer !== null) {
          clearTimeout(pendingTimer);
          pendingTimer = null;
        }
        pendingChanged.clear();
        pendingRemoved.clear();
      }

      const baseNameOf = (path: string): string => {
        const trimmed = path.replace(/[\\/]+$/, '');
        const cut = Math.max(trimmed.lastIndexOf('/'), trimmed.lastIndexOf('\\'));
        return cut >= 0 ? trimmed.slice(cut + 1) : trimmed;
      };

      /** 索引"该管"的路径：落在当前扫描根内（目录由 `removed` 的前缀语义覆盖） */
      function inIndexScope(path: string): boolean {
        if (typeof path !== 'string' || path.length === 0) return false;
        return scanRootPlan().roots.some((root) => isPathUnder(root, path));
      }

      /** `file.changed` 的收集口（与"扫描根活读比对"同在既有事件订阅里） */
      function collectFileChange(ev: { readonly kind: string; readonly path: string }): void {
        if (index === null || !hasActiveSession()) return;
        const path = ev.path;
        if (!inIndexScope(path)) return; // 根外（存档 / 素材 / 别处）：索引里没有它的位置
        const key = pathKey(path);
        if (ev.kind === 'unlink') {
          pendingChanged.delete(key);
          pendingRemoved.set(key, path);
        } else {
          pendingRemoved.delete(key);
          pendingChanged.set(key, path);
        }
        if (pendingTimer !== null) return; // 首条起算、不随事件重置（同内核去抖的纪律）
        pendingTimer = setTimeout(() => {
          pendingTimer = null;
          void flushFileChanges();
        }, INCREMENTAL_DEBOUNCE_MS);
      }

      /** 去抖窗口落地：`io.exists` 判删（改名常以 change/add 报告旧路径已不在），随后批量增量 */
      async function flushFileChanges(): Promise<void> {
        if (pendingChanged.size === 0 && pendingRemoved.size === 0) return;
        // 整扫在跑：它的结果**可能早于**这次改动（事件在它起跑之后才到）⇒ 不能当"它读的是
        // 盘上现状"就把这批丢掉（实机会话里复现过：保存恰好撞上一轮重建 ⇒ 这次改动静默消失）。
        // 保住 pending，等它收尾再来一次；首条起算、不空转（inFlight 的 finally 一定会清）。
        if (inFlight !== null) {
          if (pendingTimer === null) {
            pendingTimer = setTimeout(() => {
              pendingTimer = null;
              void flushFileChanges();
            }, INCREMENTAL_DEBOUNCE_MS);
          }
          return;
        }
        const changed = [...pendingChanged.values()];
        const removed = [...pendingRemoved.values()];
        pendingChanged.clear();
        pendingRemoved.clear();
        const alive: string[] = [];
        for (const path of changed) {
          let exists = true;
          try {
            exists = await io.exists(path);
          } catch {
            exists = true; // 判不出来：按原地重读处理（读失败会在下一层回退整扫）
          }
          if (exists) alive.push(path);
          else removed.push(path);
        }
        if (alive.length === 0 && removed.length === 0) return;
        try {
          await applyFileChangesImpl({ changed: alive, removed });
        } catch (err: unknown) {
          // 回退整扫本身失败才走到这里：原因已经在 impl 里记过一条 error，这里只补一层上下文
          ctx.log.error(`Incremental index update did not settle: ${String(err)}`);
        }
      }

      /**
       * 增量更新（契约 `applyFileChanges` 的实现，WS-05）。
       *
       * 只处理"落在扫描根内 + 方言扩展名"的 changed（目录 / 素材 / 根外一律不算失败，只数）；
       * removed 按前缀移除（目录删改名的正确形态）。读 / 解析失败、形状不符 ⇒ **回退整扫**
       * （`rebuildNow`，既有通道，含快照复用与代际语义），绝不交一份半新半旧的索引。
       *
       * 反向引用（`references`）由 `refs-live 节` 增量接管（MCP-PERF-S2）：当场重扫受染
       * 文件（变过的文件文本已在手上；受染未变文件按候选哈希巡检重扫，读盘个位数），
       * 受影响名字的组局部重建，索引版本号 +1；判不了的文件进显式 stale 面（可见、
       * 不答空、不静默排整树重扫）。变量引用（dim 腿）本批不动：保持现状 undefined
       * + 读时排整扫。
       */
      async function applyFileChangesImpl(input: {
        readonly changed: readonly string[];
        readonly removed: readonly string[];
      }): Promise<ErbIndex | null> {
        const startedAt = Date.now();
        const base = index;
        if (base === null) return null; // 无索引 ⇒ 不凭空造（下一次整扫自会读到盘上现状）
        if (!hasActiveSession()) return null;
        if (inFlight !== null) return base; // 整扫在跑：它的结果会覆盖这趟
        const gen = generation;
        const asPaths = (value: unknown): string[] =>
          Array.isArray(value) ? value.filter((p): p is string => typeof p === 'string' && p.length > 0) : [];
        const changedIn = asPaths(input?.changed);
        const removedIn = asPaths(input?.removed);
        const roots = scanRootPlan().roots;
        const inRoots = (p: string): boolean => roots.some((root) => isPathUnder(root, p));
        const keptChanged = changedIn.filter((p) => inRoots(p) && isDialect(baseNameOf(p)));
        const keptRemoved = removedIn.filter(inRoots);
        const skipped = changedIn.length - keptChanged.length;
        if (keptChanged.length === 0 && keptRemoved.length === 0) {
          if (skipped > 0) {
            ctx.log.info(
              `Incremental index update: ${skipped} path(s) outside the scan roots or not ERB dialect, ignored`,
            );
          }
          return base;
        }
        try {
          // 批量读（一份也走同一条管线：编码探测 / BOM / EOL 归一化与整扫逐字一致）
          const texts = await io.readTexts(keptChanged);
          const updated: IncrementalFileUpdate[] = [];
          /** 变过文件的**在手文本**（refs 重扫直接用，不再读盘） */
          const updatedTexts = new Map<string, string>();
          for (let i = 0; i < keptChanged.length; i++) {
            const path = keptChanged[i]!;
            const tf = texts[i];
            if (!tf) throw new Error(`read failed: ${path}`);
            let size: number | null = null;
            try {
              size = (await io.stat(path))?.size ?? null;
            } catch {
              size = null; // stat 不可用 ⇒ 该文件判过期（保守方向同整扫），不影响别的条目
            }
            // mtime + size 与索引里记的一致 ⇒ 正文没变（与整扫的快照复用同一条判据）：
            // 一次保存常伴随多条事件，这一条把重复的那些折掉，也避免无谓的广播。
            const recordedMtime = base.fileMtimes?.get(path);
            const recordedSize = base.fileSizes?.get(path);
            if (
              base.files.has(path) &&
              tf.mtimeMs !== null &&
              size !== null &&
              recordedMtime === tf.mtimeMs &&
              recordedSize === size
            ) {
              continue;
            }
            updated.push({ path, file: parseErbText(tf.text, path), mtimeMs: tf.mtimeMs, size });
            updatedTexts.set(path, tf.text);
          }
          // 期间换了项目 / 扫描根变了：新一代已经接管，这趟结果作废（不提交、不广播）
          if (gen !== generation) return inFlight ?? index;
          const result = applyIndexDelta({ index: base, updated, removed: keptRemoved });
          if (updated.length === 0 && result.dropped === 0) {
            ctx.log.info(`Incremental index update: nothing changed (${keptChanged.length} path(s) re-read)`);
            return base;
          }
          /* ---------------- 反向边增量（MCP-PERF-S2）：当场重扫受染文件 ----------------
           * 溯源巡检与整扫快照轮同一把尺子（`candidateSetHits` / `changedNamesBetween`）：
           * 名录对称差哈希与文件候选集不相交 ⇒ 流出账可证不变，免扫；相交 ⇒ 重扫。
           * 判不了（候选未知 / 读盘失败）⇒ 该文件进显式 stale 面，不静默排整树重扫。 */
          const refsLiveStartedAt = Date.now();
          const removedPaths = new Set<string>();
          for (const path of base.files.keys()) {
            if (!result.index.files.has(path)) removedPaths.add(path);
          }
          const changedNames = changedNamesBetween(new Set(base.byName.keys()), new Set(result.index.byName.keys()));
          let changedHashes: ReadonlySet<number> | null = null;
          if (changedNames.size > 0) {
            const hs = new Set<number>();
            for (const name of changedNames) hs.add(candidateHash(name));
            changedHashes = hs;
          }
          const updatedPaths = new Set(updated.map((u) => u.path));
          const contaminated: string[] = [];
          if (changedHashes !== null) {
            for (const path of refsLive.refsByPath.keys()) {
              if (removedPaths.has(path) || updatedPaths.has(path)) continue;
              const hashes = refsLive.candidatesByPath.get(path);
              // 候选未知 = 判不了 ⇒ 保守重扫（扫完候选就补齐，与整扫巡检同口径）
              if (hashes === undefined || candidateSetHits(hashes, changedHashes)) contaminated.push(path);
            }
          }
          const hasName = (upper: string): boolean => result.index.byName.has(upper);
          const scanRefsOf = (path: string, body: string): RescanOutcome => {
            const candidates = new Set<string>();
            // 变量腿（dims）不进增量账：dimReferences 在增量索引上保持现状 undefined（dim 腿本批不动）
            const refs = scanFileNames(body, { hasName, collect: (upper) => void candidates.add(upper) });
            return { refs, candidates: candidateHashesFromTokens([...candidates].join('\n')) };
          };
          const rescanned = new Map<string, RescanOutcome>();
          const failures = new Map<string, ReadonlySet<string>>();
          // 变过的文件：文本已在手上（同一次读盘），直接扫——失败不可能（纯文本扫描），
          // 读/解析失败早在上面回退整扫了
          for (const update of updated) {
            rescanned.set(update.path, scanRefsOf(update.path, updatedTexts.get(update.path)!));
          }
          // 受染未变文件：重扫读盘（真语料实测改/名一个中等用量名字只牵动个位数文件）
          if (contaminated.length > 0) {
            try {
              const freshTexts = await io.readTexts(contaminated);
              for (let i = 0; i < contaminated.length; i++) {
                const path = contaminated[i]!;
                const tf = freshTexts[i];
                if (!tf) {
                  failures.set(path, changedNames); // 判不了：显式 stale，不静默排整树重扫
                  continue;
                }
                rescanned.set(path, scanRefsOf(path, tf.text));
              }
            } catch {
              // 整批读挂：全部判不了（显式 stale；索引本体仍是上一行的完好结果）
              for (const path of contaminated) failures.set(path, changedNames);
            }
          }
          bumpRefsVersion(refsLive);
          applyRefsLiveDelta(refsLive, result.index.files, rescanned, removedPaths);
          if (failures.size > 0) markRescanFailures(refsLive, failures);

          attachIncrementalReferenceViews(result.index);
          index = result.index;
          noteState(gen, 'settled', result.index.files.size, result.index.byName.size);
          ctx.log.info(
            `ERB index updated incrementally: +${result.added} ~${result.replaced} -${result.dropped} ` +
              `(skipped ${skipped}, ${Date.now() - startedAt}ms; refs live: rescanned ${rescanned.size}, ` +
              `${Date.now() - refsLiveStartedAt}ms, stale ${refsLive.dirtyNames.size})`,
          );
          ctx.bus.emit('kojo.functionChanged', {
            projectRoot: currentRoot,
            files: [...result.index.files.keys()],
          });
          return result.index;
        } catch (err: unknown) {
          ctx.log.error(
            `Incremental index update failed (${changedIn.length} changed / ${removedIn.length} removed); ` +
              `falling back to a full rebuild: ${String(err)}`,
          );
          return rebuildNow();
        }
      }

      /**
       * 给增量索引挂上 `references` / `dimReferences` 的读数口（MCP-PERF-S2 改造）。
       *
       * `references`：**活视图**（`refs-live 节`）——增量轮已当场重扫受染文件、局部重建了
       * 受影响名字的组，这里直接交 `refsViewOf`；判不了的名字随 `staleNames` 可见交出。
       * 为什么用 getter 而不是直接放字段：物化（bySymbol 对象图）仍走 PERF-7 的
       * "首次消费才建"，getter 是那个时机。
       *
       * `dimReferences`：**dim 腿本批不动**——保持现状 undefined，读一次排一次整扫
       * （既有修复通道；`#DIM` 对称差的巡检判据与函数腿不同源，本批不扩）。
       */
      function attachIncrementalReferenceViews(target: ErbIndex): void {
        (target as { version?: number }).version = refsLive.version;
        Object.defineProperty(target, 'references', {
          enumerable: true,
          configurable: true,
          get: () => refsViewOf(refsLive, target.files),
        });
        Object.defineProperty(target, 'dimReferences', {
          enumerable: true,
          configurable: true,
          get: () => {
            requestReferencesRepair();
            return undefined;
          },
        });
      }

      /** 排一次"为恢复变量引用（dim 腿）"的整扫（在途有空时才排；没有项目 / 已有整扫 ⇒ 交给它们） */
      function requestReferencesRepair(): void {
        if (!referencesRepairPending) return;
        if (inFlight !== null || !hasActiveSession()) return;
        referencesRepairPending = false;
        ctx.log.info('Dim-variable references unavailable after an incremental index update; scheduling a full rebuild');
        generation++;
        void startBuild(generation).catch((err: unknown) => {
          ctx.log.error(`Index rebuild for references failed: ${String(err)}`);
        });
      }

      /**
       * 读当前项目的治理记录进持有态（ERBDIAG-GOV U2）。
       * 读盘 / 清洗抛错一律回退空记录——治理数据丢了可以重设，不许炸启动（与会话
       * 记录清洗同一门风）。
       */
      async function loadGovernance(): Promise<void> {
        let record: GovernanceRecord;
        try {
          record = sanitizeGovernanceRecord(await storage.get<unknown>(GOVERNANCE_STORAGE_KEY));
        } catch {
          record = emptyGovernanceRecord();
        }
        governanceRecord = record;
        const proj = governanceProjectOf(record, pathKey(currentRoot));
        governancePolicy = policyOfRecord(proj);
        governanceBaseline = baselineOfRecord(proj);
      }

      /**
       * 持有态整份落盘：只写插件存储域这一条法定通道，不开放任意目标路径参数。
       * 写失败记 warn 不回滚内存态（本次会话治理判定照旧；下次启动重读盘）。
       */
      async function persistGovernance(): Promise<void> {
        const record: GovernanceRecord = {
          v: 1,
          projects: {
            ...governanceRecord.projects,
            [pathKey(currentRoot)]: {
              disabledCodes: [...governancePolicy.disabledCodes],
              disabledRules: [...governancePolicy.disabledRules],
              baseline: Object.fromEntries(governanceBaseline.entries),
              missingRequiredEnabled: governancePolicy.missingRequiredEnabled,
            },
          },
        };
        governanceRecord = record;
        await storage.set(GOVERNANCE_STORAGE_KEY, record);
      }

      const service: ErbParserService = {
        async parseFile(path: string): Promise<ErbFile> {
          const tf = await io.readText(path);
          return parseErbText(tf.text, path);
        },

        parseText: (text: string, path?: string) => parseErbText(text, path),

        scanControlFlow: (text: string) => scanControlFlow(text),

        // 结构体检（2026-10-13 UI 反馈 7）：与骨架扫描共用 scanner 的配对表与行过滤规则，
        // 纯文本入、纯数据出——编辑器去抖后经 ui.editor.decorator 调它，不读盘也不碰索引。
        // 2026-10-25 起还并上声明面两类（`#DIM` 硬规则 / `#FUNCTION` 收尾形态）；
        // 2026-10-26 A4 起多一枚**可选** `path`：是 `.ERH` 才加头文件形态一趟（判据在 `erh.ts`）。
        checkStructure: (text: string, path?: string) => checkStructure(text, path),

        // 走计算池的并行通道（无通道/失败自动内联）；消费方不需要知道 kind 与 worker
        scanControlFlowOffloaded: (text: string) =>
          compute.offload<ControlFlowStatement[]>(SCAN_FLOW_TASK, { text } satisfies ScanFlowPayload),

        buildIndex: (rootsToScan: string[]) => build(rootsToScan, generation, false, null),

        currentIndex: () => index,

        // 索引这一轮的可查事实（IDX-STATE，additive）：纯读、不读盘、不现算形状判据
        indexState: () => lastIndexState,

        /**
         * 跨轮保留的**解码后快照**（MEM 批的量测面，与 `kernel.io.debugCaches()` 同一性质）。
         *
         * 为什么要有：这份对象是热载路径上最大的一块常驻（插件靠它做增量合并），
         * 但它藏在闭包里，外面只能靠"索引总量 − byName"倒推。加一个纯读的口子之后，
         * `tools/mem-readings.mjs --snapshot-stats` 才能直接量出"元组 / 候选集 / refs
         * 各占多少"，不用猜（上一轮就是因为没有这个口子，消融里的
         * `snapshotForDebug?.()` 一直是 `undefined`，读数报成 −0 MB 的假结论）。
         * 只读：不触发懒还原、不读盘、不改任何状态。
         */
        snapshotForDebug: () => retainedSnapshot,

        /** 上面那份快照的**结构普查**（纯读；字段含义见 `snapshot.ts` 的 `SnapshotStats`） */
        snapshotStatsForDebug: () =>
          retainedSnapshot === null ? null : snapshotStats(retainedSnapshot.entries),

        async ensureIndex(): Promise<ErbIndex> {
          // 既有时刻活读一次：会话中途经对话框授权的落点根要在这里进索引，
          // 而不是等一条并不存在的"工作区根变更"事件（判据见 `./index-state`）。
          refreshScanRoots();
          if (index) return index;
          // 项目切换会立刻作废旧在途构建并替换 inFlight，因此共享 inFlight 是安全的
          if (inFlight) return inFlight;
          if (!hasActiveSession()) throw new Error('No project or session root is available; cannot build the ERB index');
          return startBuild(generation);
        },

        /**
         * 盘上改名后的索引重建（WS-02，契约 additive）：已有索引也重扫——旧路径不会
         * 自己消失，函数树会留幽灵行。代际自增作废在途构建，随后走**既有** `startBuild`
         * （快照复用 / 收尾广播 / 落盘全按原语义，不另造扫描循环）。
         * 扫描根恰好在同一刻变了 ⇒ `refreshScanRoots` 已起新一轮，直接跟它，不重复全树遍历。
         */
        rebuildIndex: rebuildNow,

        /**
         * 盘上**增量**更新（WS-05，契约 additive）：文件增删改名 / 保存后让平铺列表、
         * 函数树、Ctrl+T 立刻跟上，不必等 60s 整轮。
         *
         * 口径全在 {@link applyFileChangesImpl}：无索引 ⇒ null；根外 / 非方言 ⇒ 只数不报错；
         * 读 / 解析失败 ⇒ 回退既有整扫；成功 ⇒ 广播 `kojo.functionChanged`（既有事件）。
         */
        applyFileChanges: (input: { readonly changed: readonly string[]; readonly removed: readonly string[] }) =>
          applyFileChangesImpl(input),

        // 位置 → 符号（B0）：只读已构建的索引，不读盘；未构建 → undefined（不猜）
        functionAt: (path: string, line: number) => (index ? functionAt(index, path, line) : undefined),

        // 符号 → 引用点（H2）：只读 `index.references`，未构建 → 空数组。
        // MCP-PERF-S2：增量更新后反向引用是**活视图**（refs-live 节 当场重扫受染文件、
        // 局部重建受影响名字的组）——保存后立即可查，判不了的名字随 staleNames 可见。
        referencesTo: (name: string) => {
          if (index === null) return [];
          return referencesOf(index, name);
        },

        /* ---------------- 诊断治理（ERBDIAG-GOV U2：规则开关 + baseline） ----------------
           纯读内存态 / 经存储域落盘；不碰游戏目录、不开任意写路径。 */

        /** 治理读数：当前项目被关闭的码 / 规则名单 + 基线条目数 + 影子档放行态（面板治理面与命令面读这一份） */
        governanceSnapshot: () => ({
          disabledCodes: [...governancePolicy.disabledCodes],
          disabledRules: [...governancePolicy.disabledRules],
          baselineCount: governanceBaseline.entries.size,
          missingRequiredEnabled: governancePolicy.missingRequiredEnabled,
        }),

        /** 按码关闭 / 恢复一枚码；治理账码在纯函数层拒关，这里只做名单翻转 + 落盘 */
        async setDiagnosticCodeDisabled(code: string, disabled: boolean): Promise<void> {
          const upper = code.toUpperCase();
          const nextCodes = new Set(governancePolicy.disabledCodes);
          if (disabled) nextCodes.add(upper);
          else nextCodes.delete(upper);
          governancePolicy = {
            disabledCodes: nextCodes,
            disabledRules: governancePolicy.disabledRules,
            missingRequiredEnabled: governancePolicy.missingRequiredEnabled,
          };
          await persistGovernance();
          invalidateGovernanceDecorations();
        },

        /** 按规则关闭 / 恢复一整条规则；未登记的规则名直接忽略（不造第二份名单） */
        async setDiagnosticRuleDisabled(rule: string, disabled: boolean): Promise<void> {
          if (!DIAGNOSTIC_RULE_KEYS.includes(rule as DiagnosticRuleKey)) return;
          const nextRules = new Set(governancePolicy.disabledRules);
          const key = rule as DiagnosticRuleKey;
          if (disabled) nextRules.add(key);
          else nextRules.delete(key);
          governancePolicy = {
            disabledCodes: governancePolicy.disabledCodes,
            disabledRules: nextRules,
            missingRequiredEnabled: governancePolicy.missingRequiredEnabled,
          };
          await persistGovernance();
          invalidateGovernanceDecorations();
        },

        /**
         * 把给定的当前诊断冻结成基线（存量零红；传入条目由调用方从问题账汇总）。
         * 基线按键计数棘轮：之后只拦增长，收敛后由调用方重钉。
         */
        async freezeDiagnosticBaseline(problems: readonly BaselineProblem[]): Promise<void> {
          const baseline = buildBaselineFrom(problems);
          governanceRecord = upsertGovernanceRecord(governanceRecord, pathKey(currentRoot), { baseline });
          governanceBaseline = baselineOfRecord(governanceProjectOf(governanceRecord, pathKey(currentRoot)));
          await persistGovernance();
          invalidateGovernanceDecorations();
        },

        /** 清空当前项目基线（回到全部新红；开关名单不动） */
        async clearDiagnosticBaseline(): Promise<void> {
          governanceRecord = upsertGovernanceRecord(governanceRecord, pathKey(currentRoot), { baseline: {} });
          governanceBaseline = baselineOfRecord(governanceProjectOf(governanceRecord, pathKey(currentRoot)));
          await persistGovernance();
          invalidateGovernanceDecorations();
        },

        /**
         * 显式放行 / 收回影子档 `arity/missing-required`（U11）。
         * 默认关：这一档现有事实区分不开私有数组形参与真缺参，开启即承担整档假阳风险；
         * 落插件存储域按项目持久化，不写源文件。
         */
        async setMissingRequiredEnabled(enabled: boolean): Promise<void> {
          governancePolicy = {
            disabledCodes: governancePolicy.disabledCodes,
            disabledRules: governancePolicy.disabledRules,
            missingRequiredEnabled: enabled,
          };
          governanceRecord = upsertGovernanceRecord(governanceRecord, pathKey(currentRoot), {
            missingRequiredEnabled: enabled,
          });
          await persistGovernance();
          invalidateGovernanceDecorations();
        },
      };

      // 响应式：项目打开 → 自动构建（根 = 口上根 ∪ 只读基座库根 ∪ 工作区根，见 startBuild）；项目关闭 → 清空
      ctx.onDispose(
        ctx.bus.on('project.opened', (ev) => {
          const project: GameProject = ev.project;
          currentRoot = project.rootDir;
          // 基座库（整棵 ERB）必须进索引：否则 CALL 判据只认口上域，
          // 基础库函数会被整片误报「未定义的调用目标」。
          projectRoots = [...project.kojoPaths, ...(project.libraryPaths ?? [])];
          index = null;
          generation++;
          activeSignature = '';
          // 治理态（规则开关 + 基线）随项目根现取；读盘失败保守回退空记录（不阻塞索引）
          void loadGovernance().catch((err: unknown) =>
            ctx.log.warn(`Governance record load failed: ${String(err)}`),
          );
          ctx.log.info(`Project opened; indexing (project roots: ${projectRoots.length})…`);
          // 不阻塞事件（构建可能数秒）；结果通过 kojo.functionChanged 广播
          void startBuild(generation).catch((err: unknown) => {
            ctx.log.error(`Index build failed: ${String(err)}`);
          });
        }),
      );
      ctx.onDispose(
        ctx.bus.on('project.closed', () => {
          index = null;
          retainedSnapshot = null;
          projectRoots = [];
          currentRoot = '';
          activeSignature = '';
          // 治理态随项目一起退场：不关留下一个项目的开关名单 / 基线 / 影子档给下一个项目
          governancePolicy = {
            disabledCodes: new Set(),
            disabledRules: new Set(),
            missingRequiredEnabled: false,
          };
          governanceBaseline = baselineOfRecord(governanceProjectOf(emptyGovernanceRecord(), ''));
          governanceRecord = emptyGovernanceRecord();
          generation++;
          // 待增量处理的那批路径属于这个项目：一起丢掉（定时器也撤掉，别在关项目后读盘）
          clearPendingFileChanges();
          referencesRepairPending = false;
          // 复位事实面（IDX-STATE）：上一棵树的读数留着就是"这一轮还在扫上一轮的东西"
          lastSources = [];
          lastRootsWalked = 0;
          lastFilesScanned = 0;
          lastFunctions = 0;
          lastFailures = [];
          lastIndexState = idleIndexState();
        }),
      );
      // 插件卸载：去抖窗口里那批路径不该在卸载后落地（读盘 / 广播都属于本插件）；S16 待落盘快照同弃（崩溃同语义）
      ctx.onDispose(() => {
        dropColdGate(); // 冷启合并窗里那枚定时器：卸载后不许再去扫盘
        clearPendingFileChanges();
        snapshotSaver.dispose();
      });

      /* ---------------- 扫描根变更的"活读时刻"（IDX-ROOT，2026-10-19） ----------------

       为什么不新开一条"工作区根变更"事件：授权发生在**平台命令内**（目录对话框与"写进
       常驻可写根清单"绑成一个原子动作），JS 侧只追加写闸，压根没有可订阅的变更时刻；
       为一条内部判据去扩契约与总线，换来的是"发起方还得记得 emit"——第二份真相。
       于是改成在**既有时刻**活读比对签名（`refreshScanRoots`）：签名一致 ⇒ 一次同步数组
       读 + 字符串比较就返回，绝不为"没变更"付一次全树遍历。

       两个时刻各覆盖一条真实路径：
       - `file.changed`（内核监视器）：作者刚在新授权的落点里建/存了文件；
       - `editor.activeFileChanged`（宿主）：作者切到自己工作区那份口上文件——
         五条语言服务腿直接读 `index` 而**不**经 `ensureIndex()`，光靠那条兜不住这一步。

       WS-05 起 `file.changed` 还多一只手：**收集路径、去抖 300ms 后做增量更新**
      （`collectFileChange` → `flushFileChanges`）。根变更仍走上面那条同步签名比对——
      两条腿判的不是一件事：根变了必须整扫，文件变了只需重读那几份。
       */
      ctx.onDispose(
        ctx.bus.on('file.changed', (ev) => {
          refreshScanRoots();
          collectFileChange(ev);
        }),
      );
      // 失效波（MCP-PERF-S13）：一波 ⇒ 一次增量轮；无波内核不进这条，300ms 逐文件窗照旧。
      ctx.onDispose(
        ctx.bus.on('file.changedBatch', (ev) => {
          refreshScanRoots();
          for (const c of ev.changes) collectFileChange(c); // 同口收集：去重账/根外过滤/unlink 全同
          if (pendingTimer !== null) clearTimeout(pendingTimer);
          pendingTimer = null;
          void flushFileChanges();
        }),
      );
      ctx.onDispose(
        ctx.bus.on('editor.activeFileChanged', () => {
          refreshScanRoots();
        }),
      );

      ctx.provide('erb.parser', service);

      /* ---------------- 编辑器波浪线（2026-10-13 UI 反馈 7） ----------------

       为什么装饰器由**解析器插件自己**注册，而不是放进某个 UI 插件：
       判据与配对表同源才能不漂移（表在 `scanner.ts`），而 `ui.editor.decorator` 的契约是
       **纯函数**（文本进、行级装饰出，无 React、无 IO）——放这里既不引入新的跨插件依赖，
       也不把"哪些行算控制流语句"这件事外化成第二份知识。

       只管 ERB 方言全集（`isErbDialectPath` 同一条口径：正文 `.erb`/`.erm` + 声明 `.erh`）；
       `.kojo` 的语法诊断另有其人（糖线）。
       超大文件不降级、不跳过：判据是单遍线性扫描，实测读数见 IMPLEMENTATION-LOG 本批记录，
       真要限流也应该由宿主那侧的去抖/上限来做，不在这里悄悄少报。

       2026-10-16 装饰热路径批 —— 声明 `offloadKind`：全文体检是**纯数据进纯数据出**，
       于是宿主可以把它整条请出同步装饰轮、送进 worker（宿主主线程只装配）。适用性判据
       与成形逻辑都住在 `offload.ts` 的 `erbStructureDecorations` **一处**，`decorate()`
       （无通道时的就地回退）与任务实现共用它——两处各拼一份必然漂移。
       */
      ctx.slots.register('ui.editor.decorator', {
        id: 'erb-structure',
        title: 'ERB 结构错误波浪线',
        order: 20,
        offloadKind: STRUCTURE_DECORATIONS_TASK,
        decorate(file): LineDecoration[] {
          return erbStructureDecorations({ path: file.path, text: file.text });
        },
      });

      /* ---------------- 调用目标波浪线（T3，2026-10-16 语言服务批） ----------------

       同一枚槽的第二个贡献。判据（"CALL 直系族名字槽里的裸标识符在不在项目里"）只有
       `ErbIndex.byName` 说了算，而它是本包私产——放宿主或别的插件都得抄第二份口径
       （`references.ts` 的 `erbReferenceDecorations` 是单一真源，与反向索引共用同一条
       可见行遍历、同一张 CALL 族表、同一个记号字符集；漂移的表现是"引用面板说没有、
       波浪线却红"）。

       **两档一出口**（D04b，2026-11-07）：`erbCallTargetDecorations` 把同一条判据的
       两个档位合成一条流水——缺失的 `CALL` 目标是 `warning`（`erb.call-undefined`），
       缺失的 TRY 系可选钩子是 `info`（`erb.call-try-missing`，引擎照常运行的那一档）。
       两档靠同一趟扫描里的 `includeTry` 互斥，**同一行不会两条**（理由写在那个函数上）。
       合成放在判据模块而不是这里：语料闸量"作者看得见几条"必须量与上屏同一条链。

       **刻意不声明 `offloadKind`、同步主线程执行**：判据要读 `index`（项目态），搬进
       worker 就得复制索引——取舍与 `.kojo` 转译同款（项目态硬搬造假错）。扫描是单遍
       线性（实测装饰热路径量级见交付读数），与结构波浪线的"先例：纯函数 + offloadKind"
       不同之处只在数据来源，不在成本形状。

       fail-open：索引未建（未开项目 / 还在建）⇒ **一条不报**（两档同一条门）——"全红"
       比"没有提示"糟得多（错标比不标危险）；索引几秒后建好，波浪线随之而来。FORM 动态
       拼接 / CALLFORM 全族 / 字符串 / 注释 / `[SKIPSTART]` 区 / `$` 标签全部不报（判据层，
       见 `scanUndefinedCallTargets`），这里只补索引缺席这一态。
       */
      ctx.slots.register('ui.editor.decorator', {
        id: 'erb-reference',
        title: 'ERB 调用目标诊断（未定义 / 可选钩子缺失）',
        order: 21,
        decorate(file): LineDecoration[] {
          const idx = index;
          if (!idx) return []; // fail-open：索引未建零误报（warning / info 两档共用这道门）
          return erbCallTargetDecorations({ path: file.path, text: file.text }, (upper) => idx.byName.has(upper));
        },
      });

      /* ---------------- 实参个数 / 未定义名诊断（批次十 S19 接线） ----------------

       第三个装饰贡献。两个纯模块（`arity.ts` / `undefined-name.ts`）在此合并成一个出口：
       同一文件的两路产出统一去重与稳定排序（`collectErbSemanticDiagnostics`）。
       生产口径与真语料取舍写在那个函数上方的接线注里（实参只留「多给」且降为 warning；
       未定义名在批次十一收窄后默认启用）。

       规则抛错：helper 返回 `failedRules`，这里逐条写 warn 日志，同时 helper 已把
       `ERB_DIAGNOSTICS_RULE_FAILED` 诊断放进结果——作者在问题面板能看到"这一路本轮
       没算成"，不是静默少报（铁律四）。 */

      ctx.slots.register('ui.editor.decorator', {
        id: 'erb-semantics',
        title: 'ERB 实参与未定义名诊断',
        order: 22,
        decorate(file): LineDecoration[] {
          // 引擎保留名来自契约包（LAU-D2）：诊断规则零词表，这里只做透传。
          const result = collectErbSemanticDiagnostics({ path: file.path, text: file.text }, index, {
            undefinedNames: {
              builtinNames: ERB_ENGINE_RESERVED_IDENTIFIERS,
              engineStringNames: ERB_ENGINE_STRING_IDENTIFIERS,
              // 整项目扫描（`bulk`）不算 did-you-mean（R4a，2026-10-29）：那一行候选只服务
              // 人眼，面板行不渲染它，而 400 文件一轮里它占 17%。判据面（条数/位置/severity/
              // code）逐条不变——`maxSuggestions: 0` 只掐掉 `message` 尾巴那截"你是不是想写"。
              ...(file.bulk === true ? { maxSuggestions: 0 } : {}),
            },
            // 治理闸（U2）：项目级开关策略 + 基线快照；缺省空态与旧行为逐字同形
            governance: { policy: governancePolicy, baseline: governanceBaseline },
          });
          for (const failure of result.failedRules) {
            ctx.log.warn(`ERB diagnostic rule '${failure.rule}' failed for ${file.path}: ${failure.message}`);
          }
          return result.decorations;
        },
      });

      /* ---------------- 💡 一键补齐缺失的闭合语句（2026-10-13 反馈 7 的第二步） ----------------

       波浪线说"少一个 ENDIF"，但**补在哪一行**对新手是更难的一半：补在 `IF` 紧后面与补在
       函数末尾都编译得过，语义却完全不同。本动作给出体检器判定的那个保守位置（这一层确定
       没关的地方），落地走宿主既有的 `EditorTextEdit` 通道 = 一次可撤销的 model 编辑，
       **不碰磁盘**（保存仍由用户 Ctrl+S 决定）。

       门槛两条，都是"不确定就不给动作"：
       - 只对**能写**的路径供（`io.isWritable`）：游戏目录里的 ERB 默认只读，Monaco 的
         `executeEdits` 却照样能改缓冲区 ⇒ 不挡就会造出一个"只读文件被改脏"的怪状态。
         轴二解锁那一份也拿不到动作（插件看不见宿主的会话解锁态），这是刻意的保守。
       - 只对 `unclosed-open` 供：孤儿闭合 / 无主分支也可能是"我们把函数边界漏判了"，
         据一条不确定的推断去删用户写好的行不做（见 `structure-fix.ts` 头注）。
       */
      ctx.slots.register('ui.editor.codeAction', {
        id: 'erb-structure-fix',
        order: 30,
        provideActions: ({ path, text, line, diagnostics, scope }) => {
          if (!isDialect(path) || text.length === 0) return [];
          // 位置未知就不猜：本包的动作**天生按行**（波浪线在哪行，💡 就在哪行给），
          // 少了这个约束会把几十条动作灌进同一个菜单。
          // 唯一的例外是宿主的**整篇批量**请求（`scope:'document'`，E3）：那一次就是要
          // 把全篇每条唯一解都交出来，且点明了整篇的波浪线（`diagnostics` 逐条 code+行
          // 精确应答，与区间请求同一条口径，不近似）。
          if (line === undefined && scope !== 'document') return [];
          if (!io.isWritable(path)) return [];
          return buildStructureFixes(text, line, diagnostics).map((fix) => ({
            title: fix.title,
            kind: 'quickfix' as const,
            // B9：把这条动作消解的那条波浪线交出去（宿主挂进 Monaco 的
            // `CodeAction.diagnostics`）——作者在这条红线上按 `Ctrl+.` 才捞得到它，
            // 应用后 Monaco 还会把被修的那一段标出来
            diagnostics: [fix.diagnostic],
            edits: fix.edits,
            // 有 `edits` 时宿主不调 `run`；仍给以满足契约（并在无改写通道的宿主下无害退化）
            run: () => undefined,
          }));
        },
      });

      /* ---------------- 💡 忽略此条诊断（行尾 `; kojo:ignore` 指令；ERBDIAG-GOV U1） ----------------

       与结构修复同一门槛：只对能写的路径供；位置闸与 `scope:'document'` 例外口径一致。
       抑制清单随文件走——写进源文件自身的 ERB 注释，不落外部配置；动作幂等：
       指令已点名该码就不再出动作，多枚码合并进同一条（细则见 `suppress.ts` 头注）。
       治理账码（规则失败账 / 非法指令自身）不出忽略动作。 */
      ctx.slots.register('ui.editor.codeAction', {
        id: 'erb-suppress',
        order: 31,
        provideActions: ({ path, text, line, diagnostics, scope }) => {
          if (!isDialect(path) || text.length === 0) return [];
          if (line === undefined && scope !== 'document') return [];
          if (!io.isWritable(path)) return [];
          return buildSuppressActions(text, diagnostics ?? [], line).map((action) => ({
            title: action.title,
            kind: 'quickfix' as const,
            diagnostics: [action.diagnostic],
            edits: action.edits,
            run: () => undefined,
          }));
        },
      });

      /* ---------------- 💡 提取到新函数（ERBDIAG-REFAC 卡 ①；重构族，不产诊断） ----------------

       选中若干行 → 计划把选区替换成对新函数的调用，并在文末追加 `@NEW_FUNC(形参…)`
       函数体。纯计划器见 `extract-function.ts` 头注（fail-open 拒绝清单 / 可逆 / 预览=落地）。
       - 只对**非空选区**的区间请求供；`scope:'document'` 批量口径下不答（重构按选区走）；
       - 只对能写的路径供（与上面两条 quickfix 同一道只读闸）；
       - 计划被拒绝（跨边界 / 含声明 / 块未闭合 / 自由变量搬不动 …）⇒ 本次不出动作，不留痕；
       - 动作不带 `diagnostics`：它是编辑动作，不复用诊断码体系。 */
      ctx.slots.register('ui.editor.codeAction', {
        id: 'erb-extract-function',
        order: 32,
        provideActions: ({ path, text, selection, scope }) => {
          if (!isDialect(path) || text.length === 0) return [];
          if (scope === 'document') return [];
          if (!selection || selection.startLine < 1 || selection.endLine < selection.startLine) return [];
          if (!io.isWritable(path)) return [];
          const plan = planExtractFunction(text, selection);
          if (!plan.ok) return [];
          return [
            {
              title: plan.title,
              kind: 'refactor' as const,
              edits: plan.edits,
              run: () => undefined,
            },
          ];
        },
      });

      /* ---------------- 💡 语义诊断快修（ERBDIAG-REFAC 卡 ② · U13） ----------------

       给 FMT / FLOW 两栏里证明得了安全的码位配 quickfix：尾部多余实参（EXTRA）、
       零读局部 `#DIM`（UNUSED_LOCAL_DIM）。纯计划器见 `structure-fix.ts` 末尾
       「语义诊断快修」节头注——其余六枚码位为什么不可机械修，逐条写在那张处置表里。
       - 只对能写的路径供；位置闸与 scope:'document' 例外口径与上面两条 quickfix 一致；
       - 按 code+行精确应答宿主点明的波浪线；抑制指令已在源头过滤，被抑制的诊断进不来；
       - 每条动作改完复检同码归零（计划器内 recheckZero 兜底 + 测试闭环钉死）。 */
      ctx.slots.register('ui.editor.codeAction', {
        id: 'erb-semantic-fix',
        order: 33,
        provideActions: ({ path, text, line, diagnostics, scope }) => {
          if (!isDialect(path) || text.length === 0) return [];
          if (line === undefined && scope !== 'document') return [];
          if (!io.isWritable(path)) return [];
          return buildSemanticFixes(text, line, diagnostics ?? [], path).map((fix) => ({
            title: fix.title,
            kind: 'quickfix' as const,
            diagnostics: [fix.diagnostic],
            edits: fix.edits,
            run: () => undefined,
          }));
        },
      });

      /* ---------------- 转到定义（2026-10-15 语言服务批；2026-10-30 本地名字腿归位） ----------------

       为什么由解析器插件自己应答：函数腿的判据（"光标处那个名字是不是本项目的一个函数"）
       只有 `ErbIndex.byName` 说了算；标签腿的判据（跨函数隔离 / `[SKIPSTART]` 屏蔽 /
       跳转槽字形）只有本包的 `labelScopeAt` 说了算。放进任何别的插件都得先拿到索引或解析器，
       等于把同一份判据抄第二遍、并在项目开闭时机上与解析器赛跑。

       2026-10-30：`#DIM` 声明名与 `$` 标签名的定义并入本贡献（两条本地腿都住本插件；
       不留在语言面库是因为静态引用会把整包拖上首屏）。返回序 = 标签 → 声明 → 函数索引。

       三态返回（见契约 `EditorLanguageServiceContribution`）：非 ERB 方言 → `undefined`；
       认这个文件但此处没有可跳的名字 → 空数组（**不猜**，作者会看到"没有定义"）。
       */
      ctx.slots.register('ui.editor.languageService', {
        id: 'erb-definition',
        order: 20,
        provide: (request) => provideErbDefinition(request, index),
      });

      /* ---------------- 文档大纲（B3，2026-10-15 编辑器特性批） ----------------

       同一枚槽、同一个判别式联合的第二个成员（这正是单槽设计的意图：宿主与既有
       贡献方零改动）。与 `erb-definition` 分枚注册而不是塞进同一个 `provide`：
       两者**数据来源不同**（定义查项目索引、大纲解析当前缓冲区），混在一枚里
       会让"索引未建 ⇒ 大纲也没了"这种假联动发生——大纲不该依赖项目开闭。

       不按 `lineCount` 降级：判据是单遍线性扫描，与波浪线装饰器同一条口径
       （见上方 decorator 的注册注）；吸顶用的就是它，大文件那档由宿主的选项分级
       决定开不开，不由贡献方悄悄少报。
       */
      ctx.slots.register('ui.editor.languageService', {
        id: 'erb-symbols',
        order: 20,
        provide: (request) => {
          if (request.kind !== 'documentSymbol') return undefined;
          if (!isDialect(request.path)) return undefined;
          if (request.text.length === 0) return { kind: 'documentSymbol', symbols: [] };
          return { kind: 'documentSymbol', symbols: erbDocumentSymbols(parseErbText(request.text, request.path)) };
        },
      });

      /* ---------------- 折叠范围（D3，2026-10-15 折叠/面包屑批） ----------------

       同一枚槽的第三个判别成员。ERB 原文普遍不缩进，Monaco 默认的缩进折叠在其上几乎无效，
       折叠层级只能由块结构算——数据源就是 `parseErbText` + `scanControlFlow` 两条既有
       单遍纯函数（配对表单一真源在 scanner，见 `folding.ts` 头注），不新开第三份扫描。
       与大纲同款**不按 lineCount 降级**：两遍线性扫描与波浪线同量级，实测见交付读数。
       */
      ctx.slots.register('ui.editor.languageService', {
        id: 'erb-folding',
        order: 20,
        provide: (request) => {
          if (request.kind !== 'foldingRange') return undefined;
          if (!isDialect(request.path)) return undefined;
          return { kind: 'foldingRange', ranges: erbFoldingRanges(request.text) };
        },
      });

      /* ---------------- 工作区符号（D2，2026-10-15 工作区符号批） ----------------

       同一枚槽的第四个判别成员。判据只有一个：`ErbIndex.byName`（归一化名 → 定义列表），
       而它是本包的私产——放宿主就得让宿主认识 ERB 的名字口径（破"壳层零业务知识"），
       放别的插件就得把索引再抄一份。查询/排序/预算的实现见 `./workspace-symbols.ts`
       （纯函数，逐条断言在 `tests/workspace-symbols.test.ts`）。

       索引缺席（未开项目 / 未建好）→ `undefined`：本包**不答**这个查询，而不是答"没有"。
       区分点在于"项目里真的没有这个名字"与"我根本还没有名录"是两件事，宿主据
       `stats.indexing / stats.indexError` 把后者**说给作者听**（铁律 4 不静默）。
       */
      ctx.slots.register('ui.editor.languageService', {
        id: 'erb-workspace-symbols',
        order: 20,
        provide: (request) => {
          if (request.kind !== 'workspaceSymbol') return undefined;
          const idx = index;
          if (!idx) return undefined;
          const hit = workspaceSymbolsInIndex(idx, request.query, request.limit);
          return { kind: 'workspaceSymbol', symbols: hit.symbols, totalMatched: hit.totalMatched };
        },
      });

      /* ---------------- 行上内联注解（B8，2026-10-16 行内注解批） ----------------

       同一枚槽的第五个判别成员（additive：往联合末尾追加，宿主与既有贡献方零改动）。
       判据与口径全在 `./symbols.ts` 的「行上内联注解」段（原 `./usage-lens.ts`，为守 199
       文件闸并入）的纯函数里，这里只做接线；为什么由本包应答
       而不是放进某个 UI 插件，理由与 `erb-definition` / `erb-workspace-symbols` 完全一致：
       两件事实（缓冲区里的定义、某名的反向引用表）都是本包私产，抄到别处就是抄第二份口径。

       索引缺席（未开项目 / 还没建好）⇒ `undefined` = **本包不答**，而不是答「没有引用」
       （与 `erb-workspace-symbols` 同一区分：真没有 ≠ 我根本还没有名录，铁律 4 不静默）。
       非方言文件（`.kojo` 的行号属派生文本，本批不参与）同样 `undefined`。
       体量/条数/密度三道降级**不归这里**，一律在宿主（`app/src/monaco/kojo-code-lens.ts`）。
       */
      ctx.slots.register('ui.editor.languageService', {
        id: 'erb-usage-lens',
        order: 20,
        provide: (request) => {
          if (request.kind !== 'codeLens') return undefined;
          if (!isDialect(request.path)) return undefined;
          const idx = index;
          if (!idx) return undefined;
          const parsed = parseErbText(request.text, request.path);
          const lenses = [
            ...usageLenses(parsed.functions, {
              definitionsOf: (normalizedName) => idx.byName.countOf(normalizedName),
              referencesOf: (name) => referencesOf(idx, name),
            }),
            // $ 标签行上注解（T12，2026-10-16 erb-deep 批）：引用判据 = 同函数内 JUMP 系
            // 裸名（`JUMP_FAMILY` 单源，与标签转定义同源），与函数注解同一呈现面、同一宿主
            // 预算；标签是缓冲区事实（`parseErbText` 的 `labels`），项目索引零参与。
            ...labelLenses(parsed, request.text),
          ].sort((a, b) => a.line - b.line);
          return { kind: 'codeLens', lenses };
        },
      });

      /* ---------------- 查找引用（R2，2026-10-16 语言服务批；LAU-4 引用腿 2026-10-31） ----------------

       同一枚槽的第七个判别成员（additive：往联合末尾追加，宿主与既有贡献方零改动）。
       判据与 rename 完全同源——`referencesOf`（反向索引）+ `symbolTokenAt`（光标 →
       名字），单一真源都在本包（`references.ts`），宿主只做 Monaco 协议翻译。

       LAU-4（2026-10-31）：原先住在宿主 `monaco/find-references.ts` 的两条**缓冲区本地腿**
       （`$` 标签作用域 / `#DIM` 声明名）整块搬进本包（判据 `symbols.ts` 的 `erbReferencesAt`），
       宿主那枚 provider 从此只剩「model / 位置 → 请求」「契约 → Monaco 形状」与落点通道。
       三腿合一的优先序与去重单源 `mergeNavigationLegs`（与 F12 转到定义同一条裁决）。

       三态：非方言文件 ⇒ `undefined`；方言文件里索引缺席**且**本地两腿也没有可证明的出现 ⇒
       `undefined`（= 本包不答，"真没有引用"与"我根本还没有名录"是两件事，铁律 4）；其余
       一律作答（本地两腿是缓冲区事实，不该因名录未建而消失）。
       记号不在索引里（变量 / 标签 / 散文）⇒ 本地两腿各自按自己的入口判，都没有 ⇒ 空数组
       （**不猜**，作者看到"没有引用"）。
       跨文件：反向索引本就是项目级；请求里的 `projectFiles` 快照本包**不读**（判据不碰宿主
       状态，缺省只看当前文件 + 既有索引），传入与否结果逐字相同。
       */
      ctx.slots.register('ui.editor.languageService', {
        id: 'erb-references',
        order: 20,
        provide: (request) => {
          if (request.kind !== 'references') return undefined;
          if (!isDialect(request.path)) return undefined;
          const locations = erbReferencesAt(
            index,
            request.text,
            request.path,
            request.line,
            request.column,
          );
          if (index === null && locations.length === 0) return undefined;
          return { kind: 'references', locations };
        },
      });

      /* ---------------- 结构化着色（B6，2026-10-16） ----------------

       同一枚槽的**第六个**判别成员。判据为什么必须住在解析器：这条能力给的是
       "这个名字在这里是定义、形参槽还是引用"，答案是 `parseErbText`（缓冲区结构）与
       `scanFileRefs` + `byName`（名录）算出来的——放到宿主就得让宿主认识 `@` 与 `CALL`，
       放到别的插件就得把这两把尺子各抄一份（漂移的表现是"引用面板说有引用、
       着色却不亮"）。引用那条腿**逐字复用** `scanFileRefs`，与查找引用/重命名同判据。

       索引缺席时**仍应答**（只交声明那部分）：`@` 定义与 `#DIM` 声明本就是缓冲区事实，
       与项目开闭无关；返回 `undefined` 等于谎称"这文件不归我管"。

       R3（2026-10-28）：宿主给的**变更行窗口**原样下传——本包的窗口路径与整篇路径
       逐条等价（`semantic-tokens-window.test.ts` 对拍全部窗口），少掉的是窗口外那
       两遍扫描。不传 = 整篇，与旧行为逐字节相同。
       */
      ctx.slots.register('ui.editor.languageService', {
        id: 'erb-semantic-tokens',
        order: 20,
        provide: (request) => {
          if (request.kind !== 'semanticToken') return undefined;
          if (!isDialect(request.path)) return undefined;
          const window =
            request.range === undefined
              ? undefined
              : {
                  from: request.range.startLineNumber,
                  to: request.range.endLineNumber,
                  ...(request.range.startOffset === undefined ? {} : { fromOffset: request.range.startOffset }),
                };
          return { kind: 'semanticToken', spans: erbSemanticTokens(request.text, index, window) };
        },
      });

      /* ---------------- 实参位行内提示（LS-R6，2026-10-16 语言服务批） ----------------

       同一枚槽的第七个判别成员。判据为什么必须住在本包：提示说什么（第 j 个实参 =
       第 j 个声明槽，槽名来自被调方 `@` 头）全是 `ErbIndex` 的私产——放宿主就得让宿主
       认识形参表，放别的插件就得把索引再抄一份（与 erb-definition / erb-workspace-symbols
       同一条理由）。说什么 / 不说什么的可证明边界与性能纪律见 `./inlay-hints.ts` 头注。

       索引缺席（未开项目 / 还没建好）⇒ `undefined` = 本包不答（与 workspace-symbols
       同一区分：真没有提示 ≠ 我还没有名录）；非方言文件同样 `undefined`。
       宿主侧的体量降级与 Monaco 形状翻译见 `app/src/monaco/kojo-inlay-hints.ts`。
       */
      ctx.slots.register('ui.editor.languageService', {
        id: 'erb-inlay-hints',
        order: 20,
        provide: (request) => {
          if (request.kind !== 'inlayHint') return undefined;
          if (!isDialect(request.path)) return undefined;
          const idx = index;
          if (!idx) return undefined;
          // R1（2026-10-28）：宿主给的行窗口原样下传——供方只判这一段，判据一字不动
          // （跨行的 `[SKIPSTART]` 屏蔽状态由 `visibleCodeLines` 从第 1 行算进来）。
          // 宿主有心跳开销更低的一条路：连带行首偏移一起给（`startOffset`），供方就不用
          // 逐行数换行走过去——52,601 行文件上那是 2.2 ms 的差别。给了但校验不过
          // （不是行首）时 `visibleCodeLines` 自己退回走位，这里不做判断。
          const window =
            request.range === undefined
              ? undefined
              : {
                  from: request.range.startLineNumber,
                  to: request.range.endLineNumber,
                  ...(request.range.startOffset === undefined ? {} : { fromOffset: request.range.startOffset }),
                };
          return {
            kind: 'inlayHint',
            hints: callArgumentHints(request.text, (name) => inlaySlotsOf(idx, name), window),
          };
        },
      });

      /* ---------------- LAU-4 改名腿（2026-10-30）：改名求值 / 改名 ----------------

       这一批把宿主 `monaco/erb-rename.ts` 里的**判据**整块搬进来，宿主只剩「model / 位置 →
       请求」「契约 → Monaco 形状」与落盘通道（写允许域 / 写前备份 / 双通道送达）。

       - `renameTarget` / `rename`：词法取词 + 标签作用域 + 反向索引 + 全或无（判据在
         \`./symbols.ts\`；跨语言证据由宿主当数据递进来，本包不 IO、不跨插件问）。

       `order` 都是 20（与其余 `erb-*` 一致）：槽按注册序问，同 kind 只有本包一家认 ERB。
       */
      ctx.slots.register('ui.editor.languageService', {
        id: 'erb-renameTarget',
        order: 20,
        provide: (request) => {
          if (request.kind !== 'renameTarget') return undefined;
          return provideRenameTarget(index, request, isDialect);
        },
      });
      ctx.slots.register('ui.editor.languageService', {
        id: 'erb-rename',
        order: 20,
        provide: (request) => {
          if (request.kind !== 'rename') return undefined;
          return planErbRename(
            index,
            request.path,
            request.text,
            request.line,
            request.column,
            request.newName,
            request.related,
          );
        },
      });

      /* ---------------- LAU-4 补全腿第二批（2026-10-31）：补全 ----------------

       这一批把宿主 `monaco/erb-completion*.ts` 里的**语言判据**（九态位置门 v2、名字槽 /
       标签位 / 变量段 / 位坑 / 成员位、门→source 白名单）整块搬进 `./completion.ts`，
       宿主只剩「model / 位置 → 请求」与「契约 → Monaco 形状」翻译。

       为什么判据必须住本插件（而不是语言面库 `@kojo/erb-lang`）：槽的供方是本插件，而插件
       静态引库会把 2.0 补全词表链拽上开机图（实测 199 ⇒ 208 文件、+113 KB），直接撞碎
       ps10 的文件闸；住宿主则是"宿主认识 ERB"，与本批的反面。

       第二批先应答四个 facet（snippet / labels / families / declared）；**第三批（2026-10-31
       收官）把其余七路一并搬进**：指令词 / 变量名 / 项目函数 / 系统函数 / 位号 / 成员 / 文档词。
       从此 ERB 补全的候选**只有这一个产地**，宿主 `monaco/erb-completion.ts` 只剩
       「收集事实 → 组请求 → 调槽 → 契约项 → Monaco 条目」。

       事实怎么进来：插件读不到 adapter 槽、项目索引与设置，故这些**事实**由宿主经请求的
       `facts`（`EditorCompletionFacts`：变量 schema / 字典 / 调用协议 / 行首指令名 /
       系统函数别名 / 文档词开关 / `#DIM` 名 / 标签名 / 项目函数名）递进来。缺一份 ⇒ 依赖
       它的那一路零候选（不猜、不抛），其余路照常出货——与"表缺席 ⇒ 该路空"的旧口径逐字相同。
       */
      ctx.slots.register('ui.editor.languageService', {
        id: 'erb-completion',
        order: 20,
        provide: (request) => provideErbCompletion(request),
      });

      /* ---------------- LAU-4 调用层级腿（2026-10-31）：调用层级 ----------------

       这一批把宿主 `monaco/erb-call-hierarchy.ts` 的**判据**整块搬进来（三条腿见
       `symbols.ts` 的调用层级段头）：宿主只剩面板渲染、请求组装（model / 项目身份）
       与契约→面板形状。判据不能住宿主——"什么算一次 CALL 引用"的单源是 `references.ts`
       的 `ErbReference.kind`，"这一行属于哪个函数"的单源是 `enclosingAt(...,'innermost')`，
       两把尺子都在本包；宿主那侧留一份就是两份答案。

       `order` 20（与其余 `erb-*` 一致）：同 kind 只有本包一家认 ERB。 */
      ctx.slots.register('ui.editor.languageService', {
        id: 'erb-call-hierarchy',
        order: 20,
        provide: (request) => provideErbCallHierarchy(request, index),
      });

      /* ---------------- LAU-4 悬停腿（ERB-PARITY G1，2026-10-31）：悬停 ----------------

       这一批把宿主 `monaco/kojo-hover.ts` 的**六路内容判据**（变量中文名 / 系统函数反向 /
       指令编号 / 位号 / 函数索引 / `#DIM` / 原生标记）与 `kojo-hover-marks.ts` 整块搬进
       `./completion.ts`；宿主那侧只剩「model / 位置 → 请求」「契约 → Monaco `Hover`」与注册。

       为什么判据必须住本插件：`ErbIndex`（函数 / `#DIM` / 位表上下文）与位槽判据都是本包私产；
       宿主那侧留一份就是两份答案，而槽腿的供方又读不到宿主。

       三态（见契约 `EditorLanguageServiceContribution`）：非 ERB 方言 ⇒ `undefined`（弃权，
       `.kojo` / `.kojo1` 由各自的腿接手）；ERB 但六路都没有事实 ⇒ 同样 `undefined`
       （不弹浮层；**不交空串**——空串＝作答，会把下一家顶掉）。

       adapter 三张表按 `request.project.adapterId` 现取（`game.adapter` 槽；缺席只让
       变量 / 系统函数 / 位号三路退化）。`order` 20：与其余 `erb-*` 一致，同 kind 只有本包认 ERB。 */
      ctx.slots.register('ui.editor.languageService', {
        id: 'erb-hover',
        order: 20,
        provide: (request) =>
          request.kind === 'hover'
            ? provideErbHover(request, {
                index: () => index,
                adapterTables: () => adapterTablesOf(request.project?.adapterId),
              })
            : undefined,
      });
    },
  };
}
