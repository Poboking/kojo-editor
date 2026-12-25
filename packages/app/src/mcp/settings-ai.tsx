/**
 * 设置页「AI 接入」（P0 契约 · 路 A，ADR-0013）。
 *
 * 独立组件：调 Rust 命令 `mcp_start` / `mcp_stop` / `mcp_status`，把 MCP 服务的
 * 开关、token、已连接客户端、状态做成**可见**的面板。本文件还导出 `AiAccessSection`
 * —— 设置页「AI 接入」节的整节编排（挂 SettingsAi + ApprovalUi + AuditPanel，读数 /
 * 审批 / 撤销 / 审计全接 Rust 既有命令），由 `SettingsPanel.tsx` 动态判断桌面壳后挂载。
 *
 * 铁律 4「不静默」：**三态必须可见**——「未启动」（stopped）/「未授权」（unauthorized）/
 * 「连接失败」（error），外加「运行中 / 已授权待握手 / 处理中」。任何一次 invoke 失败都把
 * 原错误显示出来，不吞、不假装成功。`mcp_status` 的 `clients` 只是**瞬时并发 TCP 连接数**，
 * additive 的 `connections` / `authorizedSessions` / `discoveryPath` 才是接入读数；
 * 逐客户端明细仍由可选 `clients` prop（第四张授权表）与 `connections` prop（内存接入台账）
 * 分别注入：授权 ≠ 连接，「已接入」只认台账命中，未注入时如实显示计数，不编造列表。
 *
 * token 只在 `mcp_start` 的返回值里出现（状态命令不回传明文）。`mcp_start` 对同一运行时
 * **幂等**（二次调用原样返回既有三元组），所以轮换不能靠「再 start 一次」：轮换＝先
 * `mcp_stop` 收回 listener / 发现文件，再 `mcp_start(true)` 起一个新运行时——新运行时的
 * 首次签发必铸新 token（端口也可能变），旧 token 立即失效。轮换会使已连接客户端失效，
 * 界面显式提示，不静默换掉。
 */
import { useCallback, useEffect, useRef, useState, type ReactElement, type ReactNode } from 'react';
import { invoke } from '../bridge/invoke';
import {
  APPROVABLE_PRIVILEGED_TOOLS,
  ApprovalUi,
  type ApprovalBatch,
  type ApprovalItem,
  type ApprovalRootCandidate,
} from './approval-ui';
import { AuditPanel, type AuditEntryView } from './audit-panel';
import { Switch } from '../ui/Switch';
import { Icon } from '../ui/icons';
import { useNotify, type Notify } from '../ui/NotificationCenter';
import { KitSelect, type KitSelectOption } from '../ui-kit/kit-select';
import { rootIdOf } from './workspace-root-id';
import {
  buildDefaultGrantPolicy,
  pushDefaultGrantPolicy,
  readMcpTierMode,
  syncPersistedDefaultGrantPolicy,
  workspaceRootPaths,
  writeMcpAutoStart,
  writeMcpTierMode,
  type AiAccessTierMode,
} from './default-grant';
import type { McpCapabilitySummary, McpSessionScope } from './host-bridge';
// 专用视觉切片走**懒边**：`AiAccessSection` 由 SettingsPanel 动态 import，本 CSS 不进
// main.tsx 的静态链（ps10 开机图把 .css 当叶子，亦不计入文件/字节余量）。
import './settings-ai.css';

/** Rust `server.rs::ClientConnect`（serde camelCase）：接入台账一条回执。 */
export interface McpClientConnection {
  readonly clientId: string;
  readonly ts: string;
  readonly method: string;
}

/** 前端订阅的接入事件名（与 `protocol.rs::MCP_CLIENT_CONNECTED_EVENT` 逐字一致）。 */
export const MCP_CLIENT_CONNECTED_EVENT = 'mcp://client-connected';

/**
 * 生产订阅：Tauri 事件到达即回调。动态 import 保持开机图零 Tauri 依赖；
 * web 调试宿 / 单测没有 Tauri 事件总线时订阅失败不放大成面板故障（轮询读数兜底）。
 */
function defaultSubscribeClientConnected(handler: () => void): () => void {
  let cancelled = false;
  let unlisten: (() => void) | undefined;
  void import('@tauri-apps/api/event')
    .then(({ listen }) => listen(MCP_CLIENT_CONNECTED_EVENT, () => handler()))
    .then((off) => {
      if (cancelled) off();
      else unlisten = off;
    })
    .catch(() => {
      // 无 Tauri 事件总线：接入台账仍由 refresh / 轮询读到，不静默编造「未接入」。
    });
  return () => {
    cancelled = true;
    unlisten?.();
  };
}

/** 默认动作 seam：真实实现按需装载，单测注入 spy 即可断言参数。返回 Promise 供复制反馈判成败。 */
function defaultCopy(text: string): Promise<void> {
  return import('../ui/context-menu-model').then((m) => m.copyTextToClipboard(text));
}
function defaultReveal(path: string): void {
  void import('../ui/reveal-explorer').then((m) => void m.revealInExplorer(path));
}

export type McpClientTier = 'read' | 'edit' | 'privileged';

/**
 * 宿主回传的本机客户端发现项（`mcp_harness_query` 的 `harnesses[]` 投影）。
 * 客户端名、检测数量、连接数量一律由这份数据驱动；界面不写死任何具体客户端名。
 */
export interface HarnessView {
  readonly id: string;
  readonly name: string;
  readonly configPath: string;
  readonly format?: string;
  readonly detected?: boolean;
  readonly configured?: boolean;
}

/** 「一键接入」回执投影：`mcp_harness_configure` 的 written / errors 只取这两列。 */
export interface HarnessConfigureResult {
  readonly written: readonly { readonly name: string }[];
  readonly errors: readonly { readonly message: string }[];
}

/** 逐客户端明细（来自第四张授权表 `mcp_approvals.json`，由集成层注入）。 */
export interface McpClientInfo {
  readonly clientId: string;
  readonly tier?: McpClientTier;
  readonly connected?: boolean;
}

export interface SettingsAiProps {
  /** 可选的逐会话授权列表（第四张表；**不是**连接态，连接态由 `connections` 判定）。 */
  readonly clients?: readonly McpClientInfo[];
  /** additive：Rust 内存接入台账（首条已鉴权请求起，含 `initialize`）。 */
  readonly connections?: readonly McpClientConnection[];
  /**
   * 注入动作 seam：生产按需装载剪贴板 / 资源管理器，单测注入 spy。允许返回 Promise：
   * resolve ⇒ 按钮短暂变「已复制 ✓」；reject ⇒ 走 notify（UI-05 复制反馈）。旧的
   * fire-and-forget 形状（返回 void）依旧兼容，旧消费方零改动。
   */
  readonly onCopy?: (text: string) => void | Promise<void>;
  readonly onReveal?: (path: string) => void;
  /** 状态轮询间隔（毫秒），0 = 关闭轮询；默认 4000。 */
  readonly pollMs?: number;
  /** 每次读数（含读失败 ⇒ null）回传 status；宿主据此门控台账查询（UI-01）。 */
  readonly onStatus?: (s: McpStatus | null) => void;
  /** 可选：传入后在「已授权会话」每行渲染撤销按钮（UI-14）；缺省不渲染，旧消费方形状不变。 */
  readonly onRevoke?: (clientId: string) => void;
  /** 撤销动作进行中：行内撤销按钮禁用。 */
  readonly revokeDisabled?: boolean;
  /** 通知 seam（复制失败等）；缺省用全局 NotificationCenter。 */
  readonly onNotify?: Notify;
  /**
   * 命令执行器注入 seam（additive，2026-11-06）：缺省沿用 `invoke`（生产 Tauri IPC），
   * 单测注入假实现即可验证「轮换先 stop 再 start」「三态上屏」而不起 GUI / HTTP。
   * 旧消费方只传 clients / pollMs 时形状零变化；类型定义在下方「可注入动作」区。
   */
  readonly runner?: McpCommandRunner;
  /**
   * 主面板「接入状态条」的客户端数据（additive，2026-11-07）：由 `AiAccessSection`
   * 用宿主查询结果注入；单测直接注入假数据即可验证名字 / 计数随数据变化而不起 IPC。
   * 未注入时界面如实显示「客户端信息暂不可用」，绝不编造客户端列表（铁律 4）。
   */
  readonly harnesses?: readonly HarnessView[];
  /** 「一键接入」动作：生产由编排层注入（内部走 `mcp_harness_configure`）；单测注入 spy。 */
  readonly onConfigure?: () => Promise<HarnessConfigureResult>;
  /** 宿主客户端发现失败的独立回执（铁律 4：单独上屏，不静默装作零客户端）。 */
  readonly harnessNote?: string;
  /** 折叠状态注入 seam：编排层统一门控（advanced 面板随之同步）；缺省本地自管。 */
  readonly moreOpen?: boolean;
  readonly subOpen?: boolean;
  readonly onToggleMore?: () => void;
  readonly onToggleSub?: () => void;
  /** 能力档位初始值 seam（缺省读 localStorage 持久化偏好 `kojo.mcp.tierMode`，默认 `full`）。 */
  readonly initialTierMode?: AiAccessTierMode;
  /** 第四张表当前状态（由 `AiAccessSection` 注入）：切档 / 换工作区时同步活跃会话并算真实可用工具面。 */
  readonly scope?: McpScopeState | null;
  /** 切档 / 换工作区改了活跃会话后通知编排层重拉 `mcp_scope_query`。 */
  readonly onScopeRefresh?: () => Promise<void>;
  /** 常驻可写根原始绝对路径列表（`workspace_roots` 回包）；未注入时本组件自查一次。 */
  readonly workspaceRoots?: readonly string[];
  readonly onWorkspaceRootsChange?: (roots: readonly string[]) => void;
  /** 「更改…」目录选择 seam：由设置页透传 `io.chooseWorkspaceRoot`（对话框与登记同命令）。 */
  readonly onChooseWorkspaceRoot?: () => Promise<string | null>;
  /** 可用工具 / 资源 / 提示读数覆盖 seam（纯数据驱动单测）；缺省在已接入时经 `host-bridge` 真查。 */
  readonly capabilitySummary?: McpCapabilitySummary | null;
  /**
   * 档位选项上的工具数 seam（`完整（推荐）· 86 个工具` / `只读 · 41 个工具`）。
   * 缺省时在展开一层折叠后经 `host-bridge` 同一注册表真查（读不到则标签省略数字，不编造）。
   */
  readonly tierToolCounts?: { readonly full: number; readonly read: number } | null;
  /** 编排层注入的二级详细面板（逐工具审批 / 调用审计），渲染在二层折叠体内保持一张卡。 */
  readonly advanced?: ReactNode;
}

/** 设置搜索跳转命中折叠内行时派发的事件名（`SettingsPanel.land` 派发，本面板展开对应层）。 */
export const SETTINGS_UNFOLD_EVENT = 'kojo:settings-unfold';

/** 一层折叠内「详细面板速览」网格：8 项逐一对应二层里真实存在的面板（不写不存在的功能）。 */
const SUB_DETAIL_SUMMARY: readonly (readonly [string, string])[] = [
  ['逐工具精确批准', '精确列名，fail-closed'],
  ['常驻可写根', '多根与 rootId'],
  ['凭据与端点', '轮换 / 发现文件'],
  ['会话台账', '连接态 / 逐行撤销'],
  ['调用审计', '五列 / 结果过滤'],
  ['读数与轮询', '三档读数 / 刷新'],
  ['写前确认', '挂起写请求给出 diff'],
  ['接入三步', '复制配置 / 等待握手'],
];

/** 档位下拉选项：工具数只来自注册表真查（counts=null 时省略数字，不写死常量）。 */
function tierModeOptions(
  counts: { readonly full: number; readonly read: number } | null,
): readonly KitSelectOption[] {
  return [
    {
      value: 'full',
      label: counts === null ? '完整（推荐）' : `完整（推荐）· ${counts.full} 个工具`,
      title: '编辑工具 + 30 枚具名特权精确清单 + 常驻工作区可写',
    },
    {
      value: 'read',
      label: counts === null ? '只读' : `只读 · ${counts.read} 个工具`,
      title: '只读工具开放；任何编辑 / 特权工具由端点拒绝',
    },
    {
      value: 'custom',
      label: '自定义 · 见下方高级项',
      title: '停止自动签发，逐项选择工具面（不改动已有授权）',
    },
  ];
}

