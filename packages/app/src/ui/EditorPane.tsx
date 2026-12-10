import { useCallback, useEffect, useMemo, useRef, useState, type ReactElement } from 'react';
import type * as Monaco from '../monaco/entry';
import type { Kernel } from '@kojo/kernel';
import type {
  EditorCodeAction,
  EditorSaveChoices,
  EditorSaveWarning,
} from '@kojo/plugin-api';
import {errorText,  FULLWIDTH_SPACE, KOJO_SOURCE_EXTENSION, pathKey, WriteNotAllowedError } from '@kojo/plugin-api';
// monaco-editor 0.57 的 exports 映射：'monaco-editor/*' → './esm/vs/*.js'
import editorWorker from 'monaco-editor/editor/editor.worker.js?worker';
import * as monaco from '../monaco/entry';
import { registerBuiltinLanguageSurfaces } from '../monaco/languages';
// 语言面门控判据住在注册表（见 `isLanguageGatedForPath`）：被判定不提供语义分析的语言
// 不在本组件跑装饰发布。
import { isLanguageGatedForPath } from '../monaco/language-registry';
import { applyMonacoTheme } from '../monaco/theme';
import { useThemePref } from './theme-pref';
import {
  clampRevealPosition,
  revealFocusesEditor,
  type RevealSpan,
  type RevealTarget,
} from '../monaco/reveal-position';
import { dialectForLanguage, toTextEdits } from '../monaco/kojo-format';
import { readFindState, writeFindState } from '../monaco/find-state-sync'; // FIND-STATE-PERSIST（读回/写存两处调用，接线面到此为止）
import { applyFormatOnSave } from './format-on-save';
import { applyStackedModelEdits } from './stacked-model-edits'; // STACKED-MODEL-EDITS：程序化写 model 的唯一上栈通道
import { loadFormatRulesPref } from './format-pref';
import { classifySaveRace } from './save-race';
import { selectionStatusText } from './selection-status';
import {
  createPathMutex,
  runSaveBatch,
  withPathLock,
  type SaveFileOutcome,
} from './save-coordinator';
import { loadFormatOnSavePref } from './format-pref';
import { loadQuickSuggestionsPref, loadSuggestDelayPref } from './suggest-pref';
import { dropRecoveredContent, peekRecoveredContent } from './recovery-store';
import { CrumbBar } from './breadcrumb-bar';
import { useNotify } from './NotificationCenter';
// FMT-TOAST：格式化让路 → 通知中心的那一条订阅（去重与文案都在台账侧，见该文件头注）
import { subscribeFormatNotices } from './format-notice-ledger';
// 批次十 S6：大文件档位降级 → 通知中心（去重与文案都在台账侧，见该文件头注）
import { reportLargeFileTier, subscribeLargeFileNotices } from './large-file-notice';
// KW-12：F2 改动的「哪些文件 × 几处」清单（预览拍 + 落地拍）→ 通知中心
// （行序与文案都住 `ui/rename-preview.ts`，本文件只订根通知中心那枚 `notify`）
import { subscribeRenameNotices } from './rename-preview';
import { SaveWarningDialog } from './SaveWarningDialog';
import { applySizeTier, quickSuggestionsFor } from './editor-options';
import { AUTOSAVE_IDLE_MS, autosaveFiresOn, decideAutosave, loadAutosavePref, type AutosaveTrigger } from './autosave-pref';
import { workspaceAutosaveBlocked } from './workspace-trust';
import { ErbReadonlyAskDialog } from './editor-pane/erb-unlock-dialogs';
import { decideExternalChange, isSelfWriteEcho, matchOpenedPath, openExternalChangeDiff } from './external-change';
import { applyDiskText } from './disk-text-sync';
import { createDocumentBroadcaster } from './document-broadcast';
import {
  clampSlice,
  extractViewSlice,
  FOLDING_CONTRIBUTION_ID,
  foldRestoreState,
  getViewState,
  setViewState,
  withFind,
} from './view-state-store';
import { clampRange, isErbLike } from './file-kind';
import { isGuardedGameSourcePath, sourceReadOnlyGate } from '../monaco/language-guard';
import { pathLabelParts } from './path-label';
// SAVE-BUTTON-IO-SEAM（出路②）：保存按钮的可用性从此**同时认宿主那份事实**——
// 判定与文案都住在 `write-domain.ts` 会话单例（写方只有 use-project-session 一处），
// 这里只现读一个布尔值，不在本文件另写第二套可写态、也不动别的判定。
import { saveBlockedByHostWriteDomain, writeDomainSaveBlockedMessage } from './write-domain';
import { SaveButton } from './save-button';
import { Icon } from './icons';
// 文档内书签的边栏装饰样式（C 批）：glyph 角标 + 整行淡底，只命中书签装饰类
import './bookmark-gutter.css';
// 右键面（1023 覆盖面批）：外框 / 预览横幅两个面的样式只进这个新文件（不往常驻样式表里塞）
import './context-menu-editor-chrome.css';
// 上下文带（VIS-15 · 1026 编辑器体感批 E2）：工具条与面包屑并成一条 28px 带子之后的
// **全部**新样式（带子度量 / 两簇分域 / 项目相对口径那道「/」 / 降级浮层）。
// 同一纪律：新规则只进本切片，不去动 `styles-project.css` 那批 `.editor-toolbar …` 残留。
import './editor-crumb-band.css';
import { perf } from '../perf';
import { useDirectMode } from './direct-mode';
import { isInWorkspaceFile } from './file-area';
// KW16 标签色轨批（2026-11-02）：「这份文件此刻能不能动手」那句判据从本文件的八处内联
// 表达式收进 `editor-editability.ts`（同一把尺子，两处消费：这里 + 标签栏色轨）。
// 搬家不改语义——解锁集合的真源仍是本组件那一只 ref，模块只是经它读、经它判。
import { isUntitledPath } from './untitled-document';
// C-1 编码闭环（2026-12）：保存被"文本含当前编码表示不了的字符"拒写时的识别与出口
import { isUnencodableError, unencodableSaveNotice, writeTextWithEncoding } from './encoding-actions';
import { canEditNow, notifyEditabilityChange, useEditabilityRevision } from './editor-editability';
// C1 反向下行批：光标位点广播的载荷构造 + 连续相同载荷去重（纯逻辑，单测在 app/tests）
import { createCursorBroadcaster, cursorMovedPayload } from './cursor-broadcast';
// 问题汇总：refreshMarkers 逐文件整份发布两层波浪线（erb-parser / condition-extractor）到 problem-store
import { clearProblems, setProblems } from './problem-store';
// 装饰热路径（PERF-4）：同步/异步分层、(path, versionId) LRU、陈旧结果落地前作废
import { createMarkerRunner, type MarkerContributor } from './marker-pool';
// model 池（SPLIT-1 分屏）：纯逻辑工厂 + 真身单例（单例单独成模块，monaco 不进工厂的测试链）
import { languageFor } from './editor-model-pool';
import { editorModelPool } from './editor-model-pool-instance';
// SPLIT-1 拆出的多实例登记簿：本文件只留 ModelEntry 型（实例/偏好/面包屑三条线
// 已再拆一层，见下方 ./editor-pane/*，REF-FRONT-PERF 2026-10-20）
import type { ModelEntry } from './editor-pane-registry';
import {
  acquireDirectiveWords,
  applyDirectiveWords,
  applyTextEdits,
  foldingCapNoticeFor,
  onFoldingCapChanged,
  releaseDirectiveWords,
  FOLDING_MAX_RANGES,
  type FoldingCapNotice,
} from './editor-global-providers';
// worker 侧有没有这条 kind，判据只有一处：装配层那张两侧共用的任务表
import { hasWorkerTask } from '../compute-tasks';
// REF-FRONT-PERF：纯函数 / 三个 hook 从本文件搬出（调用点与时序不变）
import {
  MARKER_DEBOUNCE_MS,
  applyEditabilityAndSuggest,
  baseNameOf,
  decorationsToMarkers,
  minimapCtxForPath,
  pickSaveHandler,
  resolveSaveEolOverride,
  tierOverrides,
} from './editor-pane/pane-helpers';
import { useBreadcrumb } from './editor-pane/use-breadcrumb';
// K2 batch-3：`.kojo2` 的问题归 2.0 诊断链路独占（flag 关 ⇒ 恒 false，v1 行为逐字不变）。
// 只引这个纯判据模块，不把 core 编译 / eraTW backend 拖进本文件的模块图。
import { kojo2OwnsDiagnostics } from './kojo2-diagnostics-gate';
import {
  useCodeLensPreference,
  useEditorPreferences,
} from './editor-pane/use-editor-preferences';
import { useMonacoInstance } from './editor-pane/use-monaco-instance';
// 右键面（1023 覆盖面批 · WP1.2）：编辑器外框菜单的纯逻辑与面声明在 preview-menu 模块里
// （`declareContextSurface` 模块顶层登记，本文件只负责喂"此刻事实"）
import {
  EDITOR_FRAME_MENU_IDS,
  setEditorFrameMenuRuntime,
  type EditorFrameMenuContext,
} from './editor-pane/preview-menu';
import { canRunContextMenuCommand, runContextMenuCommand } from './context-menu-model';

// Monaco worker 装配（vite ?worker 后缀）；ERB 无需语言服务 worker，base 编辑器 worker 即可
self.MonacoEnvironment = {
  getWorker: () => new editorWorker(),
};
registerBuiltinLanguageSurfaces(monaco);

/** marker owner（同一 owner 的 markers 每次整体替换；不同 owner 互不干扰） */
const MARKER_OWNER = 'kojo-decorators';

/**
 * W7-H：把换行符风格落到这份 model 上（Monaco 那一拍，纯操作、与 React 无关）。
 *
 * `pushEOL`（**不是** `setEOL`）会改 model 版本号 ⇒ 既有脏判定（`getAlternativeVersionId()` !== 基线）
 * 立刻成立，`getValue()` 随之改用新换行；前后各一颗 `pushStackElement()` ⇒ 切档在撤销栈上
 * **自成一段**（产品口径：一次 Ctrl+Z 只退行尾档位、作者打字留下）。已是目标风格 ⇒ 不动（不制造无意义的脏）。
 *
 * 为什么必须换 `pushEOL`（FIX-UNDO-RESIDUAL④，2026-10-21）：monaco.d.ts 把 `applyEdits` / `setEOL`
 * 归为 **raw 变更、不上撤销栈**——旧写法改完整篇行尾**撤不掉**，作者按 Ctrl+Z 退的是自己上一次打字
 * （本函数头注曾反向承诺"撤销栈留一条"，那句与 API 契约相反，已在 `status-eol-switch.test.ts` 一并改对）。
 * `pushEOL` 经 `editStack.js` 的 `_getOrCreateEditStackElement`，与 `pushEditOperations` 同一个并格判据
 * （`canAppend`：栈顶那格还"开着"就把切档并进作者那一格）⇒ **前停点实测必需**，不是可选项；
 * 后停点让切档自己封口，之后作者再打字另起一格。取证：`status-eol-switch.test.ts`
 * 「applyEolToModel 上栈」那组（真 monaco model 三段：前停点、后停点、raw 通道机理锚）。
 *
 * **保存面闭环（EOL-OVERRIDE-SAVE 批）**：显式切换由调用方（`switchEol`）在
 * `ModelEntry.eolOverride` 置位；保存链路（`savePathDetailed`）仅当覆盖位在场时
 * 给 `kernel.io.writeText` 递显式 `{ eol }`（内核语义 = 整段统一，绕开"逐行保换行"
 * 的归一），落盘成功即清位；重载 / 外部冲突 / 放弃修改时复位。缺省保存
 * （无覆盖位）仍走 `writeText(path, text)` 的"逐行保换行"，未触碰的面零变化。
 */
export function applyEolToModel(model: Monaco.editor.ITextModel, eol: 'LF' | 'CRLF'): boolean {
  if (model.isDisposed()) return false;
  const target = eol === 'CRLF' ? '\r\n' : '\n';
  if (model.getEOL() === target) return false;
  // 前停点：给作者上一次打字/粘贴封口（少了它 ⇒ 切档并进作者那一格，见上注）
  model.pushStackElement();
  model.pushEOL(
    eol === 'CRLF' ? monaco.editor.EndOfLineSequence.CRLF : monaco.editor.EndOfLineSequence.LF,
  );
  // 后停点：给切档那一格封口，之后作者再打字不会并进档位里
  model.pushStackElement();
  return true;
}

/**
 * model 的换行档——**唯一真值**（EOL-READOUT-TRUTH，2026-10-21 审阅批）。
 *
 * `ModelEntry.eol` 只是"打开那一刻盘上多数派"的缓存：①重载走 `applyDiskText`（按 model EOL
 * 归一，不会改 model 的档）却把缓存改成盘上读数；②混合行尾文件在 create 时 model 的档就可能
 * 与多数派不同。两处都会让缓存与屏幕分家 —— 读它就会出现"状态栏说 CRLF、屏幕是 LF、点 LF 还
 * 被早退吞掉"（菜单永远动不了）。所以状态栏 / 崩溃快照 / 切换早退一律现取 model。
 */
export function modelEolOf(model: Monaco.editor.ITextModel): 'LF' | 'CRLF' {
  return model.getEOL() === '\r\n' ? 'CRLF' : 'LF';
}

/**
 * `.kojo` 预览装配判据的项目侧摘要（PS-5 缓存键的一部分）。
 *
 * 段由 `ui.editor.liftPreview` 按 `{path, text, project}` 现算 ⇒ 决定产物的只有
 * "哪套项目 + 哪份内容"。内容那一维交给 model 的 `alternativeVersionId`（撤销回到
 * 原样时它会回到同一个数，缓存正好复用）；项目这一维取 adapterId / rootDir /
 * `inputDigest`——**字典与时机表都在 inputDigest 里**（adapter `loadProject` 吃进去的
 * 非 ERB 输入摘要，与 `marker-pool` 的缓存判据同一条尺子）。取不到 digest 就不给摘要
 * （判据不全 ⇒ 不缓存，同抽取快照纪律）。
 */
/** autosave 快照句柄吐出的一条脏内容（退出/崩溃守护批；只增不改——旧消费方零影响） */
export interface EditorSnapshotRecord {
  path: string;
  text: string;
  encoding: string;
  eol: string;
}

/**
 * 编辑器动作句柄（P3 多标签批）：宿主（App）经 `registerActions` 取得，
 * 供「保存并关闭」「全部保存」等标签级流程调用。
 */
export interface EditorPaneActions {
  /** 保存当前活动标签 */
  save: () => Promise<boolean>;
  /** 保存指定标签（含后台标签；model 仍在内存中，无需切换） */
  savePath: (path: string) => Promise<boolean>;
  /** 保存全部脏标签（并发池 + 一条合成回执；needs-choice 跳过计入回执，不静默） */
  saveAll: () => Promise<boolean>;
  /** 全部脏标签的内容快照（autosave 兜底用：O(脏数) 取值，不切标签不落盘） */
  snapshots: () => EditorSnapshotRecord[];
  /**
   * 切换当前活动标签的换行符（W7-H：状态栏 EOL 读数的 LF / CRLF 菜单）。
   * 只动内存 model（`setEOL` 会改版本号 ⇒ 既有脏判定立刻成立）；只读 / 预览面拒绝。
   * 返回是否受理（已是目标档 / 面不可写 ⇒ false，不制造无意义脏）。
   */
  switchEol: (eol: 'LF' | 'CRLF') => boolean;
  /** 真另存为的源读数（原文 model 的当下真相；这一格不在本 pane ⇒ undefined，1028 批） */
  readBuffer: (path: string) => { text: string; encoding: string; version: number } | undefined;
  /**
   * 真另存为的**编辑器侧转档**（1028 批）：条目 / 脏监听 / 自写回声时刻 / 外部冲突与
   * 自动保存失败账 / 视图状态全部从旧路径换键到新路径（同一份 model，撤销栈原地续命）。
   * `clean` = 落盘窗口内版本未变（false ⇒ 转档照做但**不立基线**，标签保持脏——
   * 与保存链 `kept-dirty` 同一口径）。池记录换键由调用方**先**做（判据同源，次序固定）。
   */
  transferBuffer: (from: string, to: string, clean: boolean) => boolean;
}

/**
 * A10：保存互斥从"组件实例一把全局锁"降为 **per-path 锁**，且提到模块级共享——
 * 分屏后同一文件可在多组打开，锁必须跨实例生效；不同文件则放行使能并发写
 * （IPC 桥逐命令独立、Rust 原子写临时名逐次唯一，跨文件并发无共享态可踩）。
 */
const sharedSaveLock = createPathMutex();

