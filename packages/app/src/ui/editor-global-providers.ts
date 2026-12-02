/**
 * EditorPane 的全局 Monaco provider 接线层（SPLIT-1「只注册一份」那一半）。
 *
 * 分工：登记簿与跨实例反查在 `editor-pane-registry.ts`；本模块只做**一次性接线**——把
 * `ui.editor.*` / `game.adapter` 槽位的贡献翻译给 Monaco（宿主零游戏知识），外加两份只能全局
 * 一份的模块级资源：适配器表 `editorTables`（悬停 ZH-F2 + 两条补全 seam + 签名 + Monarch 词表
 * 共用，**单一数据源**）与 Monarch directive 词表的实例引用计数。
 *
 * 三道门不许改：注册恰好一次（`globalsInstalled`；半途抛错则**全有或全无**地撤回这一位，
 * 拆掉已登记的每一枚并把错误外抛，绝不留"flag 已置但 provider 缺一整批"的永久静默）、
 * kernel 来源随最新实例刷新、最后一个实例退场才整体拆毁（`disposeGlobalProviders`；调用它的
 * 先后顺序由 EditorPane 的卸载路径钉死）。
 *
 * `applyTextEdits`（💡 行级改写落地的唯一通道）也定义在这里并由 EditorPane 的「一键修复」
 * import：一条腿一个定义，不另写第二套编辑应用机制（降序 + 夹取 + 单次 `executeEdits`）。
 *
 * 依赖单向：EditorPane → 本模块 → 登记簿。本模块不 import React，也不 import EditorPane。
 */
import type * as Monaco from '../monaco/entry';
import type { Kernel } from '@kojo/kernel';
// 2.0 语言层的 adapter **只是类型**（`GlobalProviderOptions.kojo2Adapter` 的形状）：
// 具体实例由宿主组合根注入，本文件既不 import 任何 adapter 包，也不认识任何游戏名词。
import type { GameAdapter as Kojo2GameAdapter } from '@kojo/kojo-core';
import { activeGameAdapter, errorText, KOJO_LEGACY_SOURCE_EXTENSION, KOJO_SOURCE_EXTENSION, pathKey } from '@kojo/plugin-api';
import { registerKojo2AdapterSource, kojo2AdapterNow } from '@kojo/kojo-lang/adapter-source';
import {
  registerKojo2SurfaceSource,
  type Kojo2DiagnosticSurface,
} from '@kojo/kojo-lang/diagnostics';
import type {
  EditorCodeAction,
  EditorDocumentSymbol,
  EditorFoldingRange,
  EditorInlayHint,
  EditorLineWindow,
  EditorCodeLens,
  EditorSymbolLocation,
  EditorTextEdit,
  ErbFile,
  ErbIndex,
  ErbParserService,
  GameAdapter,
  GameProject,
  LineDecoration,
  MonacoLanguageContribution,
} from '@kojo/plugin-api';
import * as monaco from '../monaco/entry';
import { makeLookup } from '@kojo/kojo-vocab/engine';
import { ERB_DIRECTIVES, ERB_LANGUAGE_ID, mergeDirectiveWords, setErbDirectiveWords } from '../monaco/erb-language';
import { descriptorForLanguageId, languageDescriptors } from '../monaco/language-registry';
import { disposeInjectionClients, resetInjectionState } from '../monaco/tree-sitter/injection';
import { closeStructurePool } from '../monaco/tree-sitter/structure-pool';
import { installHover, type CarrierShellHint, type HoverTables } from '../monaco/kojo-hover';
import { installErbPreprocDim } from '../monaco/erb-preproc-dim';
import {
  PROVIDED_CODE_ACTION_KINDS,
  actionDiagnostics,
  collectCodeActions,
  markersToDecorations,
} from '../monaco/kojo-code-action';
import {
  collectCodeLenses,
  installCodeLensProvider,
  withinCodeLensBudget,
} from '../monaco/kojo-code-lens';
import { collectDefinitionLocations, installDefinitionProvider, type DefinitionLocation } from '../monaco/kojo-definition';
import { surfaceMapNowOf } from '../adapter-manifest';
import { derivedLegSurfaceOf, localLegPointOf, surfaceRequestPointOf } from '../monaco/erb-dim-navigation';
import { createPeekLeases, type PeekLeases } from './peek-leases';
import { editorModelPool } from './editor-model-pool-instance';
import {
  collectInlayHints,
  inlayHintsAffordable,
  inlayHintsWindowed,
  installInlayHintsProvider,
} from '../monaco/kojo-inlay-hints';
import { revealLocationOf } from '../monaco/reveal-position';
// 大文档档位线的**单一真源**（本模块只引用、不再抄数字，同 codeLens / 着色 / 面包屑各批）
import { FOLDING_MAX_RANGES, HUGE_FILE_LINES, foldingEnabledForLineCount } from './editor-options';
import {
  dialectForLanguage,
  installDocumentFormatter,
  installRangeFormatter as installKojoRangeFormatter,
  type FormatRequest,
} from '../monaco/kojo-format';
import { installErbOnTypeFormatter, type RangeFormatHandlers } from '../monaco/kojo-format-range';
// FMT-TOAST：格式化让路的一次性台账（去重 + 文案都住 `ui/format-notice-ledger.ts`，
// 本模块只做"把出口接上"这一件事；上屏由 `EditorPane.tsx` 订阅根通知中心完成）
import { reportFormatDegradation } from './format-notice-ledger';
// W8 XLANG-RENAME 的宿主侧：闭文件落盘的唯一通道（`ClosedFileIo`）与跨语言腿的取数
// （枚举 + 读文 + 问槽，判读零宿主知识；根口径与检索面板同源）
import { type ClosedFileIo } from './reference-utils';
// KW-12 改动清单（重命名预览 + 落地读数 + 不可写为什么）：文案与订阅都住
// `ui/rename-preview.ts`，装配层只递数据 + 一枚区域读数（判定仍是内核 io 那一把尺子）。
import { reportRenameLanded, reportRenamePreview, unwritableReasonOf } from './rename-preview';
import { fileWritableArea } from './file-area';
import { kojoReferencesViaSlot, listKojoSourceTexts } from './kojo-source-scan';
import { setReferenceTally } from './reference-tally-store';
import { collectDocumentSymbols, installDocumentSymbolProvider } from '../monaco/kojo-symbols';
import { setJumpProbe } from './jump-to-state';
import { documentRequestFields } from './language-service-request';
// 跨文件定义的第二段要项目文件快照：取法与引用 / 改名**同一条腿**（`projectFilesSnapshotOf`
// 的 400 份 / 8 MiB 上限不另抄一份）。
import {
  collectRename,
  collectRenameTarget,
  projectFilesSnapshotOf,
  type Kojo2ProjectFilesSnapshot,
} from '../monaco/kojo-language-service-legs';
import { collectFoldingRanges, installFoldingRangeProvider } from '../monaco/kojo-folding';
// P2-14：quick fix 预览层（纯逻辑）——落地前先出 diff 预览，确认才应用
import {
  QUICK_FIX_PREVIEW_OVERLAY_ID,
  previewTextFor,
  pushPreview,
  quickFixPreviewTitle,
  resetQuickFixPreviews,
  takePreview,
} from './quick-fix-preview';
// P2-14：格式化规则开关（设置页真源；resolve 组请求时现读，与保存链路同一现读纪律）
import { loadFormatRulesPref } from './format-pref';
import {
  collectSemanticTokenSpans,
  installSemanticTokensProvider,
  shouldComputeSemanticTokens,
} from '../monaco/kojo-semantic-tokens';
// K2 batch-3：Kojo 2.0 的语义着色 provider（tree-sitter 增量解 → capture → 5 元组）。
// 本模块静态引它只拉起 `kojo2-runtime` 的**类型与单例壳**，两枚 wasm 与 highlights 查询
// 仍只在运行时的默认装载器里动态 import（`kojo2-assets.ts` 不进主线程静态图）。
// B3 语义收口（2026-10-30）：着色改走共享收口 + 插件供方，本模块只装**预取器**（不注册 provider）；
// 捕获快照在请求构造时随 `captures` 递下去（见下面的 `readSemanticTokenSpans` 段）。
import {
  installKojo2SemanticCaptures,
  kojo2SemanticCapturesFor,
  prefetchKojo2SemanticCaptures,
} from '../monaco/kojo2-semantic';
// SDK B4：Monaco 语言面的**取数缝**。宿主组合根把"从槽里读语言面"登记进
// `monaco/monaco-language-surface.ts`（范式同 `@kojo/kojo-lang/adapter-source`：包与插件都
// 看不见 kernel，只能由持有者交一枚 getter），再把晚激活的供方补落到 Monaco——
// descriptor 认领语言时插件未必已就位，那一腿只可能留下"有语言没着色"的退化。
import {
  applyAllMonacoLanguageSurfaces,
  registerMonacoLanguageSurfaceSource,
  unregisterMonacoLanguageSurfaceSource,
} from '../monaco/monaco-language-surface';
// K2 batch-4 → SDK-B5b 车 1（2026-10-31）：2.0 的补全 / 悬停**只经通用槽腿工厂**装配
// （`monaco/slot-service-providers.ts`：`kind` → 注册 API / 请求构造 / 契约 → Monaco 形状的
// 一张表，按 descriptor 的 `slotServices` 铺开）。本文件不再认识具体腿名，也不再传注入面。
import {
  SLOT_SERVICE_WRITE_LEGS,
  installSlotServiceLegs,
  installSlotServiceProviders,
  type ReferenceAsk,
  type SlotServiceHost,
} from '../monaco/slot-service-providers';
// SDK-B5b 车 5（2026-10-31）：一键迁移 code action 的注册与翻译也并进上面那张槽腿表
// （`legOf('codeAction', …)`）——旧安装器 `monaco/kojo2-code-actions.ts` 随批删除。
// **门控仍留在宿主**：它是写面，装配点在切流开关块里按 `SLOT_SERVICE_WRITE_LEGS` 单独装；
// 工厂自己不读开关（K2-SURFACE-DEFAULT 的只读语言面照旧无条件装配）。
// K2 batch-6：折叠区间（worker `folds`）与回车缩进（on-type，`\n` 触发）。
// 折叠只多一条**动态** import（worker 客户端仍在第一次真折叠时才装载），缩进是纯判据 + 一枚 provider。
// B3h（2026-10-30）：折叠的原生 provider 已清零——注册走 `kojo-folding.ts` 的共享收口
// （kojo2 由 descriptor 的 `slotServices: ['foldingRange']` 点名），worker 事实由本模块的
// **预取器**在打开 / 改动时算进缓存，请求构造时取快照（槽内不 await）。
import { installKojo2FoldsCache, kojo2FoldsSnapshotFor, prefetchKojo2Folds } from '../monaco/kojo2-folding';
import { installKojo2IndentOnTypeProvider } from '../monaco/kojo2-indent';
// 注：2.0 的**大纲**注册在 B2 批已删除（改由 `installDocumentSymbolProvider` 的槽腿承担，
// 供方 = 插件 `@kojo/plugin-kojo-lang`），故这里不再 import `kojo2-symbols`。
// SDK-B5b 车 2–4（2026-10-31）：格式化 / 签名 / 引用 / 改名 / 同符号高亮 / 结构化扩选 /
// 行上注解的**翻译与注册**也整块搬进 `monaco/slot-service-providers.ts`（每条腿各住一枚
// 文件的写法在车 1 已被判定为抄本温床）。宿主此后只交**它自己才知道的三格**：这份 model
// 是哪个文件、当前项目有哪些文件、跨文件落点怎么造 URI（见下面装配点的 `host` 实参）。
// 于是本文件不再 import `kojo2-format` / `kojo2-signature` / `kojo2-references` /
// `kojo2-rename` / `kojo2-highlight` / `kojo2-selection-range` / `kojo2-codelens` 七枚——
// 七枚随批删除。行内提示（B2c）与大纲（B2）更早归共享收口（`kojo2-inlay` / `kojo2-symbols`
// 已在 B5b 删除）。
import {
  createKojo2ProjectCallHierarchyResolvers,
  createKojo2ProjectIndex,
} from '../monaco/kojo2-project-index';
// 调用层级解析器（判据住 `@kojo/kojo-lang/call-hierarchy`，SDK-B5b 车 C 起）**不在这里 import**（连 `import type` 都不）：
// 那一面走懒装载边（PS-10 ①，`ui/call-hierarchy.ts` 的动态 import），装配点一碰它就会把它
// 连解析器一起拖进开机图，`language-parity` 的「豁免不过期」也会按"已接线"判红。
// 本文件只交 resolver 工厂（返回类型由 `createKojo2ProjectCallHierarchyResolvers` 推断），
// 供面板的就绪面（`ui/call-hierarchy.ts` 的 `loadKojo2CallHierarchyPanelBundle`）在首次打开时经动态
// import 现取，再交给 `createKojo2CallHierarchyProvider(resolvers)`（批次十一 CALLHIER-INJECT）。
import { installDocumentLinks } from '../monaco/document-links';
import { createUserSnippetProvider } from '../monaco/user-snippet-completion';
import { USER_SNIPPET_LANGUAGES, loadUserSnippets } from './user-snippets';
import { registerSnippetRefresh } from './snippets-settings-bridge';
import { KOJO2_LANGUAGE_ID } from '../monaco/kojo2-language';
import { isKojo2CutoverEnabled } from './kojo2-flag';
// 项目扫描（未打开文件）→ 项目索引的喂养通道（扫描侧投放，这里订阅后写索引）
import {
  onKojo2ProjectFileFeed,
  onKojo2ProjectFileFeedReset,
} from './project-scan-schedule';
import {
  SIGNATURE_LOOKBACK_LINES,
  type ResolvedSignature,
  type SignatureTables,
  installSignatureHelp,
  resolveSignatureInText,
} from '../monaco/kojo-signature';
// LAU-1031-SIG（签名判据搬家批）：ERB 签名的两张宿主表经 `@kojo/erb-lang/signature` 的
// 模块级登记表交给插件供方（`erb-signatureHelp`）——范式照 `@kojo/kojo-lang/adapter-source`：
// 组合根登记 getter、供方请求时现取；这里同时把 getter 与旧桥的 `signatureHelpAt` 收到
// 同一份取表实现上（一条"怎么拿表"不许有两处写法）。
import { registerErbSignatureSource, type ErbSignatureTables } from '@kojo/erb-lang/signature';
import { type CompletionTables, installKojoCompletion } from '../monaco/kojo-completion';
// `erbFileFacts` 的注入契约形状（通道语义 / `undefined` 与 `[]` 的分家，见该文件头注）
import type { ErbFileFactsProvider } from '../monaco/completion-core';
import { memoizedErbFunctionNames, type ErbCompletionTables } from '../monaco/erb-completion';
import { erbCompletionFactsOf } from '../monaco/erb-completion-facts';
import { createApplyToClosedFile, installErbRename } from '../monaco/erb-rename';
// K2 batch-9：ERB 的同符号高亮与结构化扩选（两语言同权面；只挂 `kojo-erb`）。
import { installErbHighlightProvider } from '../monaco/erb-highlight';
import { installErbSelectionRangeProvider } from '../monaco/erb-selection-range';
import {
  collectReferenceLocations,
  createReferenceLanding,
  installReferenceProvider,
} from '../monaco/find-references';
import { installKojoRename } from '../monaco/kojo-rename';
import { installImplementationProvider } from '../monaco/erb-implementation';
import {
  focusedCtx,
  livePanes,
  openModelAcrossGroups,
  owningPaneOf,
  pathForUriAcrossGroups,
  registerSemanticLegs,
  requireKernel,
  sourceModelOf,
  sugarOwningPaneOf,
  sugarSourceOf,
  type PaneCtx,
} from './editor-pane-registry';
import {
  installWorkspaceSymbolProjectFilesSource,
  type WorkspaceSymbolProjectFiles,
} from './workspace-symbols';
import { sourceLineToSugar } from './sugar-view';
import { loadWordBasedSuggestionsPref } from './suggest-pref';
// IC 批（A 车道）：幽灵文本的宿主接线层 + 它的三格偏好真源（localStorage 单源，同 suggest-pref 形态）
import { installInlineCompletion, type InlineCompletionFacts } from '../monaco/inline-completion-host';
import { loadInlineCompletionPref, loadInlineMaxCandidatesPref } from './inline-completion-pref';

/**
 * 2.0 项目级符号索引（K2-INDEX-REFS）：引用面与将来的跨文件重命名/调用层级共用这一份。
 *
 * 宿主（项目扫描 / 打开中 model 变更）经 {@link kojo2ProjectIndexUpdate} 喂养；
 * **空索引合法**——引用面自动退回同文件行为（不猜、不报错）。
 */
export const kojo2ProjectIndex = createKojo2ProjectIndex();

/** 喂一份文件给项目索引（`text === null` = 文件删除/离开项目） */
export function kojo2ProjectIndexUpdate(path: string, text: string | null): void {
  if (text === null) kojo2ProjectIndex.removeFile(path);
  else kojo2ProjectIndex.updateFile({ path, text });
}

/**
 * 同一份项目索引 → 调用层级的 resolver（S18 接线；**调用层级面板**的懒装载边用它，
 * 本文件只交工厂，不静态 import 解析器模块——见上方注）。
 *
 * 返回类型由 `createKojo2ProjectCallHierarchyResolvers` 推断（不借懒模块的类型，免得
 * 类型 import 被「豁免不过期」判成已装配）；消费方是 `ui/call-hierarchy.ts` 的
 * `loadKojo2CallHierarchyPanelBundle()`，它把结果交给 `createKojo2CallHierarchyProvider(resolvers)`。
 * 索引实时更新（扫描 / 保存都经 `kojo2ProjectIndexUpdate` 喂），resolver 每次查询现读，
 * 所以索引变化后再次打开面板即可见新边。
 */
export function kojo2CallHierarchyResolvers() {
  return createKojo2ProjectCallHierarchyResolvers(kojo2ProjectIndex);
}

/**
 * ERB-PARITY G4（2026-10-31）：把这份索引**当数据**交给 `Ctrl+T` 的槽请求
 * （`EditorWorkspaceSymbolRequest.projectFiles`）。宿主只做"取快照"，不在这一层做任何符号判据。
 *
 * - 来源函数按**索引代数**缓存：`snapshot().generation` 只在真正写过的轮次 +1，所以同一轮里
 *   每击键一次只是复用同一个数组（数组里是文本引用，不复制正文）；索引一变就整份重取；
 * - 空索引 ⇒ 快照为空数组：2.0 供方会弃权（`sources.length === 0`），ERB 那条腿逐字不受影响；
 * - 注册在**模块作用域**：本模块只在编辑器装配的懒边下求值，而索引本身也只在这里被喂养
 *   （打开中的 model + 项目扫描），所以"模块在 = 索引在"；开机图一个字节都不增。
 */
let workspaceSymbolSnapshot: { generation: number; files: WorkspaceSymbolProjectFiles } | null = null;
installWorkspaceSymbolProjectFilesSource(() => {
  let generation: number;
  try {
    generation = kojo2ProjectIndex.snapshot().generation;
  } catch {
    return undefined;
  }
  if (workspaceSymbolSnapshot !== null && workspaceSymbolSnapshot.generation === generation) {
    return workspaceSymbolSnapshot.files;
  }
  // 空 `requestPath` = 不排除任何文件（工作区符号问的是"整个工作区"）；上限与引用 / 改名同一组。
  const snapshot = projectFilesSnapshotOf(kojo2ProjectIndex, '');
  if (snapshot === undefined) return undefined; // 索引缺席（理论上不会：上面刚拿到代数）
  const files: WorkspaceSymbolProjectFiles = { files: snapshot.files, complete: snapshot.complete };
  workspaceSymbolSnapshot = { generation, files };
  return files;
});

/**
 * 用户片段补全 provider（S18；语言面常开，与内置补全**并存**——Monaco 同一语言允许多枚
 * completion provider，各自出货、互不覆盖）。
 *
 * 片段表由 kernel 全局存储域异步读入（见装配段）；设置页保存后调用
 * `userSnippetProvider.setSnippets(...)` 即可热刷新，不必重装 provider。
 */
export const userSnippetProvider = createUserSnippetProvider(USER_SNIPPET_LANGUAGES, {
  // 存储里的分组键是 `erb`，Monaco 里 ERB 的语言 id 是 `kojo-erb`（`kojo2` 同名）。
  languageIdFor: (group) =>
    group === 'erb' ? ERB_LANGUAGE_ID : group === 'kojo2' ? KOJO2_LANGUAGE_ID : group,
});

/** CodeAction 执行命令 id（宿主统一注册一次；command 参数为 pendingActionsRef 的反查 key） */
const CODE_ACTION_COMMAND = 'kojo.codeAction.run';

/**
 * `erb.parser` 的**软取**索引（唯一一份）：解析器缺席 / 索引在途一律给 `null`——
 * `tryGet` 与 `currentIndex` 两步都包在 try 里，调用方据此让**那一路无结果**
 * （退化可见），绝不把抛错送进悬停 / 补全 / 重命名 / 签名任何一条 seam。
 * 索引**每次现取**，不缓存（索引随项目开闭重建，缓存会把上一个项目的索引带过来）。
 *
 * ST-TAIL（2026-10-20）把这条腿升成**宿主唯一的 `currentIndex()` 软取**：`erbIndex`（悬停）
 * 这一枚此前手抄了一遍同样的三行（try + tryGet + `?? null`），`EditorPane.tsx` 的面包屑那条
 * 也抄了第三遍——一份"怎么问索引"写三处，下一次改口径就要改三处且必漏一处（同 `9bba5e6`
 * 那批 `.kojo` 后缀手抄归一的口径）。守卫见 `ui-kojo-navigator/tests/
 * index-state-single-source.test.ts` 第 ⑦ 组（按处数钉死，多一处即红）。
 */