/** 按档位预览 scope（与默认签发策略同一真源），供档位工具数 / 能力读数查询。 */
function previewScope(
  mode: AiAccessTierMode,
  rootPaths: readonly string[],
  clientId: string,
): McpSessionScope {
  const policy = buildDefaultGrantPolicy({ mode, workspaceRoots: rootPaths });
  return {
    sessionId: 'ui-capability-preview',
    clientId,
    tier: policy?.tier ?? 'read',
    approvedRoots: [],
    approvedTools: [...(policy?.approvedTools ?? [])],
    approvedRootIds: [],
  };
}

interface McpStartResult {
  readonly port: number;
  readonly token: string;
  readonly endpoint: string;
}

/** Rust `server.rs::McpStatus`；后三格是接入可见性批的 additive 读数（旧响应可缺席）。 */
export interface McpStatus {
  readonly enabled: boolean;
  readonly port: number | null;
  /** 瞬时并发 TCP 连接数（`Connection: close` 后即减），**不是**「已接入客户端数」。 */
  readonly clients: number;
  /** 本次运行时已握手的去重 clientId 数（真源＝内存接入台账）。 */
  readonly connections?: number;
  /** 第四张表里未撤销的授权会话数（授权 ≠ 连接）。 */
  readonly authorizedSessions?: number;
  /** 发现文件真实路径（供展示 / 复制 / 打开目录；**不含 token**）。 */
  readonly discoveryPath?: string;
  readonly endpoint?: string;
}

export type Phase =
  | 'loading'
  | 'stopped'
  | 'running'
  | 'awaiting'
  | 'unauthorized'
  | 'error'
  | 'busy';

const PHASE_LABEL: Readonly<Record<Phase, string>> = {
  loading: '正在读取状态…',
  stopped: '未启动',
  running: '运行中', // 旧三态判据钉住这个字面量；正面接入确认在下方接入卡里给
  awaiting: '已授权 · 等待首次握手',
  unauthorized: '未授权',
  error: '连接失败',
  busy: '处理中…',
};

/** 徽标短态（UI-27）：徽标只留两三个字，完整状态句由状态条负责。 */
const PHASE_SHORT: Readonly<Record<Phase, string>> = {
  loading: '读取中',
  stopped: '未启动',
  running: '已接入',
  awaiting: '待握手',
  unauthorized: '未授权',
  error: '失败',
  busy: '处理中',
};

const POLL_DEFAULT_MS = 4000;
/** 操作回执（receipt）保留时长（UI-03）：30s 或到下一次操作。 */
const RECEIPT_TTL_MS = 30_000;
/** 复制按钮「已复制 ✓」反馈时长（UI-05）。 */
const COPY_FEEDBACK_MS = 1200;

/**
 * 页内分段导航（UI-19）：概览 / 授权 / 审计三段，id 与 `AiAccessSection` 编排层的区块
 * 锚点逐字一致（授权 / 审计两段的 DOM 住在并发车道的组件里，锚挂在本文件编排层）。
 */
export const MCP_SUBNAV_SECTIONS = [
  { id: 'mcp-sec-overview', label: '概览' },
  { id: 'mcp-sec-approval', label: '授权' },
  { id: 'mcp-sec-audit', label: '审计' },
] as const;

/** 档位人话（UI-14 会话行）：原始 tier 收进 title。 */
const TIER_LABEL: Readonly<Record<McpClientTier, string>> = {
  read: '只读',
  edit: '可编辑',
  privileged: '特权',
};

/** 错误 → 单行人话：去掉 `Error: ` 前缀（UI-01：黄条不再复读「Error:」）。 */
function errText(err: unknown): string {
  return String(err).replace(/^Error:\s*/, '');
}

/**
 * ISO 时间戳 → 人话相对时间（UI-21）：<60s「刚刚」/ <60m「N 分钟前」/ <24h「N 小时前」/
 * 其余落到本地日期。解析失败如实回原串，不编造「刚刚」。
 */
export function formatRelativeTime(ts: string): string {
  const t = Date.parse(ts);
  if (Number.isNaN(t)) return ts;
  const diff = Date.now() - t;
  if (diff < 60_000) return '刚刚';
  if (diff < 3_600_000) return `${Math.floor(diff / 60_000)} 分钟前`;
  if (diff < 86_400_000) return `${Math.floor(diff / 3_600_000)} 小时前`;
  return new Date(t).toLocaleDateString('zh-CN');
}

/** 秒龄 → 「N 秒前 / N 分钟前 / N 小时前」（UI-24 状态条年龄胶囊；纯函数便于单测）。 */
export function formatAgeSeconds(seconds: number): string {
  const s = Math.max(0, Math.floor(seconds));
  if (s < 60) return `${s} 秒前`;
  if (s < 3600) return `${Math.floor(s / 60)} 分钟前`;
  return `${Math.floor(s / 3600)} 小时前`;
}

/**
 * 路径胶囊的中段省略（UI-26）：屏上只留「头 … 尾」，全文另存进 title。
 * `max` 是**输出上限**而不只是触发阈值——只拿它当阈值时，短串配小上限会省略出比原文
 * 更长的怪串（头 24 + 尾 20 是写死的）。头尾按上限比例分配，保证结果恒不超长。
 */
export function middleEllipsis(s: string, max = 48): string {
  if (s.length <= max) return s;
  const keep = Math.max(2, max - 1); // 省略号占一位
  const head = Math.ceil(keep * 0.55);
  return `${s.slice(0, head)}…${s.slice(-(keep - head))}`;
}

/** `name@hash` 拆开（UI-21）：屏上只留名字，hash 随完整 clientId 收进 title。 */
export function splitClientId(clientId: string): { name: string; hash: string } {
  const at = clientId.indexOf('@');
  return at === -1
    ? { name: clientId, hash: '' }
    : { name: clientId.slice(0, at), hash: clientId.slice(at + 1) };
}

/**
 * 状态机（纯函数，可单测）：三读数拆开后再判相，不再拿瞬时并发连接数冒充接入成功。
 * additive 字段缺席时回落旧口径（`clients > 0 ⇒ running`），旧消费方 / 旧响应零变化。
 */
export function classifyMcpPhase(s: McpStatus): Phase {
  if (!s.enabled) return 'stopped';
  if (s.connections === undefined || s.authorizedSessions === undefined) {
    return s.clients > 0 ? 'running' : 'unauthorized';
  }
  if (s.connections > 0) return 'running';
  return s.authorizedSessions > 0 ? 'awaiting' : 'unauthorized';
}

/**
 * 一键生成客户端配置：只指向零依赖 stdio shim，**不含 token / 端口 / 主机地址**。
 * shim 运行时从发现文件读凭据，所以配置可以安全复制进任何客户端文件（README §3 / §4）。
 * `<KOJO_REPO>` 是给人看的占位符，需换成仓库根目录绝对路径；不猜、不编造机器路径。
 */
export function clientConfigSnippet(): string {
  return JSON.stringify(
    {
      mcpServers: {
        kojo: {
          command: 'node',
          args: ['<KOJO_REPO>/tools/kojo-mcp.mjs'],
        },
      },
    },
    null,
    2,
  );
}

function maskToken(token: string): string {
  if (token.length <= 8) return '••••••••';
  return `${token.slice(0, 4)}••••••••${token.slice(-4)}`;
}

