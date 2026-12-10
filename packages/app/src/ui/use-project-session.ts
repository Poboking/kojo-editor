import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type Dispatch,
  type SetStateAction,
} from 'react';
import type { Kernel } from '@kojo/kernel';
import type { ErbIndex, ErbParserService, GameProject, RecentProject } from '@kojo/plugin-api';
import { errorText, pathKey } from '@kojo/plugin-api';
import { ensureProjectPlugins } from '../bootstrap';
import { invoke, isTauri } from '../bridge/invoke';
import type { RevealTarget } from '../monaco/reveal-position';
import type { AppPhase } from './App';
import { projectDirName } from './window-title';
import {
  alignSplitSizes,
  restoreGroups,
  serializeGroups,
  type EditorGroupsState,
} from './editor-groups';
import { reportDictionaryStatus, variableSchemaFor } from './dictionary-notice-ledger';
import type { Notify } from './NotificationCenter';
import { closeProjectSession } from './project-close';

/**
 * EDW-P7：工作区覆盖的活动根登记——**走懒边**。
 *
 * 为什么不是静态 import：`workspace-overrides.ts` 是纯模型（十几 KB），若被本 hook 静态拖进来
 * 就落进开机图，PS-10 的文件数 / 体积闸当场双红。它真正被用到是在「项目已打开、编辑器要算
 * 生效偏好」那一刻，那时懒 chunk 早已就位；这里 await 一次拿到同一份模块实例即可。
 */
async function syncActiveWorkspaceRoot(root: string | null): Promise<void> {
  pendingWorkspaceRoot = root;
  let setter: (next: string | null) => void;
  try {
    setter = (await import('./workspace-overrides')).setActiveWorkspaceRoot;
  } catch (error) {
    // 懒 chunk 取不到（打包/磁盘异常）不该连坐开项目这件正事：登记失败 = 项目覆盖暂不生效，
    // 全局设置照旧，下一趟再试。出声一次，不静默。
    console.warn('[workspace-overrides] 项目覆盖登记失败，本次按全局设置运行', error);
    return;
  }
  // 竞态闸：`await` 期间若又有一次登记（关项目紧接开项目），后到的口径才是对的，
  // 旧值一律作废——否则一次晚解析的 `null` 会把刚打开的项目覆盖成"没有项目"。
  if (pendingWorkspaceRoot !== root) return;
  setter(root);
}

/** 最近一次请求登记的活动根（只用于上面那道竞态闸） */
let pendingWorkspaceRoot: string | null = null;

/**
 * **会话现场根 → 索引扫描面**（2026-12-06）。
 *
 * 与 `setSessionWriteRoots` 是**两张互不相干**的表：这里只回答"这一会话作者正看着哪棵树"，
 * 一个字节的写权限都不放宽（写仍只有"对话框 / 常驻可写根"两条来源）。
 * 判据在提供方（`erb-parser` 的扫描根合成）：只按扩展名收方言文件，不按目录名猜工程。
 */
function registerSessionScanRoots(kernel: Kernel | null, roots: readonly string[]): void {
  kernel?.setSessionScanRoots?.(roots);
}

/**
 * 排一次 ERB 索引构建（会话现场根登记之后立刻做）。
 *
 * 为什么由宿主踢：没有游戏项目的会话不经过 `kernel.project.open()`，插件收不到
 * `project.opened`，索引不会自己起跑——不踢这一脚，五条语言服务腿要等到作者第一次
 * 按 F12 才懒建（那时手感已经是"第一次没反应"）。失败进状态栏的索引读数（`indexError`），
 * 不静默：索引建不出来是作者该知道的事实。
 */
function kickErbIndex(kernel: Kernel | null, onError: (message: string) => void): void {
  if (!kernel) return;
  try {
    const parser = kernel.services.tryGet<{ ensureIndex?: () => Promise<unknown> }>('erb.parser');
    if (typeof parser?.ensureIndex !== 'function') return;
    void parser.ensureIndex().catch((err: unknown) => onError(String(err)));
  } catch (err) {
    onError(String(err));
  }
}

import { planProjectSwitch } from './project-switch';
import { recoveredPaths } from './recovery-store';
import {
  createSessionFlushScheduler,
  emptySessionRecord,
  planSessionRestore,
  probeExistingPaths,
  sanitizeExtraRoots,
  saveSessionRecord,
  sessionLastKindOf,
  sessionProjectOf,
  upsertSessionProject,
  type SessionFlushScheduler,
  type SessionRecord,
  type SessionRootKind,
} from './session-store';
import { useWorkspaceFolders } from './use-workspace-folders';
import {
  addTrustedRoot,
  decideWorkspaceTrust,
  isTrustedRoot,
  loadTrustedRoots,
  saveTrustedRoots,
  setWorkspaceTrustRestricted,
  type TrustSource,
} from './workspace-trust';
import { isUntitledPath } from './untitled-document';
import { watchRootsOf } from './workspace-folders';
import type { ProjectErrorAction } from './project-error-notice';
import {
  admitProjectWriteDomain,
  getSessionWriteDomainFact,
  initialWriteDomainFact,
  isProjectWritableOf,
  redeliverProjectWriteDomain,
  setSessionWriteDomainFact,
  writeDomainFixAction,
  writeDomainRefusedMessage,
  type WriteDomainAdmission,
} from './write-domain';

/**
 * 项目会话生命周期（REF-FRONT-PERF，2026-10-20）。
 *
 * App 只留 UI state 与渲染；打开 / 关闭 / 写允许域 / 审批 / 会话落盘搬到这里。
 * **行为、effect 顺序、ref 语义逐字保持**：本文件里的函数体是从 App.tsx 原位搬来的，
 * 依赖数组、ref 直读、清理顺序都没有改。唯一的结构变化是把「谁来调用」换成宿主注入。
 *
 * 刻意**没有**搬的东西（拿不准就不硬搬，见交付回执）：
 * - `decideProjectClose` / `decideProjectSwitch`：它们编排保存确认框、退出放行标志与
 *   窗口 close，属于 App 的交互流程，不是项目会话本身；
 * - `recoverCrash` / `resumeSession` / `discardCrash`：欢迎页入口，留在 App；
 * - 会话 flush 的**触发位置**：`useSessionFlush` 必须仍在 App 原来那两个 effect 的位置
 *   调用（效果次序不变）；本文件只提供实现。
 * - 布局变化是否落盘：**WS-06 起已改**——方向 / 焦点组 / 组结构 / 分屏比例 / 附加根
 *   任一变化都会 schedule（签名与 payload 见 `useSessionFlush`），不再"只在标签变化时顺带带"。
 */

/**
 * 只有**口上作品**、没有游戏项目的会话（KW4C 解闸批，2026-11-02）。
 *
 * 作品的真源是 `{userData}/workspaces/<id>/`，与游戏目录是两套真相源；作者要改自己的
 * 东西却必须先开一个游戏目录，这是 S 级缺陷（对标 VSCode「打开文件夹即工作区」）。
 * 这一格把"只有作品"升格成一种**会话形态**，而不是一条要开着游戏才顺带出现的记录。
 *
 * 口径：`dir` 来自内核 `workspaces.projectDir(projectId)`（不是自由路径参数，也不进
 * 写允许域）；会话的根**不在这里拼**，五条腿一律读 `workspace-folders.ts` 那张表；
 * 与游戏会话**互斥**（`openProject` 成功即清空，作品会话只在没有游戏现场时进得来）。
 */
export interface WorkspaceSession {
  readonly projectId: string;
  readonly dir: string;
  readonly name: string;
}