export function erbParserIndex(kernel: Kernel): ErbIndex | null {
  try {
    return kernel.services.tryGet<ErbParserService>('erb.parser')?.currentIndex() ?? null;
  } catch {
    return null;
  }
}

/**
 * 编辑器只读消费的适配器表（悬停 ZH-F2 + `.kojo` / `.erb` 两个补全 seam 共用）——按当前项目
 * `adapterId` 精确匹配 `game.adapter` 槽位贡献，**运行时**现取（适配器随项目开闭重建，
 * 缓存会把上一个项目的表带过来）。**单一数据源**：kojo 与 erb 两个 seam 共用它，不各建一份。
 *
 * 表全在适配器贡献上（游戏知识只住 adapter；宿主只读不解释）：变量字典
 * （`variableSchema` → `makeLookup`，与 kojo-sugar 转译器同一个构造器）、时机分野模板表
 * （`kojoFaceTemplates`，`.kojo` 补全 seam 的 KC-2 前置）、基础库函数名表、指令名表。
 * 缺一即该路不产候选 / 不反查（**不猜**）。
 *
 * **没开项目 ≠ 一张表都没有**：`variableSchema` / `kojoInstructionTable` / `kojoCallProtocol`
 * 由 `loadProject` 现读 CSV / 路由表填充，无项目时它们确实不存在 ⇒ 一律不给（给了就是"假装可用"：
 * 带 `requires` 的那几路会握着空表一声不吭）。而分野模板 / 基础库 / 计数器三张表是 adapter
 * **构造时**就给出的纯数据静态表（零 IO，见 `staticTablesOf`），与项目无关 ⇒ 无项目时照旧给出，
 * 让依赖它们的候选源照常开口（否则静态面那几路被一刀切静默）。多枚 adapter 的取舍见
 * `staticTablesFor`。有项目但 `adapterId` 在槽位里找不到贡献时**同口径**（只给静态面）。
 *
 * 另附 `erbFunctionNames`（**非** adapter 表）——项目内全部函数名（EC-3 函数名补全预置），
 * 由 `erb-parser` 的 `ErbIndex` 派生并按整项目指纹记忆化（见 `erb-function-names-for`）。
 */
export function editorTables(kernel: Kernel): EditorTables {
  const contributions = kernel.slots.query('game.adapter');
  // 「谁是当前那枚」由契约的 `activeGameAdapter` 认（与词典备注台账同一条判据）
  const adapter = activeGameAdapter(contributions, kernel.project.current()?.adapterId);
  if (adapter) {
    return {
      ...(adapter.variableSchema
        ? { dictionary: makeLookup(adapter.variableSchema), variableSchema: adapter.variableSchema }
        : {}),
      ...staticTablesOf(adapter),
      ...(adapter.kojoInstructionTable ? { instructionTable: adapter.kojoInstructionTable } : {}),
      // B5 签名帮助要的槽语义表（同一枚 adapter 贡献，运行时现取；缺席 = 不产签名）
      ...(adapter.kojoCallProtocol ? { callProtocol: adapter.kojoCallProtocol } : {}),
      // 表层↔原生表的**同步快照**（LAU-SURFACE-WIRE）：表本体在方言包 exports 的懒叶上，
      // 这里只交"当前 adapter 那一份已结算的表"；没结算就顺手把装载踢起来（下一次悬停就有）。
      // 键用项目的 `adapterId`（与清单、`activeGameAdapter` 同一条判据），不另读 adapter 字段。
      surfaceMap: () => surfaceMapNowOf(kernel.project.current()?.adapterId),
      ...projectSoftLegs(kernel),
    };
  }
  // 两条落空的路径同一口径（没开项目 / 开了项目但槽位里没有同 `adapterId` 的贡献）：
  // 只给静态面 + 两条软取腿，**绝不给** `loadProject` 才填得上的那三张表。
  return { ...staticTablesFor(contributions), ...projectSoftLegs(kernel) };
}

/** `editorTables` 的返回形状（两个补全 seam + 签名 + 悬停四面并成一型） */
type EditorTables = CompletionTables & ErbCompletionTables & SignatureTables & HoverTables;

/**
 * adapter 贡献上**静态、零 IO** 的表 → `editorTables` 的输出键。
 * 这三枚在 adapter 构造时就是现成实例（手工维护的纯数据表），不读盘、不随项目开闭重建；
 * 与 `variableSchema`（`loadProject` 读 CSV / `.ERH`）、`kojoInstructionTable`（读指令 CSV）、
 * `kojoCallProtocol`（读路由表）**分属两面**，别混——只有这一支可以在无项目时给出。
 */
function staticTablesOf(
  adapter: GameAdapter,
): Pick<CompletionTables, 'faceTable' | 'libraryTable' | 'counterTable'> {
  return {
    ...(adapter.kojoFaceTemplates ? { faceTable: adapter.kojoFaceTemplates } : {}),
    ...(adapter.kojoLibraryTable ? { libraryTable: adapter.kojoLibraryTable } : {}),
    // 计数器中文名 → 原生编号的反查（ZH-D3）：与补全/诊断同一枚 adapter，运行时现取
    ...(adapter.kojoCounterTable ? { counterTable: adapter.kojoCounterTable } : {}),
  };
}

/** 这枚 adapter 是否贡献了至少一张静态表（全空的贡献不值得被选中） */
function hasStaticTables(adapter: GameAdapter): boolean {
  const statics = staticTablesOf(adapter);
  return statics.faceTable !== undefined || statics.libraryTable !== undefined || statics.counterTable !== undefined;
}

/**
 * 无项目时选哪枚 adapter 的静态面：**注册序第一枚带静态表的贡献**
 * （`slots.query` 已按 `order` 稳定排序 ⇒ 同一份注册表下结果确定、可复现）。
 *
 * 多枚 adapter 各有一张同名静态表时**不做跨 adapter 合并**：这些表对象自带查表语义
 * （`names()` / 中文名反查 / 分野拼名），并两张表需要有人先定义"同名不同表谁赢、键冲突怎么合"——
 * 宿主给不出这个定义，硬合就是一次语义猜测（游戏知识只住 adapter，宿主只读不解释）。
 * 因此只认一枚、把这枚用满；真要同时服务多款游戏，正路是先开项目走上面 `adapterId` 精确匹配
 * 那一支，需要的是**那一款的表**而不是并集。
 */
function staticTablesFor(
  contributions: readonly { readonly adapter: GameAdapter }[],
): Pick<CompletionTables, 'faceTable' | 'libraryTable' | 'counterTable'> {
  const picked = contributions.find((c) => hasStaticTables(c.adapter));
  return picked ? staticTablesOf(picked.adapter) : {};
}

/**
 * 全局 provider 的**注入面**（additive；既有调用方零改动）。
 *
 * 目前只有一格：Kojo 2.0 语言服务要的 adapter（`# 机` 事件目录 / 域符号的唯一来源）。
 *
 * 为什么**不能**从 `game.adapter` 槽位取：槽位上那枚是 v1 契约的 `GameAdapter`
 * （`gameId` / `loadProject` / 各张糖表），而 2.0 的语言层要的是 `@kojo/kojo-core` 的
 * `GameAdapter`（事件目录 / 域符号 / profile）——两枚是不同的对象，槽位里没有后者。
 * 由宿主组合根注入（与 `ui/kojo2-problem-wiring.ts` 的 2.0 adapter 装配同一口径），
 * 本文件因此仍然一行游戏名词都不认识（解耦审计 A）。
 *
 * 缺省 = 没有 adapter：`# 机` 那一路零候选（**不猜内置事件**），悬停 / 转定义 / 声明名单
 * 照常工作——它们本来就不需要游戏知识。
 */
export interface GlobalProviderOptions {
  /** 2.0 adapter 的**现取**入口（项目可开可关；每次请求重问，不缓存上一轮的事实） */
  readonly kojo2Adapter?: () => Kojo2GameAdapter | null | undefined;
  /**
   * 文档级诊断要的**两面**（adapter + backend）的现取入口（B3 收口最后一格，additive）。
   *
   * 与 `kojo2Adapter` 同一条登记纪律：宿主只交出 getter，插件在请求时按文件路径问一次；
   * 两面**必须同源**（组合根用同一把 `adapterId` 键查两张登记簿，见
   * `bootstrap.ts::kojo2SurfaceForProject`）。不给 ⇒ 插件按"没有 2.0 诊断面"抛错，
   * 诊断接线折成可见的失败面——不回落任何游戏事实。
   */
  readonly kojo2Surface?: (filePath: string) => Kojo2DiagnosticSurface | null;
}

/**
 * 与项目开闭**无关**、但取数依赖项目态的三条软腿：函数名补全（`erb.parser` 索引派生）、
 * 悬停用的当前索引通道、补全 seam 的**解析事实通道**（`erbFileFacts`：`#DIM*` 声明名 +
 * 光标行所属函数内的 `$` 标签名，契约见 `monaco/completion-core.ts` 的 `ErbFileFactsProvider`）。
 * 三者都在**求值时**软取（`services.tryGet` + try/catch），索引未建 ⇒ 该路零候选 / 零结果 /
 * `undefined`（退化可见），绝不抛进 seam；每次现取，不缓存上一个项目的脏索引。
 */
function projectSoftLegs(
  kernel: Kernel,
): Pick<CompletionTables, 'erbFunctionNames' | 'erbFileFacts' | 'wordBasedSuggestions'> & HoverTables {
  return {
    erbFunctionNames: erbFunctionNamesFor(kernel),
    erbFileFacts: erbFileFactsFor(kernel),
    // QSUG-2：文档词开关每次补全现取（设置页一翻，下一个候选轮即生效；不用重开文件）
    wordBasedSuggestions: () => loadWordBasedSuggestionsPref(),
    erbIndex: () => erbParserIndex(kernel),
    // LAU-D3：载体注册壳前缀（`carriers[].shells`）**现取**——项目开闭会换 adapter，
    // 缓存会把上一个项目的壳前缀带过来（与 `erbIndex` 同一纪律）。
    carrierShells: carrierShellHintsOf(),
  };
}

/**
 * 当前 2.0 adapter 声明的载体注册壳前缀（LAU-D3；纯投影，零游戏名词）。
 *
 * 只读 `GameAdapter.carriers[].{carrier,glob,shells}` 三格；没登记 adapter / 没声明
 * `shells` ⇒ 空数组（悬停不做提示，不猜）。`carriers` 不是数组时按"没有声明"处理
 * （形状坏由 `validateGameAdapter` 另报，悬停不替它兜底）。
 */
function carrierShellHintsOf(): CarrierShellHint[] {
  const adapter = kojo2AdapterNow();
  if (adapter === null) return [];
  const carriers: unknown = adapter.carriers;
  if (!Array.isArray(carriers)) return [];
  const out: CarrierShellHint[] = [];
  for (const item of carriers as readonly unknown[]) {
    const binding = item as { carrier?: unknown; glob?: unknown; shells?: unknown } | null;
    if (binding === null || typeof binding !== 'object') continue;
    if (typeof binding.carrier !== 'string' || typeof binding.glob !== 'string') continue;
    if (!Array.isArray(binding.shells)) continue;
    const prefixes = binding.shells.filter((shell): shell is string => typeof shell === 'string');
    if (prefixes.length === 0) continue;
    out.push({
      carrier: binding.carrier as CarrierShellHint['carrier'],
      glob: binding.glob,
      prefixes,
    });
  }
  return out;
}

/**
 * 每 kernel 一份的「函数名（已排序）」提供者缓存（`WeakMap`：同一 kernel 跨多次补全请求复用
 * 同一份记忆化闭包，指纹不变即不重排；kernel 随 App 生命周期，弱引用不碍回收）。
 */
const erbFnMemoByKernel = new WeakMap<Kernel, () => readonly string[]>();

/**
 * 取 `kernel` 对应的记忆化函数名提供者。`erb.parser` **软取**（`services.tryGet` + try/catch）：
 * 解析器缺席 / 索引在途只让此路**无候选**（退化可见），绝不抛到补全 seam。
 */
function erbFunctionNamesFor(kernel: Kernel): () => readonly string[] {
  let fn = erbFnMemoByKernel.get(kernel);
  if (!fn) {
    fn = memoizedErbFunctionNames(() => erbParserIndex(kernel));
    erbFnMemoByKernel.set(kernel, fn);
  }
  return fn;
}

/**
 * 在索引里按 `pathKey` 归一找 `path` 对应的文件——**路径归一责任在宿主**（`ErbFileFactsProvider`
 * 的契约只收 fsPath 原文）。HK-7 同款口径：平台原样路径与宿主键在 Windows 上分隔符 / 大小写
 * 不一致，裸字符串比会静默判不上（先例见 `ui/external-change.ts` 的 `matchOpenedPath`）。
 * 从 `index.files` 的**键**逐键比较（键即绝对路径）；找不到 / 索引缺席 ⇒ `null`。
 */
function fileForPath(index: ErbIndex | null, path: string): ErbFile | null {
  if (!index) return null;
  const want = pathKey(path);
  for (const [key, file] of index.files) {
    if (pathKey(key) === want) return file;
  }
  return null;
}

/**
 * 当前 ERB 文件的**解析事实通道**（补全 seam 的 `erbFileFacts` 注入位，语义见
 * `monaco/completion-core.ts` 的 `ErbFileFactsProvider`）：`#DIM*` 声明名与光标行所属
 * 函数内的 `$` 标签名，一律从 `erb.parser` 索引**现取**（不缓存：索引随项目开闭重建）。
 *
 * 语义纪律（`undefined` 与 `[]` 严格分家，消费方据此决定回退与否）：
 * - 索引缺席 / 索引在途 / 索引里没有这个文件 ⇒ `undefined`（未索引 ⇒ 调用方自行回退）；
 * - 文件在索引里但没有包含该行的函数 ⇒ `[]`（已索引但确无该项，诚实空，**不回退**）。
 * 取索引与求事实全程 try/catch：绝不把抛错送进补全 seam（与 `erbParserIndex` 同一纪律）。
 */
function erbFileFactsFor(kernel: Kernel): ErbFileFactsProvider {
  return {
    dimsOf: (path) => {
      try {
        const file = fileForPath(erbParserIndex(kernel), path);
        return file ? [...new Set(file.dims.map((d) => d.name))] : undefined;
      } catch {
        return undefined;
      }
    },
    labelsAt: (path, line) => {
      try {
        const file = fileForPath(erbParserIndex(kernel), path);
        if (!file) return undefined;
        const fn = file.functions.find((f) => f.startLine <= line && line <= f.endLine);
        if (!fn) return [];
        return [...new Set((file.labels ?? []).filter((l) => l.functionStartLine === fn.startLine).map((l) => l.name))];
      } catch {
        return undefined;
      }
    },
  };
}

/**
 * 把 💡 动作给出的**行级改写**落成一次 Monaco 编辑（**一次撤销步**，`Ctrl+Z` 可撤回）。
 *
 * 三条纪律：
 * - **降序应用**：从最大行号开始替换，前面的行号才不会因替换而位移（与
 *   `lift-apply.ts` 的倒序替换同源理由）；
 * - **坐标夹取**：贡献方给出的行号可能因"供给与执行之间用户又编辑了"而过期，
 *   夹取而非报错（陈旧行号不该让编辑器崩）；
 * - **单次 `executeEdits`**：多段改写合并成一个撤销步——用户按一次 Ctrl+Z 应当
 *   撤销"这次改写"，而不是被要求按 N 次。
 * - **前后各一颗停点**（`CODEACTION-UNDO-STACK`）：**前停点必须有**。monaco 0.57 的
 *   `executeEdits` 全程不 `pushStackElement`（`codeEditorWidget.js:937` → `viewModelImpl.js:962`
 *   → `cursor.js:371`；带停点的只有 `_executeEditOperation`），栈顶那格还"开着"时
 *   `EditStack.canAppend` 会把机器改写**并进作者上一次打字那一格** ⇒ 一次 Ctrl+Z
 *   同时退掉"自己刚打的字 + 机器改写"。前停点先替作者封口，后停点再替机器封口，
 *   于是机器改写自成一格、作者那一笔仍在屏上（口径与 `disk-text-sync.applyDiskText` 一致）。
 *
 * 返回是否真的落了一次编辑。
 */
export function applyTextEdits(
  ed: Monaco.editor.IStandaloneCodeEditor,
  edits: readonly EditorTextEdit[],
): boolean {
  const model = ed.getModel();
  if (!model || edits.length === 0) return false;
  const maxLine = model.getLineCount();
  const ops = edits
    .map((e) => {
      const from = Math.min(Math.max(1, Math.trunc(e.fromLine) || 1), maxLine);
      const to = Math.min(Math.max(from, Math.trunc(e.toLine) || from), maxLine);
      return { range: new monaco.Range(from, 1, to, model.getLineMaxColumn(to)), text: e.newText };
    })
    .sort((a, b) => b.range.startLineNumber - a.range.startLineNumber);
  // 前停点：先替作者上一次打字封口，机器改写才不会被 canAppend 并进去（见上「三条纪律」第 4 条）。
  ed.pushUndoStop();
  ed.executeEdits('kojo.codeAction', ops);
  ed.pushUndoStop();
  return true;
}

/**
 * 预览 overlay 的「应用修复」落点（P2-14）：认领待确认条目，把它的 edits 用**既有**
 * `applyTextEdits` 落到归属实例的 model 上（一次撤销步；落地时按当下 model 夹取——
 * 预览打开期间用户又编辑了 ⇒ 与今天直接应用同一口径，陈旧行号不崩）。
 *
 * 返回 false = 这次没落（条目已被认领 / 归属实例不在了 / 糖视图）：overlay 据此把
 * 原因说出来，不静默。**取消路径不走这里**（`cancelPreview` 只收账、不写 model）。
 */
export function applyQuickFixEdits(actionId: string): boolean {
  const outcome = takePreview(actionId);
  if (outcome.kind !== 'taken') {
    console.warn(`[editor-providers] 快速修复预览没有可应用的条目（${outcome.reason}）：${actionId}`);
    return false;
  }
  const entry = outcome.entry;
  const ctx = livePanes.get(entry.paneId) ?? null;
  const ed = ctx?.editorRef.current ?? null;
  if (!ctx || !ed || ctx.sugarModelRef.current || !ed.getModel()) return false;
  return applyTextEdits(ed, entry.edits);
}

/**
 * 合并冲突面板的**取数腿**（EDW-POLISH · Merge Editor）：当前焦点编辑器的正文快照。
 *
 * 只读：糖视图（只读派生 model）与无焦点态返回 `null`——在派生视图上摊开 `<<<<<<<`
 * 没有意义，回写更会改错东西。
 */
export function mergeConflictSnapshot(): { paneId: string; path: string; text: string } | null {
  const ctx = focusedCtx();
  const ed = ctx?.editorRef.current ?? null;
  const model = ed?.getModel() ?? null;
  if (!ctx || !ed || !model || ctx.sugarModelRef.current) return null;
  return { paneId: ctx.paneId, path: ctx.filePathRef.current, text: model.getValue() };
}

/**
 * 合并冲突面板的**回写腿**：整份文本替换，**一次撤销步**（`executeEdits` + 两端
 * undo stop，与 `applyTextEdits` 同一纪律）。
 *
 * 返回 false = 这份文件已不可写（标签关了 / 落了只读 / 换成糖视图）：面板据此说出原因。
 */
export function applyMergedText(paneId: string, text: string): boolean {
  const ctx = livePanes.get(paneId) ?? null;
  const ed = ctx?.editorRef.current ?? null;
  const model = ed?.getModel() ?? null;
  if (!ctx || !ed || !model || ctx.sugarModelRef.current) return false;
  if (model.getValue() === text) return true;
  ed.pushUndoStop();
  ed.executeEdits('kojo.merge-conflict', [
    { range: model.getFullModelRange(), text, forceMoveMarkers: true },
  ]);
  ed.pushUndoStop();
  return true;
}
/** 触发预览的编辑器实例（overlay 按 paneId 取待确认条目用；无焦点实例 = null） */
export function focusedPaneIdOf(): string | null {
  return focusedCtx()?.paneId ?? null;
}

/**
 * 每条**写**能力腿共用的**开口**：由 model 反查归属实例，再读它的真路径。
 * 返回 `null` = 这份 model 不挂在任何活动标签上，或那个标签还没有路径
 * （糖视图挂的是只读派生 model，在它上面落笔改的不是原文 ⇒ 一律不应答）。
 *
 * 分界线只有一条——**这个动作最终会不会写盘**：会写盘的（💡 落地 / quickfix / F2 改名 /
 * 格式化 / 搜索替换）走这里，糖面一律否决；只读的走下面那套换算（`readTargetOf`），
 * 拿 `owningPanePathOf` 拦读类是把八条腿一起没收。
 *
 * **兜底值留在各调用点**：各能力"不应答"的形状本来就不一样（`[]` / `null` /
 * `{ hints: [] … }` / `{ actions: [] … }`），把它们折成一个是行为改动，不是去重。
 */
function owningPanePathOf(model: Monaco.editor.ITextModel): string | null {
  const ctx = owningPaneOf(model);
  if (!ctx) return null;
  return ctx.filePathRef.current || null;
}

