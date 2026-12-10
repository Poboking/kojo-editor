import type { PlatformBridge, ScopedStorage, StorageRawRead, StorageService } from '@kojo/plugin-api';
import { join } from '@kojo/plugin-api';
import { decodeWithProbe } from './encoding';
import { sharedYieldToMain as yieldToMain } from './compute';

/**
 * 存储域实现。
 *
 * 布局：`{appDataDir}/store/{scope}/{key}.json`
 * - 每个插件一个 scope（= 插件 id），禁止跨域读写；
 * - key 与 scope 均做硬校验（防路径穿越，见 DSH 教训："存储域名用下划线/安全字符"）；
 * - 全局域 `_global` 供内核通用持久化（最近项目、写权限批准记录）。
 */
/**
 * 后端读盘的**三态**结果（PERF-14，2026-10 性能批 PS-2）：
 * - `missing` ≠ `unreadable`：前者是"这份数据从没写过"（首启），消费方据此**不得删任何东西**；
 *   后者是盘上站着一份但读不动——旧的 `string | undefined` 把两者挤成一谈，读失败还额外
 *   白烧一趟 `exists`。合并成**一趟** `readFilesRaw`（三态本就在契约里，零新增）。
 * - `data` 是解码后的原文（未 JSON.parse——损坏与否要到解析层才可知，见 {@link StorageEntryState}）。
 *
 * 真源在 `@kojo/plugin-api`（`StorageRawRead`）：插件的 `text()` 与内核这层读的是同一种
 * 三态，两边各写一份形状迟早分叉；这里只留旧名，消费方零改动。
 */
export type StorageReadResult = StorageRawRead;

/**
 * `get` 一层的**显式第三态**（PS-2 修的真 bug）：旧实现把损坏 JSON 咽下成 `undefined`，
 * 下游"快照不可用 ⇒ 删除 + 重建"的 fail-closed 判据（`raw !== undefined`）被静默解除，
 * 坏文件永远躺在盘上反复占读盘时间。`entry` 把 corrupt 与 missing 分开呈报；
 * `get` 维持 `undefined`（对契约消费者零改动）。
 */
export type StorageEntryState<T = unknown> =
  | { state: 'missing' }
  | { state: 'corrupt'; detail: string }
  | { state: 'ok'; value: T };

export interface StorageBackend {
  read(scope: string, key: string): Promise<StorageReadResult>;
  /** 可选批量读：一趟 IPC 带回多个 scope/key 的原文（PERF-SNAPSHOT-BIN 热开批） */
  readBatch?(entries: readonly { scope: string; key: string }[]): Promise<Map<string, StorageReadResult>>;
  /**
   * 逐键独立的批量读（PERF-SNAPSHOT-BIN 阶段三）：`readBatch` 把所有 entry 的 decode
   * 串在同一条 Promise 链上，小键会被大键的 `yieldToMain + JSON.parse` 拖住。这里把
   * 每键的 Promise 单独交出去，让消费方一就绪就拿走自己的那份；一趟 IPC 仍然只付一次。
   */
  readBatchPromises?(
    entries: readonly { scope: string; key: string }[],
  ): Promise<Map<string, Promise<StorageReadResult>>>;
  write(scope: string, key: string, data: string): Promise<void>;
  remove(scope: string, key: string): Promise<void>;
  list(scope: string): Promise<string[]>;
}

/** 预取缓存的复合键（`scope/key`；scope 与 key 都已被 assertSafeSegment 限定，不含 `/`） */
export const storageEntryId = (scope: string, key: string): string => `${scope}/${key}`;

const SAFE_SEGMENT = /^[A-Za-z0-9_][A-Za-z0-9._-]{0,119}$/;

