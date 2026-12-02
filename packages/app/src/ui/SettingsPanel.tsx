import { lazy, Suspense, useRef, useState, useEffect, useMemo, type KeyboardEvent as ReactKeyboardEvent, type MouseEvent as ReactMouseEvent, type ReactElement } from 'react';
import { useSyncExternalStore } from 'react';
import { MARKET_DEFAULT_INDEX_URL } from '@kojo/plugin-api';
import type { LayoutAction } from './layout';
import { setSealed } from './sealed';
import { setDirectMode } from './direct-mode';
import { loadRestoreLastSession, setRestoreLastSession } from './restore-session-pref';
import { setPanelVirtualize } from './panel-prefs';
import { setNameColorPref } from './semantic-color-pref';
import { setTreeSitterPref, useTreeSitterPref } from './tree-sitter-pref';
// 双击 Shift 呼出全局搜索（2026-10-28 体验对等批）：开关真源在 localStorage（照 tree-sitter 先例，本行自订阅）
import { setDoubleShiftPref, useDoubleShiftPref } from './search-everywhere-pref';
import { SUGGEST_DELAY_MAX, SUGGEST_DELAY_MIN, SUGGEST_DELAY_STEP } from './suggest-pref';
// 幽灵文本三格的区间常量（IC 批 A 车道）：真源与夹取都在 `inline-completion-pref.ts`，本页只排版
import {
  INLINE_MAX_CANDIDATES_MAX,
  INLINE_MAX_CANDIDATES_MIN,
  INLINE_MAX_CANDIDATES_STEP,
  INLINE_MIN_SHOW_DELAY_MAX,
  INLINE_MIN_SHOW_DELAY_MIN,
  INLINE_MIN_SHOW_DELAY_STEP,
} from './inline-completion-pref';
import { AUTOSAVE_IDLE_MS, autosaveFiresOn, setAutosavePref, withAutosaveFlag, type AutosaveMode } from './autosave-pref';
import {
  FONT_SIZE_DEFAULT,
  FONT_SIZE_MAX,
  FONT_SIZE_MIN,
  FONT_ZOOM_DEFAULT,
  resetFontZoomPref,
  stepFontSizePref,
} from './font-size-pref';
import type { MotionPref } from './motion-pref';
import {
  GLASS_TRANSPARENCY_DEFAULT,
  GLASS_TRANSPARENCY_MAX,
  GLASS_TRANSPARENCY_MIN,
  GLASS_TRANSPARENCY_STEP,
  stepGlassTransparencyPref,
} from './glass-pref';
import { THEME_IDS, setFollowSystem, setThemeChoice, useThemeChoice, useThemePref, type ThemePref } from './theme-pref';
import {
  loadEffectiveLayoutPref,
  loadLayoutPref,
  saveColumnSelectionPref,
  saveMultiCursorModifierPref,
  saveWordWrapPref,
  subscribeEffectiveLayoutPref,
  subscribeLayoutPref,
  type MultiCursorModifierPref,
  type WordWrapPref,
} from './layout-pref';
import { useFindSeedPref, saveFindSeedPref, type FindSeedPref } from './find-pref'; // FIND-STATE-PERSIST-B
// 可选面板的显隐（用户 2026-10-27 反馈 5）：真源在 panel-visibility 的 localStorage，
// 本页只排版；开关一翻活动栏立即增删那一枚，不需要重启。
import { setPanelVisible, usePanelVisibility } from './panel-visibility';
import {
  hintClassFor,
  isDraftNoop,
  sourceRowUi,
  type MarketSourceView,
} from './market-source';
import { isUpdateBusy, formatUpdateDate, type UpdatePhase, type UpdateStatusTone } from './update-check';
import {
  clearUpdateDismissal,
  isUpdateDismissalActive,
  UPDATE_DISMISS_HINT,
  UPDATE_NOTICE_QUIET_DAYS,
  useUpdateDismissal,
} from './update-dismiss-pref';
// 上次检查读数（UPD-D）：会话级真源自带 hook，设置页自订阅；ShellLayout 只管往里记
import { formatUpdateLastCheck, useLastUpdateCheck } from './update-last-check';
import { UpdateProgress } from './UpdateProgress';
import { isTauri } from '../bridge/invoke';
import { Icon, type IconName } from './icons';
import { Switch } from './Switch';
import { nextRovingIndex } from './shell-keys';
import { KeybindingsPage } from './KeybindingsPage';
import type { CommandEntry } from './commands';
import avatarUrl from '../assets/developer-avatar-128.png';
import { CONTACT_EMAIL, CONTACT_MAILTO } from './contact';
import { loadFormatRulesPref, saveFormatRulesPref, type FormatRules } from './format-pref';
import {
  SETTINGS_SEARCH_INDEX,
  searchSettings,
  settingsEntryModified,
  settingsModifiedCount,
  type SettingsSearchEntry,
} from './settings-search';
import {
  EDITOR_DISPLAY_PREF_DEFAULT,
  LINE_HEIGHT_PRESETS,
  modifiedEditorDisplayKeys,
  resetEditorDisplayPrefs,
  saveEditorDisplayPrefs,
  loadEffectiveDisplayPrefs,
  subscribeEffectiveDisplayPrefs,
  useEditorDisplayPrefs,
  type LineNumbersPref,
  type MinimapPref,
  type RenderWhitespacePref,
  type UiFontScalePref,
} from './editor-display-prefs';
// 字体档位（视觉批十二 L20）：档位表 / 解析 / 可用性判定的真源全在 font-presets.ts，本页只排版。
import { KitRadio } from '../ui-kit';
import { KitSearchField } from '../ui-kit/kit-search-field';
// 设置行的三件套模板（1026 C2-c / VIS-40）：标题 + 说明 + 控件槽，直引叶子、不经桶棒。
import { KitField } from '../ui-kit/kit-field';
import {
  CODE_FONT_PRESETS,
  CUSTOM_CODE_FONT_PRESET_ID,
  CUSTOM_UI_FONT_PRESET_ID,
  FONT_PREVIEW_SAMPLE,
  UI_FONT_PRESETS,
  checkFontStackPresence,
  domFontPresenceChecker,
  fontStackConcreteMembers,
  resolveCodeFontStack,
  resolveUiFontStack,
  type FontPreset,
  type FontPresenceChecker,
  type ResolvedFontStack,
} from './font-presets';
import { isComposingEvent } from './shell-keys';
// 项目覆盖（EDW-P7，工作区覆盖层）：真源在 workspace-overrides.ts，本页只排版「跟随全局 /
// 仅本项目」的切换与状态；不复制第二套设置页（用户 2026-12-01 拍板口径）。
import {
  activeWorkspaceRoot,
  clearWorkspaceOverride,
  setWorkspaceOverride,
  subscribeWorkspaceOverrides,
  workspaceOverrideFor,
  workspaceOverridesVersion,
  type WorkspaceOverrideKey,
} from './workspace-overrides';
import {
  INDENT_CHOICES,
  indentLabel,
  projectIndentChoice,
  type IndentChoice,
} from './indentation-pref';
// 欢迎页背景档（2026-10-26 反馈批）：真源与落根属性在 welcome-bg-pref.ts，本页只排版。
import { setWelcomeBgPref, useWelcomeBgPref, type WelcomeBgPref } from './welcome-bg-pref';
// Kojo 2.0 档位入口（K2-CUTOVER-STAGE）：自订阅切换控制器，零 props、样式全内联。
import { Kojo2CutoverSettings } from './kojo2-cutover-settings';
// LAU-3：`.kojo 预览` 那一行随 kojo1（封存层）一起封——判据只有一份，在这里读它
import { isKojoLegacySyntaxEnabled, subscribeKojo2Cutover } from './kojo2-flag';
import { isFailureNote, isPrimaryButton, useMenuNote } from './context-menu-pages';
// 设置面（`settings`）的数据面住在本模块：它依赖设置项索引 / 外观偏好 / 可重置登记表，
// 而这些东西只有设置浮层打开时才有用。挂在这里 = 进入本面板的懒 chunk，欢迎页不必替它付账。
import { registerSettingsMenuBridge } from './settings-menu';
// 语言能力矩阵的只读视图（批次十 S15）：现读 monaco/language-capabilities.ts，零 props、样式全内联。
import { CapabilityMatrixSection } from './capability-matrix-view';
const SnippetSettingsSection = lazy(() =>
  import('./SnippetSettingsSection').then((m) => ({ default: m.SnippetSettingsSection })),
);
// 「作品位置」清单的行模型（2026-11-03 默认工作区批）：只取类型，行模型的算法住在
// `workspace-roots.ts` 由壳层调用（本文件是纯呈现面，不认识内核）。
import type { WorkspaceLocationRow } from './workspace-roots';
import '../settings-search.css';
// 检索井换 ui-kit `KitSearchField` 后的接线切片（1026 C1-b）：只补井在 searchbar 行的占宽腿。
import './settings-search-kit.css';
// 外观页主题预览卡的样式（2026-10 批）：照 settings-search.css / welcome.css 先例组件级引入，
// 不往常驻首屏样式链里塞——预览卡只在设置页出现，样式也只在设置页挂载时到达。
import './settings-appearance.css';
// 「作品位置」一节的行面（2026-11-03 默认工作区批）：同样只在设置页挂载时到达。
import './settings-workspace.css';
// 字体档位选择器（2026-11-05 开源字体扩展批 + 同日 UI 收束批）：一行凹井 + 行内展开的
// 单列清单，样式只在设置页挂载时到达，不进常驻首屏样式链。
import './settings-font.css';
// 右键菜单回执那一行的排版（1023 覆盖面批）：与欢迎页 / 快捷键页共用同一份新样式表
import './context-menu-pages.css';

/**
 * 主题选择器的人类标签（作者面：不出现 id / token 这类机器词）。
 *
 * 后三档是**专有名词**，不做汉化——「One Dark」「Rosé Pine」「Synthwave '84」就是它们在
 * 各自社区里的名字，译成「原子暗色」「玫瑰松」「合成波八四」反而没人认得出。这与前三条
 * 「深色 / 浅色 / 薄荷」的取向不冲突：那三个是本仓自起的描述名，没有社区原名可循。
 *
 * `Record<ThemePref, string>` 是加档的**编译期钉子**：`ThemePref` 一加值、这里漏一项，
 * 整个 app 侧 typecheck 当场红（比运行时漏一张卡可靠）。
 */
const THEME_LABELS: Record<ThemePref, string> = {
  dark: '深色',
  light: '浅色',
  'mint-dark': '薄荷',
  'one-dark': 'One Dark',
  'rose-pine': 'Rosé Pine',
  synthwave84: "Synthwave '84",
};

/**
 * 排版偏好的设置页选项（P2-16）。值 = `layout-pref.ts` 的登记名（与 Monaco 0.57 d.ts
 * 逐字一致，落到编辑器前零翻译）；顺序即段落后选项的顺序，折行缺省第一项。
 */
const WORD_WRAP_CHOICES: readonly { value: WordWrapPref; label: string }[] = [
  { value: 'tier', label: '跟随体量档' },
  { value: 'on', label: '强制开' },
  { value: 'off', label: '强制关' },
];

const MULTI_CURSOR_CHOICES: readonly { value: MultiCursorModifierPref; label: string }[] = [
  { value: 'ctrlCmd', label: 'Ctrl/Cmd' },
  { value: 'alt', label: 'Alt' },
];

/**
 * 查找词优先三档（FIND-STATE-PERSIST-B，2026-10-21）。值 = `find-pref.ts` 的登记名
 * （与 Monaco 0.57 的取值逐字一致，落到编辑器前零翻译）；**默认档「仅用选中文字」排第一**。
 */
const FIND_SEED_CHOICES: readonly { value: FindSeedPref; label: string }[] = [
  { value: 'selection', label: '仅用选中文字' },
  { value: 'always', label: '总是用光标或选区' },
  { value: 'never', label: '从不（用上次记住的）' },
];

/**
 * 设置浮层的入参（2026-10-17 FE-REF 拆分批：随设置页 markup 一起从 `ShellLayout.tsx` 搬出）。
 *
 * **这里只有值与回调，没有状态**：设置页各项偏好的镜像值（含「开面板时重读一次」那几个
 * effect）全部留在常驻的 `ShellLayout` 里——本组件是条件挂载的浮层，把状态搬进来就等于
 * 改动偏好的读写时机（铁律级别的行为差异）。写偏好、发意图事件同样走 `ShellLayout` 的
 * 既有回调，本组件只负责排版。
 *
 * 唯一的例外是「看哪一节」的导航选中态（`active`）：它不落盘、不影响任何偏好，允许作为
 * 本组件内部的 `useState`。Esc 关窗仍由 `ShellLayout` 的全局键盘（`resolveEscLayer` 的
 * settings 层）承接，本组件不自建监听。
 */
export interface SettingsPanelProps {
  /** 退场中（壳层用 `useOverlayPresence` 保活 200ms；挂上就不接事件、只播 overlay-out） */
  exiting?: boolean;
  /** 关闭浮层：遮罩点击、右上 ✕ 与页脚「完成」共用这一个入口（开关真源仍是壳层的 settingsOpen） */
  onClose: () => void;
  /**
   * 打开时定位到哪一节（缺省 `general`）。纯呈现层参数：只决定导航栏初始选中项，
   * 不读写任何偏好。快捷键页上线后壳层可传 `'keybindings'` 直达那一节。
   */
  initialSection?: SettingsSectionId;

  /** 打开「开发者的碎碎念」纸条（EDW-P0-ONBOARD）：首启不再自弹，入口在「关于」；缺省不画。 */
  onOpenDevNote?: () => void;

  /**
   * 统一命令注册表（壳层命令 + 插件贡献）。只有「快捷键」一节消费它——
   * 那一页的行数据全部由 `buildKeybindingRows(commands)` 现算，本页不含键位判据。
   */
  commands: readonly CommandEntry[];

  /* ---- 视图 / 布局带 ---- */
  /** 写作模式（禅态）：切换与退出都派发 layout reducer，本组件不另存一份 */
  zen: boolean;
  zenLimitWidth: boolean;
  dispatch: (action: LayoutAction) => void;
  /** 「重置布局」：清持久化并回落默认编排（真源是壳层的 doReset） */
  onResetLayout: () => void;

  /* ---- 外观带 ---- */
  themePref: ThemePref;
  motionPref: MotionPref;
  commitMotionPref: (pref: MotionPref) => void;
  panelVirtualize: boolean;
  glassTransparency: number;

  /* ---- 封存功能带（总闸读数） ---- */
  sealed: boolean;

  /* ---- 编辑器带 ---- */
  nameColorOn: boolean;
  fontSize: number;
  fontZoom: number;
  /** 输入时自动弹出补全（quickSuggestions）总开关；真源 `suggest-pref.ts`，默认开 */
  quickSuggestionsOn: boolean;
  commitQuickSuggestions: (on: boolean) => void;
  /** 文档词补全（wordBasedSuggestions 语义）总开关；真源 `suggest-pref.ts`，默认开 */
  wordSuggestionsOn: boolean;
  commitWordSuggestions: (on: boolean) => void;
  /** 补全弹出延迟读数（ms，0 = 立即）；真源是 `suggest-pref.ts` 的 localStorage */
  suggestDelay: number;
  /** 写补全弹出延迟（壳层落 `saveSuggestDelayPref`；订阅表把新值推回本页） */
  commitSuggestDelay: (ms: number) => void;

  /* ---- 幽灵文本带（IC 批 A 车道，2026-10-27） ---- */
  /** 幽灵文本（内联补全）总开关；真源 `inline-completion-pref.ts`，**默认开**（理由见那份文件） */
  inlineCompletionOn: boolean;
  commitInlineCompletion: (on: boolean) => void;
  /** 停顿多久才弹（ms，0 = 立即）；这一位直接写成 Monaco 的 `editor.inlineSuggest.minShowDelay` */
  inlineMinShowDelay: number;
  commitInlineMinShowDelay: (ms: number) => void;
  /** 最多几条候选（宿主的截断上限；第 0 条 = 按接受键拿到的那一条） */
  inlineMaxCandidates: number;
  commitInlineMaxCandidates: (count: number) => void;
  sugarViewOn: boolean;
  applySugarViewPref: (on: boolean) => void;
  formatOnSave: boolean;
  commitFormatOnSave: (on: boolean) => void;
  codeLensOn: boolean;
  commitCodeLens: (on: boolean) => void;
  autosaveMode: AutosaveMode;
  directMode: boolean;

  /* ---- 口上市场带 ---- */
  marketSource: MarketSourceView | null;
  marketEndpointDraft: string;
  setMarketEndpointDraft: (value: string) => void;
  saveMarketEndpoint: () => Promise<void>;
  /** 「恢复默认」：壳层侧走既有 reset 通路后回写读数与草稿框 */
  resetMarketEndpoint: () => Promise<void>;

  /* ---- 更新带 ---- */
  appVersion: string | null;
  updatePhase: UpdatePhase;
  updateStatusLine: { text: string; tone: UpdateStatusTone } | null;
  runUpdateCheck: () => Promise<void>;
  installUpdate: () => Promise<void>;
  /** 「看更新内容」：抬详情模态（与右下卡同一个出口，设置页不自己抄一份说明） */
  openUpdateDialog: () => void;
  /**
   * 「立即重启」（UPD-D）：装完后的真通道，与详情模态 `UpdateDialog.onRestart` 同一个
   * `appRelaunch`。**缺席就不画那颗钮**（同 UpdateDialog 的纪律：按钮必须真能重启，不许演）；
   * 没通道时 done 态维持状态机的「手动重启」话术。
   */
  onRestart?: () => void;

  /* ---- 快捷键页双框合一（批次十一 L09）---- */
  /**
   * 浮层顶部「搜索设置项」那一条框的当前查询（批次十一把快捷键页页内搜索框并进这一条）。
   * 纯呈现参数：不落盘、不影响任何偏好，只在「快捷键」一节驱动表格过滤。
   */
  searchQuery?: string;
  /** 清空顶部那一条框（快捷键节空态的退路按钮用；缺省不渲染那颗钮） */
  onClearSearch?: () => void;