/* ========================================================================================
 * 升糖预览面上的**读类**腿（definition / references / documentSymbol / 签名 / folding /
 * codeLens / inlayHints / 跳转探针）：位点先 `sugarSourceOf` 换成源位点，按源 path+line 走
 * 既有实现，再把结果里的源行号折回预览行。
 *
 * **落点类腿（definition / references）不折行号**：交回的是源坐标，源行 → 预览行那一跳住在
 * 落点通道（`EditorPane` 的 `applyReveal` 读同一张 `sugarLineMapRef`），这里折就是折两遍。
 *
 * 旧口径是"糖 model ⇒ 整条早退"，代价不是"慢一点"而是**这批腿在预览面上集体静默**：
 * 用户在投影里点一行按 F12 什么也不发生。预览的每一行都来自某个源行（`sugarLineMapRef`），
 * 所以"问源、答预览"是有确定映射的；只有映射缺席（空表 / 这一行压根没有源行）才不给结果。
 *
 * 三条换算纪律：
 * ① **`text` 取原文 model 那份**：契约写的是"真文件的文本"（`EditorDefinitionRequest.text`
 *    的注），供方按 `text.split('\n')[line - 1]` 取光标行——投影文本配源行号问的就是隔壁一行。
 * ② **列不折算**：预览行与源行的行内列不对应（连文本都不是同一串）。跨面换算时列一律落到
 *    行首（1），源结果里的列与区间在预览面上抹掉——把源列套到预览行上，选区就盖在别的字上，
 *    那比不跳更糟。
 * ③ **折不回 = 不给**：`sourceLineToSugar` 回 `null` 的那条结果直接丢弃，绝不给一个猜的行号
 *    （"不许把作者导到不存在的位置"）。
 *
 * `semanticTokens` 那条腿不在本段里：它按**投影自己**派生 `.kojo` 路径应答（行号天然同空间），
 * 是本段判据的另一个合法形态，保持原样。
 * ==================================================================================== */

/** 一次换算后的**读类目标**：屏幕上这份 model 该问哪份文本、源行号怎么折回来 */
interface ReadTarget {
  /** 取数真正落在的 model：原文面上 = 屏幕上这份，糖面上 = 它背后那份原文 model */
  readonly model: Monaco.editor.ITextModel;
  /** 原文路径（供方按扩展名认方言；投影不是文件，拿它去问谁都是猜） */
  readonly path: string;
  /** 仅糖面给出：归属实例（位点换算要用它的映射表）+「源行 → 预览行」折回 */
  readonly sugar: { readonly ctx: PaneCtx; readonly fold: (sourceLine: number) => number | null } | null;
}

/** 「源行 → 预览行」快表：`at[t]` = 预览行号（1 基），`0` = 折不回 */
interface PreviewRowTable {
  readonly at: Int32Array;
  readonly maxSourceLine: number;
  /** 源行比表尾还靠后时的落点（`sourceLineToSugar` 的退化口径：停在包住它的那一行） */
  readonly tail: number;
}

/**
 * 快表按 `lineMap` 的**数组身份**记忆化（投影装配时整张换表 ⇒ 身份变即重建，
 * 与 `sugarModelRef` / `sugarLineMapRef` 同批换上的纪律对齐）。
 * 存在的理由：`sourceLineToSugar` 每次查表 O(表长)，而折叠 / 大纲 / 注解一次要折几百到几千条，
 * Monaco 又**每次滚动、每次停笔**重问一遍 ⇒ 逐条现扫是 O(表长 × 结果数)。建表一趟 O(表长)，
 * 之后每条 O(1)。
 */
let previewRowTables = new WeakMap<readonly number[], PreviewRowTable | null>();

/**
 * 建反查表（判据与 `sourceLineToSugar` 逐字对齐：精确命中取**第一次**出现，源行被折进糖段时
 * 退化成"包住它的那一行"，早于表首 = 无落点）。
 * 单调不减是这套算法的前提（`composeSugarDoc` 按源行顺序产出，`kojo-sugar` 那边另有钉子）；
 * 外部数据不许假定算准了 ⇒ 表里出现倒退 / 非整数即放弃快表，由调用方退回逐条 `sourceLineToSugar`。
 */
function buildPreviewRowTable(lineMap: readonly number[]): PreviewRowTable | null {
  let maxSourceLine = 0;
  let previous = 0;
  for (const source of lineMap) {
    if (!Number.isInteger(source) || source < 0) return null;
    if (source > 0) {
      if (source < previous) return null;
      previous = source;
      if (source > maxSourceLine) maxSourceLine = source;
    }
  }
  if (maxSourceLine === 0) return null; // 全零表 = 一个源行都没有
  const at = new Int32Array(maxSourceLine + 1);
  let filled = 0;
  let row = 0;
  for (let i = 0; i < lineMap.length; i++) {
    const source = lineMap[i]!;
    if (source <= 0) continue;
    for (let t = filled + 1; t < source; t++) at[t] = row;
    if (at[source] === 0) at[source] = i + 1;
    row = i + 1;
    if (source > filled) filled = source;
  }
  return { at, maxSourceLine, tail: row };
}

/** 「源行 → 预览行」的折回函数（`null` = 折不回，调用方丢弃这一条结果） */
function createPreviewFolder(lineMap: readonly number[]): (sourceLine: number) => number | null {
  let table = previewRowTables.get(lineMap);
  if (table === undefined) {
    table = buildPreviewRowTable(lineMap);
    previewRowTables.set(lineMap, table);
  }
  if (table === null) return (sourceLine) => sourceLineToSugar(lineMap, sourceLine);
  const { at, maxSourceLine, tail } = table;
  return (sourceLine) => {
    if (!Number.isInteger(sourceLine)) return sourceLineToSugar(lineMap, sourceLine);
    if (sourceLine < 1) return null;
    const row = sourceLine > maxSourceLine ? tail : at[sourceLine] ?? 0;
    return row > 0 ? row : null;
  };
}

/**
 * 屏幕上这份 model 的读类目标。`null` = 这份 model 无主 / 没有原文可依 / **映射缺席**
 * （空表时无换算可言 ⇒ 宁可不答，也不给一个猜的位点）。
 */
function readTargetOf(model: Monaco.editor.ITextModel): ReadTarget | null {
  const own = owningPaneOf(model);
  if (own) {
    const path = own.filePathRef.current;
    return path ? { model, path, sugar: null } : null;
  }
  const ctx = sugarOwningPaneOf(model);
  if (!ctx) return null;
  const path = ctx.filePathRef.current;
  const lineMap = ctx.sugarLineMapRef.current;
  if (!path || lineMap.length === 0) return null;
  const source = sourceModelOf(ctx);
  if (!source) return null;
  return { model: source, path, sugar: { ctx, fold: createPreviewFolder(lineMap) } };
}

/** 位点换算（只在糖面上发生）：预览行 → 源行，**列落到行首**（纪律②） */
function sourcePointOf(
  target: ReadTarget,
  position: Monaco.Position,
): { readonly line: number; readonly column: number } | null {
  if (!target.sugar) return { line: position.lineNumber, column: position.column };
  const at = sugarSourceOf(target.sugar.ctx, position.lineNumber);
  return at === null ? null : { line: at.line, column: 1 };
}

/** 大纲树折回预览面：`startLine` 折不回的符号**整枚丢弃**，`endLine` 折不回就收在起点那一行 */
function foldSymbolsToPreview(
  symbols: readonly EditorDocumentSymbol[],
  fold: (sourceLine: number) => number | null,
): EditorDocumentSymbol[] {
  const out: EditorDocumentSymbol[] = [];
  for (const symbol of symbols) {
    const startLine = fold(symbol.startLine);
    if (startLine === null) continue;
    const foldedChildren = symbol.children === undefined ? undefined : foldSymbolsToPreview(symbol.children, fold);
    out.push({
      ...symbol,
      startLine,
      endLine: Math.max(startLine, fold(symbol.endLine) ?? startLine),
      ...(foldedChildren !== undefined ? { children: foldedChildren } : {}),
    });
  }
  return out;
}

/** 屏幕上这份投影 model 自己的 URI 键（`inmemory://sugar/…`；桩 model 可能压根没有 uri） */
function projectionUriKeys(shown: Monaco.editor.ITextModel): Set<string> {
  const out = new Set<string>();
  const uri = (shown as unknown as { uri?: { fsPath?: unknown; path?: unknown } }).uri;
  if (!uri || typeof uri !== 'object') return out;
  for (const value of [uri.fsPath, uri.path]) {
    if (typeof value === 'string' && value.length > 0) out.add(pathKey(value));
  }
  return out;
}

/**
 * 符号落点（转到定义 / 跳到实现 / 查找引用**三条腿共用**，形状同为 `EditorSymbolLocation`）。
 *
 * **行号在这里不折**（与其余几条读类腿刻意不同）：落点那一侧的 model 是**原文**——Monaco 按
 * `filePath` 找的是原文那份 model，`clampRevealPosition` 也按原文行数夹取，把预览行号交给它
 * 就是跳到源文件的另一行。源行 → 预览行的那一跳早就在落点通道里做（`EditorPane` 的 `applyReveal`
 * 读同一张 `sugarLineMapRef`），这里再折一次就是折两遍。本函数只做糖面独有的三件事：
 * ① 同文件的落点若折不回预览行 ⇒ 丢弃（预览面上没有那一行，交出去等于一次原地不动的假跳转）；
 * ② 同文件的落点把列与区间抹成行首（纪律②）；
 * ③ 剔除**指向投影自己 URI** 的落点：本地腿（`#DIM` / `$`）2026-10-20 起已经换算成**存档坐标**、
 *    不再交回那条 URI，但剔除仍然要留——槽侧贡献方与迟到结果仍可能带着屏幕 model 的 uri 出来，
 *    而 `mergeSymbolLocations` 把它们排在最前、`planDefinitionJump` 的事件通道兜底只取第一枚
 *    ⇒ 不剔就是幻影把真算出来的源落点挤掉。
 * 跨文件的真落点原样交回——那是另一份文件，与这一面的映射无关。
 */
function foldLocationsToPreview(
  shown: Monaco.editor.ITextModel,
  target: ReadTarget,
  locations: readonly EditorSymbolLocation[],
): EditorSymbolLocation[] {
  const sugar = target.sugar;
  if (!sugar) return [...locations];
  const sameFile = pathKey(target.path);
  const phantom = projectionUriKeys(shown);
  const out: EditorSymbolLocation[] = [];
  for (const location of locations) {
    const key = pathKey(location.filePath);
    if (phantom.has(key)) continue;
    if (key !== sameFile) {
      out.push(location);
      continue;
    }
    if (sugar.fold(location.line) === null) continue;
    out.push({
      filePath: location.filePath,
      line: location.line,
      column: 1,
      ...(location.kind !== undefined ? { kind: location.kind } : {}),
    });
  }
  return out;
}

/** 屏幕上这份 model 的**悬停路径**（`installHover` 的注入位；原文面回 `null` = 沿用 `model.uri`） */
export function previewSourcePathOf(model: Monaco.editor.ITextModel): string | null {
  const ctx = sugarOwningPaneOf(model);
  // 只换算**身份**，不涉及行号 ⇒ 不要求映射已装配（投影退化时声明行悬停照样是真话）
  return ctx ? ctx.filePathRef.current || null : null;
}

/**
 * 定义腿的发问位点：糖面上**行列都要对齐**（不是只对行、列收 1）。
 *
 * 其余读类腿（引用 / 签名）走 `sourcePointOf`（列收 1）是对的：投影行与源行不是同一串文本，
 * 把投影列套上去只会把问句落在别的字上。定义腿不同——它要问的名字（`#DIM` 声明名 /
 * `$` 标签名，供方是插件）**逐字停在行尾**，与投影行只差行首那串中文谓词的长度 ⇒
 * 按"离行尾多远"对齐就是源列。列收成 1 的话，`#DIM 好感度` 那一行上只有 `#` 会被问到，
 * 投影面上的 F12 静默失效。
 *
 * 位点算术**单源** `monaco/erb-dim-navigation.ts` 的 `surfaceRequestPointOf`
 * （与 `#DIM` 引用腿、`$` 标签腿同一份，不在这里另写一个"行尾对齐"）。
 * 原文面零换算：`sourcePointOf` 直通。
 */
function definitionRequestPointOf(
  model: Monaco.editor.ITextModel,
  target: ReadTarget,
  position: Monaco.Position,
): { readonly line: number; readonly column: number } | null {
  if (!target.sugar) return sourcePointOf(target, position);
  const surface = derivedLegSurfaceOf(model);
  if (surface === null) return null; // 投影退化（原文取不到 / 空文件）⇒ 这一面没有可问的位点
  const at = surfaceRequestPointOf(surface, position);
  return at === null ? null : { line: at.line, column: at.column };
}

/**
 * 转到定义（`kind: 'definition'`）的读类腿（换算 → 问槽 → 折回）。
 *
 * 与 {@link readImplementationTargets} 共用 {@link readNameTargets}——**落地与坐标换算一份**，
 * 取数请求的 `kind` 各发各的（ERB-PARITY G3：两条 Monaco provider 对应两条槽腿）。
 */
export function readDefinitionTargets(
  model: Monaco.editor.ITextModel,
  position: Monaco.Position,
  kernel: Kernel,
): DefinitionLocation[] {
  return readNameTargets(model, position, kernel, 'definition');
}

/**
 * 跳到实现（`kind: 'implementation'`）的读类腿（ERB-PARITY G3）。
 *
 * **不是**第二条判据：请求只是把判别式换成 `implementation`，"这个名字的实现在哪"仍由槽里
 * 点名这条腿的供方答（ERB = `@kojo/plugin-erb-parser`，返回序与 `definition` 逐字相同）。
 * 宿主这一侧只差一个字面量——这正是"哪条腿在答"必须写在请求里的理由：合并成 `definition`
 * 就等于宿主替 kojo2 假装有实现面。
 */
export function readImplementationTargets(
  model: Monaco.editor.ITextModel,
  position: Monaco.Position,
  kernel: Kernel,
): DefinitionLocation[] {
  return readNameTargets(model, position, kernel, 'implementation');
}

/**
 * 两条"名字 → 落点"的读类腿共用的**编排**（换算 → 问槽 → 折回）。
 *
 * **跨文件声明**（K2 跨文件批）分两段问，顺序就是语义：
 * 1. 先按同文件判据问一遍——本地有落点就结束，快照一分钱不花；
 * 2. 本地没有**才**取项目快照（`projectFilesSnapshotOf`，与引用 / 改名同一条取数腿、
 *    同一组上限）并重问一次，供方据此到别的文件找同名声明。
 *
 * 快照只给"这条腿由槽供方应答"的语言（descriptor 的 `slotServices` 点名）：`projectFiles`
 * 这一格今天只有 kojo2 供方读，v1 方言由解析器原生应答、且 F12 远比 2.0 频繁——"每次按 F12
 * 都把整项目文本过一遍槽"是这里唯一要防的退化。
 * 索引缺席 / 取数失败 ⇒ 请求里不出现 `projectFiles`，行为与加这一格之前逐字相同。
 */
function readNameTargets(
  model: Monaco.editor.ITextModel,
  position: Monaco.Position,
  kernel: Kernel,
  kind: 'definition' | 'implementation',
): DefinitionLocation[] {
  const target = readTargetOf(model);
  if (!target) return [];
  const at = definitionRequestPointOf(model, target, position);
  if (at === null) return [];
  const contributions = kernel.slots.query('ui.editor.languageService');
  const base = {
    ...documentRequestFields(target.model, target.path, kernel.project.current()),
    line: at.line,
    column: at.column,
  };
  const request =
    kind === 'implementation'
      ? { kind: 'implementation' as const, ...base }
      : { kind: 'definition' as const, ...base };
  let locations = collectDefinitionLocations(contributions, request);
  if (locations.length === 0) {
    const snapshot = nameLegProjectSnapshotOf(target.model, target.path, kind);
    if (snapshot !== undefined) {
      locations = collectDefinitionLocations(contributions, {
        ...request,
        projectFiles: snapshot.files,
        projectFilesComplete: snapshot.complete,
      });
    }
  }
  return target.sugar ? foldLocationsToPreview(model, target, locations) : locations;
}

/** 2.0 的项目文件快照（`undefined` = 这门语言不用槽供方答这条腿 / 索引缺席 / 取数抛错） */
function nameLegProjectSnapshotOf(
  model: Monaco.editor.ITextModel,
  path: string,
  kind: 'definition' | 'implementation',
): Kojo2ProjectFilesSnapshot | undefined {
  try {
    // 判据是"这门语言的这条腿由**槽供方**应答"（descriptor 的 `slotServices` 点名），
    // 不是某个具体语言 id：v1 方言由解析器原生应答、一个字段都不读 `projectFiles`，
    // 替它们取快照就是白付"整项目文本过一遍槽"的钱。
    const slotServices = descriptorForLanguageId(model.getLanguageId())?.slotServices;
    if (slotServices === undefined || !slotServices.includes(kind)) return undefined;
    return projectFilesSnapshotOf(kojo2ProjectIndex, path);
  } catch {
    return undefined;
  }
}

/**
 * 引用腿（读类，与 `readDefinitionTargets` 同形状）：糖面换算到原文问一次，交回**源坐标**。
 *
 * `path` 一起交回是必要的而非顺手：糖面上的读类消费方（面板 / 状态栏）要知道这批结果是谁家的，
 * 而投影不是文件——要拿它去对文件就得先有这一格源路径（引用台账同样按这一格归属现算，
 * 见 `monaco/find-references.ts` 的 `landingPathOf`；调用方**不许**再抄一份"上次问的是谁"）。
 * 返回 `null` = 无主 / 没有可问的原文 / 映射缺席 / 这一行没有源行（调用方据此给空列表）。
 */
export function readReferences(
  model: Monaco.editor.ITextModel,
  position: Monaco.Position,
  kernel: Kernel,
): { readonly path: string; readonly locations: readonly EditorSymbolLocation[] } | null {
  const target = readTargetOf(model);
  if (!target) return null;
  const at = referenceRequestPointOf(model, target, position);
  if (at === null) return null;
  const locations = collectReferenceLocations(kernel.slots.query('ui.editor.languageService'), {
    kind: 'references',
    ...documentRequestFields(target.model, target.path, kernel.project.current()),
    line: at.line,
    column: at.column,
  });
  return {
    path: target.path,
    locations: target.sugar ? foldLocationsToPreview(model, target, locations) : locations,
  };
}

/**
 * 引用腿的**发问落点**（LAU-DUALLEG 车 3 分离出来的那一格宿主事实；共享槽腿经
 * `SlotServiceHost.askReferences` 拿它，旧桥腿那条路走的是**同一枚** `readTargetOf` +
 * `referenceRequestPointOf`——一条尺子两个消费方，不许有第二份），两侧问的必须是
 * **同一份文本、同一个位点**，否则"宿主腿让位"就等于把投影面上的 Shift+F12 换成静默没有。
 *
 * 三态的分工（少一格就误伤）：
 * - `ask` = 照这一格问（投影面上 = 它背后那份原文 + 换算过的存档位点）；
 * - `no-source` = 这一面**有主人**（屏幕上确实挂着某实例的投影）却没有可问的原文：映射缺席 /
 *   这一行没有源行 ⇒ 消费方交回空列表，绝不拿投影坐标去猜一份文件；
 * - `foreign` = 登记簿压根认不出这份 model（无主的游离 model、单测里的桩）⇒ 通道没有意见，
 *   消费方按屏幕上这一面自己问——与加这一格之前逐字相同。
 */
export function referencesAskOf(
  model: Monaco.editor.ITextModel,
  position: Monaco.Position,
): ReferenceAsk {
  const target = readTargetOf(model);
  if (target === null) {
    // 「投影换算不出来」与「压根不是宿主的面」必须分开：前者该闭嘴（交空表），
    // 后者该让调用方照自己那份问——把后者也判成前者，无主 model 上的查引用就整条静默。
    return sugarOwningPaneOf(model) === null ? { outcome: 'foreign' } : { outcome: 'no-source' };
  }
  const at = referenceRequestPointOf(model, target, position);
  if (at === null) return { outcome: 'no-source' };
  return {
    outcome: 'ask',
    model: target.model,
    path: target.path,
    line: at.line,
    column: at.column,
  };
}

/**
 * 引用腿的发问位点（LAU-4 引用腿，2026-10-31：ERB 判据搬进插件之后**只有宿主**做得了的
 * 那一步——投影面上的行列换算）。
 *
 * 原文面与既有一字不差（`sourcePointOf` 直通）。投影面上两条路：
 * - **点名了 `references` 槽腿的语言**（descriptor 的 `slotServices`，今天 = ERB）：与定义腿
 *   同一套**行尾对齐**（{@link definitionRequestPointOf}，单源 `erb-dim-navigation.ts` 的
 *   `surfaceRequestPointOf`）。供方那侧按"光标处那个记号"取词（函数名 / `#DIM` 声明名 /
 *   `$` 标签），列收成 1 只会问在行首谓词上 ⇒ 投影面上按 Shift+F12 会静默失灵；
 * - **其余语言**（v1 旧桥的 `.kojo1`）：保持"列收 1"（{@link sourcePointOf} 纪律②）——
 *   行为与搬家前逐字相同，不替糖线改口径。
 *
 * 为什么判据是 descriptor 而不是语言 id：本文件不认识具体语言名（M2 棘轮），"这条腿交给
 * 插件答"是 descriptor 已经写下来的事实（与 `nameLegProjectSnapshotOf` 同一形状）。
 */
function referenceRequestPointOf(
  model: Monaco.editor.ITextModel,
  target: ReadTarget,
  position: Monaco.Position,
): { readonly line: number; readonly column: number } | null {
  if (!target.sugar) return sourcePointOf(target, position);
  let named = false;
  try {
    named = descriptorForLanguageId(model.getLanguageId())?.slotServices?.includes('references') === true;
  } catch {
    named = false;
  }
  if (!named) return sourcePointOf(target, position);
  // 换算单源 `localLegPointOf`（与 `#DIM` 定义腿、`$` 标签腿同一枚），本层不另写一份行尾对齐
  const at = localLegPointOf(model, position);
  return at === null ? null : { line: at.line, column: at.column };
}