/**
 * 值得让一次路的载荷门槛（字节 / UTF-16 码元数）：1 MiB 以上才切。
 *
 * 让路不是免费的（一次跳转 ≈ 0.1–0.3ms，还会把一次读拆成两条任务），小载荷本来 <1ms。
 * 真语料里跨过这条线的只有索引快照（v11 约 18 MB）：切它买的是"解码 98ms / 解析 163ms
 * 不再与调用方的聚合、落盘、下游级联挤进同一条任务"（实测单帧 701ms → 247ms）。
 */
const YIELD_MIN_PAYLOAD_BYTES = 1 << 20;

export function assertSafeSegment(kind: 'scope' | 'key', value: string): void {
  if (!SAFE_SEGMENT.test(value) || value.includes('..')) {
    throw new Error(`Invalid storage ${kind}: '${value}' (allowed: [A-Za-z0-9_][A-Za-z0-9._-]{0,119}, no '..')`);
  }
}

/**
 * 把一趟读回来的三态原文变成 `entry()` 的显式三态。
 *
 * 抽成模块级函数是为了让**预取阶段**就能把 `yieldToMain + JSON.parse` 做掉（PERF-SNAPSHOT-BIN
 * 阶段三）：消费方 `entry()` 若还要自己解析，预取省下的只是 IPC，真正卡住热开的让路/解析
 * 仍压在调用方的关键路径上。真语料 lint 快照 1.7MB 的 `entry` 曾白等主线程 1219ms。
 */
async function decodeEntry<T = unknown>(
  scope: string,
  key: string,
  r: StorageReadResult,
  timings: { backendMs: number; phase: 'prefetch' | 'entry' },
): Promise<StorageEntryState<T>> {
  const id = storageEntryId(scope, key);
  if (r.kind === 'missing') return { state: 'missing' };
  if (r.kind === 'unreadable') {
    const msg = `[storage] unreadable ${id}（读失败 ≠ 不存在，按重建处理）`;
    console.warn(msg);
    throw new Error(msg);
  }
  try {
    const big = r.data.length >= YIELD_MIN_PAYLOAD_BYTES;
    const decodeAt = Date.now();
    if (big) await yieldToMain();
    const parseAt = Date.now();
    const value = JSON.parse(r.data) as T;
    if (big) {
      console.info(
        `[storage] ${id} ${timings.phase}: backend ${timings.backendMs}ms · ` +
          `yield ${parseAt - decodeAt}ms · parse ${Date.now() - parseAt}ms`,
      );
    }
    return { state: 'ok', value };
  } catch (e: unknown) {
    const detail = e instanceof Error ? e.message : String(e);
    console.warn(`[storage] corrupted JSON in ${id}: ${detail}`);
    return { state: 'corrupt', detail };
  }
}

/** 基于 PlatformBridge 的文件后端（Node 与 Tauri 通用） */
export class FileStorageBackend implements StorageBackend {
  private baseDirPromise: Promise<string> | null = null;

  constructor(private readonly bridge: PlatformBridge) {}

  private baseDir(): Promise<string> {
    if (!this.baseDirPromise) {
      this.baseDirPromise = this.bridge.appDataDir().then((d) => join(d, 'store'));
    }
    return this.baseDirPromise;
  }

  private async scopeDir(scope: string): Promise<string> {
    assertSafeSegment('scope', scope);
    return join(await this.baseDir(), scope);
  }

