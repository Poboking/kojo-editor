// @vitest-environment happy-dom
/**
 * 资源管理器欢迎期空态的行为闸（node 可直接喂假数据，不启 Tauri）。
 *
 * 判据集中在三件"看得见的事实"：① 无标签时的克制空提示与打开文件入口；
 * ② 打开标签的 8 条截断 + 脏标记 + 关闭按钮；③ 最近项目 6 条截断与空数据整区退场。
 * 点击接线用 happy-dom 真挂载（renderToStaticMarkup 不跑事件）。
 */
import { act, type ReactElement } from 'react';
import { createRoot } from 'react-dom/client';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';
import {
  ExplorerEmpty,
  formatRecentTime,
  type ExplorerEmptyData,
  type ExplorerOpenTab,
  type ExplorerRecentEntry,
} from '../src/ui/explorer-empty';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const NOW = Date.UTC(2026, 11, 4, 12); // 2026-12-04 12:00 UTC（本地日历同一天）

const tab = (i: number, extra: Partial<ExplorerOpenTab> = {}): ExplorerOpenTab => ({
  path: `D:/work/kojo/chara${i}.erb`,
  name: `chara${i}.erb`,
  dir: 'kojo',
  dirty: false,
  active: false,
  ...extra,
});

const recentItem = (i: number, openedAt: number): ExplorerRecentEntry => ({
  key: `project-${i}`,
  name: `作品${i}`,
  path: `D:/work/作品${i}`,
  openedAt,
  onOpen: () => undefined,
});

const base = (over: Partial<ExplorerEmptyData> = {}): ExplorerEmptyData => ({
  openTabs: [],
  onActivateTab: () => undefined,
  onCloseTab: () => undefined,
  recent: [],
  now: NOW,
  ...over,
});

const render = (data: ExplorerEmptyData): string => renderToStaticMarkup(<ExplorerEmpty {...data} />);

async function mount(
  element: ReactElement,
): Promise<{ container: HTMLDivElement; unmount: () => Promise<void> }> {
  const container = document.createElement('div');
  document.body.appendChild(container);
  const root = createRoot(container);
  await act(async () => {
    root.render(element);
  });
  return {
    container,
    unmount: async () => {
      await act(async () => root.unmount());
      container.remove();
    },
  };
}

const click = async (target: Element | null): Promise<void> => {
  expect(target).not.toBeNull();
  await act(async () => {
    (target as HTMLElement).click();
  });
};

describe('ExplorerEmpty · 打开的编辑器', () => {
  it('无标签：一句克制提示 + 打开文件按钮（快捷键只取传入的既有事实）', () => {
    const html = render(base({ onOpenFile: () => undefined, openFileShortcut: 'Ctrl+O' }));
    expect(html).toContain('打开的编辑器');
    expect(html).toContain('还没有打开的文件');
    expect(html).toContain('打开文件…');
    expect(html).toContain('Ctrl+O');
    expect(html).not.toContain('最近项目');
  });

  it('标签行：文件名 + 灰色目录 + 脏标记 + 行尾关闭按钮；活动行带 2px 轨类名', () => {
    const html = render(
      base({ openTabs: [tab(1, { dirty: true }), tab(2, { dir: '', active: true })] }),
    );
    expect(html).toContain('chara1.erb');
    expect(html).toContain('kojo');
    expect(html).toContain('ex-dirty');
    expect(html).toContain('aria-label="关闭 chara1.erb"');
    expect(html).toContain('ex-row active');
  });

  it('超过 8 条只列 8 条，行下如实说「还有 N 个」', () => {
    const html = render(base({ openTabs: Array.from({ length: 10 }, (_, i) => tab(i)) }));
    for (let i = 0; i < 8; i++) expect(html).toContain(`chara${i}.erb`);
    expect(html).not.toContain('chara8.erb');
    expect(html).toContain('还有 2 个');
  });
});