/** 普通文件夹会话：不经过适配器检测，也不自行授予写权限。 */
export interface FolderSession {
  readonly dir: string;
  readonly name: string;
}

/** 切根确认的续跑目标：游戏项目与普通文件夹都复用同一组保存确认。 */
export interface PendingProjectSwitch {
  readonly dir: string;
  readonly paths: ReadonlySet<string>;
  readonly openAsFolder?: boolean;
  /** 单文件父目录会话：脏确认续跑时也只开普通文件夹，不尝试游戏增强。 */
  readonly folderOnly?: boolean;
  readonly pendingOpenFile?: string;
}

/**
 * 「屏上该画哪一面」的**唯一**渲染闸：`editorSurfaceOpen`（KW4C 段③）。
 * 本体与 `visibleProjectError` 同住在 `project-error-notice.tsx`（phase 查表一族，
 * 轻 import 图、可单测）；这里只留出处——会话两态都过同一道闸，判据是
 * `sessionRoot`（游戏根 ∪ 作品目录 ∪ null）而不是 `project`。
 */

/** React ref 的最小形状（避免把 React 类型扩散到参数面） */
export interface RefLike<T> {
  current: T;
}

/**
 * 把项目根交给宿主登记（准入门在 Rust 侧：只有选择器 / 拖放 / App 内确认框亲自交付过的目录才放行）。
 * 拒 = reject ⇒ 由 `write-domain.ts` 折成「这一趟没交付成功」的事实，绝不当成"能写"。
 */
function registerWriteDomainRoot(root: string): Promise<void> {
  return invoke('register_write_domain', { root }).then(() => undefined);
}

/**
 * App 内确认框（**确认即授权**，2026-12-11 去原生弹窗批）：先由宿主 `describe_write_domain`
 * 过落点闸并交回逐字路径，作者在项目自己的 `.modal` 里点「允许写入」后 `confirm_write_domain`
 * 再校验一遍并登记。`true` 之后仍要再走一次 `register_write_domain` 才落定为项目根
 * （判定单点不变）。走懒边：这一簇只在作者真去授权的那一拍用得上。
 */
async function confirmWriteDomainGrant(root: string): Promise<boolean> {
  const { askWriteDomainGrant } = await import('./write-domain-prompt');
  return askWriteDomainGrant(root);
}

export interface OpenProjectOptions {
  keepView?: boolean;
  /** 同根普通文件夹升级为游戏项目：保留激活标签，避免脏模型随编辑器卸载被销毁。 */
  preserveActive?: boolean;
  skipDirtyConfirm?: boolean;
  routeDetectionFailToImport?: boolean;
  /** 文件夹会话已先建立：适配器未命中只提示，不把会话踢回欢迎页。 */
  detectionFailureIsOptional?: boolean;
  /** MM-7：欢迎页「最近文件」跨项目点开——项目打开成功后接着开它（失败分支绝不打开） */
  pendingOpenFile?: string;
  /** 单文件父目录会话：即使触发脏确认，续跑也不尝试游戏识别或写域交付。 */
  folderOnly?: boolean;
  /**
   * 这一趟目录是**从哪儿**进来的（EDW-WS-MODEL 第四格）。缺省 `unknown` ⇒ 按读回处理
   * （有信任记录才放行）。判据与持久层见 `workspace-trust.ts`，这里只传事实。
   */
  trustSource?: TrustSource;
}

/**
 * App 注入的项目会话宿主事实。绝大多数是 useState setter（引用恒稳定），
 * 少数是 ref 与回调——原 App 里的依赖数组因此可以逐字保留。
 */
export interface ProjectSessionHost {
  readonly kernel: Kernel | null;
  readonly project: GameProject | null;
  /**
   * 只有口上作品的会话（KW4C）：与 `project` 互斥，两者都空 = 欢迎页（不在会话里）。
   * 写入只在本 hook（`openWorkspaceSession` / `openProject` / `closeProject` 三处）。
   */
  readonly workspaceSession: WorkspaceSession | null;
  /** 普通文件夹会话（与游戏 / 作品会话互斥）。 */
  readonly folderSession: FolderSession | null;
  /** openProject 的失败回落要读同步事实，不能吃尚未 render 的 state 闭包。 */
  readonly folderSessionRef: RefLike<FolderSession | null>;
  /**
   * 本会话的**现场根**：游戏项目根 ∪ 口上作品目录 ∪ 普通文件夹 ∪ null。
   *
   * 这是"我在不在一个会话里"的唯一判据（此前是 `project !== null`）。监视腿与会话落盘
   * 都吃这一格 ⇒ 作品会话一起生效，不再需要第二条"作品也要挂 watcher"的分支。
   */
  readonly sessionRoot: string | null;
  readonly dirtyRef: RefLike<ReadonlySet<string>>;
  readonly extraRoots: readonly string[];
  readonly notify: Notify;
  readonly cancelPrefetchRef: RefLike<(() => void) | null>;
  /** requestOpenFile 在 App 里声明得更晚；经 ref 取最新（它 deps 为空、引用恒稳定） */
  readonly requestOpenFileRef: RefLike<((path: string) => void) | null>;
  readonly resetProjectUiState: () => void;
  readonly sessionRecordRef: RefLike<SessionRecord>;
  /** 崩溃恢复意图（欢迎页点「恢复」置位；openProject 消费一次即清零） */
  readonly pendingRecoverRef: RefLike<boolean>;

  readonly setPhase: (phase: AppPhase) => void;
  readonly setError: (error: string | null) => void;
  /**
   * 上报一条项目态错误（同文案不重复刷屏）。
   * 第二枚 `action` 是 additive 的出路（WRITE-ADMIT-SPLIT 出路①）：这条错误能走哪条路回去
   * 与文案同生同灭；旧调用方只递 message，照旧是一条没有按钮的错误条。
   */
  readonly raiseError: (message: string, action?: ProjectErrorAction | null) => void;
  readonly setProject: (project: GameProject | null) => void;
  /** 作品会话的**唯一**写入口（本 hook 内在三处调用：进作品会话 / 开游戏项目 / 关会话） */
  readonly setWorkspaceSession: (next: WorkspaceSession | null) => void;
  readonly setFolderSession: (next: FolderSession | null) => void;
  readonly setIndex: (index: ErbIndex | null) => void;
  readonly setIndexing: (indexing: boolean) => void;
  readonly setIndexError: (error: string | null) => void;
  readonly setWritable: (writable: boolean | null) => void;
  readonly setRecent: (recent: RecentProject[]) => void;
  readonly setPendingApproval: (project: GameProject | null) => void;
  readonly setPendingProjectSwitch: (pending: PendingProjectSwitch | null) => void;
  readonly setEditorGroups: Dispatch<SetStateAction<EditorGroupsState>>;
  readonly setPinnedPaths: Dispatch<SetStateAction<ReadonlySet<string>>>;
  /**
   * 分屏比例（WS-06）：恢复会话时由本 hook 一并写回（与组态同源、同一拍提交，
   * 免得 App 的对齐副作用把恢复出来的比例当"长度不符"重置成均分）。
   */
  readonly setSplitSizes: Dispatch<SetStateAction<readonly number[]>>;
  /** 会话级附加根（WS-08）：项目打开时按记录恢复，独立于标签恢复 */
  readonly setExtraRoots: Dispatch<SetStateAction<readonly string[]>>;
  readonly setReveal: (reveal: RevealTarget | null) => void;
  readonly pendingApproval: GameProject | null;
}