  /** 把一趟 readFilesRaw 的单条结果还原成三态 + 原文（read / readBatch 共用一条口径） */
  private async materialize(
    r: Awaited<ReturnType<PlatformBridge['readFilesRaw']>>[number] | undefined,
    label: string,
    ipcMs: number,
  ): Promise<StorageReadResult> {
    if (!r) {
      console.warn(`[storage] bridge returned no entry for ${label}`);
      return { kind: 'unreadable' };
    }
    if (r.status === 'not-found') return { kind: 'missing' };
    if (r.status !== 'ok') return { kind: 'unreadable' };
    // 大载荷先让路再解码：解码是纯 CPU，而这一拍是 IPC 响应的续体（见 YIELD_MIN_PAYLOAD_BYTES）。
    if (r.data.byteLength >= YIELD_MIN_PAYLOAD_BYTES) await yieldToMain();
    const yieldAt = Date.now();
    // 单源解码（W12 ENC-SRC）：判序/替换策略只有 DECODE_PROBE_POLICY 一份，
    // 与编辑器正文同源；实测 35 MB 快照解码 85ms，不在这里另开旁路。
    const text = decodeWithProbe(r.data).text;
    if (r.data.byteLength >= YIELD_MIN_PAYLOAD_BYTES) {
      console.info(
        `[storage] ${label} backend: ${r.data.byteLength} bytes · ipc ${ipcMs}ms · decode ${Date.now() - yieldAt}ms`,
      );
    }
    return { kind: 'ok', data: text };
  }

  async read(scope: string, key: string): Promise<StorageReadResult> {
    assertSafeSegment('key', key);
    const path = join(await this.scopeDir(scope), `${key}.json`);
    // PERF-14：一趟 `readFilesRaw` 顶替旧的 `exists` + `readFileBytes` 两趟 IPC
    // （级联一轮要付 ~7 次这样的读，每次两趟排队）。三态直接来自契约：
    // not-found = missing（首启语义，绝不等于"坏了"）；read-error = unreadable（出声、可区分）。
    const readAt = Date.now();
    const [r] = await this.bridge.readFilesRaw([path]);
    return this.materialize(r, storageEntryId(scope, key), Date.now() - readAt);
  }

  /** 批量键 → 路径；scope/key 校验仍逐条走，不因为批量而放宽 */
  private async batchPaths(entries: readonly { scope: string; key: string }[]): Promise<string[]> {
    const dirs = await Promise.all(entries.map((e) => this.scopeDir(e.scope)));
    return entries.map((e, i) => {
      assertSafeSegment('key', e.key);
      return join(dirs[i]!, `${e.key}.json`);
    });
  }

  /**
   * 热开批（PERF-SNAPSHOT-BIN）：多个插件的固定键快照**一趟** readFilesRaw 带回。
   *
   * 真语料实测三次独立读的 IPC 分别是 index 256ms / lint 802ms / condition 921ms
   * （解帧各 0–1ms，钱全在往返与排队上）；lint 只有 1.7 MB 却比 35 MB 的 index 慢 3 倍，
   * 说明这是**每趟固定开销**而不是带宽。固定键的两套在此并成一趟，且发起于 walk 期间，
   * 等索引要走完 1.3–1.9s 时它们早已在缓存里。
   */
  async readBatch(entries: readonly { scope: string; key: string }[]): Promise<Map<string, StorageReadResult>> {
    const promises = await this.readBatchPromises(entries);
    const out = new Map<string, StorageReadResult>();
    for (const [id, p] of promises) out.set(id, await p);
    return out;
  }

  /**
   * 与 {@link readBatch} 同一趟 IPC，但**不把小键绑在大键的 decode 后面**。
   * 真语料第二轮读数里 condition 的 get 已降到 242ms，lint 却还是 1099ms：批次要等
   * condition 的 13 MB `yieldToMain + JSON.parse` 全部做完才把整张 Map 交出来，1.7 MB
   * 的 lint 明明先解码完却跟着一起等。这里每键各自兑现，消费方谁就绪谁先拿。
   */
  async readBatchPromises(
    entries: readonly { scope: string; key: string }[],
  ): Promise<Map<string, Promise<StorageReadResult>>> {
    const out = new Map<string, Promise<StorageReadResult>>();
    if (entries.length === 0) return out;
    const paths = await this.batchPaths(entries);
    const readAt = Date.now();
    const reads = this.bridge.readFilesRaw(paths);
    for (let i = 0; i < entries.length; i++) {
      const id = storageEntryId(entries[i]!.scope, entries[i]!.key);
      out.set(
        id,
        reads.then(async (batch) => {
          // 每键共用这趟 IPC 的读数；decode 仍由 materialize 按载荷自己决定是否让路。
          const ipcMs = Date.now() - readAt;
          return this.materialize(batch[i], id, ipcMs);
        }),
      );
    }
    return out;
  }

