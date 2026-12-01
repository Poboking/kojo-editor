import type { UserSnippet } from './user-snippets';

/**
 * 片段设置页与「内核存储 / 编辑器补全提供方」之间的两条细桥（EDW-POLISH 片段设置页）。
 *
 * 为什么不把 kernel 一路透传进设置页：`SettingsPanel` 的 props 里没有内核（它只认识
 * 壳层事实），而片段的真源是全局存储域。这里收一枚**启动时注册**的 kv 与一枚
 * **提供方装好时注册**的热刷新回调——与 `autosave-pref` 现读存储同一条形态：
 * 模块级单例、两个注册口，消费方（设置页）不持内核。
 *
 * PS-10 铁律：本模块**只做引用搬运**，`user-snippets` 一律 `import type`。设置页点开时
 * 自己 `import()` 真身——桥若值引用存储实现，它会被 `App.tsx` 的静态边一路拽进开机图
 * （实测 +2 文件 / +16.7 KB）。
 */

let kv: unknown = null;
let refresh: ((list: readonly UserSnippet[]) => void) | null = null;

/** 启动时注册（App 在内核就绪后调一次；重复调用以后来者为准） */
export function registerSnippetKv(next: unknown): void {
  kv = next;
}

/** 取存储域句柄（调用方自己 `import()` 存储实现并构造 store） */
export function snippetKv<T>(): T | null {
  return kv as T | null;
}

/** 提供方装好后注册热刷新（`editor-global-providers` 调一次） */
export function registerSnippetRefresh(fn: ((list: readonly UserSnippet[]) => void) | null): void {
  refresh = fn;
}

/** 保存后的热刷新：补全提供方整表替换（失败不抛——补全下一帧还会再读一次盘） */
export function pushSnippets(list: readonly UserSnippet[]): void {
  refresh?.(list);
}