describe('ExplorerEmpty · 未打开文件夹与最近项目', () => {
  it('主按钮「打开文件夹」与次按钮「打开文件…」「克隆仓库…」都在，且缺省回调时不画', () => {
    const full = render(
      base({
        onOpenFolder: () => undefined,
        onOpenFile: () => undefined,
        onCloneRepository: async () => undefined,
      }),
    );
    expect(full).toContain('未打开文件夹');
    expect(full).toContain('打开文件夹');
    expect(full).toContain('克隆仓库…');
    expect(full).toContain('只读目录可在打开后授权写入');

    const bare = render(base());
    expect(bare).not.toContain('ex-btn primary');
    expect(bare).not.toContain('克隆仓库…');
  });

  it('最近项目最多 6 条（名称 + 路径 + 最近时间），空数据时整个分区不渲染', () => {
    const recent = Array.from({ length: 8 }, (_, i) => recentItem(i, NOW - i * 86_400_000));
    const html = render(base({ recent }));
    expect(html).toContain('最近项目');
    expect(html.match(/class="ex-recent"/g) ?? []).toHaveLength(6);
    expect(html).toContain('作品0');
    expect(html).toContain('D:/work/作品0');
    expect(html).not.toContain('作品6');
    expect(html).not.toContain('作品7');
    expect(render(base())).not.toContain('最近项目');
  });

  it('最近时间口径：今天 / 昨天 / N 天 / N 周 / N 个月 / 跨年日期', () => {
    const day = 86_400_000;
    expect(formatRecentTime(NOW - 3600_000, NOW)).toBe('今天');
    expect(formatRecentTime(NOW - day, NOW)).toBe('昨天');
    expect(formatRecentTime(NOW - 3 * day, NOW)).toBe('3 天前');
    expect(formatRecentTime(NOW - 16 * day, NOW)).toBe('2 周前');
    expect(formatRecentTime(NOW - 70 * day, NOW)).toBe('2 个月前');
    expect(formatRecentTime(Date.UTC(2024, 0, 15, 12), NOW)).toBe('2024-01-15');
  });
});

describe('ExplorerEmpty · 点击接线（真挂载）', () => {
  it('点标签激活 / 点行尾关闭 / 打开最近项目，全部落到传入回调', async () => {
    const onActivateTab = vi.fn();
    const onCloseTab = vi.fn();
    const onOpen = vi.fn();
    const recent = [{ ...recentItem(0, NOW), onOpen }];
    const view = await mount(
      <ExplorerEmpty
        {...base({ openTabs: [tab(0)], onActivateTab, onCloseTab, recent })}
      />,
    );
    try {
      await click(view.container.querySelector('.ex-row-main'));
      expect(onActivateTab).toHaveBeenCalledWith('D:/work/kojo/chara0.erb');
      await click(view.container.querySelector('.ex-row-close'));
      expect(onCloseTab).toHaveBeenCalledWith('D:/work/kojo/chara0.erb');
      await click(view.container.querySelector('.ex-recent'));
      expect(onOpen).toHaveBeenCalledTimes(1);
    } finally {
      await view.unmount();
    }
  });

  it('打开文件夹 / 打开文件两枚按钮接到回调；克隆按钮展开地址行', async () => {
    const onOpenFolder = vi.fn();
    const onOpenFile = vi.fn();
    const view = await mount(
      <ExplorerEmpty
        {...base({
          onOpenFolder,
          onOpenFile,
          onCloneRepository: async () => undefined,
        })}
      />,
    );
    try {
      await click(view.container.querySelector('.ex-btn.primary'));
      expect(onOpenFolder).toHaveBeenCalledTimes(1);
      await click(view.container.querySelector('.ex-quiet .ex-btn'));
      expect(onOpenFile).toHaveBeenCalledTimes(1);

      const cloneButton = [...view.container.querySelectorAll('button')].find((b) =>
        b.textContent?.includes('克隆仓库…'),
      );
      await click(cloneButton ?? null);
      expect(view.container.querySelector('.ex-clone input')).not.toBeNull();
    } finally {
      await view.unmount();
    }
  });
});