  async write(scope: string, key: string, data: string): Promise<void> {
    assertSafeSegment('key', key);
    const dir = await this.scopeDir(scope);
    const path = join(dir, `${key}.json`);
    await this.bridge.ensureDir(dir);
    const bytes = await this.bridge.encode(data, 'utf-8');
    await this.bridge.writeFileBytes(path, bytes);
  }

  async remove(scope: string, key: string): Promise<void> {
    assertSafeSegment('key', key);
    const path = join(await this.scopeDir(scope), `${key}.json`);
    if (await this.bridge.exists(path)) await this.bridge.removeFile(path);
  }

  async list(scope: string): Promise<string[]> {
    const dir = await this.scopeDir(scope);
    const entries = await this.bridge.listDir(dir);
    return entries
      .filter((e) => !e.isDirectory && e.name.endsWith('.json'))
      .map((e) => e.name.slice(0, -'.json'.length));
  }
}

/**
 * 落盘屏障的读数（E·R6，2026-10-31）。
 *
 * 存的写是 fire-and-forget（索引快照 42.7M 码元 / 写窗口实测 0.7s 起），关窗与关项目两条
 * 路径原来都不等它：`void storage.set(...)` 之后进程一走，这一轮的快照就白算了。
 * 宿主可以在退出前拿这份读数说清楚"等到了没有"，而不是静默丢掉。
 */
export interface StorageFlushReport {
  /** flush 开始那一刻登记在册的在途写条数 */
  readonly pending: number;
  /** true = 全部落地；false = 超过上限仍在途（调用方据此决定放不放行） */
  readonly drained: boolean;
  /** 实际等了多久（毫秒） */
  readonly ms: number;
}

export class ScopedStorageImpl implements ScopedStorage {
  constructor(
    private readonly scope: string,
    private readonly backend: StorageBackend,
    /**
     * 在途写登记处（StorageServiceImpl）；单独构造（测试 / 独立域）时为 undefined，flush 无从等起。
     * `prefetchedEntries` 是热开批的一趟**解析后**读缓存：命中即不再付 IPC，也不再在消费方
     * 的关键路径上付 `yieldToMain + JSON.parse`（未实现者自动走旧路径）。
     */
    private readonly owner?: {
      track<T>(p: Promise<T>): Promise<T>;
      readonly prefetchedEntries?: Map<string, Promise<StorageEntryState<unknown>>>;
    },
  ) {}

  /**
   * 显式三态读（PS-2）：`missing`（首启，不许据此删任何东西）/ `corrupt`（盘上有内容但 JSON
   * 坏了——旧 `get` 把它咽成 undefined，下游 fail-closed 判死跟删被静默解除）/ `ok`。
   * 读失败（unreadable）：warn + 抛错——与旧桥接直接上抛的语义同形（"读不动"必须让调用方
   * 区别于"没有"）。`get` 是本方法对旧契约（`T | undefined`）的投影，行为逐字不变。
   */
  async entry<T = unknown>(key: string): Promise<StorageEntryState<T>> {
    assertSafeSegment('key', key);
    const readAt = Date.now();
    const cacheKey = storageEntryId(this.scope, key);
    const prefetched = this.owner?.prefetchedEntries?.get(cacheKey);
    if (prefetched !== undefined) {
      // 预取阶段已经把让路 + JSON.parse 做完了：这里只拿结果，不再压一条同步大解析在
      // 消费方的关键路径上（真语料 lint 曾在这里白等 1219ms）。
      return (await prefetched) as StorageEntryState<T>;
    }
    const r = await this.backend.read(this.scope, key);
    const backendAt = Date.now();
    return decodeEntry<T>(this.scope, key, r, { backendMs: backendAt - readAt, phase: 'entry' });
  }