export interface ProjectSession {
  readonly openProject: (dir: string, opts?: OpenProjectOptions) => Promise<void>;
  /** 进「只有口上作品」的会话（KW4C）：不认游戏、不注册项目插件、不交付写允许域 */
  readonly openWorkspaceSession: (session: WorkspaceSession, opts?: OpenProjectOptions) => Promise<void>;
  /** 建立普通文件夹会话；false = 脏确认挂起，调用方不得继续适配器增强。 */
  readonly openFolderSession: (session: FolderSession, opts?: OpenProjectOptions) => Promise<boolean>;
  readonly closeProject: () => Promise<void>;
  readonly decideApproval: (allow: boolean) => Promise<void>;
  readonly requestReauth: () => void;
  /** 当前会话是否处于「受限」（读回且无信任记录）：ProjectView 据此摆横幅 */
  readonly trustRestricted: boolean;
  /** 横幅按钮：按第一手档重开一次（= 记一笔信任 + 载入项目插件） */
  readonly trustWorkspace: (dir: string) => Promise<void>;
}

/**
 * 会话标签集装回（退出/崩溃守护批 + MM-9 组态持久化 + WS-06 盘上校验）。
 * 原注释见 App.tsx 历史：恢复件追加在尾部并激活第一个恢复件；pinned 与 tabs 取交集；
 * 无记录且无恢复件 = 保持空，绝不凭空造标签。`groups` 合法则整态换成恢复出的组态，
 * 再贴标签集。
 *
 * WS-06 的补丁：**不再直接信任记录**——记录可能比盘上事实旧（文件被删/移动）。
 * 合并后的标签逐条过 `kernel.io.exists`（有界并发），缺失的剔除、剔除数量给一句
 * 可见说明；布局/orientation 仍照恢复（只要还剩标签）。判据全部住在
 * `session-restore.ts` 的纯函数里（`planSessionRestore` / `probeExistingPaths`），
 * 本 hook 只负责"取记录 → 探盘 → 落状态 → 出声"。
 */
function useRestoreSessionTabs(
  kernel: Kernel | null,
  sessionRecordRef: RefLike<SessionRecord>,
  notify: Notify,
  setEditorGroups: Dispatch<SetStateAction<EditorGroupsState>>,
  setPinnedPaths: Dispatch<SetStateAction<ReadonlySet<string>>>,
  setSplitSizes: Dispatch<SetStateAction<readonly number[]>>,
): (dir: string, recovered: readonly string[]) => Promise<void> {
  return useCallback(
    async (dir: string, recovered: readonly string[]) => {
      const rec = sessionProjectOf(sessionRecordRef.current, dir);
      const restored = rec?.groups !== undefined ? restoreGroups(rec.groups) : null;
      const tabs = [...(rec?.tabs ?? [])];
      for (const p of recovered) if (!tabs.includes(p)) tabs.push(p);
      if (tabs.length === 0) return;
      // 探盘：记录标签 ∪ 组态快照里的标签（多组时两者不一定相等），有界并发
      const candidates = [...new Set([...tabs, ...(restored?.groups.flatMap((g) => g.tabs) ?? [])])];
      const exists = kernel
        ? async (p: string) => isUntitledPath(p) || (await kernel.io.exists(p))
        : async () => true;
      const alive = await probeExistingPaths(candidates, exists);
      const plan = planSessionRestore({
        tabs: rec?.tabs ?? [],
        active: rec?.active ?? null,
        pinned: rec?.pinned ?? [],
        groups: restored,
        recovered,
        exists: (p) => alive.has(p),
      });
      if (plan.note !== null) notify({ kind: 'info', message: plan.note });
      if (plan.focusTabs.length === 0) return; // 全缺：维持空会话（不恢复空壳组）
      setEditorGroups((prev) => {
        const base = plan.groups ?? prev;
        return {
          ...base,
          groups: base.groups.map((g) =>
            g.id === base.activeGroupId ? { ...g, tabs: plan.focusTabs, active: plan.active } : g,
          ),
        };
      });
      setPinnedPaths(new Set(plan.pinned));
      // 分屏比例（WS-06）：与 groups 快照同源；长度对不上由 alignSplitSizes 兜成均分
      if (plan.groups !== null) setSplitSizes(alignSplitSizes(rec?.splitSizes, plan.groups.groups.length));
      else setSplitSizes([]);
    },
    // 与搬迁前同口径：ref 与 useState setter 都稳定，回调身份恒定（kernel/notify 同源）
    [kernel, notify, setEditorGroups, setPinnedPaths, setSplitSizes],
  );
}

