/**
 * AI 接入默认签发策略（Issue #4，2026-12-26）——纯函数 + 存储 seam，不 import Tauri / 内核。
 *
 * 产品哲学（2026-11-07 用户拍板，Godot AI 式默认）：
 * - 默认给足能力面（`tier='edit'` + 具名特权工具精确清单 + 常驻可写工作区 `rootId`），
 *   不让用户在设置页逐项审批；权限 prompt 交给 Agent 客户端自身。
 * - 数据边界不是能力开关：策略仍落第四张表标准 `SessionGrant`（Rust 侧同步落盘），
 *   游戏目录只读、内核写允许域、`exportFile`、启动器第三张表与 `market_*` fail-closed
 *   一条都不动。
 * - 不批命令面板投影成同名工具的 `candidateTools`：那会把 `commands.run` 的命令级
 *   效果分类台账旁路成「工具级全批准」。只批 `APPROVABLE_PRIVILEGED_TOOLS` 这 30 枚规格具名特权面。
 */
import { APPROVABLE_PRIVILEGED_TOOLS } from './approval-ui';
import { rootIdOf, isRootIdShape } from './workspace-root-id';

export type AiAccessTierMode = 'full' | 'read' | 'custom';

export interface DefaultGrantPolicy {
  readonly tier: 'read' | 'edit';
  readonly approvedRoots: readonly string[];
  readonly approvedTools: readonly string[];
  readonly approvedRootIds: readonly string[];
}

/** 下发策略的 Tauri 命令名（与 Rust `mod.rs::mcp_default_grant_set` 逐字一致）。 */
export const MCP_DEFAULT_GRANT_SET_COMMAND = 'mcp_default_grant_set';

/** 默认策略只批准的具名特权精确清单（与 `mcp-security.test.ts` 漂移闸同源，30 枚）。 */
export const DEFAULT_GRANT_PRIVILEGED_TOOLS: readonly string[] = Object.freeze(
  [...new Set(APPROVABLE_PRIVILEGED_TOOLS)].filter(
    (name) => name.length > 0 && name.length <= 64 && !name.includes('*') && !name.startsWith('market_'),
  ),
);

/** 从 `workspace_roots` 原始回包提取合法根绝对路径（非字符串 / 空串剔除）。 */
export function workspaceRootPaths(raw: unknown): string[] {
  if (!Array.isArray(raw)) return [];
  const out: string[] = [];
  for (const item of raw) {
    if (typeof item === 'string' && item !== '' && !out.includes(item)) out.push(item);
  }
  return out;
}

/** 由常驻可写根路径算稳定 `rootId` 列表（与 `io.workspaceRoots` / `resolveWriteRoot` 同尺）。 */
export function workspaceRootIdsFromPaths(roots: readonly string[]): string[] {
  const out: string[] = [];
  for (const root of roots) {
    if (typeof root !== 'string' || root === '') continue;
    const id = rootIdOf(root);
    if (isRootIdShape(id) && !out.includes(id)) out.push(id);
  }
  return out;
}

/**
 * 按能力档位模式构造下发给 Rust 的策略：
 * - `full`：`tier='edit'` + 具名特权精确清单 + 当前常驻可写根 `approvedRootIds`（`approvedRoots` 空＝整颗获批 rootId 根，由内核写允许域收口）；
 * - `read`：`tier='read'` 且三清单全空（只读具名工具天然可跑，任何 edit / privileged 腿都被端点闸门拒）；
 * - `custom`：返回 `null`（调用方传 `{ policy: null }` 停止自动签发，不动已有会话授权）。
 */
export function buildDefaultGrantPolicy(opts: {
  readonly mode: AiAccessTierMode;
  readonly workspaceRoots?: readonly string[];
}): DefaultGrantPolicy | null {
  if (opts.mode === 'custom') return null;
  if (opts.mode === 'read') {
    return { tier: 'read', approvedRoots: [], approvedTools: [], approvedRootIds: [] };
  }
  return {
    tier: 'edit',
    approvedRoots: [],
    approvedTools: [...DEFAULT_GRANT_PRIVILEGED_TOOLS],
    approvedRootIds: workspaceRootIdsFromPaths(opts.workspaceRoots ?? []),
  };
}

/** 把策略经注入的 runner 下发给 Rust（`null` 即停止自动签发）；形状与 Rust 参数 `policy` 对齐。 */
export async function pushDefaultGrantPolicy(
  run: (cmd: string, args?: Record<string, unknown>) => Promise<unknown>,
  policy: DefaultGrantPolicy | null,
): Promise<void> {
  await run(MCP_DEFAULT_GRANT_SET_COMMAND, { policy });
}