interface Props {
  kernel: Kernel;
  /** 所属编辑器组 id（SPLIT-1 分屏：各 pane 的 model 与动作句柄按组隔离） */
  groupId: string;
  /** 当前活动标签路径 */
  filePath: string;
  /** 全部打开的标签（model 生命周期以此为准：不在列表中的 model 释放池引用） */
  openPaths: readonly string[];
  /** 定位行（来自校验面板 / 函数树的 `editor.revealLocation`） */
  revealLine?: number;
  /** 定位列（1 基、UTF-16 码元；缺席 = 落行首，与列接线前一致） */
  revealColumn?: number;
  /** 定位区间（导航回跳带回来的原选区；缺席 = 零宽落点，退化口径只在 `reveal-position` 里写） */
  revealSpan?: RevealSpan;
  /** 定位序号：同一文件重复定位时变化以触发重新滚动 */
  revealNonce?: number;
  /** 定位后是否聚焦编辑器（W7-B：`false` = 不抢发起方焦点；缺席 = 现行行为聚焦） */
  revealFocus?: boolean;
  /** 脏状态上抛（P3：按路径逐个上报，宿主维护 dirtyPaths 集合） */
  onDirtyChange?: (path: string, dirty: boolean) => void;
  /** 注册编辑器动作句柄（宿主"保存并关闭 / 全部保存"流程用；卸载时以 null 注销） */
  registerActions?: (actions: EditorPaneActions | null) => void;
  /** Untitled 首次保存：交给宿主选真实落点；绝不直接写虚拟路径 */
  onSaveUntitled?: (path: string) => Promise<boolean>;
  /** 重授权入口（通知 action「去授权」落地处） */
  onReauth: () => void;
  /** 编辑器状态上抛（状态栏右区显示编码/EOL/行数 + A9 选区/光标读数；卸载或无文件时 null；autosavedAt 走同一条链路，A6 状态栏轻指示） */
  onStatusInfo?: (info: { encoding: string; eol: string; lines: number; autosavedAt?: number | null; sel?: string; eolSwitchable?: boolean } | null) => void;
  /** 编辑器获得焦点（SPLIT-1：宿主据此把焦点组切到本组） */
  onFocused?: () => void;
}

/**
 * Monaco 编辑面板（P3 多标签化）：
 * - 每个标签一个 model：打开 = 读盘建 model，切换 = saveViewState → setModel →
 *   restoreViewState（编辑内容全程留内存，切换零丢失、零确认）；标签关闭即 dispose；
 * - 保存（Ctrl+S）= 先征询 `ui.editor.saveHandler` 槽（就近接管，如 `.kojo` →
 *   保存源 + 编译产物），无命中则走内核 io.writeText 缺省路径（保编码 + 自动
 *   备份，受写白名单约束）；保存期告警（全角空格）弹确认框 + 一键修复；
 * - 脏判定按 model 版本号 O(1)（BUG-4），逐 model 监听上报；
 * - 支持外部定位（revealLine）；语言按扩展名选择；
 * - 波浪线：消费 `ui.editor.decorator` 槽全部贡献（纯函数）→ Monaco markers，
 *   打开即算、编辑停顿去抖重算（v0.3 S6）。
 */
/**
 * 编辑器区视觉批（批次十一 L13）的两个模块级常量：
 * - `STATUS_FLASH_MS`：带子瞬时态（「已保存 12:34」一类）自动回落元信息位的时限；
 *   写完不回落 = 陈旧事实与错误同格同醒目度（改前的病灶）。
 * - `EDITOR_SKELETON_WIDTHS`：Monaco 装载期骨架条的宽度错落（纯装饰，不参与测量）。
 */
const STATUS_FLASH_MS = 8000;
const EDITOR_SKELETON_WIDTHS = ['42%', '68%', '55%', '80%', '30%', '64%', '72%', '48%'] as const;

/**
 * 把一次"切文件即算"的装饰刷新排到**下一个宏任务**（1025 切文件批）。
 *
 * 为什么不在切文件那一拍照旧同步发起：冷开大文件时这要在同一个任务里跑完整篇装饰
 * （实测 4,800 行 30–40ms），把"切过去"的帧一起撑成长任务。装饰不是首帧必需——文本、
 * 光标位、滚动位都已落定，波浪线晚一拍出现用户看不见。
 *
 * 为什么是宏任务而不是 `requestAnimationFrame`：切文件那一帧里 Monaco 自己已经用 rAF
 * 排了"新 model 首次渲染"（实测 35–45ms），挤进去等于并成同一个长任务；宏任务单独成段。
 *
 * 取消语义与切文件 effect 的 `cancelled` 对齐：下一拍打断本拍（连点两个文件 / 关标签）时
 * 这一发不发——下一拍会自己发一次，发旧的只是白算一遍再被覆盖。
 */
function scheduleMarkerRefresh(isCancelled: () => boolean, run: () => void): () => void {
  const timer = window.setTimeout(() => {
    if (!isCancelled()) run();
  }, 0);
  return () => window.clearTimeout(timer);
}

