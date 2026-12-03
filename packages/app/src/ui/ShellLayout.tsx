import {
  Fragment,
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useReducer,
  useRef,
  useState,
  useSyncExternalStore,
  type CSSProperties,
  type DragEvent as ReactDragEvent,
  type HTMLAttributes,
  type KeyboardEvent as ReactKeyboardEvent,
  type MouseEvent as ReactMouseEvent,
  type PointerEvent as ReactPointerEvent,
  type ReactElement,
  type ReactNode,
} from 'react';
import type { Kernel } from '@kojo/kernel';
import { createPortal } from 'react-dom';
import '../shell-band.css';
// LAU-D1b：方言解析链的宿主表与状态栏一格。事实源 = 组合根同一张 2.0 登记簿
// （键 = v1 `gameId`），与语言服务同一把；解析语义全在 `@kojo/kojo-core`。
import {
  dialectStatusForProject,
  dialectStoreRevision,
  installDialectFactsFor,
  loadWorkspaceDialectOverride,
  subscribeDialectStore,
} from './dialect-binding';
import { kojo2AdapterForProject } from '../bootstrap';
import { setIdentityBandFilled, useIdentityBandSlot } from './identity-band';
import type { EditorCommandContext, EditorCommandContribution, EditorWorkspaceSymbol, ErbParserService, FileEncoding, MarketService, RecentProject, UIPanelContribution } from '@kojo/plugin-api';
import {errorText,  MARKET_SERVICE_KEY } from '@kojo/plugin-api';
import { getVersion } from '@tauri-apps/api/app';
import { invoke } from '@tauri-apps/api/core';
import {
  beginDockCellResize,
  beginLiveResize,
  beginSplitResize,
  defaultLayout,
  DEFAULT_CONTAINER_SIZE,
  dockCellIds,
  effectiveLocation,
  filterGameScopedPanels,
  gameScopeByPlugin,
  loadLayout,
  organizePanels,
  reducer,
  reconcileLayout,
  resetLayout,
  resizeByKey,
  saveLayout,
  SIZE_LIMITS,
  type ContainerKey,
  type LayoutState,
  type OrganizedPanels,
  type ViewDef,
} from './layout';
import { BottomDock } from './bottom-dock';
import {
  PROJECT_OPEN_FOLDER_MENU_ID,
  projectDirFromMenuId,
  projectMenuItemsOf,
} from './project-open-menu';
import {
  PANEL_DRAG_MIME,
  acceptsPanelDrop,
  decodeDroppedPanelIds,
  dropStripsFor,
  nextDropTarget,
  planPanelMoves,
} from './panel-drop';
import {
  RESIZE_HANDLES,
  keyResizeDelta,
  resizeRect,
  type ResizeHandle,
  type Viewport,
} from './float-geometry';
import { beginFloatDrag, beginFloatResize } from './float-drag';
import { loadSugarViewPref, saveSugarViewPref } from './sugar-view';
// 保存时整理空白（E2）：偏好真源在 localStorage（`format-pref.ts`），保存链路每次现读
import { loadFormatOnSavePref, saveFormatOnSavePref } from './format-pref';
// 状态栏即时开关（B 批）：自动换行三档（layout-pref）与空白符五档（editor-display-prefs）
// 的真源与展示词汇都在各自纯模块里；这里只取投影 + 写值，落 Monaco 由既有订阅通路负责。
import {
  loadLayoutPref,
  type LayoutPref,
  nextWordWrapToggle,
  saveWordWrapPref,
  subscribeLayoutPref,
  WORD_WRAP_CHOICES,
  WORD_WRAP_LABELS,
} from './layout-pref';
import { layoutPrefPatch } from './editor-options';
import {
  loadEditorDisplayPrefs,
  nextRenderWhitespaceToggle,
  RENDER_WHITESPACE_CHOICES,
  RENDER_WHITESPACE_LABELS,
  saveEditorDisplayPrefs,
  useEditorDisplayPrefs,
  type EditorDisplayPrefs,
} from './editor-display-prefs';
// 行上内联注解（B8）：同一份偏好形态，默认关；开关真源在 localStorage，这里只写值 + 发意图
import { loadCodeLensPref, saveCodeLensPref } from './code-lens-pref';
import { useNameColorPref } from './semantic-color-pref';
import {
  saveQuickSuggestionsPref,
  saveSuggestDelayPref,
  saveWordBasedSuggestionsPref,
  useQuickSuggestionsPref,
  useSuggestDelayPref,
  useWordBasedSuggestionsPref,
} from './suggest-pref';
// 幽灵文本（内联补全）三格读数（IC 批 A 车道）：形态照 `suggest-pref`，真源在 localStorage
import {
  saveInlineCompletionPref,
  saveInlineMaxCandidatesPref,
  saveInlineMinShowDelayPref,
  useInlineCompletionPref,
  useInlineMaxCandidatesPref,
  useInlineMinShowDelayPref,
} from './inline-completion-pref';
import {
  resetFontZoomPref,
  stepFontZoomPref,
  useFontSizePref,
  useFontZoomPref,
} from './font-size-pref';
import { fileWritableArea, WRITABLE_HINTS, writablePillTitle, writablePillTone } from './file-area';
import { saveBlockedByHostWriteDomain } from './write-domain';
import { locationForbidRoots, workspaceLocationRows, workspaceRootsOf } from './workspace-roots';
// 状态栏三格（批次十 S1）：语言模式 / 缩进 / 编码的偏好与判据都在各自纯逻辑模块里，
// 这里只取「当前活动文件那份 model」并把选择落到 model 上。
import { focusedCtx, openModelAcrossGroups } from './editor-pane-registry';
import { descriptorForPath, FALLBACK_LANGUAGE_ID, availableLanguageDescriptors, languageLabelForId, unavailableLanguageDescriptors, unavailableReason } from '../monaco/language-registry';
import type * as Monaco from '../monaco/entry';
import {
  languageModeChoices,
  resolveModelLanguage,
  setLanguageOverride,
} from './language-mode-pref';
import {
  applyIndentPref,
  indentChoiceFromOptions,
  indentLabel,
  indentLabelFromOptions,
  indentPrefFor,
  nextIndentChoice,
  restorableIndentChoiceFor,
  setIndentPref,
  type IndentTarget,
} from './indentation-pref';
import {
  setWorkspaceOverride,
  subscribeWorkspaceOverrides,
  workspaceOverrideFor,
  workspaceOverridesVersion,
} from './workspace-overrides';
// S2 的编码清单是纯模块（只 import type），静态取即可；动作侧原本想走"点击时装配"，
// 但 `encoding-actions` 既然已经为清单静态进开机图，那条 `import('./encoding-actions')`
// 一个字节也省不下，只会换来 rollup 的「动态+静态混用」警告（S7-首屏清账）⇒ 一并静态引。
// 真正重的那半（monaco 模型池 `editor-model-pool-instance`）仍是点击时的动态装载。
import { createEncodingActions, listEncodings } from './encoding-actions';
import { useAutosavePref } from './autosave-pref';
import {
  applyMotionPref,
  loadMotionPref,
  saveMotionPref,
  type MotionPref,
} from './motion-pref';
// 毛玻璃透明度（2026-10-17 教程打磨批）：真源在 glass-pref 的 localStorage，挂载时写一次根元素，
// 设置页旋钮改值即时联动全场磨砂面（--glass-alpha + data-glass）
import { applyGlassPref, useGlassTransparencyPref } from './glass-pref';
// 主题（2026-10-17 主题系统）：真源在 theme-pref 的 localStorage，挂载/翻开关时写 <html data-theme>，
// 由 themes/*.css 的 :root[data-theme=…] 读；与 glass/motion 同款分层（生效路径单源、可单测）
import { applyThemePref, useThemePref } from './theme-pref';
import { filterSealedPanels, useSealed } from './sealed';
// 可选面板（用户 2026-10-27 反馈 5）：「缺省收起」的面板整只滤掉，设置页给开关请它出来
import { filterHiddenPanels, usePanelVisibility } from './panel-visibility';
import { useDirectMode } from './direct-mode';
import { usePanelVirtualize } from './panel-prefs';
// 2.0 面投影（K2-EDITOR-OPEN-PATHS）：开关关着时恒 undefined，下传面与改动前逐字相同
import { useKojo2Surface } from './kojo2-open-paths';
import {
  applyEndpointEdit,
  isOverridden,
  NO_SERVICE_VIEW,
  resetEndpoint,
  type MarketSourceView,
} from './market-source';
import { updateStatus, type UpdatePhase } from './update-check';
import { UpdateDialog } from './UpdateDialog';
import { UpdateNoticeCard } from './UpdateNoticeCard';
import { useUpdateFlow } from './update-flow';
import { appRelaunch } from './update-relaunch';
// 上次检查记录（UPD-D）：壳层只在检查收尾时往会话真源里记一笔，读数由设置页自订阅
import { recordUpdateCheck } from './update-last-check';
import { isTauri } from '../bridge/invoke';
import { revealFailureText, revealInExplorer } from './reveal-explorer';
import { modalDepth, closeTopModal } from './modal-stack';
import { useNotify } from './NotificationCenter';
import {
  advanceKeySequence,
  buildKeySequenceTree,
  isComposingEvent,
  isEditableKeyTarget,
  nextRovingIndex,
  reportKeyYield,
  resolveEscLayer,
  resolveGlobalKeyGate,
  shouldRunGlobalCommand,
} from './shell-keys';
import {
  buildCommandRegistry,
  buildKeybindingIndex,
  chordFromEvent,
  chordKey,
  commandEnabled,
  type ShellCommandSpec,
} from './commands';
import {
  filterProjectWorkflowCommands,
  projectWorkflowEnabledFor,
  readProjectWorkflow,
  subscribeProjectWorkflow,
} from './project-workflow';
// 内核动作清单（1026 编辑器内核批）：Monaco 内建动作的宿主命令入口，纯数据
import { MONACO_COMMAND_SPECS } from './monaco-command-specs';
import {
  CommandPalette,
  QuickOpen,
  SearchEverywhere,
  WorkspaceSymbols,
  type PaletteReveal,
} from './Palette';
import type { ActiveFileSymbolSource } from './palette-search';
import { effectiveKeybindingOf, useKeybindingsVersion } from './keybindings';
import { NEW_FILE_COMMAND } from './untitled-document';
// 文档内书签（1026 编辑器体感 C 批）：判据与存取全在 ./bookmarks（纯逻辑），这里是命令层
import { clearFileBookmarks, nextBookmark, prevBookmark, toggleBookmark } from './bookmarks';
import {
  collectWorkspaceSymbols,
  workspaceSymbolNotice,
  WORKSPACE_SYMBOL_RENDER_LIMIT,
} from './workspace-symbols';
import { PanelBody, StatusbarItem } from './PanelHost';
// `motionIsFlat` 是 dev 侧收口到 `motion-pref.motionIsReduced` 后保留的别名（新落点用
// `OVERLAY_EXIT_CLASS` 钉退场类名，两边都要，导入并集不是二选一）
import { OVERLAY_EXIT_CLASS, motionIsFlat, useOverlayPresence } from './overlay-chrome';
import { projectDirName } from './window-title';
import { ProblemsStatusItem } from './ProblemPanel';
// 项目名旁的「更多」菜单（C-1a）：复用全站共享 <ContextMenu>（玻璃观感 + WAI-ARIA 键盘），不另造菜单
import { ContextMenu, type ContextMenuItem } from './context-menu';
// 右键菜单（1023 覆盖面批）：根路由挂在 App 壳层，命令注册表在这里——两边靠这根线接头，
// 兜底菜单里的「命令面板 / 设置 / 检查更新」才按得动（判据与命令面板同一份，不另造）。
import {
  isPrimaryButton,
  registerContextMenuCommandRunner,
  registerMenuKeybindingLookup,
} from './context-menu-model';
// 壳层七面的右键菜单（1023 覆盖面批）：菜单数据面在 context-menu-shell（纯函数 + 面声明），
// 这里只注入能力面（快照 + 既有布局动作），不把菜单文案写进这个 2269 行的大文件。
import {
  defaultFloatRect,
  installShellMenuHost,
  maximizedFloatRect,
  type ShellContainerTarget,
  type ShellMenuHost,
} from './context-menu-shell';
import {
  bindSearchPrefs,
  requestReplaceFocus,
  requestSearchFocus,
  setQuery as setSearchStoreQuery,
  snapshot as searchStateSnapshot,
  subscribe as subscribeSearchState,
  unbindSearchPrefs,
} from './search-store';
// 全局搜索（Search Everywhere，2026-10-28 体验对等批）：双击 Shift 的判定是纯函数
// （`search-everywhere-trigger`，单测钉窗口与抑制条件），开关读数照 `tree-sitter-pref` 先例走 localStorage 真源。
import { planDoubleClickShift, type ShiftKeyFrame } from './search-everywhere-trigger';
import { useDoubleShiftPref } from './search-everywhere-pref';
import { Icon } from './icons';
import { SettingsPanel, type SettingsSectionId } from './SettingsPanel';
import { registerSnippetKv } from './snippets-settings-bridge';
import { toggleFullscreen } from './window-fullscreen';

/**
 * 方言事实查询登记（LAU-D1b）：**与语言服务同一个 2.0 登记簿、同一把键**
 * （v1 `gameId` = 方言 id）。项目壳一挂上就登记，状态栏不必等某个文件打开才答得出方言。
 *
 * 登记幂等（后登记覆盖前登记），不另开事实表；查不到就是 `null` ⇒ core 按未绑定处理。
 */
installDialectFactsFor((dialect) => kojo2AdapterForProject({ adapterId: dialect }));

/**
 * 壳层五区布局（2026-10-11 UI 重设计批 P1；定稿 §二）。
 *
 * 区域：顶部工具栏 / 活动栏 + 主侧栏 / 编辑器区 / 副侧栏 / 底部区 / 状态栏。
 * 壳层只懂容器语义（location / group / 显隐 / 尺寸）——零业务知识；面板内容
 * 全部来自 `ui.panel` 槽贡献 + 内建视图（口上文件树，与槽同构注入）。
 *
 * 布局状态持久化在 WebView localStorage（`kojo.ui.layout.v1`，全局一份，
 * 定稿 Q3）——内核存储域零负担。「重置布局」清持久化回落默认。
 */

/** `@` 模式的缺省来源（编辑器区没注入 ⇒ 恒回 `null`，面板照实说"还没有打开文件"） */
const NO_ACTIVE_FILE_SYMBOLS = (): ActiveFileSymbolSource | null => null;

export interface EditorStatusInfo {
  encoding: string;
  eol: string;
  lines: number;
  /** 最近一次自动保存成功的时刻（epochMs；手动保存/切文件不写这条，链路复用 onStatusInfo 不新开协议） */
  autosavedAt?: number | null;
  /** A9 选区/光标读数文案（`选中 …` 或 `行:列`；糖视图/无文件时 ''） */
  sel?: string;
  /**
   * EOL 读数此刻能不能点击切换（W7-H）。
   *
   * 只有"可写 + 原文面"为 true：只读文件（写权限未批准 / 游戏目录 ERB 未解锁）与
   * `.kojo` 预览面挂的是派生只读 model，切换改不到真文件 ⇒ 入口整条不画。
   * 缺省（undefined）= 不可切换，旧上报方零改动。
   */
  eolSwitchable?: boolean;
}

/**
 * 两份状态读数是否等价（纯数据逐字段比；缺省与 null/'' 视为同值）。
 * `sel`/`autosavedAt` 是可选字段，上报方有时带有时不带 ⇒ 按"缺省即空"归一后再比，
 * 否则 `{...} vs {..., sel: undefined}` 这种同一读数会被判成两次变化。
 *
 * PS-6 起这条判据搬到**壳层状态读数 store** 里（见下），ProjectView 不再自己留一份。
 */
export function isSameEditorStatus(a: EditorStatusInfo | null, b: EditorStatusInfo | null): boolean {
  if (a === b) return true;
  if (a === null || b === null) return false;
  return (
    a.encoding === b.encoding &&
    a.eol === b.eol &&
    a.lines === b.lines &&
    (a.autosavedAt ?? null) === (b.autosavedAt ?? null) &&
    (a.sel ?? '') === (b.sel ?? '') &&
    (a.eolSwitchable ?? false) === (b.eolSwitchable ?? false)
  );
}

/* ---------------- PS-6：编辑器状态读数住在这里，不住在壳层 state 里 ---------------- */

/**
 * **编辑器状态读数的叶子 store**（PS-6 第 3 项）。
 *
 * 旧形态：`EditorPane` 每次光标移动都 `onStatusInfo` ⇒ ProjectView `setEditorStatus` ⇒
 * ProjectView 重渲 ⇒ ShellLayout 整壳重渲 ⇒ 挂在 children 里的 EditorPane 又拿到新的一次
 * 元素（三条回调里两条每次现建闭包 ⇒ 它自己也重渲）。**光标一动，全壳跟着抖**，
 * 而那格读数只是状态栏上的十几个字。
 *
 * 新形态：读数写进这个模块级 store，只有订阅它的 `.sb-editor` 小叶子重渲。
 * 内容相等（`isSameEditorStatus`）连通知都不发。
 *
 * 为什么是模块级而不是内核 store：这是**壳层私有的显示量**（与布局 localStorage 同层，
 * 见本文件头注），零业务知识、不进内核域；生命周期与 ProjectView 同步
 * （关项目时由 ProjectView 的卸载钩子清成 null，绝不让上一个文件的读数挂在状态栏上）。
 */
let editorStatusValue: EditorStatusInfo | null = null;
const editorStatusListeners = new Set<() => void>();

/** 写读数（内容没变 ⇒ 连通知都不发） */
export function setShellEditorStatus(info: EditorStatusInfo | null): void {
  if (isSameEditorStatus(editorStatusValue, info)) return;
  editorStatusValue = info;
  for (const notify of [...editorStatusListeners]) notify();
}

export function getShellEditorStatus(): EditorStatusInfo | null {
  return editorStatusValue;
}

export function subscribeShellEditorStatus(listener: () => void): () => void {
  editorStatusListeners.add(listener);
  return () => {
    editorStatusListeners.delete(listener);
  };
}

/** 只读胶囊前的锁形小图标（描边走 currentColor，随 `.sb-writable.ro` 的琥珀档变色；14px 命中区由胶囊 flex 撑到 ≥24px） */
function LockIcon(): ReactElement {
  return (
    <svg
      className="icon sb-lock"
      width={12}
      height={12}
      viewBox="0 0 16 16"
      fill="none"
      stroke="currentColor"
      strokeWidth={1.4}
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
      focusable="false"
    >
      <rect x="3.5" y="7" width="9" height="6.2" rx="1.3" />
      <path d="M5.6 7V5.1a2.4 2.4 0 0 1 4.8 0V7" />
    </svg>
  );
}

/** 状态栏 EOL 两档（与 EditorPane 的 `entry.eol` 同口径，大写） */
export type EditorEolChoice = 'LF' | 'CRLF';

/** 状态栏轻量弹层（一次只开一个；沿用 `.sb-eol-menu` 那套已有 popover 样式惯例） */
type StatusMenu =
  | null
  | 'eol'
  | 'language'
  | 'encoding'
  | 'encoding-reopen'
  | 'encoding-save'
  // B 批两格：自动换行 / 空白符显示（各自 popover，复用同一套 `.sb-eol-menu` 轻量弹层）
  | 'wordWrap'
  | 'whitespace';

/**
 * 编码菜单一项（真源 = S2 `./encoding-actions` 的 `listEncodings()`）。
 * 这里只搬 `id`（进内核显式编码入口）与 `label`（给人看）两格。
 */
export interface EncodingMenuOption {
  readonly id: string;
  readonly label: string;
}

/**
 * 编码动作端口（真身 = S2 的 `EncodingActions` + `listEncodings`）。
 *
 * 签名照 S2 交付面收口：`listEncodings()` / `reopenWithEncoding(path, enc)` /
 * `saveWithEncoding(path, enc)`。S2 的 `createEncodingActions` 是**依赖注入**形态
 * （`kernel.io` + `editorModelPool`），所以真身由本文件的 `createEncodingMenuPort`
 * 在**点击时**装配——壳层模块图不静态摸 Monaco 运行时。
 */
export interface EncodingMenuPort {
  listEncodings(): readonly EncodingMenuOption[];
  reopenWithEncoding(path: string, encoding: string): void | Promise<void>;
  saveWithEncoding(path: string, encoding: string): void | Promise<void>;
}

/** 没有宿主接线时的兜底（单测直接渲染叶子 / 宿主未传端口）：清单照读，动作明确报告而不是假装成功 */
const detachedEncodingPort: EncodingMenuPort = {
  listEncodings: () => listEncodings().map(({ id, label }) => ({ id, label })),
  reopenWithEncoding: () => {
    console.warn('[statusbar] 没有宿主编码端口，重开请求被忽略');
  },
  saveWithEncoding: () => {
    console.warn('[statusbar] 没有宿主编码端口，另存请求被忽略');
  },
};

/**
 * 壳层真身端口：清单同步（S2 的纯模块），动作点击时才拉 monaco 模型池并装配
 * `createEncodingActions({ io: kernel.io, models: editorModelPool })`。
 */
function createEncodingMenuPort(kernel: Kernel): EncodingMenuPort {
  const run = async (kind: EncodingActionKind, path: string, encoding: string): Promise<void> => {
    const { editorModelPool } = await import('./editor-model-pool-instance');
    const actions = createEncodingActions({ io: kernel.io, models: editorModelPool });
    if (kind === 'reopen') await actions.reopenWithEncoding(path, encoding as FileEncoding);
    else await actions.saveWithEncoding(path, encoding as FileEncoding);
  };
  return {
    listEncodings: () => listEncodings().map(({ id, label }) => ({ id, label })),
    reopenWithEncoding: (path, encoding) => run('reopen', path, encoding),
    saveWithEncoding: (path, encoding) => run('save', path, encoding),
  };
}

export type EncodingActionKind = 'reopen' | 'save';

/**
 * 编码动作前要不要确认（脏文档先确认的**唯一判据**，纯函数便于单测）。
 *
 * - 干净文档 ⇒ `null`（不问，直接落地）；
 * - 脏文档 + 重新打开 ⇒ 说明会丢未保存修改；
 * - 脏文档 + 按别的编码另存 ⇒ 说明可能丢字（该编码无法表示的字符会被替换）。
 */
export function encodingConfirmMessage(
  kind: EncodingActionKind,
  encoding: string,
  dirty: boolean,
): string | null {
  if (!dirty) return null;
  return kind === 'reopen'
    ? `重新以 ${encoding} 读取会丢弃当前文件的未保存修改，仍要继续？`
    : `按 ${encoding} 另存可能丢字（无法表示的字符会被替换），仍要继续？`;
}

/** 状态栏两个即时开关命令体需要的最小编辑器面（结构化：宿主传真编辑器，单测传假对象） */
export interface ToggleCommandTarget {
  getModel(): { getLineCount(): number } | null;
}

/**
 * `workbench.toggleWordWrap` 的命令体（**单源可测**：宿主命令表与快捷键都调它，不各写一份）。
 *
 * 作用于**当前焦点编辑器**：只写 `layout-pref.ts` 的真源（`saveWordWrapPref`），活编辑器由
 * `use-editor-preferences.ts` 的 `layoutUnsub` 订阅现读 `layoutPrefPatch` 补发
 * （`updateOptions`）——**同一条偏好通路**，不另开只有状态栏会走的写选项路径；后续打开的文件
 * 走 create options / `applySizeTier` 同源。没有编辑器 / 无活动文件 ⇒ 中文通知（铁律 4），不静默。
 *
 * **Alt+Z 与三档偏好的互操作**（判据在 `layout-pref.nextWordWrapToggle`，此处只说契约）：
 * 按一下在**「开 / 关」两个显式值**间翻转；`tier`（跟随档）视为「跟随体量档」，被显式切换
 * 即离开——切向由**此刻屏幕上那份文档**在档位表上的生效值（`layoutPrefPatch(lineCount).wordWrap`）
 * 决定：生效 `on` ⇒ 写 `off`，生效 `off` ⇒ 写 `on`。`tier` 这一档**不删**（它仍是"没存过键"
 * 与"跟随体量档"的既有真源，作者可在状态栏 / 设置页调回跟随档）。判据自洽、可测、可持久化。
 */
export function applyToggleWordWrap(
  target: ToggleCommandTarget | null,
  notify: (message: string) => void,
): void {
  const model = target?.getModel() ?? null;
  if (!model) {
    notify('当前没有可用的编辑器：先在编辑区点一下再切换自动换行。');
    return;
  }
  const current = loadLayoutPref().wordWrap;
  const tierEffective: 'on' | 'off' = layoutPrefPatch(model.getLineCount()).wordWrap === 'on' ? 'on' : 'off';
  saveWordWrapPref(nextWordWrapToggle(current, tierEffective));
}

/**
 * `workbench.toggleRenderWhitespace` 的命令体：切向 `none ↔ all`（细粒度档留给状态栏 /
 * 设置页五档），其余口径与 {@link applyToggleWordWrap} 逐字同款——写 `editor-display-prefs.ts`
 * 真源、活编辑器经 `displayUnsub` 补发、无编辑器给中文通知。
 */
export function applyToggleRenderWhitespace(
  target: ToggleCommandTarget | null,
  notify: (message: string) => void,
): void {
  if ((target?.getModel() ?? null) === null) {
    notify('当前没有可用的编辑器：先在编辑区点一下再切换空白符显示。');
    return;
  }
  saveEditorDisplayPrefs({
    renderWhitespace: nextRenderWhitespaceToggle(loadEditorDisplayPrefs().renderWhitespace),
  });
}

/**
 * 语言模式落地：Monaco 0.57 的公开出口只有 `editor.setModelLanguage`（`ITextModel` 没有
 * `setLanguage`）。monaco 图**动态取**——壳层与它的状态栏测试都不该静态摸 Monaco 运行时。
 */