  /* ---- 工作区带（2026-10-27 撤销批 / 2026-11-03 默认工作区批） ---- */
  /**
   * 作品位置清单（内置根恒在首位 + 每个经目录对话框授权的自选根 +
   * 一条「设定过但当前读不到」的失效行）。行模型由壳层调 `workspaceLocationRows` 现算，
   * 本组件不自己问内核（它是懒加载的纯呈现面）。
   * 缺席 / 空数组 = 工作区服务不可用（浏览器开发壳）：那一节给一句人话，不伪造数据。
   */
  workspaceRoots?: readonly WorkspaceLocationRow[];
  /**
   * 撤销一个自选根（壳层转给 `workspaces.revokeRoot`）。失败原因由本组件原样上屏
   * （内置位置不可撤销、根里还有作品……都是内核给的现成人话）。
   */
  onRevokeWorkspaceRoot?: (root: string) => Promise<void>;
  /**
   * 把某一条位置设为默认落点（壳层转给 `workspaces.setDefaultRoot`）。
   * 只能命中清单里已有的那几条——扩大授权仍只有目录对话框一条通道（铁律 6），
   * 内核拒收名单外路径，拒因原样上屏。选内置那一条 = 清除设定。
   */
  onSetWorkspaceDefaultRoot?: (root: string) => Promise<void>;
  /**
   * 「选择其他文件夹…」：壳层转给 `io.chooseWorkspaceRoot`（对话框与登记绑在同一个
   * Rust 命令内）。返回选中的绝对路径，**取消返回 null**；本组件拿到非 null 才接着
   * 把它设为默认落点。平台不支持 / 被禁选根挡下 ⇒ 抛错，原因上屏。
   */
  onChooseWorkspaceLocation?: () => Promise<string | null>;
}

/**
 * 设置浮层的节 id（左导航栏一项 = 一节）。`keybindings` 先写进联合类型占位：
 * 快捷键页由下一批（b/kbset）追加，届时往 `SETTINGS_SECTIONS` 里加一条即可，
 * 联合类型与外壳零改动。
 */
export type SettingsSectionId =
  | 'general'
  | 'appearance'
  | 'editor'
  | 'workspace'
  | 'capabilities'
  | 'market'
  | 'about'
  | 'keybindings'
  | 'snippets'
  | 'ai';

/**
 * 一节 = 导航栏一项 + 右面板内容。`render` 无参：它闭包捕获 `SETTINGS_SECTIONS` 的 props 形参，
 * 所以九组条目的读写表达式与搬运前逐字一致。返回 `null` 表示这一节当前没有可显示内容 ⇒
 * 导航栏不显示这一项（本仓房规：不给一个点了没反应的入口）。
 */
export interface SettingsSection {
  id: SettingsSectionId;
  label: string;
  icon: IconName;
  render: () => ReactElement | null;
}

/**
 * 设置页一行的形态（1026 kit-converge C2-c / VIS-40）。
 *
 * **常规行（标题 + 说明 + 一个控件）一律走 ui-kit `KitField`**，外面只包一枚
 * `<div className="settings-kit-row">` 加一行写死的 `data-settings-key` 锚。分工是刻意的：
 * - 件负责排版（两列栅格、右轴控件槽、`nested` 从属线、`inactive` 降透明、13px 正文 / 12px 说明）；
 * - 外壳只负责**页面锚**：`settings-menu` 的「复制设置 ID / 恢复默认」按
 *   `closest('[data-settings-key]')` 取行，`settings-search` 的结果落点与命中闪动也按这枚
 *   属性取，而 `settings-search.test.ts` 只认 **JSX 字面量**写法
 *   （`data-settings-key="一串"`）⇒ 锚必须逐行写死在页面上，不许塞进件里当 prop
 *   （`KitField` 是零页面知识的控件件，它不该认识"设置项 id"）。
 *
 * 三档**不是**三件套，仍走各自的外壳，别硬套：
 * `stacked`（字体两行的单列 flex，判据 `settings-font-row-layout.test.ts`）、
 * `has-field`（说明 + 独占行输入，如市场草稿行）、`settings-link`（外链行，流式而非栅格）。
 * 分段控件行（`.theme-segment`）本轮不动——`KitSegmented` 是另批的射程。
 */

/* ==================== 关于页「更新」那一节（UI 打磨批） ==================== */

interface UpdateSectionProps {
  appVersion: string | null;
  updatePhase: UpdatePhase;
  updateStatusLine: { text: string; tone: UpdateStatusTone } | null;
  runUpdateCheck: () => Promise<void>;
  installUpdate: () => Promise<void>;
  openUpdateDialog: () => void;
  /** 装完后的「立即重启」真通道（UPD-D）；缺席不画按钮、done 话术维持状态机原句 */
  onRestart?: () => void;
}

/**
 * 设置页的更新读数 + 出口（原先长在 about 节的 JSX 里，本批抽成这一节自己的组件，
 * 因为下面几条口径都需要先算一个局部量）。
 *
 * 1. **不抄第二份流程**：进度条吃三张面共用的 `UpdateProgress` 基元；「看更新内容」抬的是
 *    与右下卡同一个详情模态（`openUpdateDialog`），这里不重排一份 changelog；
 * 2. **下载中只留一处读数**：`updateStatus` 那句「已下载 X / Y（p%）」与进度基元自带的那行
 *    字面相同，同屏画两遍就成了回声——该态让位给条；
 * 3. **桌面版之外不演**：浏览器调试壳里 `check()` 必然抛，与其让作者读到一句
 *    「编辑器更新没有检查成功，可重试：网络没通」，不如把按钮禁掉并说明这是壳的限制；
 * 4. **done 态给真出口（UPD-D）**：宿主传了 `onRestart`（= `appRelaunch`）才画「立即重启」，
 *    同时那句「重启应用后生效」换成「点旁边那颗就行」的语义；没通道就不画、不改口——
 *    与 `UpdateDialog` 同一纪律：按钮必须真能重启，不许演；
 * 5. **两条会话级旁注（UPD-D）**：「上次检查 HH:mm」自 `update-last-check` 的会话真源
 *    （启动清零，见其文件头为什么不落盘）；「恢复提醒」只在确有**有效**免打扰记录时出现，
 *    点了就 `clearUpdateDismissal()`，下一轮自动提醒恢复——都是读数是礼遇，不添常驻噪音。
 */
function UpdateSection({
  appVersion,
  updatePhase,
  updateStatusLine,
  runUpdateCheck,
  installUpdate,
  openUpdateDialog,
  onRestart,
}: UpdateSectionProps): ReactElement {
  const desktopShell = isTauri();
  const foundDate = updatePhase.kind === 'found' ? formatUpdateDate(updatePhase.date) : null;
  // done 态（UPD-D）：有重启通道才把话术从「请手动重启」换成「这颗钮就是出口」。
  // 状态机原句（update-check.ts）是「没通道」形态的唯一来源，这里只在有通道时覆盖呈现。
  const statusLine =
    updatePhase.kind === 'done' && onRestart !== undefined && updateStatusLine !== null
      ? { text: '更新已就位，重启编辑器即生效', tone: 'ok' as const }
      : updateStatusLine;
  // 上次检查（UPD-D）：本会话还没查过 ⇒ null 整条不画；文案三档粒度在纯函数里钉死
  const lastCheck = useLastUpdateCheck();
  const lastCheckHint = lastCheck !== null ? formatUpdateLastCheck(lastCheck.at, Date.now()) : null;
  // 免打扰恢复入口（UPD-D）：记录非空且**判龄仍活**才给行——过期记录自己就失效了，
  // 不需要一个"已过期"的入口占地方（同 dismiss-pref 的口径：读取时判龄，不做事后清理）。
  const dismissal = useUpdateDismissal();
  const dismissalLive = dismissal !== null && isUpdateDismissalActive(dismissal, appVersion ?? '');
  return (
    <div className="settings-group">
      <div role="heading" aria-level={4} className="settings-group-title">更新</div>
      <div className="settings-row static" data-settings-key="about.update">
        <button
          className="ghost small"
          onClick={() => void runUpdateCheck()}
          disabled={isUpdateBusy(updatePhase) || !desktopShell}
        >
          {updatePhase.kind === 'checking' ? '检查中…' : '检查更新'}
        </button>
        <span>
          当前版本 {appVersion !== null ? `v${appVersion}` : '未知'}
          {statusLine !== null && updatePhase.kind !== 'downloading' ? (
            <span className={hintClassFor(statusLine.tone)} role="status">
              {statusLine.text}
            </span>
          ) : null}
          {lastCheckHint !== null ? <span className="settings-hint">{lastCheckHint}</span> : null}
          {!desktopShell ? (
            <span className="settings-hint">这里只在桌面版生效：浏览器里的调试壳没有更新通道</span>
          ) : null}
        </span>
        {updatePhase.kind === 'done' && onRestart !== undefined ? (
          <button className="primary small" onClick={onRestart}>
            立即重启
          </button>
        ) : null}
      </div>

      {/* 免打扰恢复（UPD-D）：行随记录存在而存在，点完即消失（清记录 → 订阅推新值 → 重渲） */}
      {dismissalLive && dismissal !== null ? (
        <div className="settings-row static">
          <span>
            {`已对 v${dismissal.version} 开启免打扰（${UPDATE_NOTICE_QUIET_DAYS} 天内不再自动提醒）`}
          </span>
          <button className="ghost small" onClick={() => clearUpdateDismissal()}>
            恢复提醒
          </button>
        </div>
      ) : null}

      {updatePhase.kind === 'downloading' ? (
        <div className="settings-row static">
          <UpdateProgress received={updatePhase.received} total={updatePhase.total} size="sm" />
        </div>
      ) : null}

      {updatePhase.kind === 'found' ? (
        <div className="settings-row static">
          <button className="primary small" onClick={() => void installUpdate()}>
            下载并安装
          </button>
          <button className="ghost small" onClick={openUpdateDialog}>
            看更新内容
          </button>
          <span>
            {`发现新版本 v${updatePhase.version}`}
            {foundDate !== null ? <span className="settings-hint">{`发布于 ${foundDate}`}</span> : null}
            <span className="settings-hint">
              {`点「下载并安装」后，右下卡会跟着报进度；点「稍后」则${UPDATE_DISMISS_HINT}。`}
            </span>
          </span>
        </div>
      ) : null}
    </div>
  );
}

/**
 * 节的清单（模块级导出常量 = 下一批的扩展点）。
 *
 * 形态是「props 进、`SettingsSection[]` 出」的工厂：这样 `render()` 保持无参（闭包捕获 props），
 * 而九组条目的 JSX 与 class 逐字照搬自原 `SettingsPanel` 主体，只是从「一条长滚动列」拆挂到各自
 * 的节下。**追加一节 = 在数组里加一个对象字面量**（`id` / `label` / `icon` / `render`），
 * 导航栏、roving tabindex、空节隐藏、切节滚回顶部全部自动跟上。
 *
 * 数组顺序 = 导航栏自上而下的顺序。
 */
/** AI 接入节走动态边：三件面板不进 ps10 开机图（闸顶格 196 文件），fallback 可见（铁律 4）。 */
const AiAccessSectionLazy = lazy(() =>
  import('../mcp/settings-ai').then((m) => ({ default: m.AiAccessSection })),
);

/** 设置导入导出的那一行（EDW-POLISH）：只在设置页挂载时装载，不挤开机图字节。 */
const SettingsTransferRowLazy = lazy(() =>
  import('./settings-transfer-row').then((m) => ({ default: m.SettingsTransferRow })),
);

