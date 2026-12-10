/**
 * 存储域：每个插件一个命名空间，禁止跨域读写。
 * 对应 DSH 的 `{userData}/store/{plugin_id}/` 约定（persona_mode:personas 同源设计）。
 */
/**
 * 「原文读」的三态（SNAPSHOT-DECODE 批，2026-12-10）：
 * - `missing` ≠ `unreadable`：前者是"从没写过"（首启），后者是"盘上有却读不动"——
 *   两者挤成一谈的历史教训见内核 `StorageEntryState` 注；
 * - `data` 是**未解析**的原文：解析时机归调用方（`text` 存在的理由就是这一条）。
 */
export type StorageRawRead =
  | { kind: 'missing' }
  | { kind: 'unreadable' }
  | { kind: 'ok'; readonly data: string };

export interface ScopedStorage {
  get<T = unknown>(key: string): Promise<T | undefined>;
  set<T = unknown>(key: string, value: T): Promise<void>;
  delete(key: string): Promise<void>;
  keys(): Promise<string[]>;
  /**
   * **原文读（不解析）**——给"大载荷 + 自己知道该什么时候解析"的调用方。
   *
   * 为什么要有第二读法：`get` 把 `JSON.parse` 放进自己的 promise 续体里，调用方**没有
   * 任何办法**决定那个同步大解析落在哪一拍。索引快照就是被这一条坑的：33 MB 原文的
   * 解析续体与索引 `walk` 的 IPC 回包抢同一根主线程，`walk` 段因此被量成 1.3–1.6 s
   * （而同一命令空闲态只要 0.2 s）。有了 `text`，取盘可以照旧与 walk 并行、解析挪到
   * walk 之后，两件事各自付自己的钱。
   *
   * 契约纪律：
   * - **不解析、不缓存**（预取表里是解析后的三态，与原文不同形，不互相顶替）；
   * - **可选方法**：缺席（旧实现 / 测试替身）⇒ 调用方退回 `get`，行为与改前逐字一致；
   * - 三态语义与 `get` 同源（missing 不得据此删除任何东西）。
   */
  text?(key: string): Promise<StorageRawRead>;
}

export interface StorageService {
  /** 取某插件的域（插件只能通过 ctx.storage 拿到自己的域；此方法供内核与调试面板使用） */
  scope(pluginId: string): ScopedStorage;
  /** 内核预留的全局域（不绑定具体插件；用于最近项目等通用持久化） */
  global(): ScopedStorage;
}