function applyModelLanguage(
  model: Monaco.editor.ITextModel,
  languageId: string,
  onError?: (message: string) => void,
): void {
  void import('../monaco/entry')
    .then((monaco) => monaco.editor.setModelLanguage(model, languageId))
    .catch((error: unknown) => {
      if (onError) onError(`语言模式切换未完成：${errorText(error)}`);
      else console.warn('[statusbar] 语言模式切换失败：', error);
    });
}

/** 会话上下文只读真实项目/根事实；activeFile 不能证明「单文件会话」，故不参与判定。 */
export function WorkspaceContextLabels({
  project,
  sessionRoot = null,
}: {
  project: { readonly rootDir?: string | null } | null;
  sessionRoot?: string | null;
  activeFile?: string | null;
}): ReactElement {
  const root = sessionRoot ?? project?.rootDir ?? null;
  if (root === null) return <></>;
  return (
    <>
      <span className="sb-editor sb-context" data-status-cell="" title="当前工作区类型">
        {project === null ? '普通文件夹' : '游戏项目'}
      </span>
      <span className="sb-editor sb-context" data-status-cell="" title="当前以目录作为工作区">
        文件夹会话
      </span>
    </>
  );
}

/** 索引格在无游戏上下文时如实留白，不把初始 0 伪装成一份已完成的索引。 */
export function IndexStatusCell({
  hasGameContext,
  stats,
  indexPct,
  indexFillStyle,
}: {
  hasGameContext: boolean;
  stats: { fileCount: number; fnCount: number; indexing: boolean; indexError: string | null };
  indexPct: number | null;
  indexFillStyle: CSSProperties;
}): ReactElement {
  if (!hasGameContext) {
    return <span className="sb-idx idle" data-status-cell="">无游戏上下文</span>;
  }
  return (
    <span
      className={`sb-idx ${stats.indexError ? 'err' : stats.indexing ? indexPct !== null ? 'in pct' : 'in' : 'ok'}`}
      data-status-cell=""
      {...(stats.indexError
        ? { title: `索引失败：${stats.indexError}` }
        : stats.indexing
          ? { title: indexPct === null ? '索引构建中…' : `索引构建中 ${indexPct}%` }
          : { title: '索引就绪' })}
    >
      <span className="idx-rail" aria-hidden="true">
        <span className="idx-fill" style={indexFillStyle} />
      </span>
      <span className="idx-text">
        {stats.indexError ? (
          '索引失败'
        ) : stats.indexing ? (
          indexPct === null ? '索引构建中…' : `索引构建中 ${indexPct}%`
        ) : (
          <>{stats.fileCount} 文件 · {stats.fnCount} 函数</>
        )}
      </span>
    </span>
  );
}

/**
 * 状态栏的**方言格**（LAU-D1b）：当前工程绑到哪个方言，`未绑定` 也如实说。
 *
 * 口径：**项目级**——识别链结论（`project.adapterId`）优先按工作区覆盖修正，冲突时文案
 * 标「冲突」并在悬停里给出 `core/dialect/mismatch` 的原文；不读文件内断言（断言只影响
 * 那一份文件的诊断，见 `dialect-binding.ts`）。订阅覆盖表是因为 `workspace.json` 是异步
 * 读出来的：读完必须重渲，否则状态栏永远停在识别链那一眼。
 */
export function DialectStatusCell({
  project,
}: {
  project: { readonly adapterId?: string | null; readonly rootDir?: string | null } | null;
}): ReactElement {
  useSyncExternalStore(subscribeDialectStore, dialectStoreRevision, dialectStoreRevision);
  const status = dialectStatusForProject(project);
  return (
    <span
      className={`sb-editor sb-dialect ${status.tone}`}
      data-status-cell=""
      title={status.title}
    >
      {status.label}
    </span>
  );
}

/**
 * 状态栏右区读数（语言模式·缩进·编码·EOL·行数 ／ 选区 ／ 自动保存时刻）。
 *
 * W7-H：EOL 那一格在**可写原文面**变成按钮，点开是 LF / CRLF 两档小菜单
 * （落地由编辑器动作句柄 `switchEol` 负责：`model.pushEOL` + 前后停点 + 标脏，撤销栈上自成一段）。
 * 只读 / 预览 / 没开文件时 `eolSwitchable` 不为 true ⇒ 仍是纯文字（无入口）。
 *
 * 批次十 S1 增三格（只在有活动文件时出现）：
 * - **语言模式**：读当前 model 的 `getLanguageId()`，点开是轻量选择（语言注册面 + 四档固定项），
 *   选中即 `setModelLanguage` + 按路径持久化（`language-mode-pref.ts`），重开时由本组件恢复；
 * - **缩进**：`Tab` / `Spaces:N`，点击循环，`model.updateOptions` 生效并按路径持久化；
 * - **编码**：变成按钮，菜单「以其他编码重新打开…」「另存为…编码」，落地走 S2 的编码动作；
 *   脏文档先确认（重新读取会丢未保存修改 / 按别的编码另存可能丢字）。
 *
 * 导出是给 `packages/app/tests/status-eol-readout.test.ts` / `statusbar-controls.test.ts`
 * 直接渲染取证用；生产消费方仍只有本文件的 `statusbar` 一处。
 */
export function EditorStatusReadout({
  onSwitchEol,
  activeFile,
  dirty = false,
  encodingActions,
  confirmAction,
  onError,
}: {
  onSwitchEol?: (eol: EditorEolChoice) => void;
  /** 当前活动文件（语言 / 缩进 / 编码三格的归属路径；缺省 ⇒ 三格都不画） */
  activeFile?: string | null;
  /** 当前文件脏态（编码动作前要确认） */
  dirty?: boolean;
  /** 编码动作端口（宿主注入真身；缺省 = 只读清单的脱离端口，动作会明确告警不假装成功） */
  encodingActions?: EncodingMenuPort;
  /** 确认框（测试注入；缺省 = `window.confirm`） */
  confirmAction?: (message: string) => boolean;
  /** 失败出口（宿主 = 通知中心 toast；缺省 = console.warn，不静默） */
  onError?: (message: string) => void;
}): ReactElement | null {
  const status = useSyncExternalStore(subscribeShellEditorStatus, getShellEditorStatus, getShellEditorStatus);
  // 两格即时开关的真源投影（写值只落偏好模块，活编辑器由各自的订阅通路 updateOptions；
  // 本格订阅同一张表 ⇒ 值一变就重渲，与编辑器读数同源、不各拿一份）
  const layoutPref = useSyncExternalStore(subscribeLayoutPref, loadLayoutPref, loadLayoutPref);
  // 覆盖表版本（EDW-P7）：换项目 / 改覆盖 / 取消覆盖都会 bump ⇒ 缩进格按新口径重套当前 model
  const overridesEpoch = useSyncExternalStore(
    subscribeWorkspaceOverrides,
    workspaceOverridesVersion,
    workspaceOverridesVersion,
  );
  const displayPrefs = useEditorDisplayPrefs();
  /**
   * EDW-P7 状态栏两格（自动换行 / 空白符）的**分层读写口径**：
   * - 显示取**生效值**（全局 ⊕ 本项目覆盖）——格子里写的东西必须就是编辑器当下的行为；
   * - 写入跟着"这一项有没有项目覆盖"走：本项目覆盖过 ⇒ 改本项目（用户点的就是他看到的
   *   那一层，改完当场生效）；没覆盖过 ⇒ 照旧改全局（老行为一字不改）。
   * 标题里补一句「本项目」，让"我改了为什么别的项目没变"不至于变成谜。
   */
  const projectWrap = workspaceOverrideFor('editor.wordWrap');
  const projectWhitespace = workspaceOverrideFor('editor.renderWhitespace');
  // 覆盖表存的是字符串枚举（`workspace-overrides` 写入时已校验）；类型收窄只在这一处，
  // 认不出的脏值（手改 localStorage）走 `?? 全局` 那半边，不让它流进读数
  const wrapShown: LayoutPref['wordWrap'] =
    typeof projectWrap === 'string' ? (projectWrap as LayoutPref['wordWrap']) : layoutPref.wordWrap;
  const whitespaceShown: EditorDisplayPrefs['renderWhitespace'] =
    typeof projectWhitespace === 'string'
      ? (projectWhitespace as EditorDisplayPrefs['renderWhitespace'])
      : displayPrefs.renderWhitespace;
  const [menu, setMenu] = useState<StatusMenu>(null);
  /** 读数刷新信号（model 语言 / 选项变化、本格写入后用；值本身不参与渲染） */
  const [, refreshReadout] = useState(0);
  /** 编码清单（同步读，仅弹层打开时才取；null = 还没读到） */
  const [encodingList, setEncodingList] = useState<readonly EncodingMenuOption[] | null>(null);
  const path = activeFile ?? null;
  /** 失败出口 ref（固定身份：恢复 effect 不该因宿主每渲染换一次回调而重跑） */
  const onErrorRef = useRef(onError);
  onErrorRef.current = onError;
  // 当前活动文件那份 model（跨组反查；没有活着的 model ⇒ undefined，读数退化到偏好 / 缺省）
  const model = path === null ? undefined : openModelAcrossGroups(path);
  const canSwitchEol = status?.eolSwitchable === true && onSwitchEol !== undefined;
  // 读数消失 / 切到不可切换面（只读、预览）⇒ EOL 菜单不许留在屏上
  useEffect(() => {
    if (!canSwitchEol && menu === 'eol') setMenu(null);
  }, [canSwitchEol, menu]);
  // 轻量 popover 的收场：点别处或 Esc 关掉（不引入新组件库；一次只开一个弹层）
  useEffect(() => {
    if (menu === null) return;
    const onPointerDown = (ev: PointerEvent): void => {
      const target = ev.target as Element | null;
      if (target && target.closest('.sb-eol-wrap')) return;
      setMenu(null);
    };
    const onKeyDown = (ev: KeyboardEvent): void => {
      if (ev.key === 'Escape') setMenu(null);
    };
    document.addEventListener('pointerdown', onPointerDown);
    document.addEventListener('keydown', onKeyDown);
    return () => {
      document.removeEventListener('pointerdown', onPointerDown);
      document.removeEventListener('keydown', onKeyDown);
    };
  }, [menu]);
  // model 自身的语言 / 选项变化 ⇒ 读数跟上（effect 只随 model 身份重挂，不跟刷新信号，免得自激）
  useEffect(() => {
    if (!model) return;
    const subscriptions = [
      model.onDidChangeLanguage(() => refreshReadout((n) => n + 1)),
      model.onDidChangeOptions(() => refreshReadout((n) => n + 1)),
    ];
    return () => {
      for (const subscription of subscriptions) subscription.dispose();
    };
  }, [model]);
  // 重开恢复（语言）：判据与建 model 共用 `resolveModelLanguage`（覆盖 > descriptor）。
  // 无覆盖时以 model **当前**语言当描述符答案 ⇒ 目标恒等于现值、这一拍零动作——
  // 2.0 按正文路由出来的语言不会被这里拉回扩展名判据；有覆盖则强制对齐。
  useEffect(() => {
    if (path === null || !model) return;
    const desired = resolveModelLanguage(path, model.getLanguageId());
    if (desired !== model.getLanguageId()) {
      applyModelLanguage(model, desired, onErrorRef.current);
    }
  }, [path, model]);
  // 重开恢复（缩进）：只有有来源才写 model 选项（不覆盖 Monaco / 编辑器缺省）。
  // EDW-P7：来源有两层——按文件存的档位，或当前项目的覆盖（`editor.indentation`）。
  // 依赖里挂覆盖表版本：换项目 / 改覆盖 / 取消覆盖 ⇒ 当场按新口径重套这一份 model。
  useEffect(() => {
    if (path === null || !model) return;
    const saved = restorableIndentChoiceFor(path);
    if (saved === null) return;
    applyIndentPref(model as unknown as IndentTarget, saved);
    refreshReadout((n) => n + 1);
  }, [path, model, overridesEpoch]);
  if (!status) return null;

  const modelLanguage = model
    ? model.getLanguageId()
    : path === null
      ? null
      : resolveModelLanguage(path, descriptorForPath(path)?.id ?? FALLBACK_LANGUAGE_ID);
  const indentText = model
    ? indentLabelFromOptions(model.getOptions())
    : path === null
      ? null
      : indentLabel(indentPrefFor(path));

  /** 失败出口：宿主有 toast 就走 toast，没有才退 console（绝不静默吞掉） */
  const reportError = (message: string, error: unknown): void => {
    const report = onErrorRef.current;
    if (report) report(`${message}${errorText(error)}`);
    else console.warn(`[statusbar] ${message}`, error);
  };

  /** 选语言：先落偏好（重开恢复的真源），再落到当前 model，最后把读数刷一次 */
  const chooseLanguage = (languageId: string): void => {
    setMenu(null);
    if (path === null) return;
    setLanguageOverride(path, languageId);
    if (model && model.getLanguageId() !== languageId) {
      applyModelLanguage(model, languageId, onErrorRef.current);
    }
    refreshReadout((n) => n + 1);
  };

  /** 点缩进格：Tab → 2 → 4 → 8 → Tab（认不出的档位按偏好当基准） */
  const cycleIndent = (): void => {
    if (path === null) return;
    const current = model
      ? indentChoiceFromOptions(model.getOptions()) ?? indentPrefFor(path)
      : indentPrefFor(path);
    const next = nextIndentChoice(current);
    setIndentPref(path, next);
    applyIndentPref(model as unknown as IndentTarget, next);
    refreshReadout((n) => n + 1);
  };

  const resolveEncodingPort = (): Promise<EncodingMenuPort> =>
    Promise.resolve(encodingActions ?? detachedEncodingPort);

  /** 打开编码清单（两类动作共用一个清单弹层） */
  const openEncodingList = (kind: 'reopen' | 'save'): void => {
    setEncodingList(null);
    setMenu(kind === 'reopen' ? 'encoding-reopen' : 'encoding-save');
    void resolveEncodingPort()
      .then((port) => setEncodingList(port.listEncodings()))
      .catch((error: unknown) => {
        reportError('编码清单读取失败：', error);
        setMenu(null);
      });
  };

  /** 选定编码：脏文档先确认，再交给编码动作落地 */
  const runEncoding = (encoding: string): void => {
    const kind: 'reopen' | 'save' = menu === 'encoding-reopen' ? 'reopen' : 'save';
    setMenu(null);
    if (path === null) return;
    const message = encodingConfirmMessage(kind, encoding, dirty);
    if (message !== null) {
      const confirm =
        confirmAction ?? ((text: string) => typeof window !== 'undefined' && window.confirm(text));
      if (!confirm(message)) return;
    }
    void resolveEncodingPort()
      .then((port) =>
        kind === 'reopen' ? port.reopenWithEncoding(path, encoding) : port.saveWithEncoding(path, encoding),
      )
      .catch((error: unknown) => {
        reportError('编码动作未完成：', error);
      });
  };

  return (
    <>
      {/* 语言模式格（S1）：只在有活动文件时出现；读数 = 当前 model 语言的**人读名**
          （LAU-3：id 只进 `title`，作者不该在状态栏读到 `kojo-erb` / `kojo-legacy` 这种契约名） */}
      {path !== null && modelLanguage !== null ? (
        <span className="sb-editor sb-lang" data-status-cell="">
          <span className="sb-eol-wrap">
            <button
              type="button"
              className="sb-eol"
              data-status-cell=""
              aria-haspopup="menu"
              aria-expanded={menu === 'language'}
              title={`当前语言模式：${languageLabelForId(modelLanguage)}（id=${modelLanguage}，点击切换）`}
              onClick={() => setMenu(menu === 'language' ? null : 'language')}
            >
              {languageLabelForId(modelLanguage)}
            </button>
            {menu === 'language' ? (
              <span className="sb-eol-menu" role="menu" aria-label="语言模式">
                {/* 可点项 = **此刻可被认领**的那一批（§4.4：选择器列表统一走 isAvailable） */}
                {languageModeChoices(
                  availableLanguageDescriptors().map((descriptor) => descriptor.id),
                ).map((id) => (
                  <button
                    key={id}
                    type="button"
                    role="menuitemradio"
                    aria-checked={modelLanguage === id}
                    className={`sb-eol-item${modelLanguage === id ? ' on' : ''}`}
                    title={`id=${id}`}
                    onClick={() => chooseLanguage(id)}
                  >
                    {languageLabelForId(id)}
                  </button>
                ))}
                {/* 封存的 / 没开的语言**列出来但点不动**，并说清去哪儿开（铁律 4：不许静默消失，
                    否则作者看到 `.kojo` 变成「纯文本」却找不到原因） */}
                {unavailableLanguageDescriptors().map((descriptor) => {
                  const reason = unavailableReason(descriptor);
                  return (
                    <button
                      key={descriptor.id}
                      type="button"
                      role="menuitem"
                      aria-disabled="true"
                      disabled
                      className="sb-eol-item dim"
                      title={reason === null ? `id=${descriptor.id}` : `${reason.full}（id=${descriptor.id}）`}
                    >
                      {descriptor.label}（{reason?.short ?? '不可用'}）
                    </button>
                  );
                })}
              </span>
            ) : null}
          </span>
        </span>
      ) : null}
      {/* 缩进格（S1）：点击循环 Tab / 2 / 4 / 8 */}
      {indentText !== null ? (
        <button
          type="button"
          className="sb-eol sb-indent"
          data-status-cell=""
          title="缩进：点击在 Tab / 2 / 4 / 8 间切换"
          onClick={cycleIndent}
        >
          {indentText}
        </button>
      ) : null}
      <span className="sb-editor" data-status-cell="">
        {path !== null ? (
          <span className="sb-eol-wrap">
            <button
              type="button"
              className="sb-eol"
              data-status-cell=""
              aria-haspopup="menu"
              aria-expanded={menu === 'encoding' || menu === 'encoding-reopen' || menu === 'encoding-save'}
              title={`当前编码：${status.encoding}（点击转换编码）`}
              onClick={() => setMenu(menu === 'encoding' ? null : 'encoding')}
            >
              {status.encoding}
            </button>
            {menu === 'encoding' ? (
              <span className="sb-eol-menu" role="menu" aria-label="编码">
                <button type="button" role="menuitem" className="sb-eol-item" onClick={() => openEncodingList('reopen')}>
                  以其他编码重新打开…
                </button>
                <button type="button" role="menuitem" className="sb-eol-item" onClick={() => openEncodingList('save')}>
                  另存为…编码
                </button>
              </span>
            ) : null}
            {menu === 'encoding-reopen' || menu === 'encoding-save' ? (
              <span className="sb-eol-menu" role="menu" aria-label="选择编码">
                {encodingList === null ? (
                  <span className="sb-eol-note">读取编码清单…</span>
                ) : encodingList.length === 0 ? (
                  <span className="sb-eol-note">没有可用编码</span>
                ) : (
                  encodingList.map((option) => (
                    <button
                      key={option.id}
                      type="button"
                      role="menuitem"
                      className={`sb-eol-item${option.id === status.encoding ? ' on' : ''}`}
                      title={option.id}
                      onClick={() => runEncoding(option.id)}
                    >
                      {option.label}
                    </button>
                  ))
                )}
              </span>
            ) : null}
          </span>
        ) : (
          status.encoding
        )}{' '}
        ·{' '}
        {canSwitchEol ? (
          <span className="sb-eol-wrap">
            <button
              type="button"
              className="sb-eol"
              data-status-cell=""
              aria-haspopup="menu"
              aria-expanded={menu === 'eol'}
              title={`当前换行符：${status.eol}（点击切换 LF / CRLF）`}
              onClick={() => setMenu(menu === 'eol' ? null : 'eol')}
            >
              {status.eol}
            </button>
            {menu === 'eol' ? (
              <span className="sb-eol-menu" role="menu" aria-label="换行符">
                {(['LF', 'CRLF'] as const).map((choice) => (
                  <button
                    key={choice}
                    type="button"
                    role="menuitemradio"
                    aria-checked={status.eol === choice}
                    className={`sb-eol-item${status.eol === choice ? ' on' : ''}`}
                    onClick={() => {
                      setMenu(null);
                      // 已是目标档：只收菜单，不制造一次无意义的脏
                      if (status.eol !== choice) onSwitchEol?.(choice);
                    }}
                  >
                    {choice}
                  </button>
                ))}
              </span>
            ) : null}
          </span>
        ) : (
          status.eol
        )}{' '}
        · {status.lines} 行
      </span>
      {/* 自动换行格（B 批）：展示并切换 `layout-pref` 三档（跟随档 / 开 / 关）。
          写值 = 偏好真源，活编辑器与后续打开的文件都走同一条订阅通路即时生效；
          无活动文件时整格不渲染（与相邻三格同一判据）。 */}
      {path !== null ? (
        <span className="sb-eol-wrap">
          <button
            type="button"
            className="sb-eol sb-wordwrap"
            data-status-cell=""
            aria-haspopup="menu"
            aria-expanded={menu === 'wordWrap'}
            title={`自动换行：${WORD_WRAP_LABELS[wrapShown]}${projectWrap === undefined ? `` : `（本项目）`}（点击切换）`}
            onClick={() => setMenu(menu === 'wordWrap' ? null : 'wordWrap')}
          >
            {WORD_WRAP_LABELS[wrapShown]}
          </button>
          {menu === 'wordWrap' ? (
            <span className="sb-eol-menu" role="menu" aria-label="自动换行">
              {WORD_WRAP_CHOICES.map((choice) => (
                <button
                  key={choice}
                  type="button"
                  role="menuitemradio"
                  aria-checked={wrapShown === choice}
                  className={`sb-eol-item${wrapShown === choice ? ' on' : ''}`}
                  onClick={() => {
                    setMenu(null);
                    if (wrapShown !== choice) {
                      if (projectWrap === undefined) saveWordWrapPref(choice);
                      else setWorkspaceOverride('editor.wordWrap', choice);
                    }
                  }}
                >
                  {WORD_WRAP_LABELS[choice]}
                </button>
              ))}
            </span>
          ) : null}
        </span>
      ) : null}
      {/* 空白符显示格（B 批）：展示并切换 `editor-display-prefs` 的五档（Monaco 登记值，
          标签只做中文展示、落 Monaco 前零翻译）；写值即真源、订阅通路即时生效，
          无活动文件时整格不渲染。 */}
      {path !== null ? (
        <span className="sb-eol-wrap">
          <button
            type="button"
            className="sb-eol sb-whitespace"
            data-status-cell=""
            aria-haspopup="menu"
            aria-expanded={menu === 'whitespace'}
            title={`空白符显示：${RENDER_WHITESPACE_LABELS[whitespaceShown]}${projectWhitespace === undefined ? `` : `（本项目）`}（点击切换）`}
            onClick={() => setMenu(menu === 'whitespace' ? null : 'whitespace')}
          >
            {RENDER_WHITESPACE_LABELS[whitespaceShown]}
          </button>
          {menu === 'whitespace' ? (
            <span className="sb-eol-menu" role="menu" aria-label="空白符显示">
              {RENDER_WHITESPACE_CHOICES.map((choice) => (
                <button
                  key={choice}
                  type="button"
                  role="menuitemradio"
                  aria-checked={whitespaceShown === choice}
                  className={`sb-eol-item${whitespaceShown === choice ? ' on' : ''}`}
                  onClick={() => {
                    setMenu(null);
                    if (whitespaceShown !== choice) {
                      if (projectWhitespace === undefined) saveEditorDisplayPrefs({ renderWhitespace: choice });
                      else setWorkspaceOverride('editor.renderWhitespace', choice);
                    }
                  }}
                >
                  {RENDER_WHITESPACE_LABELS[choice]}
                </button>
              ))}
            </span>
          ) : null}
        </span>
      ) : null}
      {status.sel ? (
        <span className="sb-sel" data-status-cell="">
          {status.sel}
        </span>
      ) : null}
      {/* 自动保存轻指示（A6）：同一条 onStatusInfo 链路带出的读数，不做第二个协议 */}
      {status.autosavedAt != null ? (
        <span
          className="sb-editor"
          data-status-cell=""
          title={`自动保存于 ${new Date(status.autosavedAt).toLocaleTimeString()}`}
        >
          自动保存 {new Date(status.autosavedAt).toLocaleTimeString()}
        </span>
      ) : null}
    </>
  );
}


/**
 * 壳层工作台 API（P3：编辑器区空态动作按钮用——壳层持有 picker/命令注册表，
 * 空态在 children 里，需反向取得触发入口）。
 */
export interface WorkbenchApi {
  openQuickOpen: () => void;
  openPalette: () => void;
  hasCommand: (id: string) => boolean;
  /** 执行命令（when 不满足 / 不存在 → false；抛错隔离记日志） */
  runCommand: (id: string) => boolean;
}