export const SETTINGS_SECTIONS: (props: SettingsPanelProps) => SettingsSection[] = (props) => {
  const {
    commands,
    zen,
    zenLimitWidth,
    dispatch,
    onResetLayout,
    motionPref,
    commitMotionPref,
    panelVirtualize,
    glassTransparency,
    sealed,
    nameColorOn,
    fontSize,
    fontZoom,
    quickSuggestionsOn,
    commitQuickSuggestions,
    wordSuggestionsOn,
    commitWordSuggestions,
    suggestDelay,
    commitSuggestDelay,
    inlineCompletionOn,
    commitInlineCompletion,
    inlineMinShowDelay,
    commitInlineMinShowDelay,
    inlineMaxCandidates,
    commitInlineMaxCandidates,
    sugarViewOn,
    applySugarViewPref,
    formatOnSave,
    commitFormatOnSave,
    codeLensOn,
    commitCodeLens,
    autosaveMode,
    directMode,
    marketSource,
    marketEndpointDraft,
    setMarketEndpointDraft,
    saveMarketEndpoint,
    resetMarketEndpoint,
    appVersion,
    updatePhase,
    updateStatusLine,
    runUpdateCheck,
    installUpdate,
    openUpdateDialog,
    onRestart,
    searchQuery = '',
    onClearSearch,
    workspaceRoots,
    onRevokeWorkspaceRoot,
    onSetWorkspaceDefaultRoot,
    onChooseWorkspaceLocation,
  } = props;

  const sections: SettingsSection[] = [
    {
      id: 'general',
      label: '通用',
      icon: 'layout-sidebar-left',
      render: () => (
        <>
          <div className="settings-group">
            <div role="heading" aria-level={4} className="settings-group-title">视图</div>
            <div className="settings-kit-row" data-settings-key="general.zen">
              <KitField
                as="label"
                title="写作模式"
                description="收起所有面板，只留编辑器。快捷键 Ctrl+K Z，Esc 退出"
                control={
                  <Switch
                    checked={zen}
                    onChange={(c) => dispatch(c ? { type: 'toggleZen' } : { type: 'exitZen' })}
                    label="写作模式"
                  />
                }
              />
            </div>
            {/* 居中限宽只在写作模式下有意义——非写作模式时它**什么都控制不了**，
                所以不是"灰着好看"，而是不给一个点了没反应的控件。 */}
            <div className="settings-kit-row" data-settings-key="general.zenLimitWidth">
              <KitField
                as="label"
                nested
                inactive={!zen}
                title="编辑器居中限宽"
                description={
                  zen ? '按一行正文的舒适宽度收拢；关闭则铺满整个窗口' : '需要先开启写作模式'
                }
                control={
                  <Switch
                    checked={zenLimitWidth}
                    disabled={!zen}
                    onChange={(c) => dispatch({ type: 'setZenLimitWidth', value: c })}
                    label="编辑器居中限宽"
                  />
                }
              />
            </div>
          </div>

          {/* 可选面板（用户 2026-10-27 反馈 5）：「口上 XML」这类"只在特定工程里才有内容"
              的面板缺省不进活动栏，勾一下才请出来。 */}
          <OptionalPanelRow />

          {/* 全局搜索呼出腿（2026-10-28 体验对等批）：双击 Shift 的开关 */}
          <DoubleShiftSearchRow />

          {/* 封存总闸（sealed.ts，2026-10-13 试用反馈批）：两只暂不投入的面板整体封存，
              设置页只留这一个总开关；勾选 = 临时恢复（代码未删，随时可以再关）。
              管辖清单只有 `SEALED_PANEL_IDS` 上那两个 id——「.kojo 预览」已交付为常态功能，
              2026-10-14 起不在其内（它的开关常驻下面那个「编辑器」组，不随本总闸收起）。 */}
          <div className="settings-group">
            <div role="heading" aria-level={4} className="settings-group-title">封存功能</div>
            <div className="settings-kit-row" data-settings-key="general.sealed">
              <KitField
                as="label"
                title="显示已封存功能"
                description={
                  <span title=".kojo 转译检查 · 归档浏览器：试用反馈后已封存，默认隐藏。勾选可临时恢复；代码未删，随时可以再关。">
                    .kojo 转译检查 · 归档浏览器：已封存，勾选可临时恢复。
                  </span>
                }
                control={<Switch checked={!sealed} onChange={(c) => setSealed(!c)} label="显示已封存功能" />}
              />
            </div>
          </div>

          <div className="settings-group">
            <div role="heading" aria-level={4} className="settings-group-title">布局</div>
            <div className="settings-kit-row" data-settings-key="general.layout">
              <KitField
                title="重置布局"
                description="恢复默认的面板位置、尺寸与显隐；不影响任何文件内容"
                control={
                  <button className="ghost small" onClick={onResetLayout}>
                    重置布局
                  </button>
                }
              />
            </div>
          </div>
        </>
      ),
    },
    {
      id: 'appearance',
      label: '外观',
      icon: 'preview',
      render: () => (
        /* 动效（UI-5）：应用内的降噪开关，独立于系统级 prefers-reduced-motion */
        <div className="settings-group">
          <div role="heading" aria-level={4} className="settings-group-title">外观</div>
          {/* 主题（主题系统 2026-10-17；2026-10 批升级为「带色板预览的选择卡 + 跟随系统」）：
              整块走自订阅的 `ThemePickerSection`（照 `TreeSitterRow` / `LayoutPrefRows` 先例，
              读与写就地走 theme-pref 的 localStorage 真源，不占壳层 props 镜像）。 */}
          <ThemePickerSection />
          <div className="settings-kit-row" data-settings-key="appearance.motion">
            <KitField
              as="label"
              title="减弱动效"
              description={
                <span title="收起面板过渡与入场动画，界面切换更干脆。系统级「减弱动效」设置仍会照常生效">
                  收起面板过渡与入场动画，切换更干脆
                </span>
              }
              control={
                <Switch
                  checked={motionPref === 'reduced'}
                  onChange={(c) => commitMotionPref(c ? 'reduced' : 'full')}
                  label="减弱动效"
                />
              }
            />
          </div>
          {/* 面板渲染偏好（panel-prefs.ts，2026-10-14 面板偏好批）：与「减弱动效」同组、
              一直可见（不随封存总闸收起——它是稳定可用的渲染选项，不是试用中的功能）。 */}
          <div className="settings-kit-row" data-settings-key="appearance.panelVirtualize">
            <KitField
              as="label"
              title="长列表视口化"
              description={
                <span title="只渲染屏幕上看得到的行（滚出即撤、滚入即建）：大角色首次打开不再有一次性卡顿。关掉则一次全渲染。">
                  大列表只渲染看得到的行，首开不再卡
                </span>
              }
              control={<Switch checked={panelVirtualize} onChange={setPanelVirtualize} label="长列表视口化" />}
            />
          </div>
          {/* 毛玻璃透明度（glass-pref.ts）：与字号步进器同款排版（− 读数 ＋）。透明度越高，
              浮层与教程目录越通透；调到 0% 即实心档，撤掉磨砂回到不透明面。只改显示、不动文件。
              步进器这一档 `role="group"`：三枚钮是一个整体，读屏要报出组名。件不认得 role，
              所以这层语义与锚一起住在外壳。 */}
          <div
            className="settings-kit-row"
            data-settings-key="appearance.glass"
            role="group"
            aria-label="毛玻璃透明度"
          >
            <KitField
              title="毛玻璃透明度"
              description={
                <span
                  title={`浮层与教程目录的磨砂通透程度，默认 ${GLASS_TRANSPARENCY_DEFAULT}%（每档 ${GLASS_TRANSPARENCY_STEP}%）。调到 0% 即实心、关掉磨砂。`}
                >
                  浮层与教程目录的磨砂通透程度，默认 {GLASS_TRANSPARENCY_DEFAULT}%（每档 {GLASS_TRANSPARENCY_STEP}%）
                </span>
              }
              control={
                <span className="settings-stepper">
                  <button
                    className="ghost small"
                    onClick={() => stepGlassTransparencyPref(-1)}
                    disabled={glassTransparency <= GLASS_TRANSPARENCY_MIN}
                    title="更实心"
                    aria-label="降低毛玻璃透明度"
                  >
                    −
                  </button>
                  <span className="settings-stepper-value">{glassTransparency}%</span>
                  <button
                    className="ghost small"
                    onClick={() => stepGlassTransparencyPref(1)}
                    disabled={glassTransparency >= GLASS_TRANSPARENCY_MAX}
                    title="更通透"
                    aria-label="提高毛玻璃透明度"
                  >
                    ＋
                  </button>
                </span>
              }
            />
          </div>
          {/* 界面字体（视觉批十二 L20）：档位表真源在 font-presets.ts，生效链与编程字体同一对
              resolve 函数（写侧当场落根元素内联 --font-ui）。锚点在册 settings-search.ts。 */}
          <UiFontRow />
          {/* 欢迎页背景档（2026-10-26 反馈批）：真源在 welcome-bg-pref.ts，落根元素
              `data-welcome-bg`，欢迎页样式按档取装饰层。锚点在册 settings-search.ts。 */}
          <WelcomeBgRow />
          {/* 「只改显示、不动文件」在本节多行重复（批次十一文案瘦身）：收成本组一条脚注。 */}
          <div className="settings-group-note">本节各项只改显示、不动文件。</div>
        </div>
      ),
    },
    {
      id: 'editor',
      label: '编辑器',
      icon: 'code',
      render: () => (
        <>
          {/* 「编辑器」组不再随总闸收起：这一组里的 .kojo 预览是已交付的常态功能，
              默认关 ⇒ 这一行（连同快捷键 Ctrl+Alt+T）就是它的正式入口。 */}
          <div className="settings-group">
            <div role="heading" aria-level={4} className="settings-group-title">编辑器</div>
            {/* 字号 / 缩放（A1）：真源与钳制在 font-size-pref.ts，这里只排版。
                禁用位 = 已到量程两端，与「没改动⇒按钮不可点」同一房规。 */}
            <div
              className="settings-kit-row"
              data-settings-key="editor.fontSize"
              role="group"
              aria-label="正文字号"
            >
              <KitField
                title="正文字号"
                description={<>编辑器里一行字的大小，默认 {FONT_SIZE_DEFAULT}。只改显示、不动文件</>}
                control={
                  <span className="settings-stepper">
                    <button
                      className="ghost small"
                      onClick={() => stepFontSizePref(-1)}
                      disabled={fontSize <= FONT_SIZE_MIN}
                      title="减小字号"
                      aria-label="减小字号"
                    >
                      −
                    </button>
                    <span className="settings-stepper-value">{fontSize} px</span>
                    <button
                      className="ghost small"
                      onClick={() => stepFontSizePref(1)}
                      disabled={fontSize >= FONT_SIZE_MAX}
                      title="增大字号"
                      aria-label="增大字号"
                    >
                      ＋
                    </button>
                  </span>
                }
              />
            </div>
            {/* 锚点 = 搜索结果的落点：这一行在索引里有 `editor.fontZoom`，DOM 上就得有同一枚
                data-settings-key，否则「点了跳不过去」（判据见 settings-search.test.ts）。 */}
            <div className="settings-kit-row" data-settings-key="editor.fontZoom">
              <KitField
                title={<>文字缩放（当前 {100 + fontZoom * 10}%）</>}
                description="Ctrl+= 放大一档、Ctrl+- 缩小一档（每档 10%）、Ctrl+0 复原；缩放叠在字号上，两者都会记住"
                control={
                  <button className="ghost small" onClick={resetFontZoomPref} disabled={fontZoom === FONT_ZOOM_DEFAULT}>
                    重置缩放
                  </button>
                }
              />
            </div>
            {/* 快建议 / 文档词两个总开关（QSUG-2）：真源与订阅在 suggest-pref.ts，
                这里只排版。默认都开（对标 VS Code / IDEA）；台词 / 旁白 / 注释 / 字符串
                与只读 / 预览不靠这两个开关降噪，位置门各自负责。 */}
            <div className="settings-kit-row" data-settings-key="editor.quickSuggestions">
              <KitField
                as="label"
                title="输入时自动弹出补全"
                description={
                  <>
                    写到代码位就边打边弹；.kojo 的台词 / 旁白 / 注释与 .erb 的注释 / 字符串里不弹，
                    只读文件与 .kojo 预览始终不弹。默认开
                  </>
                }
                control={
                  <Switch
                    checked={quickSuggestionsOn}
                    onChange={commitQuickSuggestions}
                    label="输入时自动弹出补全"
                  />
                }
              />
            </div>
            <div className="settings-kit-row" data-settings-key="editor.wordSuggestions">
              <KitField
                as="label"
                title="文档词补全"
                description={
                  <>
                    除上下文候选外，再从当前文件里补同前缀的词；只在代码位弹，台词 / 旁白 / 注释里不弹。
                    超过 5,000 行的文件不提供。默认开
                  </>
                }
                control={<Switch checked={wordSuggestionsOn} onChange={commitWordSuggestions} label="文档词补全" />}
              />
            </div>
            {/* 补全弹出延迟（SUGGEST-2B）：真源与钳制在 suggest-pref.ts，这里只排版。
                − / ＋ 每档 100ms；0 显示「立即」= 打字即弹（默认，保持旧体感）。
                观察者每次排程现读 ⇒ 改完下一次击键即生效，不用重开文件。 */}
            <div
              className="settings-kit-row"
              data-settings-key="editor.suggestDelay"
              role="group"
              aria-label="补全弹出延迟"
            >
              <KitField
                title="补全弹出延迟"
                description="停手后多久弹出候选；0 = 打字即弹；只改补全时机、不动文件"
                control={
                  <span className="settings-stepper">
                    <button
                      className="ghost small"
                      onClick={() => commitSuggestDelay(suggestDelay - SUGGEST_DELAY_STEP)}
                      disabled={suggestDelay <= SUGGEST_DELAY_MIN}
                      title="更快弹出"
                      aria-label="减少补全弹出延迟"
                    >
                      −
                    </button>
                    <span className="settings-stepper-value">
                      {suggestDelay === SUGGEST_DELAY_MIN ? '立即' : `${suggestDelay} ms`}
                    </span>
                    <button
                      className="ghost small"
                      onClick={() => commitSuggestDelay(suggestDelay + SUGGEST_DELAY_STEP)}
                      disabled={suggestDelay >= SUGGEST_DELAY_MAX}
                      title="更慢弹出"
                      aria-label="增加补全弹出延迟"
                    >
                      ＋
                    </button>
                  </span>
                }
              />
            </div>
            {/* 幽灵文本（内联补全，IC 批 A 车道）：三格真源都在 `inline-completion-pref.ts`，
                本页只排版——开关走 Monaco 的 `editor.inlineSuggest.enabled`（关掉 = 一次都不问），
                延迟走 `editor.inlineSuggest.minShowDelay`，上限走宿主截断（provider 侧）。 */}
            <div className="settings-kit-row" data-settings-key="editor.inlineCompletion">
              <KitField
                as="label"
                title="幽灵文本补全"
                description={
                  <>
                    光标后头淡淡浮出一段建议，按 Tab 就收下、按 Esc 就丢掉。只在 .erb / .kojo 的代码位弹，
                    台词 / 旁白 / 注释 / 字符串里不弹，只读文件与 .kojo 预览始终不弹；
                    候选补全弹窗开着的时候让给弹窗。默认开
                  </>
                }
                control={
                  <Switch
                    checked={inlineCompletionOn}
                    onChange={commitInlineCompletion}
                    label="幽灵文本补全"
                  />
                }
              />
            </div>
            <div
              className="settings-kit-row"
              data-settings-key="editor.inlineMinShowDelay"
              role="group"
              aria-label="幽灵文本停顿延迟"
            >
              <KitField
                title="幽灵文本停顿延迟"
                description="停手后多久浮出建议；0 = 打字即浮；只改显示、不动文件"
                control={
                  <span className="settings-stepper">
                    <button
                      className="ghost small"
                      onClick={() => commitInlineMinShowDelay(inlineMinShowDelay - INLINE_MIN_SHOW_DELAY_STEP)}
                      disabled={inlineMinShowDelay <= INLINE_MIN_SHOW_DELAY_MIN}
                      title="更快浮出"
                      aria-label="减少幽灵文本停顿延迟"
                    >
                      −
                    </button>
                    <span className="settings-stepper-value">
                      {inlineMinShowDelay === INLINE_MIN_SHOW_DELAY_MIN ? '立即' : `${inlineMinShowDelay} ms`}
                    </span>
                    <button
                      className="ghost small"
                      onClick={() => commitInlineMinShowDelay(inlineMinShowDelay + INLINE_MIN_SHOW_DELAY_STEP)}
                      disabled={inlineMinShowDelay >= INLINE_MIN_SHOW_DELAY_MAX}
                      title="更慢浮出"
                      aria-label="增加幽灵文本停顿延迟"
                    >
                      ＋
                    </button>
                  </span>
                }
              />
            </div>
            <div
              className="settings-kit-row"
              data-settings-key="editor.inlineMaxCandidates"
              role="group"
              aria-label="幽灵文本候选上限"
            >
              <KitField
                title="幽灵文本候选上限"
                description="一次最多收下几条候选（第一条是 Tab 拿到的，其余供逐条切换）；只截尾巴、不重排"
                control={
                  <span className="settings-stepper">
                    <button
                      className="ghost small"
                      onClick={() => commitInlineMaxCandidates(inlineMaxCandidates - INLINE_MAX_CANDIDATES_STEP)}
                      disabled={inlineMaxCandidates <= INLINE_MAX_CANDIDATES_MIN}
                      title="减少候选上限"
                      aria-label="减少幽灵文本候选上限"
                    >
                      −
                    </button>
                    <span className="settings-stepper-value">{inlineMaxCandidates} 条</span>
                    <button
                      className="ghost small"
                      onClick={() => commitInlineMaxCandidates(inlineMaxCandidates + INLINE_MAX_CANDIDATES_STEP)}
                      disabled={inlineMaxCandidates >= INLINE_MAX_CANDIDATES_MAX}
                      title="增加候选上限"
                      aria-label="增加幽灵文本候选上限"
                    >
                      ＋
                    </button>
                  </span>
                }
              />
            </div>
            <div className="settings-kit-row" data-settings-key="editor.sugarView">
              <SugarViewRow sugarViewOn={sugarViewOn} applySugarViewPref={applySugarViewPref} />
            </div>
            {/* 保存时整理空白（E2，2026-10-15 格式化批）：手动版是 Shift+Alt+F，本开关
                只是把同一次整理挂到保存前。默认关的理由写在 `format-pref.ts`：改的正是空白，
                而语料里的全角空格多数是有意的排版。文案回避内部术语（不上「糖」字）。 */}
            <div className="settings-kit-row" data-settings-key="editor.formatOnSave">
              <KitField
                as="label"
                title="保存时整理空白"
                description={
                  <>
                    存盘前把行首与注释里的全角空格折成半角、统一 .kojo 的缩进写法。
                    台词正文、行尾风格与文件编码都不动；整理是一次可撤销的改动。默认关，
                    手动整理随时可用 Shift+Alt+F
                  </>
                }
                control={<Switch checked={formatOnSave} onChange={commitFormatOnSave} label="保存时整理空白" />}
              />
            </div>
            {/* 格式化规则开关（P2-14）：整理规则从"全开、零可配"扩成逐条可关。真源
                `format-pref.ts` 的新键 `kojo.ui.formatRules.v1`（老键 kojo.ui.formatOnSave.v1
                口径不动；新键缺席 = 两条全开 = 与从前逐字一致）。作用面：手动整理
                Shift+Alt+F 与保存时整理都**落盘/组请求前现读**这两条开关；区间与打字
                整理保持全开（逐次按键上跑归一不合身——明说的边界，不是漏接）。 */}
            <FormatRulesRows />
            {/* 行上内联注解（B8，2026-10-16）：往正文里插行的能力，默认关的理由写在
                `code-lens-pref.ts`。文案刻意不上「CodeLens / 反向索引」这类机器词，
                并且把"没标注 ≠ 没人用"这条最容易读反的口径当场说清（铁律 4：不静默、也不误导）。 */}
            <div className="settings-kit-row" data-settings-key="editor.codeLens">
              <KitField
                as="label"
                title="标注函数被谁调用"
                description={
                  <>
                    在函数开头那一行的上方写一句「被 N 处用到」，点一下跳到第一处用到它的地方；满项目都在用的系统函数写作「1000+」。
                    没找到出处的函数不写这一句——那只代表编辑器证明不了，不代表真的没人调用。
                    太长或函数太密的文件整份不标注。只改显示、不动文件；默认关
                  </>
                }
                control={<Switch checked={codeLensOn} onChange={commitCodeLens} label="标注函数被谁调用" />}
              />
            </div>
            {/* 结构化着色（B6，2026-10-16）：判据来自解析器而不是正则，宿主只翻译协议。
                文案按本仓口径去黑话——不写「语义高亮 / semantic token」，写作者看得懂的效果。
                默认关的理由见 `semantic-color-pref.ts`：它会顶掉作者看惯的词法配色。 */}
            <div className="settings-kit-row" data-settings-key="editor.nameColor">
              <KitField
                as="label"
                title="定义与调用的名字分色"
                description={
                  <>
                    同一个函数名，在「它被定义的那一行」与「它被调用的地方」显示成两种颜色；
                    .kojo 里的函数、别名、常量名字同理。只改显示、不动文件；
                    超过 5,000 行的文件不生效（与粘性滚动同一档降级）。默认关
                  </>
                }
                control={<Switch checked={nameColorOn} onChange={setNameColorPref} label="定义与调用的名字分色" />}
              />
            </div>
            {/* 结构解析叠层（TSIT-M1）：判据从"看形状"换成"看结构"，是实验线，
                自订阅偏好而不走 props 镜像（理由同下面的 `LayoutPrefRows`）。 */}
            <TreeSitterRow />
            {/* 自动保存（A6，2026-10-20）：写盘只复用既有 save 一条路（全局互斥 + 写允许域闸门）；
                默认关的理由 = 游戏目录是部署目标，静默写盘必须是显式选择。护栏见 autosave-pref.decideAutosave。 */}
            <div className="settings-kit-row" data-settings-key="editor.autosave">
              <KitField
                as="label"
                title="自动保存（停手时）"
                description={
                  <>
                    当前标签停手 {AUTOSAVE_IDLE_MS / 1000} 秒后自动落盘，走的是与 Ctrl+S 完全同一条保存路（同样的写权限闸、保存告警、外部改动确认）。
                    有未决的保存告警 / 外部改动、或正显示 .kojo 预览时**不会**自动存。默认关
                  </>
                }
                control={
                  <Switch
                    checked={autosaveFiresOn(autosaveMode, 'idle')}
                    onChange={(c) => setAutosavePref(withAutosaveFlag(autosaveMode, 'idle', c))}
                    label="自动保存"
                  />
                }
              />
            </div>
            {/* 第二条触发（EDW-POLISH 2026-12-01）：切到别的窗口那一刻存一次；两枚开关互不影响 */}
            <div className="settings-kit-row" data-settings-key="editor.autosave.blur">
              <KitField
                as="label"
                title="自动保存（切窗口时）"
                description={
                  <>切到别的窗口 / 程序那一刻把当前标签存一次；护栏与保存路同上一条。</>
                }
                control={
                  <Switch
                    checked={autosaveFiresOn(autosaveMode, 'focus-loss')}
                    onChange={(c) => setAutosavePref(withAutosaveFlag(autosaveMode, 'focus-loss', c))}
                    label="切窗口时自动保存"
                  />
                }
              />
            </div>
            <RestoreSessionRow />
            <Suspense fallback={<div className="settings-kit-row" data-settings-key="general.settingsTransfer" />}>
              <SettingsTransferRowLazy />
            </Suspense>
            {/* 排版三行（P2-16）：折行 / 多光标修饰键 / 列选择。自订阅 layout-pref，
                壳层镜像行归 P2-14 的接线批——两边各占一小段，互不重排。 */}
            <LayoutPrefRows />
            {/* 查找词优先（FIND-STATE-PERSIST-B）：真源在 find-pref.ts，本页只排版。 */}
            <FindPrefRow />
            {/* 显示偏好八行（1020 编辑器体感批 + C-1b 的缩略图三态与界面字号）：
                真源在 editor-display-prefs.ts，本页只排版 */}
            <EditorDisplayRows />
          </div>

          {/* Kojo 2.0 档位（K2-CUTOVER-STAGE）：三态单选 + 每档人话 + 单文件破例清单（可撤）
              + 恢复出厂。组件自订阅切换控制器（不经壳层 props 镜像），切档后语言重挂与
              「需要重载窗口」提示都在它自己那一块里说清。 */}
          <Kojo2CutoverSettings />

          {/* 直连模式开关：仍经封存总闸控制——封存态不渲染（本功能尚未交付为常态） */}
          {!sealed ? (
            <div className="settings-group">
              <div role="heading" aria-level={4} className="settings-group-title">游戏目录写入</div>
              <div className="settings-kit-row" data-settings-key="editor.directMode">
                <KitField
                  as="label"
                  title="直连模式（就地编辑游戏目录）"
                  description="开启后，游戏目录里已获写权限的 .ERB 视为可直接编辑，不再逐个文件询问。写保护不变：写权限仍只来自你批准的可写目录。"
                  control={<Switch checked={directMode} onChange={setDirectMode} label="直连模式（就地编辑游戏目录）" />}
                />
              </div>
            </div>
          ) : null}
        </>
      ),
    },
    {
      // 片段页（EDW-POLISH）：卡片判据「片段可增删改且热刷新」的落地面。
      // 放在「编辑器」之后、「工作区」之前——它改的是编辑器行为。
      id: 'snippets',
      label: '片段',
      icon: 'code',
      // 懒加载（PS-10）：片段页只在真正点开「片段」时才进图；设置浮层本身是开机图成员。
      render: () => (
        <Suspense fallback={<p className="settings-hint">正在打开片段页…</p>}>
          <SnippetSettingsSection />
        </Suspense>
      ),
    },    {
      id: 'workspace',
      label: '工作区',
      // 工作区落点 → 收纳箱（icons.tsx 的 archive）：与「文件」页的 files 区分开，
      // 又比 trash 更像"存放的地方"而不是"删除"
      icon: 'archive',
      render: () => (
        <WorkspaceRootsSection
          roots={workspaceRoots}
          onRevoke={onRevokeWorkspaceRoot}
          onSetDefault={onSetWorkspaceDefaultRoot}
          onChooseLocation={onChooseWorkspaceLocation}
        />
      ),
    },
    {
      id: 'capabilities',
      label: '语言能力',
      // 能力矩阵 → 棋盘图标（icons.tsx 的 matrix）
      icon: 'matrix',
      render: () => <CapabilityMatrixSection />,
    },
    {
      id: 'market',
      label: '口上市场',
      // 与活动栏的市场入口同一枚图标（店面，用户反馈 3）；book 是教程入口的，不是市场的
      icon: 'store',
      render: () => {
        /* 口上市场：注册表来源（KM-9）。**只有一个可编辑项**——代理既不做输入框也不做开关
           （受众大多没有代理客户端；且 JS 递进来的代理等于把白名单作废，见 market-source.ts）。
           这一组的每条判据（能不能保存、显示哪句话、三态着色）都住在 `market-source.ts`；
           这里只做排版。派生量算不出来就得重复调纯函数，所以整组包在 `render` 这一个本地
           作用域里（原主体的 IIFE 换成 render 函数体，判据逐字不变）。 */
        const row = sourceRowUi(marketSource);
        const canSave = row.canEdit && !isDraftNoop(marketEndpointDraft, row.address);
        return (
          <div className="settings-group">
            <div role="heading" aria-level={4} className="settings-group-title">口上市场</div>

            {/* 生效地址是**读数**，不是占位符：默认态也把那串地址摊开给人看（可复制、长串折行）。
                不加 `<a>`、不冒充链接——这不是"点出去看看"的东西，是"我现在用的是哪一个"。
                折行与收缩这两条只能就地写：样式表此刻由另一条线在改，本行不越界（见 §分工边界）。 */}
            <div className="settings-row static">
              <span style={{ minWidth: 0 }}>
                包列表来源
                <span className={hintClassFor(row.statusTone)}>{row.statusText}</span>
                {row.address !== '' ? (
                  <span className="settings-hint" style={{ overflowWrap: 'anywhere' }} title={row.address}>
                    {row.address}
                  </span>
                ) : null}
              </span>
            </div>

            {/* 草稿行：填的是"改成别的地址"，不是当前值的复读机；Tab 顺序 = 草稿框 → 保存 → 恢复默认 */}
            <div className={`settings-row static has-field${row.canEdit ? '' : ' off'}`} data-settings-key="market.endpoint">
              <input
                className="settings-text"
                type="url"
                value={marketEndpointDraft}
                placeholder={MARKET_DEFAULT_INDEX_URL}
                spellCheck={false}
                aria-label="改成别的包列表地址"
                disabled={!row.canEdit}
                onChange={(e) => setMarketEndpointDraft(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === 'Enter' && canSave) void saveMarketEndpoint();
                }}
              />
              <span>
                改成别的地址
                <span className="settings-hint">
                  填一个新地址再点「保存」；不填就什么都不改。下载走系统网络设置，这里没有开关
                </span>
              </span>
              {/* 没改动 ⇒ 按钮本身不可点：禁用态就是"没什么可保存"最直白的表达，不用点完才知道 */}
              <button
                className="ghost small"
                disabled={!canSave}
                onClick={() => void saveMarketEndpoint()}
              >
                保存
              </button>
              {/* 覆盖态才出现的显式退路：点它 = 走既有 reset 通路回到默认，作者不必再猜"清空再保存" */}
              {row.showReset ? (
                <button
                  className="ghost small"
                  onClick={() => void resetMarketEndpoint()}
                >
                  恢复默认
                </button>
              ) : null}
            </div>

            {/* 回执独立成行、三态着色：成功、无改动、失败一眼能分，不再淹在说明文字的尾巴里 */}
            {row.note !== '' ? (
              <div className="settings-row static">
                <span className={hintClassFor(row.noteTone)} role="status">
                  {row.note}
                </span>
              </div>
            ) : null}
          </div>
        );
      },
    },
    {
      id: 'keybindings',
      label: '快捷键',
      icon: 'keyboard',
      render: () => <KeybindingsPage commands={commands} />,
    },
    {
      id: 'about',
      label: '关于',
      icon: 'info',
      render: () => (
        <>
          {/* 更新（REL-1 收尾 · REL-2 · UI 打磨批）：见 `UpdateSection` 的文件头 */}
          <UpdateSection
            appVersion={appVersion}
            updatePhase={updatePhase}
            updateStatusLine={updateStatusLine}
            runUpdateCheck={runUpdateCheck}
            installUpdate={installUpdate}
            openUpdateDialog={openUpdateDialog}
            onRestart={onRestart}
          />

          {/* 关于（REL-2）：开发者联系卡 + 意见反馈。外链用原生 <a target="_blank">——
              项目未装 opener/shell 插件，WebView2 会把新窗口请求交给系统默认浏览器，
              不为这事新增 Rust 依赖（最小改动面）。头像走本地打包资源（vite import 进
              构建产物），断网也能显示。 */}
          <div className="settings-group">
            <div role="heading" aria-level={4} className="settings-group-title">关于</div>
            <a
              className="settings-row settings-link"
              data-settings-key="about.developer"
              href="https://github.com/Poboking"
              target="_blank"
              rel="noreferrer"
            >
              <img
                className="settings-avatar"
                src={avatarUrl}
                alt=""
                width={32}
                height={32}
              />
              <span>
                Poboking
                <span className="settings-hint">开发者 · GitHub 主页</span>
              </span>
              <Icon name="popout" size={12} className="settings-link-icon" />
            </a>
            {/* 联系邮箱（2026-10-18 用户反馈 1）：贴开发者卡下面；原先那枚 15px 信封套在
                32px 圆标里，用户读着"图标太小、外面小圆圈突兀"⇒ 去掉圆标，只留一枚大小适中
                的 accent 信封，另给 32px 无框槽位与开发者卡的文字左轴对齐。mailto 不经
                WebView，直接交给系统邮件客户端；地址本身当主文案，方便直接读 / 抄。 */}
            <a className="settings-row settings-link" data-settings-key="about.contact" href={CONTACT_MAILTO}>
              <Icon name="mail" size={18} className="settings-link-mark" />
              <span>
                {CONTACT_EMAIL}
                <span className="settings-hint">联系邮箱 · 奇怪 Bug 与建议都可以直接邮件反馈</span>
              </span>
            </a>
            <a
              className="settings-row settings-link"
              data-settings-key="about.feedback"
              href="https://github.com/Poboking/kojo-editor/issues"
              target="_blank"
              rel="noreferrer"
            >
              <span>
                意见反馈
                <span className="settings-hint">问题与建议请到 GitHub Issues 提出</span>
              </span>
              <Icon name="popout" size={12} className="settings-link-icon" />
            </a>
            {/* 首启纸条的常驻入口（EDW-P0-ONBOARD）：先关设置浮层再开纸条，两层模态不叠 */}
            {props.onOpenDevNote !== undefined ? (
              <div className="settings-row static" data-settings-key="about.devnote">
                <span>
                  开发者的碎碎念
                  <span className="settings-hint">首次启动时那张纸条：开发进度说明与反馈方式</span>
                </span>
                <button
                  className="ghost small"
                  onClick={() => {
                    props.onClose();
                    props.onOpenDevNote?.();
                  }}
                >
                  打开纸条
                </button>
              </div>
            ) : null}
          </div>
        </>
      ),
    },
  ];

  // 只在桌面壳追加：浏览器调试壳没有 mcp_* 命令；测试环境仍返回既有 8 节（既有断言保持绿）。
  if (isTauri()) {
    sections.push({
      id: 'ai',
      label: 'AI 接入',
      icon: 'wand',
      render: () => (
        <Suspense fallback={<p className="settings-hint" role="status">正在装载 AI 接入面板…</p>}>
          {/* 批准面真源＝统一命令注册表：命令面板动作运行时投影成同名工具，
              只有把注册表 ID 传进去，人才能在「AI 接入」里逐项/全选批准全部能力。 */}
          <AiAccessSectionLazy candidateTools={commands.map((c) => c.id)} />
        </Suspense>
      ),
    });
  }
  return sections;
};