/** 文档大纲腿（吸顶与"转到符号"的数据源；糖面上折回预览行，两层消费方同一棵坐标一致的树） */
export function readDocumentSymbols(
  model: Monaco.editor.ITextModel,
  kernel: Kernel,
): EditorDocumentSymbol[] {
  const target = readTargetOf(model);
  if (!target) return [];
  const symbols = collectDocumentSymbols(kernel.slots.query('ui.editor.languageService'), {
    kind: 'documentSymbol',
    ...documentRequestFields(target.model, target.path, kernel.project.current()),
  });
  return target.sugar ? foldSymbolsToPreview(symbols, target.sugar.fold) : symbols;
}

/**
 * 折叠腿：档位与版本记忆化都判在**原文 model** 上（糖面问的就是那一篇），交回前把区间折回预览行。
 * 折完 `end <= start` 与重复区间由 `toMonacoFoldingRanges` 那道既有闸收口，本处不重抄判据。
 */
export function readFoldingRanges(
  model: Monaco.editor.ITextModel,
  kernel: Kernel,
): EditorFoldingRange[] {
  const target = readTargetOf(model);
  if (!target) return [];
  // B3h：2.0 的可折区间只有结构 worker 算得出（异步）。这一版快照在 ⇒ 随请求递下去由供方裁与答；
  // 不在 ⇒ 交空（`folds` 键不出现），供方按"这一版还没预取到"作答，**不在这里等**。
  const folds = kojo2FoldsSnapshotFor(target.model);
  const ranges = foldingRangesFor(target.model, target.path, kernel, folds);
  if (!target.sugar) return ranges;
  const fold = target.sugar.fold;
  const out: EditorFoldingRange[] = [];
  for (const range of ranges) {
    const startLine = fold(range.startLine);
    if (startLine === null) continue;
    out.push({ ...range, startLine, endLine: Math.max(startLine, fold(range.endLine) ?? startLine) });
  }
  return out;
}

/**
 * 行上注解腿：注解**画在预览面上** ⇒ 行号必须折回；`target` 那一位照旧留**源坐标**——点击落回
 * `editor.revealLocation`，那条腿的落点侧按同一张表换算（折两遍就会跳到别处）。
 * 折回后同一预览行上同一句话并成一条（供方的去重键是源行 + 文本，跨面换算会把它打散）。
 */
export function readCodeLenses(model: Monaco.editor.ITextModel, kernel: Kernel): EditorCodeLens[] {
  const target = readTargetOf(model);
  if (!target) return [];
  const lenses = codeLensesFor(target.model, target.path, kernel);
  if (!target.sugar) return lenses;
  const out: EditorCodeLens[] = [];
  const seen = new Set<string>();
  for (const lens of lenses) {
    const line = target.sugar.fold(lens.line);
    if (line === null) continue;
    const key = `${line}\u0000${lens.label}`;
    if (seen.has(key)) continue;
    seen.add(key);
    out.push({ ...lens, line });
  }
  return out;
}

/**
 * 行内提示腿：提示钉在预览面上 ⇒ 折行、列落行首（纪律②），落在同一格同一句话的并成一条
 * （源侧那几枚各自钉在某个实参之前，预览行没有那些实参的位置可言）。
 */
export function readInlayHints(
  model: Monaco.editor.ITextModel,
  kernel: Kernel,
  range?: Monaco.IRange,
): EditorInlayHint[] {
  const target = readTargetOf(model);
  if (!target) return [];
  // 窗口只在"问的就是屏幕上这份 model"时才可用（R1）：糖面下 `target.model` 是背后的
  // **原文**，Monaco 给的行号是预览坐标，两个坐标系不能混（混了就是把提示贴到别的行上）。
  const window = target.sugar === null && target.model === model ? range : undefined;
  const hints = inlayHintsFor(target.model, target.path, kernel, window);
  if (!target.sugar) return hints;
  const out: EditorInlayHint[] = [];
  const seen = new Set<string>();
  for (const hint of hints) {
    const line = target.sugar.fold(hint.line);
    if (line === null) continue;
    const key = `${line}\u0000${hint.label}`;
    if (seen.has(key)) continue;
    seen.add(key);
    out.push({ ...hint, line, column: 1 });
  }
  return out;
}

/** 签名腿：窗口取文落在**原文 model** 上（`SIGNATURE_LOOKBACK_LINES` 的回看行数是源侧事实） */
export function readSignatureHelp(
  model: Monaco.editor.ITextModel,
  position: Monaco.Position,
  kernel: Kernel,
): ResolvedSignature | null {
  const target = readTargetOf(model);
  if (!target) return null;
  const at = sourcePointOf(target, position);
  if (at === null) return null;
  return signatureHelpAt(target.model, { lineNumber: at.line, column: at.column } as Monaco.Position, kernel);
}

/**
 * 符号树（面包屑缓存那一棵，**源空间**）：跳转探针两条面共用。
 * 缓存键 = `(原文路径, 原文 model 版本号)` ⇒ 预览与原文两种面上存的是**同一份**源空间数据，
 * 撤下预览后照旧命中，不存在"把预览坐标系的树留在缓存里"这种串。
 */
function documentSymbolsCached(ctx: PaneCtx, target: ReadTarget): EditorDocumentSymbol[] {
  const versionId = target.model.getAlternativeVersionId();
  const cache = ctx.crumbTreeCacheRef.current;
  if (cache && cache.path === target.path && cache.versionId === versionId) return cache.symbols;
  const kernel = requireKernel();
  const symbols = collectDocumentSymbols(kernel.slots.query('ui.editor.languageService'), {
    kind: 'documentSymbol',
    ...documentRequestFields(target.model, target.path, kernel.project.current()),
  });
  ctx.crumbTreeCacheRef.current = { path: target.path, versionId, symbols };
  return symbols;
}

/* ========================================================================================
 * PS-4（2026-10-18 性能批）· 大文档 provider 缝的三件机制
 *
 * 尺子 = 真实语料之最那篇 **52,601 行 / 2.35 MB** 的 ERB（`docs/STATE.md` §二另记 99 万行级盘）。
 * 这一族 provider 的每一次请求都要把**整篇文档**抄成一份 JS 字符串再交给插件，而 Monaco 又在
 * **停笔 / 每次滚动 / 每次光标移动 / 每次波浪线刷新**后重新问一遍 ⇒ "整篇复制"是一等缺陷。
 *
 * 三条机制，各自对标 VSCode 消掉这一类成本的那一个机制：
 * ① **档位让路**（`editor.largeFileOptimizations` 所在的位置）：让路判在**请求之前**，档外一次
 *    都不扫；让路不许静默，由 `warnSeamDegradedOnce` 逐文件报一次（与 `ui-sugar-lift` 的
 *    `warnLargeOnce` 同纪律）。**折叠这一条的档位在 1020 止血批改过一次**：判据不再是本模块
 *    自立的 `LARGE_FILE_LINES`，而是档位表上 `folding` 那一条（`foldingEnabledForLineCount`），
 *    并按 VSCode 的 `FoldingLimitReporter` 补了"超额的那部分要说出来"这一格——见下面
 *    `foldingAffordable` 与 `capFoldingRanges` 两处注。
 * ② **版本记忆化**（tsserver 单文件增量失效所在的位置：内容没变就绝不重算）：
 *    `memoizedDocument` 按 `(真路径, alternativeVersionId, 项目引用, 贡献方条数)` 认文档，
 *    四项任一项变即重算。每一项都有必然性——少一项就是一次"把上一个项目 / 别份文件的
 *    解析结果搬到这一份上"的事故（`editorTables` 那条"索引每次现取"纪律在本批的等价物）。
 * ③ **区间窗口**（LSP 的 `textDocument/*` 都带 range 的那个形状）：签名帮助只取光标行往上
 *    `SIGNATURE_LOOKBACK_LINES` 行那一段，on-type 格式化只取触发行那一行
 *    （`monaco/kojo-format-range.ts` 的 `resolveRange` 那条腿）。
 *
 * 档位线一律**引用** `editor-options.ts` 那一张表（本模块不写第二个数字，也不再自己判一次）。
 * ==================================================================================== */

/**
 * 四条「整篇文档一次解析」腿各自的记忆化（`WeakMap` 以 model 为键：标签关掉、model 释放之后
 * 条目自然可回收，不需要额外的清理时机）。`let` 而不是 `const`：整套注册拆毁时
 * （`teardownGlobalProviders`）换一张新的，绝不让上一个 kernel 的解析结果活到下一次挂载。
 */
let foldingMemo = new WeakMap<Monaco.editor.ITextModel, DocumentMemoEntry<EditorFoldingRange[]>>();
let inlayHintsMemo = new WeakMap<Monaco.editor.ITextModel, DocumentMemoEntry<EditorInlayHint[]>>();
let codeLensesMemo = new WeakMap<Monaco.editor.ITextModel, DocumentMemoEntry<EditorCodeLens[]>>();
let codeActionsMemo = new WeakMap<Monaco.editor.ITextModel, CodeActionsMemoEntry>();

/** 一条「整篇文档一次解析」腿的记忆化键（四项缺一即可能把别的项目 / 别份文件的结论搬过来） */
interface DocumentMemoKey {
  readonly path: string;
  readonly versionId: number;
  readonly project: GameProject | null;
  readonly contributions: number;
  /**
   * 行窗口（R1，2026-10-28）：`0` = 整篇。
   *
   * 只有行内提示那条腿会填——它按 Monaco 的可视区取数，**不同窗口是不同的答案**，
   * 所以窗口必须进键（否则滚到下一屏会拿到上一屏那一份）。其余几条腿一律 `0`，
   * 键与加这一格之前逐字相同。
   */
  readonly windowFrom: number;
  readonly windowTo: number;
  /**
   * 折叠腿专用（B3h，additive）：请求随附的**结构快照**（数组身份即它的身份）。
   * 快照晚到（空 → 有）必须让记忆化重算一次，否则"这一版先答空、快照到了还继续答空"。
   */
  readonly folds?: readonly EditorFoldingRange[];
}

interface DocumentMemoEntry<V> extends DocumentMemoKey {
  readonly value: V;
}

/**
 * 折叠这一族的**档位**判据（1020 止血批改过一次，理由要说清）：
 *
 * PS-4 原本在这里自己按 `LARGE_FILE_LINES`（5,000 行）让路，而**同一批**在档位表上写的是
 * 「折叠留到 huge 才关……5k–50k 档一次 provider 调用实测远小于其余几条，不值这一刀」
 * （`ui/editor-options.ts` 的 `TIER_LARGE` / `TIER_HUGE`）。两份判据对不上的后果不是"慢一点"：
 * 编辑器注册了 foldingRange 供给器，Monaco 就**不再退回缩进折叠**（取证
 * `contrib/folding/browser/folding.js:67` 的 `_useFoldingProviders = foldingStrategy !== 'indentation'`
 * + `getRangeProvider()` 里"有供给器 ⇒ SyntaxRangeProvider"那一段），于是 5,000–49,999 行那份文件
 * 面上留着折痕、**一处也折不动**，唯一的信号是一条 `console.warn`（桌面壳里看不见）——
 * 铁律 4「inactive 必须可见」直接破。语料里约 6% 的文件正落在这一档。
 *
 * 现在**只有一份判据**：档位表上 `folding` 那一格（{@link foldingEnabledForLineCount}）。
 * 表说关（≥ 50,000 行）这边才让路，并且**关在选项上看得见**——`folding:false` 会让 Monaco
 * 把整条折叠槽撤掉，作者看到的是"没有折痕"，而不是"有折痕但折不动"。
 *
 * 判据留在**缝上**（不在 `monaco/kojo-folding.ts`）：那一层只做协议翻译，插件侧
 * `erb-parser/src/plugin.ts` 的 `erb-folding` 又明确写了"不按 lineCount 降级"——
 * 档位是宿主的产品判据，本批只在接线处立闸，不动任何供方口径。
 */
export function foldingAffordable(lineCount: number): boolean {
  return foldingEnabledForLineCount(lineCount);
}

/**
 * 一次交回的折叠区间**数量**上限。数字的出处与读数在 `editor-options.ts` 的
 * {@link FOLDING_MAX_RANGES}——**同一枚也进 Monaco 的 `foldingMaximumRegions`**：
 * 宿主先按这个数截并说出截了多少，Monaco 那边就再也截不到东西（它截是静默的）。
 *
 * 对标的是 VSCode 的 `FoldingLimitReporter` 那一格：大文件上它不杀供给器，而是**按数量**
 * 截并**把截了多少说出来**（那句 "folding was removed for N ranges because the file is too large"）。
 */
export { FOLDING_MAX_RANGES };

/** 折叠被按数量截了尾巴的那句话（{@link onFoldingCapChanged} 递给宿主；null = 没截） */
export interface FoldingCapNotice {
  readonly shownRanges: number;
  readonly droppedRanges: number;
}

/**
 * 每 (能力, 文件) 一次的降级告警去重表（超阈值整体清，与 `ui-sugar-lift` 同一手法）；
 * 另加一张"此刻哪几份文件的折叠被截了尾巴"的可见态 + 订阅表（宿主工具条那句人话读它）。
 * 两套都在 `teardownGlobalProviders` 里换新的，绝不留给下一个 kernel。
 */
let degradedSeams = new Set<string>();
let foldingCaps = new Map<string, FoldingCapNotice>();
const foldingCapListeners = new Set<(path: string, notice: FoldingCapNotice | null) => void>();

function warnSeamDegradedOnce(capability: string, path: string): void {
  const key = `${capability}\u0000${path}`;
  if (degradedSeams.has(key)) return;
  if (degradedSeams.size > 200) degradedSeams = new Set();
  degradedSeams.add(key);
  console.warn(
    `[editor-providers] ${capability}在这次请求里让了路（${path}）：这一档的编辑器选项本来就把它关了，全文级解析省着来`,
  );
}

/**
 * 订阅"折叠数量封顶"的可见态变化（EditorPane 的工具条徽章读它）。
 * 只在**状态真的变了**时通知；返回退订函数。
 */
export function onFoldingCapChanged(
  listener: (path: string, notice: FoldingCapNotice | null) => void,
): () => void {
  foldingCapListeners.add(listener);
  return () => {
    foldingCapListeners.delete(listener);
  };
}

/** 当前这份文件的折叠封顶态（没截过 = null）；宿主挂载时用它把已有状态补回来 */
export function foldingCapNoticeFor(path: string): FoldingCapNotice | null {
  return foldingCaps.get(path) ?? null;
}

function setFoldingCap(path: string, notice: FoldingCapNotice | null): void {
  const prev = foldingCaps.get(path);
  if (notice === null) {
    if (prev === undefined) return;
    foldingCaps.delete(path);
  } else {
    if (prev && prev.shownRanges === notice.shownRanges && prev.droppedRanges === notice.droppedRanges) return;
    foldingCaps.set(path, notice);
  }
  for (const listener of [...foldingCapListeners]) listener(path, notice);
}

/**
 * **按数量**给折叠封顶（而不是"文件大就一条都不给"）：超额时留下最靠前的那些块
 * （排序与 `toMonacoFoldingRanges` 同口径：起点升序、同起点终点降序 ⇒ 外层块在前），
 * 并把"截了多少"经 `setFoldingCap` 说出去。没超额就把上一条说法撤掉。
 */
function capFoldingRanges(path: string, ranges: EditorFoldingRange[]): EditorFoldingRange[] {
  if (ranges.length <= FOLDING_MAX_RANGES) {
    setFoldingCap(path, null);
    return ranges;
  }
  const kept = [...ranges]
    .sort((a, b) => a.startLine - b.startLine || b.endLine - a.endLine)
    .slice(0, FOLDING_MAX_RANGES);
  setFoldingCap(path, { shownRanges: kept.length, droppedRanges: ranges.length - kept.length });
  return kept;
}

/**
 * 一次请求的文档身份（记忆化的键）。`versionId` 取 `getAlternativeVersionId()`——与撤销栈
 * 同步的那个号：同一份内容必得同一个号，内容与号一一对得上（面包屑树那份缓存同口径）。
 */
function documentMemoKey(
  model: Monaco.editor.ITextModel,
  path: string,
  kernel: Kernel,
  contributions: number,
  window?: Monaco.IRange | null,
  folds?: readonly EditorFoldingRange[],
): DocumentMemoKey {
  return {
    path,
    versionId: model.getAlternativeVersionId(),
    project: kernel.project.current(),
    contributions,
    windowFrom: window ? window.startLineNumber : 0,
    windowTo: window ? window.endLineNumber : 0,
    folds,
  };
}

function sameDocumentKey(a: DocumentMemoKey, b: DocumentMemoKey): boolean {
  return a.path === b.path &&
    a.versionId === b.versionId &&
    a.project === b.project &&
    a.contributions === b.contributions &&
    a.windowFrom === b.windowFrom &&
    a.windowTo === b.windowTo &&
    a.folds === b.folds;
}

/** 记忆化本体：键合就交回缓存，否则算一次并记下（`compute` 里只许做纯取数） */
function memoizedDocument<V>(
  store: WeakMap<Monaco.editor.ITextModel, DocumentMemoEntry<V>>,
  model: Monaco.editor.ITextModel,
  key: DocumentMemoKey,
  compute: () => V,
): V {
  const hit = store.get(model);
  if (hit && sameDocumentKey(hit, key)) return hit.value;
  const value = compute();
  store.set(model, { ...key, value });
  return value;
}

/**
 * 折叠范围（PS-4 的①+②，1020 止血批把①的判据搬回档位表）：
 * 档位判在取文之前（**与编辑器选项同一份表**），档内按版本记忆化，交回前**按数量**封顶
 * 并把超额的那部分说出来。
 *
 * `folds`（B3h，可选）是 **2.0 的结构快照**：由预取器提前算好、按 model 版本缓存，
 * 随请求下传给供方（`ui.editor.languageService` 的 `foldingRange` 那一腿）。它进记忆化键
 * （数组身份）：快照晚到一次，这一腿就必须重算一次，否则"先答空、快照到了还答空"。
 * ERB / kojo1 恒不传（`undefined`），行为与加这一格之前逐字相同。
 *
 * 记忆化不改变任何判据：同一份 (文档, 项目, 贡献方) 的同一次问，答案本来就应当逐字相同
 * （供方是纯函数）。省掉的是 Monaco 在停笔 / 换 model / 改配置后重复问的那几次整篇拷贝。
 * 封顶放在记忆化**之外**：缓存命中也算一次"这一份文件此刻被截了没有"，可见态才不会
 * 停在上一份内容留下的那句话说（每次都判，但只有状态真变了才通知）。
 */
export function foldingRangesFor(
  model: Monaco.editor.ITextModel,
  path: string,
  kernel: Kernel,
  folds?: readonly EditorFoldingRange[],
): EditorFoldingRange[] {
  const lineCount = model.getLineCount();
  if (!foldingAffordable(lineCount)) {
    // 这一档的编辑器选项本来就把折叠关了（折叠槽整条不见 ⇒ 看得见）；这里的可见态一并清零，
    // 不许把"上一档截了尾巴"那句话留在已经没有折痕的面上。
    setFoldingCap(path, null);
    warnSeamDegradedOnce('折叠', path);
    return [];
  }
  const contributions = kernel.slots.query('ui.editor.languageService');
  const ranges = memoizedDocument(
    foldingMemo,
    model,
    documentMemoKey(model, path, kernel, contributions.length, null, folds),
    () =>
      collectFoldingRanges(contributions, {
        kind: 'foldingRange',
        ...documentRequestFields(model, path, kernel.project.current()),
        ...(folds === undefined ? {} : { folds }),
      }),
  );
  return capFoldingRanges(path, ranges);
}

/**
 * 行内提示（PS-4 的②+③；R1 2026-10-28 改成**按窗口取数**）。
 *
 * `window` 是 Monaco 这次问的那一段（可视区 ±30 行）。宿主把它下传给能按窗口取数的供方
 * （`inlayHintsWindowed`；ERB 方言那条腿），于是单价从"正比于行数"变成"正比于视口"，
 * 52,601 行 32.9 ms → 400 行窗口 **0.44–0.54 ms**——**体量闸因此对 ERB 消失**。
 *
 * 仍然下传的是**整篇文本**（不是窗口那一段）：供方带 `[SKIPSTART]…[SKIPEND]` 的跨行状态，
 * 从窗口中间起算会把屏蔽区里的行当代码行 ⇒ 凭空多出提示（错标比不标危险）。整篇文本是
 * "让供方能自证状态"的唯一办法；省掉的是逐行判读，不是这份文本。
 *
 * 但**光有文本还不够**：供方要跳到第 26,300 行，只能自己数换行（42 ns/行，实测 1.13 ms），
 * 这笔钱会把窗口化的收益吃掉一半。因此 `windowRangeOf` 连带把窗口首行的**行首偏移**
 * （model 的行首表，一次二分）一起下传——那是 R1 的第二刀，读数见 `references.ts` 的
 * `VisibleLineWindow.fromOffset`。
 *
 * 不能按窗口取数的腿（`.kojo1` 糖线整篇转译、`kojo2` 整篇 lex+parse）照旧吃体量档，
 * 而且**不传窗口**——传了只会让它们每换一屏重跑一遍整篇解析。
 */
export function inlayHintsFor(
  model: Monaco.editor.ITextModel,
  path: string,
  kernel: Kernel,
  window?: Monaco.IRange | null,
): EditorInlayHint[] {
  const lineCount = model.getLineCount();
  const languageId = model.getLanguageId();
  if (!inlayHintsAffordable(languageId, lineCount)) return [];
  const range = window !== undefined && window !== null && inlayHintsWindowed(languageId) ? window : null;
  const contributions = kernel.slots.query('ui.editor.languageService');
  return memoizedDocument(
    inlayHintsMemo,
    model,
    documentMemoKey(model, path, kernel, contributions.length, range),
    () =>
      collectInlayHints(contributions, {
        kind: 'inlayHint',
        ...documentRequestFields(model, path, kernel.project.current()),
        ...(range === null ? {} : { range: windowRangeOf(model, range) }),
      }),
  );
}