interface Props {
  kernel: Kernel;
  /** 壳层内建视图（与槽同构的贡献形态；如口上文件树 → group:'explorer'） */
  builtinViews: UIPanelContribution[];
  /** 编辑器区内容（只读横幅 + 编辑器/空态） */
  children: ReactNode;
  /**
   * 写权限状态（项目级授权口径）。
   *
   * 状态栏那颗胶囊**有活动文件时先问这份文件此刻能不能写**（`kernel.io.isWritable`，
   * 与保存闸同一份事实；批准覆盖到的口上区文件批准后立刻翻绿），没有活动文件才回落到
   * 这个布尔。区域仍参与判定：工作区恒绿、口上区未获权限时给出破例入口。
   */
  writable: boolean;
  /** 当前活动文件（状态栏可写胶囊的区域依据；判定与编辑器共用 `file-area.ts` 一把尺子） */
  activeFile?: string | null;
  onReauth: () => void;
  /**
   * 打开「开发者的碎碎念」纸条（EDW-P0-ONBOARD）：首启不再自弹，唯一入口是设置页「关于」。
   */
  onOpenDevNote?: () => void;
  /** 当前文件脏态（状态栏保存态指示） */
  dirty: boolean;
  /**
   * 全局未保存文件数（VIS-24 · D-6）：状态栏那颗从"当前文件的保存态"改成
   * "整窗口有几份没落盘"的可点计数——同一件脏事在标签条 / 工具条 / 状态栏说三遍，
   * 只有这一遍是**可操作的**（点了就走全部保存）。0 ⇒ 不画数字，回落原措辞。
   */
  dirtyCount?: number;
  /**
   * 状态栏 EOL 读数切档的落地入口（W7-H）。缺省 = 读数不可点；
   * EditorPane 上报 `eolSwitchable: true` 时才画入口。
   */
  onSwitchEol?: (eol: EditorEolChoice) => void;
  /** 索引状态（状态栏左区） */
  stats: { fileCount: number; fnCount: number; indexing: boolean; indexError: string | null };
  /** 命令执行上下文（ui.toolbar / 命令面板消费） */
  commandCtx: EditorCommandContext;
  /** 当前真实会话根（普通文件夹 / 游戏项目共用）；无可靠根时不猜会话类型。 */
  sessionRoot?: string | null;
  /** 关闭项目入口（工具栏右区；欢迎页回退） */
  onCloseProject?: () => void;
  /** 重载项目入口（工具栏左区，项目标签旁） */
  onReloadProject?: () => void;
  /**
   * 「打开最近项目」子菜单的数据源（WS-07）：与欢迎页最近列表同一份（宿主 App 的 `recent`）。
   * 菜单项构造在 `project-open-menu.ts`（纯函数）：剔当前项目、最多 8 条、label 取末段、
   * 完整路径进悬停提示。
   */
  recentProjects?: readonly RecentProject[];
  /**
   * 按目录换项目（WS-07）：脏确认 / 换根守卫 / 写域重新交付全部走宿主既有 `openProject`
   * ——壳层只把"点了哪一条"交回去，不认识打开流程的任何一步。
   */
  onOpenProject?: (dir: string) => void;
  /** 「打开另一个游戏目录…」入口（系统目录对话框；与欢迎页同一个 chooseAndOpen） */
  onOpenProjectFolder?: () => void;
  /** 快速打开候选文件（P2；壳层泛型路径列表，零业务知识） */
  quickOpenFiles?: readonly string[];
  /**
   * 快速打开「最近打开」一节（1020 编辑器体感批）：路径清单，最新在前。
   * 空查询时置顶成一节；不在 `quickOpenFiles` 里的条目（别的项目的）自然被跳过。
   */
  quickOpenRecent?: readonly string[];
  /**
   * `Ctrl+P` 里 `@` 模式的符号来源（编辑器区注入）。
   * 壳层不认识"符号从哪来"——它只把这个函数交给面板；真源是编辑器的位点探针
   * （与大纲 / 吸顶 / 面包屑同一棵树），见 `ProjectView` 那侧的接线。
   */
  activeFileSymbols?: () => ActiveFileSymbolSource | null;
  /** 快速打开选中回调 */
  onOpenFile?: (path: string) => void;
  /** 编辑器区注入的壳层命令（P3：关闭标签 / 全部保存；与内建布局命令合并进统一注册表） */
  extraCommands?: readonly ShellCommandSpec[];
  /** 工作台 API 注册（P3：编辑器区空态动作按钮反向取得 picker/命令入口；卸载时 null） */
  onRegisterWorkbench?: (api: WorkbenchApi | null) => void;
  /**
   * 内建视图的**宿主版本闸**（PS-6 正确性修复）：`面板 id → 计数`。
   *
   * 这些面板由宿主用可变 ref 桥 props（组件身份必须恒定，否则整棵树每次重挂），
   * `PanelBody` 的 memo 三条比较项对它们恒相等 ⇒ 桥里换了新 index / activeFile / 失效信号
   * 也送不进去。宿主每次改桥就抬一次对应那格的数，壳层原样转给 `PanelBody.hostVersion`。
   *
   * 表里没有的面板（插件面板）拿 `undefined` ⇒ 比较按 0 走，行为与改动前逐字一致。
   */
  panelHostVersions?: Readonly<Record<string, number>>;
  /**
   * 当前项目所属的游戏 id（`GameProject.adapterId`；2026-10-20 游戏域面板闸）。
   *
   * 壳层拿它跟 `game.adapter` 槽的贡献方插件 id 对表，**只编排本游戏 adapter 的面板**：
   * 两个 adapter 各贡献一枚「我的口上项目」（同图标同标题），并装时活动栏会出现两枚
   * 一模一样的「工作区」图标，而另一游戏的面板在本项目上落点不同（部署会把口上文件
   * 铺错层）。判据是 id 相等、不是游戏名——壳层仍零游戏知识。
   *
   * 缺省 / null（无项目、旧消费方）不过闸，编排结果与改动前逐字一致。
   */
  activeAdapterId?: string | null;
}

/** 视图在活动栏的位置：组成员全为低频（defaultActive:false）→ 底部区（定稿 §四插件状态齿轮位） */
function isLowFreqView(v: ViewDef): boolean {
  return v.panels.every((p) => p.defaultActive === false);
}

/* ==================== 布局动效（1026-b 动效批） ==================== */

/**
 * 浮层退场的等待时长 = `--dur-2`（见 `styles-project.css` 的
 * `.overlay-host.ov-exiting { animation: overlay-out var(--dur-2) … }`）。
 * 这个数**必须与那条规则一致**：短了淡出被截断，长了面板已经卸了还白等。
 * 不做 `getComputedStyle` 现读——根元素上取自定义属性要强制样式解算，而这里
 * 每个浮层关一次就要问一次，收益只有"改 token 能自动跟上"一项。
 */
const OVERLAY_EXIT_MS = 200;
/**
 * 侧栏 / 底部区的收放时长，同样必须与 `motion-layout.css` 的过渡逐档一致
 * （`--dur-1` 120 / `--dur-2` 200）。侧栏是"每会话上百次的命令"，取短档；
 * 底部区一次动 200px 高，短档会读成"被切掉"。
 */
const SIDEBAR_MOTION_MS = 120;
const BOTTOMBAR_MOTION_MS = 200;
/** zen 换场的整壳淡入时长（= `--dur-2`，见 `motion-layout.css` 的 `mtn-shell-in`） */
const ZEN_MOTION_MS = 200;

/**
 * 布局容器的「在场」保活：关掉后先留在 DOM 里把宽度/高度过渡跑完，再真卸载。
 *
 * 三种相位各有一件正事（对齐 `motion-layout.css` 的同名类）：
 * - `mounted`：节点在不在树上。`false` ⇒ 渲染处整块不挂。
 * - `closing`：正在收起。渲染处把尺寸写成 0 并挂 `.mtn-closing`（不接指针），
 *   于是 `.sidebar { transition: width }` 从原尺寸插值到 0 —— 这一条**只在命令/按钮
 *   触发的开合**上成立；拖拽把手那一路由 `data-resizing` 把过渡关掉（跟手优先）。
 * - `entering`：收起动画跑完、节点已经真卸掉了，再打开时**新节点没有起点可插值**
 *   （`transition` 需要同一节点的前后两个值），所以挂一次性入场关键帧 `.mtn-enter`。
 *   首帧（`prev === open`）不发这个标记：项目刚打开时侧栏本来就在场，
 *   不该在 Monaco 初始化那一帧再抖一次宽度。
 *
 * `ms` 取 `--dur-1`（侧栏 120）/ `--dur-2`（底部区 200），与 CSS 同档。
 */
function useLayoutPresence(open: boolean, ms: number): { mounted: boolean; closing: boolean; entering: boolean } {
  const [state, setState] = useState({ mounted: open, closing: false, entering: false });
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const wasOpen = useRef(open);
  useEffect(() => {
    const prev = wasOpen.current;
    wasOpen.current = open;
    if (prev === open) return;
    if (timer.current !== null) {
      clearTimeout(timer.current);
      timer.current = null;
    }
    if (open) {
      setState((cur) =>
        cur.mounted
          ? { mounted: true, closing: false, entering: false }
          : { mounted: true, closing: false, entering: true },
      );
      return;
    }
    setState((cur) => (cur.mounted ? { mounted: true, closing: true, entering: false } : cur));
    if (motionIsFlat()) {
      setState({ mounted: false, closing: false, entering: false });
      return;
    }
    timer.current = setTimeout(() => setState({ mounted: false, closing: false, entering: false }), ms);
  }, [open, ms]);
  useEffect(
    () => () => {
      if (timer.current !== null) clearTimeout(timer.current);
    },
    [],
  );
  return state;
}

