/**
 * 命令行 / 第二实例的「打开这个路径」接线（EDW-OS-GIT，2026-12-01）。
 *
 * 宿主两腿只递路径（冷启动 `cli_take_open_paths`、热转发 `kojo://open-paths`），
 * **怎么开**由这里判，且只有三种结论：目录 → 会话（游戏项目优先，认不出就普通文件夹）；
 * 文件 → 父目录会话 + 待开文件；扩展名不认 → 如实说一句（绝不静默吞掉）。
 *
 * 本模块只被 App 的 effect **动态 import**（开机图闸）：命令行打开是低频路径，
 * 不拿它的字节去挤首屏预算。
 */

import { isTauri, invoke } from '../bridge/invoke';

/** 与 Rust `cli_open::CLI_OPEN_EVENT` 逐字同名 */
export const CLI_OPEN_EVENT = 'kojo://open-paths';

export type CliTarget =
  | { readonly kind: 'dir'; readonly path: string }
  | { readonly kind: 'file'; readonly path: string }
  | { readonly kind: 'skip'; readonly path: string; readonly reason: string };

function extensionOf(path: string): string {
  const name = path.slice(Math.max(path.lastIndexOf('/'), path.lastIndexOf('\\')) + 1);
  const dot = name.lastIndexOf('.');
  return dot <= 0 ? '' : name.slice(dot).toLowerCase();
}

/** 路径 → 打开计划（纯函数；`openable` 取 `openableExtensions()`，与拖放同一份清单） */
export function planCliTarget(path: string, isDirectory: boolean, openable: readonly string[]): CliTarget {
  if (isDirectory) return { kind: 'dir', path };
  const ext = extensionOf(path);
  if (ext !== '' && openable.includes(ext)) return { kind: 'file', path };
  return { kind: 'skip', path, reason: '这个扩展名编辑器认不出，没有打开' };
}

/** 领走冷启动积压（非 Tauri 壳恒空：浏览器开发环境没有命令行入口） */
export async function takePendingCliPaths(): Promise<string[]> {
  if (!isTauri()) return [];
  try {
    const paths = await invoke<string[]>('cli_take_open_paths');
    return Array.isArray(paths) ? paths.filter((p) => typeof p === 'string' && p !== '') : [];
  } catch {
    return [];
  }
}

/** 订阅第二实例转发（返回取消函数；非 Tauri 壳静默返回空取消） */
export async function subscribeCliOpen(handler: (paths: string[]) => void): Promise<() => void> {
  if (!isTauri()) return () => {};
  const { listen } = await import('@tauri-apps/api/event');
  const un = await listen<string[]>(CLI_OPEN_EVENT, (e) => {
    const payload = e.payload;
    if (Array.isArray(payload)) handler(payload.filter((p) => typeof p === 'string' && p !== ''));
  });
  return () => un();
}

/** 打开一条路径所需的宿主能力（App 递进来；本模块不自己摸 kernel） */
export interface CliOpenDeps {
  readonly stat: (path: string) => Promise<{ readonly isDirectory: boolean } | null>;
  readonly openDir: (path: string) => Promise<unknown>;
  readonly openFile: (path: string) => Promise<unknown>;
  readonly report: (notice: { readonly kind: 'info' | 'error'; readonly message: string }) => void;
}

/** 逐条落地：找不到 / 认不出都出声（铁律 4），一条失败不挡下一条 */
export async function openCliPaths(paths: readonly string[], deps: CliOpenDeps): Promise<void> {
  if (paths.length === 0) return;
  const drop = await import('./drag-drop');
  const openable = drop.openableExtensions();
  for (const path of paths) {
    const stat = await deps.stat(path);
    if (stat === null) {
      deps.report({ kind: 'error', message: `找不到「${path}」，没法打开。` });
      continue;
    }
    const target = planCliTarget(path, stat.isDirectory, openable);
    if (target.kind === 'dir') await deps.openDir(target.path);
    else if (target.kind === 'file') await deps.openFile(target.path);
    else deps.report({ kind: 'info', message: target.reason });
  }
}

/** 冷启动积压 + 热转发一次接好（App 只递一次 deps；返回取消函数） */
export async function wireCliOpen(deps: CliOpenDeps): Promise<() => void> {
  const run = (paths: string[]): void => {
    void openCliPaths(paths, deps);
  };
  const pending = await takePendingCliPaths();
  if (pending.length > 0) run(pending);
  return subscribeCliOpen(run);
}