/**
 * 把 Monaco 的行窗口换成请求里的 `range`，并**顺带给出窗口首行的行首偏移**。
 *
 * 那一格偏移是 R1 的第二刀（2026-10-28）：供方要跳过窗口之前那几万行只能数换行，
 * 实测 42 ns/行 ⇒ 52,601 行文件的文末窗口光走位 2.2 ms。行首表本来就在 model 里
 * （`getOffsetAt` 一次二分，本机 52,601 行的量具上 ~1 µs），把它递给供方比让供方
 * 自己量便宜三个数量级。
 *
 * 行号先夹进 `[1, lineCount]`：Monaco 理论上不会给出界区间，但 `getOffsetAt` 越界会抛，
 * 而这里抛出去的代价是"整屏提示消失"——夹一下比信它便宜。
 */
function windowRangeOf(model: Monaco.editor.ITextModel, window: Monaco.IRange): EditorLineWindow {
  const startLineNumber = Math.min(Math.max(1, window.startLineNumber), model.getLineCount());
  return {
    startLineNumber,
    endLineNumber: window.endLineNumber,
    startOffset: model.getOffsetAt({ lineNumber: startLineNumber, column: 1 }),
  };
}

/**
 * 行上注解（PS-4 的②；R2 2026-10-28 撤掉体量档）：判据与两道**产出**护栏全在接线处，
 * 只把"同一篇没改过第二次"的那几次整篇拷贝挡掉（Monaco 在 model 切换 / 配置变化 /
 * 注册表变化后也会重新问一遍）。
 *
 * 体量档为什么能撤：语料最大那篇 **52,602 行整篇 5.8ms**，而门槛内最贵那篇 4,353 行要
 * 7.1–9.4ms——单价由定义数与索引查询决定，不是行数（见 `kojo-code-lens.ts` 头注读数表）。
 */
export function codeLensesFor(
  model: Monaco.editor.ITextModel,
  path: string,
  kernel: Kernel,
): EditorCodeLens[] {
  const lineCount = model.getLineCount();
  const contributions = kernel.slots.query('ui.editor.languageService');
  return memoizedDocument(codeLensesMemo, model, documentMemoKey(model, path, kernel, contributions.length), () => {
    const lenses = collectCodeLenses(contributions, {
      kind: 'codeLens',
      ...documentRequestFields(model, path, kernel.project.current()),
    });
    // 产出预算：**全有或全无**（缺席携带语义，不许用来表示"额度用完了"）
    return withinCodeLensBudget(lenses.length, lineCount) ? lenses : [];
  });
}

/**
 * 签名的两张宿主表（**运行时现取**，LAU-1031-SIG 收口到一处）：
 * ① adapter 调用协议（槽语义，`editorTables` 的 `callProtocol`）；
 * ② ERB 用户函数形参（解析器索引：按归一化名查定义、取 `params` 原文；多处定义取**第一条**
 *    命中的那枚——与搬家前 `signatureHelpAt` 内联闭包的口径逐字相同）。
 * 旧桥的 `signatureHelpAt`（kojo1）与插件供方的登记表 getter 共用这一份；取不到 = 该路零产出。
 */
export function erbSignatureTables(kernel: Kernel): ErbSignatureTables {
  const tables = editorTables(kernel);
  return {
    ...(tables.callProtocol ? { callProtocol: tables.callProtocol } : {}),
    paramsOf: (callee: string) => {
      try {
        const index = erbParserIndex(kernel);
        if (!index) return null;
        const ref = index.byName.firstOf(callee.toUpperCase());
        if (!ref) return null;
        const file = index.files.get(ref.filePath);
        const fn = file?.functions.find((f) => f.startLine === ref.startLine);
        return fn ? fn.params : null;
      } catch {
        return null;
      }
    },
  };
}

/**
 * 签名帮助（PS-4 的③）：**只取光标行往上那一段窗口**，整篇一次都不 copy。
 *
 * 等价性可证：`findCallSiteAt` 的向上收行有硬上限（`SIGNATURE_LOOKBACK_LINES`），
 * 窗口给的就是"上限那么多行 + 光标行"，它读到的行集合与整篇视角逐字相同；
 * 窗口更短只可能是文档本来就到顶（第一行往上没有了）。
 * 行号按窗口内坐标递进去（`resolveSignatureInText` 的 `lineNumber` 是**它拿到的那段文本**的行号）。
 */
export function signatureHelpAt(
  model: Monaco.editor.ITextModel,
  position: Monaco.Position,
  kernel: Kernel,
): ResolvedSignature | null {
  if (!Number.isFinite(position.lineNumber) || position.lineNumber < 1) return null;
  if (position.lineNumber > model.getLineCount()) return null;
  const tables = erbSignatureTables(kernel);
  const from = Math.max(1, position.lineNumber - SIGNATURE_LOOKBACK_LINES);
  const windowText = model.getValueInRange({
    startLineNumber: from,
    startColumn: 1,
    endLineNumber: position.lineNumber,
    endColumn: model.getLineMaxColumn(position.lineNumber),
  });
  return resolveSignatureInText(
    windowText,
    position.lineNumber - from + 1,
    position.column,
    tables.callProtocol,
    tables.paramsOf,
  );
}

/**
 * on-type / 选区格式化那条**窗口取文腿**（PS-4 的③）：只把要算的那几行交给规则层。
 *
 * 判据全在 `monaco/kojo-format-range.ts`（等价性钉子在那边与 `tests/ps4-provider-seams.test.ts`，
 * 单价差在 `tests/ps4-provider-seams.perf.test.ts`）。
 * 交回 `null` = 这次不适用 ⇒ 调用方自动退回整篇那条腿：
 * 糖视图的派生 model（行号不属于真文件）、认不出方言的语言、以及**`.kojo`**——后者的缩进单位
 * 探测与 `@` 原生块状态是文档级判据，窗口视角会数错（见 `kojo-format.ts` 区间格式化头注）。
 */
export function formatRequestWindowFor(
  model: Monaco.editor.ITextModel,
  startLine: number,
  endLine: number,
): FormatRequest | null {
  const path = owningPanePathOf(model);
  if (path === null) return null;
  const dialect = dialectForLanguage(model.getLanguageId());
  if (dialect !== 'erb') return null;
  const lineCount = model.getLineCount();
  const from = Math.min(Math.max(1, Math.trunc(startLine) || 1), lineCount);
  const to = Math.min(Math.max(from, Math.trunc(endLine) || from), lineCount);
  return {
    dialect,
    // P2-14：规则开关与整篇腿同一份偏好、同样**组请求时现读**（区间/打字规范化这两条入口
    // 此前漏了这一项，关掉的规则在窗口腿上静默失效）。
    rules: loadFormatRulesPref(),
    text: model.getValueInRange({
      startLineNumber: from,
      startColumn: 1,
      endLineNumber: to,
      endColumn: model.getLineMaxColumn(to),
    }),
  };
}

/** 💡 一次请求里登记过的动作（缓存命中时要把 id → 动作重新挂回反查表，命令才执行得了） */
interface CodeActionRegistration {
  readonly actionId: string;
  readonly action: EditorCodeAction;
}

/** 💡 那条腿的缓存键：文档身份四项 + 这一次的行 + 面上这几条波浪线的身份 */
interface CodeActionsMemoKey extends DocumentMemoKey {
  readonly line: number;
  /** 选区起止行（0 = 空选区；REFAC 提取函数批进键：换选区必须重算） */
  readonly selFrom: number;
  readonly selTo: number;
  readonly markers: string;
}

interface CodeActionsMemoEntry extends CodeActionsMemoKey {
  readonly actions: Monaco.languages.CodeAction[];
  readonly registrations: readonly CodeActionRegistration[];
}

/**
 * 波浪线身份串（💡 记忆化键的一部分）。
 *
 * 逐条取 `severity | 行 | 列 | 码 | 消息`——与 `kojo-code-action.ts` 的 `diagnosticKey`
 * 同一族字段（消息必须在内：两条同行同码不同消息的诊断在贡献方那里是两个问题）。
 * 单价 = O(本次请求区间内的 marker 条数)：standalone 已按请求区间求交
 * （vendor `standaloneLanguages.js:416`），所以它是"这一行的那几条"，不是全篇的波浪线。
 */
function markersDigest(diagnostics: readonly LineDecoration[]): string {
  return diagnostics
    .map((d) => `${d.severity}\u0001${d.line}\u0001${d.code ?? ''}\u0001${d.message}`)
    .join('\u0002');
}

/**
 * 💡 快速修复这一条腿（PS-4 的①②③里最便宜的那一种做法：**先判该不该问，再取文**）。
 *
 * 两道闸：
 * - **零波浪线 + ERB 方言 ⇒ 一条都不问**：这一族贡献方全部按"面上画着的那条红线"应答
 *   （`erb-structure-fix` 按 `code` + 行精确匹配、`convention-quickfix` 按 `diagnosticKey`
 *   求交，空诊断集必然空结果），而判据之前那次 `getValue()` 与插件里那次整篇
 *   `split('\n')` + 结构体检（`structure-fix.ts` 的 `buildStructureFixes`）是白付的。
 *   这一档**不减能力**：没有可修的红线时，改前改后都是零条动作。
 *   `.kojo` 现在走同一道闸：唯一的 `.kojo` 供方 `sugar-quickfix` 在零诊断时本就返回空
 *   （LIFT-2 删掉「改为语法糖写法」后，`.kojo` 上不再有不依赖波浪线的动作）。
 *   ⚠ 将来若给 ERB / `.kojo` 加**不依赖波浪线**的动作（重构族），这道闸要按语言/类别放行，别照抄本行。
 * - **同一篇没改过 + 同一行 + 同一组波浪线 ⇒ 结果照抄**：Monaco 的 💡 在每次光标移动
 *   与每次 marker 重发布后都会重新问（vendor `codeActionModel.js:30-31,44`，防抖 250ms），
 *   两次问之间文本没动过，答案必然逐字相同。缓存命中时把 `id → 动作` **重新挂回**
 *   `pendingActionsRef`，所以反查表被超阈值整体清理过也照样执行得了。
 *
 * **这条腿为什么不立 `LARGE_FILE_LINES` 那道档位闸**：折叠 / 注解 / 行内提示那三条是
 * "锦上添花"（没了我少看一点，面上还说得过去），而 💡 是**红线旁边唯一的出口**——
 * 大文件恰恰是最需要修结构的地方，按行数让路就是把作者的修复按钮按体量没收，
 * 而 Monaco 的动作列表没有列表头可以写"文件太大，这次不给"（codeLens 那条
 * "缺席携带语义 ⇒ 宁可整篇不给"的纪律在这里反过来成立：这里的缺席就是"没法修"）。
 * 于是这一族的"该不该付这一刀"由**有没有波浪线**判，而不是由行数判：
 * 实测同一篇 52,601 行的文档，零波浪线时改前白付中位 85–275 ms（本机两轮，满载更慢）、
 * 改后 0.002 ms（`tests/ps4-provider-seams.perf.test.ts`），有波浪线时那一次请求本来就该付。
 */
export function provideCodeActionsFor(
  model: Monaco.editor.ITextModel,
  range: Monaco.Range | undefined,
  context: Monaco.languages.CodeActionContext,
  ctx: PaneCtx,
  kernel: Kernel,
): Monaco.languages.CodeActionList {
  const path = ctx.filePathRef.current;
  if (!path) return { actions: [], dispose: () => undefined };
  const diagnostics = markersToDecorations(monaco, context.markers ?? []);
  // 非空选区：重构族动作不依赖波浪线（REFAC 提取函数批），零诊断也照常问槽；
  // 纯光标位置（空选区）仍走下面那道零诊断短路闸，既有 quickfix 口径逐字不变。
  const hasSelection =
    range !== undefined &&
    (range.startLineNumber !== range.endLineNumber || range.startColumn !== range.endColumn);
  if (
    diagnostics.length === 0 &&
    !hasSelection &&
    descriptorForLanguageId(model.getLanguageId())?.languageServices === true
  ) {
    return { actions: [], dispose: () => undefined };
  }
  const pending = ctx.pendingActionsRef.current;
  // 超阈值整体清理（长期运行不至于无限增长）；id 单调递增，绝不复用
  if (pending.size > 500) pending.clear();
  const contributions = kernel.slots.query('ui.editor.codeAction');
  const line = range?.startLineNumber;
  const selection = hasSelection && range ? { startLine: range.startLineNumber, endLine: range.endLineNumber } : undefined;
  const key: CodeActionsMemoKey = {
    ...documentMemoKey(model, path, kernel, contributions.length),
    line: line ?? 0,
    selFrom: selection?.startLine ?? 0,
    selTo: selection?.endLine ?? 0,
    markers: markersDigest(diagnostics),
  };
  const hit = codeActionsMemo.get(model);
  if (
    hit &&
    sameDocumentKey(hit, key) &&
    hit.line === key.line &&
    hit.selFrom === key.selFrom &&
    hit.selTo === key.selTo &&
    hit.markers === key.markers
  ) {
    for (const { actionId, action } of hit.registrations) pending.set(actionId, action);
    return { actions: hit.actions, dispose: () => undefined };
  }
  const registrations: CodeActionRegistration[] = [];
  const actions = collectCodeActions(
    contributions,
    {
      path,
      text: model.getValue(),
      project: kernel.project.current(),
      lineCount: model.getLineCount(),
      ...(line !== undefined ? { line } : {}),
      ...(selection !== undefined ? { selection } : {}),
      // B9：本次请求对应的**当前波浪线**（Monaco 的 standalone 包装层已按区间求交填好
      // `context.markers`）⇒ 贡献方按 `code` 精确应答，零 marker = 这个区间本来就没红线
      diagnostics,
    },
    {
      register: (contributionId, action) => {
        const actionId = `${ctx.paneId}:${contributionId}#${++ctx.actionSeqRef.current}`;
        pending.set(actionId, action);
        registrations.push({ actionId, action });
        return actionId;
      },
      markerDataFor: (action) => actionDiagnostics(monaco, model, action),
    },
    CODE_ACTION_COMMAND,
  );
  codeActionsMemo.set(model, { ...key, actions, registrations });
  return { actions, dispose: () => undefined };
}

/**
 * 幽灵文本（内联补全）的**宿主事实**（IC 批 A 车道，2026-10-27）。
 *
 * 一次问槽要知道的六件事，全部从**既有登记簿**取，本模块不另建第二套"谁在屏上"的账：
 * - 归属实例：`owningPaneOf` / `sugarOwningPaneOf` 两条相反判据**都要问**——前者答"有没有可写
 *   的原文主人"（投影答无），后者答"它是不是投影面"。幽灵文本是**写**动作，所以在投影面上
 *   必须整条沉默；但"这份 model 有没有主人"仍然要认后者，否则投影那一面连"该沉默"都不知道。
 * - 只读 / 焦点 / 多光标 / 选区：都取**此刻的编辑器**（分屏 = 每实例各一份，别用全局焦点位）。
 * - 项目：`kernel.project.current()`；没开项目 = `null`，供方按"无事实"降级（契约明文：
 *   绝不回落到任何默认方言）。
 *
 * 返回 `null` = 这份 model 在宿主这里没有主人（隐藏池里的 / 别的应用面的）⇒ 一次都不问。
 */
function inlineCompletionFacts(model: Monaco.editor.ITextModel): InlineCompletionFacts | null {
  const ctx = owningPaneOf(model) ?? sugarOwningPaneOf(model);
  if (!ctx) return null;
  const editor = ctx.editorRef.current;
  if (!editor) return null;
  const path = ctx.filePathRef.current;
  const selections =
    (typeof editor.getSelections === 'function' ? editor.getSelections() : null) ?? [];
  let readOnly = true;
  let focused = false;
  let project: GameProject | null = null;
  try {
    readOnly = editor.getOption(monaco.editor.EditorOption.readOnly) === true;
    focused = editor.hasTextFocus() === true;
    project = requireKernel().project.current();
  } catch {
    // 内核还没就绪 / 编辑器已 dispose ⇒ 不猜，整条沉默（这一次不问任何供方）
    return null;
  }
  return {
    path: path || null,
    derivedView: ctx.sugarModelRef.current === model,
    readOnly,
    focused,
    multiCursor: selections.length > 1,
    selectionActive: selections.some((s) => !!s && !s.isEmpty()),
    project,
  };
}

let globalsInstalled = false;
const globalDisposers: Monaco.IDisposable[] = [];

/**
 * Peek 未打开文件的租约（1020 编辑器体感批，项 7）：与全局 provider **同生共死**。
 *
 * 惰性建（第一次真需要隐藏 model 时才建）：`acquire` 要 kernel，而 kernel 在装配之后才存在。
 * 拆毁时机与 provider 同一处（`teardownGlobalProviders`）——上一套注册留下的租约若活到下一个
 * kernel，那些 model 就挂在池里没人放（池的引用计数是 app 级单例的账，不随换项目清零）。
 */
let peekLeases: PeekLeases | null = null;
const peekLeasesOf = (): PeekLeases =>
  peekLeases ??= createPeekLeases({
    acquire: (path) => editorModelPool.acquire(requireKernel(), path),
    release: (path) => {
      editorModelPool.release(path);
    },
  });

/**
 * 「这个目标文件有没有 model 可 Peek」（D4 判腿与构造链接两条腿共用的问法）：
 * 先问全部组的**打开表**（开着的标签 = 权威，那份 model 正被编辑器显示），
 * 打不开表才问 Peek 租约（项 7 补的那一层）。顺序反了会把"作者刚关掉的那一份"
 * 当成 peek 目标——池按路径共享同一份 model，租约里留着的那份就是打开表里的那份。
 */
const modelForPeekPath = (path: string): Monaco.editor.ITextModel | undefined =>
  openModelAcrossGroups(path) ?? (peekLeases?.modelFor(path) ?? undefined);

/** URI → 宿主路径（opener 反查）：打开表优先，问不到再看租约（隐藏 model 的 URI 就是 `Uri.file(path)`） */
const pathForPeekUri = (uri: string): string | undefined =>
  pathForUriAcrossGroups(uri) ?? (peekLeases?.pathOfUri(uri) ?? undefined);
/** Monarch 词表等模块级资源的实例引用计数（最后一个实例退场才清） */
let erbWordsUsers = 0;
let lastWordsKey = '__unset__';

/**
 * 全局 provider 的**单次注册**（SPLIT-1 多实例基座）：standalone Monaco 的
 * `monaco.languages.*` provider / `registerCommand` / 跳转探针都是模块级单表，
 * 每个实例各注册一份 = 补全候选成对重复、命令解析错组。这里只在首个实例挂载时
 * 注册一次；各 resolve 回调收到 `model` 后经 `owningPaneOf` 反查归属实例再读它的
 * ref——单实例时与旧版（闭包直读自身 ref）逐字等价，多实例时按"model 在哪组编辑器
 * 上活动"分派。最后一个实例退场时整体拆毁（`disposeGlobalProviders`）。
 *
 * **全有或全无**（缺陷 2）：注册序列里每一枚成功建立**立即**进入 `globalDisposers`
 * （`globalDisposers.push(...)` 逐枚写在注册点上，不是收尾一次性并入）；任一枚注册抛错时
 * 把**已登记的**逐枚拆掉、清空登记表、复位 `globalsInstalled` 后**重新抛出**。半途失败绝不
 * 留 `globalsInstalled = true`——否则每次 EditorPane 挂载都被开头那道门挡住、永不重试，
 * 补全 / 💡 / 悬停 / 改名整批 provider 就此静默永久缺失（铁律 4：内核不静默，宿主同样不静默）。
 *
 * `options`（additive；旧调用方零改动）= 宿主组合根交进来的**注入面**，见
 * {@link GlobalProviderOptions}。注入只在该门第一次放行时收下（`globalsInstalled` 之后
 * 再调用是空转），但 getter 本身每轮请求重问 ⇒ 项目开闭不要求重装 provider。
 */
