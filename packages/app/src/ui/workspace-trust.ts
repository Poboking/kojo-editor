import { pathKey } from '@kojo/plugin-api';

/**
 * 工作区信任（EDW-WS-MODEL 第四格，2026-12-01 组长批）。
 *
 * 为什么需要这一层：编辑器对一个目录做的事分两档——**读**（结构扫描、索引、插件面板）
 * 与**执行/写**（项目插件进场、自动保存、写允许域）。前者随便哪个目录都能做，后者在
 * "这份目录是别人递过来的" 时不该无条件发生（VSCode Restricted Mode 的同一个理由：
 * 仓库里的 `.vscode` / 配置能改变执行面）。
 *
 * 本仓的**折中口径**（owner 2026-12-01 拍板）：
 * - **第一手**（用户在原生目录对话框里亲手选的、亲手拖进窗口的）⇒ 信任，并记进
 *   `kojo.trustedRoots.v1`，下次读回不再问；
 * - **读回**（最近列表 / 崩溃恢复 / 启动恢复 / CLI 参数 / 第二实例转发 / 未知来源）且
 *   没有信任记录 ⇒ **受限**：不载入项目级插件、不自动保存；项目本身照常打开（只读浏览、
 *   内核扫描都在），横幅给一颗「信任并重新加载」的按钮，点了记一笔再走第一手那条路。
 *
 * 与另外两张表的关系（**互不继承**，别混）：
 * - 写允许域（`workspace_roots.txt` / `approved_roots`）：管"能不能写"，本表管"要不要
 *   载入会执行的项目级插件"；受限不等于只读，信任也不等于可写。
 * - 启动器 `ExecutableTrust`：管实例二进制，和目录无关。
 *
 * 纯函数 + 一份 KV 持久层；React 侧只在 OpenProject 那一拍问一次，模块级闸门
 * （`workspaceAutosaveBlocked`）给自动保存调度读——与 `autosave-pref` 现读 localStorage
 * 同一形态，不把 React 状态塞进 EditorPane 的每一层。
 */

export const TRUSTED_ROOTS_KEY = 'kojo.trustedRoots.v1';
/** 持久化条数上限：信任列表只增不减会随年头变长，给 24 条足够（最近文件夹上限 8） */
export const TRUSTED_ROOTS_LIMIT = 24;

/**
 * 目录是怎么来的。这张枚举是判据的**唯一输入**——同一路径从哪条路进来决定它信不信，
 * 而不是它长得像不像"用户自己的目录"。
 */
export type TrustSource = 'dialog' | 'drop' | 'workspace' | 'recent' | 'restore' | 'cli' | 'unknown';

export type TrustReason = 'first-hand' | 'recorded' | 'read-back';

export interface TrustDecision {
  /** true = 受限（不载项目插件、不自动写） */
  restricted: boolean;
  reason: TrustReason;
}

/** 第一手来源：用户在对话框里选的、拖进来的；作品会话（用户自己的工作区）同权 */
const FIRST_HAND: ReadonlySet<TrustSource> = new Set<TrustSource>(['dialog', 'drop', 'workspace']);

/**
 * 判据：第一手 ⇒ 信任；读回 / 未知 ⇒ 有记录才信任。
 *
 * `recorded` 由调用方先查表再传（本函数**不**碰存储，便于单测与"先查后判"的调用序）。
 */
export function decideWorkspaceTrust(input: {
  readonly source: TrustSource;
  readonly recorded: boolean;
}): TrustDecision {
  if (FIRST_HAND.has(input.source)) return { restricted: false, reason: 'first-hand' };
  if (input.recorded) return { restricted: false, reason: 'recorded' };
  return { restricted: true, reason: 'read-back' };
}

export interface TrustedRoot {
  /** 目录绝对路径（只读事实；比较一律走 `pathKey`） */
  dir: string;
  trustedAt: number;
}