/**
 * 「缺省不进活动栏」的面板开关（用户 2026-10-27 反馈 5）。
 *
 * 抽成组件而不是内联 JSX 的理由与 `SugarViewRow` 同一条：这一行要订阅
 * `panel-visibility` 的显隐快照，而 `SETTINGS_SECTIONS` 是普通函数（在 `useMemo` 里调），
 * 里面不许用 hook。
 *
 * 开关 = 面板在不在活动栏里（不是"功能开关"）：关掉只是把入口收起来，面板代码与它的
 * 服务一条不动，所以这里不说"启用 / 禁用"，只说"显示"。
 *
 * ## 为什么这一行是写死的，而不是照插件清单动态铺开
 *
 * 设置页的锚点与搜索索引是**源码级双向闭合**的：`tests/settings-search.test.ts` 把
 * `src/ui` 下的 `.tsx` 整份读进来找锚点（**不剥注释**，所以这段说明里也不能摆一个完整的
 * 锚点示例串），只认字面量写法——带 `${` 或 `{` 的模板串一律不算数。
 * 口径是「新增一行设置 = 页面写死锚点 + 索引补同 key 条目，两步缺一即红」。
 * 动态 key 那条路走不通——它会让这一行**搜不到**，而"去设置里找"正是这件事的入口。
 *
 * 缺省收起的清单本身也是写死的一张小表（`panel-visibility.ts` 的
 * `HIDDEN_BY_DEFAULT_PANEL_IDS`），所以三处同步即可：**加一只可选面板 = 那张表加一个 id
 * ＋ 这里加一行 ＋ `settings-search.ts` 补一条**。名字与插件 `ui.panel` 贡献的 `title`
 * 同词，与设置页其余行的口径一致（本页不按插件清单动态生成文案）。
 */
function OptionalPanelRow(): ReactElement {
  const visible = usePanelVisibility();
  return (
    <div className="settings-group">
      <div role="heading" aria-level={4} className="settings-group-title">面板</div>
      <div className="settings-kit-row" data-settings-key="general.panel.kojo-xml">
        <KitField
          as="label"
          title="「口上 XML」面板"
          description="把口上数据搬进 XML 的工程才用得上；关掉只是收起活动栏入口，面板能力不动"
          control={
            <Switch
              checked={visible['kojo-xml'] !== false}
              onChange={(c) => setPanelVisible('kojo-xml', c)}
              label="「口上 XML」面板"
            />
          }
        />
      </div>
    </div>
  );
}

/**
 * 「双击 Shift 呼出全局搜索」那一行（2026-10-28 体验对等批）。
 *
 * 自订阅 `search-everywhere-pref.ts`（照 `OptionalPanelRow` / `TreeSitterRow` 先例：
 * 带订阅的行抽成组件，`SETTINGS_SECTIONS` 里不许用 hook）。关掉只是**摘掉那条呼出腿**——
 * `workbench.searchEverywhere` 命令仍在面板里（文案必须这么说，否则作者以为功能没了）。
 */
function DoubleShiftSearchRow(): ReactElement {
  const on = useDoubleShiftPref();
  return (
    <div className="settings-group">
      <div role="heading" aria-level={4} className="settings-group-title">搜索</div>
      <div className="settings-kit-row" data-settings-key="general.doubleShiftSearch">
        <KitField
          as="label"
          title="双击 Shift 呼出全局搜索"
          description="连按两下 Shift 打开「命令 / 文件 / 符号」一屏综合搜索（面板内 Alt+1..4 或 Ctrl+Tab 切范围）。关掉后仍可从命令面板搜「全局搜索」打开它，只是不再响应双击。"
          control={<Switch checked={on} onChange={setDoubleShiftPref} label="双击 Shift 呼出全局搜索" />}
        />
      </div>
    </div>
  );
}

/**
 * 启动恢复上次现场（EDW-WS-MODEL 2026-12-01）：真源是 session-store 的偏好键。
 * 默认关——静默打开一个项目是不可逆动作，必须是作者显式勾的选择。
 */
function RestoreSessionRow(): ReactElement {
  const [on, setOn] = useState(() => loadRestoreLastSession());
  return (
    <div className="settings-kit-row" data-settings-key="editor.restoreLastSession">
      <KitField
        as="label"
        title="启动时恢复上次会话"
        description="打开编辑器就直接回到上次的项目与标签；关掉则停在欢迎页，点「继续上次」才回。默认关。"
        control={
          <Switch
            checked={on}
            onChange={(c) => {
              setRestoreLastSession(c);
              setOn(c);
            }}
            label="启动时恢复上次会话"
          />
        }
      />
    </div>
  );
}

/**
 * `.kojo 预览` 那一行（LAU-3：预览与 kojo1 语法**一起封存**）。
 *
 * 抽成组件而不是内联 JSX 的理由只有一个：**这一行要订阅切流阶段**，而 `SETTINGS_SECTIONS`
 * 是普通函数（在 `useMemo` 里调，见下方 `SettingsPanel`），里面不许用 hook。本文件既有先例
 * （`TreeSitterRow` / `LayoutPrefRows` / `FindPrefRow`）都是这么把"带订阅的一行"摘出来的。
 *
 * 封存时的口径是**禁用而不清值**：`sugarViewOn` 是作者的偏好，退到 v1 档 / 双轨档就该照旧
 * 生效（用户 2026-10-27 口径「依旧保存进设置页里，开启 kojo1 才能开启」）。判据不在这里重写，
 * 读的仍是 `ui/kojo2-flag.ts::isKojoLegacySyntaxEnabled` 那一枚。
 */
function SugarViewRow(args: {
  readonly sugarViewOn: boolean;
  readonly applySugarViewPref: (on: boolean) => void;
}): ReactElement {
  const { sugarViewOn, applySugarViewPref } = args;
  const legacySyntaxOn = useSyncExternalStore(
    subscribeKojo2Cutover,
    isKojoLegacySyntaxEnabled,
    isKojoLegacySyntaxEnabled,
  );
  return (
    <KitField
      as="label"
      title=".kojo 预览"
      description={
        <>
          把游戏目录里的 .ERB 显示成中文表层写法（台词像剧本、条件成「如果 …：」）。
          只改显示、不改动文件。默认关；快捷键 Ctrl+Alt+T
          {legacySyntaxOn ? null : (
            <>
              <br />
              <span className="settings-hint">
                当前不可用：这一面投影的是 kojo1 写法，而 kojo1 已随「Kojo 2.0 档位」的
                2.0 默认档封存。退到 v1 档或双轨档即可再用——你的开关偏好没有被清掉
                {sugarViewOn ? '（现在是开着的，退档后立即生效）' : ''}。
              </span>
            </>
          )}
        </>
      }
      control={
        <Switch
          checked={sugarViewOn}
          onChange={applySugarViewPref}
          disabled={!legacySyntaxOn}
          label=".kojo 预览"
        />
      }
    />
  );
}

/**
 * 外观页的主题一行（2026-10 批：预览卡 + 跟随系统，替换掉原先的纯文字段控）。
 *
 * 两个读数都**就地自订阅** `theme-pref.ts`（房规先例见 `TreeSitterRow` / `LayoutPrefRows`：
 * 本线文件权限不覆盖壳层，且这里需要两枚值——落盘**选择**（含 'system'，决定卡的勾选与
 * 开关态）与解析后的**生效档**（跟随系统时摊开"现在是深色还是浅色"），单枚 props 镜像装不下）：
 * 写也只走偏好侧唯一入口——点卡 = 手选该档并同步更新手选备份；关开关 = 还原最近一次手选
 * （薄荷作为手选同样能被还原，它只是不参与系统深浅的回退）。
 * 配色分层见 `settings-appearance.css`：卡面 = 被预览档的代表色字面（跟着当前主题走就永远
 * 只像现在这一档，预览失去意义）；卡框 / 标签 / 选中环 = 当前主题 token，三档各自 AA。
 */