export function ensureGlobalProviders(options: GlobalProviderOptions = {}): void {
  if (globalsInstalled) return;
  // 置位只为挡住同一批挂载里的重入；抛错路径由下面 catch 撤回（见模块内"全有或全无"注）。
  globalsInstalled = true;
  const kojo2Adapter = options.kojo2Adapter;
  /**
   * B2c：把 2.0 adapter 的来源**登记进语言面库**（`@kojo/kojo-lang/adapter-source`）。
   *
   * 为什么要有这一行：`game.adapter` 槽里那枚是 v1 契约对象（没有 `eventCatalog` /
   * `kojo2.foreachCollections`），而那个**服务键**全仓没有任何插件 provide 过——
   * 于是插件（`@kojo/plugin-kojo-lang`）在"要 2.0 adapter 事实"这件事上无路可走。
   * 登记表是那条路：宿主是唯一持有者，交出一枚 getter，插件在请求时问一次。
   *
   * 与 `kojo2Adapter` 注入面**同源**（同一个 `options`）：一处登记，两条腿（宿主自己的
   * provider 与插件）拿到的是**同一枚实例**。注销挂在全局 disposer 上，卸载后不留登记。
   */
  if (kojo2Adapter !== undefined) {
    // 登记表交回的是**注销函数**（`() => void`），这里包成 `IDisposable` 与其余句柄同形。
    const unregister = registerKojo2AdapterSource(() => {
      try {
        return kojo2Adapter() ?? null;
      } catch {
        return null;
      }
    });
    globalDisposers.push({ dispose: unregister });
  }
  /**
   * LAU-1031-SIG（签名判据搬家批）：把 ERB 签名的两张宿主表**登记进语言面库**
   * （`@kojo/erb-lang/signature` 的取表缝，范式照上一条 `adapter-source`）。
   *
   * 为什么要有这一行：两张表（adapter 调用协议 + 解析器索引形参）只有宿主组合根拿得到，
   * 而这条腿的答案现在由插件（`@kojo/plugin-erb-lang` 的 `erb-signatureHelp`）作答。
   * getter 每次请求现取（`requireKernel()` 在装配期之后，内核已就位）；取表抛错被登记表
   * 吞成"这一枚取不出"⇒ 空表 ⇒ 供方如实答"没有可证明的签名"，**不猜**。
   * 与旧桥的 `signatureHelpAt` 共用同一份 `erbSignatureTables`——kojo1 与 ERB 拿到的是**同两张表**。
   */
  const unregisterErbSignature = registerErbSignatureSource(() => erbSignatureTables(requireKernel()));
  globalDisposers.push({ dispose: unregisterErbSignature });
  /**
   * B3 收口最后一格：把**两面**（adapter + backend）的现取入口也登记进语言面库
   * （`@kojo/kojo-lang/diagnostics`，插件侧的文档级诊断按文件路径问一次）。
   *
   * 为什么两面要一起登记而不是各登一枚：core 会拿 A 游戏的事件目录去问 B 游戏的落点，
   * 产出一个"语法全对、语义属于另一个游戏"的 ERB——这种半对半错比两半都缺更危险。
   * 组合根的组合（`kojo2SurfaceForProject`）只在两张登记簿同一把键都命中时才给结果，
   * 这里不再做任何跨表拼装，只把那份**同源**的结论原样转交。
   */
  const kojo2Surface = options.kojo2Surface;
  if (kojo2Surface !== undefined) {
    const unregister = registerKojo2SurfaceSource((filePath) => {
      try {
        return kojo2Surface(filePath) ?? null;
      } catch {
        return null;
      }
    });
    globalDisposers.push({ dispose: unregister });
  }
  /**
   * SDK B4：把"从哪里拿 Monaco 语言面"登记进宿主落点，并补一轮 apply。
   *
   * 三条口径与上面那张登记表一致：**用时现取**（不缓存槽数组，插件重注册立刻生效）、
   * **零登记不猜**（取不到就交给落点的退化分支）、**注销只撤自己**。
   * `requireKernel()` 在极端时序下（组合根早于 kernel 建立）会抛 ⇒ 这里咽成空表，
   * 由落点说一条"没有供方"的 warn；下一轮挂载再取。
   *
   * 为什么登记完**马上**再 apply 一次：`kojo2` 的语言认领发生在 descriptor 注册（EditorPane
   * 模块顶层，一次性），而 `@kojo/plugin-kojo-lang` 是 bootstrap 里的动态 import ⇒ 可能晚于
   * 它。落点按 (实例, 语言, 副) 记台账，重复 apply 是空转，不会把 provider 装两遍。
   */
  const monacoLanguageSurfaceGetter =
    (): readonly MonacoLanguageContribution[] => {
      try {
        return requireKernel().slots.query('ui.monaco.language');
      } catch {
        return [];
      }
    };
  registerMonacoLanguageSurfaceSource(monacoLanguageSurfaceGetter);
  globalDisposers.push({
    dispose: () => unregisterMonacoLanguageSurfaceSource(monacoLanguageSurfaceGetter),
  });
  applyAllMonacoLanguageSurfaces(monaco);
  try {
    // 💡 CodeAction 宿主适配（槽 `ui.editor.codeAction`，P3b）：宿主只做 Monaco 协议
    // 转换（registerCodeActionProvider），动作产出全在插件（纯函数 provideActions）；
    // 执行经 registerCommand 落地，command 参数用 id 反查 pendingActionsRef（参数须可
    // 序列化，且避免闭包捕获过时文本）。
    globalDisposers.push(monaco.editor.registerCommand(CODE_ACTION_COMMAND, (_accessor, actionId: string) => {
      const sep = actionId.indexOf(':');
      // 动作 id 首段 = 归属实例（provideCodeActions 生成时打上的前缀）：反查活实例档案
      const ctx = sep > 0 ? livePanes.get(actionId.slice(0, sep)) : undefined;
      const action = ctx?.pendingActionsRef.current.get(actionId);
      if (!action) return;
      const ed = ctx?.editorRef.current ?? null;
      // 有 `edits` 的动作 = **改文本本身**（可撤销）：宿主直接落地，不再走 `run`
      //（两者语义不同，见 `EditorTextEdit` 契约；`.kojo` 快速修复走这条）。
      // 糖视图下 `ed.getModel()` 是只读糖 model：编辑无处可落（applyTextEdits 会改到派生物
      // 而非原文），直接跳过，避免"改了却不在真文件里"。
      //
      // P2-14 起**先预览、确认才落**：不再直接 `applyTextEdits`，而是算出预览文本
      // （与落地同一套夹取/降序规则，见 `quick-fix-preview.ts`）、登记待确认条目、
      // 打开预览 overlay。用户可感知的行为变化：`Ctrl+.` / 💡 里的改文本动作，Enter 现在
      // 是"开预览"，预览里 Enter = 应用、Esc = 取消（取消一个字符都不写）。
      if (action.edits && action.edits.length > 0 && ed && !ctx?.sugarModelRef.current && ed.getModel()) {
        const model = ed.getModel()!;
        const originalText = model.getValue();
        pushPreview({
          paneId: ctx!.paneId,
          actionId,
          title: quickFixPreviewTitle(action),
          languageId: model.getLanguageId(),
          originalText,
          previewText: previewTextFor(originalText, action.edits),
          edits: action.edits,
        });
        requireKernel().bus.emit('ui.overlay.open', {
          id: QUICK_FIX_PREVIEW_OVERLAY_ID,
          source: 'host:quick-fix-preview',
        });
        return;
      }
      const line = ed?.getPosition()?.lineNumber;
      void action.run({
        project: requireKernel().project.current(),
        activeFile: ctx?.filePathRef.current,
        ...(line !== undefined ? { line } : {}),
      });
    }));
    // 一等语言（descriptor 声明 languageServices）共用这一枚 provider；新增语言零改动
    const codeActionLanguages = languageDescriptors()
      .filter((descriptor) => descriptor.languageServices === true)
      .map((descriptor) => descriptor.id);
    globalDisposers.push(monaco.languages.registerCodeActionProvider(
      codeActionLanguages,
      {
        provideCodeActions: (model, range, context) => {
          const ctx = owningPaneOf(model);
          // 只对当前活动标签的 model 供动作（后台 model 的 provider 调用不响应）；
          // 糖视图下挂的是只读糖 model，不供任何 CodeAction（编辑落点无真文件可依）。
          if (!ctx || !ctx.filePathRef.current) {
            return { actions: [], dispose: () => undefined };
          }
          // PS-4：两道闸（零波浪线的方言请求不问供方 / 同一篇同一行同一组波浪线照抄上次）
          // 与取数全在 `provideCodeActionsFor`（判据与等价性钉子见那里 + `tests/ps4-*.test.ts`）
          return provideCodeActionsFor(model, range, context, ctx, requireKernel());
        },
      },
      // B9：类别声明走 metadata（Monaco 用它决定 `Ctrl+.` 这条 only=quickfix 的
      // 显式请求要不要调用本 provider，并写进 `supportedCodeActions` 上下文键）
      { providedCodeActionKinds: PROVIDED_CODE_ACTION_KINDS },
    ));
    // 悬停中文名（ZH-F2）：只读显示，光标下的原生记号 → 中文名。表按当前项目 adapterId
    // **运行时**现取（`editorTables`），查不到即不显示（**不猜**）。与 CodeAction 同款隔离。
    // 第三参 = 本文件身份的换算：投影那份 `inmemory://sugar/…` 的 URI 在索引里对不到任何文件，
    // `#DIM` 声明那一路于是在预览面上静默；原文面回 `null` ⇒ 沿用 `model.uri`，逐字不变。
    globalDisposers.push(installHover(monaco, () => editorTables(requireKernel()), previewSourcePathOf));
    // 预处理条件块「被裁支压暗」（A5 / P0-3 尾巴）：判据在插件
    // （`collectPreprocDeadRanges`，与 Emuera `ErbLoader.PPState` 逐条对齐），
    // 宿主这一层只把区间翻成装饰，**不重新解释 `[IF xxx]`**。
    //
    // 索引重建 / 项目切换后重算一次：宏集是从索引的 `#DEFINE` 来的，索引一换就得重判。
    // 这枚订阅**必须惰性**——`ensureGlobalProviders` 在没有内核实例的场合也会被调用
    // （接线层单测、欢迎页早注册），注册期 `requireKernel()` 会把整批 provider 一起带崩
    // （正是本文件缺陷 ②「半途抛错 = 全有或全无」那种失效）。`index` 只在真出现编辑器、
    // 真算装饰时才被叫，那时内核一定在 ⇒ 订阅挂在它首次被取用那一刻，之后幂等。
    let unsubPreprocDim: (() => void) | null = null;
    const erbPreprocDim = installErbPreprocDim({
      // 让位阈值与语义着色同一档（huge 边界；本模块不引 editor-options，PS-10 闸）
      maxLines: HUGE_FILE_LINES,
      index: () => {
        const kernel = requireKernel();
        if (unsubPreprocDim === null) {
          unsubPreprocDim = kernel.bus.on('kojo.functionChanged', () => erbPreprocDim.refresh());
        }
        return erbParserIndex(kernel);
      },
    });
    globalDisposers.push(erbPreprocDim);
    // 拆毁时把"已订阅"这道闸复位：回滚 / 重挂（缺陷 ② 的重试路径）之后要能重新订一次，
    // 否则新一枚 provider 永远收不到 `kojo.functionChanged`，压暗会停在旧宏集上。
    globalDisposers.push({
      dispose: () => {
        unsubPreprocDim?.();
        unsubPreprocDim = null;
      },
    });
    // 转到定义（2026-10-15 语言服务批）：宿主只做 Monaco 协议翻译——光标位置进、目标位置出；
    // "那个名字是什么、定义在哪"全在 `ui.editor.languageService` 槽（ERB 由解析器答、
    // `.kojo` 由糖线答）。跨文件跳转不新造机制：发 `editor.revealLocation`（宿主既有通道，
    // App 据此开文件、编辑器据此滚动）——与 codeAction 的"宿主零业务"同一分层。
    // D4（2026-10-15 Peek 批）追加两条腿：目标在同文件/已开标签时**返回真 LocationLink**
    // （Monaco 的 `Alt+F12` Peek 与就地跳都以这份返回为数据源），其余情形照旧发事件。
    // 转到定义与跳到实现**共用同一条落地腿**（W9：`planDefinitionJump` / `toDefinitionLinks` /
    // `clampRevealPosition` 是与语言无关的落点判据），但**取数各发各的 `kind`**
    // （ERB-PARITY G3：definition / implementation 两条槽腿；旧写法把两条 Monaco provider
    // 接到同一个 `kind: 'definition'` 请求上，等于宿主替语言决定"实现"是什么）。
    const resolveDefinitionTargets = (
      model: Monaco.editor.ITextModel,
      position: Monaco.Position,
    ): DefinitionLocation[] => readDefinitionTargets(model, position, requireKernel());
    // 判据腿登记（DEBUG-SEMANTIC-PROBE 批）：调试面量"这里有没有答案"要问**判据**，不能问
    // provider 通道——后者拿到跨文件目标时是"发事件跳过去 + 返回 undefined"，与"真没有定义"
    // 在返回值上同形（PITFALLS 305）。两条腿都是纯读，与下面两枚 provider 共用同一份实现。
    registerSemanticLegs({
      definition: resolveDefinitionTargets,
      references: (model, position) => readReferences(model, position, requireKernel()),
    });
    globalDisposers.push(installDefinitionProvider(monaco, {
      resolve: resolveDefinitionTargets,
      navigate: (location) => {
        // W9 判据①：载荷一律由 `revealLocationOf` 构造（六条腿同一个出口，列与区间同源）
        requireKernel().bus.emit(
          'editor.revealLocation',
          revealLocationOf(
            { path: location.filePath, line: location.line, column: location.column, span: location.span },
            '转到定义',
          ),
        );
      },
      // NAV-1（2026-10-20）：同文件 F12 / Ctrl+Click / Peek 回车由 Monaco 缺省 handler 就地
      // 跳完（含 symbolHighlight 高亮动画），**这里只发"跳过了"的事实**——与 `navigate`
      // 的"请跳"相反；App 订阅 `editor.navigated` 后只 pushNav，不得再定位（跳两次）。
      recordInPlaceNavigation: (location) => {
        // 载荷仍由 `revealLocationOf` 构造（列/区间同源）；`line` 在这里补成必填——
        // `DefinitionLocation.line` 本来就是必填，事件契约只是不接受"没有行的导航"。
        const payload = revealLocationOf(
          { path: location.filePath, line: location.line, column: location.column, span: location.span },
          '转到定义',
        );
        requireKernel().bus.emit('editor.navigated', { ...payload, line: location.line });
      },
      // D4（Peek 就地预览）两条腿的判据都来自**全部组**的打开表（`openModelAcrossGroups` /
      // 路径，值 = 那份 model），路径比较一律走 `matchOpenedPath` 的 `pathKey` 口径
      // （HK-7：平台原样路径与宿主键在 Windows 上分隔符/大小写不一致，裸字符串比会静默判不上）：
      // - openModelFor：目标文件是否**已经开着**（开着 ⇒ 有 model ⇒ Monaco 能给 Peek 显示）；
      //   项 7 起再叠一层 Peek 租约：没开着的目标也能现取一份隐藏 model 进列表；
      // - pathForUri：Monaco 的跨 model 跳转请求（opener）反回宿主路径，落回同一条
      //   `editor.revealLocation` 通道——不新造第二套导航机制。
      openModelFor: modelForPeekPath,
      pathForUri: pathForPeekUri,
      peekTarget: (path) => peekLeasesOf().peek(path),
    }));
    // 文档大纲（B3）：同一枚 `ui.editor.languageService` 槽的第二个判别成员。宿主照旧只做
    // 协议翻译——"这篇文档有哪些层"全在插件（ERB 给函数与声明、`.kojo` 给时机/段/分支）。
    // 这份树同时是**粘性滚动**的贴顶来源（吸顶显示"当前在哪个函数 / 哪个时机块里"），
    // 所以两面的行号都必须落在**屏幕上这一面**：原文面直通，糖面按 `sugarLineMapRef` 折回预览行。
    globalDisposers.push(installDocumentSymbolProvider(monaco, {
      resolve: (model) => readDocumentSymbols(model, requireKernel()),
    }));
    // 签名帮助（B5 形参槽语义 + R5 跨行 / ERB 形参签名）：唯一真源两层——
    // ① adapter 的调用协议表（槽语义）；② 协议不认识时的 ERB 用户函数形参（解析器索引
    // `erb.parser`，按归一化名查定义取 `params` 原文）。两层都运行时现取（表随项目开闭
    // 重建，缓存会把上一个项目的表带过来）；都缺席 / 都不认 ⇒ 不应答，**不猜**。
    // 跨行：`resolveSignatureInText` 从光标行向上收未闭合括号（窗口封顶），最内层括号
    // 语义与单行同源。糖面把光标位点换成源位点后照常应答（只读呈现，不落一个字节）。
    globalDisposers.push(installSignatureHelp(monaco, {
      resolve: (model, position) => readSignatureHelp(model, position, requireKernel()),
    }));
    // 折叠范围（D3）：同一枚 `ui.editor.languageService` 槽的第三个判别成员。ERB 原文不缩进，
    // Monaco 的缩进折叠在其上几乎无效——注册供给器后 `foldingStrategy: auto` 自动改走这里。
    // 应答判据与大纲逐字同款：折的是**屏幕上这一面**的行号（糖面折回预览行，折不回的区间不给）。
    // PS-4：档位 + 版本记忆化都判在取文之前，落点 = 原文 model（糖面问的就是那一篇），
    // 让"停笔 → Monaco 重问一遍"不再等于"整篇再 copy 再扫一遍"（判据见 `foldingRangesFor`）。
    globalDisposers.push(installFoldingRangeProvider(monaco, {
      resolve: (model) => readFoldingRanges(model, requireKernel()),
    }));

    // 结构化着色（B6，作者面叫「名字按用途着色」）：同一枚 `ui.editor.languageService` 槽的
    // 第六个判别成员。宿主照旧只做协议翻译——"这个名字在这里是定义、形参槽还是引用"
    // 全在插件（ERB 由解析器答、`.kojo` 由表层 DSL 线答），本层一个 ERB / 糖名词都不认识。
    // 应答判据与大纲/折叠逐字同款：糖 model 的行号属派生物，着色它就是把颜色画到
    // 一份不存在的文本上。开关**不在这里判**：Monaco 的 `editor.semanticHighlighting.enabled`
    // 关着时根本不会问 provider（见 `semantic-color-pref.ts`），这里只留大文件那一道降级闸。
    globalDisposers.push(installSemanticTokensProvider(monaco, {
      resolve: (model, window) => {
        // 着色是**纯显示**职责：跟着"此刻屏幕上那份 model"走，派生糖视图同样要上色。
        // 故这里**不能**用 `owningPaneOf`——它把糖 model 判 null 是为拦 definition/rename/hover
        // 等"导航"作用在派生行号上，误伤到着色 ⇒ .kojo 预览关键词高亮全灭。
        // 糖 model 显示的是 kojo1 投影：以封存源路径派发，让 kojo 语义腿命中这份文本
        // （`resolveSugarTarget` 只认 `.kojo1`），同时 ERB 语义腿因扩展名不符自然跳过，无冲突。
        let ctx: PaneCtx | null = null;
        let isSugarModel = false;
        for (const c of livePanes.values()) {
          const ed = c.editorRef.current;
          if (!ed || ed.getModel() !== model) continue;
          ctx = c;
          isSugarModel = c.sugarModelRef.current === model;
          break;
        }
        if (!ctx) return [];
        const realPath = ctx.filePathRef.current;
        if (!realPath) return [];
        // LAU-3b-FLIP：`.kojo` 归 2.0 之后，糖投影的源形态是 `.kojo1`
        // （`.kojo1` 源文件本身原样派发；"把 ERB 显示成糖"那种派生才把路径改写成 `.kojo1`）。
        const path = isSugarModel
          ? realPath.toLowerCase().endsWith(KOJO_LEGACY_SOURCE_EXTENSION)
            ? realPath
            : realPath.replace(/\.[A-Za-z0-9]+$/, KOJO_LEGACY_SOURCE_EXTENSION)
          : realPath;
        const lineCount = model.getLineCount();
        if (!shouldComputeSemanticTokens(lineCount)) return [];
        const kernel = requireKernel();
        // B3 语义收口：2.0 的结构捕获由宿主预取（`monaco/kojo2-semantic.ts`），这一版快照在
        // ⇒ 随请求递下去由供方裁与答；不在 ⇒ 交空（`captures` 键不出现），**不在这里等**。
        const captures = kojo2SemanticCapturesFor(model);
        return collectSemanticTokenSpans(kernel.slots.query('ui.editor.languageService'), {
          kind: 'semanticToken',
          ...documentRequestFields(model, path, kernel.project.current()),
          ...(captures === undefined
            ? {}
            : { captures: captures.captures, capturesComplete: captures.complete }),
          // R3：宿主只在**变更行窗口**下传（`kojo-semantic-tokens` 的会话层决定给不给）。
          // 行首偏移的理由与行内提示同一条：供方要跳过窗口前那几万行只能数换行，42 ns/行。
          ...(window === undefined ? {} : { range: windowRangeOf(model, window) }),
        });
      },
    }));
    // Kojo 2.0 的**语言面**（K2-SURFACE-DEFAULT，本批）：语义着色 / 补全 / 悬停 / 缩进 / 格式化 /
    // 引用 / 改名 / 签名 / 行上注解 / 高亮 / 扩选**一律无条件装配**——它们只读呈现或只改缓冲
    // （可撤销），与"切没切流"无关；`.kojo2` 是只读可看的既有文件，作者不该因为还没切流就看见
    // 一坨灰字。注册面与矩阵（`monaco/language-capabilities.ts`）是同一份事实：
    // `language-parity.test.ts` 逐格对拍"声明有 ⇒ 装配点真调了、且安装器自己不读开关"。
    //
    // 切流开关（`ui/kojo2-flag.ts`）只管**有副作用**的语义：写回 / 保存链路、迁移入口、
    // `.kojo` 的解析器切换、存储服务。本装配点今天只剩一枚安装器留在开关里：K2 batch-5 的
    // **一键迁移 code action**（见下）——它的每个动作都把 v1 写法改写进缓冲，属迁移入口。
    // B3 语义收口：着色 provider 的注册在 `kojo-semantic-tokens.ts` 的共享收口（kojo2 由
    // descriptor 的 `slotServices: ['semanticToken']` 点名）；这里只装**捕获预取器**。
    // 它同时持有缩进规则同步的句柄（K2-INDENT-WIRE 的挂点随捕获成功触发）。
    globalDisposers.push(installKojo2SemanticCaptures(monaco));
    // K2 batch-4 → **B3c（2026-10-28）**：判据（触发字符 / 名字段区间 / 声明索引 / Markdown
    // 措辞 / adapter 三路投影）早在 B3c 整块搬进 `@kojo/kojo-lang`，作答的是插件
    // `@kojo/plugin-kojo-lang` 在 `ui.editor.languageService` 上的 `kojo2-completion` /
    // `kojo2-hover` 两枚贡献；**SDK-B5b 车 1（2026-10-31）**起连"注册 + 翻译"也收进通用槽腿
    // 工厂（`monaco/slot-service-providers.ts`，按 descriptor 的 `slotServices` 铺开）。
    //
    // **留下的必须是插件看不到的宿主事实**：工厂**不传任何注入面**——adapter 由插件经
    // `@kojo/kojo-lang/adapter-source` 登记簿（本函数开头那枚 `registerKojo2AdapterSource`）
    // 在请求时现取并核过 `adapter.id === project.adapterId`；文件身份 / 版本 / 项目事实由
    // provider 自己从 model 与内核现取（`requireKernel()`）。**判据一律在插件与包，宿主一份
    // 都不留**——留一份当兜底就是两枚 provider 并存，Monaco 的合并顺序不可控。
    // **B3d 之后 `kojo2Adapter` 这格注入面已无 provider 消费方**：签名帮助也改成插件供方
    // （`@巡` 的集合事实由插件经 `adapter-source` 现取）。它**保留**是因为还有第二职责——
    // 本函数开头那枚 `registerKojo2AdapterSource` 就是靠它登记 getter，插件侧的
    // 补全 / 悬停 / 行内提示 / 签名四条腿都从那张表拿事实；删掉它等于把插件的 adapter 事实
    // 一起掐了。名字取自宿主组合根注入的形状，与本层零游戏知识无关。
    //
    // 这一行的**位置**是契约：它在语义捕获预取之后、切流块之前，且工厂内部按
    // `SLOT_SERVICE_LEGS` 的数组序挂腿（补全先、悬停后）——Monaco 的单答型 provider 是
    // "第一家说了算"，相对序变了就是"谁答悬停"变了（`kojo2-providers.test.ts` 有顺序断言）。
    //
    // **SDK-B5b 车 2–4（2026-10-31）**：格式化 / 签名 / 引用 / 改名 / 同符号高亮 / 结构化扩选 /
    // 行上注解的翻译层也并进这张表（同一枚安装器），于是本文件这七条腿各一枚安装器的写法
    // 全部消失。**留下的仍是插件看不到的宿主事实**，只是从"七个注入面"收成三格：
    // - `filePathOf`：这份 model 归属于哪个 EditorPane（未命名 / 内存 model 的 uri 未必是
    //   作者看到的路径）；
    // - `projectIndex`：项目文件快照的现取口（引用 / 改名两条显式动作各取一次；行上注解**不取**，
    //   理由见 `slot-service-providers.ts` 的「为什么行上注解不取项目快照」）；
    // - `uriForPath`：跨文件落点怎么造 URI（缺省 `monaco.Uri.file`）；
    // - `applyCodeActionEdits`（车 5）：写面动作的落地口（同一条 `applyTextEdits`，前后各一颗
    //   undo 停点，CODEACTION-UNDO-STACK 口径）——只有宿主知道哪枚 EditorPane 持有这份 model、
    //   以及糖视图那种"编辑无处可落"的实例档案。
    // 四格都不是语言判据：`@巡` 的 adapter 事实、判据、措辞全在包与插件。
    //
    // **引用落点通道**（LAU-DUALLEG 车 3）先于那张注入面建立：旧桥 provider 与 `references`
    // 槽腿共用**同一枚**（一张 `uri → 路径` 反查表、一枚 opener、一份台账），所以两趟里谁答的
    // 都一样可点开、行号一样真、处数一样进台账。这一枚注册的是 `registerEditorOpener`
    // （与转到定义那枚同形、各认自己发过的 URI），不是第二枚 ReferenceProvider。
    //
    // 发问那一侧同一个道理（`askReferences`，单源 {@link referencesAskOf}）：投影面上要问的是
    // **它背后那份原文**、位点要换算成存档行列（中文谓词文本里没有行首原生记号，拿它发问恒
    // 0 命中）。两侧共用一条换算，一次都不重算——两张映射表一漂移，Peek 列的就是隔壁一行。
    const referenceLanding = createReferenceLanding(monaco, {
      navigate: (location) => {
        // W9 判据①：与转到定义同一个载荷出口
        requireKernel().bus.emit(
          'editor.revealLocation',
          revealLocationOf(
            { path: location.filePath, line: location.line, column: location.column, span: location.span },
            '查找引用',
          ),
        );
      },
      openModelFor: openModelAcrossGroups,
      // W8 台账读数：F12 的"N 处"与「被调用」面板的入边读数同源（面板读 tally.nonDefinitionCount）。
      // 这里只**搬运**，一次都不重数——重数就是 W8 要收口的第二判据。路径由落点通道现算
      // （投影面上交的是**源路径**：读数必须钉在文件上，而投影不是文件）。
      onTally: (tally, explanation, path) => setReferenceTally({ tally, explanation, path }),
    });
    globalDisposers.push(referenceLanding);
    const slotServiceHost: SlotServiceHost = {
      // 文件身份以**归属实例**为准（与 code action 那一腿同一条口径）。
      filePathOf: (model) => owningPaneOf(model)?.filePathRef.current ?? undefined,
      projectIndex: () => kojo2ProjectIndex,
      uriForPath: (path) => monaco.Uri.file(path),
      // 引用腿的**落点通道**（LAU-DUALLEG 车 3）：与下面那枚旧桥 provider 共用同一份判据
      // （`monaco/find-references.ts` 的 `createReferenceLanding`）——投影面折回、已开标签的
      // live model 与行列夹取、未打开文件的 `uri → 路径` 反查（点击开通道）与 F12 处数台账
      // 全在这一枚里。正因如此 ERB 的 descriptor 点名 `references` 之后，宿主腿可以按
      // `excludeNamed` 让位而一格不丢：这一格在 ERB 上恰好一枚 provider，答数据的是插件供方。
      landReferences: (model, locations) => referenceLanding.land(model, locations),
      // 发问落点同一枚通道的另一半：与上面旧桥腿那条 `readReferences` 用的是同一枚
      // `readTargetOf` + `referenceRequestPointOf`（换算只此一份），所以两侧问的必然是
      // 同一份原文、同一个位点——两张映射表一漂移，Peek 列的就是隔壁一行。
      askReferences: referencesAskOf,
      // ERB 补全的事实袋（LAU-4 补全腿第三批）：adapter 表 / 项目名录 / 宿主词表 / 偏好
      // 全在这条腿上现取，判据一枚都不留（descriptor 声明了 `completionFacts` 的语言才取）。
      completionFacts: (model, line) => erbCompletionFactsOf(model, line),
      // 格式化规则开关（ERB-PARITY G2）：P2-14 的偏好读取点只有 `format-pref` 一处，
      // 这里是**宿主事实**的递入口——每次组请求时现读（不缓存旧值），槽腿与插件都不读设置。
      formatRules: () => loadFormatRulesPref(),
      // FMT-TOAST（G2 收尾）：ERB 选区格式化改由插件供方作答后，"这次没格式化"的出口也照搬——
      // 供方判据抛错经槽腿交回 `FormatDegradationNotice`（`where:'compute'` / `stage:'range'`），
      // 接同一枚一次性台账（同一 `where` + 同一行区间一次会话只上一条）。纯弃权不报：
      // "没有供方应答"不是故障。返回值语义照旧 `[]`，台账炸了也不许打断格式化。
      onFormatDegraded: reportFormatDegradation,
      applyCodeActionEdits: (model, edits) => {
        const ctx = owningPaneOf(model);
        const ed = ctx?.editorRef.current ?? null;
        if (!ctx || !ed) return false;
        return applyTextEdits(ed, edits);
      },
    };
    // 只读语言面：无条件装配（K2-SURFACE-DEFAULT）。写面 / 迁移入口的腿由下面那个块单独装。
    globalDisposers.push(installSlotServiceProviders(monaco, slotServiceHost));
    if (isKojo2CutoverEnabled()) {
      // K2 batch-5 → **B3j（2026-10-30）**：Kojo 2.0 一键迁移 code action（裸旁白 / 裸引号 /
      // 心形 / 着色 / 随机 / 分支 / 表 / 初回 / 补 `否` / 补 `[插槽]` / 修缩进 / 语义三条）。
      // **判据已整块搬进 `@kojo/kojo-lang/code-actions`、供方是插件
      // `@kojo/plugin-kojo-lang` 的 `kojo2-codeActions` 贡献（槽 `ui.editor.codeAction`）**。
      // **SDK-B5b 车 5（2026-10-31）**：那一枚注册/翻译也并进槽腿表（`legOf('codeAction', …)`），
      // 这里只做**宿主策略**——迁移是写面，切流关着就一条都不装（`SLOT_SERVICE_WRITE_LEGS`
      // 是数据：工厂据此把它从"无条件装配"里排除，本块据同一份名单把它装回来）。
      globalDisposers.push(
        installSlotServiceLegs(monaco, SLOT_SERVICE_WRITE_LEGS, slotServiceHost),
      );
    }
    // K2 batch-6：回车缩进（on-type formatter，回车触发；判据 = core 词法的结构判据，
    // 见 `monaco/kojo2-indent.ts`）。它**改缓冲内容**，但改的是回车那一刻的缩进、整个动作
    // 可撤销——K2-SURFACE-DEFAULT 把它算**语言面**（作者不该因为没切流就缩不进去），因此
    // 无条件装配。缩进判不准就一个字符都不改（`onEnterRules` 仍是按键瞬间的那一层）。
    globalDisposers.push(installKojo2IndentOnTypeProvider(monaco));
    // 注：2.0 的 inlay hints（B2c）与大纲（B2）更早归各自的共享收口（kojo2 descriptor 用
    // `slotServices` 点名），本段从来没有它们；行上注解的「不取项目快照」那一条缺口与理由
    // 随本批搬进 `slot-service-providers.ts` 的 `codeLensProvider` 头注（口径一字未改）。
    //
    // B3h（2026-10-30）：折叠的**预取器**先于下面那段 2.0 模型事件装上——装配时已经开着的
    // model 也要在第一次被问之前就把快照算好（那一段的 `feedIndexModel` 逐枚调
    // `prefetchKojo2Folds`，装晚了首开就只剩"provider 被问时踢一次"这一条路）。
    // 本行**不注册任何 provider**：折叠的注册在 `kojo-folding.ts` 的共享收口。
    globalDisposers.push(installKojo2FoldsCache());
    // K2 batch-9：把打开中的 `.kojo2` model 喂给项目索引（跨文件引用面要它）。
    // 创建时立即入索引、内容变更 400ms 防抖后更新；本段 dispose 时全部摘监听并清空索引
    //（索引是 module 单例，换工作区不许串数据）。取不到路径 / 取文抛错 ⇒ 这一篇不进索引。
    const indexTimers = new Map<string, ReturnType<typeof setTimeout>>();
    const indexListeners: { dispose: () => void }[] = [];
    const feedIndexModel = (model: Monaco.editor.ITextModel): void => {
      try {
        const path = (model as unknown as { uri?: { fsPath?: unknown } }).uri?.fsPath;
        if (typeof path !== 'string' || path.length === 0) return;
        kojo2ProjectIndexUpdate(path, model.getValue());
        // B3h / B3 语义收口：同一段模型事件顺手把**折叠快照**与**结构捕获快照**各预热一次
        // （同一 400ms 防抖）——两条槽都是同步的，事实得在 provider 被问之前算好；放这里是因为
        // "只认 2.0 model"的判据本来就在这一段。
        prefetchKojo2Folds(model);
        prefetchKojo2SemanticCaptures(model);
        indexListeners.push(
          model.onDidChangeContent(() => {
            const previous = indexTimers.get(path);
            if (previous !== undefined) clearTimeout(previous);
            indexTimers.set(
              path,
              setTimeout(() => {
                indexTimers.delete(path);
                try {
                  kojo2ProjectIndexUpdate(
                    path,
                    model.isDisposed() ? null : model.getValue(),
                  );
                } catch {
                  /* 索引只是增强面：取文失败就保持旧条目 */
                }
                if (!model.isDisposed()) {
                  prefetchKojo2Folds(model);
                  prefetchKojo2SemanticCaptures(model);
                }
              }, 400),
            );
          }),
        );
      } catch {
        /* 桩 model / 取文失败：这一篇不进索引（引用面自动退回同文件） */
      }
    };
    try {
      for (const model of monaco.editor.getModels()) {
        if (model.getLanguageId() === KOJO2_LANGUAGE_ID) feedIndexModel(model);
      }
      globalDisposers.push(
        monaco.editor.onDidCreateModel((model) => {
          if (model.getLanguageId() === KOJO2_LANGUAGE_ID) feedIndexModel(model);
        }),
      );
    } catch {
      /* 老桩 monaco 没有模型事件：索引留空（引用面仍可同文件工作） */
    }
    // K2-INDEX-HOST-FEED：项目扫描把**未打开文件**的原文经通道送进来（分拍节流在扫描侧）。
    // 同一路径若已有打开中的 2.0 model，以 model 的未保存文本为准——扫描读的是盘，编辑会早于落盘。
    const openKojo2ModelText = (path: string): string | null => {
      const want = pathKey(path);
      try {
        for (const model of monaco.editor.getModels()) {
          if (model.getLanguageId() !== KOJO2_LANGUAGE_ID) continue;
          const candidate = (model as unknown as { uri?: { fsPath?: unknown } }).uri?.fsPath;
          if (typeof candidate !== 'string' || pathKey(candidate) !== want) continue;
          return model.isDisposed() ? null : model.getValue();
        }
      } catch {
        /* 模型枚举失败 ⇒ 退回扫描原文 */
      }
      return null;
    };
    const offScanFeed = onKojo2ProjectFileFeed((path, text) => {
      try {
        if (text === null) {
          kojo2ProjectIndexUpdate(path, null);
          return;
        }
        kojo2ProjectIndexUpdate(path, openKojo2ModelText(path) ?? text);
      } catch {
        /* 索引只是增强面：一次喂养失败不拖累扫描 / 编辑器 */
      }
    });
    // 换项目 / 关项目 / 装配卸载：旧项目的文件整份撤条（含 model 喂进去的那些）
    const offScanReset = onKojo2ProjectFileFeedReset(() => {
      for (const path of kojo2ProjectIndex.files()) kojo2ProjectIndex.removeFile(path);
    });
    globalDisposers.push({
      dispose: () => {
        offScanFeed();
        offScanReset();
        for (const listener of indexListeners) {
          try {
            listener.dispose();
          } catch {
            /* 逐枚隔离 */
          }
        }
        for (const timer of indexTimers.values()) clearTimeout(timer);
        indexTimers.clear();
        for (const path of kojo2ProjectIndex.files()) kojo2ProjectIndex.removeFile(path);
      },
    });
    // K2-STRUCTURE-GATE（批次十一）/ K2-SURFACE-DEFAULT：折叠区间是**只读呈现面**，无条件装配
    // ——`.kojo2` 一打开就有 gutter 折叠，哪怕阶段还是 `v1-only`（cutover 只管写回 / 迁移 /
    // 切解析器，不管只读呈现）。只认 `kojo2` 语言 id，Monaco 按语言派发 ⇒ 非 2.0 文件零请求。
    //
    // 惰性装载保持原样、启动成本不因这一步上升：注册本身不碰解析链——折叠的 worker 客户端在
    // 第一次被问时才动态 import（`kojo2-folding.ts` 的 `defaultWorkerClient`），大纲走 core AST
    // 纯函数随请求现算。失败面照旧：折叠 worker 不可用 / 超时 / `folds.scm` 缺席 ⇒ `[]`，
    // 大纲异常 ⇒ `[]`（不抛、不写 markers）。
    //
    // B3h（2026-10-30）：这里**不再注册 provider**——折叠改走 `kojo-folding.ts` 的共享收口
    // （kojo2 由 descriptor 的 `slotServices: ['foldingRange']` 点名，供方是插件）。预取器
    // 已在上方模型事件段之前装好（`installKojo2FoldsCache` 只许装一枚：两枚会让后装的那枚
    // 顶掉前者，前者仍在拆毁账上却再没人喂快照），此处不再重复装配。
    // B2（2026-10-24）：2.0 的**大纲**原生注册已删除 —— 它现在由 `installDocumentSymbolProvider`
    // 那一枚槽腿挂上（kojo2 的 descriptor 声明了 `slotServices: ['documentSymbol']`），
    // 应答来自插件 `@kojo/plugin-kojo-lang`。宿主不再认识"2.0 的大纲长什么样"。
    /* G1「跳到命中状态」的位点探针（2026-10-16）。
     *
     * **按下才取**，不挂常驻监听：这条键一秒可能被按一次，而面包屑一次按键要算一次，
     * 两者对"最新光标行"的代价口径完全不同。符号树复用面包屑那份缓存（同一棵
     * documentSymbol 树第二次上岗；缓存判据照旧 = path + model 版本号）。
     *
     * 糖面（换算批 2026-10-19）：探针交出的是**源坐标**——预览行先换成源行、符号树取原文那一棵，
     * `derivedView` 随之为 `false`。面板要的本来就是"存档里那一行"（`locate.filePath/line` 与
     * `functionAt(path, line)` 都按原文索引查），而落点回到编辑器时还会按同一张表把源行换回预览行
     * ⇒ 在探针这里先折成预览行就是折两遍。映射缺席 / 这一行压根没有源行 ⇒ 照旧如实标
     * `derivedView` 且不给符号（不许把作者导到不存在的位置）。
     */
    setJumpProbe(() => {
      const ctx = focusedCtx();
      const ed2 = ctx?.editorRef.current ?? null;
      const path = ctx?.filePathRef.current ?? '';
      const model = ed2?.getModel() ?? null;
      if (!ctx || !ed2 || !path || !model) return null;
      const line = ed2.getPosition()?.lineNumber ?? 1;
      if (ctx.sugarModelRef.current === model) {
        const target = readTargetOf(model);
        const at = target === null ? null : sourcePointOf(target, { lineNumber: line, column: 1 } as Monaco.Position);
        if (!target || at === null) return { path, line, symbols: null, derivedView: true };
        return { path: target.path, line: at.line, symbols: documentSymbolsCached(ctx, target), derivedView: false };
      }
      return {
        path,
        line,
        symbols: documentSymbolsCached(ctx, { model, path, sugar: null }),
        derivedView: false,
      };
    });
    // `.kojo` 补全（C-1 seam）：唯一装配点，候选由 `KOJO_COMPLETION_SOURCES` 可扩展数组提供。
    globalDisposers.push(installKojoCompletion(monaco, () => editorTables(requireKernel())));
    // `.erb` 方言补全：**宿主不再自装配 provider**（LAU-4 补全腿第三批，2026-10-31）。
    // 判据整块住进常驻插件 `@kojo/plugin-erb-parser`，候选由槽 `ui.editor.languageService`
    // 的唯一供方回答、经共享槽腿（`installSlotServiceProviders` 的 `completion` 腿）翻译成
    // Monaco 条目。两枚 provider 并存时 Monaco 对补全是**并集**（同一份候选出现两遍），
    // 所以这里连"备用的旧 provider"也不留。宿主剩下的唯一职责是交**事实袋**
    // （`completionFacts`，见 `slotServiceHost` 那一段）。
    /* 幽灵文本（IC 批 A 车道，2026-10-27）：把 Monaco 的 inline completions 通道接到槽
     * `completion.source`。
     *
     * 与上面两枚补全的关系是**两条独立通道**，不是同一件事做两遍：弹窗那条走
     * `ui.editor.languageService`（同步、1:1 一家、列表呈现），幽灵文本这条走 `completion.source`
     * （异步、多贡献者按 `order` 轮流、单答呈现 + 逐候选切换）。契约为什么不许塞进 languageService
     * 写在 `plugin-api/inline-completion.ts` 的头注里，这里不重述。
     *
     * 装配点只做三件事：交槽查询的口子、交宿主事实（上面那一枚）、交偏好读取器。
     * 时间预算 / 上下文窗 / 截断上限全在 `monaco/inline-completion-host.ts`（宿主的策略），
     * 键位一律不在这里（Tab / Esc / IME 归属见该文件头注）。
     */
    globalDisposers.push(
      installInlineCompletion(monaco, {
        sources: () => {
          try {
            return requireKernel().slots.query('completion.source');
          } catch {
            return []; // 内核还没就绪：这一次没有候选源可问（不猜、不抛进 Monaco 的供给路径）
          }
        },
        facts: inlineCompletionFacts,
        pref: {
          enabled: () => loadInlineCompletionPref(),
          maxCandidates: () => loadInlineMaxCandidatesPref(),
        },
      }),
    );
    // 用户片段补全（S18）：语言面常开（不经过 2.0 切流门控），ERB 与 kojo2 各挂**一枚独立
    // provider**——Monaco 同一语言允许多枚 completion provider 并存，内置补全不受影响。
    globalDisposers.push(...userSnippetProvider.install(monaco));
// 片段设置页保存后的热刷新口（EDW-POLISH）：整表替换，不重装 provider
registerSnippetRefresh((list) => userSnippetProvider.setSnippets(list));
    // 片段表在 kernel 全局存储域（`_global/user-snippets-v1`）：异步读盘，读到后整表替换；
    // 坏文件只交一句可见的 warn（读失败 ≠ 首启空表，见 `ui/user-snippets.ts`）。
    try {
      void loadUserSnippets(requireKernel().storage.global()).then((result) => {
        userSnippetProvider.setSnippets(result.snippets);
        if (result.error !== null) console.warn(`[user-snippets] ${result.error}`);
      });
    } catch {
      /* 内核还没就绪：本帧片段为空；设置页保存后经 `userSnippetProvider` 热刷新 */
    }
    // 文档链接（S18）：ERB 与 kojo2 两语言；只给宿主面三件——只读存在性探测、项目根、
    // 点击命令（缺省复用已注册的 `kojo.codeLens.execute`，本层不新注册命令）。
    globalDisposers.push(
      installDocumentLinks(monaco, {
        existsPath: (path) => requireKernel().io.exists(path),
        projectRoot: () => requireKernel().project.current()?.rootDir ?? null,
      }),
    );
    // ERB 函数重命名（F2，2026-10-16；LAU-4 改名腿 2026-10-30）：**判据已进插件**
    // （`@kojo/plugin-erb-parser` 的 `rename.ts`，经 `ui.editor.languageService` 的
    // `renameTarget` / `rename` 两枚成员应答）。宿主注入的只剩 monaco 拿不到的东西——
    // 活动标签判据（同 codeAction 逐字同款）、写权限（`requireKernel().io.isWritable`，
    // 与保存同源口径）、已开标签表、未打开文件的 io 落盘通道，以及跨语言腿的枚举取数。
    const canAnswerErb = (model: Monaco.editor.ITextModel): boolean => {
      const ctx = owningPaneOf(model);
      return !!ctx && !!ctx.filePathRef.current;
    };
    /* ---- W8 XLANG-RENAME 的宿主三条腿（接线债在此收口） ----
     *
     * - `applyToClosedFile`：**只用** `createApplyToClosedFile`（与搜索面板「全部替换」
     *   共用 `rewriteClosedFile` 的同一条纪律：先闸写权限 → 现文本验证 → 零改动不写）。
     *   宿主此前在这里手写了一份 read-modify-write，两份"怎么落盘"必然漂（W8 收口理由），
     *   而且那份没有 `isWritable` 前置闸。`io` 按调用现取（口径与其余 handlers 逐字同款）。
     *   **行为不变式**（W8b 取证）：闭文件已落盘时绝不返回 `rejectReason`——standalone 的
     *   rename 控制器见 `rejectReason` 会丢弃**全部** WorkspaceEdit ⇒ 标签没改、盘上改一半。
     *   这条纪律住在 `erb-rename.provideEdits` 的最后一道（`landedFiles` 计数），本处只搬运。
     * - `kojoSources` / `kojoReferences`：取数在 `ui/kojo-source-scan`（枚举 + 读文 + 问槽，
     *   **零糖语法判读**；失败一律抛 ⇒ `erb-rename` 整批拒绝，绝不只改 `.erb` 半边）。
     */
    const renameClosedFileIo: ClosedFileIo = {
      isWritable: (path) => requireKernel().io.isWritable(path),
      readText: (path) => requireKernel().io.readText(path),
      writeText: (path, text) => requireKernel().io.writeText(path, text),
    };
    globalDisposers.push(installErbRename(monaco, {
      canAnswer: canAnswerErb,
      // 求值 / 改名两枚都问同一枚槽（判据在插件；宿主只交回它的答案）
      resolveTarget: (request) =>
        collectRenameTarget(requireKernel().slots.query('ui.editor.languageService'), request),
      resolveRename: (request) =>
        collectRename(requireKernel().slots.query('ui.editor.languageService'), request),
      currentProject: () => requireKernel().project.current(),
      isWritable: (path) => requireKernel().io.isWritable(path),
      openModelFor: openModelAcrossGroups,
      applyToClosedFile: createApplyToClosedFile(renameClosedFileIo),
      kojoSources: () => listKojoSourceTexts(requireKernel()),
      // 槽表**一次取**：同一次改名里两次 query 可能拿到不同的注册表（项目开闭 / 插件退场），
      // 那会让"判读"与"枚举"面对的不是同一套供方
      kojoReferences: (probe) => {
        const kernel = requireKernel();
        return kojoReferencesViaSlot(kernel.slots.query('ui.editor.languageService'), kernel, probe);
      },
      /* ---- KW-12 改动清单上屏（2026-11-03）----
       *
       * 预览拍在 `resolveRenameLocation`（按下 F2、输入框弹出**之前**）、落地拍在编辑算完之后；
       * 两拍都只递写计划已经算好的读数，**没有第二次可写性判定**（闸门仍是上面那枚
       * `isWritable: requireKernel().io.isWritable`，与保存按钮同源）。
       * `describeUnwritable` 只回答"这一份落在哪一区"（`ui/file-area.ts`，状态栏胶囊同一把尺子），
       * 它永远在 `isWritable` 判为不可写之后才被问 —— 区域不能写、也不写"能不能写"。
       */
      onRenamePreview: (summary) => {
        reportRenamePreview(summary);
      },
      onRenameLanded: (report) => {
        reportRenameLanded(report);
      },
      describeUnwritable: (path) => unwritableReasonOf(fileWritableArea(requireKernel(), path)),
    }));
    // K2 batch-9（ERB-HIGHLIGHT-SELECT）：ERB 侧同符号高亮 + 结构化扩选。
    // 两枚都是**编辑器语言服务**，与结构层/2.0 开关无关（不进 `isKojo2CutoverEnabled()` 块），
    // 只挂 `kojo-erb` 语言 id；安装器自身幂等、异常回空。
    globalDisposers.push(installErbHighlightProvider(monaco));
    globalDisposers.push(installErbSelectionRangeProvider(monaco));
    // 查找所有引用（R2，2026-10-16）：同一枚 `ui.editor.languageService` 槽的第七个判别
    // 成员。宿主只做协议翻译——认活动标签的真 model（与转到定义逐字同判据）、问槽、
    // 把"未打开文件"那条腿的点击落回 `editor.revealLocation`（与转到定义同通道）。
    // 引用什么算、谁在索引外，全在贡献方（ERB 由解析器答、`.kojo` 由糖线答）。
    // 读类换算批（2026-10-20）：糖面不再是整条静默——位点换算到原文问一次，交回的**引用列表
    // 留在源坐标**（面板列的就是源位置，落点侧 `applyReveal` 按同一张表折回预览行，折两遍就跳
    // 到隔壁）。写类那三条闸（改名 / quickfix / 格式化）一字未动。
    //
    // **LAU-DUALLEG 车 3（2026-10-31）**：这一枚安装器按 `excludeNamed` 挂载 ⇒ 点名了
    // `references` 的语言（今天 = ERB）不再由它应答，剩下的只有 `.kojo1` 那条旧桥（它不点名这一格，
    // 糖线的取数口径还归宿主装配）。两侧现在共用**同一枚通道的两半**：落点那一半是上面那枚
    // `referenceLanding`（`SlotServiceHost.landReferences` ⇒ 一张反查表、一枚 opener、一份台账），
    // 发问那一半是 `referencesAskOf`（`SlotServiceHost.askReferences` ⇒ 投影面上交原文那一份
    // model 与换算过的存档位点）。两半齐了才谈得上让位：只交落点，ERB 在升糖预览上会拿着
    // 中文谓词文本发问、恒 0 命中——那是"让位＝静默没有"，比双挂更糟。
    // 读数归属路径也随通道现算（以前那枚随 `resolve` 记的 `let` 变量在共用之后会把**上一次**
    // 请求的路径盖到这一次的读数上——槽腿那趟根本不经过 `resolve`）。
    globalDisposers.push(installReferenceProvider(monaco, {
      resolve: (model, position) => readReferences(model, position, requireKernel())?.locations ?? [],
      landing: referenceLanding,
    }));
    // 跳到实现（R3 残项，2026-10-16；W9 收口；ERB-PARITY G3 2026-10-31 进槽）：数据源是
    // `kind: 'implementation'` 的槽腿（`readImplementationTargets` **只问槽**），不再借
    // `kind: 'definition'` 那条请求——"哪条 Monaco provider 对应哪条槽腿"从此写在请求里，
    // kojo2 不点名这条腿 ⇒ 它的 Ctrl+F12 与改动前一样没有 provider（矩阵里记的决定）。
    // 三条腿（同 model 就地跳 / 已开标签 Peek / 未开文件事件通道）整个复用
    // `planDefinitionJump` / `toDefinitionLinks` / `clampRevealPosition`——那是**与语言无关的
    // 落点判据**，宿主不因此多认一个语言概念。
    globalDisposers.push(installImplementationProvider(monaco, {
      resolve: resolveDefinitionTargets,
      resolveImplementation: (model, position) =>
        readImplementationTargets(model, position, requireKernel()),
      navigate: (location) => {
        // W9 判据①：与转到定义同一个载荷出口
        requireKernel().bus.emit(
          'editor.revealLocation',
          revealLocationOf(
            { path: location.filePath, line: location.line, column: location.column, span: location.span },
            '跳到实现',
          ),
        );
      },
      openModelFor: modelForPeekPath,
      pathForUri: pathForPeekUri,
      peekTarget: (path) => peekLeasesOf().peek(path),
    }));
    // `.kojo` 用户函数改名（R1，2026-10-16）：同一枚槽的第八个判别成员。ERB 方言不归它
    // 管（全项目改名走上面那条 ERB 改名注册的专用通道）；`.kojo` 的判定（可证明引用面
    // + 整卷复核）全在糖线，宿主只做 Monaco 协议翻译与落地前的现文本验证（模块头注）。
    globalDisposers.push(installKojoRename(monaco, {
      canAnswer: (model) => {
        const ctx = owningPaneOf(model);
        return !!ctx && !!ctx.filePathRef.current;
      },
      resolve: (model, position, newName) => {
        const ctx = owningPaneOf(model);
        if (!ctx || !ctx.filePathRef.current) {
          return { edits: [], rejectReason: '当前视图不参与重命名（请在原文视图内按 F2）' };
        }
        const path = ctx.filePathRef.current;
        const kernel = requireKernel();
        for (const contribution of kernel.slots.query('ui.editor.languageService')) {
          let result: ReturnType<typeof contribution.provide>;
          try {
            result = contribution.provide({
              kind: 'rename',
              ...documentRequestFields(model, path, kernel.project.current()),
              line: position.lineNumber,
              column: position.column,
              newName,
            });
          } catch (e: unknown) {
            console.warn(
              `[kojo-rename] '${contribution.id}' provide 抛错：${errorText(e)}`,
            );
            continue;
          }
          if (result && result.kind === 'rename') {
            return { edits: result.edits, ...(result.oldName !== undefined ? { oldName: result.oldName } : {}), ...(result.rejectReason !== undefined ? { rejectReason: result.rejectReason } : {}) };
          }
        }
        return { edits: [], rejectReason: '「.kojo」改名只认本文件「函数」块声明的名字（语言服务未应答这处请求）' };
      },
    }));
    // 文档格式化（E1，`Shift+Alt+F`）：规则全在插件（`computeFormatEdits` 纯函数），宿主只做
    // 协议翻译。应答判据与 codeAction / 转到定义逐字同款：只认**当前活动标签的真 model**——
    // 糖视图挂着只读派生 model，格式化它改的不是真文件，所以一律不应答。
    const formatResolve: RangeFormatHandlers = {
      resolve: (model) => {
        const path = owningPanePathOf(model);
        if (path === null) return null;
        const dialect = dialectForLanguage(model.getLanguageId());
        if (dialect === null) return null;
        // P2-14：规则开关**组请求时现读**（与保存链路"落盘前现读一次偏好"同一纪律，
        // 不存闭包旧值）；`undefined`（缺省全开）与今天逐字等价。窗口腿
        // （`resolveRange` → `formatRequestWindowFor`）现读的是**同一份**偏好：区间与
        // 打字规范化两条入口都不许在偏好关掉某条规则时按全开执行。
        return { text: model.getValue(), dialect, rules: loadFormatRulesPref() };
      },
      resolveRange: (model, startLine, endLine) => formatRequestWindowFor(model, startLine, endLine),
    };
    globalDisposers.push(installDocumentFormatter(monaco, formatResolve));
    // `.kojo` 区间格式化（`Ctrl+Shift+I`）：与整篇那条腿共用**同一份** `resolve` 判据与规则开关
    // （批次十三把注册面从 `monaco/entry.ts` 的无参装配点搬到这里——那边拿不到偏好读取与降级回调）。
    // 一门语言一枚 provider：本行只注册 `.kojo`；ERB 的整篇 + 区间两条腿自 ERB-PARITY G2 起改由
    // 槽腿工厂挂（descriptor 点名 `formatting`），宿主这侧不再有 ERB 的区间注册点。
    globalDisposers.push(installKojoRangeFormatter(monaco, { ...formatResolve, onDegraded: reportFormatDegradation }));
    // 打字规范化（on-type，ERB 语言）：同一份 resolve、同一份规则核心。
    // PS-4：再挂一条**窗口取文腿**（`formatRequestWindowFor`）——一次 `;` 击键只为触发行那一行
    // 取文，不再 copy 整篇；`.kojo` 与糖视图一律退回整篇那条腿（判据见 `RangeFormatHandlers`）。
    // ERB-PARITY G2（2026-10-31）：ERB 的**选区格式化**已不在这里——descriptor 点名了
    // `formatting` 槽腿，整篇 + 区间两枚 provider 由槽腿工厂挂上、插件供方作答；本行只剩 on-type。
    // FMT-TOAST：五处让路点从此**不再哑**——`onDegraded` 接台账（同一 `where` + 同一行区间
    // 一次会话只上一条 toast）。台账只读这份 `notice`，格式化那条链的返回值语义一字未动。
    globalDisposers.push(
      installErbOnTypeFormatter(monaco, { ...formatResolve, onDegraded: reportFormatDegradation }),
    );
    // 行上内联注解（B8，2026-10-16）：同一枚 `ui.editor.languageService` 槽的第五个判别成员。
    // 宿主在这里做的事只有四件：定位取数的那份 model（糖面换算到原文，见 `readCodeLenses`）、
    // 把体量/预算两档降级判掉、问槽、把点击落到**既有**的 `editor.revealLocation` 通道
    //（不新造第二套跳转，与转到定义同腿）。
    // 注解说什么（"被 N 处用到"、何时不说、大数为什么说 `1000+`）全在贡献方，宿主零判定——
    // 分工与取舍见 `monaco/kojo-code-lens.ts` 与 `plugins/erb-parser/src/usage-lens.ts` 头注。
    //
    // **开关不在这儿**：那是 Monaco 的 `codeLens` 编辑器选项，由下面那条独立的偏好 effect
    // 落地（关掉时 Monaco 根本不发请求，省掉一次整篇解析）。
    globalDisposers.push(installCodeLensProvider(monaco, {
      resolve: (model) => readCodeLenses(model, requireKernel()),
      navigate: (target) => {
        // W9 判据①：注解的落点区间原样穿过命令参数到达这里，载荷仍由同一个出口构造
        requireKernel().bus.emit(
          'editor.revealLocation',
          revealLocationOf(
            { path: target.filePath, line: target.line, column: target.column, span: target.span },
            '行上注解',
          ),
        );
      },
    }));
    // 行内提示（LS-R6，2026-10-16）：同一枚 `ui.editor.languageService` 槽的第七个判别成员。
    // 应答判据与 codeLens 逐字同款：取数落在原文 model 上，糖面把提示行折回预览行、列落到行首
    //（见 `readInlayHints`）。R1（2026-10-28）起这条腿**按 Monaco 的可视区取数**：窗口经
    // `resolve(model, range)` → 请求的 `range` 下传，供方只判这一段（52,601 行整篇 32.9 ms
    // → 400 行 0.44 ms），ERB 方言因此**没有行数闸**；不能按窗口取数的腿（`.kojo1` 糖线、
    // `kojo2` 整篇 lex+parse）照旧吃 `LARGE_FILE_LINES` 且不传窗口。提示说什么（实参落
    // 哪个形参槽）全在 erb-parser（`erb-inlay-hints`），宿主零判据——取舍见
    // `monaco/kojo-inlay-hints.ts` 与 `plugins/erb-parser/src/inlay-hints.ts` 头注。
    // PS-4：这条腿按版本记忆化（Monaco **每次滚动**都重新问，缺省防抖低到 25ms），
    // 交回时只给 Monaco 点名的那一段区间（见 `toMonacoInlayHints` 的 `range`）。
    globalDisposers.push(installInlayHintsProvider(monaco, {
      resolve: (model, range) => readInlayHints(model, requireKernel(), range),
    }));
  } catch (e: unknown) {
    // 全有或全无：拆掉**已登记的**每一枚（未登记 = 根本没建起来）、清空登记表、复位 flag，
    // 让下一个实例挂载时重新注册；错误照旧外抛，不在宿主这里吞掉（AGENTS.md 铁律 4）。
    teardownGlobalProviders('注册半途失败');
    throw e;
  }
}