/** 损坏容忍：任何不合法形态回空列表（信任表丢了 = 下次多确认一次，绝不炸启动） */
export function sanitizeTrustedRoots(raw: unknown, limit = TRUSTED_ROOTS_LIMIT): TrustedRoot[] {
  if (!Array.isArray(raw)) return [];
  const out: TrustedRoot[] = [];
  const seen = new Set<string>();
  for (const item of raw) {
    if (typeof item !== 'object' || item === null) continue;
    const r = item as Record<string, unknown>;
    if (typeof r.dir !== 'string' || r.dir.trim() === '') continue;
    if (typeof r.trustedAt !== 'number' || !Number.isFinite(r.trustedAt)) continue;
    const key = pathKey(r.dir);
    if (seen.has(key)) continue;
    seen.add(key);
    out.push({ dir: r.dir, trustedAt: r.trustedAt });
    if (out.length >= limit) break;
  }
  return out;
}

/** 该目录是否已在信任表里（Windows 折大小写 / 两种分隔符同一口径，走契约 `pathKey`） */
export function isTrustedRoot(list: readonly TrustedRoot[], dir: string): boolean {
  if (dir.trim() === '') return false;
  const key = pathKey(dir);
  return list.some((r) => pathKey(r.dir) === key);
}

/** 记一笔信任（同目录换路径写法也认作同一条；新记录进队首，超限淘汰队尾） */
export function addTrustedRoot(
  list: readonly TrustedRoot[],
  dir: string,
  now: number,
  limit = TRUSTED_ROOTS_LIMIT,
): TrustedRoot[] {
  if (dir.trim() === '') return list.slice();
  const key = pathKey(dir);
  const next: TrustedRoot[] = [{ dir, trustedAt: now }];
  for (const r of list) {
    if (pathKey(r.dir) === key) continue;
    next.push(r);
    if (next.length >= limit) break;
  }
  return next;
}

/** 摘除（未命中 = 原样新数组） */
export function removeTrustedRoot(list: readonly TrustedRoot[], dir: string): TrustedRoot[] {
  const key = pathKey(dir);
  return list.filter((r) => pathKey(r.dir) !== key);
}

/* ------------------------------ KV 持久层 ------------------------------ */

/** 只要求 get/set（node 测试用内存替身；与 recent-workspace-projects 同一条通道） */
export interface TrustKv {
  get(key: string): Promise<string | null | undefined>;
  set(key: string, value: string): Promise<void>;
}

export async function loadTrustedRoots(kv: TrustKv): Promise<TrustedRoot[]> {
  try {
    const raw = await kv.get(TRUSTED_ROOTS_KEY);
    if (raw === null || raw === undefined || raw.trim() === '') return [];
    return sanitizeTrustedRoots(JSON.parse(raw));
  } catch {
    return [];
  }
}

export async function saveTrustedRoots(kv: TrustKv, list: readonly TrustedRoot[]): Promise<void> {
  await kv.set(TRUSTED_ROOTS_KEY, JSON.stringify(list));
}

/* --------------------------- 模块级闸（自动保存） --------------------------- */

/**
 * 当前会话是否受限。写在这里而不是 React state：自动保存的调度点在 `EditorPane`
 * （懒 chunk 深处），一路透传 prop 会把信任状态铺进每个消费方；而它本来就是
 * "这个窗口此刻的事实"，进程级单例与 `loadAutosavePref` 现读存储同款。
 */
let restrictedNow = false;

export function setWorkspaceTrustRestricted(restricted: boolean): void {
  restrictedNow = restricted;
}

export function workspaceTrustRestricted(): boolean {
  return restrictedNow;
}

/** 自动保存是否被信任闸挡住（受限 ⇒ 不自动写；手动保存不受影响） */
export function workspaceAutosaveBlocked(): boolean {
  return restrictedNow;
}

/** 受限横幅的文案（唯一落点；ProjectView 只摆字不拼句） */
export function trustBannerText(dir: string | null): string {
  const where = dir === null ? '这个文件夹' : `「${dir}」`;
  return `${where}是读回来的位置，编辑器没有载入它的项目插件，也不会自动保存。确认这是你自己的目录，再信任它。`;
}