export function SettingsAi({
  clients,
  connections = [],
  onCopy = defaultCopy,
  onReveal = defaultReveal,
  pollMs = POLL_DEFAULT_MS,
  runner,
  onStatus,
  onRevoke,
  revokeDisabled = false,
  onNotify,
  harnesses,
  onConfigure,
  harnessNote,
  moreOpen: moreOpenProp,
  subOpen: subOpenProp,
  onToggleMore,
  onToggleSub,
  initialTierMode,
  scope = null,
  onScopeRefresh,
  workspaceRoots,
  onWorkspaceRootsChange,
  onChooseWorkspaceRoot,
  capabilitySummary: capabilitySummaryProp,
  tierToolCounts: tierToolCountsProp,
  advanced,
}: SettingsAiProps) {
  const [phase, setPhase] = useState<Phase>('loading');
  const [status, setStatus] = useState<McpStatus | null>(null);
  const [token, setToken] = useState<string | null>(null);
  const [showToken, setShowToken] = useState(false);
  const [detail, setDetail] = useState<string>('');
  const [rotateArmed, setRotateArmed] = useState(false);
  // 回执通道（UI-03）：开启 / 关闭 / 轮换的成功或失败走 receipt，30s TTL 或到下一次操作；
  // 4s 轮询的 refresh 只更新 detail、**永不覆盖** receipt。状态条优先显示 receipt。
  const [receipt, setReceipt] = useState<string>('');
  // 复制反馈（UI-05）：key ∈ path / config / endpoint，1.2s 后还原按钮文案。
  const [copiedKey, setCopiedKey] = useState<string | null>(null);
  // 状态条年龄（UI-24）：最近一次成功 refresh 的时刻 + 每秒跳动的 now ⇒「更新于 N 秒前」。
  const [lastUpdated, setLastUpdated] = useState<number | null>(null);
  const [nowMs, setNowMs] = useState<number>(() => Date.now());
  // 页内分段当前段（UI-19）：点击态高亮，不做 scroll spy。
  const [subnavActive, setSubnavActive] = useState<string>(MCP_SUBNAV_SECTIONS[0].id);
  // 主面板两层折叠（默认全关）：编排层注入状态时用它，独立挂载时本地自管。
  const [localMore, setLocalMore] = useState(false);
  const [localSub, setLocalSub] = useState(false);
  // 「一键接入」回执与进行态：成功回显写入的客户端名，失败显式上屏（铁律 4）。
  const [configureReceipt, setConfigureReceipt] = useState<string>('');
  const [configuring, setConfiguring] = useState(false);
  // 已接入后的「重新配置」：临时切回接入状态条，让复制 / 一键接入重新可用。
  const [reconfiguring, setReconfiguring] = useState(false);
  const moreOpen = moreOpenProp ?? localMore;
  const subOpen = subOpenProp ?? localSub;
  const toggleMore = onToggleMore ?? (() => setLocalMore((v) => !v));
  const toggleSub = onToggleSub ?? (() => setLocalSub((v) => !v));
  // 能力档位 / 工作区 / 读数状态（Issue #4 M2）
  const [tierMode, setTierMode] = useState<AiAccessTierMode>(
    () => initialTierMode ?? readMcpTierMode(),
  );
  const [tierBusy, setTierBusy] = useState(false);
  const [rootBusy, setRootBusy] = useState(false);
  const [policyNote, setPolicyNote] = useState<string>('');
  const [localRoots, setLocalRoots] = useState<readonly string[]>([]);
  const [summaryState, setSummaryState] = useState<McpCapabilitySummary | null>(null);
  const [tierCounts, setTierCounts] = useState<{ full: number; read: number } | null>(
    tierToolCountsProp ?? null,
  );
  const foldStateRef = useRef({ moreOpen, subOpen });
  foldStateRef.current = { moreOpen, subOpen };
  const togglesRef = useRef({ toggleMore, toggleSub });
  togglesRef.current = { toggleMore, toggleSub };

  // 设置搜索落点自动展开：命中一层内 `ai.tier` / `ai.workspace` 展开一层；命中二层锚
  // （token / clients / approval / audit）同时展开两层。只开不关，绝不在跳转后替用户收起。
  useEffect(() => {
    const onUnfold = (ev: Event): void => {
      const key = (ev as CustomEvent<{ key?: string }>).detail?.key ?? '';
      const needSub =
        key === 'ai.token' || key === 'ai.clients' || key === 'ai.approval' || key === 'ai.audit';
      if (key !== 'ai.tier' && key !== 'ai.workspace' && !needSub) return;
      const cur = foldStateRef.current;
      const tg = togglesRef.current;
      if (!cur.moreOpen) tg.toggleMore();
      if (needSub && !cur.subOpen) tg.toggleSub();
    };
    window.addEventListener(SETTINGS_UNFOLD_EVENT, onUnfold);
    return () => window.removeEventListener(SETTINGS_UNFOLD_EVENT, onUnfold);
  }, []);
  const mounted = useRef(true);
  const receiptTimerRef = useRef<number | undefined>(undefined);
  const copyTimerRef = useRef<number | undefined>(undefined);
  // runner / onCopy / onStatus 每次渲染可能是新引用 ⇒ 收进 ref，避免依赖抖动反复刷 IPC
  // （与 AiAccessSection 同口径）。
  const runnerRef = useRef<McpCommandRunner | undefined>(runner);
  runnerRef.current = runner;
  const onCopyRef = useRef(onCopy);
  onCopyRef.current = onCopy;
  const onStatusRef = useRef(onStatus);
  onStatusRef.current = onStatus;
  const run = useCallback(
    (cmd: string, args?: Record<string, unknown>): Promise<unknown> =>
      runnerRef.current ? runnerRef.current(cmd, args) : invoke(cmd, args),
    [],
  );
  const fallbackNotify = useNotify();
  const notify = onNotify ?? fallbackNotify;
  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
    };
  }, []);
  // 卸载清尾：回执 / 复制反馈的 setTimeout 不许在组件死后 setState。
  useEffect(
    () => () => {
      window.clearTimeout(receiptTimerRef.current);
      window.clearTimeout(copyTimerRef.current);
    },
    [],
  );
  // 「更新于 N 秒前」每秒跳动（UI-24）。
  useEffect(() => {
    const timer = window.setInterval(() => setNowMs(Date.now()), 1000);
    return () => window.clearInterval(timer);
  }, []);

  /** 操作回执入口（UI-03）：重置 30s TTL。 */
  const showReceipt = useCallback((message: string): void => {
    setReceipt(message);
    window.clearTimeout(receiptTimerRef.current);
    receiptTimerRef.current = window.setTimeout(() => {
      if (mounted.current) setReceipt('');
    }, RECEIPT_TTL_MS);
  }, []);

  /**
   * 页内分段跳转（UI-19）：滚到对应区块并点亮当前段。`scrollIntoView` 做能力判断 +
   * try/catch——happy-dom 与老实现没有 / 不认 options，点击不能把面板炸了。
   */
  const jumpToSubnav = useCallback((id: string): void => {
    setSubnavActive(id);
    const el = document.getElementById(id);
    if (el === null || typeof el.scrollIntoView !== 'function') return;
    try {
      el.scrollIntoView({ behavior: 'smooth', block: 'start' });
    } catch {
      el.scrollIntoView();
    }
  }, []);

  /** 复制 + 按钮反馈（UI-05）：成功短暂变「已复制 ✓」，失败走 notify，不静默。 */
  const copyWithFeedback = useCallback(
    async (key: string, text: string): Promise<void> => {
      try {
        await onCopyRef.current(text);
        if (!mounted.current) return;
        setCopiedKey(key);
        window.clearTimeout(copyTimerRef.current);
        copyTimerRef.current = window.setTimeout(() => {
          if (mounted.current) setCopiedKey(null);
        }, COPY_FEEDBACK_MS);
      } catch (err) {
        if (!mounted.current) return;
        notify({ kind: 'error', title: '复制失败', message: errText(err) });
      }
    },
    [notify],
  );

  /** 一键接入：成功回显写入的客户端名，失败 / 无通道都显式上屏，绝不静默（铁律 4）。 */
  const handleConfigure = useCallback(async (): Promise<void> => {
    if (onConfigure === undefined) {
      if (mounted.current) setConfigureReceipt('一键接入不可用：当前宿主未提供配置通道。');
      return;
    }
    setConfiguring(true);
    try {
      const r = await onConfigure();
      if (!mounted.current) return;
      // CLI 业务失败按契约走 ok:true + errors[]，故 written 与 errors 同时非空是常态：
      // 两列都上屏，别把已写入的客户端名吞成一句笼统的「未完成」。
      if (r.written.length > 0 && r.errors.length > 0) {
        setConfigureReceipt(
          `已写入 ${r.written.map((w) => w.name).join('、')} 的配置；其余未完成：${r.errors.map((e) => e.message).join('；')}`,
        );
      } else if (r.errors.length > 0) {
        setConfigureReceipt(`一键接入未完成：${r.errors.map((e) => e.message).join('；')}`);
      } else if (r.written.length > 0) {
        setConfigureReceipt(`已写入 ${r.written.map((w) => w.name).join('、')} 的配置`);
        setReconfiguring(false);
      } else {
        setConfigureReceipt('未写入任何客户端配置：没有检测到可写入的客户端。');
      }
    } catch (err) {
      if (mounted.current) setConfigureReceipt(`一键接入失败：${errText(err)}`);
    } finally {
      if (mounted.current) setConfiguring(false);
    }
  }, [onConfigure]);

  const classify = useCallback((s: McpStatus): Phase => classifyMcpPhase(s), []);

  const refresh = useCallback(async (): Promise<void> => {
    try {
      const s = (await run('mcp_status')) as McpStatus;
      if (!mounted.current) return;
      setStatus(s);
      setPhase(classify(s));
      setLastUpdated(Date.now());
      // UI-10：状态条只说「状态句 + 环境信息 / 下一步」，不再把三张读数卡的数字复读一遍
      // （端口是卡片里没有的事实；读数本身由下方一主两辅独占）。
      const liveHint =
        tierMode === 'full'
          ? '客户端已连入；默认工具面已按完整档签发。'
          : tierMode === 'read'
            ? '客户端已连入；当前为只读档，编辑与特权工具不开放。'
            : '客户端已连入；自定义授权按下方批准清单生效。';
      setDetail(
        s.enabled
          ? `端口 ${s.port ?? '—'} · ${
              (s.connections ?? 0) > 0 ? liveHint : '复制客户端配置后等待首次握手。'
            }`
          : 'MCP 服务未启动。开启后编辑器会写入发现文件，供转发器定位端点。',
      );
      onStatusRef.current?.(s);
    } catch (err) {
      if (!mounted.current) return;
      setPhase('error'); // 连接失败：显式可见，不静默
      setStatus(null); // 读数未知 ⇒ 三张读数卡如实「—」，不拿旧值或 0 冒充（UI-02）
      setDetail(`读取 mcp_status 失败：${errText(err)}`);
      onStatusRef.current?.(null);
    }
  }, [classify, run, tierMode]);

  useEffect(() => {
    void refresh();
    if (pollMs <= 0) return;
    const timer = setInterval(() => void refresh(), pollMs);
    return () => clearInterval(timer);
  }, [refresh, pollMs]);

  const fail = useCallback(
    (what: string, err: unknown): void => {
      if (!mounted.current) return;
      setPhase('error');
      const message = `${what}失败：${errText(err)}`;
      setDetail(message);
      showReceipt(message); // 操作失败是回执：不被 4s 轮询冲掉（UI-03）
    },
    [showReceipt],
  );

  const start = useCallback(async (): Promise<void> => {
    setPhase('busy');
    try {
      // M3：先推持久化档位策略再启动，客户端首帧 `tools/list` 即拿到该档 scope；
      // 启动成功后才记 `autoStart=true`（启动失败不偷写自启偏好）。
      await syncPersistedDefaultGrantPolicy(run);
      const r = (await run('mcp_start', { enabled: true })) as McpStartResult;
      if (!mounted.current) return;
      writeMcpAutoStart(true);
      setToken(r.token);
      setShowToken(false);
      await refresh();
      showReceipt('MCP 服务已开启：发现文件已写入，等待客户端握手。');
    } catch (err) {
      fail('开启 MCP 服务', err);
    }
  }, [refresh, fail, run, showReceipt]);

  const stop = useCallback(async (): Promise<void> => {
    setPhase('busy');
    try {
      await run('mcp_stop');
      if (!mounted.current) return;
      writeMcpAutoStart(false); // 只有用户显式关闭才停止下次自启（rotate 不写这里）
      setToken(null);
      setShowToken(false);
      await refresh();
      showReceipt('MCP 服务已关闭：监听已停止，发现文件已收回。');
    } catch (err) {
      fail('关闭 MCP 服务', err);
    }
  }, [refresh, fail, run, showReceipt]);

  const rotate = useCallback(async (): Promise<void> => {
    setRotateArmed(false);
    setPhase('busy');
    try {
      // `mcp_start` 幂等（同一运行时返回旧 token）⇒ 轮换必须停一次再起：
      // stop 收回 listener 与发现文件，start 新起运行时首次签发必铸新 token。
      await run('mcp_stop');
      if (!mounted.current) return;
      setToken(null);
      const r = (await run('mcp_start', { enabled: true })) as McpStartResult;
      if (!mounted.current) return;
      setToken(r.token);
      setShowToken(false);
      await refresh();
      if (mounted.current) {
        // 轮换回执走 receipt 通道：4s 轮询不再把它冲掉（UI-03）。
        showReceipt(
          'token 已轮换（端点已重启并换发）：旧 token 立即失效，客户端需用新 token 重连；' +
            '已批准的工具授权仍按会话保留。',
        );
      }
    } catch (err) {
      fail('轮换 token', err);
    }
  }, [refresh, fail, run, showReceipt]);

  // 未注入 `workspaceRoots` 时（独立挂载）自查一次常驻根；注入后随编排层读数走。
  useEffect(() => {
    if (workspaceRoots !== undefined) return;
    let cancelled = false;
    run('workspace_roots').then(
      (raw) => {
        if (!cancelled && mounted.current) setLocalRoots(workspaceRootPaths(raw));
      },
      () => {
        // 枚举失败保持空表：路径行如实显示「未添加自选可写工作区」，不编造默认路径。
      },
    );
    return () => {
      cancelled = true;
    };
  }, [run, workspaceRoots]);

  const rootPaths = workspaceRoots !== undefined ? workspaceRoots : localRoots;
  const rootPathsKey = rootPaths.join('\n');

  // 档位工具数（原型：`完整（推荐）· 86 个工具`）：展开一层折叠后才查，走与 live 读数同一份
  // 注册表（`host-bridge` 的 `queryMcpCapabilitySummary`，不另起常量数字）；读不到就省略数字。
  useEffect(() => {
    if (tierToolCountsProp !== undefined) {
      setTierCounts(tierToolCountsProp);
      return;
    }
    if (!moreOpen) return;
    let cancelled = false;
    void import('./host-bridge')
      .then(async (m) => {
        const [full, read] = await Promise.all([
          m.queryMcpCapabilitySummary(previewScope('full', rootPaths, 'ui-tier-preview-full')),
          m.queryMcpCapabilitySummary(previewScope('read', rootPaths, 'ui-tier-preview-read')),
        ]);
        return { full: full.tools, read: read.tools };
      })
      .then((c) => {
        if (!cancelled && mounted.current) setTierCounts(c);
      })
      .catch(() => {
        if (!cancelled && mounted.current) setTierCounts(null);
      });
    return () => {
      cancelled = true;
    };
    // rootPaths 由 rootPathsKey 稳定代表。
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [moreOpen, tierToolCountsProp, rootPathsKey]);

  /** 切档：先推策略落 Rust，再同步当前活跃会话（撤销过的不碰），custom 只停自动签发并展开二层。 */
  const changeTierMode = useCallback(
    async (nextRaw: string): Promise<void> => {
      const next: AiAccessTierMode =
        nextRaw === 'read' || nextRaw === 'custom' ? nextRaw : 'full';
      if (next === tierMode || tierBusy || !mounted.current) return;
      setTierBusy(true);
      setPolicyNote('');
      try {
        // 活跃会话必须取第四张表的**权威读数**（`mcp_scope_query`）：React prop 里的 `scope`
        // 可能已过期（外部 mcp_revoke / 另一面板实例撤销不会推刷新），拿旧 prop 同步会把已撤销
        // 会话重新 mcp_approve 回去，破坏「人工撤销永不复活」。查询失败即中止，不退回旧 prop。
        const fresh = await queryMcpScope(run);
        const active = (fresh.sessions ?? []).filter((s) => !s.revokedAt);
        const policy = buildDefaultGrantPolicy({ mode: next, workspaceRoots: rootPaths });
        await pushDefaultGrantPolicy(run, policy);
        writeMcpTierMode(next);
        if (!mounted.current) return;
        setTierMode(next);
        if (next === 'custom' || policy === null) {
          const cur = foldStateRef.current;
          const tg = togglesRef.current;
          if (!cur.moreOpen) tg.toggleMore();
          if (!cur.subOpen) tg.toggleSub();
          setPolicyNote('已切到自定义档：自动签发已停止，现有会话授权未改动。请在下方逐项选择工具面。');
          return;
        }
        for (const s of active) {
          await approveMcpSession(run, {
            clientId: s.clientId,
            tier: policy.tier,
            approvedRoots: [...policy.approvedRoots],
            approvedTools: [...policy.approvedTools],
            approvedRootIds: [...policy.approvedRootIds],
          });
        }
        if (active.length > 0 && onScopeRefresh !== undefined) await onScopeRefresh();
        if (!mounted.current) return;
        const label = next === 'full' ? '完整档' : '只读档';
        setPolicyNote(
          active.length > 0
            ? `已切到${label}：${active.length} 个活跃会话已同步更新，新连入客户端自动按此档签发。`
            : `已切到${label}：新连入客户端自动按此档签发。`,
        );
      } catch (err) {
        if (mounted.current) setPolicyNote(`切换能力档位失败：${errText(err)}`);
      } finally {
        if (mounted.current) setTierBusy(false);
      }
    },
    [tierMode, tierBusy, rootPaths, run, onScopeRefresh],
  );

  /** 更改可写工作区：走宿主系统目录对话框 seam（取消返回 null 不动授权），选后重枚举并同步完整档。 */
  const chooseWorkspaceRoot = useCallback(async (): Promise<void> => {
    if (onChooseWorkspaceRoot === undefined || rootBusy || !mounted.current) return;
    setRootBusy(true);
    setPolicyNote('');
    try {
      const picked = await onChooseWorkspaceRoot();
      if (!mounted.current) return;
      if (picked === null) {
        setPolicyNote('已取消选择目录，可写工作区保持不变。');
        return;
      }
      const raw = await run('workspace_roots');
      if (!mounted.current) return;
      const roots = workspaceRootPaths(raw);
      setLocalRoots(roots);
      onWorkspaceRootsChange?.(roots);
      let scopeWarn = '';
      if (tierMode === 'full') {
        // 同切档：活跃会话取第四张表权威读数，绝不拿可能过期的 prop 重批已撤销会话。
        let active: readonly McpSessionGrant[] = [];
        try {
          const fresh = await queryMcpScope(run);
          active = (fresh.sessions ?? []).filter((s) => !s.revokedAt);
        } catch (err) {
          scopeWarn = `；读取当前会话表失败（${errText(err)}），未同步已有会话`;
        }
        const policy = buildDefaultGrantPolicy({ mode: 'full', workspaceRoots: roots });
        if (policy === null) throw new Error('完整档策略构造异常为空');
        await pushDefaultGrantPolicy(run, policy);
        for (const s of active) {
          await approveMcpSession(run, {
            clientId: s.clientId,
            tier: policy.tier,
            approvedRoots: [...policy.approvedRoots],
            approvedTools: [...policy.approvedTools],
            approvedRootIds: [...policy.approvedRootIds],
          });
        }
        if (active.length > 0 && onScopeRefresh !== undefined) await onScopeRefresh();
        if (!mounted.current) return;
      }
      setPolicyNote(
        (roots.length > 0
          ? `常驻可写根已更新（当前 ${roots.length} 个）；写盘仍由编辑器内核写允许域把关`
          : '目录已登记，但 workspace_roots 未返回根路径；未据此编造可写根') + scopeWarn + '。',
      );
    } catch (err) {
      if (mounted.current) setPolicyNote(`更改可写工作区失败：${errText(err)}`);
    } finally {
      if (mounted.current) setRootBusy(false);
    }
  }, [onChooseWorkspaceRoot, rootBusy, run, tierMode, onWorkspaceRootsChange, onScopeRefresh]);

  const enabled = status?.enabled ?? false;
  const discoveryPath = status?.discoveryPath ?? '';
  // UI-02：status 为 null（读取中 / 读取失败）时读数**未知** ⇒ 一律「—」，不编造 0；
  // authorizedCount 的第四张表兜底只在真拿到 status 后参与。
  const concurrentNow = status === null ? null : status.clients;
  const handshakeCount = status === null ? null : (status.connections ?? connections.length);
  const authorizedCount =
    status === null ? null : (status.authorizedSessions ?? (clients?.length ?? 0));
  const hasDetailedClients = clients !== undefined && clients.length > 0;
  const latest = connections[0];
  // UI-06：端点与 token 解耦——enabled 即显示；优先真源 status.endpoint，缺了才按端口兜底拼接。
  const endpointUrl =
    status?.endpoint !== undefined && status.endpoint !== ''
      ? status.endpoint
      : status?.port != null
        ? `http://127.0.0.1:${status.port}/mcp`
        : '';

  // 主面板三态：未启用 / 等待首次连接 / 已接入。已接入只认接入台账命中（真源＝connections）。
  const connectedNames = connections.map((c) => splitClientId(c.clientId).name);
  const live = enabled && connectedNames.length > 0 && !reconfiguring;
  const lampState: 'off' | 'wait' | 'live' = !enabled ? 'off' : live ? 'live' : 'wait';
  const lampText =
    lampState === 'off'
      ? '未启用'
      : lampState === 'wait'
        ? '等待首次连接'
        : connectedNames.length === 1
          ? `已接入 · ${connectedNames[0]}`
          : `已接入 · ${connectedNames.length} 个客户端`;
  // 客户端 chips 与计数一律取自宿主回传的 harnesses[].name（零硬编码）。
  const detected = harnesses?.filter((h) => h.detected === true) ?? [];
  const discoveredText =
    harnesses === undefined
      ? '客户端信息暂不可用'
      : detected.length > 0
        ? `检测到本机 ${detected.length} 个客户端`
        : '暂未检测到客户端';
  const liveTitle =
    connectedNames.length === 1
      ? `${connectedNames[0]} 已连上`
      : `${connectedNames.length} 个客户端已连上`;
  const latestTs = connections[0]?.ts;
  const capSummary = capabilitySummaryProp !== undefined ? capabilitySummaryProp : summaryState;

  // 「可用工具 / 资源 / 提示」真源口径：优先按最近连入客户端在第四张表的实际 grant 构建 scope
  // （与客户端 `tools/list` 同源），尚无会话记录时按当前档位预览默认策略；只在已接入态查询。
  const summaryScope: McpSessionScope = (() => {
    const firstGrant = connections.length > 0
      ? (scope?.sessions ?? []).find((s) => s.clientId === connections[0]!.clientId && !s.revokedAt)
      : undefined;
    const fallbackGrant = (scope?.sessions ?? []).find((s) => !s.revokedAt);
    const grant = firstGrant ?? (tierMode === 'custom' ? fallbackGrant : undefined);
    if (grant !== undefined) {
      return {
        sessionId: 'ui-capability-summary',
        clientId: grant.clientId,
        tier: grant.tier,
        approvedRoots: [...(grant.approvedRoots ?? [])],
        approvedTools: [...(grant.approvedTools ?? [])],
        approvedRootIds: [...(grant.approvedRootIds ?? [])],
      };
    }
    return previewScope(tierMode, rootPaths, 'ui-capability-summary');
  })();
  const summaryKey = JSON.stringify([
    summaryScope.tier,
    summaryScope.approvedTools,
    summaryScope.approvedRootIds,
    summaryScope.clientId,
  ]);

  useEffect(() => {
    if (!live || capabilitySummaryProp !== undefined) {
      setSummaryState(null);
      return;
    }
    let cancelled = false;
    void import('./host-bridge')
      .then((m) => m.queryMcpCapabilitySummary(summaryScope))
      .then((s) => {
        if (cancelled || !mounted.current) return;
        setSummaryState((prev) =>
          prev !== null && prev.tools === s.tools && prev.resources === s.resources && prev.prompts === s.prompts
            ? prev
            : s,
        );
      })
      .catch(() => {
        if (!cancelled && mounted.current) setSummaryState(null); // 读不到显「—」，不伪造数字
      });
    return () => {
      cancelled = true;
    };
    // summaryScope 由 summaryKey 稳定代表；lastUpdated 让手动/自动刷新同步重读注册表。
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [live, capabilitySummaryProp, summaryKey, lastUpdated]);

  /** 读数卡（UI-11）：一主两辅——「已握手客户端」是唯一大数（hero），另外两枚收成右侧
      紧凑 chip。DOM 顺序保持「并发 → 授权 → 握手」不变（读屏顺序与既有判据都钉它），
      主次靠 CSS grid 的显式落位表达，不靠重排 DOM。未知（null）显「—」并弱化（UI-02）。 */
  const metric = (
    label: string,
    value: number | null,
    hint: string,
    tech?: string,
    variant: 'hero' | 'chip' = 'chip',
  ): ReactElement => (
    <div
      className={`settings-ai-metric settings-ai-metric--${variant}${
        value === null ? ' settings-ai-metric--unknown' : ''
      }`}
    >
      <span className="settings-ai-metric-label" title={tech}>{label}</span>
      <strong className="settings-ai-metric-value">{value === null ? '—' : value}</strong>
      <span className="settings-ai-metric-hint">{value === null ? '读数不可用' : hint}</span>
    </div>
  );

  return (
    <section className="settings-ai" aria-label="AI 接入" id="mcp-sec-overview">
      {/* ===== 主面板：默认态只显示下面三块，其余细节全部折叠（约 490px 首屏） ===== */}
      <div className="settings-ai-hero">
        <div className="settings-ai-hero-copy">
          <div className="settings-ai-eyebrow">Agent workspace</div>
          <h2 className="settings-ai-hero-title">让 Agent 用上这台编辑器</h2>
          <p className="settings-ai-hero-sub">
            把检索、诊断、编辑与运行能力接进你的 Agent。开一次，之后不用再管。
          </p>
        </div>
        <div className="settings-ai-lamp-wrap">
          <div className={`settings-ai-lamp settings-ai-lamp--${lampState}`} aria-hidden="true" />
          <div className={`settings-ai-lamp-txt settings-ai-lamp-txt--${lampState}`}>
            {lampState === 'live' ? (
              <>
                <strong>已接入</strong>{lampText.slice('已接入'.length)}
              </>
            ) : lampState === 'wait' ? (
              <strong>{lampText}</strong>
            ) : (
              lampText
            )}
          </div>
        </div>
      </div>

      {/* 启用开关行：复用现有 Switch；本行同时是设置搜索「启用 MCP 服务」行锚点（UI-36） */}
      <div className="settings-ai-master" data-settings-key="ai.service">
        <label className="settings-ai-toggle">
          <Switch
            checked={enabled}
            disabled={phase === 'busy' || phase === 'loading'}
            onChange={(next) => void (next ? start() : stop())}
            label="启用 MCP 服务"
          />
        </label>
        <div className="settings-ai-master-copy">
          <div className="settings-ai-master-label">启用 Agent 接入</div>
          <div className="settings-ai-master-note">
            {enabled ? '仅监听本机回环；凭据每次启动自动轮换' : '打开后会自动发现本机客户端'}
          </div>
        </div>
        <span className={`settings-ai-pill${enabled ? ' settings-ai-pill--ok' : ''}`}>
          {enabled ? '服务运行中' : '服务未启动'}
        </span>
      </div>

      {/* 接入状态条：未接入＝客户端 chips + 复制 / 一键接入；已接入＝成功条（两态互斥） */}
      <div className="settings-ai-connect-sec">
        <div className="settings-ai-connect-head">
          <span className="settings-ai-connect-title">接入你的 Agent</span>
          <span className="settings-ai-connect-note">{discoveredText}</span>
        </div>
        {live ? (
          <div className="settings-ai-live">
            <div className="settings-ai-live-copy">
              <div className="settings-ai-live-big"><em>{liveTitle}</em> · 可以开始干活了</div>
              <div className="settings-ai-live-sub">
                {[
                  connectedNames.length > 1 ? connectedNames.join('、') : '',
                  latestTs !== undefined ? `最近一次调用 ${formatRelativeTime(latestTs)}` : '',
                  '自动重连已开启',
                ].filter((s) => s !== '').join(' · ')}
              </div>
            </div>
            <div className="settings-ai-live-stats">
              <div className="settings-ai-live-stat" title="当前会话实际可调用的工具数（注册表按档位与精确批准清单过滤）">
                <b>{capSummary === null ? '—' : capSummary.tools}</b><span>可用工具</span>
              </div>
              <div className="settings-ai-live-stat" title="注册表提供的资源数 / 提示数">
                <b>{capSummary === null ? '—' : `${capSummary.resources} / ${capSummary.prompts}`}</b><span>资源 / 提示</span>
              </div>
            </div>
            <button
              type="button"
              className="settings-ai-btn"
              onClick={() => {
                setReconfiguring(true);
                setConfigureReceipt('');
              }}
            >
              重新配置
            </button>
          </div>
        ) : (
          <div className="settings-ai-connect">
            <div className="settings-ai-connect-top">
              <div className="settings-ai-clients-chips">
                {harnesses === undefined ? (
                  <span className="settings-ai-client-empty">正在获取本机客户端信息…</span>
                ) : detected.length > 0 ? (
                  detected.map((h) => (
                    <span
                      key={h.id}
                      className={`settings-ai-client-chip${h.configured === true ? ' settings-ai-client-chip--done' : ''}`}
                    >
                      <span className="settings-ai-client-dot" />{h.name}
                    </span>
                  ))
                ) : (
                  <span className="settings-ai-client-empty">未检测到客户端，可复制配置手动接入</span>
                )}
              </div>
              <div className="settings-ai-connect-actions">
                <button
                  type="button"
                  className="settings-ai-btn"
                  onClick={() => void copyWithFeedback('config', clientConfigSnippet())}
                >
                  {copiedKey === 'config' ? '已复制 ✓' : '复制配置'}
                </button>
                <button
                  type="button"
                  className="settings-ai-btn settings-ai-btn--primary"
                  disabled={configuring}
                  onClick={() => void handleConfigure()}
                >
                  {configuring ? '接入中…' : '一键接入'}
                </button>
              </div>
            </div>
            <div className="settings-ai-connect-foot">
              {configureReceipt !== '' ? (
                <span className="settings-ai-connect-receipt">
                  <span className="settings-ai-tick">✓</span>{configureReceipt}
                </span>
              ) : (
                <span>配置用绝对路径写入，凭据与端口不进任何配置文件。</span>
              )}
            </div>
          </div>
        )}
      </div>

      {/* 宿主客户端发现失败：独立回执上屏，不静默装作零客户端（铁律 4） */}
      {harnessNote !== undefined && harnessNote !== '' && (
        <p className="settings-ai-harness-note" aria-live="polite">{harnessNote}</p>
      )}

      {/* ===== 一层折叠：更多设置（默认关闭） ===== */}
      <div className="settings-ai-more">
        <div className="settings-ai-more-row">
          <button
            type="button"
            className={`settings-ai-more-toggle${moreOpen ? ' open' : ''}`}
            aria-expanded={moreOpen}
            onClick={toggleMore}
          >
            <span className="settings-ai-chev" aria-hidden="true" />更多设置
          </button>
          <span className="settings-ai-more-hint">能力面 · 工作区 · 高级</span>
        </div>
        <div className="settings-ai-more-body" hidden={!moreOpen}>
          {/* 第一层：能力档位与工作区（真实可操作，读写都落真实命令 / 目录对话框 seam） */}
          <div className="settings-ai-frow" data-settings-key="ai.tier">
            <div className="settings-ai-frow-k">能力档位</div>
            <div className="settings-ai-frow-v">
              <KitSelect
                value={tierMode}
                onChange={(v) => void changeTierMode(v)}
                options={tierModeOptions(tierCounts)}
                ariaLabel="能力档位"
                disabled={tierBusy}
              />
            </div>
          </div>
          <div className="settings-ai-frow" data-settings-key="ai.workspace">
            <div className="settings-ai-frow-k">可写工作区</div>
            <div className="settings-ai-frow-v settings-ai-workspace-v">
              <code
                className="settings-ai-workspace-path"
                title={rootPaths.length > 0 ? rootPaths.join('\n') : undefined}
              >
                {rootPaths.length === 0
                  ? '未添加自选可写工作区'
                  : rootPaths.length === 1
                    ? rootPaths[0]
                    : `${rootPaths[0]}（共 ${rootPaths.length} 个常驻根）`}
              </code>
            </div>
            <button
              type="button"
              className="settings-ai-btn settings-ai-btn--mini"
              disabled={onChooseWorkspaceRoot === undefined || rootBusy}
              title={
                onChooseWorkspaceRoot === undefined
                  ? '当前宿主未提供目录选择通道'
                  : '用系统目录对话框选择常驻可写根（对话框与登记同一命令）'
              }
              onClick={() => void chooseWorkspaceRoot()}
            >
              {rootBusy ? '处理中…' : '更改…'}
            </button>
          </div>
          <div className="settings-ai-chips">
            <span className="settings-ai-chips-lead">默认能力</span>
            {(tierMode === 'read'
              ? ['读项目与语义检索', '诊断与问题定位', '符号与引用查询']
              : ['读项目与语义检索', '改文档与快速修复', '文件树与任务', '无头工作台']
            ).map((c) => (
              <span key={c} className="settings-ai-chip">{c}</span>
            ))}
          </div>
          <div
            className={`settings-ai-promise${
              tierMode === 'read'
                ? ' settings-ai-promise--read'
                : tierMode === 'custom'
                  ? ' settings-ai-promise--custom'
                  : ''
            }`}
          >
            {tierMode === 'read' ? (
              <>当前为<strong>只读档</strong>：能读、能检索、能诊断，不改动文件。<span>随时可切回完整档。</span></>
            ) : tierMode === 'custom' ? (
              <>自定义档请在下方逐项选择工具面。<span>系统仍按精确列名签发，不会隐式放宽。</span></>
            ) : (
              <>游戏目录始终只读、写操作留在工作区，<strong>由编辑器内核保证</strong>。<span>这是边界，不是需要你审批的开关。</span></>
            )}
          </div>
          {policyNote !== '' && (
            <p className="settings-ai-policy-note" aria-live="polite">{policyNote}</p>
          )}

          {/* 二级折叠：现有全部详细面板只是默认藏起来，一个都没删 */}
          <button
            type="button"
            className={`settings-ai-sub-toggle${subOpen ? ' open' : ''}`}
            aria-expanded={subOpen}
            onClick={toggleSub}
          >
            <span className="settings-ai-chev" aria-hidden="true" />
            逐工具审批 · 会话与撤销 · 凭据与端点 · 调用审计
          </button>
          <div className="settings-ai-sub-body" hidden={!moreOpen || !subOpen}>
      {/* 原型 8 项速览网格：每一项都对应二层里真实存在的面板（不写不存在的功能） */}
      <div className="settings-ai-sub-grid" aria-label="详细设置速览">
        {SUB_DETAIL_SUMMARY.map(([title, desc]) => (
          <div key={title} className="settings-ai-sub-item">
            <b>{title}</b> · {desc}
          </div>
        ))}
      </div>

      <section className="settings-ai-detail-sec" aria-label="运行读数">
      {/* 页内分段导航（UI-19）：3101px 长卷收成三段可点；样式类见 settings-ai.css `mcp-subnav` */}
      <nav className="mcp-subnav" aria-label="AI 接入页内分段">
        {MCP_SUBNAV_SECTIONS.map((item) => (
          <button
            key={item.id}
            type="button"
            className={`mcp-subnav-item${subnavActive === item.id ? ' on' : ''}`}
            onClick={() => jumpToSubnav(item.id)}
          >
            {item.label}
          </button>
        ))}
      </nav>
      <header className="settings-ai-head">
        <div className="settings-ai-head-copy">
          <h2>AI 接入（MCP Server）</h2>
          <p className="settings-ai-hint">
            运行读数、接入确认、凭据与端点、会话与撤销，以及逐工具审批与调用审计。
          </p>
        </div>
        {/* 徽标只留短态（UI-27）：完整状态句在下方状态条 */}
        <span className={`settings-ai-badge settings-ai-badge--${phase}`} aria-hidden="true">
          {PHASE_SHORT[phase]}
        </span>
      </header>

      {/* 状态条：三态 + detail 一律可见；receipt（操作回执）优先于轮询 detail（UI-03）；
          右侧「更新于 N 秒前」胶囊可点击手动刷新（UI-24，替代无反馈的「刷新状态」死按钮） */}
      <div className={`settings-ai-status settings-ai-status--${phase}`} role="status">
        <span className="settings-ai-status-label">状态：{PHASE_LABEL[phase]}</span>
        <span className="settings-ai-status-detail">{receipt !== '' ? receipt : detail}</span>
        {lastUpdated !== null && (
          <button
            type="button"
            className="settings-ai-status-age"
            aria-label="手动刷新 AI 接入状态"
            title="手动刷新 AI 接入状态"
            onClick={() => void refresh()}
          >
            <Icon name="refresh" size="xs" />更新于 {formatAgeSeconds(Math.max(0, Math.floor((nowMs - lastUpdated) / 1000)))}
          </button>
        )}
      </div>

      {/* 三个读数拆开：并发连接 ≠ 已授权会话 ≠ 已握手客户端（旧实现把三者混成 clients）；
          屏上说人话，技术口径进 title（UI-20）。UI-11：一主两辅，且未启动时整块隐藏——
          「没开服务」时再铺 0 / 0 / 0 是噪音，不是信息。 */}
      {phase !== 'stopped' && (
        <div className="settings-ai-metrics">
          {metric(
            '瞬时并发连接',
            concurrentNow,
            '此刻打开着的连接数；请求结束即断开',
            '瞬时并发 TCP 连接数（mcp_status.clients）',
          )}
          {metric(
            '已授权会话',
            authorizedCount,
            '人类批准过且未撤销的会话；授权 ≠ 连接',
            '逐会话授权台账（mcp_approvals.json 投影）',
          )}
          {metric(
            '已握手客户端',
            handshakeCount,
            '本次运行真实连过端点的客户端（去重）',
            '去重后的 clientId 数（内存接入台账）',
            'hero',
          )}
        </div>
      )}

      {/* 接入确认卡（UI-12）两态互斥：已接入 → 回执 + 发现文件 + 操作；未接入 → 三步向导。
          两行回执/提示不带 role="status"（UI-35）：全页唯一 live region 是上方状态条 */}
      </section>

      <section className="settings-ai-detail-sec" aria-label="接入确认">
      <section className="settings-ai-onboard" aria-label="MCP 接入确认">
        <div className="settings-ai-onboard-head">
          <h3>接入确认</h3>
          <span className="settings-ai-onboard-tag">接入状态</span>
        </div>
        {latest !== undefined ? (
          <p className="settings-ai-onboard-ok">
            已接入 <span title={latest.clientId}>{splitClientId(latest.clientId).name}</span>
            {' · '}最近 {latest.method === 'initialize' ? '首次握手' : latest.method}
            {' · '}
            {formatRelativeTime(latest.ts)}
            {connections.length > 1 ? ` · 共 ${connections.length} 个客户端` : ''}
          </p>
        ) : (
          <>
            <p className="settings-ai-onboard-wait">
              尚未检测到客户端接入：完成下面三步，首次握手会在这里变成正面确认。
            </p>
            {/* 三步向导（UI-13）：开启服务 → 复制配置 → 等待握手；步骤 2 屏上不说 stdio shim，
                术语收进 title（UI-20） */}
            <ol className="settings-ai-onboard-steps">
              <li>开启服务：拨动上方开关，编辑器写入发现文件（真实路径见下）。</li>
              <li title="转发器是一个 stdio shim：它读取发现文件里的端点与凭据，替客户端转发请求。">
                复制配置：把转发器（<code>node tools/kojo-mcp.mjs</code>）配进客户端；配置里不含 token。
              </li>
              <li>等待握手：客户端首次握手后，本页自动刷新并给出正面确认。</li>
            </ol>
          </>
        )}
        {/* 路径胶囊（UI-26）：中段省略，全文进 title */}
        <div className="settings-ai-discovery">
          <span className="settings-ai-discovery-label">发现文件</span>
          <code className="settings-ai-discovery-path" title={discoveryPath || undefined}>
            {discoveryPath === '' ? '（服务未启动或路径未知）' : middleEllipsis(discoveryPath)}
          </code>
        </div>
        {/* UI-23：按钮三档——主档（真的要用户做的那一步）/ 次档（描边）/ 危险档（撤销）。
            图标随文案走；「已复制 ✓」回执态不带图标，避免 ✓ 与图标抢同一格。 */}
        <div className="settings-ai-onboard-actions">
          <button
            type="button"
            className="small mcp-btn-secondary"
            disabled={discoveryPath === ''}
            onClick={() => void copyWithFeedback('path', discoveryPath)}
          >
            {copiedKey === 'path' ? '已复制 ✓' : <><Icon name="copy" size="xs" />复制路径</>}
          </button>
          <button
            type="button"
            className="small mcp-btn-secondary"
            disabled={discoveryPath === ''}
            onClick={() => onReveal(discoveryPath)}
          >
            <Icon name="files" size="xs" />打开所在目录
          </button>
          <button
            type="button"
            className="small mcp-btn-primary"
            onClick={() => void copyWithFeedback('config', clientConfigSnippet())}
          >
            {copiedKey === 'config' ? '已复制 ✓' : <><Icon name="copy" size="xs" />复制客户端配置</>}
          </button>
        </div>
        <p className="settings-ai-onboard-foot">
          路径只用于定位；token 永远不进客户端配置、日志或 stdout。
        </p>
      </section>
      </section>

      {/* token 行：空态一句话（UI-22），机制细节收进 title；端点与 token 解耦（UI-06）；
          本行是设置搜索「访问凭据（Token）」的行锚点（UI-36） */}
      <section className="settings-ai-detail-sec" aria-label="凭据与端点">
      <div className="settings-ai-row settings-ai-token" data-settings-key="ai.token">
        <span
          className="settings-ai-token-label"
          title="访问凭据是一个 Bearer token：明文只在开启 / 轮换（mcp_start）的返回值里出现。"
        >
          访问凭据（Token）：
        </span>
        {token === null ? (
          <span
            className="settings-ai-token-empty"
            title="明文只在开启 / 轮换（mcp_start）的返回值里出现；状态命令不回传明文，token 不进日志、客户端配置或 stdout。stdio shim 运行时从发现文件读取凭据。"
          >
            凭据由发现文件托管，无需手动复制
          </span>
        ) : (
          <>
            <code>{showToken ? token : maskToken(token)}</code>
            <button type="button" className="small" onClick={() => setShowToken((v) => !v)}>
              {showToken ? '隐藏' : '显示'}
            </button>
          </>
        )}
        {/* UI-22：刷新页面后状态命令不回传明文、token 为 null，但服务确实在跑——
            「重新签发」不该跟着凭据一起消失。按钮只认 enabled（真状态），不认本地 token。 */}
        {enabled && !rotateArmed && (
          <button
            type="button"
            className="small"
            title="重新签发访问凭据：旧凭据立即失效，已连接的客户端需要用新凭据重连"
            onClick={() => setRotateArmed(true)}
            disabled={phase === 'busy'}
          >
            <Icon name="refresh" size="xs" />{token === null ? '重新签发' : '轮换'}
          </button>
        )}
        {rotateArmed && (
          <span className="settings-ai-rotate-confirm">
            重新签发会使现有客户端失效，确认？
            <button type="button" className="small" onClick={() => void rotate()}>
              {token === null ? '确认重新签发' : '确认轮换'}
            </button>
            <button type="button" className="small" onClick={() => setRotateArmed(false)}>取消</button>
          </span>
        )}
        {enabled && endpointUrl !== '' && (
          <span className="settings-ai-endpoint">
            端点：<code>{endpointUrl}</code>
            <button
              type="button"
              className="small"
              onClick={() => void copyWithFeedback('endpoint', endpointUrl)}
            >
              {copiedKey === 'endpoint' ? '已复制 ✓' : <><Icon name="copy" size="xs" />复制端点</>}
            </button>
          </span>
        )}
      </div>
      </section>

      {/* 已授权会话（UI-14）：撤销做进行内（onRevoke 可选，缺省不渲染按钮）；
          连接态仍由接入台账判定，最近握手时间用相对时间（UI-21），clientId 拆名、hash 进 title；
          本块是设置搜索「已授权会话」的行锚点（UI-36） */}
      <section className="settings-ai-detail-sec" aria-label="会话与撤销">
      <div className="settings-ai-clients" data-settings-key="ai.clients">
        <h3>
          已授权会话（
          {authorizedCount === null ? '—' : hasDetailedClients ? clients!.length : authorizedCount}）
        </h3>
        {hasDetailedClients ? (
          <ul className="settings-ai-client-list">
            {clients!.map((c) => {
              const seen = connections.find((x) => x.clientId === c.clientId);
              return (
                <li key={c.clientId}>
                  <code title={c.clientId}>{splitClientId(c.clientId).name}</code>
                  {c.tier !== undefined && (
                    <span className="settings-ai-client-tier" title={`tier ${c.tier}`}>
                      {TIER_LABEL[c.tier]}
                    </span>
                  )}
                  <span className={`settings-ai-client-state settings-ai-client-state--${c.connected === true ? 'on' : 'off'}`}>
                    {c.connected === true ? '已接入' : '未接入'}
                  </span>
                  {seen !== undefined && (
                    <span className="settings-ai-client-seen" title={seen.ts}>
                      最近握手 {formatRelativeTime(seen.ts)}
                    </span>
                  )}
                  {onRevoke !== undefined && (
                    <button
                      type="button"
                      className="small mcp-btn-danger"
                      disabled={revokeDisabled}
                      title="撤销该会话的授权（mcp_revoke）；撤销后客户端需重新被批准"
                      onClick={() => onRevoke(c.clientId)}
                    >
                      <Icon name="trash" size="xs" />撤销
                    </button>
                  )}
                </li>
              );
            })}
          </ul>
        ) : authorizedCount === null ? (
          <p>会话读数暂不可用（状态读取失败或仍在读取）。</p>
        ) : authorizedCount > 0 ? (
          <p>有 {authorizedCount} 个已授权会话；此视图未提供逐会话明细（档位与连接态），仅显示计数。</p>
        ) : (
          <p>当前没有已授权会话。客户端首次握手后仍需在此逐项批准工具。</p>
        )}
      </div>
      </section>

      {advanced}
          </div>
          <div className="settings-ai-src">
            客户端名与连接数来自宿主回传：<code>mcp_connections_query</code> 握手台账与本机客户端发现；可用工具 / 资源 / 提示来自当前会话 scope 的注册表实时过滤。界面不写死任何客户端名字面量。<br />
            主面板首屏保留三块；细节一律折叠，展开才占空间。
          </div>
        </div>
      </div>
    </section>
  );
}

export default SettingsAi;

/* ------------------------------------------------------------------ *
 * 「AI 接入」整节编排（设置页「AI 接入」节的挂载点）
 *
 * 三块面板同节可见：SettingsAi（开关 / token / 三态）、ApprovalUi（写前 diff + 批量审批）、
 * AuditPanel（审计条目）。数据一律走 Rust 侧既有命令（勿另起命令名）：
 *   mcp_scope_query → 逐客户端明细 / 待批准项 / 根 / clientId
 *   mcp_audit_query → 审计条目
 *   mcp_approve     → 提交审批（写第四张表 mcp_approvals.json）
 *   mcp_revoke      → 撤销会话
 * 三张既有写授权表互不继承；本面板只读写第四张表经上述命令暴露的读数，不碰其它落点。
 *
 * `McpCommandRunner` 是注入 seam：生产用 `invoke`，单测注入假实现即可验证「调用正确
 * 命令名 + args」而不真起 GUI / HTTP。所有失败都显式显示（铁律 4：不静默）。
 * ------------------------------------------------------------------ */

/** 可注入的命令执行器（生产 = Tauri `invoke`；单测 = 假实现）。 */
export type McpCommandRunner = (
  cmd: string,
  args?: Record<string, unknown>,
) => Promise<unknown>;

/** Rust 侧命令名（单一真源；与 `mcp/mod.rs` 注册名逐字一致，勿在别处再抄字面量）。 */
export const MCP_SETTINGS_COMMANDS = {
  scopeQuery: 'mcp_scope_query',
  auditQuery: 'mcp_audit_query',
  approve: 'mcp_approve',
  revoke: 'mcp_revoke',
  status: 'mcp_status',
  start: 'mcp_start',
  stop: 'mcp_stop',
  /** additive：端点内存接入台账（只读，服务未启动时显式报错）。 */
  connectionsQuery: 'mcp_connections_query',
  /** additive：本机客户端发现（只读；失败须单独上屏，绝不兜底假数据）。 */
  harnessQuery: 'mcp_harness_query',
  /** additive：一键写入各客户端配置（原子替换 + 逐项回执）。 */
  harnessConfigure: 'mcp_harness_configure',
  /** additive（Issue #4 M1）：下发默认签发策略（`null` 停止自动签发，不动已有会话授权）。 */
  defaultGrantSet: 'mcp_default_grant_set',
} as const;

/** Rust `mcp/scope.rs::McpScopeState`（serde camelCase 已保证字段名）。 */
export interface McpScopeState {
  readonly version: number;
  readonly sessions: readonly McpSessionGrant[];
}

/** Rust `mcp/scope.rs::SessionGrant`。 */
export interface McpSessionGrant {
  readonly clientId: string;
  readonly tier: McpClientTier;
  readonly approvedRoots: readonly string[];
  readonly approvedTools: readonly string[];
  /** additive（写域多根）：人类逐项批准的常驻可写根枚举标识；旧表缺席 ⇒ 空（默认拒绝）。 */
  readonly approvedRootIds?: readonly string[];
  readonly createdAt: string;
  readonly revokedAt?: string;
}

/** Rust `mcp/audit.rs::AuditEntry`（camelCase；outcome 是 lowercase 字符串）。 */
export interface McpAuditEntryRaw {
  readonly ts: string;
  readonly clientId: string;
  readonly sessionId?: string;
  readonly tool: string;
  readonly argsDigest: string;
  readonly outcome: AuditEntryView['outcome'];
  readonly landedPath?: string;
  readonly note?: string;
  /** 宿主侧真读数（B5）；缺真源就整格缺席，不拿估算冒充实测。 */
  readonly elapsedMs?: number;
}

/**
 * `mcp_harness_query` 回执形状闸：只认 `{ok:true, harnesses:[{id,name,configPath}…]}`。
 * 脏数据 / 缺字段如实返回 null ⇒ 编排层走独立 note 分支，**绝不兜底空数组冒充「零客户端」**
 * （铁律 4）。客户端名一律由数据带进来，界面不含任何具体名字面量。
 */
function parseHarnesses(raw: unknown): readonly HarnessView[] | null {
  if (typeof raw !== 'object' || raw === null) return null;
  const box = raw as { ok?: unknown; harnesses?: unknown };
  if (box.ok !== true || !Array.isArray(box.harnesses)) return null;
  const out: HarnessView[] = [];
  for (const h of box.harnesses) {
    if (typeof h !== 'object' || h === null) return null;
    const e = h as Record<string, unknown>;
    if (
      typeof e.id !== 'string' ||
      typeof e.name !== 'string' ||
      typeof e.configPath !== 'string'
    ) {
      return null;
    }
    out.push({
      id: e.id,
      name: e.name,
      configPath: e.configPath,
      ...(typeof e.format === 'string' ? { format: e.format } : {}),
      ...(typeof e.detected === 'boolean' ? { detected: e.detected } : {}),
      ...(typeof e.configured === 'boolean' ? { configured: e.configured } : {}),
    });
  }
  return out;
}

/** `mcp_harness_configure` 回执 → 只投影 written / errors 两列（脏码不进界面）。 */
function parseConfigureResult(raw: unknown): HarnessConfigureResult {
  if (typeof raw !== 'object' || raw === null) {
    throw new Error('配置命令返回了无法识别的数据');
  }
  const box = raw as { ok?: unknown; written?: unknown; errors?: unknown; message?: unknown };
  const messages = Array.isArray(box.errors)
    ? box.errors.map((e) =>
        typeof e === 'object' && e !== null && typeof (e as { message?: unknown }).message === 'string'
          ? (e as { message: string }).message
          : String(e),
      )
    : [];
  const written = Array.isArray(box.written)
    ? box.written
        .filter(
          (w): w is { name: string } =>
            typeof w === 'object' && w !== null && typeof (w as { name?: unknown }).name === 'string',
        )
        .map((w) => ({ name: w.name }))
    : [];
  const errors = messages.map((message) => ({ message }));
  // 失败有两条通路：Rust Err(String) 让 invoke reject（调用方 catch 上屏）；CLI 回
  // ok:false 对象时，只要 written 非空就是部分成功——两列都带回，别把已写入的客户端名
  // 吞成一句失败。只有 written 也空才当整体失败把原文抛出（铁律 4）。
  if (box.ok !== true && written.length === 0) {
    const detail =
      typeof box.message === 'string' && box.message !== ''
        ? box.message
        : messages.filter((m) => m !== '').join('；') || '配置命令未成功';
    throw new Error(detail);
  }
  return { written, errors };
}

/** 仍有效的会话（撤销过的不算已连接；不编造）。 */
function activeSessions(state: McpScopeState | null): readonly McpSessionGrant[] {
  if (!state) return [];
  return (state.sessions ?? []).filter((s) => !s.revokedAt);
}

/**
 * 第四张表 → `SettingsAi` 的逐会话明细。
 *
 * 旧实现硬编码 `connected: true`，把「授权台账里有这条记录」冒充「客户端还连着」——
 * 这是审阅发现的语义坑。现在 `connected` 只由**端点内存接入台账**判定：命中即 true，
 * 没命中（含旧消费方不传台账）如实 false。授权与连接从此是两件事。
 */
export function scopeStateToClients(
  state: McpScopeState | null,
  handshakes: readonly McpClientConnection[] = [],
): McpClientInfo[] {
  const seen = new Set(handshakes.map((h) => h.clientId));
  return activeSessions(state).map((s) => ({
    clientId: s.clientId,
    tier: s.tier,
    connected: seen.has(s.clientId),
  }));
}

/** 批准面候选来源（additive）：不传时保持旧形状（两枚具名特权工具）。 */
export interface ApprovalCandidates {
  /**
   * 宿主注入的**运行时工具目录**（命令注册表 ID ∪ 具名工具名）。命令面板动作是运行时
   * 动态投影成同名工具的，不在 `*_TOOL_SPECS` 静态规格里，因此只有从宿主真源注入才
   * 列得全；不注入就退回旧的两枚，旧消费方零改动。
   */
  readonly candidateTools?: readonly string[];
}

/** 与 `buildApprovalBatch` 同一把形状闸：列出的项必须真能写进第四张表，不许「列得出、批不进」。 */
const APPROVABLE_TOOL_NAME = /^[A-Za-z0-9_.-]+$/;

/**
 * 只读真源 `workspace_roots`（`Vec<String>`）→ 批准面板的候选常驻根。
 * - `id` 按**根绝对路径**算稳定标识（与 MCP 写腿 / Rust 端点同一函数口径），不随增删顺序漂移；
 * - `label` 只用于给人看，绝不作为落点入参下发；
 * - 读数不是数组 / 元素不是字符串 ⇒ 如实得空表（不编造根、不猜路径）。
 */
export function workspaceRootIdCandidates(raw: unknown): ApprovalRootCandidate[] {
  const roots = Array.isArray(raw)
    ? raw.filter((r): r is string => typeof r === 'string' && r !== '')
    : [];
  return roots.map((label) => ({ id: rootIdOf(label), label }));
}

/** 第四张表 → `ApprovalUi` 的 (clientId, pending, roots, approvedTools)。 */
export function scopeStateToApproval(
  state: McpScopeState | null,
  options: ApprovalCandidates = {},
): {
  clientId: string;
  pending: ApprovalItem[];
  roots: string[];
  /** 当前会话已批准的工具名（铁律 4：批准落没落地要在面板上看得见，不许靠猜）。 */
  approvedTools: string[];
  /** additive：当前会话已批准的常驻可写根标识（旧表缺席 ⇒ 空数组）。 */
  approvedRootIds: string[];
} {
  const sessions = activeSessions(state);
  const clientId = sessions[0]?.clientId ?? '';
  // 静态具名特权工具是规格真源（`APPROVABLE_PRIVILEGED_TOOLS`，由 mcp-security
  // 漂移闸对拍；B4 起含启动器族，枚数随批次涨）；命令面板动作是运行时投影，
  // 只能由宿主注入。两者合起来＝完整可批准面。
  // 第四张表按工具名**精确**授权，所有候选一律 privileged，勾选后由 mcp_approve 写入。
  // 形状闸与 buildApprovalBatch 同尺：不合法的候选不列（绝不列出来再静默剔除）。
  const names =
    options.candidateTools === undefined
      ? [...APPROVABLE_PRIVILEGED_TOOLS]
      : [...new Set([...APPROVABLE_PRIVILEGED_TOOLS, ...options.candidateTools])];
  const pending: ApprovalItem[] = names
    .filter(
      (name) =>
        name.length <= 64 &&
        APPROVABLE_TOOL_NAME.test(name) &&
        !name.startsWith('market_'), // market_* 保持 fail-closed，不进批准面
    )
    .map((name) => ({
      name,
      tier: 'privileged',
      reason: '特权工具，默认不进 tools/list，需逐会话显式批准（按工具名精确授权）',
    }));
  const roots = [...new Set(sessions.flatMap((s) => s.approvedRoots ?? []))];
  const approvedTools = [
    ...new Set(
      sessions
        .filter((s) => s.clientId === clientId)
        .flatMap((s) => s.approvedTools ?? []),
    ),
  ];
  const approvedRootIds = [
    ...new Set(
      sessions
        .filter((s) => s.clientId === clientId)
        .flatMap((s) => s.approvedRootIds ?? []),
    ),
  ];
  return { clientId, pending, roots, approvedTools, approvedRootIds };
}

/** `ApprovalBatch` → `mcp_approve` 的 args（camelCase，对齐 Rust `ApproveArgs`）。 */
export function approveArgs(batch: ApprovalBatch): Record<string, unknown> {
  // additive：未批准任何常驻根时**一字不加**（旧四键形状零变化，Rust `#[serde(default)]`
  // 把缺席读成空表 ⇒ 默认拒绝）；只有人类真的勾了候选根才把精确列名带下去。
  const rootIds = [...new Set(batch.approvedRootIds ?? [])].filter((id) =>
    /^ws:[0-9a-f]{8}$/.test(id),
  );
  return {
    clientId: batch.clientId,
    tier: batch.tier,
    approvedRoots: batch.approvedRoots,
    approvedTools: batch.approvedTools,
    ...(rootIds.length > 0 ? { approvedRootIds: rootIds } : {}),
  };
}

/** clientId → `mcp_revoke` 的 args（对齐 Rust `RevokeArgs`）。 */
export function revokeArgs(clientId: string): Record<string, unknown> {
  return { clientId };
}

/** Rust 审计条目 → `AuditPanel` 视图（字段逐字映射，不发明、不补空串）。 */
export function toAuditEntryView(raw: McpAuditEntryRaw): AuditEntryView {
  return {
    ts: raw.ts,
    clientId: raw.clientId,
    tool: raw.tool,
    argsDigest: raw.argsDigest,
    outcome: raw.outcome,
    ...(raw.sessionId !== undefined ? { sessionId: raw.sessionId } : {}),
    ...(raw.elapsedMs !== undefined ? { elapsedMs: raw.elapsedMs } : {}),
    ...(raw.landedPath !== undefined ? { landedPath: raw.landedPath } : {}),
    ...(raw.note !== undefined ? { note: raw.note } : {}),
  };
}

/* -------------------- 可注入动作（命令名集中，单测可 spy） -------------------- */

export async function queryMcpScope(run: McpCommandRunner): Promise<McpScopeState> {
  return (await run(MCP_SETTINGS_COMMANDS.scopeQuery)) as McpScopeState;
}

/** 接入台账读数；服务未启动时 Rust 显式报错，本函数不吞、不回空表冒充「零接入」。 */
export async function queryMcpConnections(
  run: McpCommandRunner,
): Promise<readonly McpClientConnection[]> {
  const raw = await run(MCP_SETTINGS_COMMANDS.connectionsQuery);
  if (!Array.isArray(raw)) return [];
  return raw.filter(
    (r): r is McpClientConnection =>
      typeof r === 'object' &&
      r !== null &&
      typeof (r as McpClientConnection).clientId === 'string',
  );
}

export async function queryMcpAudit(
  run: McpCommandRunner,
  opts: { clientId?: string; limit?: number } = {},
): Promise<AuditEntryView[]> {
  const args: Record<string, unknown> = { limit: opts.limit ?? 200 };
  if (opts.clientId) args.clientId = opts.clientId;
  const raw = await run(MCP_SETTINGS_COMMANDS.auditQuery, { args });
  return ((raw ?? []) as McpAuditEntryRaw[]).map(toAuditEntryView);
}

export async function approveMcpSession(
  run: McpCommandRunner,
  batch: ApprovalBatch,
): Promise<McpScopeState> {
  return (await run(MCP_SETTINGS_COMMANDS.approve, { args: approveArgs(batch) })) as McpScopeState;
}

export async function revokeMcpSession(
  run: McpCommandRunner,
  clientId: string,
): Promise<McpScopeState> {
  return (await run(MCP_SETTINGS_COMMANDS.revoke, { args: revokeArgs(clientId) })) as McpScopeState;
}

export interface AiAccessSectionProps {
  /** 命令执行器注入 seam；缺省用 `invoke`（生产 Tauri IPC）。 */
  readonly runner?: McpCommandRunner;
  /**
   * `SettingsAi` 状态轮询间隔。接入可见性批改为**默认 4000ms 自动轮询**（旧值 0
   * 让生产界面停在首次读数不动），配合 `mcp://client-connected` 事件即时刷新。
   * 单测 / 主动关闭时传 0。
   */
  readonly pollMs?: number;
  /** 接入事件订阅 seam；生产默认动态装载 Tauri `listen`，单测注入假订阅即可触发。 */
  readonly subscribeClientConnected?: (handler: () => void) => () => void;
  /** 注入动作 / 通知 seam，透传给 `SettingsAi` 与首次握手 toast。 */
  readonly onCopy?: (text: string) => void | Promise<void>;
  readonly onReveal?: (path: string) => void;
  readonly onNotify?: Notify;
  /**
   * 运行时工具目录（additive）：由设置页注入统一命令注册表 ID，让批准面列得出全部
   * 命令面板动作；不传则退回两枚具名特权工具（旧消费方零改动）。
   */
  readonly candidateTools?: readonly string[];
  /**
   * 本机客户端发现结果（additive，2026-11-07）：注入后**跳过**宿主查询，单测可直接给两组
   * 不同假数据验证名字 / 计数随数据变化。生产由本组件用 `mcp_harness_query` 拉取。
   */
  readonly harnesses?: readonly HarnessView[];
  /** 「更改…」目录选择 seam（additive，Issue #4 M2）：由 `SettingsPanel` 透传 `onChooseWorkspaceLocation`。 */
  readonly onChooseWorkspaceRoot?: () => Promise<string | null>;
}

/**
 * 「AI 接入」整节：把三块面板挂在一起并把读数 / 提交接到 Rust 既有命令。
 * 不吞错、不假装成功、不编造读数（铁律 4）；接不到读数时面板显示显式失败文案。
 */
export function AiAccessSection({
  runner,
  pollMs = POLL_DEFAULT_MS,
  candidateTools,
  subscribeClientConnected = defaultSubscribeClientConnected,
  onCopy,
  onReveal,
  onNotify,
  harnesses: harnessesProp,
  onChooseWorkspaceRoot,
}: AiAccessSectionProps): ReactElement {
  // runner 每次渲染可能是新引用 ⇒ 收进 ref，再包一层恒定的 `run`，避免 refresh 的
  // useCallback 依赖抖动导致 useEffect 反复刷新（铁律：不静默地刷爆 IPC）。
  const runnerRef = useRef<McpCommandRunner | undefined>(runner);
  runnerRef.current = runner;
  const run = useCallback<McpCommandRunner>(
    (cmd, args) => (runnerRef.current ? runnerRef.current(cmd, args) : invoke(cmd, args)),
    [],
  );

  const [scope, setScope] = useState<McpScopeState | null>(null);
  const [audit, setAudit] = useState<readonly AuditEntryView[]>([]);
  const [note, setNote] = useState<string>('');
  const [busy, setBusy] = useState(false);
  // additive（接入可见性）：端点内存接入台账；读失败单独上屏，不连累既有三块面板。
  const [connections, setConnections] = useState<readonly McpClientConnection[]>([]);
  const [connectionNote, setConnectionNote] = useState<string>('');
  // 主面板两层折叠：统一门控 SettingsAi 与下方 advanced 面板（ApprovalUi / AuditPanel）。
  const [moreOpen, setMoreOpen] = useState(false);
  const [subOpen, setSubOpen] = useState(false);
  // 本机客户端发现（additive）：注入 seam 优先；生产查询失败单独上屏，绝不兜底假数据。
  const [harnesses, setHarnesses] = useState<readonly HarnessView[] | undefined>(harnessesProp);
  const [harnessNote, setHarnessNote] = useState<string>('');
  // UI-01：SettingsAi 每次读数经 onStatus 回传；仅 enabled 时才查台账——服务未启动不查、
  // 不报「读取失败」，disabled 时清空台账与警告。
  const [mcpStatus, setMcpStatus] = useState<McpStatus | null>(null);
  // 握手事件到达时 bump：让下方台账 effect 即时重查（不必等下一次 status 轮询）。
  const [connTick, setConnTick] = useState(0);
  const defaultNotify = useNotify();
  const notify = onNotify ?? defaultNotify;
  // additive（写域多根）：候选常驻根来自只读真源 workspace_roots；枚举失败单独上屏，
  // 不连累 scope / audit 两块既有读数（铁律 4：不静默，也不吞掉其它面板）。
  const [rootCandidates, setRootCandidates] = useState<readonly ApprovalRootCandidate[]>([]);
  const [workspacePaths, setWorkspacePaths] = useState<readonly string[]>([]);
  const [rootEnumerationNote, setRootEnumerationNote] = useState<string | undefined>(undefined);
  const mounted = useRef(true);
  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
    };
  }, []);

  const onStatus = useCallback((s: McpStatus | null): void => {
    if (mounted.current) setMcpStatus(s);
  }, []);

  /**
   * 生产路径：拉取本机客户端发现。注入 seam 优先（单测不发这条 IPC）；查询失败或回执脏
   * ⇒ 单独上屏 note，且 `harnesses` 保持 undefined（＝信息不可用），**绝不兜底空数组装作
   * 「没有客户端」**（铁律 4），也不连累既有 scope / audit 面板。
   */
  useEffect(() => {
    if (harnessesProp !== undefined) return;
    let cancelled = false;
    run(MCP_SETTINGS_COMMANDS.harnessQuery)
      .then((raw) => {
        if (cancelled || !mounted.current) return;
        const list = parseHarnesses(raw);
        if (list === null) {
          setHarnessNote('本机客户端发现返回了无法识别的数据；未据此编造客户端列表。');
          return;
        }
        setHarnesses(list);
        setHarnessNote('');
      })
      .catch((err) => {
        if (!cancelled && mounted.current) {
          setHarnessNote(`本机客户端发现失败：${errText(err)}`);
        }
      });
    return () => {
      cancelled = true;
    };
  }, [run, harnessesProp]);

  /** 「一键接入」生产实现：调 `mcp_harness_configure`，投影 written / errors，失败显式上抛。 */
  const onConfigure = useCallback(async (): Promise<HarnessConfigureResult> => {
    const raw = await run(MCP_SETTINGS_COMMANDS.harnessConfigure, {});
    return parseConfigureResult(raw);
  }, [run]);

  const refresh = useCallback(async (): Promise<void> => {
    try {
      const [s, entries] = await Promise.all([queryMcpScope(run), queryMcpAudit(run)]);
      // 候选根只是**发现面**：单独取、单独失败上屏，绝不让一次只读枚举失败把
      // scope / audit 一起拖成「连接失败」，也绝不静默装作「没有候选根」。
      let rootRaw: unknown = null;
      let rootErr = '';
      try {
        rootRaw = await run('workspace_roots');
      } catch (err) {
        rootErr = String(err);
      }
      if (!mounted.current) return;
      setScope(s);
      setAudit(entries);
      setRootCandidates(workspaceRootIdCandidates(rootRaw));
      setWorkspacePaths(workspaceRootPaths(rootRaw));
      setRootEnumerationNote(
        rootErr === ''
          ? undefined
          : `常驻可写根枚举失败：${rootErr}（本次不列候选根；已批准授权不受影响）`,
      );
      setNote('');
    } catch (err) {
      if (mounted.current) setNote(`读取 mcp_scope_query / mcp_audit_query 失败：${String(err)}`);
    }
  }, [run]);

  useEffect(() => {
    void refresh();
  }, [refresh]);

  // UI-01：台账读数按 status.enabled 门控——服务未启动时不查、不报「读取失败」；
  // disabled 时清空台账与警告；enabled 下真读失败才上屏（去掉 Error: 前缀）。
  // status 每次 refresh 都是新对象 ⇒ 本 effect 随轮询自动重查；connTick 供握手事件即时触发。
  useEffect(() => {
    if (mcpStatus === null) return; // 状态未知：不查、不报（不编造坏消息）
    if (!mcpStatus.enabled) {
      setConnections([]);
      setConnectionNote('');
      return;
    }
    let cancelled = false;
    queryMcpConnections(run)
      .then((conns) => {
        if (!cancelled && mounted.current) {
          setConnections(conns);
          setConnectionNote('');
        }
      })
      .catch((err) => {
        if (!cancelled && mounted.current) {
          setConnectionNote(`接入台账读取失败：${errText(err)}`);
        }
      });
    return () => {
      cancelled = true;
    };
  }, [mcpStatus, connTick, run]);

  /** 首次握手事件：立刻重查台账（不必等 4s 轮询）+ 一条正面通知。 */
  const onClientConnected = useCallback(async (): Promise<void> => {
    await refresh();
    if (!mounted.current) return;
    setConnTick((t) => t + 1);
    notify({
      kind: 'info',
      title: 'MCP 接入',
      message: '已接入：外部客户端首次握手成功',
    });
  }, [refresh, notify]);

  useEffect(
    () => subscribeClientConnected(() => void onClientConnected()),
    [subscribeClientConnected, onClientConnected],
  );

  const onApprove = useCallback(
    async (batch: ApprovalBatch): Promise<void> => {
      if (batch.clientId === '') {
        setNote('没有可批准的会话（尚无有效的客户端会话）；未提交审批。');
        return;
      }
      setBusy(true);
      try {
        const next = await approveMcpSession(run, batch);
        if (mounted.current) {
          setScope(next);
          setNote('已提交审批。');
        }
        await refresh();
      } catch (err) {
        if (mounted.current) setNote(`提交审批失败：${String(err)}`);
      } finally {
        if (mounted.current) setBusy(false);
      }
    },
    [run, refresh],
  );

  const onRevoke = useCallback(
    async (clientId: string): Promise<void> => {
      setBusy(true);
      try {
        const next = await revokeMcpSession(run, clientId);
        if (mounted.current) {
          setScope(next);
          setNote('已撤销该会话的授权；客户端需重新被批准才能写盘。');
        }
        await refresh();
      } catch (err) {
        if (mounted.current) setNote(`撤销失败：${String(err)}`);
      } finally {
        if (mounted.current) setBusy(false);
      }
    },
    [run, refresh],
  );

  // 连接态现在由端点接入台账判定，不再由「授权表里有记录」硬编码推出来。
  const clients = scopeStateToClients(scope, connections);
  const { clientId, pending, roots, approvedTools, approvedRootIds } = scopeStateToApproval(
    scope,
    { candidateTools },
  );

  // 二级折叠的 advanced 面板：与 SettingsAi 的 sub-body 同一门控（一层 + 二层都展开才可见）。
  // 作为 `advanced` 注入 SettingsAi 的二层折叠体内，展开后与摘要 / 读数 / 凭据同属一张卡；
  // 默认态只是 hidden，现有功能一个都没删、展开后照常操作。
  const advanced = (
    <div className="settings-mcp-advanced" hidden={!moreOpen || !subOpen}>
      {/* UI-35：提示行不是 live region（全页唯一 role="status" 在状态条），
          动态出现的警告用 aria-live="polite" 保持可感知但不抢播报 */}
      {connectionNote !== '' && (
        <p className="settings-mcp-note settings-mcp-note--warn" aria-live="polite">
          {connectionNote}
        </p>
      )}

      {/* 页内导航与搜索的「授权」段锚（UI-19 / UI-36）：授权 / 审计两段的 DOM 住在
          并发车道的组件里，锚挂在本编排层；零高空锚不占语义，滚动与搜索跳转都认它 */}
      <div id="mcp-sec-approval" data-settings-key="ai.approval" aria-hidden="true" />

      {/* 写前 diff：当前没有挂起的写请求，故 before/after 如实为空（不编造文件内容）。
          approvedTools：授权台账里本会话已批准的工具，批准 / 撤销后随刷新在面板翻转（不静默）。 */}
      <ApprovalUi
        clientId={clientId}
        pending={pending}
        roots={roots}
        before=""
        after=""
        approvedTools={approvedTools}
        candidateRootIds={rootCandidates}
        approvedRootIds={approvedRootIds}
        {...(rootEnumerationNote !== undefined ? { rootEnumerationNote } : {})}
        onApprove={(batch) => void onApprove(batch)}
      />

      {/* UI-14：撤销入口已并入上方「已授权会话」行内，独立撤销卡删除——
          页面只出现一次 clientId 列表 */}

      {/* 页内导航与搜索的「审计」段锚（UI-19 / UI-36） */}
      <div id="mcp-sec-audit" data-settings-key="ai.audit" aria-hidden="true" />
      <AuditPanel entries={audit} />

      {note !== '' && (
        <p className="settings-mcp-note" aria-live="polite">
          {note}
        </p>
      )}
    </div>
  );

  return (
    <div className="settings-mcp">
      <SettingsAi
        clients={clients}
        connections={connections}
        pollMs={pollMs}
        runner={runner}
        onStatus={onStatus}
        onRevoke={(id) => void onRevoke(id)}
        revokeDisabled={busy}
        onNotify={notify}
        harnesses={harnesses}
        harnessNote={harnessNote}
        onConfigure={onConfigure}
        moreOpen={moreOpen}
        subOpen={subOpen}
        onToggleMore={() => setMoreOpen((v) => !v)}
        onToggleSub={() => setSubOpen((v) => !v)}
        scope={scope}
        onScopeRefresh={refresh}
        workspaceRoots={workspacePaths}
        onWorkspaceRootsChange={(roots) => {
          setWorkspacePaths(roots);
          setRootCandidates(workspaceRootIdCandidates(roots));
        }}
        onChooseWorkspaceRoot={onChooseWorkspaceRoot}
        advanced={advanced}
        {...(onCopy !== undefined ? { onCopy } : {})}
        {...(onReveal !== undefined ? { onReveal } : {})}
      />
    </div>
  );
}