/** 打开项目（含换根守卫 / 插件注册 / 写允许域 / 审批 / 索引 / 会话恢复） */
export function useProjectSession(host: ProjectSessionHost): ProjectSession {
  const {
    kernel,
    project,
    workspaceSession,
    folderSession,
    folderSessionRef,
    sessionRoot,
    dirtyRef,
    extraRoots,
    notify,
    cancelPrefetchRef,
    requestOpenFileRef,
    resetProjectUiState,
    sessionRecordRef,
    pendingRecoverRef,
    setPhase,
    setError,
    raiseError,
    setProject,
    setWorkspaceSession,
    setFolderSession,
    setIndex,
    setIndexing,
    setIndexError,
    setWritable,
    setRecent,
    setPendingApproval,
    setPendingProjectSwitch,
    setEditorGroups,
    setPinnedPaths,
    setSplitSizes,
    setExtraRoots,
    setReveal,
    pendingApproval,
  } = host;

  /**
   * 工作区信任的渲染面（EDW-WS-MODEL 第四格）：`true` = 受限（项目插件没载入、
   * 自动保存被闸住），ProjectView 据此摆一条横幅 + 一颗「信任并重新加载」。
   *
   * 判据本身在 `workspace-trust.ts`（纯函数 + KV）；这里只做"开目录那一拍问一次"。
   */
  const [trustRestricted, setTrustRestricted] = useState(false);

  const resolveTrust = useCallback(
    async (dir: string, source: TrustSource | undefined): Promise<{ restricted: boolean }> => {
      const kv = kernel?.storage.global() ?? null;
      const list = kv === null ? [] : await loadTrustedRoots(kv).catch(() => []);
      const decision = decideWorkspaceTrust({
        source: source ?? 'unknown',
        recorded: isTrustedRoot(list, dir),
      });
      setTrustRestricted(decision.restricted);
      // 模块级闸：自动保存调度点在 EditorPane 深处，走这里而不是透传 prop
      setWorkspaceTrustRestricted(decision.restricted);
      if (decision.reason === 'first-hand' && kv !== null) {
        // 第一手 ⇒ 记一笔（下次读回不再受限）。写失败只影响"下次还要再确认一次"，不出声。
        await saveTrustedRoots(kv, addTrustedRoot(list, dir, Date.now())).catch(() => undefined);
      }
      return { restricted: decision.restricted };
    },
    [kernel],
  );

  const restoreSessionTabs = useRestoreSessionTabs(
    kernel,
    sessionRecordRef,
    notify,
    setEditorGroups,
    setPinnedPaths,
    setSplitSizes,
  );

  /**
   * 宿主这一半边的写域事实（WRITE-ADMIT-SPLIT 出路①）：`{dir, grant, reason}`。
   * 「这个项目能不能直接编辑」从此要**同时**吃 TS 批准记录与这一份——以前只看前者，
   * 于是注册被准入门拒了、下面那行 `setWritable(approved !== null)` 仍把 UI 翻成"能编辑"。
   * SAVE-BUTTON-IO-SEAM（出路②）：这份事实的**存储本体**住在 `write-domain.ts` 的会话单例
   * （`setSessionWriteDomainFact` / `getSessionWriteDomainFact`）。写方仍然只有本 hook
   *（开项目 / 重新交付 / 关项目复位这三处，一次都不许多）；读方多了每个文件那颗保存按钮
   * （EditorPane 现读同一份 ⇒ 宿主拒过时置灰），没有第二份真源，也不新造第三套可写态。
   */
  /** 出路动作可能长期挂在错误条上：run 走 ref，按钮永远叫得响当前这份实现（同 App 的 onReauthRef 手法） */
  const redeliverRef = useRef<() => void>(() => undefined);

  /** 一次写域交付的落地：会话事实 + 错误条（含出路）+ 可写态，三者只从这一处写 */
  const applyWriteDomainAdmission = useCallback(
    (admission: WriteDomainAdmission) => {
      setSessionWriteDomainFact(admission.fact);
      if (admission.error === null) setError(null);
      else raiseError(admission.error.message, admission.error.action);
      setWritable(admission.writable);
    },
    [raiseError, setError, setWritable],
  );

  /**
   * 错误条上那颗「允许编辑器写入这个文件夹」的执行体：弹一次 App 内确认框，作者点「允许写入」把这个
   * 项目文件夹**交付**给宿主（确认在渲染进程、登记仍只由宿主做——不新造授权路、不放宽写域），
   * 成功后错误条消失、可写态按两份事实重新对齐；点「取消」或关掉则什么都不变。
   */
  const redeliverWriteDomain = useCallback(async () => {
    const dir = getSessionWriteDomainFact().dir;
    if (!kernel || dir === null || !isTauri()) return;
    const admission = await redeliverProjectWriteDomain({
      dir,
      confirm: confirmWriteDomainGrant,
      register: registerWriteDomainRoot,
      hasApprovalRecord: async () => (await kernel.project.approvedWritableFor(dir)) !== null,
      // 不一致事件只在 open() 期间同步发出，这一趟没有新事件可吃 ⇒ 按无冲突算
      approvalMismatch: false,
      redeliver: () => redeliverRef.current(),
    });
    if (admission === null) return; // 作者取消：现场一切不变
    applyWriteDomainAdmission(admission);
    if (admission.needsApproval) {
      const current = kernel.project.current();
      if (current) setPendingApproval(current);
    }
  }, [applyWriteDomainAdmission, kernel, setPendingApproval]);
  redeliverRef.current = () => void redeliverWriteDomain();

  const grantFolderWritable = useCallback(
    async (session: FolderSession) => {
      if (!kernel) return;
      const mod = await import('./folder-session-auth').catch(() => null);
      if (mod === null) return notify({ kind: 'error', message: '面板没载入' });
      await mod.authorizeFolderSession({ kernel, dir: session.dir, extraRoots, setWritable, notify });
    },
    [extraRoots, kernel, notify, setWritable],
  );

  const openProject = useCallback(
    async (dir: string, opts?: OpenProjectOptions) => {
      if (!kernel) return;
      // folder 会话刚由同步 ref 立起来时 React 尚未 render：增强识别按 ref 认同根，
      // 不能把刚恢复的标签又当成"换项目"清空。
      const currentRoot = kernel.project.current()?.rootDir ?? workspaceSession?.dir ?? folderSessionRef.current?.dir ?? sessionRoot;
      // SAFE-1（2026-10-16）：换根开项目前先过脏确认——旧项目有未保存修改时，
      // recent 点击 / chooseAndOpen / 拖入新目录三条路收在这同一个决策口
      //（与 requestCloseProject 同款三选一），绝不随 EditorPane 卸载静默 dispose。
      // 确认回调续跑时带 skipDirtyConfirm 直进，不再二次弹框。
      const plan = planProjectSwitch(currentRoot, dir, dirtyRef.current, opts);
      if (plan.kind === 'confirm') {
        setPendingProjectSwitch({
          dir,
          paths: plan.paths,
          ...(opts?.pendingOpenFile ? { pendingOpenFile: opts.pendingOpenFile } : {}),
        });
        return;
      }
      // 崩溃恢复意图只对"下一次开项目"生效一次（打开失败也不悬挂到更晚的打开）
      const wantRecovery = pendingRecoverRef.current;
      pendingRecoverRef.current = false;
      // 重载项目（同目录重开）不切回欢迎页：避免「项目被关掉」的错觉
      if (!opts?.keepView) setPhase('opening');
      setError(null);
      // 换项目 / 重开都从"宿主还没表态"起算：上一次交付结果不许踩进这一趟
      setSessionWriteDomainFact(initialWriteDomainFact);
      if (kernel.project.current() === null) kernel.setSessionWriteRoots?.([]);
      // 游戏项目会话不吃"会话现场根"：项目的口上根由 `project.opened` 提供，
      // 两张根清单同时存在只会让扫描面解释成两份（祖先折叠后虽等价，事实面却会撒谎）。
      registerSessionScanRoots(kernel, []);

      // 静默只读修复（P0）：不一致事件只在 open() 期间同步发出——局部订阅，
      // 避免常驻监听与 openProject 状态写入之间的竞态
      let approvalMismatch = false;
      const dragDrop = await import('./drag-drop').catch(() => null);
      const unMismatch = kernel.bus.on('project.writableApprovalMismatch', () => {
        approvalMismatch = true;
      });
      try {
        // PS-10 ②：18 个项目级插件在开项目这一刻才注册（欢迎页不需要它们的面板 / 命令 /
        // 状态栏贡献）。**必须赶在 open() 之前**：插件们挂在 `project.opened` 那一拍上，
        // 漏拍就是级联与快照少一家。指针意图已把这块预热过，这里通常只剩注册。
        // 顺带撤防预取（PS-10 ③）：真加载由下面的 lazy 与这里共同负责，抢跑没有意义。
        // EDW-WS-MODEL 第四格：**受限工作区不载项目插件**（读回且无信任记录）——这是信任闸
        // 的本体动作；内核扫描 / 索引 / 文件树都在 `open()` 里，不受影响。
        cancelPrefetchRef.current?.();
        const trust = await resolveTrust(dir, opts?.trustSource);
        if (!trust.restricted) await ensureProjectPlugins(kernel);
        const p = await kernel.project.open(dir);
        /**
         * TW-DICT-VISIBLE：`project.open()` 返回即 `loadProject` 已把变量字典填好（`project.opened`
         * 就在返回前发出）⇒ 这里是"schema 就绪"的确定时机。词典缺席 / 读失败 ⇒ 一条中文 toast，
         * 同会话同项目同一种失败只说一遍（台账在 `dictionary-notice-ledger.ts`，文案也只住那一侧）。
         * `dictionary` 缺省（实现没陈述）⇒ 不出声——不得把"没陈述"当失败。
         */
        reportDictionaryStatus(notify, p.rootDir, variableSchemaFor(kernel, p.adapterId));
        setProject(p);
        // EDW-P7：项目覆盖的活动根在项目打开这一刻落定（先于任何编辑器挂载），
        // 于是生效偏好从第一帧起就是「全局 ⊕ 本项目覆盖」。规范化（pathKey）由
        // setActiveWorkspaceRoot 自己做，这里给原始 rootDir 即可。
        await syncActiveWorkspaceRoot(p.rootDir);
        // 会话互斥：游戏现场到手，作品 / 普通文件夹会话同时归零。
        setWorkspaceSession(null);
        folderSessionRef.current = null;
        setFolderSession(null);
        // 换项目（欢迎页首开 / 拖入新目录）：旧项目的整套 UI 态整体带走；
        // 同目录 reload 靠 keepView 保住标签，只清激活与定位（原行为）。
        // 换项目即恢复该项目的会话标签集（退出/崩溃守护批）：重启后重开、同会话
        // 切回、崩溃恢复合并，走的是同一条路
        if (currentRoot === null || pathKey(currentRoot) !== pathKey(dir)) {
          resetProjectUiState();
          // WS-08：附加根独立于标签恢复（标签全关但根还在的项目也回得来）；
          // 记录里的根已过绝对路径 / 去重 / 上限清洗，这里再按项目根剔一次自我指涉。
          setExtraRoots(sanitizeExtraRoots(sessionProjectOf(sessionRecordRef.current, dir)?.extraRoots, dir));
          // WS-06：恢复前逐条探盘，缺失标签剔除（剔了会出声）
          await restoreSessionTabs(dir, wantRecovery ? recoveredPaths() : []);
        } else if (!opts?.preserveActive) {
          // 同目录重开：标签保住（keepView），激活与定位清掉——清的是**每组**的激活
          // （多组都还在，激活态一并回空态，与单组时代语义一致）
          setEditorGroups((prev) => ({
            ...prev,
            groups: prev.groups.map((g) => ({ ...g, active: null })),
          }));
          setReveal(null);
        }
        setIndex(null);
        setPhase('project');
        setRecent(await kernel.project.recent());

        // Rust 侧写允许域注册（M3 纵深防御第二道闸）：
        // 允许域 = 项目根目录 + appDataDir；失败 fail-closed（仅 appDataDir 可写）并显式报错。
        // WRITE-ADMIT-SPLIT 出路①：这一趟的结果是一份**独立事实**（宿主到底把写域交出来了
        // 没有），下面那行可写态必须吃它——只看着 TS 批准记录解锁 = UI 表演"能编辑"。
        // 被拒时错误条自带那颗「允许编辑器写入这个文件夹」，点了才交付一次。
        const admission = await admitProjectWriteDomain({
          dir,
          hosted: isTauri(),
          register: registerWriteDomainRoot,
          hasApprovalRecord: async () => (await kernel.project.approvedWritableFor(dir)) !== null,
          approvalMismatch,
          redeliver: () => redeliverRef.current(),
        });
        applyWriteDomainAdmission(admission);

        // BUG-5：起文件监视。根集合 = 项目根 ∪ 口上域 ∪ 存档目录 ∪ 会话级附加根（D1）
        //        ∪ 作者工作区全部根——组装与启动收在下方的专用 effect 里（extraRoots
        //        变化 = 换根，与首开共用同一条路），这里只负责把项目挂上状态。

        // 可写路径批准（首次打开必须由用户显式确认；未批准 = 只读浏览）；
        // 批准记录与新提议不一致（approvalMismatch）同样重弹确认（F1/F2 修复）
        if (admission.needsApproval) setPendingApproval(p);

        // 口上域全量索引：解析器在 project.opened 已自动开建，这里等待其完成。
        // 索引失败**不**回退欢迎页：项目仍可浏览，失败原因走状态栏 + 通知显式呈现
        //（原先会走外层 catch → 用户只见「项目打不开」，无从判断是索引的问题）
        setIndexing(true);
        setIndexError(null);
        const parser = kernel.services.get<ErbParserService>('erb.parser');
        try {
          const idx = await parser.ensureIndex();
          setIndex(idx);
        } catch (e: unknown) {
          const msg = errorText(e);
          setIndexError(msg);
          notify({ kind: 'error', message: `口上域索引构建失败：${msg}` });
        }
        // MM-7：欢迎页「最近文件」跨项目点开的待开文件——项目完全就绪后才落进焦点组
        //（放在成功路径末尾：打开失败走下面的 catch，绝不顺带打开文件）
        if (opts?.pendingOpenFile) requestOpenFileRef.current?.(opts.pendingOpenFile);
      } catch (e: unknown) {
        if (dragDrop?.isAdapterConflictError(e)) {
          // 两个适配器都认领同一目录 = 识别规则重叠（程序性冲突），不是用户选错目录。
          // 点名「谁和谁」但不透传内核英文原文；错误条与通知同时可见。
          const message = dragDrop.adapterConflictMessage(e, dir);
          raiseError(message);
          notify({ kind: 'error', message });
        } else if (dragDrop?.isProjectDetectionError(e)) {
          // 普通文件夹已先建立时，适配器未命中不是终止错误：保留现场，只告知增强缺席。
          if (opts?.detectionFailureIsOptional) {
            notify({ kind: 'info', message: dragDrop.folderOpenedMessage(dir) });
          } else {
            // 直接开游戏项目的旧入口仍保留显式诊断；内部英文术语绝不上屏。
            const toImport = opts?.routeDetectionFailToImport === true;
            notify({
              kind: toImport ? 'info' : 'error',
              message: toImport ? dragDrop.dragDropImportHintMessage(dir) : dragDrop.notGameDirMessage(dir),
            });
            if (toImport) kernel.bus.emit('workspace.importRequested', dragDrop.importRequestedPayload(dir));
          }
          setError(null);
        } else {
          const msg = errorText(e);
          raiseError(msg);
          // 打开失败必须显式可见：只落在 welcome 错误区容易被误读成「项目读不了」而无从下手
          notify({ kind: 'error', message: `打开项目失败：${msg}` });
        }
        // 内核 open() 失败不会关掉还活着的旧项目——留在项目态，别把用户踢回欢迎页
        // （KW4C：作品会话同样是"还活着的现场"，一次失败的游戏目录打开不许把它踢没）
        setPhase(
          kernel.project.current() !== null || workspaceSession !== null || folderSessionRef.current !== null
            ? 'project'
            : 'welcome',
        );
      } finally {
        unMismatch();
        setIndexing(false);
      }
    },
    // 与搬迁前逐字一致：requestOpenFile 经 ref 取（它 deps 链全空、引用恒稳定）
    [kernel, notify, project, workspaceSession, folderSessionRef, sessionRoot, resetProjectUiState, restoreSessionTabs, setFolderSession, setWorkspaceSession],
  );

  /**
   * 进「**只有口上作品**」的会话（KW4C 解闸批，2026-11-02）。
   *
   * 与 {@link openProject} 的三处不同都是刻意的：
   * ① **不**调 `ensureProjectPlugins` / `kernel.project.open`：项目级插件与适配器认领都要
   *    吃游戏现场；这一会话里没有它们，屏上说法见 `recent-workspace-projects.ts` 的
   *    `WORKSPACE_SESSION_GAPS`（每一项一句话，一枚都不许"点了没反应"）；
   * ② **不**交付写允许域、不弹授权框：作品的写走**常驻可写根**（铁律 5），与游戏目录那张
   *    批准表互不继承，可写态直接问 `io.isWritable` 这一份事实；
   * ③ 标签恢复与游戏会话**同一族记录**（`session-store` 按目录键记），所以退出后
   *    「继续上次会话」回得来，不需要第二份会话存储。
   *
   * 根集合仍然**不在这里拼**：四条腿一律读 `useWorkspaceFolders` 那一张表（KW4C 起
   * 没有游戏项目它也交作品目录 + 附加根）。
   */
  const openWorkspaceSession = useCallback(
    async (session: WorkspaceSession, opts?: OpenProjectOptions) => {
      if (!kernel) return;
      // 会话互斥：作品会话的入口只有欢迎页，走到这里还带着游戏现场 = 别的路径没关干净，
      // 不许静默把游戏会话覆盖掉（那会让未保存的标签失去归属）。
      if (project !== null) {
        notify({
          kind: 'info',
          message: `当前还开着游戏项目「${projectDirName(project.rootDir) ?? project.rootDir}」，先关掉它再进作品会话。`,
        });
        return;
      }
      if (workspaceSession !== null && pathKey(workspaceSession.dir) === pathKey(session.dir)) {
        setWorkspaceSession(session); // 同一枚作品重进：只刷新名字与 id，不再走一遍拆除
        await syncActiveWorkspaceRoot(session.dir);
        setPhase('project');
        return;
      }
      // 脏闸与开项目同款口径：这一趟没有确认框可弹（入口只在欢迎页），真踩到就说人话
      if (!opts?.skipDirtyConfirm && dirtyRef.current.size > 0) {
        notify({
          kind: 'info',
          message: '还有未保存的修改，先保存或关掉它们再进作品会话。',
        });
        return;
      }
      const wantRecovery = pendingRecoverRef.current;
      pendingRecoverRef.current = false;
      if (!opts?.keepView) setPhase('opening');
      setError(null);
      // 宿主写域事实属于游戏项目那一趟；作品会话没有这一格 ⇒ 复位成"没交过"，
      // 免得上一条被拒的错误条与置灰的保存按钮跟着踩进新现场
      setSessionWriteDomainFact(initialWriteDomainFact);
      kernel.setSessionWriteRoots?.([]);
      folderSessionRef.current = null;
      setFolderSession(null);
      setWorkspaceSession(session);
      await syncActiveWorkspaceRoot(session.dir);
      // 作品会话同样没有游戏项目：现场根登记进来，索引才按扩展名扫这棵树（2026-12-06）
      registerSessionScanRoots(kernel, [session.dir]);
      resetProjectUiState();
      setExtraRoots(
        sanitizeExtraRoots(sessionProjectOf(sessionRecordRef.current, session.dir)?.extraRoots, session.dir),
      );
      await restoreSessionTabs(session.dir, wantRecovery ? recoveredPaths() : []);
      setIndex(null);
      setIndexError(null);
      // 构建排在这一拍之后：`setIndexError` 刚清过，构建失败的账才不会被这一行覆盖掉
      kickErbIndex(kernel, setIndexError);
      setPhase('project');
      // 可写态取内核 io 的那份事实（常驻可写根认不认这个目录），不引入第二套可写判定
      try {
        setWritable(kernel.io.isWritable(session.dir));
      } catch {
        setWritable(false); // 问不出可写 ⇒ 按只读显示：说不出可写绝不亮成可写
      }
      if (opts?.pendingOpenFile) requestOpenFileRef.current?.(opts.pendingOpenFile);
    },
    [
      kernel,
      notify,
      project,
      workspaceSession,
      resetProjectUiState,
      restoreSessionTabs,
      setWorkspaceSession,
      setWritable,
    ],
  );

  /**
   * 建立普通文件夹会话。复用作品会话的标签恢复 / 附加根 / 监视 / 脏确认，
   * 但不调 `kernel.project.open()`、不注册插件、不交付写允许域。
   */
  const openFolderSession = useCallback(
    async (session: FolderSession, opts?: OpenProjectOptions): Promise<boolean> => {
      if (!kernel) return false;
      // 信任判据与游戏会话同一口径（文件夹会话本来就不载项目插件；这里决定的是
      // 自动保存这门闸——受限目录不自动写，手动保存照旧走写允许域）
      await resolveTrust(session.dir, opts?.trustSource);
      const plan = planProjectSwitch(sessionRoot, session.dir, dirtyRef.current, opts);      if (plan.kind === 'confirm') {
        setPendingProjectSwitch({
          dir: session.dir,
          paths: plan.paths,
          openAsFolder: true,
          ...(opts?.folderOnly ? { folderOnly: true } : {}),
          ...(opts?.pendingOpenFile ? { pendingOpenFile: opts.pendingOpenFile } : {}),
        });
        return false;
      }
      const currentFolder = folderSessionRef.current;
      if (currentFolder !== null && pathKey(currentFolder.dir) === pathKey(session.dir) && opts?.keepView) {
        folderSessionRef.current = session;
        setFolderSession(session);
        // EDW-P7：同目录重开也要重钉一次活动根（首开那条路会钉，这条别漏）
        await syncActiveWorkspaceRoot(session.dir);
        registerSessionScanRoots(kernel, [session.dir]);
        kickErbIndex(kernel, setIndexError);
        setPhase('project');
        try {
          setWritable(kernel.io.isWritable(session.dir));
        } catch {
          setWritable(false);
        }
        if (opts?.pendingOpenFile) requestOpenFileRef.current?.(opts.pendingOpenFile);
        return true;
      }
      // 从游戏会话换到普通文件夹时，先走内核关闭语义：它会收回写根并广播
      // `project.closed`（Rust 侧据此清允许域）。关不掉就留在原现场，绝不带着旧写域进新根。
      if (project !== null || kernel.project.current() !== null) {
        try {
          await kernel.project.close();
        } catch (e: unknown) {
          const message = `关闭当前项目失败：${errorText(e)}`;
          raiseError(message);
          notify({ kind: 'error', message });
          return false;
        }
      }
      const wantRecovery = pendingRecoverRef.current;
      pendingRecoverRef.current = false;
      if (!opts?.keepView) setPhase('opening');
      setError(null);
      setSessionWriteDomainFact(initialWriteDomainFact);
      kernel.setSessionWriteRoots?.([]);
      setPendingApproval(null);
      setProject(null);
      setWorkspaceSession(null);
      folderSessionRef.current = session;
      setFolderSession(session);
      await syncActiveWorkspaceRoot(session.dir);
      // 会话现场根（2026-12-06）：这一会话没有游戏项目，索引的扫描面就靠这一条。
      // 登记后立刻排一次构建——不踢这一脚，语言服务要等作者第一次 F12 才懒建。
      registerSessionScanRoots(kernel, [session.dir]);
      resetProjectUiState();
      setExtraRoots(
        sanitizeExtraRoots(sessionProjectOf(sessionRecordRef.current, session.dir)?.extraRoots, session.dir),
      );
      await restoreSessionTabs(session.dir, wantRecovery ? recoveredPaths() : []);
      setIndex(null);
      setIndexError(null);
      // 构建排在这一拍之后：`setIndexError` 刚清过，构建失败的账才不会被这一行覆盖掉
      kickErbIndex(kernel, setIndexError);
      setPhase('project');
      try {
        setWritable(kernel.io.isWritable(session.dir));
      } catch {
        setWritable(false);
      }
      if (opts?.pendingOpenFile) requestOpenFileRef.current?.(opts.pendingOpenFile);
      return true;
    },
    [
      kernel,
      notify,
      project,
      folderSessionRef,
      sessionRoot,
      raiseError,
      resetProjectUiState,
      resolveTrust,
      restoreSessionTabs,
      setFolderSession,
      setWorkspaceSession,
      setProject,
      setPhase,
      setError,
      setPendingApproval,
      setExtraRoots,
      setIndex,
      setIndexError,
      setWritable,
    ],
  );

  /**
   * 文件监视的根集合收口（D1）：**首开与"加了文件夹"共用同一条路**。
   * 原注释见 App.tsx 历史：`fileWatch.start(roots)` 的语义是「用新的一组根替换旧的」，
   * 所以"加根" = 用完整根集合再 start 一次，不需要先 stop。
   *
   * WS-04 起根集合不再在这里拼：它取自工作区根模型（`workspace-folders.ts`）——
   * 与树 / Ctrl+P / 检索 / 整项目诊断**同一份**根表。作品目录是活读数（本会话新建的作品
   * 也立刻进模型），所以这条 effect 跟的是 `workspaceFolders` 的引用而不是 project 的字面量。
   */
  const sessionFolder = useMemo(() => {
    if (!kernel || folderSession === null) return null;
    try {
      return { dir: folderSession.dir, name: folderSession.name, writable: kernel.io.isWritable(folderSession.dir) };
    } catch {
      return { dir: folderSession.dir, name: folderSession.name, writable: false };
    }
  }, [kernel, folderSession]);
  const workspaceFolders = useWorkspaceFolders(kernel, project, extraRoots, workspaceSession, sessionFolder);
  useEffect(() => {
    // 闸跟的是**会话**（`sessionRoot`）而不是 `project`：KW4C 起"只有作品"也算一个会话，
    // 作品目录与附加根一样要有人盯着（作者在外 editor 里存盘 ⇒ 树/检索要跟上）。
    // 欢迎页（sessionRoot=null）仍不挂 watcher，零额外 IO。
    if (!kernel || sessionRoot === null) return;
    // 只监视模型给定的根：自选项目位置根的**根身**可能正是游戏目录，卷进来等于给整个
    // 游戏目录挂全量 watcher（体量 + 噪声都不该发生）——作品目录才进表（2026-10-27 收窄批）。
    void kernel.fileWatch.start(watchRootsOf(workspaceFolders));
  }, [kernel, sessionRoot, workspaceFolders]);

  /**
   * 受限横幅上的「信任并重新加载」（EDW-WS-MODEL 第四格）：按**第一手**档重开一次
   * （`trustSource: 'dialog'` ⇒ `resolveTrust` 记一笔信任），插件此刻才载入、
   * 自动保存闸同时打开。标签与激活态靠 `keepView` / `preserveActive` 保住。
   */
  const trustWorkspace = useCallback(
    async (dir: string): Promise<void> => {
      if (project !== null && pathKey(project.rootDir) === pathKey(dir)) {
        await openProject(dir, { keepView: true, preserveActive: true, trustSource: 'dialog' });
        return;
      }
      const folder = folderSessionRef.current;
      if (folder !== null) {
        await openFolderSession(folder, { keepView: true, trustSource: 'dialog' });
      }
    },
    [folderSessionRef, openFolderSession, openProject, project],
  );

  const closeProject = useCallback(async () => {
    if (!kernel) return;
    /**
     * 检索面**整族**走动态边（KW-31 减面批，2026-11-03）。
     *
     * 台账欠的那笔账在这里的量法：本文件此前是检索五枚进开机图的**唯一**静态入口
     * （`search-store` 41,419 + `search-query` 19,311 + `search-scope` 13,397 +
     * `bridge/search` 7,610 + `search-stream` 5,501 = **87,238 B**），而欢迎页一枚都用不到
     * ——静态消费面只有下面这一次 `resetSearch()`。真正的用户面（检索面板 / 壳层焦点腿）
     * 全在 `import('./ProjectView')` 的懒边之下，其中 `ProjectView.tsx:31` 静态引同一族
     * ⇒ 项目一开这一族本来就已经在内存里，这一句 `import()` 在会话态下是即时命中。
     *
     * **为什么取在拆除序之前**：`project-close.ts` 的 `reset` 契约写着「必须同步执行完毕」
     * （`closeProjectSession` 把它放在 finally 里，一步都不许多等）。所以这里 await 的只有
     * 「拿到函数」这一件事，拿到之后 `reset` 本体照旧同步逐条走完 —— 拆除序一字未动。
     *
     * **取不到不许静默**（铁律 4）：唯一能取不到的现场是项目界面根本没装起来（错误边界那
     * 条退出路），那时旧检索结果会留在屏后头 —— 出声，且拆除照走，绝不假装清过。
     */
    let resetSearch: (() => void) | null = null;
    try {
      resetSearch = (await import('./search-store')).resetSearch;
    } catch (e: unknown) {
      notify({
        kind: 'error',
        message: `关闭项目时没能清掉上一次的检索结果（回到欢迎页可能还看得见旧条目）：${errorText(e)}`,
      });
    }
    await closeProjectSession({
      kernel,
      // 与搬迁前同相位：Tauri 壳才清 Rust 侧允许域；浏览器壳不发明知会失败的 IPC
      clearWriteDomain: isTauri() ? () => invoke('clear_write_domain').then(() => undefined) : null,
      reportError: raiseError,
      // 拆除序的状态复位与搬迁前逐字同序（含 resetSearch 与 phase 回落）
      reset: () => {
        setProject(null);
        // 作品会话走同一条退出路（KW4C）：`kernel.project.close()` 在没有游戏现场时是
        // 幂等 no-op，监视句柄、检索态、phase 回落都照同一份拆除序收尾，不另开第二条
        setWorkspaceSession(null);
        folderSessionRef.current = null;
        setFolderSession(null);
        void syncActiveWorkspaceRoot(null);
        setIndex(null);
        resetProjectUiState();
        setPendingApproval(null);
        setWritable(null);
        setIndexError(null);
        // WRITE-ADMIT-SPLIT 出路①：宿主写域事实与那条带出路的错误条都只属于这个项目——
        // 项目一关，Rust 侧回到「仅应用数据目录可写」，屏上不许留着"这个项目不能写"的话
        // 和一颗对着空现场按得下去的按钮（clear_write_domain 真失败仍会另报一条）。
        setSessionWriteDomainFact(initialWriteDomainFact);
        kernel.setSessionWriteRoots?.([]);
        // 会话现场根只活在一个会话里：回欢迎页即撤（索引下一次合成扫描根时读到空 ⇒ 不扫）
        registerSessionScanRoots(kernel, []);
        // 信任闸只属于一个会话：回欢迎页即解除（下一趟开目录重新判一次）
        setTrustRestricted(false);
        setWorkspaceTrustRestricted(false);
        setError(null);
        // 检索结果按项目根算出来的：项目一关，旧结果里的路径全部失去意义（留着只会误导）
        // （KW-31：这一格换成上面那次动态取到的函数——同步调用点、同一族拆除序，一字未动）
        resetSearch?.();
        setPhase('welcome');
      },
      setRecent,
    });
  }, [
    kernel,
    notify,
    raiseError,
    resetProjectUiState,
    setIndex,
    setIndexError,
    setPendingApproval,
    setPhase,
    setProject,
    setRecent,
    setFolderSession,
    setWorkspaceSession,
    setWritable,
  ]);

  const decideApproval = useCallback(
    async (allow: boolean) => {
      const p = pendingApproval;
      setPendingApproval(null);
      if (!p || !kernel) return;
      if (!allow) {
        setWritable(false);
        return;
      }
      try {
        await kernel.project.approveWritablePaths(p, p.writablePaths);
        // WRITE-ADMIT-SPLIT 出路①：批的是 TS 那半边记录。宿主没把写域交出来时（准入门拒过），
        // 这里照同一份事实判 ⇒ 仍是只读，并把那条带出路的错误重新挂上屏，别让徽章说谎。
        const hostFact = getSessionWriteDomainFact();
        const writableNow = isProjectWritableOf({
          hasApprovalRecord: true,
          approvalMismatch: false,
          hostGrant: hostFact.grant,
        });
        setWritable(writableNow);
        if (!writableNow && hostFact.grant === 'refused') {
          raiseError(writeDomainRefusedMessage(hostFact), writeDomainFixAction(() => redeliverRef.current()));
        }
      } catch (e: unknown) {
        // 授权失败必须显式可见（P0 实机反馈）：否则对话框一关、徽章仍是「只读」，
        // 用户以为点了没反应（=「无法重新选择权限」）
        const msg = errorText(e);
        raiseError(msg);
        setWritable(false);
        notify({ kind: 'error', message: `写权限授权失败：${msg}` });
      }
    },
    [kernel, pendingApproval, notify, raiseError, setPendingApproval, setWritable],
  );

  /**
   * 重授权入口（定稿 Q9：状态栏徽章点击 + 通知 action 两者都留）。
   *
   * KW4C 补上作品会话那一支：徽章在作品会话里点下去**必须有话说**（铁律 4——按下去
   * 没反应的按钮本仓零容忍）。作品从来就不靠那张项目批准表写盘（常驻可写根，铁律 5），
   * 所以这里不开授权框、也不假装能开，只把"这一格为什么没有授权可批"说清楚。
   */
  const requestReauth = useCallback(() => {
    if (project) {
      setPendingApproval(project);
      return;
    }
    if (workspaceSession !== null) {
      notify({
        kind: 'info',
        message:
          `作品会话里的「${workspaceSession.name}」住在你自己的作品目录，本来就可写——` +
          '这里没有需要授权的游戏目录；要改游戏里的文件，请打开游戏项目。',
      });
      return;
    }
    if (folderSession !== null) {
      void grantFolderWritable(folderSession);
    }
  }, [notify, project, setPendingApproval, workspaceSession, folderSession, grantFolderWritable]);

  return {
    openProject,
    openWorkspaceSession,
    openFolderSession,
    closeProject,
    decideApproval,
    requestReauth,
    trustRestricted,
    trustWorkspace,
  };
}