function ThemePickerSection(): ReactElement {
  const choice = useThemeChoice();
  const active = useThemePref();
  const following = choice === 'system';
  return (
    <div className="theme-picker" data-settings-key="appearance.theme">
      <div className="theme-picker-head">
        <span className="theme-picker-title">主题</span>
        <span className="settings-hint">
          {following
            ? `跟随系统深浅，当前生效：${THEME_LABELS[active]}；点任意一张卡即回到手动选择`
            : '点卡片换档，全场立即生效；只改显示、不动文件'}
        </span>
      </div>
      <div className="theme-cards" role="radiogroup" aria-label="主题">
        {THEME_IDS.map((id) => (
          <button
            key={id}
            type="button"
            role="radio"
            aria-checked={choice === id}
            className={`theme-card${choice === id ? ' is-selected' : ''}`}
            data-theme-card={id}
            onClick={() => setThemeChoice(id)}
          >
            {/* 预览画面：一小块"纸面 + 两行字 + 一条高亮"——纯几何小块，读屏跳过 */}
            <span className="theme-card-preview" aria-hidden="true">
              <span className="theme-card-line theme-card-line-wide" />
              <span className="theme-card-line theme-card-line-accent" />
              <span className="theme-card-line theme-card-line-dim" />
            </span>
            <span className="theme-card-name">
              {THEME_LABELS[id]}
              {following && active === id ? <span className="theme-card-now">当前</span> : null}
            </span>
          </button>
        ))}
      </div>
      <div className="settings-kit-row" data-settings-key="appearance.followSystem">
        <KitField
          as="label"
          title="跟随系统"
          description={
            <>
              打开后按系统的深浅自动在深色 / 浅色之间切换，你在系统里改主题，这里当场跟着换；
              薄荷 / One Dark / Rosé Pine / Synthwave '84 这四套深色只走手动，不会跟着系统切过去。
              关掉即回到最近一次手动选的档位。只改显示、不动文件
            </>
          }
          control={<Switch checked={following} onChange={setFollowSystem} label="跟随系统" />}
        />
      </div>
    </div>
  );
}

/**
 * 结构解析器那一行（TSIT-M1，实验特性）。
 *
 * 自订阅 `tree-sitter-pref.ts`（与 `LayoutPrefRows` 同一形态：读与写都就地走
 * localStorage 真源，不往 `ShellLayout.tsx` 加一条 props 镜像）。
 * 作者面文案三条硬要求：① 不写引擎名（写「结构解析器」）；② 说清它只改显示；
 * ③ 说清**默认关**与"它自己会退回原样并说一声"——实验特性不许让人以为没生效是自己看错。
 */
function TreeSitterRow(): ReactElement {
  const on = useTreeSitterPref();
  return (
    <div className="settings-kit-row" data-settings-key="editor.treeSitter">
      <KitField
        as="label"
        title="结构解析器辅助（实验）"
        description={
          <>
            另用一条结构解析的路子判断 .kojo 的块边界与行类型，据此着色、折叠，并在块头后回车时多缩一档；
            原有的配色与折叠仍在，这一层只往上加。解析器出问题就自动退回原来的样子，并在右下角说一声。
            只改显示、不动文件；<strong>实验特性，默认关</strong>
          </>
        }
        control={<Switch checked={on} onChange={setTreeSitterPref} label="结构解析器辅助（实验）" />}
      />
    </div>
  );
}

/**
 * 排版三行（P2-16）：折行三选一 / 多光标修饰键二选一 / 列选择开关。
 *
 * 自订阅 `layout-pref.ts`（`useSyncExternalStore`）而不走壳层 props 镜像：壳层那批
 * always-mounted 的偏好 effect 归 P2-14 的接线批，本线不越界改 `ShellLayout.tsx`；
 * 读与写都就地走同一份 localStorage 真源（`semantic-color-pref.ts` 订阅表同款）。
 * 设置页一翻即时生效——EditorPane 订同一张表，回调只补发这三个键。
 */
/* -------------------------- 项目覆盖（EDW-P7，工作区覆盖层） -------------------------- */

/**
 * 覆盖表版本：换项目 / 改覆盖 / 取消覆盖都会 bump。写入口只落 localStorage 并广播，
 * 订阅即刻回填到本页（不需要重开设置页）。
 */
function useOverridesEpoch(): number {
  return useSyncExternalStore(subscribeWorkspaceOverrides, workspaceOverridesVersion, workspaceOverridesVersion);
}

/** 这一项在当前项目里有没有覆盖记录 */
function isProjectOverridden(key: WorkspaceOverrideKey): boolean {
  return workspaceOverrideFor(key) !== undefined;
}

/**
 * 分层写入口（本页所有可覆盖行的 `onPick` 都走这里）：
 * 本项目覆盖过这一项 ⇒ 写覆盖；没覆盖过 ⇒ 照旧写全局（老行为逐字不变）。
 */
function writeScoped(key: WorkspaceOverrideKey, value: string | number, writeGlobal: () => void): void {
  if (isProjectOverridden(key)) setWorkspaceOverride(key, value);
  else writeGlobal();
}

/**
 * 「跟随全局 / 仅本项目」控件（EDW-P7，用户 2026-12-01 拍板口径）：
 *
 * - **不复制第二套设置页**：就挂在现有行身上，一行一个，状态与操作都在这里；
 * - 没开项目（欢迎页 / 无活动工作区）⇒ 整块不渲染——没有"本项目"可言，硬渲染只会骗人；
 * - `current` 由行传进来，是**该行此刻显示的生效值**：「仅本项目」= 把当前取值钉成本项目
 *   覆盖，画面不跳一下，语义也直白（钉的是你正看着的东西）；
 * - 「恢复全局」= **删覆盖记录**（用户口径：绝不把当前全局值复制进项目层，否则以后改全局
 *   这一项就永远影响不到本项目了）。
 */
function ProjectScope({
  settingKey,
  current,
}: {
  readonly settingKey: WorkspaceOverrideKey;
  readonly current: string | number;
}): ReactElement | null {
  useOverridesEpoch();
  if (activeWorkspaceRoot() === null) return null;
  const overridden = isProjectOverridden(settingKey);
  return (
    <span className="settings-scope" data-scope-key={settingKey} data-scope-state={overridden ? 'project' : 'global'}>
      <span className={`settings-scope-state${overridden ? ' on' : ''}`}>
        {overridden ? '仅本项目' : '跟随全局'}
      </span>
      <button
        type="button"
        className="settings-scope-btn"
        title={
          overridden
            ? '删掉本项目的覆盖记录，这一项重新跟随全局设置'
            : '把当前取值钉成本项目的覆盖；别的项目不受影响'
        }
        onClick={() => {
          if (overridden) clearWorkspaceOverride(settingKey);
          else setWorkspaceOverride(settingKey, current);
        }}
      >
        {overridden ? '恢复全局' : '仅本项目'}
      </button>
    </span>
  );
}

/**
 * 缩进的项目级一行（EDW-P7）：缩进在全局设置页没有对应项——它的既有真源是**按文件**存的
 * 档位（状态栏点一下记一份）。项目覆盖在这里的语义是「**没单独存过档位的文件**的回落值」，
 * 所以这一行只写项目层：选了就是本项目的缩进规范，清掉就回落到按文件 / Tab 缺省。
 */
function IndentOverrideRow(): ReactElement {
  useOverridesEpoch();
  const hasProject = activeWorkspaceRoot() !== null;
  const current = projectIndentChoice();
  return (
    <div className="settings-row static" data-settings-key="editor.indentation">
      <span className="theme-segment" role="radiogroup" aria-label="项目缩进">
        {INDENT_CHOICES.map((choice: IndentChoice) => (
          <button
            key={String(choice)}
            type="button"
            role="radio"
            aria-checked={current === choice}
            aria-disabled={!hasProject}
            className={`theme-seg-btn${current === choice ? ' on' : ''}`}
            title={hasProject ? '' : '先打开一个项目，才能设项目的缩进规范'}
            onClick={() => {
              if (!hasProject) return;
              setWorkspaceOverride('editor.indentation', choice);
            }}
          >
            {indentLabel(choice)}
          </button>
        ))}
      </span>
      <span>
        项目缩进
        <span className="settings-hint">
          这个工作区里**没单独设过缩进的文件**默认用哪一档：「Tab」或 2 / 4 / 8 个空格。
          同一项目里仍可给单个文件另设（状态栏那格），那里的选择压在这一层之上。
          {hasProject ? null : ' 打开项目后可用'}
          {hasProject && current !== null ? (
            <button type="button" className="settings-scope-btn" onClick={() => clearWorkspaceOverride('editor.indentation')}>
              清除本项目缩进
            </button>
          ) : null}
        </span>
      </span>
    </div>
  );
}

function LayoutPrefRows(): ReactElement {
  // 生效值 = 全局偏好 ⊕ 本项目覆盖（EDW-P7）。分段勾选、行内状态都看这一份；
  // 订阅同样是"生效"的（全局改 / 换项目 / 改覆盖 / 取消覆盖 都会回填本页）。
  const pref = useSyncExternalStore(subscribeEffectiveLayoutPref, loadEffectiveLayoutPref, loadEffectiveLayoutPref);
  return (
    <>
      <IndentOverrideRow />
      {/* 折行：三选一分段（复用主题分段那套 class，不造第二种分段控件）。
          缺省「跟随体量档」= 今天的行为：5,000 行以内开、50,000 行以上自动关。 */}
      <div className="settings-row static" data-settings-key="editor.wordWrap">
        <span className="theme-segment" role="radiogroup" aria-label="折行">
          {WORD_WRAP_CHOICES.map((c) => (
            <button
              key={c.value}
              type="button"
              role="radio"
              aria-checked={pref.wordWrap === c.value}
              className={`theme-seg-btn${pref.wordWrap === c.value ? ' on' : ''}`}
              onClick={() => writeScoped('editor.wordWrap', c.value, () => saveWordWrapPref(c.value))}
            >
              {c.label}
            </button>
          ))}
        </span>
        <span>
          折行
          <ProjectScope settingKey="editor.wordWrap" current={pref.wordWrap} />
          <span className="settings-hint">
            长行留在窗内折行，还是伸出窗外横向滚动。跟随体量档：5,000 行以内开着，
            50,000 行以上自动关（那一档折行会拖慢滚动）；强制开 / 强制关则所有文件一个样。
            只改显示、不动文件
          </span>
        </span>
      </div>
      {/* 多光标修饰键：二选一分段。缺省 Ctrl/Cmd 的理由写在 layout-pref.ts 模块头。 */}
      <div className="settings-row static" data-settings-key="editor.multiCursor">
        <span className="theme-segment" role="radiogroup" aria-label="多光标修饰键">
          {MULTI_CURSOR_CHOICES.map((c) => (
            <button
              key={c.value}
              type="button"
              role="radio"
              aria-checked={pref.multiCursorModifier === c.value}
              className={`theme-seg-btn${pref.multiCursorModifier === c.value ? ' on' : ''}`}
              onClick={() => saveMultiCursorModifierPref(c.value)}
            >
              {c.label}
            </button>
          ))}
        </span>
        <span>
          多光标修饰键
          <span className="settings-hint">
            按住哪个键点击正文，一次点出多个光标，几处一起改。默认 Ctrl/Cmd——Alt 是输入法
            切换的高发键，中文作者容易撞手势；习惯 Alt+点击的作者选 Alt 即可。只改操作方式、不动文件
          </span>
        </span>
      </div>
      {/* 列选择：布尔开关，缺省关（与 Monaco 自己的缺省一致 ⇒ 今天的行为逐字不变）。 */}
      <label className="settings-row" data-settings-key="editor.columnSelection">
        <Switch checked={pref.columnSelection} onChange={(c) => saveColumnSelectionPref(c)} label="列选择" />
        <span>
          列选择
          <span className="settings-hint">按住鼠标左键竖直拖动，按方块选出一列，几行一起改。默认关</span>
        </span>
      </label>
    </>
  );
}

/**
 * 查找词优先一行（FIND-STATE-PERSIST-B，2026-10-21）：三选一分段，形态照 `LayoutPrefRows`
 * ——真源在 `find-pref.ts`，这里只排版；编辑器实例订同一张表即时生效，不用重开文件。
 */
function FindPrefRow(): ReactElement {
  const pref = useFindSeedPref();
  return (
    <div className="settings-row static" data-settings-key="editor.findSeed">
      <span className="theme-segment" role="radiogroup" aria-label="查找词优先">
        {FIND_SEED_CHOICES.map((c) => (
          <button
            key={c.value}
            type="button"
            role="radio"
            aria-checked={pref === c.value}
            className={`theme-seg-btn${pref === c.value ? ' on' : ''}`}
            onClick={() => saveFindSeedPref(c.value)}
          >
            {c.label}
          </button>
        ))}
      </span>
      <span>
        查找词优先
        <span className="settings-hint">
          按下查找后，查找框先填哪个词。默认「仅用选中文字」：选中一段文字再按查找，框里就是这段；
          光标停在某个词上不算选中，框里保持上次记住的词（每个文件各记各的，重启也认）。
          「总是用光标或选区」连光标所在的词也会取；「从不」只认上次记住的词。
          只改查找框先填的词、不动文件
        </span>
      </span>
    </div>
  );
}

/**
 * 「工作区」一节：作品位置清单 + 默认落点单选 + 撤销自选根
 * （2026-10-27 撤销批 / 2026-11-03 默认工作区批）。
 *
 * 为什么要有这一节：自选项目位置是**常驻**授权（跟应用走，不随项目关闭收回），
 * 收窄之后常驻可写根只到作品目录，但"某个自选根还挂在清单上"这件事本身必须看得见、
 * 撤得掉——否则作者把游戏目录误选成项目位置后，没有任何 UI 能把那笔授权退回去。
 * 2026-11-03 起这一节还回答「新建的作品默认落在哪」：**只在清单里挑一条**当默认，
 * 不在这里扩权（扩大授权仍是目录对话框那一条通道，铁律 6）。
 *
 * 形态是刻意的**最小可用**：
 * - 一列单选点 = 默认落点（内置那条恒在首位）；点内置那条 = 清除设定；
 * - 「选择其他文件夹…」走 `io.chooseWorkspaceRoot`：对话框与登记绑在同一个 Rust 命令里，
 *     选定即授权、并直接把那一条设成默认（作者的意图就是"以后都放这儿"）；
 * - 每个自选根一颗「撤销」，点了先变成「确认撤销 / 取消」两步（不可逆动作不设一键；
 *     本页没有通用确认弹窗，就地把按钮换成两枚是最小代价的两步确认）；
 * - 设定过但现在读不到的位置**照列**（徽标「当前不可用」+ 单选点禁用 + 一句落点说明），
 *     失效不静默（铁律 4），但绝不假装它还是默认；
 * - 失败原因（根里还有作品 / 内置位置 / 名单外路径 / 平台不支持）由内核与平台给的中文
 *     原文**原样上屏**，错误挂在对应行下面，不弹窗、不静默。
 *
 * 服务不可用（浏览器调试壳，`roots()` 抛）时壳层传空数组/缺席 ⇒ 这一节给一句人话，
 * 不伪造任何根。
 */
const WS_DEFAULT_GROUP_NAME = 'workspace-default-root';

/** 组尾「选择其他文件夹…」那一条的回执（取消不给回执：什么都没变就是答案） */
const WS_PICK_ROW_KEY = '__pick__';