/**
 * 拆毁全局注册表：**逐枚** `try/catch`（缺陷 3）——一枚 `dispose()` 抛错不许带走其余的，
 * 且清空登记表与复位 `globalsInstalled` **无条件**执行（`finally` 语义）。
 * 少了这道闸，一次抛错就会留下"半套旧注册 + flag 已置位"：下次挂载直接 return，
 * provider 表里从此是残缺的一套，而且再也补不回来。
 *
 * 两种调用场景同一条纪律：最后一个实例退场（`disposeGlobalProviders`）与
 * 注册半途失败的回滚（`ensureGlobalProviders` 的 catch）。`reason` 只进日志，不参与判定。
 */
function teardownGlobalProviders(reason: string): void {
  try {
    for (const d of globalDisposers) {
      try {
        d.dispose();
      } catch (e: unknown) {
        console.warn(
          `[editor-providers] ${reason}：一枚 disposable dispose 抛错（其余照常拆）：${e instanceof Error ? e.message : String(e)}`,
        );
      }
    }
  } finally {
    globalDisposers.length = 0;
    globalsInstalled = false;
    lastWordsKey = '__unset__';
    // PS-4：四条腿的记忆化换新的（弱表没有 clear；换一张就是把上一整套全丢掉）。
    // 记忆化的键已经带项目引用，但"整套注册被拆毁"意味着下一个 kernel 可能接替，
    // 这里把"绝不把上一个项目的解析结果带过去"做成机制而不是指望键够聪明。
    foldingMemo = new WeakMap();
    inlayHintsMemo = new WeakMap();
    codeLensesMemo = new WeakMap();
    codeActionsMemo = new WeakMap();
    // LAU-6 收尾（注入子通道）：`@原生` 的子语言 worker 是**本模块这一整套注册**的产物
    // （语义 / 折叠 provider 发起的子 parse 才建它），所以它的收账点就在这里——与上面几张
    // 记忆化同一条纪律：整套拆毁 = 上一套注册的账一条不留。
    //
    // 为什么**不**把项目开闭也算一道边界（`project.closed`）：子语言运行时按 descriptor
    // 注册表取（`injection.ts::defaultRuntimeLoader`），注册表是进程级只增表、**与项目无关**
    // ⇒ 同一门子语言在换项目后仍是同一枚 runtime，池子按 `languageId + runtime` 复用是正解；
    // 每开一次项目就 dispose 只会把 ~1 MB 的 wasm 线程白重开一遍（还会把在途子解析判成
    // `disposed`）。真正的越界保留只发生在"整套注册已经不在、线程却还活着"，即这一处。
    //
    // 顺序无所谓（worker 不碰 Monaco 注册面），但**必须在 finally 里**：前面任何一枚
    // disposable 抛错都不许漏掉线程（线程是进程资源，Monaco 那侧的 leak 至少还能被重装盖住）。
    try {
      disposeInjectionClients();
      resetInjectionState();
      // LAU-5：池里的空闲解析线程也在这里收（provider 注册面都不在了，留着线程只占内存）
      closeStructurePool();
    } catch (e: unknown) {
      console.warn(
        `[editor-providers] ${reason}：注入子通道收账抛错（线程可能残留）：${e instanceof Error ? e.message : String(e)}`,
      );
    }
    // 糖面的「源行 → 预览行」快表同理换新：键是投影装配出来的那张数组，留着也不脏
    //（投影换一次就换一张新表 ⇒ 身份变了必然重建），但整套注册拆毁时一并清账最省事也最好读
    previewRowTables = new WeakMap();
    degradedSeams = new Set();
    // 折叠封顶的可见态同理整套换掉：上一套注册留下的"截了尾巴"那句不许挂到下一个 kernel 的文件上
    foldingCaps = new Map();
    // P2-14：待确认的修复预览同理——上一套注册的悬账不许活到下一个 kernel
    //（overlay 已随上一套壳层 effect 退场，条目无处可认领，留着只会误导）
    resetQuickFixPreviews();
    // 项 7：Peek 租约同理整套清账（池的引用计数是 app 级单例的账，不随换项目自己清零）
    peekLeases?.disposeAll();
    peekLeases = null;
  }
}