/* ------------------------------ 会话记录落盘 ------------------------------ */

/**
 * 会话记录的内存权威 + 防抖调度器（原 App.tsx 的 ref 初始化块，S2 #4）。
 * 只建 ref、不注册 effect；`useSessionFlush` 才在 App 原来的两个 effect 位置注册。
 */
export interface SessionStoreOptions {
  readonly editorGroupsRef: RefLike<EditorGroupsState>;
  /**
   * 最近一次打开的现场（欢迎页「继续上次会话」）。
   *
   * KW4C 段③ 起带上**现场类型**：作品目录与游戏目录长得一样，回哪条路必须显式记着
   * （`sessionLastKindOf`），不许拿路径猜——猜错就是「打开作品却被报成不是游戏目录」那句谎。
   */
  readonly onLastRoot: (root: string | null, kind: SessionRootKind) => void;
}

export interface SessionStore {
  readonly sessionRecordRef: RefLike<SessionRecord>;
  readonly sessionFlushRef: RefLike<SessionFlushScheduler | null>;
  /** 启动读回：装载记录并顺手更新「继续上次会话」的目标根 */
  readonly adoptSessionRecord: (rec: SessionRecord) => void;
}

export function useSessionStore(options: SessionStoreOptions): SessionStore {
  const { editorGroupsRef, onLastRoot } = options;
  const sessionRecordRef = useRef<SessionRecord>(emptySessionRecord());
  const sessionFlushRef = useRef<SessionFlushScheduler | null>(null);
  if (sessionFlushRef.current === null) {
    sessionFlushRef.current = createSessionFlushScheduler({
      write: (p) => {
        // MM-9：编辑器组态随会话一起落盘（serializeGroups 的纯数据快照；restoreGroups
        // 判非法不存——editorGroupsRef 读最新组态，不吃陈旧闭包，同 openTabsRef 纪律）
        const next = upsertSessionProject(sessionRecordRef.current, p.root, {
          ...p,
          groups: serializeGroups(editorGroupsRef.current),
        });
        sessionRecordRef.current = next;
        onLastRoot(next.lastRoot, sessionLastKindOf(next));
        void saveSessionRecord(p.kv, next).catch(() => undefined);
      },
    });
  }

  const adoptSessionRecord = useCallback(
    (rec: SessionRecord) => {
      sessionRecordRef.current = rec;
      onLastRoot(rec.lastRoot, sessionLastKindOf(rec));
    },
    [onLastRoot],
  );

  return { sessionRecordRef, sessionFlushRef, adoptSessionRecord };
}