function WorkspaceRootsSection(args: {
  readonly roots?: readonly WorkspaceLocationRow[];
  readonly onRevoke?: (root: string) => Promise<void>;
  readonly onSetDefault?: (root: string) => Promise<void>;
  readonly onChooseLocation?: () => Promise<string | null>;
}): ReactElement {
  const { roots, onRevoke, onSetDefault, onChooseLocation } = args;
  /** 正在二次确认的那一行（null = 没有待确认的撤销） */
  const [confirming, setConfirming] = useState<string | null>(null);
  /** 正在撤销的那一行（按钮转圈即禁用，避免连点重复调平台命令） */
  const [busy, setBusy] = useState<string | null>(null);
  /** 正在写入默认设定的那一行（同一时刻整组单选点都锁住，防连点写两笔） */
  const [savingDefault, setSavingDefault] = useState<string | null>(null);
  /** 目录对话框开着（按钮转圈；对话框是平台侧模态，这里只挡重复点击） */
  const [picking, setPicking] = useState(false);
  /** 上一次操作的失败原因（`root` 为 `WS_PICK_ROW_KEY` 时挂在组尾那一条下面） */
  const [failure, setFailure] = useState<{ readonly root: string; readonly message: string } | null>(
    null,
  );

  if (roots === undefined || roots.length === 0) {
    return (
      <div className="settings-group">
        <div role="heading" aria-level={4} className="settings-group-title">作品位置</div>
        <div className="settings-row static">
          <span>
            暂时读不到工作区位置
            <span className="settings-hint">
              当前环境没有工作区服务（例如浏览器调试壳）。桌面版里这里会列出软件自带的位置、你自选过的作品位置，并把其中一枚标成默认。
            </span>
          </span>
        </div>
      </div>
    );
  }

  const revoke = (root: string): void => {
    if (onRevoke === undefined) return;
    setBusy(root);
    setFailure(null);
    void onRevoke(root).then(
      () => {
        setBusy(null);
        setConfirming(null);
      },
      (e: unknown) => {
        setBusy(null);
        setFailure({ root, message: e instanceof Error ? e.message : String(e) });
      },
    );
  };

  /** 设为默认落点（内核只接受命中清单的那几条；拒因原文上屏） */
  const setDefault = (root: string): void => {
    if (onSetDefault === undefined) return;
    setSavingDefault(root);
    setFailure(null);
    void onSetDefault(root).then(
      () => setSavingDefault(null),
      (e: unknown) => {
        setSavingDefault(null);
        setFailure({ root, message: e instanceof Error ? e.message : String(e) });
      },
    );
  };

  /** 「选择其他文件夹…」：选定即授权，紧接着把那一条设成默认；取消 = 什么都不变 */
  const pickLocation = (): void => {
    if (onChooseLocation === undefined) return;
    setPicking(true);
    setFailure(null);
    void onChooseLocation().then(
      async (picked) => {
        setPicking(false);
        if (picked === null) return;
        if (onSetDefault === undefined) return;
        try {
          await onSetDefault(picked);
        } catch (e: unknown) {
          setFailure({
            root: WS_PICK_ROW_KEY,
            message: `位置已经授权，但没能设成默认：${e instanceof Error ? e.message : String(e)}`,
          });
        }
      },
      (e: unknown) => {
        setPicking(false);
        setFailure({ root: WS_PICK_ROW_KEY, message: e instanceof Error ? e.message : String(e) });
      },
    );
  };

  const hintFor = (row: WorkspaceLocationRow): string => {
    if (!row.available) {
      return '这个位置现在读不到（移动硬盘没插上，或授权已撤销）。新建的作品暂时落在上面标着「默认」的那一条；重新授权同一个文件夹后，这里会自动沿用回来，不用重设一遍。';
    }
    if (row.isBuiltin) {
      return '软件自带的数据位置，一直在清单首位，不能撤销。选它就是把默认落点清回出厂状态。';
    }
    // 自选行分两种读法：此刻**就是**落点的那一条要说清"撤掉它之后新建的作品去哪儿"，
    // 否则作者只能按下去试一次才知道（内核那侧的口径见 `revokeRoot` / `defaultRoot`）。
    if (row.isDefault) {
      return '你在目录对话框里自选并授权的位置，也是现在新建作品的落点。里面还有作品时撤销会被拦下；真的撤掉后，新建的作品回到软件自带的位置——这条设定保留，重新授权同一个文件夹就自动沿用回来。';
    }
    return '你在目录对话框里自选并授权的位置。选中它，以后新建的作品都放这儿；撤销后这里不再是作品落点（里面的作品会先拦下撤销，不会变成只读）。';
  };

  return (
    <div className="settings-group settings-ws">
      <div role="heading" aria-level={4} className="settings-group-title">作品位置</div>
      <div className="settings-ws-lead" id="settings-ws-lead">
        新建的作品默认落在下面<b>选中</b>的那一条。自选的文件夹只是落点：真正可写的是里面建出来的作品目录，不是这个文件夹本身。
      </div>
      <div
        className="settings-ws-roots"
        role="radiogroup"
        aria-label="默认作品位置"
        aria-describedby="settings-ws-lead"
        data-settings-key="workspace.defaultRoot"
      >
        {roots.map((row) => {
          const pending = confirming === row.path;
          const working = busy === row.path;
          const saving = savingDefault === row.path;
          const rowFailure = failure !== null && failure.root === row.path ? failure.message : null;
          return (
            <div
              className="settings-ws-root"
              key={row.path}
              data-workspace-root={row.path}
              data-ws-default={row.isDefault ? '1' : '0'}
              data-ws-available={row.available ? '1' : '0'}
            >
              <KitRadio
                name={WS_DEFAULT_GROUP_NAME}
                value={row.path}
                checked={row.isDefault}
                disabled={!row.available || onSetDefault === undefined || savingDefault !== null}
                label={`把默认作品位置设为 ${row.path}`}
                onChange={(on) => {
                  if (on && !row.isDefault) setDefault(row.path);
                }}
              >
                <span className="settings-ws-root-title">
                  <span className="settings-ws-root-path">{row.path}</span>
                  {row.isBuiltin ? <span className="settings-ws-badge">内置</span> : null}
                  {row.isDefault ? <span className="settings-ws-badge is-on">默认</span> : null}
                  {!row.available ? (
                    <span className="settings-ws-badge is-off">当前不可用</span>
                  ) : null}
                  {saving ? <span className="settings-ws-badge is-busy">设定中…</span> : null}
                </span>
                <span className="settings-hint">{hintFor(row)}</span>
              </KitRadio>
              {row.available && !row.isBuiltin ? (
                <span className="settings-ws-ops">
                  {pending ? (
                    <>
                      <button
                        className="primary small"
                        onClick={() => revoke(row.path)}
                        disabled={working || onRevoke === undefined}
                      >
                        {working ? '撤销中…' : '确认撤销'}
                      </button>
                      <button
                        className="ghost small"
                        onClick={() => setConfirming(null)}
                        disabled={working}
                      >
                        取消
                      </button>
                    </>
                  ) : (
                    <button
                      className="ghost small"
                      onClick={() => {
                        setFailure(null);
                        setConfirming(row.path);
                      }}
                      disabled={onRevoke === undefined}
                    >
                      撤销
                    </button>
                  )}
                </span>
              ) : null}
              {rowFailure !== null ? (
                <span className="settings-hint is-err" role="alert">
                  {rowFailure}
                </span>
              ) : null}
            </div>
          );
        })}
      </div>

      <div className="settings-row static" data-settings-key="workspace.addLocation">
        <span>
          想放到别的文件夹
          <span className="settings-hint">
            弹出系统目录对话框：选定即授权这个文件夹成为作品落点，并直接把它设为默认位置。取消则什么都不变。
          </span>
          {failure !== null && failure.root === WS_PICK_ROW_KEY ? (
            <span className="settings-hint is-err" role="alert">
              {failure.message}
            </span>
          ) : null}
        </span>
        <button
          className="ghost small"
          onClick={pickLocation}
          disabled={onChooseLocation === undefined || picking}
        >
          {picking ? '等待选择…' : '选择其他文件夹作为作品位置…'}
        </button>
      </div>
    </div>
  );
}

/** 右面板（tabpanel）的稳定 id：导航栏每项 aria-controls 指过来 */
const SETTINGS_PANEL_ID = 'settings-nav-panel';
const tabIdOf = (id: SettingsSectionId): string => `settings-nav-tab-${id}`;

/**
 * 设置浮层（壳层私有，不经 `ui.overlay` 槽——设置项全是容器与显示语义）。
 *
 * 外壳形态（b/kbset/1017）：抬头「设置」+ 左分类导航栏 + 右分节面板 + 页脚。九组条目的
 * 文案、class、DOM 结构逐行照搬自原长滚动列，只是拆挂到 `SETTINGS_SECTIONS` 各自的节下。
 * 本文件除「看哪一节」的 `active` 外不含任何状态与副作用：偏好读写时机仍由壳层那批
 * always-mounted 的 effect 决定，Esc 关窗仍由壳层全局键盘承接。
 */
export function SettingsPanel(props: SettingsPanelProps): ReactElement {
  const { onClose, initialSection = 'general', exiting = false } = props;
  const navRef = useRef<HTMLDivElement>(null);
  /** 唯一允许的内部状态：当前看哪一节（不落盘、不影响任何偏好） */
  const [active, setActive] = useState<SettingsSectionId>(initialSection);
  /* ---------------- 设置搜索（1020 编辑器体感批） ---------------- */
  const [query, setQuery] = useState('');
  const [modifiedOnly, setModifiedOnly] = useState(false);
  /** 跳转意图（`n` 只为让"同一个结果点两次"也能重放一次高亮） */
  const [jump, setJump] = useState<{ readonly key: string; readonly n: number } | null>(null);
  const jumpSeqRef = useRef(0);
  const searchRef = useRef<HTMLInputElement>(null);
  /** 右键菜单动作的回执（重置此项 / 复制设置 ID / 复制为 JSON 的成败都说一句） */
  const [menuNote, setMenuNote] = useMenuNote();
  const searching = query.trim() !== '' || modifiedOnly;
  const results = useMemo(
    () => searchSettings(query, { modifiedOnly }),
    [query, modifiedOnly],
  );
  const modifiedCount = settingsModifiedCount();

  // 面板按节 remount ⇒ 本 effect 跑在新一节的 DOM 之后，能真正找到那一行。
  // 「AI 接入」是唯一走动态边的节：切到这里时 Suspense 还没解析，锚点要等懒 chunk 挂载后
  // 才出现，只查一次会静默落空。故带一段有上限的重试（50ms × 40 = 2s），找到即停。
  useEffect(() => {
    if (jump === null) return;
    const hits = document.querySelectorAll('.settings-nav-panel [data-hit="1"]');
    for (const prev of hits) prev.removeAttribute('data-hit');
    const selector = `.settings-nav-panel [data-settings-key="${jump.key}"]`;
    let timer: ReturnType<typeof setTimeout> | undefined;
    let tries = 0;
    const land = (): boolean => {
      const el = document.querySelector<HTMLElement>(selector);
      if (el === null) return false; // 该节里没有这一行 / 动态边还没挂上
      // 老壳与 happy-dom 可能没有 scrollIntoView：跳转不该把整页设置打炸。
      if (typeof el.scrollIntoView === 'function') el.scrollIntoView({ block: 'center' });
      void el.offsetWidth; // 重排一次，CSS 入场动画才会重放（同一个目标连点两次）
      el.setAttribute('data-hit', '1');
      return true;
    };
    if (land()) return;
    const retry = (): void => {
      if (land()) return;
      if (++tries >= 40) return; // 超时就安静放弃：切节本身已经是可见反馈，不假报成功
      timer = setTimeout(retry, 50);
    };
    timer = setTimeout(retry, 50);
    return () => {
      if (timer !== undefined) clearTimeout(timer);
    };
  }, [jump]);

  /* ---------------- 右键菜单接线（1023 覆盖面批 · 设置页） ---------------- */
  // 面（`settings`）在 `settings-menu.ts` 模块顶层登记（本组件 import 它 ⇒ 同属本面板的懒 chunk）；
  // 这里只交接线桥——「搜索同类设置」要写的是本组件的搜索框状态，菜单侧不碰它的实现。
  useEffect(() => {
    registerSettingsMenuBridge({
      searchSection: (label) => {
        setModifiedOnly(false);
        setQuery(label);
        searchRef.current?.focus();
      },
      note: (line) => setMenuNote(line),
    });
    return () => registerSettingsMenuBridge(null);
  }, [setMenuNote]);

  /**
   * 字体可用性判定的空闲预热（见 `warmFontPresence` 的头注）。
   *
   * 为什么在**面板打开时**而不是进「外观 / 编辑器」时：这两行不在首节，作者总要过一次
   * 左导航；趁看「通用」的这几百毫秒把两行档位表的家族量完，进节时就是纯缓存命中
   * ——既没有 168ms 长任务，也不会出现"先不标注、过一会儿补上"的跳动。
   * 分片粒度 = 一枚家族（`warmFontPresence` 里每个任务只量一枚，跨档位重名只量一次）。
   */
  useEffect(() => {
    warmFontPresence([...CODE_FONT_PRESETS, ...UI_FONT_PRESETS]);
  }, []);

  /**
   * 点遮罩关设置——**只认左键**。
   *
   * 右键在遮罩上按一下，若也走关窗，就会「先关掉设置、再弹出一个压在空页面上的右键菜单」；
   * 右键是开菜单的手势，关窗留给左键（判据 `isPrimaryButton`，与教程/各浮层同一口径）。
   */
  const closeOnBackdrop = (e: ReactMouseEvent<HTMLDivElement>): void => {
    if (!isPrimaryButton(e)) return;
    onClose();
  };

  const pickResult = (entry: SettingsSearchEntry): void => {
    // 「AI 接入」只在桌面壳注册（唯一走动态边的节）。浏览器调试壳里搜到 ai.* 条目时，
    // 旧逻辑会 setActive('ai') 后落回第 0 节——看着像点空了却一声不吭（铁律 4）。
    // 这里给一句明确回执并且不切节：找得到 ≠ 到得了，两件事都要说清。
    if (entry.section === 'ai' && !isTauri()) {
      setMenuNote('「AI 接入」需要桌面壳：当前环境没有这一节');
      return;
    }
    setActive(entry.section);
    if (entry.key !== undefined) setJump({ key: entry.key, n: ++jumpSeqRef.current });
  };

  const onSearchKeyDown = (e: ReactKeyboardEvent<HTMLInputElement>): void => {
    if (isComposingEvent(e.nativeEvent, false)) return; // 输入法候选窗要用这些键
    if (e.key === 'Escape') {
      // 有查询时 Esc 只清查询，不顺手关掉整页设置（口径与快捷键页搜索框一致）
      if (query !== '') {
        e.preventDefault();
        e.stopPropagation();
        setQuery('');
        return;
      }
    }
    if (e.key === 'ArrowDown' && results.length > 0) {
      e.preventDefault();
      pickResult(results[0]!);
      searchRef.current?.blur();
    }
  };

  /* 节的清单 + **只构建当前这一节**（2026-10-25 设置页性能批）。
     此前这里是 `.map((sec) => ({ sec, el: sec.render() }))`：为了判「哪一节是空的」，
     把七节的 JSX 元素树**全搭一遍**，再用掉其中一节。导航栏只需要 id / label / icon，
     另外六节没有任何理由被构造——实测那部分是每次渲染的固定成本（敲一次键也付一遍）。
     现在：`sections` 只造对象与闭包；`activeEl` 只为当前节调一次 `render()`。
     两个 `useMemo` 都以 **props 的身份**为界：在设置页里敲搜索词不改 props ⇒ 两份都命中
     ⇒ `activeEl` 引用不变 ⇒ React 对整节子树 bailout，敲字只重排右侧搜索结果列。 */
  const sections = useMemo(() => SETTINGS_SECTIONS(props), [props]);
  const rawIndex = sections.findIndex((sec) => sec.id === active);
  const activeIndex = rawIndex >= 0 ? rawIndex : 0;
  const activeSection: SettingsSection | undefined = sections[activeIndex];
  const activeEl = useMemo(() => (activeSection ? activeSection.render() : null), [activeSection]);

  if (!activeSection || activeEl === null) {
    // 理论上到不了这里（七节 render 恒非 null，由 tests/settings-panel-lazy-sections.test.ts 钉住）；
    // 防御性渲染一个可关闭的空壳，绝不白屏。
    return (
      <div className={`overlay-backdrop${exiting ? ' ov-closing' : ''}`} onMouseDown={closeOnBackdrop}>
        <div className={`overlay-host settings-host${exiting ? ' ov-exiting' : ''}`} role="dialog" aria-modal="true" aria-label="设置" data-context-surface="settings" onMouseDown={(e) => e.stopPropagation()}>
          <div className="wizard">
            <h3 className="settings-title">设置</h3>
          </div>
        </div>
      </div>
    );
  }

  /* 方向键漫游：↑↓（及 ←→）在栏内移动焦点并即时切节（roving tabindex，口径同活动栏 / 标签条）。
     Enter/Space 由 <button> 原生激活，Tab 原样让位——nextRovingIndex 对非漫游键返回 null。 */
  const onNavKeyDown = (e: ReactKeyboardEvent<HTMLButtonElement>, index: number): void => {
    const next = nextRovingIndex(index, sections.length, e.key);
    if (next === null) return;
    e.preventDefault();
    const entry = sections[next];
    if (!entry) return;
    setActive(entry.id);
    const tabs = navRef.current?.querySelectorAll<HTMLButtonElement>('[role="tab"]');
    tabs?.[next]?.focus();
  };

  return (
    <div className={`overlay-backdrop${exiting ? ' ov-closing' : ''}`} onMouseDown={closeOnBackdrop}>
      <div className={`overlay-host settings-host${exiting ? ' ov-exiting' : ''}`} role="dialog" aria-modal="true" aria-label="设置" data-context-surface="settings" onMouseDown={(e) => e.stopPropagation()}>
        {/* 右上 ✕：与遮罩点击、页脚「完成」同一个 onClose 入口；Esc 仍走壳层全局键盘（modal 栈） */}
        <button
          type="button"
          className="settings-nav-close"
          aria-label="关闭设置"
          onClick={() => onClose()}
        >
          <Icon name="close" size={16} />
        </button>

        <div className="wizard">
          <h3 className="settings-title">设置</h3>

          {/* 设置搜索（1020 编辑器体感批）：抬头下面一整行，跨左右两列。
              「已修改」只统计**有真源读数**的条目（判据见 settings-search.ts），
              没登记判据的行不会冒充"已改"。
              井本体 = ui-kit `KitSearchField`（1026 C1-b 三处接入之一）：放大镜与清空钮
              全落进井内（真机缺陷「图标在输入框外沿」随旧结构一并消失），「已修改」胶囊
              走右侧动作槽；外壳 `.settings-searchbar` 只留行位与下缘留白。 */}
          <div className="settings-searchbar">
            <KitSearchField
              icon={<Icon name="search" size={14} />}
              inputRef={searchRef}
              type="search"
              value={query}
              onChange={setQuery}
              placeholder="搜索设置项…"
              ariaLabel="搜索设置项"
              onKeyDown={onSearchKeyDown}
              onClear={() => {
                setQuery('');
                searchRef.current?.focus();
              }}
              clearLabel="清空搜索"
              clearIcon={<Icon name="close" size={14} />}
              actions={
                <button
                  type="button"
                  className={`settings-search-modified${modifiedOnly ? ' on' : ''}`}
                  aria-pressed={modifiedOnly}
                  onClick={() => setModifiedOnly((v) => !v)}
                >
                  已修改{modifiedCount > 0 ? ` (${modifiedCount})` : ''}
                </button>
              }
            />
          </div>

          {/* 左导航栏 + 右分节面板：抬头/页脚 flex:none 永不滚走，只有面板这一列在滚 */}
          <div className="settings-nav-split">
            {searching ? (
              <div className="settings-nav-bar settings-results-col" role="listbox" aria-label="设置搜索结果">
                <div className="settings-results-count dim" role="status">
                  {modifiedOnly && query.trim() === ''
                    ? `已修改 ${results.length} 项`
                    : `${results.length} 项匹配`}
                </div>
                {results.length === 0 ? (
                  <div className="settings-results-empty dim">
                    {modifiedOnly ? '没有已修改的设置项' : '没有匹配的设置项'}
                  </div>
                ) : (
                  results.map((r) => (
                    <button
                      key={r.id}
                      type="button"
                      role="option"
                      aria-selected={r.section === active}
                      className={`settings-result${r.section === active ? ' on' : ''}`}
                      onClick={() => pickResult(r)}
                    >
                      <span className="settings-result-label">{r.label}</span>
                      <span className="settings-result-meta dim">
                        {r.sectionLabel}
                        {settingsEntryModified(r) ? <span className="settings-result-badge">已改</span> : null}
                      </span>
                    </button>
                  ))
                )}
              </div>
            ) : (
            <div
              className="settings-nav-bar"
              role="tablist"
              aria-label="设置分类"
              aria-orientation="vertical"
              ref={navRef}
            >
              {sections.map((sec, i) => (
                <button
                  key={sec.id}
                  type="button"
                  role="tab"
                  id={tabIdOf(sec.id)}
                  aria-selected={i === activeIndex}
                  aria-controls={SETTINGS_PANEL_ID}
                  tabIndex={i === activeIndex ? 0 : -1}
                  className={`settings-nav-item${i === activeIndex ? ' on' : ''}`}
                  onClick={() => setActive(sec.id)}
                  onKeyDown={(e) => onNavKeyDown(e, i)}
                >
                  <Icon name={sec.icon} size={16} className="settings-nav-icon" />
                  <span className="settings-nav-label">{sec.label}</span>
                </button>
              ))}
            </div>
            )}

            {/* key={节 id} ⇒ 切节时面板整块重建，滚动位置天然归零（每节各自独立滚动，
                不共享一条滚到一半的滚动条），无需额外 effect。
                `activeEl` 的引用在 props 不变时恒定 ⇒ 过滤输入不重建这一节（见上方 useMemo）。 */}
            <div
              className="settings-nav-panel"
              id={SETTINGS_PANEL_ID}
              role="tabpanel"
              aria-labelledby={tabIdOf(activeSection.id)}
              tabIndex={0}
              key={activeSection.id}
            >
              <div className="settings-body">{activeEl}</div>
            </div>
          </div>

          {/* 单一页脚行，且沿用全站模态房规：primary 恒等于推荐项、排在最右 */}
          <div className="settings-footer">
            {menuNote !== null ? (
              <span
                className={`page-menu-note settings-menu-note${isFailureNote(menuNote) ? ' is-error' : ''}`}
                role="status"
              >
                {menuNote}
              </span>
            ) : null}
            <button className="primary small" onClick={() => onClose()}>
              完成
            </button>
          </div>
        </div>
      </div>
    </div>
  );
}