  async get<T = unknown>(key: string): Promise<T | undefined> {
    const e = await this.entry<T>(key);
    return e.state === 'ok' ? e.value : undefined;
  }

  /**
   * **原文读（不解析）**——契约见 `@kojo/plugin-api` 的 `ScopedStorage.text`。
   *
   * 与 `entry` 的分工是"解析时机归谁"：`entry` 把 `JSON.parse` 塞进自己的续体，调用方
   * 对它落在哪一拍**没有任何决定权**；大载荷（索引快照 33 MB）的解析续体正好与别的 IPC
   * 回包抢主线程，于是被抢的那一段就被量成"自己慢"。`text` 只交原文，让调用方把解析
   * 安排在它愿意付的那一拍（SNAPSHOT-DECODE 批：安排在 `walk` 之后）。
   *
   * 刻意**不**读 `prefetchedEntries`：那张表里是对象化之后的三态，与原文不同形；拿它
   * 冒充原文只能靠重新序列化（比读盘还贵）。索引快照本就不在固定键预取名单里，不冲突。
   */
  async text(key: string): Promise<StorageRawRead> {
    assertSafeSegment('key', key);
    return this.backend.read(this.scope, key);
  }

  async set<T = unknown>(key: string, value: T): Promise<void> {
    assertSafeSegment('key', key);
    this.owner?.prefetchedEntries?.delete(storageEntryId(this.scope, key)); // 写入后旧预取即失效
    // 序列化**不在调用方的任务里做**：`JSON.stringify` 是同步的，写成
    // `backend.write(..., JSON.stringify(value))` 时它在 set() 被调用那一拍就烧完全部时间
    // （索引快照 18 MB ≈ 200ms，正好压在"索引收尾"那帧的尾巴上）。写盘本身就是异步的。
    // E·R6：整段登记进在途表——调用方仍旧可以不 await（语义不变），但宿主退出前能等齐。
    const work = (async (): Promise<void> => {
      await yieldToMain();
      await this.backend.write(this.scope, key, JSON.stringify(value));
    })();
    await (this.owner ? this.owner.track(work) : work);
  }

  async delete(key: string): Promise<void> {
    assertSafeSegment('key', key);
    this.owner?.prefetchedEntries?.delete(storageEntryId(this.scope, key));
    await this.backend.remove(this.scope, key);
  }

  async keys(): Promise<string[]> {
    return this.backend.list(this.scope);
  }
}

/** 全局域 scope 名（下划线前缀，与插件 id 视觉区分） */
export const GLOBAL_SCOPE = '_global';

export class StorageServiceImpl implements StorageService {
  /**
   * 在途写（E·R6）：`set` 一被调用就登记，settle（成功或失败）即摘除。
   *
   * 只记**当前**一批，不做历史：`flush` 的语义是"把我叫来之前已经发起的那批等完"，
   * 等的过程中新起的写不追（它们属于下一拍，追下去会变成"永远等不完"）。
   */
  private readonly inFlight = new Set<Promise<unknown>>();

  /**
   * 热开批预取的每键**解析后** Promise（PERF-SNAPSHOT-BIN 阶段三）。与 inFlight 分开：
   * 那是**写**的落地屏障，这是**读**的往返 + 解析合并；两者混在一张表里会让 flush 把读
   * 也算进去。命中后 `entry()` 直接拿三态，不再在消费方那条任务上 `yield + JSON.parse`。
   */
  readonly prefetchedEntries = new Map<string, Promise<StorageEntryState<unknown>>>();

  constructor(private readonly backend: StorageBackend) {}

  /** 把一趟读的原文接成解析后的三态，并登记进预取表（失败即摘掉，不留幽灵） */
  private rememberPrefetch(
    id: string,
    scope: string,
    key: string,
    raw: Promise<StorageReadResult>,
    startedAt: number,
  ): void {
    const parsed = raw.then((r) =>
      decodeEntry(scope, key, r, { backendMs: Date.now() - startedAt, phase: 'prefetch' }),
    );
    void parsed.catch(() => this.prefetchedEntries.delete(id));
    this.prefetchedEntries.set(id, parsed);
  }

