// @vitest-environment happy-dom
/**
 * 标签栏键盘模型（`tabs-bar.tsx` 的 `onTabsKeyDown`）——AESTHETICS-1 §5.2 判据里点名的那份
 * `tabs-keyboard.test.ts`（2026-12-10 组长验收批补建；此前只有真壳口头取证，没有判据）。
 *
 * 钉的是「移动即激活 + 焦点跟随」这条 VSCode 口径的四件事：
 * ① roving tabindex：只有活动标签进 Tab 序（0），其余 -1；
 * ② ←/→ 环绕、Home/End 直达；
 * ③ **焦点在重渲后落到新激活那一枚**——真壳实测过的坑：旧实现用属性选择器拼路径，
 *    Windows 路径里的 `\` 是 CSS 非法转义 ⇒ `querySelector` 抛错、rAF 里静默吞掉 ⇒
 *    激活换了、焦点没动。这里用带反斜杠的路径当主用例，专门压那一格；
 * ④ 不受理的键（普通字母）一个都不许激活，也不许 preventDefault 之外的副作用。
 */
import { describe, expect, it, vi } from 'vitest';
import { act, createElement as h, useState } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { TabBar } from '../src/ui/tabs-bar';
import { WELCOME_TAB_PATH } from '../src/ui/virtual-tabs';

const WIN_FILE = 'D:\\DSH\\_geom-probe\\a.ERB';
const WIN_FILE_2 = 'D:\\DSH\\_geom-probe\\b.ERB';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

interface Mounted {
  readonly root: Root;
  readonly container: HTMLElement;
  readonly active: () => string | null;
  readonly calls: string[];
  /** 当前屏上那一枚活动标签的 `data-tab-path` */
  readonly domActive: () => string | null;
  readonly focused: () => string | null;
}

/** 真组件 + 受控激活（`onActivateTab` 改 state ⇒ 重渲，与 App 里同一条路） */
async function mount(initial: string | null, tabs: readonly string[]): Promise<Mounted> {
  const calls: string[] = [];
  let current = initial;
  const container = document.createElement('div');
  document.body.appendChild(container);
  const root = createRoot(container);

  function Host(): ReturnType<typeof h> {
    const [active, setActive] = useState<string | null>(initial);
    current = active;
    return h(TabBar, {
      openTabs: tabs,
      activeFile: active,
      dirtyPaths: new Set<string>(),
      pinnedPaths: new Set<string>(),
      onActivateTab: (p: string) => {
        calls.push(p);
        setActive(p);
      },
      onRequestCloseTab: () => {},
      onReorderTab: () => {},
      onTogglePin: () => {},
      onBatchCloseTab: () => {},
      onSaveAllClick: () => {},
      hasDirty: false,
    });
  }

  await act(async () => {
    root.render(h(Host));
  });

  const domActive = (): string | null =>
    container.querySelector<HTMLElement>('.editor-tab.active')?.dataset.tabPath ?? null;
  const focused = (): string | null =>
    (document.activeElement as HTMLElement | null)?.dataset?.tabPath ?? null;

  return { root, container, active: () => current, calls, domActive, focused };
}

/** 真 rAF 两拍（焦点在 rAF 里找回落，见实现注释） */
async function nextFrame(): Promise<void> {
  for (let i = 0; i < 2; i++) {
    await act(async () => {
      await new Promise<void>((resolve) => requestAnimationFrame(() => resolve()));
    });
  }
}

/** 在标签栏容器上发一次真 keydown（React 的合成事件由根监听接管） */
async function pressKey(m: Mounted, key: string): Promise<void> {
  const bar = m.container.querySelector<HTMLElement>('.editor-tabs');
  if (!bar) throw new Error('标签栏没挂上');
  await act(async () => {
    bar.dispatchEvent(new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true }));
  });
  await nextFrame();
}