/* ==========================================================================================
 * 格式化规则开关（P2-14）——本组件是**追加段**：不改动 / 重排上方任何既有行，只在这里
 * 自成一枚小组件 + 编辑器带里的一格 <FormatRulesRows />。
 *
 * 为什么自带状态（破例于"设置页只放值与回调"的房规）：既有开关的镜像值住在常驻的
 * `ShellLayout`（本批文件权限不覆盖它），而这两条开关的**全部读方**（格式化 provider 组
 * 请求时、保存链路落盘前）都是**现读 localStorage**（`loadFormatRulesPref`），没有任何
 * 闭包旧值可漂——挂载时读一次、写入即落盘即回显，行为与"ShellLayout 持镜像"逐字等价。
 * 挂载即读 = 设置页每次打开都拿到最新值，与既有开关的开窗重读同口径。
 * ========================================================================================== */
function FormatRulesRows(): ReactElement {
  const [rules, setRules] = useState<FormatRules>(() => loadFormatRulesPref());
  const commit = (patch: Partial<FormatRules>): void => {
    const next: FormatRules = { ...rules, ...patch };
    setRules(next);
    saveFormatRulesPref(next);
  };
  return (
    <>
      <div className="settings-kit-row" data-settings-key="editor.formatRuleFullWidth">
        <KitField
          as="label"
          title="折算全角空格"
          description={
            <>
              手动整理（Shift+Alt+F）与保存时整理，都把行首缩进与注释里的全角空格
              折成半角；关闭后全角空格一律原样保留，台词正文里的全角空格本来就不动。
              默认开
            </>
          }
          control={
            <Switch
              checked={rules.fullWidthSpace}
              onChange={(on) => commit({ fullWidthSpace: on })}
              label="折算全角空格"
            />
          }
        />
      </div>
      <div className="settings-kit-row" data-settings-key="editor.formatRuleIndent">
        <KitField
          as="label"
          title="统一 .kojo 缩进写法"
          description={
            <>
              手动整理与保存时整理，都把 .kojo 文件的行首空白重排成统一的写法（制表符或
              4 个空格，取文件里多数派）；关闭后行首空白一字不动。默认开
            </>
          }
          control={<Switch checked={rules.indent} onChange={(on) => commit({ indent: on })} label="统一 .kojo 缩进写法" />}
        />
      </div>
    </>
  );
}

/* ==========================================================================================
 * 编辑器显示偏好八行（1020 编辑器体感批，用户反馈项 10；C-1b 加缩略图三态与界面字号）——
 * 本组件是**追加段**：
 * 不改动 / 重排上方任何既有行，自成一枚小组件 + 编辑器带里的一个 `<EditorDisplayRows />`。
 *
 * 与 `FormatRulesRows` / `LayoutPrefRows` 同一形态：真源住在 `editor-display-prefs.ts`
 * （localStorage + 订阅表），本页挂载时现读、写入即落盘即回显，不往常驻的 `ShellLayout`
 * 加一条 props 镜像。生效路径也唯一：EditorPane 的 create options、三个落档写入点与偏好
 * 订阅回调都只 spread 同一份补丁（见 `editor-display-prefs.ts` 头注）。
 *
 * 缺省值 = 这批改动之前硬编码的那几份读数 ⇒ 没动过设置的作者，读代码时逐字不变
 * （有意变化两处：长文与 `.kojo` 正文/预览不再画缩略图，那一条正是 C-1b 要灭的噪声；
 * 行高缺省 0（自动 19px）→ 1.5（21px），C2 的 CJK 阅读面，迁移口径见 `editor-display-prefs.ts`）。
 * ========================================================================================== */

/**
 * 行高三档（C2）：值**直接从 `editor-display-prefs` 的 `LINE_HEIGHT_PRESETS` 搬**，
 * 本页不抄第二份数字（缺省也是那一份的 1.5）。标签只给档名——实际像素是"字号 × 倍数"，
 * 把某个字号下的像素值印在按钮上，字号一改就成了假精确；倍数写在下面那行说明里。
 */
const LINE_HEIGHT_CHOICES: readonly { value: number; label: string }[] = LINE_HEIGHT_PRESETS.map(
  (preset) => ({ value: preset.value, label: preset.label }),
);

/** 值 = Monaco 的登记名；标签 = 作者面（"boundary" 这种词不上屏） */
const RENDER_WHITESPACE_CHOICES: readonly { value: RenderWhitespacePref; label: string }[] = [
  { value: 'none', label: '不显示' },
  { value: 'boundary', label: '词首尾' },
  { value: 'selection', label: '选区内' },
  { value: 'trailing', label: '行尾' },
  { value: 'all', label: '全部' },
];

const LINE_NUMBERS_CHOICES: readonly { value: LineNumbersPref; label: string }[] = [
  { value: 'on', label: '常规' },
  { value: 'off', label: '关闭' },
  { value: 'relative', label: '相对' },
  { value: 'interval', label: '隔行' },
];

/** 缩略图三态（C-1b）：「跟随」是新缺省——长文与 .kojo 正文不画，普通代码文件照旧画 */
const MINIMAP_CHOICES: readonly { value: MinimapPref; label: string }[] = [
  { value: 'follow', label: '自动' },
  { value: 'on', label: '常开' },
  { value: 'off', label: '关闭' },
];

/** 界面字号缩放三档（%）：只管外壳文字，不动编辑器正文字号 */
const UI_FONT_SCALE_CHOICES: readonly { value: UiFontScalePref; label: string }[] = [
  { value: 100, label: '标准' },
  { value: 110, label: '略大' },
  { value: 125, label: '更大' },
];

/** 二选一时用「分段」还是「开关」：取值多于两个才分段，两个就用开关（少一种控件形态） */
function Segmented<T extends string | number>(args: {
  ariaLabel: string;
  value: T;
  choices: readonly { value: T; label: string }[];
  onPick: (v: T) => void;
}): ReactElement {
  return (
    <span className="theme-segment" role="radiogroup" aria-label={args.ariaLabel}>
      {args.choices.map((c) => (
        <button
          key={String(c.value)}
          type="button"
          role="radio"
          aria-checked={args.value === c.value}
          className={`theme-seg-btn${args.value === c.value ? ' on' : ''}`}
          onClick={() => args.onPick(c.value)}
        >
          {c.label}
        </button>
      ))}
    </span>
  );
}

function EditorDisplayRows(): ReactElement {
  // `pref` = 全局那份（「恢复默认」的改动计数与字体草的草稿都以它为准）；
  // `shown` = 生效值（全局 ⊕ 本项目覆盖），行里显示的档位与写入的落层按它走（EDW-P7）。
  const pref = useEditorDisplayPrefs();
  const shown = useSyncExternalStore(
    subscribeEffectiveDisplayPrefs,
    loadEffectiveDisplayPrefs,
    loadEffectiveDisplayPrefs,
  );
  const [fontDraft, setFontDraft] = useState<string>(pref.fontFamily);
  const modifiedCount = modifiedEditorDisplayKeys(pref).length;
  // 生效链唯一入口：radio 勾哪档、预览用哪条栈，全看 resolve 结果（不是存的原值）
  const codeResolved = resolveCodeFontStack(pref);
  const fontChecker = useMemo(() => domFontPresenceChecker(), []);
  // 草稿与生效值同源：改完偏好（含另一处「恢复默认」）后把输入框拉回真值，
  // 免得页面上同时存在"框里一个字体、编辑器另一个字体"两个真相
  useEffect(() => {
    setFontDraft(pref.fontFamily);
  }, [pref.fontFamily]);
  const fontDirty = fontDraft !== pref.fontFamily;
  const applyFont = (): void => {
    // 应用自定义文本 = 显式选自定义档（清洗后可能回落空串 ⇒ 不生效，框里显示的是真源）
    const next = saveEditorDisplayPrefs({
      fontFamily: fontDraft,
      codeFontPreset: fontDraft.trim() !== '' ? CUSTOM_CODE_FONT_PRESET_ID : 'default',
    });
    setFontDraft(next.fontFamily);
  };
  return (
    <>
      <div className="settings-row static" data-settings-key="editor.uiFontScale">
        <Segmented
          ariaLabel="界面字号缩放"
          value={pref.uiFontScale}
          choices={UI_FONT_SCALE_CHOICES}
          onPick={(v) => saveEditorDisplayPrefs({ uiFontScale: v })}
        />
        <span>
          界面字号
          <span className="settings-hint">
            标签页、侧栏、面板标题这些界面文字的大小（中文元信息在标准档下偏小时选一档）。
            只管界面，不改正文里代码的字号——那一格在上面的「正文字号」，两条各走各的。
            选「标准」就是本来的样子；深浅三套主题与「减弱动效」都不受影响。默认标准
          </span>
        </span>
      </div>
      <div className="settings-row static" data-settings-key="editor.lineHeight">
        <Segmented
          ariaLabel="行高"
          value={shown.lineHeight}
          choices={LINE_HEIGHT_CHOICES}
          onPick={(v) =>
            writeScoped('editor.lineHeight', v, () => saveEditorDisplayPrefs({ lineHeight: v }))
          }
        />
        <span>
          行高
          <ProjectScope settingKey="editor.lineHeight" current={shown.lineHeight} />
          <span className="settings-hint">
            一行占多高。三档都是「按字号算的倍数」（紧凑 1.35× / 舒适 1.5× / 宽松 1.7×）——
            上面把正文字号改大改小，行距跟着一起走，不会出现「字放大了、行贴死了」。
            默认舒适（14px 字号下约 21px，中日文台词读起来不粘连）；紧凑档就是改造前的观感。
            只改显示、不动文件
          </span>
        </span>
      </div>
      <div className="settings-row static" data-settings-key="editor.renderWhitespace">
        <Segmented
          ariaLabel="空白符显示"
          value={shown.renderWhitespace}
          choices={RENDER_WHITESPACE_CHOICES}
          onPick={(v) =>
            writeScoped('editor.renderWhitespace', v, () => saveEditorDisplayPrefs({ renderWhitespace: v }))
          }
        />
        <span>
          空白符显示
          <ProjectScope settingKey="editor.renderWhitespace" current={shown.renderWhitespace} />
          <span className="settings-hint">
            把空格与制表符画出来，方便看出「行尾多打了一个空格」「缩进混用了空格」。
            「行尾」只看每行末尾那一串；全角空格无论哪一档都会照标（那是保存前的确认防线）。
            默认不显示
          </span>
        </span>
      </div>
      <div className="settings-row static" data-settings-key="editor.lineNumbers">
        <Segmented
          ariaLabel="行号显示方式"
          value={pref.lineNumbers}
          choices={LINE_NUMBERS_CHOICES}
          onPick={(v) => saveEditorDisplayPrefs({ lineNumbers: v })}
        />
        <span>
          行号
          <span className="settings-hint">
            左边那一列数字怎么给。「相对」= 当前行是 1、其余按离它几行；「隔行」= 每隔五行标一次。
            默认常规
          </span>
        </span>
      </div>
      <div className="settings-row static" data-settings-key="editor.minimap">
        <Segmented
          ariaLabel="缩略图"
          value={shown.minimap}
          choices={MINIMAP_CHOICES}
          onPick={(v) => writeScoped('editor.minimap', v, () => saveEditorDisplayPrefs({ minimap: v }))}
        />
        <span>
          缩略图
          <ProjectScope settingKey="editor.minimap" current={shown.minimap} />
          <span className="settings-hint">
            右侧那条整文件的纵览。「自动」= 只在读代码时画，读 .kojo 台词与 .kojo 预览时不画
            （中日文正文在那条上只是一竖彩色噪点，找段落靠左侧大纲与「转到行」更准）；
            「常开」= 无论读什么都画；「关闭」= 整条不画。超过 5 万行的文件无论选哪档都不画
            （那一档它太贵）。默认自动
          </span>
        </span>
      </div>
      <label className="settings-row" data-settings-key="editor.inlayHints">
        <Switch
          checked={pref.inlayHints}
          onChange={(on) => saveEditorDisplayPrefs({ inlayHints: on })}
          label="行内提示"
        />
        <span>
          行内提示
          <span className="settings-hint">
            在代码行里补一小段灰字（比如调用处补上形参名）。嫌挤可以整条关掉；
            超过 5,000 行的文件本来就不补。默认开
          </span>
        </span>
      </label>
      {/* `stacked`：字体选择器展开后自己就是整行内容，没有右轴控件列。
          不许退回两列栅格——标签 span 固定占 1/1，控件 div 无格位会被自动塞进第 2 列。 */}
      <div className="settings-row static stacked" data-settings-key="editor.fontFamily">
        <span>
          编程字体
          <span className="settings-hint">
            编辑器与比对窗的字面；连字恒关、全角恒占两列（数据编辑器口径，档位只换字形不换规矩）
          </span>
        </span>
        <FontPresetControl
          presets={CODE_FONT_PRESETS}
          customId={CUSTOM_CODE_FONT_PRESET_ID}
          resolved={codeResolved}
          checker={fontChecker}
          group="code-font-preset"
          ariaLabel="编程字体"
          onPick={(id) =>
            saveEditorDisplayPrefs(
              id === CUSTOM_CODE_FONT_PRESET_ID ? { codeFontPreset: id } : { codeFontPreset: id, fontFamily: '' },
            )
          }
          customDraft={fontDraft}
          onCustomDraft={setFontDraft}
          onApplyCustom={applyFont}
          customDirty={fontDirty}
          onClearCustom={() => saveEditorDisplayPrefs({ fontFamily: '', codeFontPreset: 'default' })}
          canClearCustom={pref.fontFamily !== EDITOR_DISPLAY_PREF_DEFAULT.fontFamily || pref.codeFontPreset !== 'default'}
          placeholder="选「自定义」时填一个字体名（如 Consolas）"
          note="默认档已内置 Nordwand Mono Air；其余档位仍是开源字体家族名清单，本机装了就生效、没装自动落到栈后面的面（展开清单里逐档标着）。自定义文本非空时说了算（旧口径原样）。只改显示、不动文件"
        />
      </div>
      {modifiedCount > 0 ? (
        <div className="settings-row static">
          <button className="ghost small" onClick={() => resetEditorDisplayPrefs()}>
            恢复这 {modifiedCount} 项默认
          </button>
          <span className="settings-hint">
            只把上面这几项显示偏好放回默认，编辑器正文字号、编辑器缩放与折行不在这次恢复里
          </span>
        </div>
      ) : null}
    </>
  );
}

/* ==========================================================================================
 * 字体档位控件（视觉批十二 L20；2026-11-05 开源字体扩展批 + 同日 UI 收束批）。
 * 「编程字体」与「界面字体」两行同款形态，真源全在 `font-presets.ts`（表 / 解析 / 判定），
 * 本页只排版并调 `saveEditorDisplayPrefs`。
 *
 * **形态口径（收束批）**：上一版把 20+ 档做成「字样纸 + 检索 + 筛选 chip + 两列卡片网格 +
 * 徽章 + 独立自定义井」，等于在设置行里塞了一个自带版式的字体商店，跟设置页其它行割裂。
 * 这一版退回成**一个普通设置控件**：与 `KitSelect` / `.settings-stepper` 同款的一行凹井
 * （当前生效字样 + 档位名 + 折叠箭头），点开才在**同一个井里**展开单列行式清单——发丝线
 * 分行、左侧 accent 竖条标选中、无卡片描边 / 无阴影 / 无彩色胶囊 / 无工具栏。收起时只占一行，
 * 与上下设置项同一节奏；全局设置检索（settings-search.ts）负责定位，控件内不再自带搜索。
 *
 * 可见性口径（铁律 4：不许静默）：
 * - radio 上勾的是 **resolve 出的生效档**，不是原始存值——老用户存过非空自定义文本 ⇒
 *   勾显在「自定义」（那是兼容红线：文本赢档位，不许把自定义吃掉）；
 * - 存的档位 id 不在表里 ⇒ 勾显在回落档，并在控件下方用一行 hint 明说"回落了"；
 * - 行尾按**主打面**逐档标"已装 / 缺装 / 检测中 / 判定不了"（细字 + 一枚小点，不再用徽章），
 *   缺哪几张写在 title 里；判定 API 拿不到 ⇒ 明说"判定不了"，不假装"都装了"；
 * - 清单每行预览按**各自那条栈**渲染，井里的大字样按**生效栈**渲染——都是真正所见即所得。
 *
 * 点非自定义档会连旧自定义文本一起清掉（`fontFamily: ''`）：文本优先于档位，
 * 留着它这档就永远不生效——显式点选是用户意志，这不是"吃掉自定义"，是替换自定义。
 * 点完即收起清单（普通下拉的读法），设置页立刻回到原来的高度。
 * ========================================================================================== */