export function EditorPane({
  kernel,
  groupId,
  filePath,
  openPaths,
  revealLine,
  revealColumn,
  revealSpan,
  revealNonce,
  revealFocus,
  onDirtyChange,
  registerActions,
  onSaveUntitled,
  onReauth,
  onStatusInfo,
  onFocused,
}: Props): ReactElement {
  const hostRef = useRef<HTMLDivElement | null>(null);
  const editorRef = useRef<Monaco.editor.IStandaloneCodeEditor | null>(null);
  /** 全部打开文件的 model（随标签存续；切换不销毁，关闭释放池引用） */
  const entriesRef = useRef(new Map<string, ModelEntry>());
  /** 各标签的视图状态（光标/滚动；切换时保存/恢复） */
  const viewStatesRef = useRef(new Map<string, Monaco.editor.ICodeEditorViewState | null>());
  /** 上一个活动路径（切换时先把它的视图状态存下） */
  const prevPathRef = useRef<string | null>(null);
  /**
   * 正在换 model + 恢复视图的这一拍（FIND-STATE-PERSIST 回归修复，2026-10-21）：
   * `ed.setModel()` 会**同步**触发 monaco find 贡献的 `onDidChangeModel` ⇒ `_state.change()`
   * ⇒ 我们的查找/光标写存回调。那一拍屏上是新 model 的 1:1 默认态、查找词还是上一个文件的，
   * 任何写存都会盖掉该文件已存的视图状态 ⇒ 置 true 期间 `snapshotActiveView` 直接早退。
   */
  const switchingModelRef = useRef(false);
  /** 上一次 savePath 是否走了"竞态保留脏"分支（写成功但保存期间又来新输入）——非失败，A6 不误报 */
  const saveRacedRef = useRef(false);
  const revealRef = useRef<RevealTarget | null>(null);
  /** 当前文件路径（供只注册一次的 Monaco 回调读取最新值，避免闭包过时） */
  const filePathRef = useRef<string>(filePath);
  const openPathsRef = useRef<readonly string[]>(openPaths);
  /** 重授权入口 ref（同上：Monaco 回调与保存句柄只注册一次，须读最新值） */
  const onReauthRef = useRef<() => void>(onReauth);
  const onSaveUntitledRef = useRef(onSaveUntitled);
  onSaveUntitledRef.current = onSaveUntitled;
  /** 焦点上抛 ref（SPLIT-1：编辑器聚焦 ⇒ 宿主把焦点组切到本组） */
  const onFocusedRef = useRef<(() => void) | undefined>(onFocused);
  /**
   * 工作区根（创作权威区，恒可写）——ERB 只读规则的分野依据：
   * 游戏目录内 ERB = 只读借阅；**全部工作区根**（默认根 + 作者自选的项目位置）内的 ERB
   * = 可编辑源文件（工作区批新增，自选位置批扩成多根）。
   *
   * 判定本身住在 `file-area.ts`（状态栏可写胶囊问的是同一个问题，两处共用一把尺子，
   * 不许在这里另写一份）。每次判定现取，不缓存：`roots()` 是同步读内存数组、零 IO，
   * 缓存没有收益，反而会把"本会话刚自选的那个新根"永远排除在外（一次取值定死 ⇒ 之后一路判成借阅件锁只读）。
   */
  const inWorkspace = (p: string): boolean => isInWorkspaceFile(kernel, p);
  /**
   * 这份文件此刻能不能动手（ADR-0005 两轴合一：轴一目录分野 + 轴二会话显式解锁 / 直连开门）。
   *
   * 改前这里是内联的 `unlockedPathsRef.current.has(p) || directEditable(p)`，在本文件里手写了
   * 八遍；判据本体已收进 `editor-editability.ts`（标签色轨问的是同一个问题），这里只**调**、
   * 不另立一份。形态与搬家前逐字一致：每次现取（解锁集合读的是同一只 ref），不做模块级缓存。
   */
  const canEditAt = (p: string): boolean => canEditNow(p, { kernel, unlockedPaths: unlockedPathsRef.current });
  const onDirtyChangeRef = useRef(onDirtyChange);
  /** 编辑器状态上抛 ref（重载时读最新，避免把不稳定 prop 拖进回调依赖） */
  const onStatusInfoRef = useRef(onStatusInfo);
  const notify = useNotify();
  /**
   * 格式化让路必须可见（铁律 4；FMT-TOAST）：`Shift+Alt+F` / 选区格式化 / 打字规范化
   * 这五处"这次不格式化"由 `monaco/kojo-format-range.ts` 递出 `notice`，台账
   * （`ui/format-notice-ledger.ts`）按 `where` + 行区间去重 ⇒ **同一处让路一次会话只说一遍**，
   * 文案与人话分工也在那一侧。订阅的是根通知中心那枚 `notify`（全树同一函数身份 ⇒
   * 多枚标签共用一条订阅，同一条让路只上一条 toast；台账按身份计数，关标签不会撤掉别人的）。
   */
  useEffect(() => subscribeFormatNotices(notify), [notify]);
  /**
   * 大文件降级必须可见（批次十 S6，铁律 4）：档位一切换就列出这一档关掉了什么。
   * 去重与文案住在 `ui/large-file-notice.ts`（按 文件 + 档位 + 原文/预览 记一次性台账，
   * 同文件同档只提示一遍）；这里只订根通知中心那枚 `notify`，三个落档点各报一次。
   */
  useEffect(() => subscribeLargeFileNotices(notify), [notify]);
  /**
   * F2 改名的「哪些文件 × 几处」清单必须**改之前**就看得见（KW-12，铁律 4 的同一口径）：
   * 求值拍（输入框弹出之前）与落地拍（送达之后）的两条读数都由 `monaco/erb-rename.ts` 递出，
   * 行序、摘要与"为什么这一份写不进去"全部住 `ui/rename-preview.ts`；这里只订根通知中心那枚
   * `notify`（与格式化让路 / 大文件降级同一形态 ⇒ 多枚标签共用一条订阅，不重复上屏）。
   */
  useEffect(() => subscribeRenameNotices(notify), [notify]);
  /**
   * 主题偏好（反馈 3）：`THEME_IDS` 的每一档与 `monaco/theme.ts` 的每一套主题
   * 一一对应；偏好一变就把 Monaco 全局主题换过去（同页所有编辑器实例一起换）。
   * 创建实例时另按 `loadThemePref()` 现取（见下方 `monaco.editor.create`）。
   * 两段式（性能批 S5）：主界面当帧变，Monaco 延一帧，理由见 `applyMonacoTheme`。
   */
  const themePref = useThemePref();
  useEffect(() => {
    applyMonacoTheme(monaco, themePref);
  }, [themePref]);
  /** 装饰重算定时器（编辑停顿去抖） */
  const markerTimerRef = useRef<number | null>(null);
  /** 切文件那一发装饰被挪到了下一个宏任务：取消句柄（见 {@link scheduleMarkerRefresh}） */
  const markerFrameRef = useRef<(() => void) | null>(null);
  /** 装饰刷新函数（ref 化，供只注册一次的 model 监听调用） */
  const refreshMarkersRef = useRef<((model: Monaco.editor.ITextModel, path: string) => void) | null>(null);
  /** CodeAction 待执行动作表（Monaco command 参数须可序列化 → 以 id 反查动作本体） */
  const pendingActionsRef = useRef(new Map<string, EditorCodeAction>());
  /** CodeAction id 序号（**单调递增不复用**：Monaco 可能持有上一轮列表，复用 id 会解析到别的动作） */
  const actionSeqRef = useRef(0);
  /**
   * 已解锁编辑的 ERB 路径（**会话内有效**，不落盘）。
   *
   * 为什么不持久化：ERB 默认只读是**安全姿态**（游戏目录里别人的口上，误改即事故）。
   * 解锁是用户对"这一份文件、这一次会话"的显式决定；重启后回到默认只读，成本极低
   * （再点一次弹窗即可），而"上次解锁过就一直可写"会让保护形同虚设。
   */
  const unlockedPathsRef = useRef(new Set<string>());
  /** 当前活动文件是否已解锁编辑（驱动 readOnly 与工具条文案） */
  const [unlocked, setUnlocked] = useState(false);
  /** 待用户决策的"ERB 编辑解锁"询问（非 null = 弹确认框） */
  const [unlockAsk, setUnlockAsk] = useState<string | null>(null);
  /**
   * 直连模式开关（`direct-mode.ts`；默认关）—— React 触发（re-render）：切换时
   * 走下方 effect 重算当前文件的可编辑态。
   */
  const directMode = useDirectMode();
  /** 正在以磁盘内容重载 model（抑制由此触发的脏上报：重载不是用户编辑） */
  const reloadingRef = useRef(false);
  const [dirty, setDirty] = useState(false);
  const [status, setStatus] = useState('');
  const [error, setError] = useState<string | null>(null);
  /**
   * 编辑器区装载骨架的可见性（批次十一 L13）：`editorBooted` = Monaco 实例已创建
   * （挂载 effect 里 `monaco.editor.create` 之后那一拍翻 true），`firstFileShown` =
   * 首个文件已落屏（切换 effect 的成功/失败两条腿都翻）。两者都没到之前
   * `.editor-body` 是纯空白——改由 `.skeleton` 占位条顶着（既有效果库资产，不再空屏）。
   */
  const [editorBooted, setEditorBooted] = useState(false);
  const [firstFileShown, setFirstFileShown] = useState(false);
  /**
   * PS-5 校验暂停闸的可见态（键 = 正停着的那条路径；值恒 true）。
   * 由 `markerRunner` 的 `pauseChanged` 在跨界时写入 ⇒ 「文件太大，错误检查已暂停」那一句
   * （VIS-15 起落在编辑区左下的降级浮层，不在上下文带上）与波浪线**同源同时**
   * （不是宿主另算一遍体量，两处不会漂）。
   */
  const [markerPaused, setMarkerPaused] = useState<Record<string, boolean>>({});
  /**
   * 折叠被按数量截了尾巴的那句话（键 = 文件路径；与上面那颗徽章同一族）。
   *
   * 为什么要有它：折叠区间超额时**宿主**先按 vendor 那条线（5,000 处）截掉尾巴，
   * 而 standalone Monaco 的那位 `RangesLimitReporter` 在本 app 没人接（那句
   * "folding was removed for N ranges" 是 VS Code 工作区侧发的）——不由这里说，
   * 就又是一次"少给了但没人说"（铁律 4）。文案走作者口径，见下方 `bandNoticeNodes` 那一族。
   */
  const [foldingCap, setFoldingCap] = useState<Record<string, FoldingCapNotice>>({});
  useEffect(() => {
    const off = onFoldingCapChanged((path, notice) => {
      setFoldingCap((prev) => {
        const had = prev[path];
        if (notice === null) {
          if (had === undefined) return prev;
          const next = { ...prev };
          delete next[path];
          return next;
        }
        if (had && had.shownRanges === notice.shownRanges && had.droppedRanges === notice.droppedRanges) return prev;
        return { ...prev, [path]: notice };
      });
    });
    // 分屏后挂载的第二枚实例要能看见**已经在途**的那句说法（订阅只给变化，不给现值）
    const seed = foldingCapNoticeFor(filePathRef.current);
    if (seed) setFoldingCap((prev) => ({ ...prev, [filePathRef.current]: seed }));
    return off;
  }, []);
  /** 待用户决策的保存告警（非 null = 弹确认框；宿主全角空格"一键修复"的入口） */
  const [pendingChoice, setPendingChoice] = useState<EditorSaveWarning | null>(null);
  /** 保存告警的 ref 镜像（A6：自动保存 tick 是定时器闭包，护栏须读最新值） */
  const pendingChoiceRef = useRef<EditorSaveWarning | null>(null);
  /** 外部改动与本地脏冲突、用户未处置的路径集（A6 护栏：未决不自动保存） */
  const externalConflictRef = useRef(new Set<string>());
  /** 自动保存连败已报过的路径（同一文件连败只报一次；保存成功即销账） */
  const autosaveFailedRef = useRef(new Set<string>());
  /** 自动保存闲置定时器（A6；卸载与文件切换都要能取消） */
  const autosaveTimerRef = useRef<number | null>(null);

  /** O(1) 脏判定：model 当前版本号 ≠ 已保存基线版本号（BUG-4；基线随池走——分屏后同一文件多组共享） */
  const computeDirty = useCallback((path: string): boolean => {
    const entry = entriesRef.current.get(path);
    const base = editorModelPool.baseline(path);
    if (!entry || base === undefined) return false;
    return entry.model.getAlternativeVersionId() !== base;
  }, []);

  /**
   * 面包屑刷新链（D1）：缓存 / 索引快路 / 防抖重算三条腿全在 `use-breadcrumb.ts`，
   * 本组件只持有它吐回的 `crumbLevels`（渲染）与 `crumbTreeCacheRef`（登记簿反查）。
   */
  const breadcrumb = useBreadcrumb({
    kernel,
    editorRef,
    filePathRef,
    computeDirty,
  });

  /**
   * A9 状态栏选区读数：活动文件真 model 的选区/光标 → 文案（判据全在纯函数
   * `selection-status.ts`）。
   */
  const selStatusRef = useRef('');
  const selReadout = (): string => {
    const ed = editorRef.current;
    if (!ed || !filePathRef.current) return '';
    const model = ed.getModel();
    const sel = model ? ed.getSelection() : null;
    if (!model || !sel) return '';
    return selectionStatusText(model, sel, { line: sel.positionLineNumber, column: sel.positionColumn });
  };
  /**
   * 这份文件此刻能不能切换 EOL（W7-H）：只读门与写可行性与保存同一把尺子。
   * - `kernel.io.isWritable`：写权限未批准 / 未解锁的游戏目录 ERB ⇒ 改也存不了；
   * - `sourceReadOnlyGate`：与 Monaco `readOnly` 同一个门（判定参数与换文件 effect 一致）。
   */
  const eolSwitchAllowed = useCallback(
    (path: string): boolean => {
      if (isUntitledPath(path)) return true;
      if (!kernel.io.isWritable(path)) return false;
      const canEdit = canEditAt(path);
      return !sourceReadOnlyGate(path, { inWorkspace: inWorkspace(path), canEdit });
    },
    [kernel],
  );

  /** 读数上抛：复用 dirty/编码 在走的 onStatusInfo 链路；文案未变则不惊动壳层重渲染 */
  const pushSelStatus = useCallback(
    (force = false): void => {
      const entry = entriesRef.current.get(filePathRef.current);
      if (!entry) return;
      const sel = selReadout();
      if (!force && sel === selStatusRef.current) return;
      selStatusRef.current = sel;
      onStatusInfoRef.current?.({
        encoding: entry.encoding,
        // 读数现取 model（entry.eol 只是打开时的盘上缓存，重载/混合行尾后会分家）
        eol: modelEolOf(entry.model),
        lines: entry.model.getLineCount(),
        sel,
        // EOL 切换入口是否可用每次上报现算（解锁 / 换文件都会紧接着补一报）
        eolSwitchable: eolSwitchAllowed(filePathRef.current),
      });
    },
    [eolSwitchAllowed],
  );

  /**
   * 瞬时态自动回落（批次十一 L13）：「已保存 12:34」这类一句话过 `STATUS_FLASH_MS` 让位回
   * 元信息位（工具条的元信息位已去重——编码·EOL·行数只在底部状态栏一份）。
   * 错误**不走这条通道**（独立 state，持久驻留直到保存成功/换文件复位）——回落只清瞬时。
   * 定时器比对旧值：8s 内又来新一句时，旧定时器不早清下一句。
   */
  useEffect(() => {
    if (status === '') return;
    const t = window.setTimeout(() => {
      setStatus((cur) => (cur === status ? '' : cur));
    }, STATUS_FLASH_MS);
    return () => window.clearTimeout(t);
  }, [status]);

  /**
   * 全部脏标签的内容快照（autosave 兜底句柄，退出/崩溃守护批）：逐 model 读
   * getValue + 打开时的编码/EOL。脏 ⇒ model 必在 entriesRef（脏只可能来自
   * model 监听），所以这里天然是"脏集合真相源"，不需要宿主另传 dirtyPaths。
   */
  const snapshots = useCallback((): EditorSnapshotRecord[] => {
    const out: EditorSnapshotRecord[] = [];
    for (const [path, entry] of [...entriesRef.current]) {
      if (entry.model.isDisposed()) continue;
      if (!computeDirty(path)) continue;
      out.push({
        path,
        text: entry.model.getValue(),
        encoding: entry.encoding,
        // 崩溃恢复要重建 model：档必须取屏幕真相（缓存可能与 model 分家）
        eol: modelEolOf(entry.model),
      });
    }
    return out;
  }, [computeDirty]);

  /**
   * 文档真相广播（C2，2026-10-16 面板真相统一批）：编辑器缓冲区 = "这个文件当前的
   * 可编译真相"。防抖 / 去重的判据全在 `document-broadcast`（纯逻辑可单测），
   * 这里只提供宿主事实：往内核总线发 `editor.documentChanged`。
   */
  const documentBroadcaster = useMemo(
    () =>
      createDocumentBroadcaster({
        emit: (payload) => kernel.bus.emit('editor.documentChanged', payload),
      }),
    [kernel],
  );
  // 卸载（含 kernel 更换重建）清掉在途排程：旧广播器的定时器不该再落地
  useEffect(() => () => documentBroadcaster.dispose(), [documentBroadcaster]);

  /**
   * 现取指定文件的**缓冲真相**（广播载荷的读取入口）。绑定 `entriesRef` 里的真 model；
   * 标签已关 / model 已替换 → null = 本次广播作废（不拿残影当真相）。
   */
  const readDocumentTruth = useCallback(
    (path: string): { text: string; dirty: boolean } | null => {
      const entry = entriesRef.current.get(path);
      if (!entry || entry.model.isDisposed()) return null;
      return { text: entry.model.getValue(), dirty: computeDirty(path) };
    },
    [computeDirty],
  );

  /**
   * 取"当前文件"的 model（装饰 / 保存 / 编辑落点 / 定位的统一入口）：
   * 直接返回编辑器当前挂载的 model。
   */
  const currentFileModel = useCallback((): Monaco.editor.ITextModel | null => {
    const ed = editorRef.current;
    if (!ed) return null;
    return ed.getModel();
  }, []);

  /**
   * 光标位点广播（C1 反向下行批）：光标动 / 切文件完成时调用。
   * 广播器实例挂 ref（去重状态跨触发存活）；载荷构造与"连续相同不发"的判据
   * 全在 `cursor-broadcast.ts`（纯逻辑，单测钉死）——这里只做"现取此刻事实"。
   */
  const cursorBroadcasterRef = useRef<ReturnType<typeof createCursorBroadcaster> | null>(null);
  const publishCursor = useCallback((): void => {
    const ed = editorRef.current;
    if (!ed) return;
    // 异步 acquire 竞态闸：`filePathRef` 先于 model 换装更新——此刻可能"新路径 + 旧 model"，
    // 不加闸会把 A 的行号广播成 {B, A 行}。判据：屏幕 model 必须是当前路径的真 model。
    const entry = entriesRef.current.get(filePathRef.current);
    const shown = ed.getModel();
    if (!entry || shown !== entry.model) return;
    let broadcaster = cursorBroadcasterRef.current;
    if (!broadcaster) {
      broadcaster = createCursorBroadcaster((payload) => kernel.bus.emit('editor.cursorMoved', payload));
      cursorBroadcasterRef.current = broadcaster;
    }
    broadcaster.publish(
      cursorMovedPayload({
        filePath: filePathRef.current || null,
        position: ed.getPosition(),
        // 糖派生视图已整条删除：屏上只有真文件 model，位点恒为源视图。
        // 字段仍由 `cursor-broadcast.ts` 的事件契约要求，这里如实报 false。
        derivedView: false,
      }),
    );
  }, [kernel]);

  const applyReveal = useCallback(() => {
    const ed = editorRef.current;
    if (!ed) return;
    const model = ed.getModel();
    const target = revealRef.current;
    if (!model || !target) return;
    const line = target.line;
    // 行列夹取的判据在 `reveal-position`（纯函数）；行长一律问 model（`getLineMaxColumn`
    // 本身就是 UTF-16 码元口径），宿主不自算字符数。
    const position = clampRevealPosition(
      { ...target, line },
      {
        lineCount: model.getLineCount(),
        maxColumn: (lineNumber) => model.getLineMaxColumn(lineNumber),
        // 代理对不劈开：行文本只喂给边界修正（列口径仍是 UTF-16，见 reveal-position 文件头）
        lineText: (lineNumber) => model.getLineContent(lineNumber),
      },
    );
    ed.revealLineInCenter(position.lineNumber);
    // W9：落点是**区间**（起点 + 不含端点），不是光标的单个位置——零宽区间天然等价于
    // 旧的 `setPosition`，所以没带 span 的老发起方零风险；带了 span 就把那一处选出来。
    ed.setSelection({
      startLineNumber: position.lineNumber,
      startColumn: position.column,
      endLineNumber: position.lineNumber,
      endColumn: position.columnEnd,
    });
    // W7-B：键盘逐项跳（检索框回车 / Shift+回车）带 `focus:false`——只定位、不抢焦点，
    // 连续回车才能一项项走；缺省（鼠标点击 / 旧发起方）仍是"定位即聚焦"。
    if (revealFocusesEditor(target)) ed.focus();
  }, []);

  /**
   * 重算并应用编辑器波浪线（2026-10-16 装饰热路径批：调度住在 `marker-pool.ts`）。
   *
   * 本函数只做两件事：**发起一次刷新** + **定义"结果怎么上屏"**。谁同步跑、谁进
   * worker、同版本要不要重算、迟到的结果能不能信，全在 `createMarkerRunner` 里
   * （那里的读数与判据都可单测）。
   *
   * 发布语义与改动前逐字相同：一次刷新 = 该 owner 的 markers **整档替换** +
   * problem-store 该文件**整档替换**；装饰器抛错不打断编辑（退化可见）。
   * 声明了 `offloadKind` 的贡献会分两拍落地（轻的先上屏、重的回来再整档替换一次），
   * 每一拍仍是一整档，不存在"追加/残留"。
   */
  const markerRunner = useMemo(
    () =>
      createMarkerRunner({
        compute: kernel.compute,
        workerHasTask: hasWorkerTask,
        // 槽位贡献映射成热路径需要的最小面（顺序 = 槽位顺序 = 面板行序）
        contributors: () =>
          kernel.slots
            .query('ui.editor.decorator')
            .map((c): MarkerContributor => ({
              id: c.id,
              ...(c.offloadKind === undefined ? {} : { offloadKind: c.offloadKind }),
              decorate: (payload) => c.decorate(payload),
            })),
        project: () => kernel.project.current(),
        // 版本以**当前仍活着的那个 model** 为准：标签关了 / model 换了 → undefined
        // ⇒ 在途结果一律丢弃（陈旧防护与"别给已关闭文件发问题"同一把尺子）
        versionOf: (path) => {
          const model = entriesRef.current.get(path)?.model;
          return model && !model.isDisposed() ? model.getVersionId() : undefined;
        },
        publish: (path, decorations) => {
          const model = entriesRef.current.get(path)?.model;
          if (!model || model.isDisposed()) return; // 发布时标签已关：什么都不做
          // 影子诊断两处都不上屏（ERBDIAG 三路池）：波浪线与问题面板同一份过滤，不留第二口径。
          const onScreen = decorations.filter((d) => d.shadow !== true);
          monaco.editor.setModelMarkers(
            model,
            MARKER_OWNER,
            decorationsToMarkers(monaco, model, onScreen),
          );
          // 同一份 decorations 发布到问题面板：两层波浪线（结构 error / 表达式 warning）在此汇总成可展开列表
          setProblems(
            path,
            onScreen.map((d) => ({
              path,
              line: d.line,
              // W9：波浪线本来就带列区间，面板此前没接住 ⇒ 同一个位置两条腿落两个地方
              ...(d.startColumn !== undefined
                ? { span: { columnStart: d.startColumn, columnEnd: d.endColumn ?? d.startColumn } }
                : {}),
              severity: d.severity,
              message: d.message,
              ...(d.code ? { code: d.code } : {}),
            })),
          );
        },
        record: (name, ms, note) => perf.record(name, ms, note),
        /* PS-5 校验暂停闸的两条宿主腿。
         * `sizeOf` 只用 model 的 O(1) 读数（码元数走 `getValueLength()`——piece tree 的
         * 前缀和，不复制正文；行数走 `getLineCount()`）。判据本体在 marker-pool。
         * `pauseChanged` 只在跨界时叫一次 ⇒ 宿主把它变成**看得见的**一句话（铁律 4：
         * 停掉波浪线可以，停下来没人说就是 bug）。 */
        sizeOf: (path) => {
          const model = entriesRef.current.get(path)?.model;
          if (!model || model.isDisposed()) return undefined;
          return { units: model.getValueLength(), lineCount: model.getLineCount() };
        },
        pauseChanged: (path, paused) => {
          // 记的是"哪几份文件正停着"（不是"最后翻转的那一条"）：两份超大文件并存时，
          // 切过去的那一份不会再触发翻转 ⇒ 用集合判可见，提示不会跟着标签漂丢。
          setMarkerPaused((prev) => {
            if ((prev[path] === true) === paused) return prev;
            const next = { ...prev };
            if (paused) next[path] = true;
            else delete next[path];
            return next;
          });
        },
      }),
    [kernel],
  );

  const refreshMarkers = useCallback(
    (model: Monaco.editor.ITextModel, path: string) => {
      if (model.isDisposed()) return;
      // Kojo 2.0 面自带诊断（flag 开 + `.kojo2`）：v1 装饰器在这份文件上一条结果都没有，
      // 照常发布空档会把 2.0 已上账的问题与波浪线整档抹掉 ⇒ 这一档让路。
      // flag 关 / 非 2.0 文件 ⇒ 恒 false，下面逐字不变。
      if (kojo2OwnsDiagnostics(path)) return;
      // 语言面门控：被注册表判定为不提供语义分析的语言，连分析都不跑（判据住
      // `language-registry`）。第三格传当前语言 = 已认领的 model 保持原样（含波浪线），
      // 与设置页"已打开的标签保持原样"同一句承诺。
      // 丢弃路径 = 取消在途结果；已上屏的那一档当场撤走（波浪线 + 问题面板两处）。
      if (isLanguageGatedForPath(path, model.getLanguageId())) {
        markerRunner.dropPath(path);
        monaco.editor.setModelMarkers(model, MARKER_OWNER, []);
        setProblems(path, []);
        return;
      }
      markerRunner.refresh(path, () => (model.isDisposed() ? '' : model.getValue()));
    },
    [markerRunner],
  );

  // ref 化刷新函数，供只注册一次的 Monaco 回调取用最新闭包
  useEffect(() => {
    refreshMarkersRef.current = refreshMarkers;
  }, [refreshMarkers]);

  // 文件路径 / 打开列表 ref 同步（只注册一次的 Monaco 回调读它们）
  useEffect(() => {
    filePathRef.current = filePath;
  }, [filePath]);
  useEffect(() => {
    openPathsRef.current = openPaths;
  }, [openPaths]);

  // 重授权/脏上报 ref 同步（同上；写权限判定已改为按文件 kernel.io.isWritable）
  useEffect(() => {
    onReauthRef.current = onReauth;
    onDirtyChangeRef.current = onDirtyChange;
    onStatusInfoRef.current = onStatusInfo;
    onSaveUntitledRef.current = onSaveUntitled;
  }, [onReauth, onDirtyChange, onStatusInfo, onSaveUntitled]);
  // 保存告警镜像（A6 护栏读它：定时器闭包拿不到 state 最新值）
  useEffect(() => {
    pendingChoiceRef.current = pendingChoice;
  }, [pendingChoice]);

  /** 编辑停顿后重算装饰（去抖；换文件时立即算，见文件加载 effect） */
  const scheduleMarkers = useCallback(() => {
    if (markerTimerRef.current !== null) window.clearTimeout(markerTimerRef.current);
    markerTimerRef.current = window.setTimeout(() => {
      markerTimerRef.current = null;
      const model = currentFileModel();
      const path = filePathRef.current;
      if (model && path && refreshMarkersRef.current) refreshMarkersRef.current(model, path);
    }, MARKER_DEBOUNCE_MS);
  }, [currentFileModel]);

  /**
   * 偏好安装器（字体 / 缩放 / 快建议 / 排版 / 显示订阅；REF-FRONT-PERF 搬进
   * `use-editor-preferences.ts`）。本 hook 不注册 effect——安装点仍在实例创建
   * effect 的原来那一行，接线/退订次序与拆前逐字一致。
   */
  const installPreferences = useEditorPreferences();

  // 直连模式开关切换：重算当前文件的可编辑态（readOnly）
  useEffect(() => {
    const ed = editorRef.current;
    const p = filePathRef.current;
    if (!ed || !p) return;
    const canEdit = canEditAt(p);
    applyEditabilityAndSuggest(ed, sourceReadOnlyGate(p, { inWorkspace: inWorkspace(p), canEdit }));
    // 可编辑来源变了 ⇒ 状态栏 EOL 切换入口跟着重算（与 readOnly 同一门）
    pushSelStatus(true);
  }, [directMode, kernel, pushSelStatus]);

  /**
   * 可写性门铃（EDW-P0-AUTH）：文件夹授权成功后 `io.isWritable` 翻了、活动文件没换，
   * 不重挂 `readOnly` 就成"存得下、打不了字"。
   */
  const editabilityRevision = useEditabilityRevision();
  useEffect(() => {
    const ed = editorRef.current;
    const p = filePathRef.current;
    if (!ed || !p) return;
    const entry = entriesRef.current.get(p);
    if (!entry || ed.getModel() !== entry.model) return;
    const canEdit = canEditAt(p);
    applyEditabilityAndSuggest(ed, sourceReadOnlyGate(p, { inWorkspace: inWorkspace(p), canEdit }));
    pushSelStatus(true);
  }, [editabilityRevision, applyEditabilityAndSuggest, pushSelStatus]);

  // 插件内存里的装饰真源换代（KW-14：回放 publish 出台词标注）→ 宿主失效同版本缓存并重跑。
  // 这不改文件、不广播文档真相：只让 `ui.editor.decorator` 的下一轮现取成为屏上真相。
  useEffect(() => {
    return kernel.bus.on('editor.decorationsInvalidated', (p) => {
      for (const [path, entry] of entriesRef.current) {
        if (pathKey(path) !== pathKey(p.filePath)) continue;
        markerRunner.invalidate(path);
        if (refreshMarkersRef.current) refreshMarkersRef.current(entry.model, path);
        break;
      }
    });
  }, [kernel, markerRunner]);

  // 记录最新定位请求（同一文件重复定位靠 nonce 变化触发）
  useEffect(() => {
    revealRef.current = revealLine
      ? {
          line: revealLine,
          ...(revealColumn !== undefined ? { column: revealColumn } : {}),
          ...(revealSpan !== undefined ? { span: revealSpan } : {}),
          ...(revealFocus !== undefined ? { focus: revealFocus } : {}),
          nonce: revealNonce ?? 0,
        }
      : null;
    applyReveal();
  }, [revealLine, revealColumn, revealSpan, revealNonce, revealFocus, filePath, applyReveal]);

  /** 「自己刚写过」的时刻表（P2-5）：只记已打开文件 ⇒ 条目数与标签数同阶 */
  const selfWriteAtRef = useRef(new Map<string, number>());
  /**
   * 脏监听用的自动保存调度 ref（saveRef / runAutosaveRef 同款腰带）：`makeDirtyListener`
   * 定义在 `scheduleAutosave` 之前，用恒稳 ref 读最新调度，避开"工厂依赖后定义函数"的 TDZ。
   */
  const scheduleAutosaveRef = useRef<() => void>(() => undefined);
  /** 保存成功：把该文件 model 的当前版本号立为新基线 */
  const markSaved = useCallback(
    (path: string, entry: ModelEntry) => {
      editorModelPool.setBaseline(path, entry.model.getAlternativeVersionId());
      editorModelPool.setSavedBase(path, entry.model.getValue());
      // 记下"我刚写过"：随后的 watcher 回声按时间窗放行，省掉整篇读盘（见 `isSelfWriteEcho`）
      selfWriteAtRef.current.set(pathKey(path), Date.now());
      onDirtyChangeRef.current?.(path, false);
      if (filePathRef.current === path) setDirty(false);
      // 落盘成功 = 外部冲突已被用户表达处置、连败计数销账（A6 护栏与"只报一次"的复位点）
      externalConflictRef.current.delete(path);
      autosaveFailedRef.current.delete(path);
    },
    [],
  );

  /**
   * 逐 model 脏监听工厂（BUG-4：版本号 O(1) 比较；后台标签的编辑同样上报）。
   *
   * 抽出成**唯一一份**是纪律，不是整理：切换 effect 建条目时用它，真另存为转档
   * （{@link transferBuffer}）换键后**重挂监听**也必须用它——监听闭包把上报路径钉死，
   * 旧监听留着会把「新格子的编辑」报成「旧路径的脏」，正是转档最容易踩的坑。
   * 每组各挂各的监听（共享 model 的另一组由它自己的监听上报）。
   */
  const makeDirtyListener = useCallback(
    (model: Monaco.editor.ITextModel, watchedPath: string): Monaco.IDisposable =>
      model.onDidChangeContent(() => {
        // 探针（内核优化 L0）：击键路径应**恒 <1ms**（dirty 是 O(1)、装饰已去抖）；
        // 若 p95 超 1ms，说明 React 层或别处有未知同步开销。
        const t0 = performance.now();
        try {
          if (reloadingRef.current) return; // 磁盘重载非用户编辑：不报脏、不排装饰
          const d = computeDirty(watchedPath);
          onDirtyChangeRef.current?.(watchedPath, d);
          if (filePathRef.current === watchedPath) {
            setDirty(d);
            scheduleMarkers();
            // C2：活动文件缓冲变化 → 防抖广播"当前真相"；
            // 程序性整篇改写（重命名批量 / 保存前整理）同样走这条通道。
            documentBroadcaster.schedule(watchedPath, () => readDocumentTruth(watchedPath));
            if (d) scheduleAutosaveRef.current(); // A6：脏了才起闲置计时（撤销回干净由 tick 的护栏判掉）
          }
        } finally {
          perf.record('input.handler', performance.now() - t0);
        }
      }),
    // 监听工厂**恒稳引用**——转档重挂与切换 effect 共用同一份，靠 ref 读最新调度（saveRef 同款纪律）
    [computeDirty, documentBroadcaster, readDocumentTruth, scheduleMarkers],
  );

  /** 真另存为的源读数（原文 model 当下真相；不在本 pane ⇒ undefined）——句柄见 EditorPaneActions */
  const readBuffer = useCallback(
    (path: string): { text: string; encoding: string; version: number } | undefined => {
      const key = matchOpenedPath(entriesRef.current.keys(), path);
      const entry = key === null ? undefined : entriesRef.current.get(key);
      if (!entry || entry.model.isDisposed()) return undefined;
      return { text: entry.model.getValue(), encoding: entry.encoding, version: entry.model.getAlternativeVersionId() };
    },
    [],
  );

  /**
   * 真另存为的**编辑器侧转档**（1028 批；池记录换键由调用方**先**做——判据同源，次序固定）。
   *
   * 只做一件事：把以路径为键的本 pane 账目从 `from` 逐条换键到 `to`，**model 引用不换**
   * （撤销栈 / 视图 / 分屏因此原地续命）。换键后：
   * - 脏监听用 `makeDirtyListener(…, to)` 重挂（见上：钉死旧路径的监听会把新编辑报错）；
   * - `clean=true` ⇒ `markSaved(to, entry)` 立基线（标签干净）；`clean=false`（落盘窗口内
   *   又来新输入）⇒ 不立基线、如实报脏（与保存链 `kept-dirty` 同一口径）。
   * `selfWriteAt` 无论干净与否都盖到 `to`：这一格刚被自己写过盘，watcher 回声必须按时刻放行。
   * App 随即把标签 `from`→`to` 换名并触发切换 effect：effect 见 `to` 已在 entriesRef ⇒ 走
   * 「同格重挂」分支（不 acquire、不建监听），本函数的账目因此就是切换那一拍的唯一真相源。
   */
  const transferBuffer = useCallback(
    (from: string, to: string, clean: boolean): boolean => {
      const key = matchOpenedPath(entriesRef.current.keys(), from);
      const entry = key === null ? undefined : entriesRef.current.get(key);
      if (key === null || !entry || entry.model.isDisposed()) return false;
      const resolvedFrom = key;
      entriesRef.current.delete(resolvedFrom);
      entry.listener.dispose();
      entry.listener = makeDirtyListener(entry.model, to);
      entriesRef.current.set(to, entry);
      // 自写回声时刻表随迁（pathKey 尺子与 markSaved 同一条）
      const fromKey = pathKey(resolvedFrom);
      const wroteAt = selfWriteAtRef.current.get(fromKey);
      selfWriteAtRef.current.delete(fromKey);
      selfWriteAtRef.current.set(pathKey(to), wroteAt ?? Date.now());
      // 外部冲突 / 自动保存连败两枚 Set 逐条换键（旧路径不许留着冒充"有冲突待处置"）
      if (externalConflictRef.current.delete(resolvedFrom)) externalConflictRef.current.add(to);
      if (autosaveFailedRef.current.delete(resolvedFrom)) autosaveFailedRef.current.add(to);
      // 视图状态（光标 / 滚动）随迁：活动格现取，非活动格搬内存快照
      const ed = editorRef.current;
      if (resolvedFrom === filePathRef.current && ed) {
        viewStatesRef.current.set(to, ed.saveViewState());
      } else if (viewStatesRef.current.has(resolvedFrom)) {
        viewStatesRef.current.set(to, viewStatesRef.current.get(resolvedFrom) ?? null);
      }
      viewStatesRef.current.delete(resolvedFrom);
      if (breadcrumb.crumbTreeCacheRef.current?.path === resolvedFrom) {
        breadcrumb.crumbTreeCacheRef.current = null;
      }
      // 落账：干净立基线（含 selfWriteAt 与报不脏），不干净则只报脏、不立基线
      if (clean) {
        markSaved(to, entry);
      } else {
        const d = computeDirty(to);
        onDirtyChangeRef.current?.(to, d);
        if (filePathRef.current === to) setDirty(d);
      }
      return true;
    },
    [breadcrumb, computeDirty, makeDirtyListener, markSaved],
  );

  /**
   * **把一份文件转为 UTF-8 并落盘**（C-1 编码闭环的唯一出口，2026-12）。
   *
   * 触发面只有一个：保存被内核拒写且原因是"文本含当前编码表示不了的字符"——
   * 那时作者手里没有别的安全动作（改文本要他自己找哪个字；换个编码另存会丢路径）。
   * 转 UTF-8 是**零损失**的：内容逐字不变，只是文件从此按 UTF-8 存（引擎两档都认）。
   *
   * 纪律与缺省保存逐条对齐：
   * - 走 `sharedSaveLock`（同文件不许两条写盘并存）；
   * - 写只经 `kernel.io.writeBytes`（写允许域 + 原子写由内核把关，**不开新通道**）；
   * - 文本在**点下那一刻**从 model 现取（不是保存失败时那份快照：作者可能已经改了字）；
   * - 落盘后版本未变才立基线（`classifySaveRace`，与 A1 竞态守卫同一把尺），
   *   变了就保持脏——盘上那份确实不是当前编辑器里的内容。
   */
  const convertToUtf8 = useCallback(
    async (path: string): Promise<void> => {
      const entry = entriesRef.current.get(path);
      if (!entry) return;
      const text = entry.model.getValue();
      const versionAtFinalize = entry.model.getAlternativeVersionId();
      try {
        await withPathLock(
          sharedSaveLock,
          path,
          () => writeTextWithEncoding(kernel.io, path, text, 'utf-8'),
          () => undefined,
        );
        if (classifySaveRace(versionAtFinalize, entry.model.getAlternativeVersionId()) !== 'unchanged') {
          notify({ kind: 'info', message: `「${path}」已转为 UTF-8 保存，但期间又有新输入——仍标记为未保存` });
          return;
        }
        markSaved(path, entry);
        setError(null);
        setStatus('已转为 UTF-8 保存');
        notify({ kind: 'info', message: `「${path}」已转为 UTF-8 保存（内容未改动，只是编码变了）` });
      } catch (e: unknown) {
        const msg = errorText(e);
        setError(msg);
        notify({ kind: 'error', message: `转为 UTF-8 保存「${path}」失败：${msg}` });
      }
    },
    [kernel, markSaved, notify],
  );

  /**
   * 保存指定文件（活动标签与后台标签同一条路径；A10 起返回逐文件结果）：
   * - **per-path 互斥**（`sharedSaveLock`）：同文件连点只写一次（第二次记 skipped-busy，
   *   不排队重复落盘）；不同文件互不阻塞——全局锁的旧语义退役；
   * - 先就近征询**保存接管者**（槽 `ui.editor.saveHandler`）：命中（如 `.kojo`）
   *   则由接管者完成"保存源 + 编译产物"，宿主只消费其 `outcome`；
   * - 未命中 → 缺省路径：内核 io `writeText`（保编码保换行，受写白名单约束）；
   * - **EOL 覆盖位**（EOL-OVERRIDE-SAVE 批）：`ModelEntry.eolOverride` 在场
   *   （作者显式切过换行档）⇒ 两条路径都给显式 `{ eol }`（内核语义 = 整段统一，
   *   绕开"逐行保换行"对纯切换的归一；接管者经 `EditorSaveRequest.eol` 透传给
   *   源文件落盘）。落盘成功即清位；位在场但 model 已被撤销回原档 ⇒ 位作废
   *   （`resolveSaveEolOverride` 复核），保存退回缺省；
   * - `needs-choice`（全角空格告警）→ 活动标签弹确认框、**本次不落盘**；后台标签
   *   跳过并计入回执（`quiet` 模式逐条通知收进一条合成回执，跳过必须可见、不静默吞）。
   */
  const savePathDetailed = useCallback(
    async (path: string, choices?: EditorSaveChoices, quiet = false): Promise<SaveFileOutcome> => {
      const entry = entriesRef.current.get(path);
      if (!entry) return { path, status: 'failed', message: '标签已不在编辑器中' };
      if (isUntitledPath(path)) {
        return withPathLock(sharedSaveLock, path, async (): Promise<SaveFileOutcome> => {
          const saveUntitled = onSaveUntitledRef.current;
          if (!saveUntitled) return { path, status: 'failed', message: '当前宿主不支持 Untitled 首次保存' };
          const saved = await saveUntitled(path);
          return saved ? { path, status: 'saved' } : { path, status: 'failed', message: '尚未保存到真实路径' };
        }, (): SaveFileOutcome => ({ path, status: 'skipped-busy' }));
      }
      saveRacedRef.current = false; // 每次保存尝试重记竞态（A6 失败守卫读这一位）
      // EOL 覆盖位在**保存时点**复核（不早缓存）：切了又撤销（Ctrl+Z 回基线）时
      // model 行尾已回原档，覆盖位就地作废——保存退回缺省，不把旧意图强行落盘
      const saveEol = resolveSaveEolOverride(entry.eolOverride, entry.model.getEOL());
      if (entry.eolOverride !== undefined && saveEol === undefined) entry.eolOverride = undefined;
      return withPathLock(
        sharedSaveLock,
        path,
        async () => {
          const isActive = filePathRef.current === path;
          // SAVE-BUTTON-IO-SEAM（出路②）前置拦截：宿主准入门拒过的目录里 TS 批准记录照旧在
          // 册（`kernel.io.isWritable` 为真），但**按下去必然失败**——这条判定吃宿主那份事实，
          // 与工具条按钮的置灰（`saveBlockedByHostWriteDomain` 同一个函数）同生同灭。
          // Ctrl+S / 保存并关闭 / 全部保存都收在这一个口；只挡被拒项目目录之下的路径，
          // 作者工作区与常驻可写根的保存零改动。写域本身**没有**放宽：内核那道闸原样不动。
          if (saveBlockedByHostWriteDomain(path)) {
            if (!quiet) notify({ kind: 'error', message: writeDomainSaveBlockedMessage });
            return { path, status: 'failed', message: writeDomainSaveBlockedMessage };
          }
          // P0 前置拦截：按文件实际可写性判定（工作区恒可写，不被项目授权状态误伤——
          // 双真相源：工作区 = 创作权威，游戏目录 = 部署目标）
          if (!kernel.io.isWritable(path)) {
            if (!quiet) {
              notify({
                kind: 'error',
                // 文案对两态都成立（EDW-P0-AUTH）：游戏项目是"这份文件所在的目录没获批准"，
                // 普通文件夹是"这个文件夹还没授权"——按钮那一下会按当前会话给出对的那条路。
                message: '保存被拒绝：这份文件当前只读（它所在的文件夹还没有获准写入）。',
                action: { label: '去授权', run: () => onReauthRef.current() },
              });
              // 用户已表达明确的写入意图 → 软件主动重弹授权对话框（实机反馈：让用户自己去
              // 发现并点击「重新授权」按钮 = 把软件的责任抛给用户，是设计错误）
              // quiet（全保存）下改由回执挂「去授权」action，一次弹窗不轰炸。
              onReauthRef.current();
            }
            if (isActive) setError('只读：写权限未批准');
            return { path, status: 'failed', message: '项目当前为只读', needsReauth: true };
          }
          const rawText = entry.model.getValue();
          // 保存前整理（E2）：跑 `Shift+Alt+F` 那一份纯函数（同一真源，不复制规则）。
          // 只改**内存文本**并让它落进 model，随后的保存链路一条不绕：写允许域已在上面判过、
          // 编码/行尾由内核 io 保、备份与原子写在 `writeText`/`compileToFile` 里。
          // 全角空格告警因此天然少弹一次：`planSave` 看的就是这份整理后的文本。
          // 规则开关（P2-14）与总开关同一纪律：**落盘前现读**（不存闭包旧值）。
          // 缺省全开 ⇒ 与"开关出现之前"的保存整理逐字等价；作者显式关掉某条
          // （比如全角空格是拿来做对齐的），保存时整理同样不折——否则开关就食言了。
          const prepared = applyFormatOnSave(
            rawText,
            dialectForLanguage(languageFor(path)),
            loadFormatOnSavePref(),
            undefined,
            loadFormatRulesPref(),
          );
          let text = rawText;
          if (prepared.changed) {
            // 走**共用上栈通道**（STACKED-MODEL-EDITS）：前停点 → `pushEditOperations(null, …)` → 后停点
            // ⇒ 整理结果在撤销栈上**恰好占一个元素**，一次 Ctrl+Z 只退整理、作者打字留下。
            // 改前这里裸调 `pushEditOperations([], …)` **前后皆无停点**：栈顶那格（作者上一次打字）
            // 还开着，`EditStack.canAppend` 把整理结果并进那一格 ⇒ Ctrl+S 一次、作者那一步就被吞。
            // 用它而不是 `ed.executeEdits` 是因为后台标签的 model 不在编辑器上（全部保存途中）。
            applyStackedModelEdits(entry.model, toTextEdits(entry.model, prepared.edits));
            text = entry.model.getValue();
          }
          // A1 保存竞态守卫：文本定稿（保存前整理已落地）即快照版本号——写盘窗口内的
          // 新输入只进 model 不进盘，落盘回包后必须版本未变才允许 markSaved 立基线，
          // 否则保持脏并如实报失败（旧链路在 await 之后立基线，把没落盘的字节标成已保存）。
          const versionAtFinalize = entry.model.getAlternativeVersionId();
          const racedAfterWrite = (): SaveFileOutcome => {
            saveRacedRef.current = true; // 写成功了，只是保存窗口内又来了新输入——A6 不当失败报
            if (isActive) setStatus('已保存，但保存期间又有新输入——文件仍标记为未保存');
            else if (!quiet) notify({ kind: 'info', message: `「${path}」保存完成，但保存期间又有新输入——已保留未保存标记` });
            return { path, status: 'kept-dirty' };
          };
          try {
            const handler = pickSaveHandler(kernel, path);
            if (handler) {
              const outcome = await handler.save({
                path,
                text,
                project: kernel.project.current(),
                ...(choices ? { choices } : {}),
                // EOL 覆盖位在场 ⇒ 随请求递给接管者（源文件落盘整段统一到该档；
                // 产物行尾归接管者自己的管线，契约里已写明）。缺席 = 旧请求形状逐字不变
                ...(saveEol ? { eol: saveEol } : {}),
              });
              if (outcome.status === 'needs-choice') {
                if (isActive) {
                  setPendingChoice(outcome.warning); // 尚未落盘：由确认框决定
                  pendingChoiceRef.current = outcome.warning; // A6 护栏读同步镜像（effect 慢一帧，定时器等不起）
                } else if (!quiet) {
                  notify({
                    kind: 'info',
                    message: `「${path}」存在保存告警，全部保存时已跳过——切到该标签单独保存可处理。`,
                  });
                }
                return { path, status: 'skipped-choice' };
              }
              if (outcome.status === 'error') {
                if (isActive) setError(outcome.message);
                else if (!quiet) notify({ kind: 'error', message: `保存「${path}」失败：${outcome.message}` });
                return { path, status: 'failed', message: outcome.message };
              }
              if (classifySaveRace(versionAtFinalize, entry.model.getAlternativeVersionId()) !== 'unchanged') {
                return racedAfterWrite();
              }
              entry.eolOverride = undefined; // 落盘成功（覆盖档已如实写入）⇒ 覆盖位使命完成
              markSaved(path, entry);
              if (isActive) {
                setError(null);
                setStatus(outcome.note ? `${outcome.message} · ${outcome.note}` : outcome.message);
              }
              return { path, status: 'saved' };
            }
            // 缺省保存（无接管者 / 提供者未激活 → 优雅降级）；EOL 覆盖位在场 ⇒
            // 显式 `{ eol }`：内核走"整段统一"，纯切换不再被逐行保换行归一回原档
            await kernel.io.writeText(path, text, saveEol ? { eol: saveEol } : undefined);
            if (classifySaveRace(versionAtFinalize, entry.model.getAlternativeVersionId()) !== 'unchanged') {
              return racedAfterWrite();
            }
            entry.eolOverride = undefined; // 落盘成功（覆盖档已如实写入）⇒ 覆盖位使命完成
            markSaved(path, entry);
            if (isActive) {
              setError(null);
              setStatus(`已保存 ${new Date().toLocaleTimeString()}`);
            }
            return { path, status: 'saved' };
          } catch (e: unknown) {
            // 竞态兜底（批准在保存途中被收回等）：WriteNotAllowedError → 中文人话 + 去授权
            if (e instanceof WriteNotAllowedError) {
              if (!quiet) {
                notify({
                  kind: 'error',
                  message: '保存被拒绝：写入路径不在已批准范围内。',
                  action: { label: '去授权', run: () => onReauthRef.current() },
                });
                onReauthRef.current();
              }
              if (isActive) setError('只读：写权限未批准');
              return { path, status: 'failed', message: '写入路径不在已批准范围内', needsReauth: true };
            }
            const msg = errorText(e);
            // C-1（2026-12）：文本里有**当前文件编码表示不了的字符**（Emoji / 生僻字）。
            // 这类失败与"没权限 / 只读 / 被占用"性质不同——错在文本本身，作者改一个字就能存，
            // 但旧链路只给一句 error toast（"内容含…无法表示的字符"），没有下一步。
            // 这里给出唯一确定安全的那一步：**把这份文件转为 UTF-8**（内容逐字不变）。
            if (isUnencodableError(msg)) {
              const notice = unencodableSaveNotice(path);
              if (isActive) setError(notice.message);
              if (!quiet) {
                notify({
                  kind: 'error',
                  message: notice.message,
                  action: { label: notice.actionLabel, run: () => void convertToUtf8(path) },
                });
              }
              // 全保存（quiet）不弹逐条通知：回执那条 message 里带上同一个出口，
              // 作者切到该标签单独保存即会看到上面那条带动作的通知。
              return { path, status: 'failed', message: notice.message };
            }
            if (isActive) setError(msg);
            else if (!quiet) notify({ kind: 'error', message: `保存「${path}」失败：${msg}` });
            return { path, status: 'failed', message: msg };
          }
        },
        // 同文件在途（连点 / 跨组分屏并发）：拒绝第二次，绝不排队重复写盘
        (): SaveFileOutcome => ({ path, status: 'skipped-busy' }),
      );
    },
    [kernel, markSaved, notify, convertToUtf8],
  );

  /** 保存指定标签（对外保持布尔语义：非 saved 一律 false，与旧调用方零改动） */
  const savePath = useCallback(
    async (path: string, choices?: EditorSaveChoices): Promise<boolean> =>
      (await savePathDetailed(path, choices)).status === 'saved',
    [savePathDetailed],
  );

  /** 保存当前活动标签（Ctrl+S / 工具栏按钮） */
  const save = useCallback(
    async (choices?: EditorSaveChoices): Promise<boolean> => {
      const path = filePathRef.current;
      if (!path) return false;
      return savePath(path, choices);
    },
    [savePath],
  );

  /**
   * 全部保存（A10）：并发池（≤ `SAVE_MAX_CONCURRENCY` 路，防 IPC 洪泛）逐文件走
   * 保存链——不同文件并发写、同文件被 per-path 锁挡成 skipped-busy（不排队重复写）。
   * 成功/失败/跳过逐文件收集成**一条**回执通知（失败不轰炸、needs-choice 跳过必须
   * 可见）；全部 saved 才返回 true（成功的不回滚）。
   */
  const saveAll = useCallback(async (): Promise<boolean> => {
    const targets = openPathsRef.current.filter((p) => computeDirty(p));
    if (targets.length === 0) return true;
    // Untitled 首次保存会连续弹系统对话框：串行处理，避免多个原生对话框互相遮挡。
    if (targets.some(isUntitledPath)) {
      let ok = true;
      for (const path of targets) {
        if (!(await savePathDetailed(path, undefined, true))) ok = false;
      }
      if (!ok) notify({ kind: 'error', message: '有未保存文档尚未落盘——内容仍在编辑器中。' });
      return ok;
    }
    const { ok, receipt } = await runSaveBatch(targets, (p) => savePathDetailed(p, undefined, true));
    if (receipt) {
      notify({
        kind: receipt.kind,
        message: receipt.message,
        // 写允许域拒绝合并进回执后，「去授权」入口跟着这条唯一的通知走
        ...(receipt.needsReauth ? { action: { label: '去授权', run: () => onReauthRef.current() } } : {}),
      });
    }
    return ok;
  }, [computeDirty, savePathDetailed, notify]);

  /**
   * 切换当前活动标签的换行符（W7-H：状态栏 EOL 读数的 LF / CRLF 菜单）。
   *
   * 只改内存 model：`applyEolToModel` 的 `pushEOL`（前后各一停点）改版本号 ⇒ 既有脏判定立刻成立，
   * 切档在栈上自成一段（一次 Ctrl+Z 只退档位），
   * 保存仍走既有链路。**保存面已闭环**（EOL-OVERRIDE-SAVE 批）：显式切换在
   * `ModelEntry.eolOverride` 置位，`savePathDetailed` 仅当位在场时给内核
   * `writeText` 递显式 `{ eol }`（整段统一，绕开逐行保换行的归一），落盘成功清位、
   * 重载 / 外部冲突 / 放弃修改复位（见 savePathDetailed / reloadFromDisk）。
   * 只读 / 预览面拒绝（入口本就不画，这里再守一道，防动作通道被别处直调）。
   */
  const switchEol = useCallback(
    (eol: 'LF' | 'CRLF'): boolean => {
      const path = filePathRef.current;
      const entry = path ? entriesRef.current.get(path) : undefined;
      if (!path || !entry || entry.model.isDisposed()) return false;
      if (!eolSwitchAllowed(path)) return false;
      // 早退判据取 **model** 的真档（EOL-READOUT-TRUTH）：`entry.eol` 是打开时的盘上缓存，
      // 重载（applyDiskText 不改 model 档）与混合行尾文件都会让它与屏幕分家 —— 拿缓存比，
      // 会出现"状态栏说一个档、点另一个档被当成无意义操作吞掉"，菜单从此动不了。
      const current = modelEolOf(entry.model);
      // 读数已是目标档：只收菜单，不制造一次无意义的脏
      if (current === eol) {
        entry.eol = eol; // 缓存跟上真值，别留第二个答案
        return true;
      }
      // 走到这里 model 的档一定与目标不同 ⇒ 真改（applyEolToModel 自己还兜一层 disposed/同档）
      if (!applyEolToModel(entry.model, eol)) return false;
      entry.eol = eol;
      // 覆盖位**只在显式切换这一刻置位**：保存链据此知道"这份文件的换行是作者
      // 改的，落盘要整段统一"，而不是把打开时读到的档位误当覆盖（EOL-OVERRIDE-SAVE）
      entry.eolOverride = eol;
      // 工具条不再重打编码·EOL·行数（批次十一 L13 去重：这份读数只在底部状态栏一处）；
      // 换档本身由 pushSelStatus 立刻上抛状态栏，屏幕与上报同一拍对齐。
      if (filePathRef.current === path) {
        // 状态栏读数立刻换档（并顺带重算 eolSwitchable；脏标记由 model 监听上报）
        pushSelStatus(true);
      }
      return true;
    },
    [eolSwitchAllowed, pushSelStatus],
  );

  /**
   * 以磁盘最新内容重载某个打开中的 model（2026-10-12 审阅补丁，修 B1）。
   *
   * 触发源：内核事件 `file.changed`（谁改盘谁发，例如外部编辑器或生成器落盘）。
   * 若宿主不重载，用户随后 `Ctrl+S` 会用**旧文本覆盖**磁盘上的新内容（真实数据丢失）。
   *
   * 决策纯函数 `decideExternalChange`（noop / reload / conflict）：
   * - `noop`（磁盘 == model，多为自身保存回声）→ 不动（不重置撤销栈/光标）；
   * - `reload`（磁盘变了、model 干净）→ 静默替换并立为新基线，保留视图状态；
   * - `conflict`（磁盘变了、model 脏）→ **绝不静默覆盖**：弹常驻通知说明
   *   「保存将覆盖磁盘内容」，用户可点「重新加载（放弃我的修改）」。
   */
  /** reloadFromDisk 恒稳引用（冲突 toast 的 action 点击时经它**现读盘**重跑；与 saveRef / runAutosaveRef 同款纪律——闭包不持过期文本） */
  const reloadFromDiskRef = useRef<((path: string) => Promise<void>) | null>(null);
  /** 「重新加载」点击意图（一次性：reloadFromDisk 入口消费，强制以现读盘文本落地，不再走冲突提示分支） */
  const forceReloadPathsRef = useRef(new Set<string>());
  const reloadFromDisk = useCallback(
    async (path: string): Promise<void> => {
      if (isUntitledPath(path)) return; // 虚拟文档没有盘面，绝不 readText
      const entry = entriesRef.current.get(path);
      if (!entry) return; // 该文件未打开 → 与编辑器无关
      const forced = forceReloadPathsRef.current.delete(path);
      let text: string;
      let diskEol: 'CRLF' | 'LF' = 'LF';
      try {
        const tf = await kernel.io.readText(path);
        text = tf.text;
        diskEol = tf.eol.toUpperCase() as 'CRLF' | 'LF';
      } catch (e: unknown) {
        notify({
          kind: 'error',
          message: `重新加载「${path}」失败：${errorText(e)}`,
        });
        return;
      }
      // 读盘期间 model 可能已被关闭/替换（标签关闭竞态）→ 放弃
      if (entriesRef.current.get(path) !== entry) return;
      const memoryText = entry.model.getValue();
      const decision = decideExternalChange(memoryText, text, computeDirty(path), editorModelPool.savedBase(path));
      if (decision === 'noop') {
        // 点击重跑时盘已等于 model（如用户手工撤销回同内容）：冲突即已了结，销账放行自动保存
        if (forced) externalConflictRef.current.delete(path);
        return;
      }
      const applyReload = (): void => {
        // 常驻通知的 action 闭包可能晚于标签关闭才被点击——闭包只持 path+text，
        // 落地前现取 entry；缺失或 model 已 dispose（Monaco 标准 API）直接放弃，
        // 绝不对 disposed model setValue 炸异常（深审 A3）。
        const live = entriesRef.current.get(path);
        if (!live || live.model.isDisposed()) return;
        externalConflictRef.current.delete(path); // 用户已处置（放弃我的修改）：A6 护栏放行
        // EOL 覆盖位随重载复位（EOL-OVERRIDE-SAVE）：盘面真相已换，旧切换意图不再
        // 有效；读数同步成盘上多数派（`readText` 探测口径，与首开同源）
        live.eolOverride = undefined;
        live.eol = diskEol;
        const ed = editorRef.current;
        const isActive = filePathRef.current === path;
        const vs = isActive && ed ? ed.saveViewState() : null;
        reloadingRef.current = true;
        try {
          // RELOAD-UNDO-KEEP：差量上栈（`setValue` 会 `_commandManager.clear()` 清掉整条撤销栈
          // = 数据丢失）。盘上内容成为栈上**一个**元素 ⇒ 一次 Ctrl+Z 回到作者自己的改动。
          applyDiskText(live.model, text);
        } finally {
          reloadingRef.current = false;
        }
        const version = live.model.getAlternativeVersionId();
        editorModelPool.setBaseline(path, version);
        editorModelPool.setSavedBase(path, text);
        onDirtyChangeRef.current?.(path, false);
        if (isActive && ed && vs) ed.restoreViewState(vs);
        if (refreshMarkersRef.current) refreshMarkersRef.current(live.model, path);
        // C2：外部改动重载 / 冲突解决后立即补发新真相（活动文件才发；面板不该吃到旧盘文本的残影）
        if (isActive) documentBroadcaster.flush(path, () => readDocumentTruth(path));
        if (isActive) {
          setDirty(false);
          setStatus('已从磁盘重新加载（文件在外部被修改）');
          pushSelStatus(true);
        }
      };
      if (decision === 'reload' || forced) {
        applyReload();
        return;
      }
      if (typeof decision === 'object' && decision.kind === 'merge') {
        const live = entriesRef.current.get(path);
        // 合并窗口内又敲了字 ⇒ 这次不合，等下一个 file.changed（别拿过期 memoryText 覆盖新输入）
        if (!live || live.model.isDisposed() || live.model.getValue() !== memoryText) return;
        externalConflictRef.current.delete(path);
        live.eolOverride = undefined; // 外部冲突以合并收场：旧切换意图一并复位（EOL-OVERRIDE-SAVE）
        editorModelPool.setSavedBase(path, text);
        // RELOAD-MERGE-UNDO：与重载那条腿同一口径（差量上栈，前后各一次 `pushStackElement`），
        // 合并结果在撤销栈上占**一个**元素 ⇒ 一次 Ctrl+Z 回到作者自己的改动。
        // 改前这里是整篇 setValue 落地＝`_commandManager.clear()` 清整条栈（数据丢失级）。
        // 这里不进 reloadingRef：合并结果版本号变了 ⇒ 监听照旧如实上报"仍未保存"（与改前同果）。
        applyDiskText(live.model, decision.text);
        if (filePathRef.current === path) setStatus('已合并磁盘改动与你的未保存改动（还没写入磁盘）');
        notify({
          kind: 'info',
          message: `已把磁盘上对「${path}」的修改和你的未保存修改合并到编辑器里，两边都保住了——内容还没写入磁盘，看过再保存。`,
        });
        return;
      }
      const clashCount = typeof decision === 'object' ? decision.conflicts.length : 0;
      // conflict：外部改动未决期间自动保存必须让路（A6 护栏；处置点 = 重新加载 / 保存成功 / 关标签）
      // 防旧文本覆盖（数据丢失）：action **不闭包本次读到的 text**——点击时经 ref 置一次性强制
      // 意图并重跑 reloadFromDisk 现读盘；点击前若又有第二次外部写入，应用的也是那一刻的真相
      // 而非过期的 T1（旧闭包 T1 + 钉基线为干净 ⇒ 下一次保存覆盖 T2）。
      // 同一文件已有未决冲突时不再叠第二条通知（去重；现存通知的 action 现读盘，同样覆盖新改动）。
      const conflictPending = externalConflictRef.current.has(path);
      externalConflictRef.current.add(path);
      // 外部冲突挂起 ⇒ EOL 覆盖位复位（EOL-OVERRIDE-SAVE）：盘面已出现新真相，
      // 旧切换意图不再自动延续；作者重新处置（重载 / 再切一次）后意图重新成立
      {
        const live = entriesRef.current.get(path);
        if (live && !live.model.isDisposed()) live.eolOverride = undefined;
      }
      if (!conflictPending) {
        notify({
          kind: 'error',
          message:
            clashCount > 0
              ? `磁盘上对「${path}」的修改和你的未保存修改有 ${clashCount} 处撞到了一起——软件没有替你取舍，编辑器里仍是你的内容；现在保存会覆盖磁盘上的新内容。`
              : `「${path}」已在磁盘上被修改，但你有未保存的修改——保存会覆盖磁盘内容。`,
          // 两个动作并列，不替用户选：「看差异」把两边真相摊开（内存侧取点击时刻现值，
          // 盘侧现读——都不许用这次通知闭包住的旧文本），「重新加载」才是放弃我的修改。
          actions: [
            {
              label: '查看差异',
              run: () => {
                const live = entriesRef.current.get(path);
                if (!live || live.model.isDisposed()) return; // 与 applyReload 同款护栏
                void openExternalChangeDiff(
                  { decision, path, memoryText: live.model.getValue() },
                  { io: kernel.io, emitDiffOpen: (p) => kernel.bus.emit('ui.diffView.open', p), notify },
                );
              },
            },
            {
              label: '重新加载（放弃我的修改）',
              run: () => {
                forceReloadPathsRef.current.add(path);
                void reloadFromDiskRef.current?.(path);
              },
            },
          ],
        });
      }
    },
    [kernel, notify, computeDirty, documentBroadcaster, readDocumentTruth],
  );
  reloadFromDiskRef.current = reloadFromDisk;

  // 外部写盘 → 重载对应 model（B1 修复）：宿主只**消费** `file.changed`，不关心具体落盘工具
  //
  // BUG-5 补全（§5.46 记录的已知缺口"add/unlink 不处理"）：
  // - `add` 同样触发重载——外部工具用「删除 + 重建」的方式保存时，去抖窗末态就是 add，
  //   只认 change 会让已打开的 model 停在旧内容上（读者以为"自动重载坏了"）；
  // - `unlink` 不动 model（关标签/清内容都是替用户做决定），但**必须说**：
  //   盘上没了而编辑器还在，是"保存会凭空造回这个文件"的口径问题，不能静默。
  //
  // HK-7（2026-10-13）：事件里的路径是**平台原样**，而 entriesRef 的键是宿主自己的
  // `filePath` —— 裸字符串判等一旦对不上，这条防数据丢失的链路就**静默失效**（没有任何
  // 症状，作者随后 Ctrl+S 覆盖掉外部改动而已）。所以先按 `pathKey()` 找回宿主用的那个键，
  // 之后一律用找回的键：消息里报的也是作者标签上看到的那条路径。
  useEffect(() => {
    const un = kernel.bus.on('file.changed', (ev) => {
      const opened = matchOpenedPath(entriesRef.current.keys(), ev.path);
      if (opened === null) return; // 没打开 → 与编辑器无关
      if (ev.kind === 'unlink') {
        notify({
          kind: 'error',
          message: `「${opened}」已在磁盘上被删除。编辑器里的内容现在是唯一副本——保存会重新创建该文件。`,
        });
        return;
      }
      // 自写回声（P2-5）：刚保存过的 change 必然是 watcher 对自己那一笔的回音 ⇒ 不读盘
      if (isSelfWriteEcho(ev.kind, selfWriteAtRef.current.get(pathKey(opened)), Date.now())) {
        return;
      }
      void reloadFromDisk(opened);
    });
    return un;
  }, [kernel, reloadFromDisk, notify]);

  /**
   * 保存告警的处置（确认框回调）：
   * - `cancel`：放弃本次保存（脏标记保留）；
   * - `save-anyway`：带确认重存（不再追问）；
   * - `fix-and-save`：把编辑器里的 `U+3000` 替换为半角空格（可撤销的编辑）后重存。
   */
  const decideSaveWarning = useCallback(
    (action: 'cancel' | 'save-anyway' | 'fix-and-save') => {
      setPendingChoice(null);
      if (action === 'cancel') return;
      if (action === 'save-anyway') {
        void save({ acknowledgeFullwidthSpace: true });
        return;
      }
      const ed = editorRef.current;
      const model = ed?.getModel();
      if (ed && model) {
        const fixed = model.getValue().split(FULLWIDTH_SPACE).join(' ');
        // FIX-ALL-UNDO-STACK（2026-10-21）：改走 `applyDiskText` 的停点口径（与 RELOAD-UNDO-KEEP
        // 同源，不发明第二套）。旧写法 `executeEdits` + 事后单发 `pushUndoStop` **缺前停点**——
        // monaco 的 EditStack 只要栈顶那格还开着就把整篇替换并进作者刚才的打字里，
        // 第一次 Ctrl+Z 连打字一起吞（真壳取证：屏盘不一致）。前后各一停 ⇒ 替换自成**一个**撤销元素。
        applyDiskText(model, fixed);
      }
      void save();
    },
    [save],
  );

  // 动作句柄注册（宿主标签流程：保存并关闭 / 全部保存 / 真另存为的源读数与转档）
  useEffect(() => {
    registerActions?.({
      save: () => save(),
      savePath: (p) => savePath(p),
      saveAll,
      snapshots,
      switchEol,
      readBuffer,
      transferBuffer,
    });
    return () => registerActions?.(null);
  }, [save, savePath, saveAll, snapshots, switchEol, readBuffer, transferBuffer, registerActions]);

  // 卸载时清空状态栏编辑器信息
  useEffect(() => () => onStatusInfo?.(null), [onStatusInfo]);

  // Ctrl+S 回调经 ref 读最新 save（编辑器只创建一次，save 闭包随 kernel 更新）
  const saveRef = useRef(save);
  saveRef.current = save;

  /* ------------------------ 自动保存（A6；写盘只走上面那一条 save，绝不抄第二条路） ------------------------ */

  /**
   * 闲置到点的一次尝试：现场读数进 `decideAutosave`（护栏判据是纯函数，单测钉死），
   * 放行才调 `saveRef.current()`——同一全局互斥、同一写允许域闸门、同一竞态守卫。
   * 失败如实进通知队列，但同一文件连败只报一次（销账点 = 保存成功 / 关标签）。
   */
  const runAutosave = useCallback(
    async (path: string, trigger: AutosaveTrigger = 'idle'): Promise<void> => {
      // 只管活动标签；per-path 锁被手动保存在途占住 = 这一拍放弃（下一次输入会重新计时）
      if (path !== filePathRef.current || sharedSaveLock.isBusy(path)) return;
      const entry = entriesRef.current.get(path);
      if (!entry || entry.model.isDisposed()) return;
      const decision = decideAutosave({
        mode: loadAutosavePref(),
        trigger,
        dirty: computeDirty(path),
        saving: false,
        saveWarningPending: pendingChoiceRef.current !== null,
        externalChangePending: externalConflictRef.current.has(path),
        // SAVE-BUTTON-IO-SEAM（出路②）：宿主拒过的目录里自动保存同样必然失败——按与保存
        // 按钮同一个判定跳过（不是放宽写域，是不再对着必然被拒的路径白敲 IPC）。
        writable: !isUntitledPath(path) && kernel.io.isWritable(path) && !saveBlockedByHostWriteDomain(path),
      });
      if (decision !== 'run') return;
      if (await saveRef.current()) {
        const live = entriesRef.current.get(path);
        if (live) {
          // 状态栏轻指示：复用 onStatusInfo 同一条上报链路，不新开协议
          // sel 随行——不带的话「选中…」widget 会在自动保存成功的一瞬消失（口径同 pushSelStatus）
          onStatusInfoRef.current?.({
            encoding: live.encoding,
            // 读数现取 model（与 pushSelStatus 同一把尺，见 modelEolOf）
            eol: modelEolOf(live.model),
            lines: live.model.getLineCount(),
            autosavedAt: Date.now(),
            sel: selStatusRef.current,
            eolSwitchable: eolSwitchAllowed(path),
          });
        }
        return;
      }
      // false 的三种含义只有"真失败"该进通知队列：needs-choice 已弹框待决（pendingChoiceRef）、
      // 竞态保脏已自行说话（saveRacedRef）——都不许再叠一条"自动保存未成功"惊扰作者。
      if (pendingChoiceRef.current !== null || saveRacedRef.current) return;
      if (!autosaveFailedRef.current.has(path)) {
        autosaveFailedRef.current.add(path);
        notify({
          kind: 'error',
          message: `自动保存「${path}」未成功——内容仍标记未保存；原因见编辑器上方那条信息带右端的红色提示，手动 Ctrl+S 同样可处理。`,
        });
      }
    },
    [computeDirty, eolSwitchAllowed, kernel, notify],
  );

  /** 闲置去抖：最后一次输入重起计时；关着开关就不挂定时器（零成本）。**恒稳引用**——model 监听只注册一次，靠 ref 读最新 tick（与 saveRef 同款纪律） */
  const runAutosaveRef = useRef(runAutosave);
  runAutosaveRef.current = runAutosave;
  const scheduleAutosave = useCallback((): void => {
    // 工作区信任（EDW-WS-MODEL 第四格）：受限目录不自动写。闸在模块级（workspace-trust），
    // 与 loadAutosavePref 现读同一形态：手动保存/Save All 不受影响，只停自动这条腿。
    if (workspaceAutosaveBlocked()) return;
    if (!autosaveFiresOn(loadAutosavePref(), 'idle')) return;
    if (autosaveTimerRef.current !== null) window.clearTimeout(autosaveTimerRef.current);
    const path = filePathRef.current;
    if (!path) return;
    autosaveTimerRef.current = window.setTimeout(() => {
      autosaveTimerRef.current = null;
      void runAutosaveRef.current(path);
    }, AUTOSAVE_IDLE_MS);
  }, []);
  // 脏监听工厂（定义在上方）经 ref 读这份调度 ⇒ 每渲染把最新 scheduleAutosave 交给腰带
  scheduleAutosaveRef.current = scheduleAutosave;

  /**
   * 窗口失焦（切到别的窗口 / 程序）那一刻存一次（EDW-POLISH 2026-12-01）。
   * 与闲置计时共用 `decideAutosave` 那张护栏表与 `saveRef` 那条保存路——
   * 只是"谁叫醒的"不同；关着这一档就零成本（连监听都不必多做一次判断之外的事）。
   */
  useEffect(() => {
    const onBlur = (): void => {
      if (workspaceAutosaveBlocked()) return;
      if (!autosaveFiresOn(loadAutosavePref(), 'focus-loss')) return;
      const path = filePathRef.current;
      if (path !== null) void runAutosaveRef.current(path, 'focus-loss');
    };
    window.addEventListener('blur', onBlur);
    return () => window.removeEventListener('blur', onBlur);
  }, []);

  /* ---------------- 视图状态跨会话持久化（view-state-store，落盘防抖在 store 内） ---------------- */

  /** 快照当前编辑器（选区 + 滚动读数）→ 持久层。 */
  const persistEditorSlice = (ed: Monaco.editor.IStandaloneCodeEditor, path: string): void => {
    const root = kernel.project.current()?.rootDir;
    if (!root) return;
    const slice = extractViewSlice(ed.saveViewState(), ed.getScrollTop(), ed.getScrollLeft());
    // FIND-STATE-PERSIST 写存点：查找词与三开关随本条视图切片一起落（additive，同 folds 形态）
    if (slice) setViewState(root, path, withFind(slice, readFindState(ed)));
  };
  /** 活动标签的即时快照（光标/滚动事件驱动；store 防抖合并落盘） */
  const snapshotActiveView = (): void => {
    // 换 model 与视图恢复那一拍内的 cursor/scroll/find 事件都不许写存（见 switchingModelRef）
    if (switchingModelRef.current) return;
    const ed = editorRef.current;
    const path = filePathRef.current;
    if (!ed || !path) return;
    // 异步 acquire 竞态闸：`filePathRef` 先于 model 换装更新——不加闸会把 A 的光标/滚动
    // 存进 B 的键下（切回 A 时视图错位）。只认"屏幕 model == 当前路径的真 model"。
    const entry = entriesRef.current.get(path);
    if (!entry || ed.getModel() !== entry.model) return;
    persistEditorSlice(ed, path);
  };

  /** 从持久层恢复：行列钳进当前 model（文件可能变短）；滚动越界由 monaco 内部钳制，不抛 */
  const applyPersistedView = (
    ed: Monaco.editor.IStandaloneCodeEditor,
    model: Monaco.editor.ITextModel,
    path: string,
  ): void => {
    const root = kernel.project.current()?.rootDir;
    if (!root) return;
    const slice = getViewState(root, path);
    if (!slice) return;
    const clamped = clampSlice(slice, model.getLineCount(), (l) => model.getLineMaxColumn(l));
    try {
      // Selection 构造自带归一化（钳制后 start 可能越过 end，交换由 monaco 处理）
      ed.setSelections(
        clamped.selections.map((r) => new monaco.Selection(r.startLineNumber, r.startColumn, r.endLineNumber, r.endColumn)),
      );
      // FOLD-1：折叠状态是视图状态的一部分；恢复走 Monaco 自己的 folding contribution
      // （缺省不挂/形状不认识 ⇒ 返回 undefined，这一拍就等于没折过，不猜）
      const foldState = foldRestoreState(clamped.folds);
      if (foldState) {
        const folding = ed.getContribution(FOLDING_CONTRIBUTION_ID) as
          | { restoreViewState?: (state: unknown) => void }
          | null;
        folding?.restoreViewState?.(foldState);
      }
      ed.setScrollPosition({ scrollTop: clamped.scrollTop, scrollLeft: clamped.scrollLeft });
    } catch {
      // 出错退化 = 这次不恢复：视图状态是易失偏好，绝不反绑打开流程
    }
  };

  // 编辑器实例（仅一次）；卸载时 dispose 全部 model
  // REF-FRONT-PERF：创建/销毁、4 个命令、全局 provider 接线、模型池释放与卸载清账全部
  // 搬进 use-monaco-instance.ts。偏好与面包屑仍在这一条 effect 的原来两拍里安装（安装器
  // 由两个 hook 给出），所以 effect 数量/顺序、退订顺序与拆前逐字一致。
  useMonacoInstance({
    hostRef,
    kernel,
    refs: {
      editorRef,
      entriesRef,
      filePathRef,
      pendingActionsRef,
      actionSeqRef,
      crumbTreeCacheRef: breadcrumb.crumbTreeCacheRef,
      // 同一只 ref 壳交出去（不复制）：标签色轨经 `editor-editability.ts` 现读它给警示档
      unlockedPathsRef,
      viewStatesRef,
      prevPathRef,
    },
    saveRef,
    persistEditorSlice,
    snapshotActiveView,
    publishCursor,
    pushSelStatus,
    onFocusedRef,
    markerTimerRef,
    autosaveTimerRef,
    externalConflictRef,
    autosaveFailedRef,
    installPreferences,
    installBreadcrumb: breadcrumb.install,
    // K2 batch-3：2.0 诊断失败要发一条 error toast（可见提示），出口是壳层通知中心
    notify,
    // 1023 右键覆盖面批（WP1.1）：三条**只透传**的接线——脏判据与重载/授权两处落地
    // 都住在组件或既有模块里，hook 不复制第二份（右键「重新加载磁盘版本」「申请写权限…」用）
    computeDirty,
    reloadFromDiskRef,
    requestWrite: () => onReauthRef.current(),
  });

  // 「标注函数被谁调用」开关（B8）：偏好落地 / 事件订阅 / 退订全在 use-editor-preferences.ts。
  // **调用点必须留在实例创建之后**：create 时 `codeLens` 先落默认关，这一拍才把偏好覆盖上去。
  useCodeLensPreference(editorRef, kernel);

  /**
   * 骨架屏退场①（批次十一 L13）：React 的 effect 按声明顺序执行，本位排在
   * `useMonacoInstance` 的创建 effect 之后 ⇒ 翻 true 时 Monaco 实例必已挂在 host 上。
   * （退场②在切换 effect：首个文件真正落屏才收骨架，见 `setFirstFileShown`。）
   */
  useEffect(() => {
    setEditorBooted(true);
  }, []);

  // Monarch directive 词表同源化（T5）：判据（基底 ∪ 当前项目 adapter 的指令表、等值去重、
  // 回基底）与实例引用计数都住在 `editor-global-providers.ts`——词表喂的是全局那一份 `.erb`
  // language provider，计数留两处必漂（**项目切换不残留上一项目的词表**：`project.closed` /
  // 卸载一律回基底，与 hover 的"表随项目现取"同一纪律）。本 effect 只剩实例侧三件事：
  // 成对计数 + 两个项目事件的触发点。
  useEffect(() => {
    acquireDirectiveWords();
    const applyForCurrentAdapter = (): void => applyDirectiveWords(kernel);
    applyForCurrentAdapter();
    const offOpened = kernel.bus.on('project.opened', () => applyForCurrentAdapter());
    const offClosed = kernel.bus.on('project.closed', () => applyForCurrentAdapter());
    return () => {
      offOpened();
      offClosed();
      releaseDirectiveWords();
    };
  }, [kernel]);

  // 标签关闭 → model 池引用回收（不在 openPaths 中的一律释放；绝不泄漏）。
  // SPLIT-1：同文件可能仍被另一组引用——problems 清理与"报不脏"只在**最后一份**
  // 引用释放（模型真正 dispose）时做，否则一组关标签会端走另一组的波浪线/脏点。
  useEffect(() => {
    const keep = new Set(openPaths);
    for (const [path, entry] of [...entriesRef.current]) {
      if (keep.has(path)) continue;
      // 关闭的是活动标签：切换 effect 不会再为它存视图（条目即释放），此处补最后快照
      if (path === prevPathRef.current) {
        const closing = editorRef.current;
        if (closing && closing.getModel() === entry.model) persistEditorSlice(closing, path);
      }
      entry.listener.dispose();
      const left = editorModelPool.release(path);
      // 装饰缓存跟着本组标签走：新开的 model 版本号会从 1 重新数，留着旧条目就可能
      // 把"上一份 model 的同版本号"当成同一份内容发上屏（判据不成立就不许命中）。
      // 每组各丢各的缓存；共享 model 的另一组由它自己的 runner 继续供。
      markerRunner.dropPath(path);
      // 面包屑树缓存同理：重开同一文件时 model 的版本号会从 1 重新数，
      // 留着旧条目就可能把上一份内容的树当"当前内容"发上屏（与 #F6 同一条理由）。
      if (breadcrumb.crumbTreeCacheRef.current?.path === path) breadcrumb.crumbTreeCacheRef.current = null;
      entriesRef.current.delete(path);
      viewStatesRef.current.delete(path);
      if (left === 0) {
        clearProblems(path); // 最后一份引用：同步清掉该文件在问题面板里的条目
        externalConflictRef.current.delete(path);
        autosaveFailedRef.current.delete(path);
        onDirtyChangeRef.current?.(path, false);
      }
    }
  }, [openPaths, markerRunner]);

  // 切换活动标签（model 复用；首次打开读盘建 model）
  useEffect(() => {
    let cancelled = false;
    void (async () => {
      const ed = editorRef.current;
      if (!ed) return;
      // 先把上一个标签的视图状态存下（光标/滚动原位恢复）
      const prev = prevPathRef.current;
      if (prev && prev !== filePath && entriesRef.current.has(prev)) {
        viewStatesRef.current.set(prev, ed.saveViewState());
        persistEditorSlice(ed, prev);
      }
      let entry = entriesRef.current.get(filePath);
      if (!entry) {
        // 探针：切文件一次性成本 = 读盘 + 建 model（+ 下方 apply 段）
        const stopRead = perf.start('switch.readText');
        try {
          // 崩溃恢复注入（退出/崩溃守护批）：该路径有恢复快照 → 不读盘，直接以快照
          // 内容建 model，基线版本号钉在 0（初始版本号从 1 起数，永不相等）⇒ model
          // 一生出来就是"未保存脏"。恢复**永不自动写游戏目录**：存不存由用户决定。
          // （SPLIT-1：model 经进程级池取——同文件另一组已开则直接共享同一份；
          //   恢复注入只在"全池首次打开"生效，快照语义本就是重启后第一次。）
          // **竞态修复（"app ate my work"批）**：快照只 **peek 不消费**——消费一律推迟到
          // 提交闸之后（!cancelled 且条目落进 entriesRef 且基线已由池钉住）。旧的"取即删"
          // 让快速切换（cancelled 生效）后的重跑拿到 null → 按读盘语义补基线 → 恢复内容
          // 被洗成"干净"：autosave 不存、退出无提示丢弃、外部 file.changed 直接覆盖。
          // 基线钉 0 由**池在建 model 的那一刻**落在记录上（fromRecovery），不依赖闭包里的
          // `recovered` 撑过 await。
          const recovered = peekRecoveredContent(filePath);
          const pooled = await editorModelPool.acquire(
            kernel,
            filePath,
            recovered
              ? { text: recovered.text, encoding: recovered.encoding, eol: recovered.eol }
              : undefined,
          );
          stopRead();
          if (cancelled) {
            // 引用计数对称回收：这次 acquire 不提交就必须 release（refcount-leak 修复——
            // 快速 Ctrl+P 每次竞态都会留下一份没人认领的 model/引用，整个会话不释放）。
            // 快照未消费（peek 语义），下一轮重跑照常能以恢复内容重建。
            editorModelPool.release(filePath);
            return;
          }
          const model = pooled.model;
          // 逐 model 脏监听（BUG-4：版本号 O(1) 比较；后台标签的编辑同样上报）；
          // 每组各挂各的监听（共享 model 的另一组由它自己的监听上报）。
          // 监听工厂与真另存为转档（`makeDirtyListener`）共用**唯一一份**，不分叉两处实现。
          const listener = makeDirtyListener(model, filePath);
          entry = { model, listener, encoding: pooled.encoding, eol: pooled.eol };
          entriesRef.current.set(filePath, entry);
          // 已保存基线只在**本条目首次落进池记录**时按当前版本号落定；池里已有基线就不碰——
          // 恢复件的 0 钉（池建 model 时落的：内容本身就是"未保存"，撤销回快照原样脏标也不消失）
          // 与另一组未保存的保存点都属文件级真相，无条件重设等于"第二组一打开就把第一组的
          // 未保存内容洗成干净"（本批竞态的另一半成因）。
          if (editorModelPool.baseline(filePath) === undefined) {
            editorModelPool.setBaseline(filePath, model.getAlternativeVersionId());
          }
          // 提交成功（条目已入、基线已钉）⇒ 此刻才允许消费恢复快照；内容从此活在共享 model 里，
          // 由 autosave/用户保存接管后续。本轮没真用上快照（池里已是读盘 model）就**不消费**——
          // 留给下一次全池首开。
          if (recovered && pooled.fromRecovery) dropRecoveredContent(filePath);
        } catch (e: unknown) {
          stopRead(); // 幂等：读盘失败时补记一次采样（正常路径已记过则跳过）
          if (!cancelled) {
            setError(errorText(e));
            // 读盘失败 = 这一拍没有内容可上屏：骨架也要退场（错误位独立醒目，见带子右端的状态位）
            setFirstFileShown(true);
          }
          return;
        }
      }
      // 探针：apply 段 = setModel + 选项更新 + 视图恢复 + 装饰刷新（同步可测）
      const stopApply = perf.start('switch.apply');
      prevPathRef.current = filePath;
      // 两道**正交轴**（ADR-0005，两组共同依据）：
      //   轴一 · 目录分野 = 默认可写性：工作区 ERB 是创作源文件恒可编辑；游戏目录 ERB 默认只读。
      //   轴二 · 显式解锁 = 游戏目录里"这一份、这一次"的破例（`unlockedPathsRef`，
      //          按文件按会话、**不落盘**——"上次解锁过就一直可写"会让写保护形同虚设）。
      // 先按文件体量落 Monaco 选项，再挂 model——避免超长文件先在"默认全文级选项"
      // 下渲染一帧（大文件降级清单见 editor-options.ts）。
      const allowEdit = canEditAt(filePath);
      setUnlocked(allowEdit);
      const readOnly = sourceReadOnlyGate(filePath, { inWorkspace: inWorkspace(filePath), canEdit: allowEdit });
      // 档位判据 = 此刻屏幕上这份**原文**的行数；可写态与快建议在 overrides 里盖在档位之后
      const tierLines = entry.model.getLineCount();
      applySizeTier(ed, tierLines, tierOverrides(tierLines, isErbLike(filePath), {
        readOnly,
        // 体量档位也会带 quickSuggestions（代码位开）；只读 / 设置页关掉必须在这里整条盖掉
        quickSuggestions: quickSuggestionsFor(readOnly, loadQuickSuggestionsPref()),
        quickSuggestionsDelay: loadSuggestDelayPref(),
      }, minimapCtxForPath(filePath)));
      // 批次十 S6：落档即报一次（同文件同档由台账去重，切回小文件不打扰）
      reportLargeFileTier({ path: filePath, lineCount: tierLines, isErb: isErbLike(filePath) });
      // FIND-STATE-PERSIST 覆盖修复②·读拍**排在 setModel 之前**：换 model 那拍会同步触发光标/滚动
      // 快照与 find 的 searchScope 事件，`switchingModelRef` 只拦得住宿主这一路写存，别的实例或
      // 上一拍仍可能先把本文件的记录洗掉 ⇒ 晚一拍读到的就是别人的词。写拍必须在 setModel 之后
      // （monaco 换 model 那拍会从 workspace 存储重置开关，放早了被它盖掉）。
      const persistedFindRoot = kernel.project.current()?.rootDir;
      const persistedFind = persistedFindRoot ? getViewState(persistedFindRoot, filePath)?.find : undefined;
      // 换 model 与视图恢复这一拍内的 cursor/scroll/find 事件都不许写存：此刻屏上是 1:1
      // 默认态（查找词还是上一个文件的、光标/折叠尚未恢复），写下去会覆盖该文件已存的视图状态
      try {
        switchingModelRef.current = true;
        ed.setModel(entry.model);
        const vs = viewStatesRef.current.get(filePath);
        if (vs) ed.restoreViewState(vs);
        else applyPersistedView(ed, entry.model, filePath);
        // FIND-STATE-PERSIST 读回点（**必须挂在这条 if/else 之后**：vs 命中的同会话切回路径
        // 压根不进 applyPersistedView，写在里面就漏掉一半）。顺序前提：`setModel` 已在上面跑过，
        // monaco 自己那拍"开关从 workspace 存储重置"已经发生，这里覆盖它才是最终值。
        if (persistedFind) {
          // ②·恢复自身触发一次写存纠偏：放回后立即把"词=记录值"的整条切片纠回来，
          // 免得别的拍已把别的文件的词洗进本条记录（store 自带防抖，无额外落盘成本）。
          if (writeFindState(ed, persistedFind)) persistEditorSlice(ed, filePath);
        }
      } finally {
        switchingModelRef.current = false;
      }
      const dirty = computeDirty(filePath);
      setDirty(dirty);
      onDirtyChangeRef.current?.(filePath, dirty);
      setError(null);
      // 换文件才作废未决的保存告警（避免误对旧文件应用修复）；同文件重跑（依赖抖动 /
      // kernel 换代）不清——否则正弹着的确认框会被静默吞掉，保存意图丢失。
      if (prev !== filePath) setPendingChoice(null);
      // 批次十一 L13 去重：编码·EOL·行数**不再写进工具条**（那份读数只在底部状态栏一处，
      // 由下面的 pushSelStatus 上抛）；换文件这一拍只负责把上一份文件的**瞬时态**清掉，
      // 让元信息位落回空档——陈旧的一句「已保存 12:34」不许骑到新文件头上。
      setStatus('');
      setFirstFileShown(true); // 骨架退场：首个文件已落屏（重复置 true 无副作用）
      if (markerTimerRef.current !== null) window.clearTimeout(markerTimerRef.current);
      markerTimerRef.current = null;
      // 打开/切换即算一次装饰（不等用户编辑）——但**首拍不发起**（1025 切文件批）：
      // 冷开一份 4,800 行文件时这一发要在本任务里同步跑完几路装饰（实测 30–40ms，最大的一路
      // 是整篇表达式诊断），它会把"切过去"那一帧一起撑成 90ms 级的长任务。装饰不是首帧
      // 必需（字、光标位、滚动位都已落定），挪到下一个宏任务再发起：波浪线仍在同一屏期内出现，
      // 用户看不到时序差，而切文件那一拍只剩 `setModel` + 落档。
      markerFrameRef.current = scheduleMarkerRefresh(() => cancelled, () => refreshMarkers(entry.model, filePath));
      pushSelStatus(true);
      applyReveal();
      // C1 反向下行批：setModel + 视图恢复 + 定位都落定后补发一次位点——面板刚切过来
      // 就有位点（此前收到的还是上一份文件的旧位点，消费方按 filePath 判等自会忽略）
      publishCursor();
      stopApply();
    })();
    return () => {
      cancelled = true;
      // 尚未落地的那一拍装饰随本拍作废（下一拍会自己发；见 scheduleMarkerRefresh）
      markerFrameRef.current?.();
      markerFrameRef.current = null;
    };
  }, [kernel, filePath, applyReveal, refreshMarkers, computeDirty, scheduleMarkers, makeDirtyListener, documentBroadcaster, readDocumentTruth, publishCursor]);

  /* ------------------- 只读锁：编辑意图 → 询问 → 解锁 ------------------- */

  /** 解锁 / 回锁当前 ERB（会话内写保护破例，不落盘） */
  const setErbEditable = useCallback(
    (path: string, allowEdit: boolean) => {
      const ed = editorRef.current;
      if (allowEdit) unlockedPathsRef.current.add(path);
      else unlockedPathsRef.current.delete(path);
      // 解锁集合只动 ref ⇒ React 不会因此重渲任何消费者；标签色轨问的就是这一位，
      // 所以在这里（唯一的写入点）摇一次门铃，订阅方自己去读新状态。
      notifyEditabilityChange();
      if (filePathRef.current !== path || !ed) return;
      setUnlocked(allowEdit);
      // 轴二只管游戏目录那一份：工作区文件本就可写，不存在"解锁/回锁"这回事。
      // 回锁时若直连开门仍应保持可编辑（直连是独立的可编辑来源）——上面刚写入的集合
      // 此刻正是 `allowEdit`，所以 `canEditAt` 与 `allowEdit || directEditable(path)` 同值。
      const canEdit = canEditAt(path);
      applyEditabilityAndSuggest(ed, sourceReadOnlyGate(path, { inWorkspace: inWorkspace(path), canEdit }));
      // 可编辑门翻转 ⇒ EOL 切换入口跟着收回/恢复（只读面不提供切换）
      pushSelStatus(true);
    },
    [pushSelStatus],
  );

  // 只读态下用户尝试输入 → 询问"保持只读 / 允许编辑"（Monaco 的只读编辑意图事件）
  useEffect(() => {
    const ed = editorRef.current;
    if (!ed) return;
    const disposable = ed.onDidAttemptReadOnlyEdit(() => {
      const path = filePathRef.current;
      // 门与换文件 effect 同一个（`sourceReadOnlyGate`）：锁着就得给解锁出路（不然只读是死路）
      const canEdit = canEditAt(path);
      if (!sourceReadOnlyGate(path, { inWorkspace: inWorkspace(path), canEdit })) return;
      // 已弹着就不再重复弹（连按键盘会产生一串事件）
      setUnlockAsk((cur) => cur ?? path);
    });
    return () => disposable.dispose();
  }, []);

  /**
   * 失焦补发（状态回放可用性批，2026-11-05）：面板 / 菜单 / 命令的动作按钮都在**编辑器
   * 外面**，而防抖窗口（`DOCUMENT_BROADCAST_DEBOUNCE_MS`）内刚敲的字还没广播出去——
   * 用户敲完就点「判定」，面板手里是上一拍文本（dirty 也可能是上一拍的 false，于是它连
   * textOverride 都不传，引擎读盘拿到改前那份）。blur 严格早于 click 处理，所以离开
   * 编辑器这一拍补一条，面板的点击处理看到的就是当时的缓冲真相。
   *
   * 用 `refresh`（去重）而不是 `flush`：点一下外面就是一次失焦，文本没变时一个字节都不发，
   * 吃全文的面板不会被白重算一遍。
   */
  useEffect(() => {
    const ed = editorRef.current;
    if (!ed) return;
    const disposable = ed.onDidBlurEditorText(() => {
      const path = filePathRef.current;
      if (path !== '') documentBroadcaster.refresh(path, () => readDocumentTruth(path));
    });
    return () => disposable.dispose();
  }, [documentBroadcaster, readDocumentTruth]);

  const decideUnlock = useCallback(
    (allow: boolean) => {
      const path = unlockAsk;
      setUnlockAsk(null);
      if (!path || !allow) return;
      setErbEditable(path, true);
      // 文案只说此刻为真的事（2026-12-10 组长批）：触发面包含普通文件夹会话，
      // 旧句「你改的是游戏目录里的原生文件」在那里是假的。破例本身（只对本次会话有效）
      // 才是最该被看见的事实。
      notify({
        kind: 'info',
        message: '已允许编辑这一份 · 只对本次会话有效',
      });
    },
    [unlockAsk, setErbEditable, notify],
  );

  /**
   * 编辑器动作意图（R8 命令面板补齐批）：命令面板的查找/替换/格式化/重命名/引用
   * 都从这里落地。壳层只发意图（`editor.action.request`），Monaco action id 的知识
   * 留在编辑器这一侧——发起方不必知道 Monaco 的内部命名。
   *
   * 没有活动文件时**可见拒绝**不静默；动作缺席（当前语言没注册对应能力）也明说。
   */
  useEffect(() => {
    const ACTION_IDS = {
      find: 'actions.find',
      replace: 'editor.action.startFindReplaceAction',
      formatDocument: 'editor.action.formatDocument',
      rename: 'editor.action.rename',
      references: 'editor.action.goToReferences',
      gotoLine: 'editor.action.gotoLine',
    } as const;
    const un = kernel.bus.on('editor.action.request', (p) => {
      const ed = editorRef.current;
      if (!ed) {
        notify({ kind: 'info', message: '先打开一份文件，再执行这个动作。' });
        return;
      }
      const action = ed.getAction(ACTION_IDS[p.action]);
      if (!action) {
        notify({ kind: 'info', message: '当前文件类型不支持这个动作。' });
        return;
      }
      void action.run();
    });
    return un;
  }, [kernel, notify]);

  /* ---------------------- 右键面：编辑器外框 ----------------------
   *
   * 外框面在 `editor-pane/preview-menu.ts` 模块顶层登记（`editor`），
   * 这里只做三件事：把「此刻事实」喂进去、把选中项落回**既有**能力、卸载时注销句柄。
   * 分屏多实例按组分槽（`data-editor-group`）：谁被右击就用谁的上下文。
   */

  /**
   * 剪贴板一句话反馈（照 FileTree / tabs-bar 的 copyText 口径）：成功与失败都说话，
   * 不静默吞掉。预览全文可能几十万字，`navigator.clipboard` 是异步的。
   */
  const copyTextForMenu = useCallback(
    (text: string, done: string): void => {
      const clip = typeof navigator === 'undefined' ? undefined : navigator.clipboard;
      if (!clip?.writeText) {
        notify({ kind: 'error', message: '复制失败：当前环境没有可用的剪贴板' });
        return;
      }
      void clip.writeText(text).then(
        () => notify({ kind: 'info', message: done }),
        () => notify({ kind: 'error', message: '复制失败：剪贴板不可用' }),
      );
    },
    [notify],
  );

  /** 外框菜单的"此刻事实"（每次右键现读：路径随标签切换而变） */
  const readEditorFrameMenuContext = useCallback(
    (): EditorFrameMenuContext => ({
      filePath: filePathRef.current || null,
      canRunCommand: canRunContextMenuCommand,
    }),
    [],
  );

  /** 外框菜单的落地：复制路径走剪贴板，其余两项（命令面板 / 设置）交回命令通道 */
  const runEditorFrameMenuAction = useCallback(
    (id: string): void => {
      if (id === EDITOR_FRAME_MENU_IDS.copyPath) {
        const path = filePathRef.current;
        if (!path) return;
        copyTextForMenu(path, '已复制完整路径');
        return;
      }
      // 命令项按"此刻能不能跑"已在构建时补过禁用原因，这里不再叠一句噪声
      runContextMenuCommand(id);
    },
    [copyTextForMenu],
  );

  useEffect(() => {
    setEditorFrameMenuRuntime(groupId, {
      context: readEditorFrameMenuContext,
      run: runEditorFrameMenuAction,
    });
    return () => setEditorFrameMenuRuntime(groupId, null);
  }, [groupId, readEditorFrameMenuContext, runEditorFrameMenuAction]);

  /**
   * 面包屑跳行：`CrumbBar` 是 `memo` 组件（`breadcrumb-bar.tsx`），此前这里传的是内联箭头
   * ⇒ 每次 EditorPane 渲染都是新引用、memo 恒失效，整条链（含派生）跟着重画。
   * 身份稳定后只有 `levels` 真变才重画。
   */
  const revealCrumbLine = useCallback(
    (line: number): void => {
      if (!filePath) return;
      kernel.bus.emit('editor.revealLocation', { filePath, line, source: '面包屑' });
    },
    [filePath, kernel],
  );

  const labelParts = pathLabelParts(filePath);

  /* ------------------- 上下文带显示层派生（批次十一 L13 起；带子收口于 1026 E2 · VIS-15；纯呈现，零判定语义） ------------------- */

  /** 骨架可见：Monaco 未创建，或首个文件还没落屏（此后切换不再闪骨架） */
  const showEditorSkeleton = !editorBooted || (filePath !== '' && !firstFileShown);
  /**
   * 次要徽章族（校验暂停 / 折叠超额）：**已经不上带子**。
   *
   * 带子是"我在哪 + 我能干什么"那一行，而这两枚说的是"这一份文件的检查/折叠被降级了"——
   * 既不是导航也不是动作，混在导航带里就是 VIS-15 点名的病灶（一条 20px 的灰带上顶着一句
   * 告警，读起来像带子坏了）。落点改成**编辑区自身的左下浮层**（`.editor-notice-layer`，
   * 样式见 `editor-crumb-band.css`）：与壳层既有的分区同一口径（项目级错误条固定左下、
   * 通知中心右下），告警跟着**它说的那份文件**出现在代码旁边，而不是跟着带子漂。
   * 状态栏那一格（归 Lane D 的 `ShellLayout.tsx`）是第二个可选落点，本批不伸手——
   * 需要它配合的话由组长收尾（见交付说明）。
   * JSX 仍是**单例**：文案只有一个真源，`ps5-editor-pane-wiring` / `ps5-editor-tiers`
   * 钉的那两句人话与禁词表都照旧吃这一段。
   */
  const bandNoticeNodes = (
    <>
      {/* PS-5 校验暂停闸的可见性（铁律 4「内核不静默」在宿主这一侧的落点）：
          波浪线与右侧问题列表停了，就必须有一句话说它为什么停、以及"内容/保存没受影响"。
          文案走作者口径（不出现 marker / 装饰 / 阈值这类内部词），细节放悬停。
          盒子复用 `.erb-mode-hint` 那一族徽章度量（带子里的解锁态那颗就是同款），不另造一档样式。
          `.erb-mode-notice` 给恒定占位宽：两枚徽章互斥/共存切换不再推着同一行的控件横移。 */}
      {markerPaused[filePath] === true ? (
        <span
          className="erb-mode-hint erb-mode-notice"
          title={
            '这份文件太大，把整篇重算一遍会让界面卡好几秒，所以这里先不给检查结果（行上没有波浪线，右侧问题列表这一份文件是空的）。' +
            ' 你的内容和保存都不受影响；换回较小的文件，检查会自动跟上。'
          }
        >
          <Icon name="warning" size="sm" /> 文件太大，错误检查已暂停
        </span>
      ) : null}
      {/* 折叠超额的那句人话（同一族徽章度量，不另造样式）：说的是"少折了"，
          不是"文件太大所以不给你折"——后者由折叠槽整条不见来表达，两句不许混。 */}
      {foldingCap[filePath] ? (
        <span
          className="erb-mode-hint erb-mode-notice"
          title={
            `这份文件里能折起来的地方太多，界面上只折住最靠前的 ${FOLDING_MAX_RANGES} 处，` +
            `另外 ${foldingCap[filePath].droppedRanges} 处先原样摊着（内容一字未改，往下滚照样能读、能改）。` +
            ' 换回较短的文件就全部折得动。'
          }
        >
          <Icon name="warning" size="sm" /> 折叠太多，只折前 {FOLDING_MAX_RANGES} 处
        </span>
      ) : null}
    </>
  );
  return (
    <div className="editor-pane" data-editor-group={groupId}>
      {/* VIS-15（1026 编辑器体感批 E2）：**一条上下文带**替掉了「工具条 + 面包屑」那两条窄带。
          改前 34px + 20px = 54px 的"又一根灰条 + 又一根更矮的灰条"，读的是同一件事
          （我在哪份文件、这份文件现在怎么样）；改后一条 28px 的带子，左簇 = 导航
          （身份 + 符号链），右簇 = 动作（解锁态 / 状态位 / 保存）。
          样式全部住在本组件自带的切片 `editor-crumb-band.css`（`styles-project.css` 里那批
          `.editor-toolbar …` 从此打不到任何 DOM，是待清残留，不是本带的依据）。

          外框面：右键落在这条带上时给「复制文件路径 / 命令面板 / 打开设置」
          ——`data-context-surface="editor"` 跟着带子的根节点走（原来在 `.editor-toolbar` 上）。
          Monaco 里面的热区（行号槽/小地图/概览标尺/滚动条…）由根路由整片放行，
          这个属性管不到它们，也不该管。 */}
      <div className="editor-crumb-band" data-context-surface="editor">
        <div className="band-nav">
          {/* 身份只在这里出现一次（VIS-15 的第二刀）：标签条已被 Lane D 收成"名 + 脏点"，
              工具条那颗 file-label 属于重复身份 —— 文件身份归**导航簇**。
              项目相对口径三条一件没丢（判据住 `shell-info-design` ⑤，落点随带子改名）：
              · 绝对长前缀 `.file-dir` 仍不上屏（渲染着，由切片在任何宽度下 `display:none`）；
              · 目录与文件名之间那道可见「/」由切片补（`.file-pkg::after`）；
              · 完整绝对路径**恒在** `title={filePath}`，悬停即得。
              旧版整条路径交给 CSS 尾部省略，1280 窗口下 969px 塞进 550px ⇒ 裁掉的正好是
              文件名（UI P4 立的"身份不许裁，前缀可以让"）。 */}
          <span className="file-label" title={filePath}>
            {labelParts.head !== '' ? <span className="file-dir">{labelParts.head}</span> : null}
            {labelParts.tail !== '' ? <span className="file-pkg">{labelParts.tail}</span> : null}
            <span className="file-base">{labelParts.base}</span>
          </span>
          {/* 脏点跟着身份走（它是"这一份文件"的状态，既不是导航也不是动作）。
              恒定占位宽在切片里：非脏→脏的首拍不再推着整条带子横移。 */}
          <span className={`dirty-dot ${dirty ? 'on' : ''}`} title={dirty ? '未保存' : '已保存'}>
            {dirty ? <Icon name="circle-filled" size="xs" /> : null}
          </span>
          {/* 面包屑（D1，宿主自绘）：角色/家族级导航复用 documentSymbol 链（外→内），
              每段后面的把手展开**同级**列表（1020 编辑器体感批，数据在同一棵缓存树上）。
              空链整条不渲染（文件不在任何符号块内 = 没有可信的行号可展示）——
              带子本身仍在（身份与动作都不该跟着符号链一起消失）。
              点击走 `editor.revealLocation` 既有通道跳块头行——不新造导航机制。 */}
          <CrumbBar levels={breadcrumb.crumbLevels} onRevealLine={revealCrumbLine} />
        </div>
        {/* 导航与动作分域那道竖线（吃 --border，不写死色；与壳层工具栏那件同一手法） */}
        <span className="band-divider" aria-hidden="true" />
        <div className="band-actions">
          {/* 次要徽章族（校验暂停 / 折叠超额）**不再上带子**：JSX 单源在上方 `bandNoticeNodes`，
              落点改到编辑区左下的浮层（`.editor-notice-layer`，见 `.editor-body` 那一格）。 */}
          {/* ERB-PARITY G6：这一簇挂在**受保护的作者源文件**上（ERB + kojo 家族），不按语言 id
              手写名单——解锁 / 直连两种破例态必须对每一种受保护语言都看得见（铁律 4：
              只读不能是静默的）。只读默认态不在带子挂胶囊（与底部状态栏是同一件事，去重），
              作者直接敲字时由 Monaco 只读编辑意图弹出解锁询问。 */}
          {(isErbLike(filePath) || isGuardedGameSourcePath(filePath)) && !inWorkspace(filePath) ? (
            unlocked ? (
              // 解锁 = 写保护对这一份文件暂时失效，是**需要被看见**的破例态 → 琥珀警示色；
              // 只读反而是安全默认态 → 中性色（见 styles.css `.erb-mode-hint` 配色口径）。
              <button
                className="erb-mode-hint unlocked"
                onClick={() => setErbEditable(filePath, false)}
                title="已破例允许编辑这一份文件（只对本次会话有效，关闭编辑器即失效）。点击收回这次破例。"
              >
                <Icon name="edit" size="sm" /> 已解锁编辑
              </button>
            ) : directMode && kernel.io.isWritable(filePath) ? (
              /* 直连模式：已获写权限的目录内文件直接可编辑 → 信息色提示（非警示）。 */
              <span
                className="erb-mode-hint direct"
                title="直连模式已开启：这份文件在已获写权限的目录内，可直接编辑（就地修改游戏目录）。写权限仍只来自你批准的可写目录。"
              >
                直连可编辑
              </span>
            ) : null
          ) : null}
          {/* 带子状态位三拆（批次十一 L13）：元信息 / 瞬时态 / 错误各自一档——
              · 元信息：编码·EOL·行数**不再在这里重打**（底部状态栏独一份，去重后元信息位
                落为空档，`.editor-status` 的 min-width 给它留恒定占位，右簇不横移）；
              · 瞬时态：「已保存 12:34」一类，`STATUS_FLASH_MS` 后自动回落元信息位；
              · 错误：独立语义色（--danger）+ 字重，不再与元信息同灰度；持久驻留，
                保存成功 / 换文件复位。长文案整格省略号截断，全文进 title 悬停。 */}
          <span className="editor-status" title={error ?? (status !== '' ? status : undefined)}>
            {error ? (
              <span className="editor-status-error">
                <Icon name="warning" size="sm" /> {error}
              </span>
            ) : status !== '' ? (
              <span className="editor-status-flash">{status}</span>
            ) : (
              <span className="editor-status-meta" aria-hidden="true" />
            )}
          </span>
          {/* 保存三段式（P3-4）：醒目度跟着「有没有东西可存」走——
              只读态整颗**不渲染**（只读的说明只留底部状态栏胶囊一处，2026-10-14 去重口径，
              带子不再重造只读提示，也不摆一颗永远按不动的实心按钮）；
              可写但无改动 = .idle 弱化档（ghost 化，仍 disabled，快捷键行为零改动）；
              改过内容才回到醒目主按钮。判定用 `kernel.io.isWritable` 同一真源，不另立口径。
              SAVE-BUTTON-IO-SEAM（出路②）在此口径上**追加**宿主那一半：TS 批准记录在册但
              宿主准入门拒过的目录里，按钮渲染但置灰、悬停指回常驻错误条的那颗出路按钮
              （`save-button.tsx`；按下去必然失败的动作不再按得动）。 */}
          {isUntitledPath(filePath) || kernel.io.isWritable(filePath) ? (
            <SaveButton
              dirty={dirty}
              hostBlocked={saveBlockedByHostWriteDomain(filePath)}
              onSave={() => void save()}
            />
          ) : null}
        </div>
      </div>
      {/* 装载骨架（批次十一 L13）：Monaco 创建 / 首个文件落屏之前，`.editor-body`
          不再是纯空白——复用效果库的 `.skeleton` 扫光条顶着这一拍（绝对定位覆盖层，
          不参与编辑器测量；实例创建照常进行，骨架到点自动退场）。
          同一层还挂着**降级徽章浮层**（VIS-15 从带子里搬下来的两枚告警）：
          它与骨架都是 `.editor-body` 的绝对定位从属件，都不参与 Monaco 测量；
          浮层整层 `pointer-events: none`、只有徽章自己吃指针，所以不挡代码上的点击。
          状态栏（Lane D 的 `ShellLayout.tsx`）是这类读数的另一个可选落点，本批不动它。 */}
      <div className="editor-body" ref={hostRef}>
        {showEditorSkeleton ? (
          <div className="editor-body-skeleton" aria-hidden="true">
            {EDITOR_SKELETON_WIDTHS.map((w, i) => (
              <div key={i} className="skeleton editor-skeleton-bar" style={{ width: w }} />
            ))}
          </div>
        ) : null}
        <div className="editor-notice-layer">{bandNoticeNodes}</div>
      </div>
      {pendingChoice ? <SaveWarningDialog warning={pendingChoice} onDecide={decideSaveWarning} /> : null}
      {unlockAsk ? (
        <ErbReadonlyAskDialog
          fileName={baseNameOf(unlockAsk)}
          writeApproved={kernel.io.isWritable(unlockAsk)}
          onDecide={decideUnlock}
        />
      ) : null}
    </div>
  );
}