describe('标签栏键盘模型：roving tabindex + 移动即激活 + 焦点跟随', () => {
  it('roving：只有活动标签 tabIndex=0，其余 -1（虚拟标签也一样）', async () => {
    const m = await mount(WELCOME_TAB_PATH, [WELCOME_TAB_PATH, WIN_FILE]);
    const ti = [...m.container.querySelectorAll<HTMLElement>('.editor-tab')].map((x) => x.tabIndex);
    expect(ti).toEqual([0, -1]);
    const m2 = await mount(WIN_FILE, [WELCOME_TAB_PATH, WIN_FILE]);
    const ti2 = [...m2.container.querySelectorAll<HTMLElement>('.editor-tab')].map((x) => x.tabIndex);
    expect(ti2).toEqual([-1, 0]);
    await act(async () => m.root.unmount());
    await act(async () => m2.root.unmount());
  });

  it('→ ：激活右邻，且焦点落到新激活那一枚（Windows 反斜杠路径不许把选择器拼坏）', async () => {
    const m = await mount(WELCOME_TAB_PATH, [WELCOME_TAB_PATH, WIN_FILE]);
    await pressKey(m, 'ArrowRight');
    expect(m.active()).toBe(WIN_FILE);
    expect(m.domActive()).toBe(WIN_FILE);
    expect(m.focused(), '焦点必须跟着走（旧实现在这里卡在欢迎标签上）').toBe(WIN_FILE);
    await act(async () => m.root.unmount());
  });

  it('→ 越界环绕回第一枚；← 从第一枚绕到末枚', async () => {
    const m = await mount(WIN_FILE, [WELCOME_TAB_PATH, WIN_FILE, WIN_FILE_2]);
    await pressKey(m, 'ArrowRight');
    expect(m.calls.at(-1)).toBe(WIN_FILE_2);
    await pressKey(m, 'ArrowRight');
    expect(m.calls.at(-1), '末枚再按 → 应绕回第一枚').toBe(WELCOME_TAB_PATH);
    await pressKey(m, 'ArrowLeft');
    expect(m.calls.at(-1), '第一枚按 ← 应绕到末枚').toBe(WIN_FILE_2);
    await act(async () => m.root.unmount());
  });

  it('Home / End 直达两端', async () => {
    const m = await mount(WIN_FILE, [WELCOME_TAB_PATH, WIN_FILE, WIN_FILE_2]);
    await pressKey(m, 'Home');
    expect(m.calls.at(-1)).toBe(WELCOME_TAB_PATH);
    await pressKey(m, 'End');
    expect(m.calls.at(-1)).toBe(WIN_FILE_2);
    await act(async () => m.root.unmount());
  });

  it('不受理的键：不激活、不 preventDefault（keydown 的 defaultPrevented 为 false）', async () => {
    const m = await mount(WIN_FILE, [WELCOME_TAB_PATH, WIN_FILE]);
    const bar = m.container.querySelector<HTMLElement>('.editor-tabs')!;
    let prevented = true;
    await act(async () => {
      const ev = new KeyboardEvent('keydown', { key: 'a', bubbles: true, cancelable: true });
      bar.dispatchEvent(ev);
      prevented = ev.defaultPrevented;
    });
    expect(m.calls).toEqual([]);
    expect(prevented).toBe(false);
    await act(async () => m.root.unmount());
  });

  it('方向键会 preventDefault（否则页面跟着滚）', async () => {
    const m = await mount(WIN_FILE, [WELCOME_TAB_PATH, WIN_FILE]);
    const bar = m.container.querySelector<HTMLElement>('.editor-tabs')!;
    let prevented = false;
    await act(async () => {
      const ev = new KeyboardEvent('keydown', { key: 'ArrowLeft', bubbles: true, cancelable: true });
      bar.dispatchEvent(ev);
      prevented = ev.defaultPrevented;
    });
    expect(prevented).toBe(true);
    await nextFrame();
    await act(async () => m.root.unmount());
  });

  it('空标签栏：任何键都不炸、不激活', async () => {
    const m = await mount(null, []);
    await pressKey(m, 'ArrowRight');
    await pressKey(m, 'End');
    expect(m.calls).toEqual([]);
    await act(async () => m.root.unmount());
  });

  /* ---- 激活与菜单（§5.2 ① 的 Enter / Space / Shift+F10，2026-12-10 组长补） ---- */

  /** 在某一行上发键（键盘焦点可能在非活动行上，与点过鼠标之后的情形同形） */
  async function pressOnRow(m: Mounted, path: string, key: string, shiftKey = false): Promise<boolean> {
    const row = [...m.container.querySelectorAll<HTMLElement>('.editor-tab')].find(
      (x) => x.dataset.tabPath === path,
    );
    if (!row) throw new Error(`行没上屏：${path}`);
    row.focus();
    let prevented = false;
    await act(async () => {
      const ev = new KeyboardEvent('keydown', { key, shiftKey, bubbles: true, cancelable: true });
      row.dispatchEvent(ev);
      prevented = ev.defaultPrevented;
    });
    await nextFrame();
    return prevented;
  }

  it('Enter：激活焦点所在那一枚（焦点在非活动行上时也要生效）', async () => {
    const m = await mount(WELCOME_TAB_PATH, [WELCOME_TAB_PATH, WIN_FILE]);
    const prevented = await pressOnRow(m, WIN_FILE, 'Enter');
    expect(m.active(), 'Enter 之后活动标签应换成被按的那一枚').toBe(WIN_FILE);
    expect(prevented, '认下的键必须 preventDefault').toBe(true);
    await act(async () => m.root.unmount());
  });

  it('Space：同样激活，并且拦下默认（否则整页跟着滚）', async () => {
    const m = await mount(WELCOME_TAB_PATH, [WELCOME_TAB_PATH, WIN_FILE]);
    const prevented = await pressOnRow(m, WIN_FILE, ' ');
    expect(m.active()).toBe(WIN_FILE);
    expect(prevented).toBe(true);
    await act(async () => m.root.unmount());
  });

  it('Enter 按在已经是活动的那一枚上：不发多余的激活（幂等）', async () => {
    const m = await mount(WIN_FILE, [WELCOME_TAB_PATH, WIN_FILE]);
    await pressOnRow(m, WIN_FILE, 'Enter');
    expect(m.calls, '自己激活自己不该再发一条').toEqual([]);
    await act(async () => m.root.unmount());
  });

  it('Shift+F10：在焦点那一行上发一枚真 contextmenu（复用壳层唯一路由，不另造菜单）', async () => {
    const m = await mount(WIN_FILE, [WELCOME_TAB_PATH, WIN_FILE]);
    const seen: Array<{ x: number; y: number; path: string | undefined; prevented: boolean }> = [];
    const row = [...m.container.querySelectorAll<HTMLElement>('.editor-tab')].find(
      (x) => x.dataset.tabPath === WIN_FILE,
    )!;
    const spy = (ev: Event): void => {
      const me = ev as MouseEvent;
      seen.push({ x: me.clientX, y: me.clientY, path: (ev.target as HTMLElement).dataset.tabPath, prevented: ev.defaultPrevented });
    };
    row.addEventListener('contextmenu', spy);
    await pressOnRow(m, WIN_FILE, 'F10', true);
    row.removeEventListener('contextmenu', spy);
    expect(seen.length, 'Shift+F10 必须发一枚 contextmenu').toBe(1);
    expect(seen[0]!.path).toBe(WIN_FILE);
    expect(m.calls, '开菜单不该顺手换激活').toEqual([]);
    await act(async () => m.root.unmount());
  });

  it('菜单键（ContextMenu）：与 Shift+F10 同一条路', async () => {
    const m = await mount(WIN_FILE, [WELCOME_TAB_PATH, WIN_FILE]);
    const seen: string[] = [];
    const row = [...m.container.querySelectorAll<HTMLElement>('.editor-tab')].find(
      (x) => x.dataset.tabPath === WIN_FILE,
    )!;
    const spy = (ev: Event): void => void seen.push((ev.target as HTMLElement).dataset.tabPath ?? '');
    row.addEventListener('contextmenu', spy);
    await pressOnRow(m, WIN_FILE, 'ContextMenu');
    row.removeEventListener('contextmenu', spy);
    expect(seen).toEqual([WIN_FILE]);
    await act(async () => m.root.unmount());
  });

  it('裸 F10（不带 Shift）不是菜单键：什么都没有发生', async () => {
    const m = await mount(WIN_FILE, [WELCOME_TAB_PATH, WIN_FILE]);
    const seen: string[] = [];
    const row = [...m.container.querySelectorAll<HTMLElement>('.editor-tab')].find(
      (x) => x.dataset.tabPath === WIN_FILE,
    )!;
    const spy = (): void => void seen.push('menu');
    row.addEventListener('contextmenu', spy);
    const prevented = await pressOnRow(m, WIN_FILE, 'F10');
    row.removeEventListener('contextmenu', spy);
    expect(seen).toEqual([]);
    expect(prevented).toBe(false);
    await act(async () => m.root.unmount());
  });

  it('无活动标签时 → 直接激活第一枚（i<0 那一格）', async () => {
    const m = await mount(null, [WELCOME_TAB_PATH, WIN_FILE]);
    await pressKey(m, 'ArrowRight');
    expect(m.active()).toBe(WELCOME_TAB_PATH);
    await act(async () => m.root.unmount());
  });

  it('无活动标签时 ← 落到末枚（i<0 的另一侧）', async () => {
    const m = await mount(null, [WELCOME_TAB_PATH, WIN_FILE]);
    await pressKey(m, 'ArrowLeft');
    expect(m.active()).toBe(WIN_FILE);
    await act(async () => m.root.unmount());
  });
});