export function ShellLayout(props: Props): ReactElement {
  const {
    kernel,
    builtinViews,
    children,
    writable,
    activeFile,
    onReauth,
    onOpenDevNote,
    dirty,
    dirtyCount = 0,
    onSwitchEol,
    stats,
    commandCtx,
    sessionRoot,
    onCloseProject,
    onReloadProject,
    recentProjects,
    onOpenProject,
    onOpenProjectFolder,
    quickOpenFiles,
    quickOpenRecent,
    activeFileSymbols,
    onOpenFile,
    extraCommands,
    onRegisterWorkbench,
    panelHostVersions,
    activeAdapterId = null,
  } = props;

  /** 封存总闸（`sealed.ts`；默认封存）：封存态下 `SEALED_PANEL_IDS` 清单里的插件面板整只不进编排 */
  const sealed = useSealed();
  /**
   * 可选面板的显隐（`panel-visibility.ts`；缺省收起）：「口上 XML」这类面板缺省不进活动栏，
   * 用户在设置页勾一下才请它出来。快照是 `id → 是否显示`，没变则同引用（memo 依赖才成立）。
   */
  const optionalPanelsVisible = usePanelVisibility();
  /** 直连模式开关（`direct-mode.ts`；默认关）：设置页里经封存总闸 gated——封存态不渲染 */
  const directMode = useDirectMode();
  /**
   * 面板 UI 偏好：长列表视口化（`panel-prefs.ts`；默认关）。
   *
   * 真源是壳层私有的 localStorage 偏好 + 订阅；这里只持有投影并**即时下传**给面板。
   * `usePanelVirtualize` 走 `useSyncExternalStore`，设置页一翻开关即重渲染本壳层 ⇒
   * 下面 `uiPrefs` 重算 ⇒ 面板以新偏好重渲染（无需重开设置页）。
   */
  const panelVirtualize = usePanelVirtualize();
  /**
   * 2.0 面投影（K2-EDITOR-OPEN-PATHS）：开关打开时把「扩展名」这一格下传给面板/浮层，
   * 新建向导据此**追加**一个 2.0 文件选项（扩展名由宿主给，插件侧零字面量）。
   * 开关关着 ⇒ `undefined`，`uiPrefs` 的形状与改动前逐字相同。
   */
  const kojo2Surface = useKojo2Surface();
  /** 下传给面板的偏好投影（对象身份随开关稳定，开关不变则面板不因它白重渲染） */
  const uiPrefs = useMemo(
    () => ({ panelVirtualize, ...(kojo2Surface ? { kojo2: kojo2Surface } : {}) }),
    [panelVirtualize, kojo2Surface],
  );
  const allPanels = useMemo(() => {
    // 游戏域面板闸：`game.adapter` 槽现取「贡献方插件 id → 游戏 id」映射，
    // 只编排本游戏 adapter 的面板（否则活动栏出现两枚同图标的「工作区」）
    const scoped = filterGameScopedPanels(
      [...builtinViews, ...kernel.slots.query('ui.panel')],
      gameScopeByPlugin(kernel.slots.query('game.adapter')),
      activeAdapterId,
    );
    // 可选面板闸（用户反馈 5）：「口上 XML」这类缺省收起的先滤掉，用户在设置页打开才进来
    return filterSealedPanels(filterHiddenPanels(scoped, optionalPanelsVisible), sealed);
  }, [kernel, builtinViews, sealed, activeAdapterId, optionalPanelsVisible]);
  const toolbarItems = useMemo(() => kernel.slots.query('ui.toolbar'), [kernel, builtinViews]);
  const statusbarItems = useMemo(() => kernel.slots.query('ui.statusbar'), [kernel, builtinViews]);
  /** 状态栏编码格的落地端口（S2 显式编码读写的真身装配；动作在点击时才拉 monaco 模型池） */
  const statusEncodingActions = useMemo(() => createEncodingMenuPort(kernel), [kernel]);
  const slotCommands = useMemo(() => kernel.slots.query('editor.command'), [kernel, builtinViews]);
  const overlayItems = useMemo(() => kernel.slots.query('ui.overlay'), [kernel, builtinViews]);

  const [layout, dispatch] = useReducer(reducer, undefined as unknown as LayoutState, () =>
    reconcileLayout(loadLayout(), organizePanels(allPanels, {})),
  );
  // 渲染用的编排排除已浮动的面板（它们不在三容器里重复显示）
  const dockedPanels = useMemo(
    () => allPanels.filter((p) => layout.floating[p.id] === undefined),
    [allPanels, layout.floating],
  );
  const org: OrganizedPanels = useMemo(
    () => organizePanels(dockedPanels, layout.panelLocations),
    [dockedPanels, layout.panelLocations],
  );

  // 清洗总闸的再清洗必须基于全体面板（含浮动的），否则浮动 id 会被误清洗掉
  const fullOrg = useMemo(
    () => organizePanels(allPanels, layout.panelLocations),
    [allPanels, layout.panelLocations],
  );
  const fullOrgRef = useRef(fullOrg);
  fullOrgRef.current = fullOrg;
  // 总闸切换 / 换项目（游戏域面板闸换了一批可见面板）/ 设置页开了某只可选面板
  // 后面板集合增删，active/override 可能失效——重跑一次清洗器（首跑跳过，挂载时已清洗过）
  const panelSetSkipFirstRef = useRef(true);
  useEffect(() => {
    if (panelSetSkipFirstRef.current) {
      panelSetSkipFirstRef.current = false;
      return;
    }
    dispatch({ type: 'reconcile', org: fullOrgRef.current });
  }, [sealed, activeAdapterId, optionalPanelsVisible]);

  // 持久化（壳层私事，localStorage；变更即存，体量小无需去抖）
  useEffect(() => saveLayout(layout), [layout]);

  // zen / overlay / picker 的 ref 供全局键盘读取最新值（Esc 优先级链）
  const zenRef = useRef(layout.zen);
  zenRef.current = layout.zen;

  /**
   * zen 换场（B5）：进 / 出全禅模式是**换整棵树**（`.shell zen` 与 `.shell` 是同一位置上
   * 两种不同元素，React 直接卸载重建，连 Monaco 都换了一份），任何逐元素收放都跨不过这次
   * 重建。能诚实做到的是"接得住"：新挂上的那层壳 200ms 淡入，整屏元素不至于啪地换掉。
   *
   * 标记落在 `useLayoutEffect` 而不是 `useEffect`：layout 阶段的状态更新会在浏览器第一次
   * 绘制**之前**同步重渲 ⇒ 新壳的第一帧就带着淡入类。换成 useEffect 会先画一帧全亮的壳、
   * 再从头淡入，读起来是一下闪光。
   * 打开项目时不动它（首帧 `zenWas` 与 `layout.zen` 相等 ⇒ 不发标记），首屏不必再淡一次。
   */
  const [shellEnter, setShellEnter] = useState(false);
  const zenWas = useRef(layout.zen);
  useLayoutEffect(() => {
    if (zenWas.current === layout.zen) return;
    zenWas.current = layout.zen;
    if (motionIsFlat()) {
      setShellEnter(false);
      return;
    }
    setShellEnter(true);
    const timer = setTimeout(() => setShellEnter(false), ZEN_MOTION_MS);
    return () => clearTimeout(timer);
  }, [layout.zen]);

  /* -------------------- P2：命令注册表 + picker/overlay 状态 -------------------- */

  const [paletteOpen, setPaletteOpen] = useState(false);
  const [quickOpen, setQuickOpen] = useState(false);
  /** 工作区符号面板（D2 · Ctrl+T）：与上面两个 picker 同一层 Esc 优先级 */
  const [symbolsOpen, setSymbolsOpen] = useState(false);
  /** 全局搜索（Search Everywhere，2026-10-28 体验对等批）：综合档；双击 Shift / 命令面板呼出 */
  const [searchEverywhereOpen, setSearchEverywhereOpen] = useState(false);
  const [activeOverlay, setActiveOverlay] = useState<{ id: string; payload?: unknown } | null>(null);
  const overlayRef = useRef(activeOverlay);
  overlayRef.current = activeOverlay;
  /**
   * 正在退场的那一扇（只记 id，贡献对象仍从插槽现查——槽换版本时退场那一帧也读得到
   * 最新那份；CSS `overlay-out` 从批次十一就备着，缺的一直是"挂类"这一步）。
   */
  const [exitingOverlayId, setExitingOverlayId] = useState<string | null>(null);
  const overlayExitTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  /**
   * 浮层退场（视觉批十四起 · 1026 动效批收口成**唯一**关闭通道）：
   * 关的时候先把面板挂 `.ov-exiting` 播 200ms 的 `overlay-out`，再卸 DOM。
   *
   * 四条路都必须进这里，漏一条就是"三条有退场、一条硬切"：
   * ① Esc（全局键盘 `resolveEscLayer` 判到 `overlay` 那一层）；
   * ② 点遮罩（`onMouseDown`，只认左键）；
   * ③ 浮层自己的 ✕ / 页脚按钮 —— 它们并不直接调这个函数，而是发
   *    `kernel.bus.emit('ui.overlay.close', { id })`（`shell-overlays.ts` 给五家注的
   *    `close`）；`ui.overlay.close` 的订阅者（下面 useEffect）把它转成本函数。
   *    当年那条订阅是**直接** `setActiveOverlay(null)`，于是"按钮关 = 零退场"，
   *    现在补上同一口。
   * ④ 打开/关闭意图事件本身。
   *
   * `id` 是"关的是哪一扇"的闸：浮层甲的收尾动作不该把刚开的乙关掉。
   * `data-motion='reduced'` / 系统 prefers-reduced-motion 下**同步卸载**——
   * 动画已被 CSS 压平，再等 200ms 就只是空窗（见 `motionIsFlat`）。
   */
  const dismissOverlay = useCallback((id?: string) => {
    const cur = overlayRef.current;
    if (cur === null) return;
    if (id !== undefined && id !== cur.id) return;
    setActiveOverlay(null);
    if (overlayExitTimer.current !== null) clearTimeout(overlayExitTimer.current);
    if (motionIsFlat()) {
      overlayExitTimer.current = null;
      setExitingOverlayId(null);
      return;
    }
    setExitingOverlayId(cur.id);
    overlayExitTimer.current = setTimeout(() => setExitingOverlayId(null), OVERLAY_EXIT_MS);
  }, []);
  useEffect(
    () => () => {
      if (overlayExitTimer.current !== null) clearTimeout(overlayExitTimer.current);
    },
    [],
  );
  const pickerRef = useRef(false);
  pickerRef.current = paletteOpen || quickOpen || symbolsOpen || searchEverywhereOpen;
  /**
   * 双击 Shift 呼出全局搜索（2026-10-28 体验对等批）的两样壳层账：
   * - `doubleShiftPendingRef`：窗口内的纯 Shift 连击清单（判定本体是纯函数，这里只存账本）；
   * - `doubleShiftOnRef`：偏好读数镜像——全局键处理器那个 effect 挂载一次不重挂，
   *   闭包里读不到最新 state，照 zen/settings 那批 ref 镜像的既有写法走。
   */
  const doubleShiftPendingRef = useRef<readonly ShiftKeyFrame[]>([]);
  const doubleShiftOn = useDoubleShiftPref();
  const doubleShiftOnRef = useRef(doubleShiftOn);
  doubleShiftOnRef.current = doubleShiftOn;
  /**
   * 项目名旁「更多」菜单的锚点（C-1a 工具栏分组批）：null = 关。
   * 「关闭项目」是破坏性动作，从右侧视图开关那一排收拢到这里（菜单项 danger 危险色），
   * 菜单本体走共享 `<ContextMenu>`（Esc/外点关闭与焦点归还它自己做，这里只记打开位置）。
   */
  const [projectMenuAt, setProjectMenuAt] = useState<{ x: number; y: number } | null>(null);
  // 设置 overlay（P4；壳层私有——设置项全是容器语义，不经 ui.overlay 槽）
  const [settingsOpen, setSettingsOpen] = useState(false);
  /** 设置浮层也要退场（视觉批十五）：与 `ui.overlay` 族同一个 200ms 时机，别一半有一半没有 */
  const settingsPresence = useOverlayPresence(settingsOpen);
  // 打开设置时定位到哪一节：「打开设置」恒回 general（不记住上次在哪节），
  // 「打开键盘快捷键」直达快捷键节。SettingsPanel 每次开浮层都重新挂载 ⇒ 该值即初始选中节。
  const [settingsSection, setSettingsSection] = useState<SettingsSectionId>('general');
  const settingsRef = useRef(settingsOpen);
  settingsRef.current = settingsOpen;
  /**
   * 语法糖视图开关（设置页里的那一项）。
   *
   * 状态所有者是**编辑器**（`EditorPane` 持有 + 落 localStorage）；这里只做
   * "开面板时读一次当前值 + 改动时写偏好并发意图事件"——避免同一个开关有两个真源。
   */
  const [sugarViewOn, setSugarViewOn] = useState(() => loadSugarViewPref());
  useEffect(() => {
    if (settingsOpen) setSugarViewOn(loadSugarViewPref());
  }, [settingsOpen]);
  const applySugarViewPref = useCallback(
    (on: boolean) => {
      saveSugarViewPref(on);
      setSugarViewOn(on);
      kernel.bus.emit('editor.sugarView.set', { on });
    },
    [kernel],
  );

  /**
   * 减弱动效开关（UI-5；设置页里的那一项）。
   *
   * 真源是 `motion-pref.ts` 的 localStorage 偏好 + `<html data-motion>` 属性，
   * 这里只持有会话内的镜像值供开关渲染。挂载时按存下的偏好同步一次属性——
   * 否则「上次选了减弱动效」要到用户再打开设置页才生效。
   */
  const [motionPref, setMotionPref] = useState<MotionPref>(() => loadMotionPref());
  useEffect(() => {
    applyMotionPref(loadMotionPref());
  }, []);
  const commitMotionPref = useCallback((p: MotionPref) => {
    saveMotionPref(p);
    setMotionPref(p);
    applyMotionPref(p);
  }, []);

  /**
   * 毛玻璃透明度（2026-10-17 教程打磨批；设置页「外观」里的那一项）。
   *
   * 与「减弱动效」同款分层：真源是 `glass-pref.ts` 的 localStorage，生效是把值写到根元素
   * （`--glass-alpha` + `data-glass`），样式表读取。这里只拿投影 + 一个 effect 落地——
   * 挂载时按存下的偏好同步一次（否则上次调的透明度要重开设置页才生效），旋钮改值时
   * `glassTransparency` 变 ⇒ effect 重跑 ⇒ 全场磨砂面即时联动，不用重开浮层。
   */
  const glassTransparency = useGlassTransparencyPref();
  useEffect(() => {
    applyGlassPref(glassTransparency);
  }, [glassTransparency]);

  /**
   * 主题（2026-10-17 主题系统；设置页「外观」里的那一项）。
   *
   * 与「减弱动效 / 毛玻璃」同款分层：真源是 `theme-pref.ts` 的 localStorage，生效是把值写到
   * 根元素 `data-theme`，由 `themes/*.css` 读取。index.html 早期内联脚本已在首屏前设过一次
   * （免闪深色）；这里挂载时按存下的偏好再断言一次并订阅——设置页一翻，全场 token 立即重算。
   */
  const themePref = useThemePref();
  useEffect(() => {
    applyThemePref(themePref);
  }, [themePref]);

  /**
   * 保存时整理空白开关（E2；设置页里的那一项，默认关）。
   *
   * 与上面两个开关的分工差别值得说一句：**这里不推事件、也不持业务状态**——
   * 保存链路（`EditorPane.savePath`）落盘前自己 `loadFormatOnSavePref()` 现读，
   * 所以刚翻的开关立刻生效且不可能读到旧镜像。本组件只留一个渲染用的镜像值，
   * 并在设置面板打开时重读一次（别的窗口/会话写过也能反映）。
   */
  const [formatOnSave, setFormatOnSave] = useState<boolean>(() => loadFormatOnSavePref());
  useEffect(() => {
    if (settingsOpen) setFormatOnSave(loadFormatOnSavePref());
  }, [settingsOpen]);
  const commitFormatOnSave = useCallback((on: boolean) => {
    saveFormatOnSavePref(on);
    setFormatOnSave(on);
  }, []);

  /**
   * 「标注函数被谁调用」开关（B8，2026-10-16 行内注解批；默认关）。
   *
   * 与上面「保存时整理空白」的差别值得一句：那条挂在**保存那一刻**上，链路自己现读偏好
   * 就够；这条改的是**编辑器选项**，翻完必须让 Monaco 重算一次才当场见效 ⇒ 除了写值还要
   * 发一条 `editor.codeLens.set`（落地在 `EditorPane`，状态所有者仍是编辑器）。
   * 真源仍然只有一份 localStorage：本组件只持渲染用的镜像，并在设置页打开时重读一次。
   */
  const [codeLensOn, setCodeLensOn] = useState<boolean>(() => loadCodeLensPref());
  useEffect(() => {
    if (settingsOpen) setCodeLensOn(loadCodeLensPref());
  }, [settingsOpen]);
  const commitCodeLens = useCallback(
    (on: boolean) => {
      saveCodeLensPref(on);
      setCodeLensOn(on);
      kernel.bus.emit('editor.codeLens.set', { on });
    },
    [kernel],
  );

  /**
   * 「定义与调用的名字分色」开关（B6，2026-10-16 结构化着色批；设置页里的那一项，默认关）。
   *
   * 真源是 `semantic-color-pref.ts` 的 localStorage + 订阅表，这里只拿投影；
   * 写下去的瞬间 `EditorPane` 那位订阅者会把新值推给 Monaco 的配置项，
   * **不需要重开文件**（与 `useDirectMode` 同一条通路，只是订阅方是编辑器而不是壳层）。
   */
  const nameColorOn = useNameColorPref();

  /**
   * 「补全弹出延迟」读数（SUGGEST-2B，2026-10-18；设置页里的那一项，默认 0 = 立刻弹）。
   *
   * 真源是 `suggest-pref.ts` 的 localStorage + 订阅表，这里只拿投影；写下去的下一刻，
   * `EditorPane` 里观察者的 `getDebounceMs` 现读就会拿到新值 ⇒ **改完下一次击键即生效**。
   */
  const suggestDelay = useSuggestDelayPref();
  const commitSuggestDelay = useCallback((ms: number) => {
    saveSuggestDelayPref(ms);
  }, []);

  // 补全两个总开关（QSUG-2）：默认都开；写下去后 EditorPane 的订阅 / 词源的下一次读取
  // 各自现取，不重开文件。设置页只拿投影。
  const quickSuggestionsOn = useQuickSuggestionsPref();
  const commitQuickSuggestions = useCallback((on: boolean) => {
    saveQuickSuggestionsPref(on);
  }, []);
  const wordSuggestionsOn = useWordBasedSuggestionsPref();
  const commitWordSuggestions = useCallback((on: boolean) => {
    saveWordBasedSuggestionsPref(on);
  }, []);

  /**
   * 幽灵文本三格读数（IC 批 A 车道，2026-10-27）：真源在 `inline-completion-pref.ts` 的
   * localStorage + 订阅表，这里只拿投影。写下去后 `EditorPane` 的订阅回调现读 ⇒ **不用重开文件**，
   * 与上面「输入时自动弹出补全」那一组同一条链路（候选上限那一格不进 Monaco 选项，它住在宿主的
   * 截断点 `monaco/inline-completion-host.ts`）。
   */
  const inlineCompletionOn = useInlineCompletionPref();
  const commitInlineCompletion = useCallback((on: boolean) => {
    saveInlineCompletionPref(on);
  }, []);
  const inlineMinShowDelay = useInlineMinShowDelayPref();
  const commitInlineMinShowDelay = useCallback((ms: number) => {
    saveInlineMinShowDelayPref(ms);
  }, []);
  const inlineMaxCandidates = useInlineMaxCandidatesPref();
  const commitInlineMaxCandidates = useCallback((count: number) => {
    saveInlineMaxCandidatesPref(count);
  }, []);

  // 字号/缩放读数（A1）：真源在 font-size-pref 的 localStorage，这里只拿投影
  const fontSize = useFontSizePref();
  const fontZoom = useFontZoomPref();
  // 自动保存读数（A6）：真源在 autosave-pref 的 localStorage，这里只拿投影
  const autosaveMode = useAutosavePref();

  /**
   * 注册表来源（KM-9 设置页那一行）。
   *
   * 真源在 `market` 服务里（= `kojo-market` 的 `ctx.storage` 域）：面板取数、拉取、这一行
   * 读写的都是同一个 `endpoint()` ⇒ 壳不抄第二份（localStorage 那套偏好只管壳自己的渲染）。
   * **这一组只有一个 URL 输入框**：代理不是产品前提，也不许从 JS 递进下载命令（SSRF），
   * 所以既没有代理输入框也没有代理开关——见 `market-source.ts` 顶部说明。
   */
  const [marketSource, setMarketSource] = useState<MarketSourceView | null>(null);
  const [marketEndpointDraft, setMarketEndpointDraft] = useState('');
  useEffect(() => {
    if (!settingsOpen) return;
    const svc = kernel.services.tryGet<MarketService>(MARKET_SERVICE_KEY);
    if (svc === undefined) {
      setMarketSource(NO_SERVICE_VIEW);
      setMarketEndpointDraft('');
      return;
    }
    let cancelled = false;
    void svc
      .endpoint()
      .then((effective) => {
        if (cancelled) return;
        setMarketSource({ effective, overridden: isOverridden(effective), note: '' });
        // 输入框预填**覆盖值**；用默认时留空（空 = "跟默认"，不是"存一个空地址"）
        setMarketEndpointDraft(isOverridden(effective) ? effective : '');
      })
      .catch(() => {
        if (!cancelled) setMarketSource({ effective: '', overridden: false, note: '注册表地址读不出来' });
      });
    return () => {
      cancelled = true;
    };
  }, [settingsOpen, kernel]);
  const saveMarketEndpoint = useCallback(async (): Promise<void> => {
    const svc = kernel.services.tryGet<MarketService>(MARKET_SERVICE_KEY);
    if (svc === undefined) {
      setMarketSource(NO_SERVICE_VIEW);
      return;
    }
    setMarketSource(await applyEndpointEdit(svc, marketEndpointDraft));
  }, [kernel, marketEndpointDraft]);
  // 设置页「恢复默认」：走既有 reset 通路回到默认地址（与保存同一只服务、同一条链路）
  const resetMarketEndpoint = useCallback(async (): Promise<void> => {
    const next = await resetEndpoint(kernel.services.tryGet<MarketService>(MARKET_SERVICE_KEY));
    setMarketSource(next);
    // 回到默认后草稿框重新按既有约定预填：用默认 ⇒ 空框
    setMarketEndpointDraft(next.overridden ? next.effective : '');
  }, [kernel]);

  /**
   * 检查更新（REL-1 收尾 · 用户反馈第 1 条 · UI 打磨批接线）：
   * 流程本体（3 秒静默 check、`Update` 宿主资源管理、下载安装）住 `update-flow.tsx`，
   * 打扰分层（普通更新举右下卡 / 破坏性更新才「打开即模态」/「稍后」落跨会话免打扰）
   * 住 `UpdateNoticeCard.tsx` 的 `useUpdateNotice`。本文件过去把这两套逐字焊了一遍
   * （约 230 行），还只服务「已经开了项目」的作者——现在这里只留读数与呈现。
   *
   * 版本号走 `getVersion()`（core:default 已放行）；非 Tauri 环境读不到就保持 null，
   * 设置页那一格照旧写「未知」。
   */
  const [appVersion, setAppVersion] = useState<string | null>(null);
  useEffect(() => {
    let cancelled = false;
    getVersion()
      .then((v) => {
        if (!cancelled) setAppVersion(v);
      })
      .catch(() => {
        /* 非 Tauri 环境：保持「未知」 */
      });
    return () => {
      cancelled = true;
    };
  }, []);

  const update = useUpdateFlow();
  const updatePhase = update.phase;
  // 常驻状态行（found 态回 null——它另有带安装按钮的专属行）
  const updateStatusLine = updateStatus(updatePhase);
  const runUpdateCheck = update.checkNow;
  const installUpdate = update.install;

  /**
   * 上次检查的登记（UPD-D）：只在 `checking` 迁出到三种**检查**收尾态时往会话真源记一笔，
   * 设置页更新区靠它显示「上次检查 HH:mm」。downloading / done 不记——那是安装段不是检查，
   * 把"装完"记成"查过"会让时间戳语义说谎；idle 是初始态无从记起。
   * prev 只存上一拍 phase：effect 双跑（StrictMode）时 prev 已前移，天然幂等。
   */
  const prevUpdatePhaseRef = useRef<UpdatePhase>(updatePhase);
  useEffect(() => {
    const prev = prevUpdatePhaseRef.current;
    prevUpdatePhaseRef.current = updatePhase;
    if (prev.kind !== 'checking') return;
    if (updatePhase.kind === 'latest') recordUpdateCheck('latest');
    else if (updatePhase.kind === 'found') recordUpdateCheck('found');
    else if (updatePhase.kind === 'failed' && updatePhase.stage === 'check') recordUpdateCheck('failed');
  }, [updatePhase]);

  /**
   * 设置页「工作区」一节的数据面（2026-10-27 撤销批 / 2026-11-03 默认工作区批）：
   * 作品位置清单 + 默认落点读写 + 撤销入口。
   *
   * 数据**现取不缓存**（`roots()` / `defaultRoot()` / `customDefaultRoot()` 都是同步读内存、
   * 零 IO）：撤销成功、设了默认、或本会话新授权了一个位置，抬一次 `workspaceRootsNonce`
   * 就重取。行模型（哪条是内置、哪条**此刻**生效、哪条设定过但读不到）由纯函数
   * `workspaceLocationRows` 算，判等一律走 `pathKey`。
   *
   * 「选择其他文件夹」走 `io.chooseWorkspaceRoot`：对话框与登记绑在同一个 Rust 命令里
   * （铁律 6 的法定形态），所以这里**不拼路径、不校验目录**；`forbidRoots` 把当前项目的
   * 根 / 口上域 / 存档目录挡在登记之外（与新建向导同一判据，见 `locationForbidRoots`）。
   * 选定即授权 ⇒ 紧接着把那一条设成默认（作者的意图就是"以后都放这儿"）；取消返回 null ⇒ 不动。
   *
   * 服务不可用（浏览器调试壳）时 `workspaceRootsOf` 吞成空数组 ⇒ 那一节显示人话。
   */
  const [workspaceRootsNonce, setWorkspaceRootsNonce] = useState(0);
  const workspaceRoots = useMemo(() => {
    const ws = kernel.workspaces;
    const read = <T,>(f: () => T): T | null => {
      try {
        return f();
      } catch {
        return null;
      }
    };
    return workspaceLocationRows({
      roots: workspaceRootsOf(kernel),
      builtinRoot: read(() => ws.rootDir()),
      defaultRoot: read(() => ws.defaultRoot()),
      customDefaultRoot: read(() => ws.customDefaultRoot()),
    });
  }, [kernel, workspaceRootsNonce]);
  const revokeWorkspaceRoot = useCallback(
    async (root: string): Promise<void> => {
      // 失败原因原样上抛：设置页那一行会把它显示出来（不在这里吞成人话的另一份）
      await kernel.workspaces.revokeRoot(root);
      setWorkspaceRootsNonce((n) => n + 1);
    },
    [kernel],
  );
  const setWorkspaceDefaultRoot = useCallback(
    async (root: string): Promise<void> => {
      await kernel.workspaces.setDefaultRoot(root);
      setWorkspaceRootsNonce((n) => n + 1);
    },
    [kernel],
  );
  const chooseWorkspaceLocation = useCallback(
    async (): Promise<string | null> => {
      const picked = await kernel.io.chooseWorkspaceRoot({
        // 与新建向导那一条逐字同口径（`kojo-project-kit` 的 `LOCATION_DIALOG_TITLE`）：
        // 两处选的是同一种东西（新建作品的落点），作者不该看到两种说法。
        title: '选择新建作品的位置…',
        forbidRoots: locationForbidRoots(commandCtx.project),
      });
      if (picked !== null) setWorkspaceRootsNonce((n) => n + 1);
      return picked;
    },
    [kernel, commandCtx.project],
  );

  /**
   * 更新的一整套会话语义都在 `useUpdateFlow` / `useUpdateNotice` 里：
   * 3 秒静默检查（只在 Tauri 壳跑）、并发检查以最后一次为准并归还 `Update` 宿主资源、
   * 下载中允许关模态（`downloadAndInstall` 发出后不可取消，关掉不中断安装）、
   * 「稍后」落同版本跨会话免打扰。这里只留读数（`updatePhase`）与两处呈现。
   */

  // overlay 打开/关闭意图（内核事件落地；Esc 关闭在全局键盘处理器）。
  // 关闭意图走 `dismissOverlay`（而不是直接 `setActiveOverlay(null)`）：五家浮层自己的 ✕ /
  // 页脚按钮发的正是这枚事件，绕过去就等于"按钮关硬切、Esc 关有退场"。
  useEffect(() => {
    const unOpen = kernel.bus.on('ui.overlay.open', (ev) => {
      const next = { id: ev.id, ...(ev.payload !== undefined ? { payload: ev.payload } : {}) };
      overlayRef.current = next;
      setActiveOverlay(next);
    });
    const unClose = kernel.bus.on('ui.overlay.close', (ev) => {
      dismissOverlay(ev.id);
    });
    return () => {
      unOpen();
      unClose();
    };
  }, [kernel, dismissOverlay]);

  // 壳层布局命令（定稿 §五-3：合法容器语义）与槽命令合并为统一注册表。
  // 键位不再写死在这里：缺省值与用户改键覆盖统一从键位注册表取（R8），
  // `kbVersion` 变化即重建——改键即刻生效，无需重启。
  const kbVersion = useKeybindingsVersion();

  /**
   * 让位读数发射口（KEY-YIELD-VISIBLE）：走既有通知中心 toast，不新造提示通道。
   * ref 只为一件事——全局 keydown 监听器挂载一次（依赖表为空），闭包里不能抓着
   * 会变的身份不放；`notify` 本身在 NotificationCenter 里是 useCallback 稳定值。
   *
   * B 批起这两行**上移**到命令表之前：状态栏那两个即时开关命令在无编辑器时也要发中文
   * 通知（铁律 4），必须与全局键处理共用同一枚稳定 ref，不得各留一份。
   */
  const notify = useNotify();
  const notifyRef = useRef(notify);
  notifyRef.current = notify;

  /**
   * 状态栏两格的命令体（B 批）：只写偏好真源（`layout-pref` / `editor-display-prefs`），
   * 活编辑器与后续打开的文件由既有订阅通路即时反映；无编辑器 / 无活动文件时给中文通知，
   * 不静默。命令体是 `ShellLayout` 导出的纯函数（单源可测，见 `applyToggleWordWrap`）。
   */
  const toggleWordWrap = useCallback((): void => {
    applyToggleWordWrap(focusedCtx()?.editorRef.current ?? null, (message) =>
      notifyRef.current({ kind: 'info', message }),
    );
  }, []);
  const toggleRenderWhitespace = useCallback((): void => {
    applyToggleRenderWhitespace(focusedCtx()?.editorRef.current ?? null, (message) =>
      notifyRef.current({ kind: 'info', message }),
    );
  }, []);

  /**
   * 书签命令族（C 批）：四条命令只做「取当前焦点编辑器 / 当前文件」的接线，判据与行号集合
   * 全在 `./bookmarks`（纯逻辑、可单测）。三条取不到目标的路径一律给中文通知，不静默（铁律 4）：
   * 无编辑器 / 无活动文件 / **预览面**（投影文本的行号不是原文行号，在它上面加书签只会错位）。
   */
  const toggleBookmarkAtCursor = useCallback((): void => {
    const ctx = focusedCtx();
    const ed = ctx?.editorRef.current ?? null;
    const path = ctx?.filePathRef.current ?? '';
    if (ed === null || ed.getModel() === null || path === '') {
      notifyRef.current({ kind: 'info', message: '先打开一个文件，再切换书签。' });
      return;
    }
    if ((ctx?.sugarModelRef.current ?? null) !== null) {
      notifyRef.current({ kind: 'info', message: '预览面是投影文本，书签只挂在原文上：先切回源码再加。' });
      return;
    }
    const line = ed.getPosition()?.lineNumber;
    if (line === undefined) {
      notifyRef.current({ kind: 'info', message: '当前没有光标位置，书签没有可挂的行。' });
      return;
    }
    // 切换书签的可见回执就是 glyph：加/删当场出现在行首，不另弹提示（照 VSCode 书签扩展）
    toggleBookmark(path, line);
  }, []);

  /** 书签间跳转（`direction`：1 = 下一个，-1 = 上一个）——回绕语义在 bookmarks 的 next/prev */
  const jumpToBookmark = useCallback((direction: 1 | -1): void => {
    const ctx = focusedCtx();
    const ed = ctx?.editorRef.current ?? null;
    const path = ctx?.filePathRef.current ?? '';
    if (ed === null || ed.getModel() === null || path === '') {
      notifyRef.current({ kind: 'info', message: '先打开一个文件，再在书签间跳。' });
      return;
    }
    if ((ctx?.sugarModelRef.current ?? null) !== null) {
      notifyRef.current({ kind: 'info', message: '预览面是投影文本，书签只在原文上跳：先切回源码。' });
      return;
    }
    const from = ed.getPosition()?.lineNumber ?? 1;
    const line = direction === 1 ? nextBookmark(path, from) : prevBookmark(path, from);
    if (line === null) {
      notifyRef.current({ kind: 'info', message: '本文件还没有书签：先在要记的行按「切换书签」加一个。' });
      return;
    }
    ed.setPosition({ lineNumber: line, column: 1 });
    ed.revealLineInCenter(line);
    ed.focus();
  }, []);

  /** 清除本文件全部书签（无书签时也出声——按下去屏上没有任何变化才是静默） */
  const clearFileBookmarksCmd = useCallback((): void => {
    const ctx = focusedCtx();
    const ed = ctx?.editorRef.current ?? null;
    const path = ctx?.filePathRef.current ?? '';
    if (ed === null || ed.getModel() === null || path === '') {
      notifyRef.current({ kind: 'info', message: '先打开一个文件，再清除它的书签。' });
      return;
    }
    if (clearFileBookmarks(path) === 0) {
      notifyRef.current({ kind: 'info', message: '本文件没有书签，无需清除。' });
    }
  }, []);

  /**
   * 项目「更多」菜单的按钮句柄（WS-16）：命令面板的「打开最近项目…」要把**同一张菜单**
   * 翻上屏，而不是另造一份最近项目列表。锚点只有这一个来源 ⇒ 菜单不会有两套位置口径。
   */
  const projectMenuButtonRef = useRef<HTMLButtonElement | null>(null);
  /** 把项目菜单钉在按钮下沿（按钮不在场 = 没有项目 / 菜单为空 ⇒ 一句人话，不静默） */
  const openProjectMenu = useCallback(() => {
    const el = projectMenuButtonRef.current;
    if (el === null) {
      notifyRef.current({ kind: 'info', message: '现在没有可切换的项目（先「打开项目文件夹…」再试）。' });
      return;
    }
    const r = el.getBoundingClientRect();
    setProjectMenuAt({ x: r.left, y: r.bottom + 2 });
  }, []);

  /**
   * 把键盘焦点交给资源管理器（WS-16 · `Ctrl+Shift+E`，对标 VS Code 的 Focus Explorer）。
   *
   * 选择器按**能力**而不是按形态问：D 线（WS-11 键盘树）落地后树容器带
   * `role="tree"` + roving tabindex ⇒ 焦点交给容器，由它转给当前焦点行；还没接上键盘层的
   * 现在形态里，`.file-tree` 里第一枚行按钮（每行是 `<button>`）就是同一个人话结果。
   * 判据用 `document.activeElement` 实测而不是"调过 focus() 就算成"：
   * 没有 tabindex 的容器 `focus()` 是空操作，自欺的读数会把"按了没反应"报成成功。
   */
  const focusExplorerTree = useCallback((): boolean => {
    const takes = (el: HTMLElement | null): el is HTMLElement => {
      if (el === null) return false;
      el.focus();
      return document.activeElement === el;
    };
    // 侧栏折叠着的时候树根本不在 DOM 里：先激活视图，再找焦点落点（同一次按键内两件事）
    dispatch({ type: 'activate', container: 'sidebar', key: 'panel:kojo.files' });
    if (takes(document.querySelector<HTMLElement>('.file-tree [role="tree"]'))) return true;
    return takes(document.querySelector<HTMLElement>('.file-tree button'));
  }, [dispatch]);

  const shellCommands = useMemo<readonly ShellCommandSpec[]>(
    () => [
      { id: 'layout.toggleSidebar', title: '切换主侧栏', keybinding: effectiveKeybindingOf('layout.toggleSidebar'), run: () => dispatch({ type: 'toggle', container: 'sidebar' }) },
      { id: 'layout.toggleBottom', title: '切换底部区', keybinding: effectiveKeybindingOf('layout.toggleBottom'), run: () => dispatch({ type: 'toggle', container: 'bottom' }) },
      { id: 'layout.toggleAux', title: '切换副侧栏', keybinding: effectiveKeybindingOf('layout.toggleAux'), run: () => dispatch({ type: 'toggle', container: 'aux' }) },
      // Ctrl+K Z 与打开项目文件夹共用注册表多和弦分发；此处带有效键位，面板提示同源。
      { id: 'layout.toggleZen', title: '切换写作模式', keybinding: effectiveKeybindingOf('layout.toggleZen'), run: () => dispatch({ type: 'toggleZen' }) },
      // 全屏（用户反馈第 2 条）：F11 已由全局键盘分支处理，此处**不带 keybinding**，
      // 免得和可改键系统重复触发；命令面板里仍可搜到并执行。
      { id: 'layout.toggleFullscreen', title: '切换全屏', category: '工作台', run: () => { void toggleFullscreen(); } },
      { id: 'layout.reset', title: '重置布局', run: () => doResetRef.current() },
      { id: 'layout.openSettings', title: '打开设置', run: () => { setSettingsSection('general'); setSettingsOpen(true); } },
      // 检查更新（1023 覆盖面批 · 兜底右键菜单的入口）：与设置页「关于」那颗按钮**同一个动作**
      // （`runUpdateCheck`），菜单不复制任何更新逻辑。检查结果在设置页可见
      // （检查中… / 已是最新 / 发现新版本），故顺带把设置页定位到「关于」——否则从菜单点下去
      // 在"已是最新"这条路上什么都看不见（铁律 4 的"不许按了没反应"）。
      { id: 'workbench.checkUpdates', title: '检查更新', category: '工作台', run: () => { setSettingsSection('about'); setSettingsOpen(true); void runUpdateCheck(); } },
      { id: 'workbench.commandPalette', title: '命令面板', keybinding: effectiveKeybindingOf('workbench.commandPalette'), run: () => setPaletteOpen(true) },
      { id: 'workbench.quickOpen', title: '快速打开文件', keybinding: effectiveKeybindingOf('workbench.quickOpen'), run: () => setQuickOpen(true) },
      // 工作区符号（D2 · Ctrl+T）：按名字找函数定义并跳过去（候选来自
      // `ui.editor.languageService` 的 `workspaceSymbol` 应答，壳层不认识 ERB）。
      // **刻意不给 `when`**（与 `workbench.quickOpen` 同形态，而命令面板的禁用位另有用途）：
      // 没项目 / 索引没建好时命令仍要**按得下去**——面板里那句原因才是给作者的答复；
      // 把它灰掉就成了"按了没反应"（铁律 4）。
      { id: 'workbench.workspaceSymbols', title: '转到工作区符号', keybinding: effectiveKeybindingOf('workbench.workspaceSymbols'), run: () => setSymbolsOpen(true) },
      // 全局搜索（Search Everywhere，2026-10-28 体验对等批）：一屏三类的综合档。
      // **无缺省单键**——呼出腿是「双击 Shift」，`chordFromEvent` 表达不了纯修饰键连击，
      // 与 Ctrl+K Z 和弦同形走全局处理器的时间窗特判（判定纯函数在 `search-everywhere-trigger.ts`）；
      // 键位表登记在**懒半** `keybinding-specs-commands.ts`（本命令不吃右键菜单面，开机图不涨字节）。
      // 与上面两条同形态**不给 `when`**：没项目时综合档仍有命令/文件两类可点，灰掉就是"按了没反应"。
      { id: 'workbench.searchEverywhere', title: '全局搜索（Search Everywhere）', keybinding: effectiveKeybindingOf('workbench.searchEverywhere'), run: () => setSearchEverywhereOpen(true) },
      // 全文搜索（2026-10-15 检索批）：打开侧栏「搜索」视图 + 请求输入框聚焦。
      // 激活单位是视图 key（单独成视图的面板 = `panel:<id>`，见 layout.organizePanels）；
      // 聚焦意图发进 search-store（面板订阅 focusNonce 落地）——壳层不知道面板内部的输入框。
      {
        id: 'workbench.searchInFiles',
        title: '在文件中搜索',
        keybinding: effectiveKeybindingOf('workbench.searchInFiles'),
        run: () => {
          requestSearchFocus();
          dispatch({ type: 'activate', container: 'sidebar', key: 'panel:kojo.search' });
        },
      },
      // 全文替换（R7/R8）：同一视图，聚焦的是替换框（替换是搜索面板的下半身，
      // 不另开视图——与 VSCode 的搜索/替换一体同构）。
      {
        id: 'workbench.replaceInFiles',
        title: '在文件中替换',
        keybinding: effectiveKeybindingOf('workbench.replaceInFiles'),
        run: () => {
          requestReplaceFocus();
          dispatch({ type: 'activate', container: 'sidebar', key: 'panel:kojo.search' });
        },
      },
      // 键盘快捷键（b/kbset/1017）：不再是独立对话框，改为「打开设置并定位到快捷键节」。
      { id: 'workbench.keybindings', title: '打开键盘快捷键', run: () => { setSettingsSection('keybindings'); setSettingsOpen(true); } },
      // 问题面板（HK-4 · UI-6）：打开底部区并激活「问题」视图（activate 会同时置 visible:true）
      { id: 'workbench.problems', title: '问题面板', keybinding: effectiveKeybindingOf('workbench.problems'), run: () => dispatch({ type: 'activate', container: 'bottom', key: 'kojo.problems' }) },
      // 状态注入器（2026-10-19）：副侧栏默认收起、且该面板 defaultActive=false，
      // 作者只能靠猜「切换副侧栏」再点标签才能找到它（实机审计：功能因此被判「没做过」）。
      // 这里给一条直达命令（activate 同时置 visible:true），命令面板可搜「状态注入」。
      // 口上调试 UI 打磨批：两个面板同一族命名（说动作不说实现）。回放此前**没有命令入口**，
      // 只能靠副侧栏标签或编辑器右键——作者在命令面板里搜"调试"什么都搜不到。
      { id: 'workbench.stateReplay', title: '打开状态回放', category: '工作台', run: () => dispatch({ type: 'activate', container: 'aux', key: 'state-replay' }) },
      { id: 'workbench.snapshotInjector', title: '打开状态注入器', category: '工作台', run: () => dispatch({ type: 'activate', container: 'aux', key: 'snapshot-injector' }) },
      // 数值看板（2026-11-05）：变量字典 / 项目符号 / 指令速查的可翻查面板（aux）。
      // 与上两条同形态：面板 defaultActive=false ⇒ 需要一条直达命令（activate 同时置 visible）。
      { id: 'workbench.valueLooker', title: '打开数值看板', category: '工作台', run: () => dispatch({ type: 'activate', container: 'aux', key: 'value-looker' }) },
      // 文字缩放（A1）：走 font-size-pref 的档位真源，Monaco 原生 fontZoom contrib
      // 装载但未自带键位（standalone 无 workbench 绑定），键位由这张命令表给出
      // （缺省值登记在键位注册表，可查可改）。
      { id: 'editor.fontZoomIn', title: '放大文字', keybinding: effectiveKeybindingOf('editor.fontZoomIn'), run: () => stepFontZoomPref(1) },
      { id: 'editor.fontZoomOut', title: '缩小文字', keybinding: effectiveKeybindingOf('editor.fontZoomOut'), run: () => stepFontZoomPref(-1) },
      { id: 'editor.fontZoomReset', title: '重置文字缩放', keybinding: effectiveKeybindingOf('editor.fontZoomReset'), run: () => resetFontZoomPref() },
      // 状态栏即时开关（B 批）：与状态栏那两格同一个动作（都落偏好真源、走既有订阅通路），
      // 命令面板可搜、键位页可改；`alt+z` 与 VSCode 一致，空白符不占缺省键（见键位表登记处）。
      { id: 'workbench.toggleWordWrap', title: '切换自动换行', keybinding: effectiveKeybindingOf('workbench.toggleWordWrap'), run: () => toggleWordWrap() },
      { id: 'workbench.toggleRenderWhitespace', title: '切换空白符显示', keybinding: effectiveKeybindingOf('workbench.toggleRenderWhitespace'), run: () => toggleRenderWhitespace() },
      // 文档内书签（C 批）：命令面板可搜、键位页可改（缺省键登记在键位表，选择依据见登记处注释）。
      // 四条命令体都作用于**当前焦点编辑器**（focusedCtx），无编辑器 / 预览面给中文通知。
      { id: 'bookmarks.toggle', title: '切换书签', category: '书签', keybinding: effectiveKeybindingOf('bookmarks.toggle'), run: () => toggleBookmarkAtCursor() },
      { id: 'bookmarks.next', title: '跳到下一个书签', category: '书签', keybinding: effectiveKeybindingOf('bookmarks.next'), run: () => jumpToBookmark(1) },
      { id: 'bookmarks.prev', title: '跳到上一个书签', category: '书签', keybinding: effectiveKeybindingOf('bookmarks.prev'), run: () => jumpToBookmark(-1) },
      { id: 'bookmarks.clearFile', title: '清除本文件书签', category: '书签', keybinding: effectiveKeybindingOf('bookmarks.clearFile'), run: () => clearFileBookmarksCmd() },
      // 项目切换（WS-07）：命令面板与项目菜单同一动作——都交给宿主的 `openProject`，
      // 脏确认 / 换根守卫 / 写域重新交付一条不少。宿主没给入口（旧消费方）时整条不出现
      // （缺省 = 没有能力，不摆一个点了没反应的命令）。
      ...(onOpenProjectFolder !== undefined
        ? [{
            id: 'workbench.openProjectFolder',
            title: '打开项目文件夹…',
            category: '项目',
            keybinding: effectiveKeybindingOf('workbench.openProjectFolder'),
            run: () => onOpenProjectFolder(),
          }]
        : []),
      /* ---- 工作台动作补齐（WS-16 命令面板覆盖面批）----
       * 这几条今天**只有鼠标入口**（工具条那颗「更多」/ 标签右键 / 状态栏图标），
       * 键盘作者只能 Tab 过去——命令表里一枚都没有，谈不上"工作区级动作全部可达"。
       * 全部复用既有落地腿（宿主 props / 同一张菜单 / 同一条 revealInExplorer），
       * 这里只补入口，不复制任何逻辑；宿主没给能力（旧消费方）⇒ 那一条整条不出现。
       * 破坏性的两条（关闭项目 / 打开最近项目）**刻意不给缺省键**：误按的代价是当前工作区
       * 被切走，与「关闭编辑器组」同一取舍。 */
      ...(onCloseProject !== undefined
        ? [{ id: 'workbench.closeProject', title: '关闭项目', category: '项目', run: () => onCloseProject() }]
        : []),
      { id: 'workbench.openRecentProjects', title: '打开最近项目…', category: '项目', run: () => openProjectMenu() },
      {
        id: 'workbench.focusExplorer',
        title: '聚焦资源管理器',
        keybinding: effectiveKeybindingOf('workbench.focusExplorer'),
        // 落不到焦点也要出声：树还没内容 / 面板被移出布局时，静默会被读成"快捷键坏了"
        run: () => {
          if (focusExplorerTree()) return;
          notifyRef.current({
            kind: 'info',
            message: '资源管理器里没有可聚焦的条目（项目没开，或树是空的）。',
          });
        },
      },
      ...(typeof activeFile === 'string' && activeFile !== ''
        ? [
            {
              id: 'workbench.showFileInOsExplorer',
              title: '在资源管理器中显示当前文件',
              category: '项目',
              run: () => {
                if (typeof activeFile !== 'string' || activeFile === '') {
                  notifyRef.current({ kind: 'info', message: '当前没有打开的文件（先在编辑器里打开一份再执行）。' });
                  return;
                }
                // 桌面壳专属：浏览器里没有原生文件管理器，点了必失败 ⇒ 照实说（铁律 4）
                if (!isTauri()) {
                  notifyRef.current({ kind: 'info', message: '这个动作需要桌面壳（浏览器调试面里没有系统文件管理器）。' });
                  return;
                }
                void revealInExplorer(activeFile).then(
                  () => notifyRef.current({ kind: 'info', message: '已在系统文件管理器里选中这个文件。' }),
                  (err: unknown) => notifyRef.current({ kind: 'error', message: revealFailureText(err) }),
                );
              },
            },
          ]
        : []),
      // P3：编辑器区注入的命令（关闭标签 / 全部保存）并入统一注册表
      ...(extraCommands ?? []),
    ],
    // kbVersion 是真实依赖：改键覆盖 → 版本号自增 → 命令表带新键位重建。
    [extraCommands, kbVersion, toggleWordWrap, toggleRenderWhitespace, toggleBookmarkAtCursor, jumpToBookmark, clearFileBookmarksCmd, onOpenProjectFolder, onCloseProject, openProjectMenu, focusExplorerTree, activeFile],
  );
  /**
   * Monaco 内建动作的宿主命令入口（1026 编辑器内核批）。
   *
   * 执行腿与编辑器的 `runEditorAction`（`use-monaco-instance.ts`）同一条：跨实例取
   * **当前焦点编辑器**（`focusedCtx()` 是全仓唯一的「焦点实例」来源）再 `getAction(id)`。
   * 两条失败路径都给一句中文通知、不静默（铁律 4）：
   *   ① 没有可用编辑器（还没打开文件 / 焦点不在编辑器）——先点一下再执行；
   *   ② `getAction` 返回 null（这门语言没这个动作）——与编辑器右键那条口径逐字一致。
   *
   * 依赖表为空：`notifyRef` 是稳定 ref（每次渲染指向最新 notify），`focusedCtx` 是模块函数；
   * 被 `editorActionCommands` 记忆化引用，不随每次渲染换身份。
   */
  const runMonacoBuiltinAction = useCallback((monacoActionId: string): void => {
    const ed = focusedCtx()?.editorRef.current;
    if (!ed) {
      notifyRef.current({ kind: 'info', message: '当前没有可用的编辑器：先在编辑区点一下再执行。' });
      return;
    }
    const action = ed.getAction(monacoActionId);
    if (action === null) {
      notifyRef.current({ kind: 'info', message: '当前文件类型不支持这个动作。' });
      return;
    }
    void action.run();
  }, []);
  /**
   * 内核动作 → 宿主命令项（形状与槽贡献同构）。
   *
   * `keybinding` 只取**宿主生效键**（`effectiveKeybindingOf`）——作者在内核动作行改的键才显示；
   * 不改就没有（Monaco 内建键在只读页另列，不在这里冒充宿主键）。
   * `when`：这些动作都要求「有活动编辑器」，用 `requiresFile` 数据位驱动（无焦点编辑器 ⇒ 面板里灰）。
   */
  const editorActionCommands = useMemo<EditorCommandContribution[]>(
    () =>
      MONACO_COMMAND_SPECS.map((s) => {
        const keybinding = effectiveKeybindingOf(s.id);
        return {
          id: s.id,
          title: s.title,
          category: s.category,
          ...(keybinding !== undefined ? { keybinding } : {}),
          ...(s.requiresFile
            ? { when: () => focusedCtx()?.editorRef.current?.getModel() != null }
            : {}),
          run: () => runMonacoBuiltinAction(s.monacoActionId),
        };
      }),
    [kbVersion, runMonacoBuiltinAction],
  );
  const workflow = useSyncExternalStore(subscribeProjectWorkflow, readProjectWorkflow, readProjectWorkflow);
  const workflowRootKey = commandCtx.project?.rootDir ?? sessionRoot ?? null;
  const workflowEnabled = projectWorkflowEnabledFor(workflowRootKey, commandCtx.project !== null, workflow);
  const registry = useMemo(
    () => filterProjectWorkflowCommands(
      buildCommandRegistry(shellCommands, slotCommands, editorActionCommands),
      workflowEnabled,
    ),
    [shellCommands, slotCommands, editorActionCommands, workflowEnabled],
  );
  const visibleToolbarItems = useMemo(() => {
    const commandIds = new Set(registry.map((cmd) => cmd.id));
    return [
      { id: 'workbench-new-file-btn', title: '新建文件', icon: 'add', command: NEW_FILE_COMMAND },
      ...toolbarItems.filter((item) => commandIds.has(item.command)),
    ];
  }, [registry, toolbarItems]);
  // 最新注册表 / 上下文 ref（全局键盘处理器闭包外读取）
  const registryRef = useRef(registry);
  registryRef.current = registry;
  // 键位索引：注册表换代时算一次。击键路径上只做一次 `chordKey` + `Map.get`
  // （此前是每条带键位的命令各 `parseKeybinding` 一遍，见 `buildKeybindingIndex` 头注）。
  const keybindingIndex = useMemo(() => buildKeybindingIndex(registry), [registry]);
  const keybindingIndexRef = useRef(keybindingIndex);
  keybindingIndexRef.current = keybindingIndex;
  const keySequenceTree = useMemo(() => buildKeySequenceTree(registry), [registry]);
  const keySequenceTreeRef = useRef(keySequenceTree);
  keySequenceTreeRef.current = keySequenceTree;
  const commandCtxRef = useRef(commandCtx);
  commandCtxRef.current = commandCtx;
  const sessionRootRef = useRef<string | null>(sessionRoot ?? null);
  sessionRootRef.current = sessionRoot ?? null;
  // LAU-D1b：工作区覆盖（`workspace.json` 的 `meta.dialect`）在开项目后现读一次。
  // 关联口径与读写都在 `dialect-binding.ts`（工作区项目目录 = 当前工程根）；
  // 没有对应项目 / 服务不可用 ⇒ 清覆盖，状态栏回到识别链结论（不猜默认方言）。
  const dialectRootDir = commandCtx.project?.rootDir ?? null;
  useEffect(() => {
    if (dialectRootDir === null) return;
    void loadWorkspaceDialectOverride(kernel.workspaces, dialectRootDir);
  }, [kernel, dialectRootDir]);

  /* -------------------- 检索条件按项目持久化 + 「在此文件夹中搜索」翻屏（WS-10） -------------------- */

  /**
   * 检索条件的存取通道随项目开合同上/拆下（`search-store` 自己做按项目根的读写与
   * 防抖落盘，这里只给 kernel 全局存储那条腿 + 项目根）。
   *
   * - `rootDir` 为空（没开项目）⇒ `unbind`：条件变化不再落盘，待写的先强刷；
   * - 换项目 ⇒ 先卸旧（内部 flush）再绑新并恢复该项目存过的那一份；
   * - 存储读不到 / 坏值 ⇒ 缺省（门风与 `session-store` 逐字一致，绝不炸启动）。
   */
  /**
   * 片段设置页的存储口（EDW-POLISH）：设置浮层里没有内核，桥靠模块级注册
   * （`snippets-settings-bridge`）。挂在本组件（它常驻于项目态、手里就有 kernel）而
   * 不是 `App`：桥只搬引用，桥文件本身在 `App` 的静态边下会多一枚开机图文件。
   */
  useEffect(() => {
    registerSnippetKv(kernel.storage.global());
    return () => registerSnippetKv(null);
  }, [kernel]);
  const searchPrefsRootDir = commandCtx.project?.rootDir ?? null;
  useEffect(() => {
    if (searchPrefsRootDir === null) {
      unbindSearchPrefs();
      return;
    }
    void bindSearchPrefs(kernel.storage.global(), searchPrefsRootDir);
    return () => {
      unbindSearchPrefs();
    };
  }, [kernel, searchPrefsRootDir]);

  /**
   * `openFolderSearchScope`（树右键「在此文件夹中搜索」的稳定入口）把
   * `folderScopeNonce` 抬了一格 ⇒ 这里把「搜索」视图翻上屏。
   * 与 `focusNonce`（输入框聚焦）分开的理由写在 store：两件事、两个计数。
   */
  const lastFolderScopeNonce = useRef(searchStateSnapshot().folderScopeNonce);
  useEffect(
    () =>
      subscribeSearchState(() => {
        const nonce = searchStateSnapshot().folderScopeNonce;
        if (nonce === lastFolderScopeNonce.current) return;
        lastFolderScopeNonce.current = nonce;
        dispatch({ type: 'activate', container: 'sidebar', key: 'panel:kojo.search' });
      }),
    // dispatch 来自布局 reducer，身份稳定（见 useReducer 先例）
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [],
  );

  // 调试面登记（2026-10-24 调试模式批）：把「命令面板注册表」暴露给 `window.__kojoDebug.commands`
  // ——只登记读 ref 的通道，注册表本身随渲染重建不受影响；未选入调试模式时登记簿无人读。
  // 挂载一次（effect 无依赖），通道内每次现读 `registryRef` / `commandCtxRef` 的最新值。
  // **动态 import 是刻意的**：开机图闸文件余量只剩 1，登记簿不许静态进图。
  useEffect(() => {
    void import('../debug/debug-registry').then((m) => {
      m.registerDebugCommandRunner({
        list: () =>
          registryRef.current.map((c) => ({
            id: c.id,
            title: c.title,
            ...(c.category !== undefined ? { category: c.category } : {}),
            ...(c.keybinding !== undefined ? { keybinding: c.keybinding } : {}),
          })),
        run: async (id) => {
          const entry = registryRef.current.find((c) => c.id === id);
          if (!entry) throw new Error(`命令不存在：${id}（先 __kojoDebug.commands.list() 看可用命令）`);
          await entry.run(commandCtxRef.current);
        },
        sessionRoot: () => sessionRootRef.current,
      });
    });
  }, []);

  /**
   * MCP 真源登记（路 A 端到端集成，ADR-0013；A3 批接满真源腿）：把「命令面板注册表 +
   * 编辑器上下文 + 内核实例」交给 `../mcp/real-sources` 的组装器，供 `host-bridge`
   * 首条 `mcp://request` 到达时装配真实 `McpHostDeps`。
   *
   * A3 批纪律：
   * - **动态 import 是刻意的**（与上面 debug-registry 同形态）：`../mcp/real-sources`
   *   只在本登记点装载，绝不给 bootstrap 开机静态图加边（Monaco / kernel / bridge /
   *   `@kojo/mcp-host` 零新增静态边；它们本就只在首条请求时由 host-bridge 动态装载）；
   * - 依赖 `[registry, commandCtx, kernel]`：注册表换代 / 项目开合 / 内核重建时重登
   *   （动态 import 有模块缓存，重登极轻），真源始终是当拍最新——`.then` 里只传
   *   **读 ref 的 getter**（`registryRef` / `commandCtxRef`），不用过期快照；
   * - 真源腿在 `real-sources.ts` 内逐腿组装：命令投影 + 语义 8 腿（判据腿 / provider
   *   纯读直调）+ kernel IO 3 腿 + 8 项 resource 数据源 + runSupplemental 只读腿 +
   *   `mcp.prompt` 槽贡献。写类与危险动作不开放执行（由组装器显式 NOT_WIRED）；
   * - 不在 cleanup 里清空登记：那会在两拍重登之间制造「空 deps」窗口；只用
   *   cancelled 拦掉过期的异步登记。
   */
  useEffect(() => {
    let cancelled = false;
    void import('../mcp/real-sources').then((m) => {
      if (cancelled) return;
      void m.installRealMcpSources({
        getCommands: () => registryRef.current,
        getCommandContext: () => commandCtxRef.current,
        getKernel: () => kernel,
      });
    });
    return () => {
      cancelled = true;
    };
  }, [registry, commandCtx, kernel]);

  /* -------------------- D2：工作区符号（Ctrl+T）的宿主接线 -------------------- */

  /**
   * 符号应答方（与「转到定义 / 文档大纲」**同一枚槽**的第三个判别成员）。
   * 宿主只按 `kind` 问、把返回的候选合并——**不认识** ERB / 家族 / 角色；
   * 名字口径与索引归属全在应答方（ERB 侧 = erb-parser 的 `ErbIndex.byName`）。
   */
  const languageServices = useMemo(() => kernel.slots.query('ui.editor.languageService'), [kernel]);

  /**
   * 问一次（面板每次击键问一次；预算 = DOM 行数，提供方那侧另有内存预算）。
   * 读 `commandCtxRef` 而不是 `commandCtx`：项目切换要拿**当下**的项目，
   * 而闭包按 `languageServices` 记忆化——依赖里塞 project 会让每次活动文件变化都重建。
   */
  const fetchWorkspaceSymbols = useCallback(
    (query: string) =>
      collectWorkspaceSymbols(languageServices, {
        query,
        project: commandCtxRef.current.project,
        limit: WORKSPACE_SYMBOL_RENDER_LIMIT,
      }),
    [languageServices],
  );

  /**
   * 空结果的**可见原因**（铁律 4「不静默」在 UI 侧的那一半）。
   *
   * 用的是壳层**本来就有的事实**（项目开没开 + 状态栏那三个索引读数），不去问插件
   * "你为什么没答"——应答方给的是 `undefined`（不认这个查询），而"为什么不认"
   * 只有宿主这一侧说得出（否则作者看到的是"无匹配符号"这种假答案）。
   */
  const workspaceSymbolNoticeFor = useCallback(
    (query: string) =>
      workspaceSymbolNotice({
        hasProject: commandCtx.project !== null,
        indexing: stats.indexing,
        indexError: stats.indexError,
        fileCount: stats.fileCount,
        query,
        // ST-CONSUMERS：把提供方那一轮的**可查事实**原样转述给文案层（宿主不代判形状，
        // 三态与覆盖的判据只住 `erb-parser/index-state.ts`；服务缺席 / 抛错 ⇒ null = 退回旧读数）
        indexState: (() => {
          try {
            return kernel.services.tryGet<ErbParserService>('erb.parser')?.indexState?.() ?? null;
          } catch {
            return null;
          }
        })(),
      }),
    [commandCtx.project, stats.indexing, stats.indexError, stats.fileCount, kernel],
  );

  /** 选中 ⇒ 发既有 `editor.revealLocation`（开文件 + 定位由 App 落地，不新造跳转机制） */
  const revealWorkspaceSymbol = useCallback(
    (symbol: EditorWorkspaceSymbol) => {
      kernel.bus.emit('editor.revealLocation', {
        filePath: symbol.filePath,
        line: symbol.line,
        ...(symbol.column !== undefined ? { column: symbol.column } : {}),
        source: '工作区符号',
      });
    },
    [kernel],
  );

  /**
   * `Ctrl+P` 的 `:` / `@` 两条腿的落点（1020 编辑器体感批）：与上面同一条通道，
   * 只是发起方换成快速打开面板。列不给 ⇒ 落在行首（与 `revealLocation` 那条退化口径一致）。
   */
  const revealLine = useCallback(
    (target: PaletteReveal) => {
      kernel.bus.emit('editor.revealLocation', {
        filePath: target.filePath,
        line: target.line,
        source: target.source,
      });
    },
    [kernel],
  );

  /**
   * 综合档底部动作行 ⇒ 全文检索（2026-10-28 体验对等批）：**词递给既有链，不合并流式结果**。
   * 三步全是现成的：`setQuery` 落检索词（SearchPanel 打字即搜那条防抖腿会自己接住）、
   * `requestSearchFocus` 聚焦检索框、activate 把「搜索」视图翻上屏——与 `workbench.searchInFiles`
   * 同一条通道，壳层不认识检索内部。
   */
  const handOffFullTextSearch = useCallback(
    (term: string) => {
      setSearchStoreQuery(term);
      requestSearchFocus();
      dispatch({ type: 'activate', container: 'sidebar', key: 'panel:kojo.search' });
    },
    [dispatch],
  );

  // 工作台 API 注册（编辑器区空态动作按钮反向取 picker/命令入口）
  useEffect(() => {
    const api: WorkbenchApi = {
      openQuickOpen: () => setQuickOpen(true),
      openPalette: () => setPaletteOpen(true),
      hasCommand: (id) => registryRef.current.some((c) => c.id === id),
      runCommand: (id) => {
        const cmd = registryRef.current.find((c) => c.id === id);
        if (!cmd) return false;
        try {
          if (cmd.when && !cmd.when(commandCtxRef.current)) return false;
          void cmd.run(commandCtxRef.current);
          return true;
        } catch (e: unknown) {
          console.warn(`[ShellLayout] 命令 '${id}' 执行失败：${errorText(e)}`);
          return false;
        }
      },
    };
    onRegisterWorkbench?.(api);
    // 同一份判据同时喂给右键菜单（兜底菜单的命令项据此决定「显示/禁用」）
    registerContextMenuCommandRunner(api);
    return () => {
      onRegisterWorkbench?.(null);
      registerContextMenuCommandRunner(null);
    };
  }, [onRegisterWorkbench]);

  /**
   * 右键菜单的键位注入（1023 开机图减重批）。
   *
   * `context-menu-model` 不再值导入 `./keybindings`（那一个 import 把整包键位运行期拖进
   * 首屏，只为菜单右侧的两根字符串）。生效键位这只眼睛由壳层递进去——它本来就懒加载，
   * 也本来就握着 `effectiveKeybindingOf`。**注入的是同一个函数**：作者改键后菜单提示
   * 跟着变，仍然只有一套键位解析，不存在「菜单显示一个键、按下去另一个键」。
   *
   * 依赖表为空：`effectiveKeybindingOf` 是模块级函数，读的是模块内的覆盖表。注销放在
   * 清理函数里，壳层卸载后菜单回到规格表的缺省键（而不是死记着上一次的答案）。
   */
  useEffect(() => {
    registerMenuKeybindingLookup(effectiveKeybindingOf);
    return () => registerMenuKeybindingLookup(null);
  }, []);

  /**
   * 输入法合成会话标志（2026-10-12 实机缺陷修复）。
   *
   * 事件自带的 `isComposing` / `keyCode 229` 已覆盖主路径，这一层兜的是第三方输入法
   * 「keydown 上不带合成态」的情形——写作模式的主场景就是大量中文输入，漏一次等于把
   * 用户的界面状态拆掉（且布局会持久化，重启仍在）。
   */
  const composingRef = useRef(false);


  // 全局快捷键（统一注册表驱动；多和弦走 shell-keys 序列树；Esc 优先级见 ESC_PRIORITY）
  useEffect(() => {
    let pending: ReturnType<typeof advanceKeySequence>['pending'] = null;
    // 合成期一律不消费：撤销拼音候选的那次 Esc 属于输入法，不属于编辑器（判据在 shell-keys）
    const onCompositionStart = (): void => {
      composingRef.current = true;
    };
    const onCompositionEnd = (): void => {
      composingRef.current = false;
    };
    // 失焦时合成会话未必会补一个 compositionend（候选窗还开着就 alt-tab 走）——不清掉标志
    // 会把「合成期不消费快捷键」变成「永久不消费快捷键」，那比原缺陷更坏。
    const onWindowBlur = (): void => {
      composingRef.current = false;
      pending = null;
    };
    const onKey = (e: KeyboardEvent): void => {
      // 三层早退（顺序即优先级，判定单源在 shell-keys 的 GLOBAL_KEY_GATE_PRIORITY）：
      // 1) 内层已 preventDefault ⇒ 让位；2) 输入法合成期 ⇒ 键属于 IME；
      // 3) 事件目标正在输入（树内改名/过滤框）⇒ Ctrl+W 不许关标签、Ctrl+B 不许折侧栏，
      //    否则输入框 blur 触发 onCancel，一次改名静默作废。命中即 return：
      //    不 preventDefault、不 run，原生输入行为原样保留。
      // Monaco 的隐藏 textarea 被 isEditableKeyTarget 放行，编辑器内快捷键照旧。
      // 命中「键先给了输入」的两层 ⇒ 经通知中心留一行读数（为什么没执行 + 先 Esc 再按），
      // 判定与节流单源在 shell-keys 的 reportKeyYield；不 preventDefault、不 run，语义一字未动。
      const keyEvidence = {
        defaultPrevented: e.defaultPrevented,
        composing: isComposingEvent(e, composingRef.current),
        editableTarget: isEditableKeyTarget(e.target),
      };
      const gate = resolveGlobalKeyGate(keyEvidence);
      if (gate !== null) {
        pending = null;
        reportKeyYield({
          gate,
          event: e,
          commands: registryRef.current,
          now: Date.now(),
          emit: (message) => notifyRef.current({ kind: 'info', message }),
        });
        return;
      }
      const k = e.key.toLowerCase();
      const sequence = advanceKeySequence(keySequenceTreeRef.current, pending, e, Date.now());
      pending = sequence.pending;
      if (sequence.consumed) {
        doubleShiftPendingRef.current = [];
        return;
      }
      if (sequence.command !== null) {
        const cmd = sequence.command;
        if (!shouldRunGlobalCommand({
          ...keyEvidence,
          enabled: commandEnabled(cmd, commandCtxRef.current),
        })) return;
        e.preventDefault();
        void cmd.run(commandCtxRef.current);
        return;
      }
      // 双击 Shift ⇒ 全局搜索（2026-10-28 体验对等批；IDEA 同款）。形态照上面 Ctrl+K 和弦的先例：
      // 注册表表达不了「纯修饰键连击」，判定抽成纯函数（`planDoubleClickShift`，单测钉窗口/打断/抑制），
      // 这里只喂事件、记清单。位置在三层早退**之后**：输入法合成期与真输入面（改名框/过滤框）到不了这里；
      // Monaco 的隐藏 textarea 被 `isEditableKeyTarget` 放行——**编辑器里照常触发**（IDEA 的行为，本功能的价值所在）。
      // 抑制条件全在纯函数 opts 里：偏好关（命令仍在、这条腿不响应）与前台已有面板/浮层/设置。
      // 触发那拍 `preventDefault` 吃掉连击：清单已清空，第三下 Shift 只是下一组的第一下；
      // 修饰键的 keyup 照常到达 Monaco，键盘修饰态不会停在"等待大写"的怪状态。
      if (e.key === 'Shift' || doubleShiftPendingRef.current.length > 0) {
        const now = Date.now();
        const frame: ShiftKeyFrame = {
          key: e.key,
          ctrlKey: e.ctrlKey,
          altKey: e.altKey,
          metaKey: e.metaKey,
          atMs: now,
          // 按住 Shift 的自动重复不算双击（判定见纯函数的 `key-repeat` 分支）
          repeat: e.repeat,
        };
        const plan = planDoubleClickShift([...doubleShiftPendingRef.current, frame], now, {
          enabled: doubleShiftOnRef.current,
          frontBusy: pickerRef.current || overlayRef.current !== null || settingsRef.current,
        });
        doubleShiftPendingRef.current = plan.pending;
        if (plan.fire) {
          e.preventDefault();
          setSearchEverywhereOpen(true);
          return;
        }
      }
      if (e.key === 'Escape') {
        // 命中哪一层由 shell-keys 单源判定；picker 内部已 stopPropagation，全局侧原样让位。
        // 模态（HK-2 的宿主模态栈）排在 overlay 之前：它正在问一个当下就要答案的问题，
        // 而 Esc 恒落在不写盘那一侧（见 modal-stack 注释）。
        const hit = resolveEscLayer({
          picker: pickerRef.current,
          modal: modalDepth() > 0,
          overlay: overlayRef.current !== null,
          settings: settingsRef.current,
          zen: zenRef.current,
        });
        if (hit === 'modal') closeTopModal();
        else if (hit === 'overlay') dismissOverlay();
        else if (hit === 'settings') setSettingsOpen(false);
        else if (hit === 'zen') dispatch({ type: 'exitZen' });
        return;
      }
      if (e.key === 'F1') {
        e.preventDefault();
        setPaletteOpen(true);
        return;
      }
      // 全屏切换（用户反馈第 2 条）：F11 落在合成门之后，输入法合成期不会走到这里
      if (e.key === 'F11') {
        e.preventDefault();
        void toggleFullscreen();
        return;
      }
      // 注册表 keybinding 匹配（索引表，注册表换代时算一次——见 `buildKeybindingIndex`）
      const chord = chordFromEvent(e);
      if (!chord) return;
      const cmd = keybindingIndexRef.current.get(chordKey(chord));
      if (cmd !== undefined) {
        // 启用态闸（与命令面板同一条 `commandEnabled` 判据）：无项目时 Ctrl+N 在面板里
        // 是灰的，键盘侧也必须按不动——false ⇒ 不 preventDefault、不 run，让原生行为接手。
        // 停在这一条命令（不回退到下一条同键命令）：分发仍是「注册表顺序先到先得」。
        if (
          !shouldRunGlobalCommand({
            ...keyEvidence,
            enabled: commandEnabled(cmd, commandCtxRef.current),
          })
        ) {
          return;
        }
        e.preventDefault();
        void cmd.run(commandCtxRef.current);
        return;
      }
    };
    window.addEventListener('keydown', onKey);
    // 捕获阶段收合成事件：组件（含 Monaco）可能自行 stopPropagation，会话标志不能因此漏记
    window.addEventListener('compositionstart', onCompositionStart, true);
    window.addEventListener('compositionend', onCompositionEnd, true);
    window.addEventListener('blur', onWindowBlur);
    return () => {
      window.removeEventListener('keydown', onKey);
      window.removeEventListener('compositionstart', onCompositionStart, true);
      window.removeEventListener('compositionend', onCompositionEnd, true);
      window.removeEventListener('blur', onWindowBlur);
    };
  }, []);

  const layoutRef = useRef(layout);
  layoutRef.current = layout;

  /**
   * 三容器与侧栏分栏节的 DOM 引用（PS-6）：拖拽期要往它们身上写内联样式。
   * 由渲染处的 ref 回调登记；把手与容器同一次渲染挂载，拖起来一定拿得到。
   */
  const shellElsRef = useRef<Partial<Record<ContainerKey, HTMLElement | null>>>({});
  const sectionElsRef = useRef(new Map<string, HTMLElement>());

  /**
   * 尺寸拖拽（PS-6 第 2 项）：**拖拽期只写内联样式，松手才 dispatch 一次**。
   *
   * 旧形态每次 mousemove 都 `dispatch({type:'resize'})` ⇒ 一个新 `LayoutState` ⇒
   * 整棵 ShellLayout 重渲染 ⇒ 持久化那条 `useEffect(..., [layout])` 跟着
   * `JSON.stringify` + 写一次 localStorage。两秒拖拽 ≈ 120 次全壳重渲染 + 120 次写盘，
   * 而浮窗拖拽早就用"只写 inline、松手 commit"这一招避掉了（见下面 `startFloatDrag`），
   * 这里照搬同一个口径。换算与钳制的机制住在 `layout.ts` 的 `beginLiveResize`（可单测）。
   *
   * 指针侧一并收口（PS-6 第 7 项）：改用 pointer 事件 + `setPointerCapture`，
   * 并挂 `pointercancel`——旧实现只在 window 的 mouseup 上解绑，
   * 手在窗口外松开 ⇒ 监听器留着、下一次按下去叠一份。
   */
  const startDrag = useCallback(
    (e: ReactPointerEvent<HTMLElement>, container: ContainerKey, horizontal: boolean, sign: 1 | -1) => {
      if (e.button !== 0) return;
      e.preventDefault();
      const handle = e.currentTarget;
      const pointerId = e.pointerId;
      handle.setPointerCapture?.(pointerId);
      const target = shellElsRef.current[container] ?? null;
      /**
       * 拖拽期把宽度/高度过渡**关掉**（`data-resizing` → `motion-layout.css` 里
       * `transition: none`）：命令触发的开合走 120/200ms 收放，拖拽把手必须**逐帧跟手**。
       * 不关的话每写一次 inline 尺寸都会从上一帧的过渡终值重新起播，指针走了 40px
       * 而容器还在追，读起来是"橡皮筋"——比没有动效更糟。
       * 标志在 pointerdown 就挂上（第一帧移动之前），松手 / 取消时摘掉。
       */
      target?.setAttribute('data-resizing', '');
      const session = beginLiveResize({
        target: target ?? undefined,
        container,
        startSize: layoutRef.current[container].size,
        startPos: horizontal ? e.clientX : e.clientY,
        sign,
      });
      const onMove = (ev: PointerEvent): void => {
        if (ev.pointerId !== pointerId) return;
        session.onMove(horizontal ? ev.clientX : ev.clientY);
      };
      const onUp = (ev: PointerEvent): void => {
        if (ev.pointerId !== pointerId) return;
        window.removeEventListener('pointermove', onMove);
        window.removeEventListener('pointerup', onUp);
        window.removeEventListener('pointercancel', onUp);
        if (handle.hasPointerCapture?.(pointerId)) handle.releasePointerCapture(pointerId);
        target?.removeAttribute('data-resizing');
        // 松手一次 commit：值就是拖拽期最后写进 inline 的那个数 ⇒ 视觉零 delta，不跳一下
        const size = session.finish();
        if (size !== null) dispatch({ type: 'resize', container, size });
      };
      window.addEventListener('pointermove', onMove, { passive: true });
      window.addEventListener('pointerup', onUp);
      window.addEventListener('pointercancel', onUp);
    },
    [],
  );

  /**
   * 容器分隔条的键盘 / 无障碍面（壳层打磨批）：
   * - `role="separator"` + `aria-orientation` / `aria-valuenow` / `min` / `max` 完整，
   *   读屏能读出"这条缝现在多宽、可调范围"；
   * - ArrowLeft/Right（横向）或 ArrowUp/Down（纵向）按 8px 步进微调，换算在 `layout.ts`；
   * - 双击回到该容器的缺省尺寸（`DEFAULT_CONTAINER_SIZE`，与初值同源）。
   */
  const containerResizerProps = (container: ContainerKey): HTMLAttributes<HTMLDivElement> => {
    const limits = SIZE_LIMITS[container];
    const label =
      container === 'sidebar' ? '调整主侧栏宽度' : container === 'aux' ? '调整副侧栏宽度' : '调整底部区高度';
    return {
      role: 'separator' as const,
      tabIndex: 0,
      'aria-label': label,
      'aria-orientation': container === 'bottom' ? 'horizontal' : 'vertical',
      'aria-valuenow': layout[container].size,
      'aria-valuemin': limits.min,
      'aria-valuemax': limits.max,
      onKeyDown: (e: ReactKeyboardEvent<HTMLDivElement>): void => {
        const next = resizeByKey(container, layout[container].size, e.key);
        if (next === null) return;
        e.preventDefault();
        dispatch({ type: 'resize', container, size: next });
      },
      onDoubleClick: (): void => {
        dispatch({ type: 'resize', container, size: DEFAULT_CONTAINER_SIZE[container] });
      },
    };
  };

  /* ---------------- 底栏 dock（VIS-13 · D-2）：逐格高度与摘除 ---------------- */

  /** dock 里各格的根元素（id → `<section>`）：拖拽期往它身上写内联 `height` */
  const dockCellElsRef = useRef(new Map<string, HTMLElement>());
  const registerDockCellEl = useCallback((id: string, el: HTMLElement | null): void => {
    const els = dockCellElsRef.current;
    if (el) els.set(id, el);
    else els.delete(id);
  }, []);

  /**
   * 逐格高度拖拽（判据⑤：拖拽零重渲纪律）。
   *
   * 与上面 `startDrag` 同一条纪律、同一个理由：**pointermove 一次都不进 reducer**——
   * 底栏里挂着的是整块面板（问题列表几百行），每帧一次 `LayoutState` = 整壳重渲 +
   * 一次 `JSON.stringify` 写盘。会话本体是 `layout.ts` 的 `beginDockCellResize`（纯函数，
   * 可在 node 里按"120 次移动 ⇒ 1 次 commit"量出来），这里只管接手与收场。
   *
   * 起手高度现量 `clientHeight`：没拖过的格子内联是空的，量到的就是均分给它的实际像素，
   * 于是"从均分接着拖"不需要在 JS 里另算一遍除法。
   */
  const startDockCellDrag = useCallback((e: ReactPointerEvent<HTMLElement>, id: string): void => {
    if (e.button !== 0) return;
    e.preventDefault();
    const el = dockCellElsRef.current.get(id);
    if (!el) return;
    const handle = e.currentTarget;
    const pointerId = e.pointerId;
    handle.setPointerCapture?.(pointerId);
    const session = beginDockCellResize({
      target: el,
      startHeight: el.clientHeight,
      startPos: e.clientY,
      // 上限现量 dock 面板体区（格的父元素）：一格不许被拖得比整条底栏还能长，
      // 否则它会被容器剪掉半截——这条尺交给浏览器量，比在 JS 里换算准。
      maxPx: el.parentElement?.clientHeight,
    });
    const onMove = (ev: PointerEvent): void => {
      if (ev.pointerId !== pointerId) return;
      session.onMove(ev.clientY);
    };
    const onUp = (ev: PointerEvent): void => {
      if (ev.pointerId !== pointerId) return;
      window.removeEventListener('pointermove', onMove);
      window.removeEventListener('pointerup', onUp);
      window.removeEventListener('pointercancel', onUp);
      if (handle.hasPointerCapture?.(pointerId)) handle.releasePointerCapture(pointerId);
      // 松手一次 commit：值就是拖拽期最后写进内联的那个数 ⇒ 零跳变、一次写盘
      const height = session.finish();
      if (height !== null) dispatch({ type: 'bottomHeight', id, height });
    };
    window.addEventListener('pointermove', onMove, { passive: true });
    window.addEventListener('pointerup', onUp);
    window.addEventListener('pointercancel', onUp);
  }, []);

  /** 摘掉 dock 里的一格（该格头部的 ✕）；摘空即收起整条底栏 */
  const closeDockCell = useCallback((id: string): void => {
    dispatch({ type: 'bottomClose', id });
  }, []);

  /**
   * 浮窗 DOM 引用（id → 根 `<section>`）。
   * 拖拽 / 缩放期间**直接改元素样式**、不进 reducer——否则每次 mousemove 都会产生新
   * `LayoutState` ⇒ 整棵 ShellLayout（含浮窗内面板子树）重渲染 + `saveLayout` 写
   * localStorage，于是拖起来卡。松手才 commit 一次几何到 state。
   */
  const floatElsRef = useRef(new Map<string, HTMLElement>());

  const floatingPanels = useMemo(
    () => allPanels.filter((p) => layout.floating[p.id] !== undefined),
    [allPanels, layout.floating],
  );

  /** 浮动一个面板：按视口算初值，多窗层叠错位避免完全重叠 */
  const floatPanel = useCallback((id: string) => {
    const n = Object.keys(layoutRef.current.floating).length;
    const vw = window.innerWidth;
    const vh = window.innerHeight;
    // 初值公式住在 context-menu-shell（浮窗右键的「重置位置与尺寸」要用同一个数，
    // 抄一份在这里迟早两边不一样——那正是「重置」看起来没重置的成因）
    dispatch({ type: 'float', id, geometry: defaultFloatRect(n, { w: vw, h: vh }) });
  }, []);

  /** 视口尺寸供应商（拖拽/缩放钳制的基准；每次手势现场取，窗口改变不吃旧值） */
  const viewportSize = useCallback((): Viewport => ({ w: window.innerWidth, h: window.innerHeight }), []);

  /**
   * 浮窗拖拽（标题栏 pointerdown → 全局 pointermove）。
   *
   * 性能口径（2026-10-14「拖拽依旧卡顿」根治，硬约束：不许引入松手抖动）：
   * - 拖拽期用**合成层移动**（`transform: translate3d` + `will-change: transform`），
   *   **不写 left/top** ⇒ 浮窗子树零 layout / 零重排；几何换算每 pointermove 一次（纯算）。
   * - pointermove **合并到 rAF**（一帧最多落一次、只落最新值）；以 `{passive:true}` 在
   *   pointerdown 挂上、pointerup/pointercancel 卸载；setPointerCapture 让指针出窗不丢事件。
   * - 松手**原子交接**：同一同步块写最终 inline left/top（= 基准 + 累积 transform 位移）
   *   + 清 transform，再 commit 给 React（值同坐标系、逐字相同）⇒ 视觉零 delta。
   * 拖拽全程不进 reducer、不写 localStorage（仅松手那一次 commit 除外）。
   *
   * `button` 命中的 pointerdown 一律放行——标题栏里的关闭/停靠按钮不能被拖拽吃掉。
   */
  const startFloatDrag = useCallback((e: ReactPointerEvent<HTMLElement>, id: string) => {
    if (e.button !== 0) return;
    if ((e.target as HTMLElement).closest('button')) return;
    e.preventDefault();
    const f = layoutRef.current.floating[id];
    if (!f) return;
    const el = floatElsRef.current.get(id);
    if (!el) return;
    const head = e.currentTarget;
    const pointerId = e.pointerId;
    head.setPointerCapture?.(pointerId);
    const session = beginFloatDrag({
      el,
      base: f,
      origin: { x: e.clientX, y: e.clientY },
      viewport: viewportSize,
    });
    const onMove = (ev: PointerEvent): void => {
      if (ev.pointerId !== pointerId) return;
      session.onMove(ev.clientX, ev.clientY);
    };
    const onUp = (ev: PointerEvent): void => {
      if (ev.pointerId !== pointerId) return;
      window.removeEventListener('pointermove', onMove);
      window.removeEventListener('pointerup', onUp);
      window.removeEventListener('pointercancel', onUp);
      if (head.hasPointerCapture?.(pointerId)) head.releasePointerCapture(pointerId);
      const g = session.finish();
      if (g) dispatch({ type: 'moveFloating', id, x: g.x, y: g.y });
    };
    window.addEventListener('pointermove', onMove, { passive: true });
    window.addEventListener('pointerup', onUp);
    window.addEventListener('pointercancel', onUp);
  }, [viewportSize]);

  /**
   * 浮窗缩放（四角 + 四边，指针拖拽）。
   *
   * 与拖拽同一套性能口径：直接改 DOM、合并到 rAF、松手才 commit（不进 reducer）。
   * 缩放本就改尺寸（width/height 是布局属性，避不开 layout）——这里省不掉的是**重渲染**，
   * 而每帧重渲染整棵壳层才是卡顿的根源，故同样拖拽期只写 inline、不进 state。
   * 左/上系把手同时改 x/y，故 x/y 亦在拖拽期直写 inline，松手值与 React 落地值逐字一致。
   */
  const startFloatResize = useCallback((e: ReactPointerEvent<HTMLElement>, id: string, handle: ResizeHandle) => {
    if (e.button !== 0) return;
    e.preventDefault();
    e.stopPropagation(); // 把手不在标题栏内，防御性阻止冒泡到拖拽
    const f = layoutRef.current.floating[id];
    if (!f) return;
    const el = floatElsRef.current.get(id);
    if (!el) return;
    const target = e.currentTarget;
    const pointerId = e.pointerId;
    target.setPointerCapture?.(pointerId);
    const session = beginFloatResize({
      el,
      base: f,
      handle,
      origin: { x: e.clientX, y: e.clientY },
      viewport: viewportSize,
    });
    const onMove = (ev: PointerEvent): void => {
      if (ev.pointerId !== pointerId) return;
      session.onMove(ev.clientX, ev.clientY);
    };
    const onUp = (ev: PointerEvent): void => {
      if (ev.pointerId !== pointerId) return;
      window.removeEventListener('pointermove', onMove);
      window.removeEventListener('pointerup', onUp);
      window.removeEventListener('pointercancel', onUp);
      if (target.hasPointerCapture?.(pointerId)) target.releasePointerCapture(pointerId);
      const g = session.finish();
      if (!g) return;
      // 左/上系把手会同时挪 x/y：分两动作 commit（同一事件回调内自动批处理 ⇒ 仍是一次渲染）
      if (g.x !== f.x || g.y !== f.y) dispatch({ type: 'moveFloating', id, x: g.x, y: g.y });
      if (g.w !== f.w || g.h !== f.h) dispatch({ type: 'resizeFloating', id, w: g.w, h: g.h });
    };
    window.addEventListener('pointermove', onMove, { passive: true });
    window.addEventListener('pointerup', onUp);
    window.addEventListener('pointercancel', onUp);
  }, [viewportSize]);

  /** 缩放把手的键盘操作（方向键）：与指针共用同一套几何，走同一条 commit 路径 */
  const resizeKeyDown = useCallback((e: ReactKeyboardEvent<HTMLElement>, id: string, handle: ResizeHandle) => {
    const delta = keyResizeDelta(handle, e.key);
    if (!delta) return;
    const f = layoutRef.current.floating[id];
    if (!f) return;
    e.preventDefault();
    const next = resizeRect(f, handle, delta.dx, delta.dy, viewportSize());
    if (next.x !== f.x || next.y !== f.y) dispatch({ type: 'moveFloating', id, x: next.x, y: next.y });
    if (next.w !== f.w || next.h !== f.h) dispatch({ type: 'resizeFloating', id, w: next.w, h: next.h });
  }, [viewportSize]);

  // 浮动面板意图（内核事件落地；停靠由浮窗自带的按钮完成）
  useEffect(() => {
    const un = kernel.bus.on('ui.panel.float', (ev) => floatPanel(ev.id));
    return un;
  }, [kernel, floatPanel]);

  // 面板定位意图（P0-6 欢迎页一键重开）：侧栏视图激活并展开（不浮动、不遮挡）
  useEffect(() => {
    const un = kernel.bus.on('ui.panel.reveal', (ev) =>
      dispatch({ type: 'activate', container: 'sidebar', key: `panel:${ev.id}` }),
    );
    return un;
  }, [kernel, dispatch]);

  /* -------------------- P4：三容器拖拽停靠（定稿 §七；override 持久化在 layout.panelLocations） -------------------- */

  /** 落点高亮目标（dragover 置位，drop/dragend/真正离开容器时清除） */
  const [dropTarget, setDropTarget] = useState<ContainerKey | null>(null);

  /**
   * 是否正拖着某颗面板（P1 修复）。
   *
   * 关闭的容器整个不挂载 ⇒ 没有落点节点 ⇒ 拖不进去。拖拽期据此补一条空容器
   * 落点条（见 `dropStripsFor`），落定后 `move` 动作会把容器打开。
   */
  const [panelDragActive, setPanelDragActive] = useState(false);

  /** 拖拽载荷：面板 id 数组（活动栏图标拖拽 = 整组视图迁移） */
  const startPanelDrag = useCallback((e: ReactDragEvent, ids: readonly string[]): void => {
    e.dataTransfer.setData(PANEL_DRAG_MIME, JSON.stringify(ids));
    e.dataTransfer.setData('text/plain', ids.join(','));
    e.dataTransfer.effectAllowed = 'move';
    setPanelDragActive(true);
  }, []);

  /** 单面板拖拽源（dock 格头等「一次只拖一颗」的位置）：恒等引用，别把 memo 格子的重渲半径放大 */
  const startPanelDragOne = useCallback(
    (e: ReactDragEvent<HTMLElement>, id: string): void => startPanelDrag(e, [id]),
    [startPanelDrag],
  );

  /** 容器落点 props：dragover 接受 + 高亮；drop 派发 move（逐面板；sidebar 需 viewKey 激活） */
  const dropProps = (container: ContainerKey) => ({
    onDragOver: (e: ReactDragEvent) => {
      if (!acceptsPanelDrop(e.dataTransfer.types)) return;
      e.preventDefault();
      e.dataTransfer.dropEffect = 'move';
      setDropTarget((cur) => nextDropTarget(cur, { type: 'dragover', container }));
    },
    onDragLeave: (e: ReactDragEvent) => {
      // 子元素间移动会反复触发 leave——「真正离开」的判据住在 panel-drop（relatedTarget 仍在容器内即不动）
      const stillInside = e.currentTarget.contains(e.relatedTarget as Node | null);
      setDropTarget((cur) => nextDropTarget(cur, { type: 'dragleave', container, stillInside }));
    },
    onDrop: (e: ReactDragEvent) => {
      const raw = e.dataTransfer.getData(PANEL_DRAG_MIME);
      setDropTarget((cur) => nextDropTarget(cur, { type: 'dropped' }));
      if (!raw) return;
      e.preventDefault();
      for (const intent of planPanelMoves(decodeDroppedPanelIds(raw), allPanels, container)) {
        dispatch({ type: 'move', id: intent.id, to: intent.to, viewKey: intent.viewKey });
      }
    },
  });
  const dragEnd = useCallback((): void => {
    setPanelDragActive(false);
    setDropTarget((cur) => nextDropTarget(cur, { type: 'dragend' }));
  }, []);

  // 兜底收尾：拖到窗口外/系统桌面松手时容器上不会有 drop，但窗口仍会收到
  // dragend（或 drop）。不挂这条，落点条会一直留在屏幕上。
  useEffect(() => {
    const clear = (): void => {
      setPanelDragActive(false);
      setDropTarget(() => null);
    };
    window.addEventListener('dragend', clear);
    window.addEventListener('drop', clear);
    return () => {
      window.removeEventListener('dragend', clear);
      window.removeEventListener('drop', clear);
    };
  }, []);

  const doReset = useCallback(() => {
    resetLayout();
    dispatch({ type: 'reset', state: defaultLayout(organizePanels(allPanels, {})) });
  }, [allPanels]);
  const doResetRef = useRef(doReset);
  doResetRef.current = doReset;

  const runToolbarCommand = useCallback(
    (commandId: string) => {
      const cmd = registry.find((c) => c.id === commandId);
      if (!cmd) return;
      try {
        if (cmd.when && !cmd.when(commandCtx)) return;
        void cmd.run(commandCtx);
      } catch (e: unknown) {
        console.warn(`[ShellLayout] 工具栏命令 '${commandId}' 执行失败：${errorText(e)}`);
      }
    },
    [registry, commandCtx],
  );

  /* ------------------------------ 渲染片段 ------------------------------ */

  const activeView = org.views.find((v) => v.key === layout.sidebar.active) ?? org.views[0] ?? null;
  const activeAux = org.aux.find((p) => p.id === layout.aux.active) ?? org.aux[0] ?? null;
  const activeBottom = org.bottom.find((p) => p.id === layout.bottom.active) ?? org.bottom[0] ?? null;

  /**
   * 侧栏 / 底部区的开合相位（B1 / B3）。
   *
   * 这两块原先是"要么全宽、要么不在树上"——命令一按，同一帧从 260 跳到 0，编辑器区
   * 同时换宽（Monaco 一次 layout）。现在收起时先保活一个时长把宽度/高度插值到 0 再摘节点
   * （`useLayoutPresence`）；**拖拽把手那一路不进来**：它写在 `data-resizing` 上的
   * `transition: none` 让尺寸逐帧跟手，两者的判据都在 CSS 里，JS 这边不分工。
   */
  const sidebarOpen = layout.sidebar.visible && activeView !== null;
  const sidebarPresence = useLayoutPresence(sidebarOpen, SIDEBAR_MOTION_MS);
  const bottomOpen = layout.bottom.visible && activeBottom !== null;
  const bottomPresence = useLayoutPresence(bottomOpen, BOTTOMBAR_MOTION_MS);

  // 拖拽期给**未在场**的容器补一条占位落点（P1 修复）：判据在 panel-drop，组件只管渲染。
  const strips = dropStripsFor(
    panelDragActive,
    layout.aux.visible && activeAux !== null,
    bottomPresence.mounted && activeBottom !== null,
  );

  /**
   * 底栏 dock 的读数（VIS-13 · D-2）：**在场**的是 `org.bottom`（标签条那排托盘），
   * **并排挂着**的是 `dockCells`（面板体区里那几格）。两者都由 `dockCellIds` 一处算，
   * 不在渲染里另写一份"哪颗该露出来"的判断。
   *
   * 与上面那对的相处：`bottomPresence` 管"整块底部区在不在场"（开合的插值相位），
   * `dockCells` 管"在场时里面并排挂几格"——一个是时间轴，一个是横排，不互相覆盖。
   */
  const bottomIds = org.bottom.map((p) => p.id);
  const dockIds = dockCellIds(layout, bottomIds);
  const dockCells = org.bottom.filter((p) => dockIds.includes(p.id));

  /** 侧栏组内折叠状态（会话级，不持久化——定稿 §七持久化清单不含组内折叠） */
  const [collapsed, setCollapsed] = useState<Record<string, boolean>>({});
  const toggleCollapse = (panelId: string): void =>
    setCollapsed((prev) => ({ ...prev, [panelId]: !prev[panelId] }));

  /* -------------------- 右键菜单：壳层七面的能力面（WP3.7 / 4.1 / 4.2 / 4.3） -------------------- */

  /**
   * 菜单动作要读的**当下**状态（活动面板 / 浮窗几何 / 折叠位 / 换行符落地入口）。
   *
   * 走 ref 而不是把 layout 塞进 `useMemo` 依赖：宿主对象必须**引用稳定**
   * （`installShellMenuHost` 只注入一次），而布局每拖一次都换对象——若把 layout 写进依赖，
   * 每次布局变化都会重装一次宿主，菜单开着时正好点下去就可能落在被卸下的那份上。
   */
  const menuStateRef = useRef({ layout, allPanels, org, collapsed, onSwitchEol });
  menuStateRef.current = { layout, allPanels, org, collapsed, onSwitchEol };

  /** 浮窗几何按当前视口取（最大化判据与重置都现场算，窗口改过尺寸不吃旧值） */
  const menuViewport = (): { w: number; h: number } => ({ w: window.innerWidth, h: window.innerHeight });

  const shellMenuHost = useMemo<ShellMenuHost>(
    () => ({
      snapshot: () => {
        const state = menuStateRef.current;
        const status = getShellEditorStatus();
        return {
          floating: state.layout.floating,
          sidebarVisible: state.layout.sidebar.visible,
          activeViewKey: state.layout.sidebar.active,
          eol: status === null ? null : status.eol === 'CRLF' ? 'CRLF' : 'LF',
          canSwitchEol: status?.eolSwitchable === true && state.onSwitchEol !== undefined,
        };
      },
      containerOf: (panelId) => {
        const panel = menuStateRef.current.allPanels.find((p) => p.id === panelId);
        if (panel === undefined) return null;
        return effectiveLocation(panel, menuStateRef.current.layout.panelLocations);
      },
      panelsOfView: (viewKey) =>
        menuStateRef.current.org.views.find((v) => v.key === viewKey)?.panels.map((p) => p.id) ?? [],
      isCollapsed: (panelId) => menuStateRef.current.collapsed[panelId] === true,
      closeContainer: (container) => dispatch({ type: 'toggle', container }),
      float: (panelId) => floatPanel(panelId),
      dock: (panelId) => dispatch({ type: 'dock', id: panelId }),
      move: (panelId, to: ShellContainerTarget) => {
        const panel = menuStateRef.current.allPanels.find((p) => p.id === panelId);
        if (panel === undefined) return;
        // 与拖拽停靠同一条意图（viewKey 口径由 planPanelMoves 统一算，不在这里另写一遍）
        for (const intent of planPanelMoves([panelId], [panel], to)) {
          dispatch({ type: 'move', id: intent.id, to: intent.to, viewKey: intent.viewKey });
        }
      },
      maximizeFloat: (panelId) => {
        const rect = maximizedFloatRect(menuViewport());
        dispatch({ type: 'moveFloating', id: panelId, x: rect.x, y: rect.y });
        dispatch({ type: 'resizeFloating', id: panelId, w: rect.w, h: rect.h });
      },
      resetFloat: (panelId) => {
        const rect = defaultFloatRect(0, menuViewport());
        dispatch({ type: 'moveFloating', id: panelId, x: rect.x, y: rect.y });
        dispatch({ type: 'resizeFloating', id: panelId, w: rect.w, h: rect.h });
      },
      toggleCollapse: (panelId) => toggleCollapse(panelId),
      resetLayout: () => doResetRef.current(),
      switchEol: (eol) => menuStateRef.current.onSwitchEol?.(eol),
      toggleSidebarView: (viewKey) =>
        dispatch(
          menuStateRef.current.layout.sidebar.visible && menuStateRef.current.layout.sidebar.active === viewKey
            ? { type: 'toggle', container: 'sidebar' }
            : { type: 'activate', container: 'sidebar', key: viewKey },
        ),
    }),
    // 全部方法读 ref / 稳定回调（dispatch、floatPanel、doResetRef），宿主因此只注入一次
    [floatPanel],
  );
  useEffect(() => installShellMenuHost(shellMenuHost), [shellMenuHost]);

  /* -------- 侧栏多面板弹性分栏（用户反馈：口上文件/函数树默认 50/50，可上下拉伸） -------- */

  /** 各视图的分栏权重（会话级，与组内折叠同级不持久化；缺省 = 全 1 等分） */
  const [splitWeights, setSplitWeights] = useState<Record<string, number[]>>({});
  const splitRef = useRef<HTMLDivElement | null>(null);

  /**
   * 分栏把手拖拽（PS-6 第 2 项的另一半）：调整第 i / i+1 两个展开面板的权重
   * （总和守恒，带最小权重钳制）。
   *
   * 与容器尺寸同款口径：**拖拽期只写两节的 `flex-grow`，松手才 `setSplitWeights` 一次**。
   * 旧实现每次 mousemove 都 setSplitWeights ⇒ 整个 ShellLayout（含编辑器区）重渲染一遍。
   */
  const startSectionDrag = (e: ReactPointerEvent<HTMLElement>, view: ViewDef, i: number): void => {
    if (e.button !== 0) return;
    e.preventDefault();
    const container = splitRef.current;
    if (!container) return;
    const totalPx = container.clientHeight;
    if (totalPx <= 0) return;
    const n = view.panels.length;
    const cur = splitWeights[view.key] ?? Array.from({ length: n }, () => 1);
    const handle = e.currentTarget;
    const pointerId = e.pointerId;
    handle.setPointerCapture?.(pointerId);
    const panelA = view.panels[i];
    const panelB = view.panels[i + 1];
    const session = beginSplitResize({
      targets: [
        panelA ? sectionElsRef.current.get(panelA.id) : undefined,
        panelB ? sectionElsRef.current.get(panelB.id) : undefined,
      ],
      weights: cur,
      index: i,
      totalPx,
      startPos: e.clientY,
    });
    const onMove = (ev: PointerEvent): void => {
      if (ev.pointerId !== pointerId) return;
      session.onMove(ev.clientY);
    };
    const onUp = (ev: PointerEvent): void => {
      if (ev.pointerId !== pointerId) return;
      window.removeEventListener('pointermove', onMove);
      window.removeEventListener('pointerup', onUp);
      window.removeEventListener('pointercancel', onUp);
      if (handle.hasPointerCapture?.(pointerId)) handle.releasePointerCapture(pointerId);
      const next = session.finish();
      if (next !== null) setSplitWeights((prev) => ({ ...prev, [view.key]: next }));
    };
    window.addEventListener('pointermove', onMove, { passive: true });
    window.addEventListener('pointerup', onUp);
    window.addEventListener('pointercancel', onUp);
  };

  /* -------------------- UI-4：活动栏 / 标签条方向键漫游（roving tabindex） -------------------- */

  /** 活动栏视图项按 DOM 顺序（常规组 + 低频组）——方向键漫游的索引基准 */
  const abHighFreq = org.views.filter((v) => !isLowFreqView(v));
  const abLowFreq = org.views.filter(isLowFreqView);
  const abViewList = [...abHighFreq, ...abLowFreq];
  /** 活动栏 roving 的 tab 落点：当前激活视图；不在列表（视图被清空/迁移）则回退首项 */
  const abTabKey = abViewList.some((v) => v.key === layout.sidebar.active)
    ? layout.sidebar.active
    : abViewList[0]?.key;

  /** 活动栏方向键：移动焦点并同步激活该视图（Enter/Space 仍由按钮原生活化） */
  const activityKeyDown = (e: ReactKeyboardEvent<HTMLButtonElement>, index: number): void => {
    const next = nextRovingIndex(index, abViewList.length, e.key);
    if (next === null) return; // 非漫游键：原样让位（Enter/Space/Tab 不该被吞）
    e.preventDefault();
    const view = abViewList[next];
    if (!view) return;
    if (view.key !== layout.sidebar.active) {
      dispatch({ type: 'activate', container: 'sidebar', key: view.key });
    }
    // 落点在视图项之内（设置按钮排在 `.ab-item` 序列末尾，next 不会落到它）
    const btns = e.currentTarget.closest('nav')?.querySelectorAll<HTMLButtonElement>('.ab-item');
    if (btns) Array.from(btns)[next]?.focus();
  };

  /** 标签条方向键：移动焦点并同步激活该面板（role=tablist 自动激活，与鼠标点击同语义） */
  const tabStripKeyDown = (
    e: ReactKeyboardEvent<HTMLButtonElement>,
    container: 'aux' | 'bottom',
    items: readonly UIPanelContribution[],
    index: number,
  ): void => {
    const next = nextRovingIndex(index, items.length, e.key);
    if (next === null) return;
    e.preventDefault();
    const tab = items[next];
    if (!tab) return;
    dispatch({ type: 'activate', container, key: tab.id });
    const tabs = e.currentTarget
      .closest('[role="tablist"]')
      ?.querySelectorAll<HTMLButtonElement>('[role="tab"]');
    if (tabs) Array.from(tabs)[next]?.focus();
  };

  const activityBar = (
    <nav
      className={`activitybar ${dropTarget === 'sidebar' ? 'drop-target' : ''}`}
      aria-label="活动栏"
      // 右键面根（1023 覆盖面批 · WP4.1）：图标按钮自带 data-view-key，菜单据此认「点的是哪个视图」
      data-context-surface="activity-bar"
      {...dropProps('sidebar')}
    >
      {abHighFreq.map((v, i) => (
        <button
          key={v.key}
          className={`ab-item ${layout.sidebar.visible && v.key === layout.sidebar.active ? 'active' : ''}`}
          title={v.title}
          data-view-key={v.key}
          draggable
          tabIndex={v.key === abTabKey ? 0 : -1}
          onKeyDown={(e) => activityKeyDown(e, i)}
          onDragStart={(e) => startPanelDrag(e, v.panels.map((p) => p.id))}
          onDragEnd={dragEnd}
          onClick={() =>
            dispatch(
              v.key === layout.sidebar.active
                ? { type: 'toggle', container: 'sidebar' }
                : { type: 'activate', container: 'sidebar', key: v.key },
            )
          }
        >
          <Icon name={v.icon ?? v.title.slice(0, 1)} size={22} />
        </button>
      ))}
      <span className="ab-spacer" />
      {abLowFreq.map((v, i) => (
        <button
          key={v.key}
          className={`ab-item ${layout.sidebar.visible && v.key === layout.sidebar.active ? 'active' : ''}`}
          title={v.title}
          data-view-key={v.key}
          draggable
          tabIndex={v.key === abTabKey ? 0 : -1}
          onKeyDown={(e) => activityKeyDown(e, abHighFreq.length + i)}
          onDragStart={(e) => startPanelDrag(e, v.panels.map((p) => p.id))}
          onDragEnd={dragEnd}
          onClick={() =>
            dispatch(
              v.key === layout.sidebar.active
                ? { type: 'toggle', container: 'sidebar' }
                : { type: 'activate', container: 'sidebar', key: v.key },
            )
          }
        >
          <Icon name={v.icon ?? v.title.slice(0, 1)} size={22} />
        </button>
      ))}
      {/* 容器开关组（VIS-10 · D-1）：这三枚原来挤在工具条右端，与上面的视图项互相抢答。
          现在"开关哪个容器"住在这一列的下缘——视图项管"看哪一本"，这组管"这本书摆在
          哪儿、开不开"，两件事各在其位。主侧栏的开关就是上面那组视图项本身（点已激活
          的那一枚即收起），故这里只补底部区与副侧栏两枚；命令与快捷键一条不动。 */}
      <div className="ab-containers" role="group" aria-label="容器开关">
        <button
          className={`ab-item ab-container ${layout.bottom.visible ? 'active' : ''}`}
          title="底部面板 (Ctrl+J)"
          aria-pressed={layout.bottom.visible}
          onClick={() => dispatch({ type: 'toggle', container: 'bottom' })}
        >
          <Icon name="layout-panel-bottom" size={20} />
        </button>
        <button
          className={`ab-item ab-container ${layout.aux.visible ? 'active' : ''}`}
          title="副侧栏 (Ctrl+Alt+B)"
          aria-pressed={layout.aux.visible}
          onClick={() => dispatch({ type: 'toggle', container: 'aux' })}
        >
          <Icon name="layout-sidebar-right" size={20} />
        </button>
      </div>
      <button
        type="button"
        className="ab-item"
        title="设置"
        aria-label="设置"
        onClick={() => { setSettingsSection('general'); setSettingsOpen(true); }}
      >
        <Icon name="settings" size={22} />
      </button>
    </nav>
  );

  /*
   * 视图切换的交叉淡入（B2）：`key={activeView.key}` 让"换视图"= 换节点，于是
   * `motion-layout.css` 里挂在 `.sidebar-views` 上的 120ms 淡入 + 4px 上移自然重播——
   * 不用 Transition Group、不用手写 presence。反过来同视图内换面板（多面板折叠等）
   * 不动 key，不会跟着抖一下。
   */
  const sidebarView = activeView && activeView.panels.length > 1 ? (
    /* 多面板视图：弹性分栏（默认等分；把手上下拉伸；折叠的头只占标题行） */
    <div key={activeView.key} ref={splitRef} className="sidebar-views split">
      {activeView.panels.map((p, i) => {
        const isCollapsed = collapsed[p.id] === true;
        const weights = splitWeights[activeView.key] ?? activeView.panels.map(() => 1);
        const nextPanel = activeView.panels[i + 1];
        const showSplitter =
          !isCollapsed && nextPanel !== undefined && collapsed[nextPanel.id] !== true;
        return (
          <Fragment key={p.id}>
            <section
              className="sidebar-section"
              ref={(node) => {
                // 分栏拖拽要往这两节写内联 flex-grow（PS-6）；折叠节没把手，登记了也不碍事
                if (node) sectionElsRef.current.set(p.id, node);
                else sectionElsRef.current.delete(p.id);
              }}
              style={isCollapsed ? undefined : { flexGrow: weights[i] ?? 1, flexBasis: 0 }}
            >
              {/* 分区头拆成「整行 + 折叠钮 + 动作钮」三段（壳层打磨批）：
                  整行仍是拖拽/右键的作用者（data-context-surface 不动），折叠与浮动各是
                  独立按钮——嵌套 <button> 不合法，也让 hover 才现形的动作钮有自己的焦点位。 */}
              <div
                className="sidebar-section-head"
                title={p.title}
                // 右键面根（WP3.7 分区头）：data-panel-id 让菜单知道「是哪一节」；
                // 「折叠 / 展开」的文案由宿主按会话折叠态给（状态真源仍在 React 这边）
                data-context-surface="panel-section-header"
                data-panel-id={p.id}
                draggable
                onDragStart={(e) => startPanelDrag(e, [p.id])}
                onDragEnd={dragEnd}
              >
                <button
                  type="button"
                  className="sidebar-section-toggle"
                  aria-expanded={!isCollapsed}
                  aria-label={`${isCollapsed ? '展开' : '折叠'} ${p.title}`}
                  onClick={() => toggleCollapse(p.id)}
                >
                  {/* 永远画 chevron-right，展开态交给 CSS 旋 90°（100–140ms 的连续动作，
                      比在 chevron-right / chevron-down 之间硬换图标更耐看） */}
                  <span className="caret">
                    <Icon name="chevron-right" size={12} />
                  </span>
                  <span className="sidebar-section-title">{p.title}</span>
                </button>
                {isCollapsed ? null : (
                  <button
                    type="button"
                    className="sidebar-section-action"
                    title="浮动为独立窗口"
                    aria-label={`浮动 ${p.title}`}
                    onClick={() => floatPanel(p.id)}
                  >
                    <Icon name="popout" size={14} />
                  </button>
                )}
              </div>
              {isCollapsed ? null : (
                <PanelBody contribution={p} uiPrefs={uiPrefs} hostVersion={panelHostVersions?.[p.id]} />
              )}
            </section>
            {showSplitter ? (
              <div
                className="resizer resizer-y section-splitter"
                role="separator"
                aria-orientation="horizontal"
                aria-label={`调整 ${p.title} 高度`}
                onPointerDown={(e) => startSectionDrag(e, activeView, i)}
              />
            ) : null}
          </Fragment>
        );
      })}
    </div>
  ) : (
    <div key={activeView?.key ?? 'no-views'} className="sidebar-views">
      {activeView && activeView.panels[0] ? (
        <PanelBody
          contribution={activeView.panels[0]}
          uiPrefs={uiPrefs}
          hostVersion={panelHostVersions?.[activeView.panels[0].id]}
        />
      ) : null}
    </div>
  );

  /**
   * 容器标签条（aux / bottom 共用一条）。
   *
   * 底栏多传一格 `dock`（VIS-13 · D-2）：那一排从"互斥的标签页"变成**托盘**——
   * `aria-selected` 说的是"这颗此刻并排挂在 dock 里"（可以好几颗同时为真），
   * 点一下是**加进**展开集（`activate` 在底栏已改走 `bottomOpen`，不掉别颗），
   * 空白处**双击**＝折叠/展开整条面板体。aux 不传 ⇒ 逐字保持旧的单选语义。
   */
  const tabStrip = (
    container: 'aux' | 'bottom',
    items: readonly UIPanelContribution[],
    activeId: string | null,
    dock?: { openIds: readonly string[]; collapsed: boolean },
  ): ReactElement => (
    <div
      className="panel-tabs"
      role="tablist"
      // 右键面根（WP3.7 面板选项卡）：容器写在这里（aux/bottom 共用这一个函数），
      // 空白处右键按「当前激活的那颗面板」出菜单——与条尾的 ✕ / 浮动按钮同一个受作用者
      data-context-surface="panel-tabs"
      data-panel-tabs-container={container}
      data-active-panel={activeId ?? ''}
      {...(dock === undefined ? {} : { 'data-dock-collapsed': dock.collapsed ? 'true' : 'false' })}
      {...(dock === undefined
        ? {}
        : {
            title: '双击折叠 / 展开底栏',
            // 双击落在标签按钮或条尾按钮上不算"双击这一条"（那两下先按了按钮，语义归按钮）
            onDoubleClick: (e: ReactMouseEvent<HTMLElement>) => {
              if ((e.target as HTMLElement).closest('button')) return;
              dispatch({ type: 'bottomToggleCollapse' });
            },
          })}
    >
      {items.map((p, i) => (
        <button
          key={p.id}
          role="tab"
          aria-selected={dock !== undefined && dock.openIds.includes(p.id)}
          tabIndex={p.id === activeId ? 0 : -1}
          className={`panel-tab ${p.id === activeId ? 'active' : ''} ${
            dock !== undefined && dock.openIds.includes(p.id) ? 'in-dock' : ''
          }`}
          title={p.title}
          data-panel-id={p.id}
          draggable
          onKeyDown={(e) => tabStripKeyDown(e, container, items, i)}
          onDragStart={(e) => startPanelDrag(e, [p.id])}
          onDragEnd={dragEnd}
          onClick={() => dispatch({ type: 'activate', container, key: p.id })}
        >
          {p.title}
        </button>
      ))}
      <span className="spacer" />
      {/* 条尾这对「浮出 / 关闭」只属于**没有自己那条头**的容器（aux 的单面板体）。
          底栏 dock 每一格（`DockCell`）已经各带一对同名按钮，条尾再来一对就是上下两个
          一模一样的东西、按下去也走同一个 `floatPanel` / 同一个作用者（用户 1027 反馈 3：
          照实查过——不是"两条通路功能不同"，就是同一个动作被摆了两遍）。
          折叠态（面板体整块不挂载、没有格）才把这一对交回条尾，当唯一出口。 */}
      {dock === undefined || dock.collapsed ? (
        <>
          <button
            className="ghost small panel-float"
            title="浮动到大窗口"
            disabled={!activeId}
            onClick={() => { if (activeId) floatPanel(activeId); }}
          >
            <Icon name="popout" size={14} />
          </button>
          <button
            className="ghost small panel-close"
            title="关闭面板"
            onClick={() => dispatch({ type: 'toggle', container })}
          >
            <Icon name="close" size={14} />
          </button>
        </>
      ) : null}
    </div>
  );

  /**
   * 「更多」菜单的项表（WS-07：项目切换入口）——纯函数 `projectMenuItemsOf` 产出，
   * 这里只按宿主能力开关传参。文案 / 最近项目剔当前根 / 8 条上限 / 完整路径提示
   * 全在 `project-open-menu.ts`（node 侧直测），本文件不认识这些判据。
   */
  const projectMenuItems: ContextMenuItem[] = useMemo(
    () =>
      projectMenuItemsOf({
        recent: recentProjects ?? [],
        currentRootDir: commandCtx.project?.rootDir ?? null,
        canOpenFolder: onOpenProjectFolder !== undefined,
        canOpenRecent: onOpenProject !== undefined,
        canClose: onCloseProject !== undefined,
      }),
    [recentProjects, commandCtx.project?.rootDir, onOpenProjectFolder, onOpenProject, onCloseProject],
  );

  /** 项目菜单选中分发：最近项目项把目录从 id 里还原出来交给宿主（换根流程全在宿主） */
  const selectProjectMenuItem = useCallback(
    (id: string) => {
      setProjectMenuAt(null);
      if (id === PROJECT_OPEN_FOLDER_MENU_ID) {
        onOpenProjectFolder?.();
        return;
      }
      const dir = projectDirFromMenuId(id);
      if (dir !== null) {
        onOpenProject?.(dir);
        return;
      }
      if (id === 'project.close') onCloseProject?.();
    },
    [onOpenProjectFolder, onOpenProject, onCloseProject],
  );

  /**
   * 身份带插槽（VIS-10 · D-1）：真壳里标题栏在 App 根部先挂好，工具条 portal 进它那段
   * 插槽 ⇒ 36(标题栏)+36(工具条)+37(标签条) 收成 40(身份带)+37(标签条) 两条。
   * 浏览器 dev / node 测试里 `WindowChrome` 返回 `null`、没有插槽 ⇒ 工具条留在原位，
   * 少的是那条本来就不存在的标题栏与三枚窗控，**一项功能都不丢**。
   */
  const identityBand = useIdentityBandSlot();
  /** 占用登记：让标题栏知道"带里已经有人报过项目名了"，它自己那串就只留产品名 */
  useEffect(() => {
    if (identityBand === null) return;
    setIdentityBandFilled(true);
    return () => setIdentityBandFilled(false);
  }, [identityBand]);

  const toolbar = (
    <header className="toolbar" data-context-surface="toolbar">
      <div className="toolbar-left">
        {/* 项目位显示**目录名**而不是适配器 id（视觉批十六）：适配器 id 是机器名，
            作者认不出自己打开的是哪一份；完整路径仍进悬停。取不出目录名才退回 adapterId。 */}
        {commandCtx.project ? (
          <span className="tb-project" title={commandCtx.project.rootDir}>
            {projectDirName(commandCtx.project.rootDir) ?? commandCtx.project.adapterId}
          </span>
        ) : null}
        {projectMenuItems.length > 0 ? (
          // 破坏性动作收拢进项目名旁的「更多」菜单（C-1a）：不再与视图开关混在一排；
          // 快捷键与命令行为不变，这里只是换了个入口。可访问名与 aria 态齐全。
          // WS-07 起这里也承载项目切换（打开另一个目录 / 最近项目），不再只是"关闭"。
          <button
            ref={projectMenuButtonRef}
            className="ghost small toolbar-btn tb-project-more"
            title="项目操作（切换 / 关闭项目）"
            aria-label="项目操作"
            aria-haspopup="menu"
            aria-expanded={projectMenuAt !== null}
            // 与命令面板的「打开最近项目…」同一条腿（锚点 = 这颗按钮的下沿）
            onClick={() => openProjectMenu()}
          >
            <Icon name="more-horizontal" size="sm" />
          </button>
        ) : null}
        {onReloadProject ? (
          <button className="ghost small toolbar-btn" title="重载项目" onClick={onReloadProject}>
            <Icon name="refresh" size={15} />
          </button>
        ) : null}
        {visibleToolbarItems.map((t) => {
          const cmd = registry.find((c) => c.id === t.command);
          let enabled = false;
          if (cmd) {
            enabled = true;
            if (cmd.when) {
              try {
                enabled = cmd.when(commandCtx);
              } catch {
                enabled = false;
              }
            }
          }
          return (
            <button
              key={t.id}
              className="ghost small toolbar-btn"
              title={t.title}
              // 右键面根（WP4.2 工具条）：「复制命令标题 / 命令 ID」只对挂了命令的贡献按钮成立
              data-toolbar-command={t.command}
              data-toolbar-title={t.title}
              disabled={!enabled}
              onClick={() => runToolbarCommand(t.command)}
            >
              {t.icon ? <Icon name={t.icon} size={14} /> : null}
              {t.title}
            </button>
          );
        })}
      </div>
      {/* 视图开关（旧 `.toolbar-right` 三枚）从身份带上摘掉（VIS-10 · D-1）：
          切换主侧栏 / 底部区 / 副侧栏与活动栏入口是同一件事，一排三个"开关灯"的图标
          挤在项目身份旁边只会把带子读成第二根工具条。命令 `layout.toggleSidebar` /
          `layout.toggleBottom` / `layout.toggleAux` 与 Ctrl+B / Ctrl+J / Ctrl+Alt+B
          一条不动，鼠标入口整体搬到活动栏下缘那组容器开关（见 `activityBar`）。 */}
      {projectMenuAt !== null && projectMenuItems.length > 0 ? (
        <ContextMenu
          x={projectMenuAt.x}
          y={projectMenuAt.y}
          items={projectMenuItems}
          ariaLabel="项目操作"
          onSelect={selectProjectMenuItem}
          onDismiss={() => setProjectMenuAt(null)}
        />
      ) : null}
    </header>
  );

  /**
   * 状态栏那颗可写胶囊（2026-10-14 去重 + 区域化）。
   *
   * 依据是**当前打开文件落在哪一区**，判定走 `file-area.ts`——与编辑器的只读分野同一把尺子，
   * 不在这里另写一份（工具条上那颗同色胶囊已删，两处并排等于互相抢答；它原本独载的
   * 解释性文字也一并迁到这里，别丢信息）。
   * 区域答不出（没打开文件 / 区域外的非 ERB）才回落到项目级 `writable`。
   */
  // PS-6：memo 在 kernel + activeFile 上——`fileWritableArea` 每次调用都要
  // `workspaceProjectDirsOf(kernel)`（内核那侧现拼一份目录数组），路径没换答案就不会换，
  // 不该跟着壳层的每一次重渲重算一遍。
  const writableArea = useMemo(() => fileWritableArea(kernel, activeFile ?? null), [kernel, activeFile]);
  /**
   * 这份文件此刻能不能落盘（2026-11-03 用户反馈批）：与保存闸同一份事实——
   * `kernel.io.isWritable`（批准记录） ∧ 宿主写域没挡它。旧胶囊只看区域，
   * 口上区一律染只读：批准覆盖到的文件在批准后仍是「只读」，作者读作"允许写入没生效"。
   */
  const fileWritable = useMemo(() => {
    if (!activeFile) return null;
    if (saveBlockedByHostWriteDomain(activeFile)) return false;
    return kernel.io.isWritable(activeFile);
    // EDW-P0-AUTH：授权成功只翻 `writable` 这格 state，活动文件与 kernel 都没变
  }, [kernel, activeFile, writable]);
  const writableFacts = { projectWritable: writable, fileWritable };
  const writablePill = writablePillTone(writableArea, writableFacts);
  // 文案住在 `file-area.ts`（KW16 标签色轨批）：标签的悬停说明问的是同一件事，
  // 句子必须在两处只有一份——这里只负责把它挂到 `title` 上，屏上那三个字一个字没动。
  const pillTitle = writablePillTitle(writableArea, writableFacts);
  /**
   * 只读胶囊的点击（授权入口）：项目已批准、但这份文件不在任何批准目录之下时，
   * 再弹一次批准框也救不了它——旧行为就是让作者在这里空转（点→批→仍只读）。
   * 这一格改成把原因说出来（铁律 4：按钮按下去必须有话说，且不能说假话）；
   * 其余情况照旧走项目级重授权。
   */
  const onWritablePillClick = (): void => {
    if (fileWritable === false && writable) {
      notify({ kind: 'info', message: WRITABLE_HINTS.fileOutOfScope });
      return;
    }
    onReauth();
  };

  /**
   * 状态栏**次组**（项目级约定计数 `.sb-diag`）的展开态（视觉批十一 R5 · 密度分主次）。
   *
   * 真壳读数：左簇并排两串三档计数（项目 ⚠2843 / 已打开 ⚠647），六个数字挨在一起，
   * 反而读不出"谁数的是什么"。口径：`.sb-problems`（作者此刻要对的那一本）常驻原样，
   * 项目级常态账静息只留「项目」标签 + 在途状态词，三档数字由这颗 ▸ 点开（贴在它前面）。
   * 收起是**视觉隐藏**（clip 配方在 `shell-notices.css`），DOM 里逐档都在 ⇒ 读屏念得完、
   * 那一格的右键复制也还在；`error > 0 / 这轮失败`那两格由插件上内联色 ⇒ 永不收起。
   * 会话级、不进布局持久化：这是一次"看一眼"，不是要记住的偏好。
   */
  const [secondaryCountsOpen, setSecondaryCountsOpen] = useState(false);
  const hasSecondaryCounts = statusbarItems.some((s) => (s.align ?? 'right') === 'left');

  /**
   * 索引进度轨的**分母**（VIS-23 · D-5）：壳层今天拿不到"扫描总数"——`stats.indexing` 只是
   * 一个由宿主上抛的布尔，条目数是边扫边长出来的。所以百分比只认真读数：上一次索引完成时
   * 的文件数基线（按项目根目录键控，换项目即作废）。首建没有基线 ⇒ 宁可不给百分比，
   * 只让轨做不定态扫掠，绝不编一个假分数（铁律 4：不许静默，也不许假响）。
   */
  const indexBaselineRef = useRef<{ root: string; count: number } | null>(null);
  const indexRootKey = commandCtx.project?.rootDir ?? '';
  useEffect(() => {
    if (!commandCtx.project) {
      indexBaselineRef.current = null;
      return;
    }
    if (stats.indexing || stats.indexError !== null) return;
    indexBaselineRef.current = { root: indexRootKey, count: stats.fileCount };
  }, [commandCtx.project, stats.indexing, stats.indexError, stats.fileCount, indexRootKey]);
  const indexBaseline = indexBaselineRef.current;
  const indexPct =
    stats.indexing && indexBaseline !== null && indexBaseline.root === indexRootKey && indexBaseline.count > 0
      ? Math.min(100, Math.round((stats.fileCount / indexBaseline.count) * 100))
      : null;
  /** 轨的填充长度走 CSS 自定义属性（不定态由 CSS 接管，不读这个值） */
  // 进度系数（0..1）经 CSS 变量递给样式表：填充条用 `transform: scaleX()` 而不是
  // `width`（P2-12——width 过渡每帧重排状态栏，连带整条 shell 的布局）
  const indexFillStyle = {
    '--sb-idx-fill': String((indexPct ?? (stats.indexing ? 0 : 100)) / 100),
  } as CSSProperties;

  const statusbar = (
    <footer
      className={`statusbar ${layout.zen ? 'zen' : ''}`}
      data-context-surface="status-bar"
      data-sb-secondary={secondaryCountsOpen ? 'open' : 'collapsed'}
    >
      <div className="sb-left">
        {writablePill === 'ok' ? (
          <span className="sb-writable ok" data-status-cell="" title={pillTitle}>
            可写
          </span>
        ) : (
          // 只读态加锁形图标（C-1a）：琥珀色 + 文字之外再多一档形状线索；命中区 ≥24px 由 CSS 保证
          <button className="sb-writable ro" data-status-cell="" title={pillTitle} onClick={onWritablePillClick}>
            <LockIcon /> 只读
          </button>
        )}
        <WorkspaceContextLabels
          project={commandCtx.project}
          sessionRoot={sessionRoot}
          activeFile={activeFile}
        />
        {/* 次组（项目级约定计数）的展开/收起：紧贴它管的那一串，读作「▸ 项目 …」 */}
        {hasSecondaryCounts ? (
          <button
            type="button"
            className="ghost small shell-sb-toggle"
            aria-expanded={secondaryCountsOpen}
            aria-label={secondaryCountsOpen ? '收起项目级约定计数' : '展开项目级约定计数'}
            title={
              secondaryCountsOpen
                ? '收起项目级约定计数（同排右边那三档是已打开文件的波浪线，两本数口径不同）'
                : '展开项目级约定计数（含未打开文件与整项目结论 ≠ 波浪线计数）；静息只留标签，读数一条不丢'
            }
            onClick={() => setSecondaryCountsOpen((v) => !v)}
          >
            <Icon name={secondaryCountsOpen ? 'chevron-down' : 'chevron-right'} size={12} />
          </button>
        ) : null}
        {statusbarItems
          .filter((s) => (s.align ?? 'right') === 'left')
          .map((s) => (
            <StatusbarItem key={s.id} contribution={s} />
          ))}
        {/* 问题计数小件（HK-4 · UI-6）：与约定校验的 `.sb-diag` 相邻；点击打开问题面板 */}
        <ProblemsStatusItem onClick={() => dispatch({ type: 'activate', container: 'bottom', key: 'kojo.problems' })} />
        {!layout.zen && (
          // 索引读数（VIS-23 · D-5）：纯文本升成"2px 进度轨 + 文字档"。
          // 轨是三态形状编码（in = 在途扫掠 / ok = 完成铺满 / err = 断口），文字仍是元信息档
          // （dim、不叠边框）——只加形状，不抢严重度色：口径与旁边约定/问题计数的
          // "常态不喊狼"一致（那是刻意的降级，见 2026-10-20 复核注释），故失败也只把轨染红，
          // 常驻文案照旧四个字 + 悬停看原因。
          <IndexStatusCell
            hasGameContext={commandCtx.project !== null}
            stats={stats}
            indexPct={indexPct}
            indexFillStyle={indexFillStyle}
          />
        )}
      </div>
      <div className="sb-right">
        {/* 方言格（LAU-D1b）：**项目绑定成功的那一格**——当前方言 id / `未绑定` 原样上屏，
            作者不必猜这次的语言服务吃的是哪套事实。 */}
        <DialectStatusCell project={commandCtx.project} />
        {statusbarItems
          .filter((s) => (s.align ?? 'right') === 'right')
          .map((s) => (
            <StatusbarItem key={s.id} contribution={s} />
          ))}
        {/* PS-6：这三格读的是壳层状态 store（见 `setShellEditorStatus`），
            光标移动只重渲这一枚小叶子，不再掀整壳。没读数 ⇒ 不画（旧口径一致）。 */}
        <EditorStatusReadout
          onSwitchEol={onSwitchEol}
          activeFile={activeFile ?? null}
          dirty={dirty}
          encodingActions={statusEncodingActions}
          onError={(message) => notify({ kind: 'error', message })}
        />
        {/* 脏读数（VIS-24 · D-6 收三处为一处）：主信号（当前文件有没有改）归标签条那颗点，
            这一格只答"整个窗口还欠几份没落盘"，并且**可点**——按下去就是全部保存。
            零份时不喊狼：只留文字档（只读态说「未修改」，其余「已保存」），与旁边
            约定/问题计数的常态 dim 同一档注意力预算。
            只读态下「已保存」是误导——这份文件根本走不了保存，所以没改动时如实说「未修改」。 */}
        {dirtyCount > 0 ? (
          <button
            type="button"
            className="sb-dirty on"
            data-status-cell=""
            title={`有 ${dirtyCount} 个文件未保存，点击全部保存`}
            onClick={() => runToolbarCommand('workbench.saveAll')}
          >
            未保存 {dirtyCount} 个文件
          </button>
        ) : (
          <span className="sb-dirty" data-status-cell="" title={writablePill === 'ro' ? '当前文件只读，没有改动' : '已保存'}>
            {writablePill === 'ro' ? '未修改' : '已保存'}
          </span>
        )}
      </div>
    </footer>
  );

  /* ------------------------------ 浮层（picker + overlay） ------------------------------ */

  const overlayContribution = activeOverlay
    ? (overlayItems.find((o) => o.id === activeOverlay.id) ?? null)
    : null;
  /** 正在退场的那一份（关掉后 200ms 内仍在 DOM 里，挂 `.ov-exiting` 播 `overlay-out`） */
  const exitingOverlay =
    exitingOverlayId === null ? null : (overlayItems.find((o) => o.id === exitingOverlayId) ?? null);
  const shownOverlay = overlayContribution ?? exitingOverlay;
  const overlays = (
    <>
      {paletteOpen ? (
        <CommandPalette commands={registry} commandCtx={commandCtx} onClose={() => setPaletteOpen(false)} />
      ) : null}
      {quickOpen && quickOpenFiles && onOpenFile ? (
        <QuickOpen
          files={quickOpenFiles}
          {...(quickOpenRecent !== undefined ? { recent: quickOpenRecent } : {})}
          commands={registry}
          commandCtx={commandCtx}
          activeFileSymbols={activeFileSymbols ?? NO_ACTIVE_FILE_SYMBOLS}
          activeFile={activeFile ?? null}
          onOpenFile={onOpenFile}
          onReveal={revealLine}
          onClose={() => setQuickOpen(false)}
        />
      ) : null}
      {symbolsOpen ? (
        <WorkspaceSymbols
          fetchSymbols={fetchWorkspaceSymbols}
          notice={workspaceSymbolNoticeFor}
          onPickSymbol={revealWorkspaceSymbol}
          onClose={() => setSymbolsOpen(false)}
        />
      ) : null}
      {searchEverywhereOpen ? (
        <SearchEverywhere
          commands={registry}
          commandCtx={commandCtx}
          files={quickOpenFiles ?? []}
          {...(quickOpenRecent !== undefined ? { recent: quickOpenRecent } : {})}
          fetchSymbols={fetchWorkspaceSymbols}
          onOpenFile={(path) => {
            if (onOpenFile) onOpenFile(path);
          }}
          onPickSymbol={revealWorkspaceSymbol}
          onFullTextSearch={handOffFullTextSearch}
          onClose={() => setSearchEverywhereOpen(false)}
        />
      ) : null}
      {shownOverlay ? (
        <div
          className={`overlay-backdrop${overlayContribution === null ? ' ov-closing' : ''}`}
          aria-hidden={overlayContribution === null ? true : undefined}
          onMouseDown={(e) => {
            // 只认左键：右键要弹浮层自己的菜单，不能先把浮层关掉
            // ——关掉之后根路由再收到 contextmenu，面已经不在场了
            if (!isPrimaryButton(e) || overlayContribution === null) return;
            dismissOverlay();
          }}
        >
          <div
            className={`overlay-host${overlayContribution?.size === 'wide' ? ' overlay-host-wide' : ''}${
              overlayContribution === null ? ` ${OVERLAY_EXIT_CLASS}` : ''
            }`}
            role="dialog"
            aria-modal="true"
            onMouseDown={(e) => e.stopPropagation()}
          >
            {/* 浮层与面板同一条偏好通道（`UiPrefs`）：2.0 新建向导是 `ui.overlay` 贡献，
                它要知道宿主这侧 2.0 面开没开、扩展名是哪个（K2-EDITOR-OPEN-PATHS）。 */}
            <PanelBody contribution={shownOverlay} uiPrefs={uiPrefs} />
          </div>
        </div>
      ) : null}
      {settingsPresence.mounted ? (
        <SettingsPanel
          exiting={settingsPresence.exiting}
          onClose={() => setSettingsOpen(false)}
          onOpenDevNote={onOpenDevNote}
          initialSection={settingsSection}
          commands={registry}
          workspaceRoots={workspaceRoots}
          onRevokeWorkspaceRoot={revokeWorkspaceRoot}
          onSetWorkspaceDefaultRoot={setWorkspaceDefaultRoot}
          onChooseWorkspaceLocation={chooseWorkspaceLocation}
          zen={layout.zen}
          zenLimitWidth={layout.zenLimitWidth}
          dispatch={dispatch}
          onResetLayout={doReset}
          themePref={themePref}
          motionPref={motionPref}
          commitMotionPref={commitMotionPref}
          panelVirtualize={panelVirtualize}
          glassTransparency={glassTransparency}
          sealed={sealed}
          nameColorOn={nameColorOn}
          fontSize={fontSize}
          fontZoom={fontZoom}
          quickSuggestionsOn={quickSuggestionsOn}
          commitQuickSuggestions={commitQuickSuggestions}
          wordSuggestionsOn={wordSuggestionsOn}
          commitWordSuggestions={commitWordSuggestions}
          suggestDelay={suggestDelay}
          commitSuggestDelay={commitSuggestDelay}
          inlineCompletionOn={inlineCompletionOn}
          commitInlineCompletion={commitInlineCompletion}
          inlineMinShowDelay={inlineMinShowDelay}
          commitInlineMinShowDelay={commitInlineMinShowDelay}
          inlineMaxCandidates={inlineMaxCandidates}
          commitInlineMaxCandidates={commitInlineMaxCandidates}
          sugarViewOn={sugarViewOn}
          applySugarViewPref={applySugarViewPref}
          formatOnSave={formatOnSave}
          commitFormatOnSave={commitFormatOnSave}
          codeLensOn={codeLensOn}
          commitCodeLens={commitCodeLens}
          autosaveMode={autosaveMode}
          directMode={directMode}
          marketSource={marketSource}
          marketEndpointDraft={marketEndpointDraft}
          setMarketEndpointDraft={setMarketEndpointDraft}
          saveMarketEndpoint={saveMarketEndpoint}
          resetMarketEndpoint={resetMarketEndpoint}
          appVersion={appVersion}
          updatePhase={updatePhase}
          updateStatusLine={updateStatusLine}
          runUpdateCheck={runUpdateCheck}
          installUpdate={installUpdate}
          openUpdateDialog={update.openDialog}
          onRestart={appRelaunch}
        />
      ) : null}
      {/* 更新的两层呈现（用户反馈第 1 条 · UI 打磨批）：
          右下卡 = 普通更新的第一落点，也是「后台下载」期间唯一的屏上进度；
          详情模态 = 作者点「查看」或破坏性更新才出现。都放在最后 ⇒ 与设置/向导同 z 时压在最上面；
          zen 与常规形态共用这一份 overlays，两种形态都看得见。 */}
      {update.notice !== null ? (
        <UpdateNoticeCard
          state={update.notice}
          onOpen={update.openDialog}
          onDismiss={update.dismissNotice}
          onInstall={update.install}
        />
      ) : null}
      {update.dialog !== null ? (
        <UpdateDialog
          phase={update.dialog}
          onClose={update.closeDialog}
          onInstall={installUpdate}
          forced={update.forced}
          onRestart={appRelaunch}
        />
      ) : null}
    </>
  );

  /* ------------------------------ 全禅形态 ------------------------------ */

  if (layout.zen) {
    return (
      <div className={`shell zen${shellEnter ? ' mtn-shell-in' : ''}`}>
        <div className="zen-editor">
          <div className={`zen-editor-inner ${layout.zenLimitWidth ? '' : 'no-limit'}`}>{children}</div>
        </div>
        {statusbar}
        {overlays}
      </div>
    );
  }

  /* ------------------------------ 常规形态 ------------------------------ */

  return (
    <div className={`shell${shellEnter ? ' mtn-shell-in' : ''}`}>
      {identityBand !== null ? createPortal(toolbar, identityBand) : toolbar}
      <div className="shell-main">
        {activityBar}
        {sidebarPresence.mounted && activeView ? (
          <>
            <aside
              className={`sidebar ${dropTarget === 'sidebar' ? 'drop-target' : ''}${
                sidebarPresence.closing ? ' mtn-closing' : ''
              }${sidebarPresence.entering ? ' mtn-enter' : ''}`}
              ref={(node) => {
                shellElsRef.current.sidebar = node;
              }}
              // 收起那一档写 0（而不是保持原尺寸）：`transition: width` 才有终点可插值，
              // 到了 0 再等 presence 把节点摘掉。展开时本行就是常规尺寸。
              style={{ width: sidebarOpen ? layout.sidebar.size : 0 }}
              // 收起那 120ms 里这块面已经"不在场"：不可聚焦、读屏也跳过去。
              // 用 `inert` 而不是只挂 `aria-hidden`——后者在"焦点还在里面"时会被 Chromium
              // 直接忽略并在控制台告警，正好是最需要它生效的那一刻（Ctrl+B 时焦点常在树里）。
              inert={!sidebarOpen}
              {...dropProps('sidebar')}
            >
              {sidebarView}
            </aside>
            {/* 把手跟着开合走：收起动画那 120ms 里不该还能拖动一条正在消失的缝 */}
            {sidebarOpen ? (
              <div
                className="resizer resizer-x"
                {...containerResizerProps('sidebar')}
                onPointerDown={(e) => startDrag(e, 'sidebar', true, 1)}
              />
            ) : null}
          </>
        ) : null}
        <main className="editor-area">{children}</main>
        {layout.aux.visible && activeAux ? (
          <>
            <div
              className="resizer resizer-x"
              {...containerResizerProps('aux')}
              onPointerDown={(e) => startDrag(e, 'aux', true, -1)}
            />
            <aside
              className={`aux ${dropTarget === 'aux' ? 'drop-target' : ''}`}
              ref={(node) => {
                shellElsRef.current.aux = node;
              }}
              style={{ width: layout.aux.size }}
              {...dropProps('aux')}
            >
              {tabStrip('aux', org.aux, layout.aux.active)}
              <div className="container-body">
                <PanelBody
                  contribution={activeAux}
                  uiPrefs={uiPrefs}
                  hostVersion={panelHostVersions?.[activeAux.id]}
                />
              </div>
            </aside>
          </>
        ) : null}
        {/* P1 修复：副侧栏关着时没有节点可落 ⇒ 拖拽期补一条占位落点。
            落在 flex 行里（不是绝对定位），位置与真正的副侧栏同一处，不遮状态栏。 */}
        {strips.aux ? (
          <aside
            className={`dock-drop-strip dock-drop-strip-aux ${dropTarget === 'aux' ? 'drop-target' : ''}`}
            aria-label="拖到副侧栏停靠"
            {...dropProps('aux')}
          >
            <span>拖到这里＝副侧栏</span>
          </aside>
        ) : null}
      </div>
      {strips.bottom ? (
        <section
          className={`dock-drop-strip dock-drop-strip-bottom ${dropTarget === 'bottom' ? 'drop-target' : ''}`}
          aria-label="拖到底部区停靠"
          {...dropProps('bottom')}
        >
          <span>拖到这里＝底部区</span>
        </section>
      ) : null}
      {/* 收口后的判据取 presence 那一侧：`activeBottom` 已含"底部区非空"（它就是
          `org.bottom` 的头一项），而 `bottomPresence.mounted` 比 `layout.bottom.visible`
          多覆盖收起动画那 200ms——节点得留在树上 `transition: height` 才有东西可插值。
          体感批 D-2 的 dock 读数在块内另算，与这根守卫无关。 */}
      {bottomPresence.mounted && activeBottom ? (
        <>
          {bottomOpen ? (
            <div
              className="resizer resizer-y"
              {...containerResizerProps('bottom')}
              onPointerDown={(e) => startDrag(e, 'bottom', false, -1)}
            />
          ) : null}
          <section
            className={`bottombar ${dropTarget === 'bottom' ? 'drop-target' : ''}${
              bottomPresence.closing ? ' mtn-closing' : ''
            }${bottomPresence.entering ? ' mtn-enter' : ''}`}
            ref={(node) => {
              shellElsRef.current.bottom = node;
            }}
            style={{ height: bottomOpen ? layout.bottom.size : 0 }}
            inert={!bottomOpen}
            {...dropProps('bottom')}
          >
            {tabStrip('bottom', org.bottom, layout.bottom.active, {
              openIds: dockIds,
              collapsed: layout.bottomCollapsed === true,
            })}
            {/* 折叠态（判据④）：面板体整块不挂载——不是 `display:none`，是那一整棵子树
                一次都不渲；再双击回来时面板体靠各自的订阅重建，不丢数据。 */}
            {layout.bottomCollapsed === true ? null : (
              <BottomDock
                cells={dockCells}
                activeId={activeBottom?.id ?? null}
                heights={layout.bottomHeights}
                uiPrefs={uiPrefs}
                hostVersions={panelHostVersions}
                registerEl={registerDockCellEl}
                onResizeStart={startDockCellDrag}
                onFloat={floatPanel}
                onClose={closeDockCell}
                // 拖拽停靠（P3 修复）：格头也能拖走这一颗（此前只有上方标签条能拖）
                onCellDragStart={startPanelDragOne}
                onCellDragEnd={dragEnd}
              />
            )}
          </section>
        </>
      ) : null}
      {statusbar}
      {floatingPanels.map((p) => {
        const f = layout.floating[p.id];
        if (!f) return null;
        return (
          <section
            key={p.id}
            ref={(node) => {
              const els = floatElsRef.current;
              if (node) els.set(p.id, node);
              else els.delete(p.id);
            }}
            className="floating-panel"
            style={{ left: f.x, top: f.y, width: f.w, height: f.h }}
            aria-label={p.title}
            // 右键面根（浮窗）：整个窗口（标题栏 + 内容区）都算，菜单认 data-floating-panel-id
            data-context-surface="floating-window"
            data-floating-panel-id={p.id}
          >
            <header className="floating-panel-head" onPointerDown={(e) => startFloatDrag(e, p.id)}>
              <Icon name={p.icon ?? 'preview'} size={14} />
              <span className="floating-panel-title">{p.title}</span>
              <span className="spacer" />
              {/* 拖拽停靠（P2 修复）：浮窗此前只能被搬来搬去、回不去容器。
                  抓手是 <button>：`startFloatDrag` 对 button 提前返回 ⇒ 在它身上按下
                  不会抢走指针、原生 dragstart 不被窗口拖拽的 preventDefault 打断。 */}
              <button
                className="ghost small floating-panel-grip"
                title="拖到侧栏 / 副侧栏 / 底部区停靠"
                aria-label={`拖拽 ${p.title} 停靠到容器`}
                draggable
                onDragStart={(e) => startPanelDragOne(e, p.id)}
                onDragEnd={dragEnd}
              >
                <Icon name="layout-panel-bottom" size={14} />
              </button>
              <button
                className="ghost small floating-panel-action"
                title="关闭浮窗（回到侧栏）"
                onClick={() => dispatch({ type: 'dock', id: p.id })}
              >
                <Icon name="close" size={14} />
              </button>
            </header>
            <div className="floating-panel-body">
              <PanelBody
                contribution={p}
                floating
                uiPrefs={uiPrefs}
                hostVersion={panelHostVersions?.[p.id]}
              />
            </div>
            {/* 四角 + 四边缩放把手：默认隐形，hover / 聚焦时显形；光标方向由 fp-<dir> 类给 */}
            {RESIZE_HANDLES.map((dir) => (
              <div
                key={dir}
                className={`floating-panel-resize fp-${dir}`}
                role="button"
                tabIndex={0}
                title="拖拽调整大小"
                aria-label="调整浮窗大小"
                onPointerDown={(e) => startFloatResize(e, p.id, dir)}
                onKeyDown={(e) => resizeKeyDown(e, p.id, dir)}
              />
            ))}
          </section>
        );
      })}
      {overlays}
    </div>
  );
}
