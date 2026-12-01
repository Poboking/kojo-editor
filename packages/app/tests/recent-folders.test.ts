// @vitest-environment happy-dom
/**
 * 「最近打开的普通文件夹」三件套（EDW-WS-MODEL 第一格）：
 * ① 持久层纯函数（清洗 / upsert / 摘除 / 逐条等值 / 末段目录名 / 读回）；
 * ② 欢迎页小区的渲染（列表 / 失效标记 / 点击回调参数 / 未接线时不渲染）。
 *
 * 为什么单开一个文件：作品表那套（`recent-workspace-projects.test.ts`）钉的是
 * 「workspace.json 探测 + projectId 主键」，本表的主键是 `pathKey(dir)`、行内没有清单概念，
 * 混在一起写会让两条口径互相稀释。
 */
import { describe, expect, it, beforeEach, afterEach } from 'vitest';
import { act, createElement as h } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import type { FileStat, RecentProject } from '@kojo/plugin-api';
import {
  RECENT_FOLDERS_LIMIT,
  folderNameOf,
  loadRecentFolders,
  removeRecentFolder,
  sameRecentFolders,
  sanitizeRecentFolders,
  saveRecentFolders,
  upsertRecentFolder,
  type RecentFolder,
} from '../src/ui/recent-workspace-projects';
import { WelcomeView } from '../src/ui/WelcomeView';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const fold = (dir: string, openedAt = 1000): RecentFolder => ({ dir, name: folderNameOf(dir), openedAt });

describe('folderNameOf：末段目录名（两种分隔符 / 尾分隔符 / 根）', () => {
  it('Windows 与 POSIX 两种写法取同一段', () => {
    expect(folderNameOf('C:\\a\\b')).toBe('b');
    expect(folderNameOf('/a/b')).toBe('b');
  });

  it('尾部分隔符不影响（`C:\\a\\b\\` ⇒ b）', () => {
    expect(folderNameOf('C:\\a\\b\\')).toBe('b');
    expect(folderNameOf('/a/b//')).toBe('b');
  });

  it('根目录没有末段 ⇒ 盘根取 `C:`、POSIX 根取 `/`（绝不返回空串）', () => {
    expect(folderNameOf('C:\\')).toBe('C:');
    expect(folderNameOf('/')).toBe('/');
  });
});

describe('sanitizeRecentFolders：损坏容忍与去重截断', () => {
  it('非数组 / 缺字段 / 时间戳不合法一律丢弃（绝不抛）', () => {
    expect(sanitizeRecentFolders(null)).toEqual([]);
    expect(sanitizeRecentFolders('x')).toEqual([]);
    expect(
      sanitizeRecentFolders([
        { dir: 'C:\\a', name: 'a', openedAt: 1 },
        { dir: '', name: 'x', openedAt: 2 },
        { dir: 'C:\\b', name: '', openedAt: 3 },
        { dir: 'C:\\c', name: 'c', openedAt: Number.NaN },
        { dir: 'C:\\d', name: 'd' },
      ]),
    ).toEqual([{ dir: 'C:\\a', name: 'a', openedAt: 1 }]);
  });

  it('按 openedAt 降序、按 pathKey 去重（大小写 / 分隔符等价）、截到上限', () => {
    const raw = [
      ...Array.from({ length: RECENT_FOLDERS_LIMIT + 3 }, (_, i) => ({
        dir: `C:\\f${i}`,
        name: `f${i}`,
        openedAt: i,
      })),
      { dir: 'c:/F9', name: 'dup', openedAt: 99 },
    ];
    const out = sanitizeRecentFolders(raw);
    expect(out).toHaveLength(RECENT_FOLDERS_LIMIT);
    expect(out[0]!.dir).toBe('c:/F9'); // 同一目录里时间戳最大的那条胜
    expect(out.filter((r) => folderNameOf(r.dir).toLowerCase() === 'f9')).toHaveLength(1);
    for (let i = 1; i < out.length; i++) {
      expect(out[i - 1]!.openedAt).toBeGreaterThanOrEqual(out[i]!.openedAt);
    }
  });
});

describe('upsertRecentFolder / removeRecentFolder / sameRecentFolders', () => {
  it('同目录提前到队首并刷新名字与时间戳，不产生重复行', () => {
    const list = [fold('C:\\a', 300), fold('C:\\b', 200), fold('C:\\c', 100)];
    const next = upsertRecentFolder(list, { dir: 'C:\\b', name: '改名了', now: 400 });
    expect(next.map((r) => r.dir)).toEqual(['C:\\b', 'C:\\a', 'C:\\c']);
    expect(next[0]).toEqual({ dir: 'C:\\b', name: '改名了', openedAt: 400 });
    expect(list[1]!.name).toBe('b'); // 入参不被改
  });

  it('大小写 / 分隔符不同的同一目录也折成一条', () => {
    const next = upsertRecentFolder([fold('C:\\Work\\X', 100)], { dir: 'c:/work/x', name: 'X', now: 200 });
    expect(next).toHaveLength(1);
    expect(next[0]!.dir).toBe('c:/work/x');
  });

  it('超出上限时淘汰队尾（最旧）', () => {
    let list: RecentFolder[] = [];
    for (let i = 0; i < RECENT_FOLDERS_LIMIT + 2; i++) {
      list = upsertRecentFolder(list, { dir: `C:\\f${i}`, name: `f${i}`, now: i });
    }
    expect(list).toHaveLength(RECENT_FOLDERS_LIMIT);
    expect(list[0]!.dir).toBe(`C:\\f${RECENT_FOLDERS_LIMIT + 1}`);
  });

  it('摘除按 pathKey 命中；未命中回同内容新数组', () => {
    const list = [fold('C:\\a', 300), fold('C:\\b', 200)];
    expect(removeRecentFolder(list, 'c:/A').map((r) => r.dir)).toEqual(['C:\\b']);
    expect(removeRecentFolder(list, 'C:\\zzz')).toEqual(list);
  });

  it('逐条等值：名字或时间戳变即不等（落盘判据）', () => {
    expect(sameRecentFolders([fold('C:\\a', 1)], [fold('C:\\a', 1)])).toBe(true);
    expect(sameRecentFolders([fold('C:\\a', 1)], [fold('C:\\a', 2)])).toBe(false);
    expect(sameRecentFolders([fold('C:\\a', 1)], [{ dir: 'C:\\a', name: '别的名字', openedAt: 1 }])).toBe(false);
    expect(sameRecentFolders([fold('C:\\a', 1)], [])).toBe(false);
  });
});