/**
 * 自动签发前置判定（与 Rust `ensure_default_grant` 同口径）：第四张表里该 clientId
 * 已有**任何**记录（含 `revokedAt`）⇒ 不再自动签发。Rust 端点已硬保证，本函数供 UI / 测试预判。
 */
export function shouldAutoGrantClient(
  scopeState:
    | { readonly sessions?: readonly { readonly clientId: string; readonly revokedAt?: string }[] }
    | null
    | undefined,
  clientId: string,
): boolean {
  if (scopeState == null || !Array.isArray(scopeState.sessions)) return true;
  return !scopeState.sessions.some((s) => s.clientId === clientId);
}

/* ---------------- 持久化偏好 seam（M3 持久化自启 + 档位记忆） ---------------- */

const STORAGE_KEY_AUTO_START = 'kojo.mcp.autoStart';
const STORAGE_KEY_TIER_MODE = 'kojo.mcp.tierMode';

/** 可注入的 Storage 最小形状（单测给内存 Map 替身，生产取 `globalThis.localStorage`）。 */
export interface StorageLike {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
}

function defaultStorage(): StorageLike | null {
  try {
    const ls = (globalThis as { localStorage?: StorageLike }).localStorage;
    return ls ?? null;
  } catch {
    return null; // 隐私模式 / 禁用存储：回落会话默认，不抛炸面板
  }
}

/** 服务持久化自启偏好：只有用户显式开过且没关才为 `true`（首次安装默认 `false` 不偷开端口）。 */
export function readMcpAutoStart(storage: StorageLike | null = defaultStorage()): boolean {
  try {
    return storage?.getItem(STORAGE_KEY_AUTO_START) === '1';
  } catch {
    return false;
  }
}

export function writeMcpAutoStart(
  enabled: boolean,
  storage: StorageLike | null = defaultStorage(),
): void {
  try {
    storage?.setItem(STORAGE_KEY_AUTO_START, enabled ? '1' : '0');
  } catch {
    // 存储写失败不阻断当次开关动作（面板状态仍由真实 mcp_status 决定）
  }
}

export function readMcpTierMode(
  storage: StorageLike | null = defaultStorage(),
): AiAccessTierMode {
  try {
    const raw = storage?.getItem(STORAGE_KEY_TIER_MODE);
    if (raw === 'read' || raw === 'custom' || raw === 'full') return raw;
  } catch {
    // 读失败回落默认完整档
  }
  return 'full';
}

export function writeMcpTierMode(
  mode: AiAccessTierMode,
  storage: StorageLike | null = defaultStorage(),
): void {
  try {
    storage?.setItem(STORAGE_KEY_TIER_MODE, mode);
  } catch {
    // 同上：不阻断当次切换
  }
}

/** 按当前持久化偏好把默认签发策略推给 Rust（供自启恢复与开关开启共用；custom 推 null）。 */
export async function syncPersistedDefaultGrantPolicy(
  run: (cmd: string, args?: Record<string, unknown>) => Promise<unknown>,
  storage?: StorageLike | null,
): Promise<void> {
  const mode = readMcpTierMode(storage ?? defaultStorage());
  let roots: string[] = [];
  try {
    const raw = await run('workspace_roots');
    roots = workspaceRootPaths(raw);
  } catch {
    roots = [];
  }
  await pushDefaultGrantPolicy(run, buildDefaultGrantPolicy({ mode, workspaceRoots: roots }));
}

/**
 * 持久化自启恢复（Issue #4 M3，供 `bootstrap.ts` 懒边调用）：
 * 只有用户显式开启过 MCP 且未显式关闭（`kojo.mcp.autoStart === '1'`）才恢复；
 * 先下发持久化档位策略再 `mcp_start`，保证开机后连入的首个客户端第一帧即按默认策略签发。
 * 未开启自启时返回 `false` 且不产生任何 IPC。
 */
export async function restoreMcpAutoStartIfEnabled(
  run: (cmd: string, args?: Record<string, unknown>) => Promise<unknown>,
  storage?: StorageLike | null,
): Promise<boolean> {
  if (!readMcpAutoStart(storage)) return false;
  await syncPersistedDefaultGrantPolicy(run, storage);
  await run('mcp_start', { enabled: true });
  return true;
}