  /**
   * 提前一趟读回并解析多个固定键。后端既没 `readBatchPromises` 也没 `readBatch` 时
   * **静默无效**（老后端行为逐字不变）；读失败不缓存：Promise reject 后即从表里摘掉，
   * 下一次 `entry()` 照旧走单读、照旧出声。
   */
  prefetch(entries: readonly { scope: string; key: string }[]): void {
    if (entries.length === 0) return;
    // 每轮 project.opened 都重取：固定键里可能躺着**上一个项目**的快照（插件自己会按
    // projectRoot/inputDigest fail-closed 判死），留着旧 Promise 只会把那次白读带进新会话。
    // 优先走逐键 Promise：一趟 IPC 不变，但小键不必等大键 decode 完才兑现。
    const startedAt = Date.now();
    if (this.backend.readBatchPromises !== undefined) {
      const batch = this.backend.readBatchPromises(entries);
      for (const e of entries) {
        const id = storageEntryId(e.scope, e.key);
        const one = batch.then(async (m) => {
          const pending = m.get(id);
          return pending === undefined ? ({ kind: 'missing' } as const) : await pending;
        });
        this.rememberPrefetch(id, e.scope, e.key, one, startedAt);
      }
      return;
    }
    if (this.backend.readBatch === undefined) return;
    const batch = this.backend.readBatch(entries);
    for (const e of entries) {
      const id = storageEntryId(e.scope, e.key);
      const one = batch.then((m) => m.get(id) ?? ({ kind: 'missing' } as const));
      this.rememberPrefetch(id, e.scope, e.key, one, startedAt);
    }
  }

  /** 返回窄类型：内核侧（与未来的契约扩展）可经 `entry()` 拿到显式三态；契约消费者不受影响 */
  scope(pluginId: string): ScopedStorageImpl {
    assertSafeSegment('scope', pluginId);
    return new ScopedStorageImpl(pluginId, this.backend, this);
  }

  global(): ScopedStorageImpl {
    return new ScopedStorageImpl(GLOBAL_SCOPE, this.backend, this);
  }

  /** 内部：登记一笔在途写。错误仍由调用方自己的 catch / await 接，这里只负责"知道它在飞" */
  track<T>(p: Promise<T>): Promise<T> {
    this.inFlight.add(p);
    const drop = (): void => {
      this.inFlight.delete(p);
    };
    // 两条分支都挂：写失败不该在登记表里留下幽灵，也不该把 rejection 变成 unhandled
    void p.then(drop, drop);
    return p;
  }

  /**
   * 等在途写落地，最多等 `timeoutMs`（默认 1.5s —— 写窗口实测 0.7s 起，留一倍余量）。
   *
   * 为什么要有上限：这条路径挂在**关窗**上，等不完也必须放行，否则"没写完"会变成
   * "关不掉"。超时不算异常：返回值里 `drained: false` 就是"没等到"，由调用方决定怎么说。
   */
  async flush(timeoutMs = 1500): Promise<StorageFlushReport> {
    const startedAt = Date.now();
    const batch = [...this.inFlight];
    if (batch.length === 0) return { pending: 0, drained: true, ms: 0 };
    let timer: ReturnType<typeof setTimeout> | null = null;
    const timeout = new Promise<'timeout'>((resolve) => {
      timer = setTimeout(() => resolve('timeout'), Math.max(0, timeoutMs));
    });
    const settled = Promise.allSettled(batch).then(() => 'settled' as const);
    const verdict = await Promise.race([settled, timeout]);
    if (timer !== null) clearTimeout(timer);
    return { pending: batch.length, drained: verdict === 'settled', ms: Date.now() - startedAt };
  }
}