export function disposeGlobalProviders(): void {
  teardownGlobalProviders('最后一个实例退场');
}

/**
 * 重新挂上 Monarch directive 词表（T5）：`.erb` 语言的 directive 词表 = 基底 `ERB_DIRECTIVES`
 * ∪ 当前项目 adapter 的 `instructionTable.names()`（合并去重排序见 `mergeDirectiveWords` 纯函数）；
 * 表缺席 ⇒ 基底。**项目切换不残留上一项目的词表**：`project.closed` / 卸载一律回基底（与 hover
 * 的"表随项目现取"同一纪律）；重设时 dispose 旧 provider（`setErbDirectiveWords` 内置）。
 *
 * 词表是**模块级资源**（provider 全局一份），故计数与去重键都住在本模块，由 EditorPane 的实例
 * effect 成对调用 `acquireDirectiveWords` / `releaseDirectiveWords`；等值去重挡掉重复重建
 * （双实例时事件触发的第二次 apply 就是被这一道挡掉的）。
 */
export function applyDirectiveWords(kernel: Kernel): void {
  const names = editorTables(kernel).instructionTable?.names?.() ?? null;
  const key = names ? names.join('\u0000') : '';
  if (key === lastWordsKey) return;
  lastWordsKey = key;
  setErbDirectiveWords(monaco, names === null ? null : mergeDirectiveWords(ERB_DIRECTIVES, names));
}

/** 一个实例开始使用 Monarch 词表（与 `releaseDirectiveWords` 成对，挂在组件 effect 上） */
export function acquireDirectiveWords(): void {
  erbWordsUsers += 1;
}

/** 实例退场：最后一个用户离开才把词表回基底（与 `disposeGlobalProviders` 的复位同源） */
export function releaseDirectiveWords(): void {
  erbWordsUsers -= 1;
  if (erbWordsUsers === 0) {
    setErbDirectiveWords(monaco, null);
    lastWordsKey = '__unset__';
  }
}