describe('loadRecentFolders / saveRecentFolders：KV 往返', () => {
  it('写入后可逐条读回；盘上是坏形状时回空列表', async () => {
    const store = new Map<string, unknown>();
    const kv = {
      get: async <T,>(k: string) => store.get(k) as T | undefined,
      set: async (k: string, v: unknown) => void store.set(k, v),
    };
    await saveRecentFolders(kv, [fold('C:\\a', 5), fold('C:\\b', 4)]);
    expect((await loadRecentFolders(kv)).map((r) => r.dir)).toEqual(['C:\\a', 'C:\\b']);
    store.set('recent-folders-v1', { nope: true });
    expect(await loadRecentFolders(kv)).toEqual([]);
  });
});

describe('WelcomeView · 最近文件夹区（渲染）', () => {
  let container: HTMLElement;
  let root: Root | null = null;

  const baseProps = {
    phase: 'welcome' as const,
    error: null,
    recent: [] as RecentProject[],
    tauri: true,
    kernelReady: true,
    onOpenDirectory: () => {},
    onOpenRecent: () => {},
    onRemoveRecent: () => {},
    onClearRecent: () => {},
    recentFiles: [] as readonly never[],
    onOpenRecentFile: () => {},
    statPath: (): Promise<FileStat | null> => Promise.resolve({} as FileStat),
    resumeRoot: null,
    onResumeSession: () => {},
    crashRecovery: null,
    onRecoverCrash: () => {},
    onDiscardCrash: () => {},
    onOpenTutorial: () => {},
  };

  beforeEach(() => {
    container = document.createElement('div');
    document.body.appendChild(container);
  });

  afterEach(async () => {
    await act(async () => {
      root?.unmount();
    });
    root = null;
    container.remove();
  });

  async function mount(props: Record<string, unknown> = {}): Promise<void> {
    root = createRoot(container);
    await act(async () => {
      root!.render(h(WelcomeView, { ...baseProps, ...props } as never));
    });
    await act(async () => {}); // 探测落定
  }

  it('未接线时不渲染该区（additive：旧渲染方不传也不炸）', async () => {
    await mount();
    expect(container.querySelector('.welcome-folders')).toBeNull();
  });

  it('列表：逐条一行、路径逐字、点击与移除把 dir 原样交回宿主', async () => {
    const opened: string[] = [];
    const removed: string[] = [];
    await mount({
      recentFolders: [fold('C:\\Work\\a', 200), fold('C:\\Work\\b', 100)],
      onOpenRecentFolder: (dir: string) => opened.push(dir),
      onRemoveRecentFolder: (dir: string) => removed.push(dir),
    });
    const rows = container.querySelectorAll('.welcome-folders .welcome-recent-row');
    expect(rows).toHaveLength(2);
    expect(rows[0]!.querySelector('.welcome-recent-path')?.textContent).toBe('C:\\Work\\a');
    expect(rows[0]!.querySelector('.welcome-recent-badge')).toBeNull(); // 探测得 FileStat ⇒ 不标失效

    await act(async () => {
      (rows[1]!.querySelector('.welcome-recent-open') as HTMLButtonElement).click();
    });
    await act(async () => {
      (rows[0]!.querySelector('.welcome-recent-remove') as HTMLButtonElement).click();
    });
    expect(opened).toEqual(['C:\\Work\\b']);
    expect(removed).toEqual(['C:\\Work\\a']);
  });

  it('目录不在（stat 回 null）⇒ 灰标「所在文件夹已不在」且开不了，仍可移除', async () => {
    await mount({
      statPath: () => Promise.resolve(null),
      recentFolders: [fold('C:\\Gone', 10)],
      onOpenRecentFolder: () => {},
      onRemoveRecentFolder: () => {},
    });
    const row = container.querySelector('.welcome-folders .welcome-recent-row')!;
    expect(row.className).toContain('is-missing');
    expect(row.querySelector('.welcome-recent-badge')?.textContent).toBe('所在文件夹已不在');
    expect((row.querySelector('.welcome-recent-open') as HTMLButtonElement).disabled).toBe(true);
    expect((row.querySelector('.welcome-recent-remove') as HTMLButtonElement).disabled).toBe(false);
  });

  it('展示上限 4 条（标题数字与看得到的行同一份）', async () => {
    await mount({
      recentFolders: [fold('C:\\1', 9), fold('C:\\2', 8), fold('C:\\3', 7), fold('C:\\4', 6), fold('C:\\5', 5)],
      onOpenRecentFolder: () => {},
      onRemoveRecentFolder: () => {},
    });
    expect(container.querySelectorAll('.welcome-folders .welcome-recent-row')).toHaveLength(4);
    expect(container.querySelector('.welcome-folders .welcome-section-count')?.textContent).toBe('4');
  });
});