export interface SessionFlushOptions {
  readonly kernel: Kernel | null;
  /**
   * 会话的现场根（KW4C）：游戏项目根 ∪ 口上作品目录 ∪ null。
   *
   * 落盘键与"要不要落盘"都只看这一格 ⇒ 作品会话的标签集与游戏会话的走**同一族记录**
   * （`session-store` 按目录键），不新造第二份会话存储。原来的判据是 `project`，
   * 那是同一件事的第二份写法，已删。
   */
  readonly sessionRoot: string | null;
  /** 这一格的现场类型（游戏 / 作品）：欢迎页「继续上次会话」靠它决定回哪条路 */
  readonly sessionKind: SessionRootKind;
  readonly sessionFlushRef: RefLike<SessionFlushScheduler | null>;
  readonly openTabsRef: RefLike<readonly string[]>;
  readonly activeFileRef: RefLike<string | null>;
  readonly pinnedRef: RefLike<ReadonlySet<string>>;
  /** 依赖项（与搬迁前 effect 的依赖数组同源；payload 仍从 ref 读最新值） */
  readonly openTabs: readonly string[];
  readonly activeFile: string | null;
  readonly pinnedPaths: ReadonlySet<string>;
  /**
   * 组态**布局签名**（WS-06）：方向 / 焦点组 / 每组 id、激活、标签序的稳定签名。
   * 只改焦点、只翻方向、只动组结构也各算一次"布局变了"——此前这些变化一律不落盘
   * （`openTabs` 是焦点组的投影，换个焦点组而标签相同时它可能一字不变）。
   */
  readonly layoutSignature: string;
  /** 分屏比例（WS-06）：拖完分隔条也要落盘；payload 直接带上当前值 */
  readonly splitSizes: readonly number[];
  /** 会话级附加根（WS-08）：加/减根都要落盘，重启后根还在 */
  readonly extraRoots: readonly string[];
}