interface FontPresetControlArgs {
  readonly presets: readonly FontPreset[];
  readonly customId: string;
  /** 生效链解析结果（栈 + 生效档 + 请求档 + 回落事实），来自 `resolveCodeFontStack` / `resolveUiFontStack` */
  readonly resolved: ResolvedFontStack;
  readonly checker: FontPresenceChecker | null;
  /** radio 组的 DOM name（两行各一枚，互不串组） */
  readonly group: string;
  readonly ariaLabel: string;
  readonly onPick: (id: string) => void;
  readonly customDraft: string;
  readonly onCustomDraft: (value: string) => void;
  readonly onApplyCustom: () => void;
  readonly customDirty: boolean;
  readonly onClearCustom: () => void;
  readonly canClearCustom: boolean;
  readonly placeholder: string;
  readonly note: string;
}

/* ==========================================================================================
 * 字体可用性判定缓存（2026-10-25 设置页性能批）
 *
 * `checkFontStackPresence` 对栈里每一枚具体家族要按三把泛尺各量一次宽（canvas measureText），
 * 一个档位栈五六个成员 ⇒ 一次进节的实测长任务 **168ms**（profile selfTime 归因
 * `ui/font-presets.ts` 329.8ms，量尺核在 `measureFontPresence`）。而各档位的栈大量重名
 * （Segoe UI / Microsoft YaHei UI 反复出现），每次进节又从头量一遍。
 *
 * 纪律（判据本身一个字没改，改的只是"什么时候量"）：
 * ① **缓存键 = 家族名**（= 需要检测的成员集合的最小单位；会话内字体环境不变，量一次就够）。
 *    不用"档位 id / 索引"当键：那会把"栈改了但 id 没改"读成命中，静默说谎。
 * ② **渲染期只读缓存、绝不量**：没量过的家族按"未知"处理（不标注），进节先出内容，
 *    谁也不会为了一次判定白屏或卡住输入。
 * ③ 量在**面板打开后的空闲分片**里做（8ms 一片，可中断），每片结束后 bump 一次版本号，
 *    `FontPresetControl` 订阅它 ⇒ 检测完标注自然点亮。
 * 判定器拿不到（node / 老壳）⇒ 与从前逐字一致：不标注（缓存永远空）。
 * ========================================================================================== */

/** 家族名 → 本机是否装着（会话级；判据来源仍是 font-presets.ts 的 measureFontPresence） */
const fontPresenceCache = new Map<string, boolean>();
/** 空闲预热用的判定器（`domFontPresenceChecker()` 每次调用都建 canvas，只建一次） */
let warmChecker: FontPresenceChecker | null | undefined;

/** 缓存版本号：预热每推进一片就 +1，订阅者据此重渲染（标注"点亮"的唯一信号） */
let presenceVersion = 0;
const presenceListeners = new Set<() => void>();

function subscribePresence(listener: () => void): () => void {
  presenceListeners.add(listener);
  return () => {
    presenceListeners.delete(listener);
  };
}

const presenceVersionNow = (): number => presenceVersion;

function bumpPresence(): void {
  presenceVersion += 1;
  for (const listener of presenceListeners) listener();
}

function warmPresenceChecker(): FontPresenceChecker | null {
  if (warmChecker === undefined) warmChecker = domFontPresenceChecker();
  return warmChecker;
}

/**
 * 量一枚家族并写进缓存（**只在预热分片里调用**，渲染期一律不调）。
 *
 * 量法仍是 `checkFontStackPresence`（判据唯一来源），只是把"栈"换成**单成员栈**去问——
 * 于是缓存与分片的粒度都是"一枚家族"，跨档位重名的家族只量一次。
 */
function measureFamily(family: string, checker: FontPresenceChecker): void {
  if (fontPresenceCache.has(family)) return;
  const entries = checkFontStackPresence(family, checker);
  fontPresenceCache.set(family, entries?.[0]?.present ?? true);
}

/**
 * 一个栈里**已判定为缺装**的家族名（纯缓存读，渲染期调用，O(成员数)）。
 * 没量过的家族 = 未知 ⇒ 不标注（`undefined !== false`），进节因此不会被判定拖住。
 */
function missingFamiliesOf(stack: string): string[] {
  if (stack === '') return [];
  return fontStackConcreteMembers(stack).filter((family) => fontPresenceCache.get(family) === false);
}

/** 空闲回调（没有 requestIdleCallback 的环境退回 setTimeout，语义相同：让出当前帧） */
function onIdle(callback: () => void): void {
  const idle = (globalThis as { requestIdleCallback?: (cb: () => void, opts?: { timeout: number }) => number })
    .requestIdleCallback;
  if (typeof idle === 'function') idle(callback, { timeout: 500 });
  else setTimeout(callback, 0);
}

/**
 * 分片预热：把两行档位表里**所有具体家族**按 8ms 一片量完（已缓存的跳过），每片结束 bump
 * 一次版本号让标注点亮。可中断：预算到点就换任务，输入永远不会被它占住。
 *
 * 为什么按时间预算而不是"一任务一枚家族"：`setTimeout` 每次都有约 4ms 的排程下限，
 * 三十来枚家族一枚一任务光排程就上百毫秒。
 * 为什么不再排空闲回调续片：空闲回调若在同一个 deadline 里被连续调度，浏览器会把好几片
 * 挤进**同一个任务**（实测挤成一条 75ms 长任务，与本意相反）；`setTimeout` 一定换任务。
 */
function warmFontPresence(presets: readonly FontPreset[]): void {
  const checker = warmPresenceChecker();
  if (checker === null) return; // 判定不了：不白花时间，也永远不会点亮（口径同改动前）
  const unique = new Set<string>();
  for (const preset of presets) for (const family of fontStackConcreteMembers(preset.stack)) unique.add(family);
  const queue = [...unique].filter((family) => !fontPresenceCache.has(family));
  if (queue.length === 0) return;
  const now = (): number => (typeof performance === 'undefined' ? 0 : performance.now());
  let index = 0;
  const step = (): void => {
    const startedAt = now();
    while (index < queue.length) {
      measureFamily(queue[index++]!, checker);
      if (now() - startedAt >= 8) break; // 一片最多 8ms（单枚量不完的那一次不切）
    }
    bumpPresence(); // 这一片的结果点亮出去（订阅者重渲染，标注出现）
    if (index < queue.length) setTimeout(step, 0);
  };
  onIdle(step); // 首片落在面板刚打开后的空闲时段，不跟首帧抢
}

/** 行尾状态：主打面装没装（整条栈里系统兜底缺谁都不影响这一档"能用"，所以看的是 family）。
 *  收束批把胶囊徽章换成「一枚细点 + 短标签」，长解释全放 title——信息不丢，视觉不抢字样。 */
type FontOptionTone = 'ok' | 'missing' | 'pending' | 'unknown' | 'none';

interface FontOptionStatus {
  readonly tone: FontOptionTone;
  readonly label: string;
  readonly detail: string;
}

/** 纯缓存读，渲染期不量任何字宽；判定不了 / 还没量到都不许说成"已装" */
function fontOptionStatus(p: FontPreset, stack: string, checker: FontPresenceChecker | null): FontOptionStatus {
  if (p.family === '') {
    return { tone: 'none', label: '', detail: p.note };
  }
  if (checker === null) {
    return {
      tone: 'unknown',
      label: '判定不了',
      detail: '此环境量不到字体宽度，缺装与否判定不了（选择本身照常生效）',
    };
  }
  const installed = fontPresenceCache.get(p.family);
  if (installed === undefined) {
    return { tone: 'pending', label: '检测中', detail: `正在量 ${p.family} 的字宽` };
  }
  const missing = missingFamiliesOf(stack);
  if (!installed) {
    return {
      tone: 'missing',
      label: '缺装',
      detail: `本机没装 ${p.family}，选它会自动落到栈后面的面${missing.length > 1 ? `（这条栈共缺 ${missing.length} 张：${missing.join('、')}）` : ''}`,
    };
  }
  if (missing.length > 0) {
    return {
      tone: 'ok',
      label: '已装',
      detail: `栈里另有 ${missing.length} 张未装：${missing.join('、')}；会自动落到后面的面`,
    };
  }
  return { tone: 'ok', label: '已装', detail: '这条栈里每一张面都在本机' };
}

function FontPresetControl(a: FontPresetControlArgs): ReactElement {
  // 订阅缓存版本：预热每推进一片就重渲染一次，行尾的缺装标注与「已装」读数随之点亮
  const version = useSyncExternalStore(subscribePresence, presenceVersionNow, presenceVersionNow);
  // 收起时只占一行；展开的清单住在**同一个井里**，不是另一个面板
  const [open, setOpen] = useState(false);
  const effective = a.presets.find((p) => p.id === a.resolved.presetId);
  const openCount = a.presets.filter((p) => p.license !== '').length;
  const installedCount = useMemo(
    () => a.presets.filter((p) => p.family !== '' && fontPresenceCache.get(p.family) === true).length,
    // version 进依赖：预热每点亮一片，井上的读数跟着走
    [a.presets, version],
  );

  const fellBackNotice =
    a.resolved.fellBack && a.resolved.requestedPresetId !== a.resolved.presetId
      ? a.presets.some((p) => p.id === a.resolved.requestedPresetId)
        ? a.resolved.presetId === a.customId
          ? `自定义文本当前生效，覆盖了所选的「${a.resolved.requestedPresetId}」档——这是旧口径的兼容红线（文本赢）；展开清单另选一档会连文本一起换掉`
          : `存的字体档位「${a.resolved.requestedPresetId}」取不到栈，当前生效的是「${a.resolved.presetId}」档——重新选一档即可覆盖`
        : `存的字体档位「${a.resolved.requestedPresetId}」不在列表里，当前生效的是「${a.resolved.presetId}」档——重新选一档即可覆盖`
      : null;

  /** 每行自己的预览栈：自定义 / 跟随档没有表内栈，用草稿或当前生效栈顶上 */
  const previewStackOf = (p: FontPreset): string =>
    p.stack !== '' ? p.stack : a.customDraft.trim() !== '' ? a.customDraft : a.resolved.stack;

  return (
    <div className="font-picker" data-open={open ? '1' : '0'}>
      {/* 当前值：一行凹井，与 KitSelect / .settings-stepper 同一门控件语言。
          大字预览按生效栈渲染，是这一行真正的主角，档位名退到右侧细字。 */}
      <button
        type="button"
        className="font-picker-current"
        aria-expanded={open}
        onClick={() => setOpen((v) => !v)}
      >
        <span
          className="font-picker-current-preview"
          style={{ fontFamily: a.resolved.stack }}
          data-font-preview={a.group}
        >
          {FONT_PREVIEW_SAMPLE}
        </span>
        <span className="font-picker-current-side">
          <span className="font-picker-current-name">{effective?.label ?? a.resolved.presetId}</span>
          <span className="font-picker-current-sub">
            {a.presets.length} 款 · 开源 {openCount}
            {a.checker !== null ? ` · 已装 ${installedCount}` : ''}
          </span>
        </span>
        <span className="font-picker-chevron" aria-hidden="true">
          <Icon name="chevron-down" size="sm" />
        </span>
      </button>

      {open ? (
        <div className="font-picker-list" role="radiogroup" aria-label={a.ariaLabel}>
          {a.presets.map((p) => {
            const stack = previewStackOf(p);
            const status = fontOptionStatus(p, stack, a.checker);
            return (
              <KitRadio
                key={p.id}
                className="font-picker-option"
                name={a.group}
                value={p.id}
                checked={a.resolved.presetId === p.id}
                onChange={() => {
                  a.onPick(p.id);
                  setOpen(false); // 点完即收起：普通下拉的读法，设置页立刻回到原来的高度
                }}
                label={p.label}
              >
                {/* 每行按自己的栈渲染：一眼比得出全角、汉字与 != -> :: 的形状差异 */}
                <span className="font-picker-option-sample" style={{ fontFamily: stack }}>
                  {FONT_PREVIEW_SAMPLE}
                </span>
                <span className="font-picker-option-meta">
                  <span className="font-picker-option-name">{p.label}</span>
                  <span className="font-picker-option-sub">
                    {p.family !== '' ? p.family : '按偏好里的栈'} · {p.license !== '' ? p.license : '内置'}
                  </span>
                </span>
                <span className="font-picker-option-state" data-tone={status.tone} title={status.detail}>
                  {status.label}
                </span>
              </KitRadio>
            );
          })}

          {/* 自定义仍是旧口径那条自由文本，作为清单最后一行——不另起一个带框的井 */}
          <div className="font-picker-option font-picker-custom">
            <span className="font-picker-custom-label" title="手填家族名；非空时它赢过档位（旧口径原样保留）">
              自定义
            </span>
            <input
              type="text"
              className="settings-font-input"
              value={a.customDraft}
              placeholder={a.placeholder}
              aria-label={`${a.ariaLabel}自定义字体栈`}
              onChange={(e) => a.onCustomDraft(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === 'Enter') {
                  e.preventDefault();
                  a.onApplyCustom();
                }
              }}
            />
            {/* 房规（沿用旧行）：没改动 ⇒ 按钮不可点；坏值由清洗层回落，不静默假装生效 */}
            <button className="ghost small" disabled={!a.customDirty} onClick={a.onApplyCustom}>
              应用
            </button>
            <button className="ghost small" disabled={!a.canClearCustom} onClick={a.onClearCustom}>
              用回内置
            </button>
          </div>
        </div>
      ) : null}

      {/* 回落 / 判定不了都不静默，但用设置页自己的 hint 说话，不另造一块带底色的回执条 */}
      {fellBackNotice !== null ? (
        <span className="settings-hint font-picker-notice">{fellBackNotice}</span>
      ) : null}
      {a.checker === null ? (
        <span className="settings-hint font-picker-notice">
          此环境量不到字体宽度，缺装与否判定不了（选择本身照常生效）
        </span>
      ) : null}
      <span className="settings-hint">{a.note}</span>
    </div>
  );
}

/** 「外观」节的界面字体行：自订阅偏好（照 `TreeSitterRow` 先例，零 props） */function UiFontRow(): ReactElement {
  const pref = useEditorDisplayPrefs();
  const resolved = resolveUiFontStack(pref);
  const checker = useMemo(() => domFontPresenceChecker(), []);
  const [draft, setDraft] = useState<string>(pref.uiFontFamily);
  // 草稿与生效值同源（同编程字体行的房规）：偏好一变就把框拉回真值
  useEffect(() => {
    setDraft(pref.uiFontFamily);
  }, [pref.uiFontFamily]);
  return (
    <div className="settings-row static stacked" data-settings-key="appearance.uiFontFamily">
      <span>
        界面字体
        <span className="settings-hint">
          与编辑器正文字号（「正文字号」那格）两条轴：这里管字形，那里管大小
        </span>
      </span>
      <FontPresetControl
        presets={UI_FONT_PRESETS}
        customId={CUSTOM_UI_FONT_PRESET_ID}
        resolved={resolved}
        checker={checker}
        group="ui-font-preset"
        ariaLabel="界面字体"
        onPick={(id) =>
          saveEditorDisplayPrefs(
            id === CUSTOM_UI_FONT_PRESET_ID ? { uiFontPreset: id } : { uiFontPreset: id, uiFontFamily: '' },
          )
        }
        customDraft={draft}
        onCustomDraft={setDraft}
        onApplyCustom={() => {
          const next = saveEditorDisplayPrefs({
            uiFontFamily: draft,
            uiFontPreset: draft.trim() !== '' ? CUSTOM_UI_FONT_PRESET_ID : 'system',
          });
          setDraft(next.uiFontFamily); // 清洗后可能回落空串（= 不生效），框里显示真源
        }}
        customDirty={draft !== pref.uiFontFamily}
        onClearCustom={() => saveEditorDisplayPrefs({ uiFontPreset: 'system', uiFontFamily: '' })}
        canClearCustom={pref.uiFontPreset !== 'system' || pref.uiFontFamily !== ''}
        placeholder="选「自定义」时填界面字体名（如 Microsoft YaHei）"
        note="外壳文字（标签页 / 侧栏 / 设置页）用哪张面；「等宽」档跟随上面的编程字体，选系统（现状）就是本来的样子。开源档同样需要本机安装，没装会自动落到雅黑 / Segoe。只改显示、不动文件"
      />
    </div>
  );
}

/* ------------------------------------------------------------------------------------------
 * 欢迎页背景档（2026-10-26 反馈批）
 *
 * 用户反馈「欢迎页背景过于花哨」，同时要「简约但仍有辨识度」。三档的视觉实现全在
 * `welcome.css` 的 `data-welcome-bg` 段（素雅 = 点阵 + 远光晕，静态；极光 = 原三团呼吸；
 * 纯色 = 只留主题底色），本行只负责选档；真源与落根属性在 `welcome-bg-pref.ts`。
 * 缺省 = 素雅（`WELCOME_BG_DEFAULT`），极光降为可选项——不再替所有人做决定。
 * ---------------------------------------------------------------------------------------- */

/** 选项表（顺序 = 分段控件顺序；缺省档排第一，与 `WELCOME_BG_DEFAULT` 同词） */
const WELCOME_BG_CHOICES: readonly { value: WelcomeBgPref; label: string }[] = [
  { value: 'quiet', label: '素雅' },
  { value: 'aurora', label: '极光' },
  { value: 'plain', label: '纯色' },
];

/** 「外观」节的欢迎页背景行：自订阅偏好（同 `UiFontRow` 先例，零 props） */
function WelcomeBgRow(): ReactElement {
  const bg = useWelcomeBgPref();
  return (
    <div className="settings-row static" data-settings-key="appearance.welcomeBg">
      <Segmented
        ariaLabel="欢迎页背景"
        value={bg}
        choices={WELCOME_BG_CHOICES}
        onPick={(v) => setWelcomeBgPref(v)}
      />
      <span>
        欢迎页背景
        <span className="settings-hint">
          素雅 = 细点阵加一枚很淡的光晕（默认，静态层、不占动画）；极光 = 三团缓慢呼吸的光斑；
          纯色 = 只留主题底色。Synthwave '84 另有一套霓虹底板：素雅静置、极光缓流、纯色关掉。
          只改显示、不动文件
        </span>
      </span>
    </div>
  );
}