/**
 * 会话标签集落盘 + 拆除强刷（原 App.tsx 两个 effect，位置由 App 决定）。
 * 判据：
 * - debounce 600ms，写 kernel 全局存储；不在会话里（`sessionRoot` 为 null）不写；
 * - **标签 / 焦点 / 方向 / 组结构 / 分屏比例 / 附加根**任一变化都 schedule（WS-06/08）；
 * - 项目拆除 / kernel 更替 / 卸载：layout 相同步 flushNow，防抖窗口里的最后一拍不丢；
 * - 快照由 schedule 那一刻的值构成，关项目 reset 之后不会再回读现场。
 */
export function useSessionFlush(options: SessionFlushOptions): void {
  const {
    kernel,
    sessionRoot,
    sessionKind,
    sessionFlushRef,
    openTabsRef,
    activeFileRef,
    pinnedRef,
    openTabs,
    activeFile,
    pinnedPaths,
    layoutSignature,
    splitSizes,
    extraRoots,
  } = options;

  useEffect(() => {
    if (!kernel || sessionRoot === null) return;
    sessionFlushRef.current?.schedule({
      root: sessionRoot,
      kind: sessionKind,
      kv: kernel.storage.global(),
      tabs: openTabsRef.current,
      active: activeFileRef.current,
      pinned: [...pinnedRef.current],
      splitSizes,
      extraRoots,
    });
  }, [kernel, sessionRoot, sessionKind, openTabs, activeFile, pinnedPaths, layoutSignature, splitSizes, extraRoots]);

  // 会话拆除（现场归零 / 换根 / kernel 更替 / 组件卸载）：layout 相保证这步在
  // commit 内同步发生；无待写时 flushNow 是 no-op，绝不双写。
  useLayoutEffect(() => {
    return () => {
      sessionFlushRef.current?.flushNow();
    };
  }, [kernel, sessionRoot]);
}
