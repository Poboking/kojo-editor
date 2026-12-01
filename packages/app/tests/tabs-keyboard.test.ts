// @vitest-environment happy-dom
/**
 * L2 批次 0 · 标签栏键盘契约（红用例：先写契约，批次 1 实现后转绿）。
 *
 * 依据：docs/AESTHETICS-PLAN.md §3.4（焦点与 roving tabindex）、§5.2（L2 卡①）。
 * 本文件**只钉契约**，不碰产品代码；实现落在批次 1 的 `tabs-bar.tsx` / `tab-row.tsx`。
 *
 * 契约（批次 1 必须逐条满足）：
 *  1. roving tabindex：活动（aria-selected=true）标签 `tabindex="0"`，其余 `-1`；SSR 与挂载后一致。
 *  2. ←/→（↑/↓ 等价）在标签间移动焦点并**环绕**（末→首、首→末）；移动后焦点标签成为唯一 `0`。
 *  3. Home / End 到首 / 末枚。
 *  4. Enter / Space 激活当前聚焦标签（`onActivateTab`）；Space 阻止默认滚动。
 *  5. Shift+F10 在聚焦标签上打开既有「标签页菜单」（context-menu-host 根宿主，
 *     ariaLabel=`标签页菜单`），菜单动作锚定该标签路径（选中「关闭」= 关该标签）。
 *  6. 单标签不崩（方向键环绕到自身）；空组（0 枚）不崩，tablist 仍在。
 *  7. 多组同屏：键盘事件只作用于事件所在组（groupId 隔离）；groupId 变化后 tabindex 归属重算。
 *  8. `prefers-reduced-motion` / `:root[data-motion=reduced]` 下键盘路径与默认完全一致
 *     （键盘可达性不依赖动效；动效降级只影响视觉过渡）。
 *
 * 口径备注：方向键只移动 roving 焦点（§3.4「方向键移动焦点、Enter/Space 激活」），
 * **不要求**方向键即时激活；激活统一走 Enter/Space。若批次 1 改采 VSCode「方向键跟随激活」，
 * 必须同步修改本文件断言，不得让行为与测试静默漂移。
 */
import { afterEach, beforeEach, describe, expect, it, vi, type Mock } from 'vitest';
import { act, createElement as h } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { createRoot, type Root } from 'react-dom/client';
import { TabBar, type TabBarProps } from '../src/ui/tabs-bar';
import { closeContextMenu, getContextMenuState } from '../src/ui/context-menu-host';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const TABS = ['C:/koa/p.ERB', 'C:/koa/q.ERB', 'C:/koa/r.ERB'];
const EMPTY_SET: ReadonlySet<string> = new Set();

function baseProps(overrides: Partial<TabBarProps> = {}): TabBarProps {
  return {
    openTabs: TABS,
    activeFile: 'C:/koa/q.ERB' as string | null,
    dirtyPaths: EMPTY_SET,
    pinnedPaths: EMPTY_SET,
    onActivateTab: vi.fn(),
    onRequestCloseTab: vi.fn(),
    onReorderTab: vi.fn(),
    onTogglePin: vi.fn(),
    onBatchCloseTab: vi.fn(),
    onSaveAllClick: vi.fn(),
    hasDirty: false,
    ...overrides,
  };
}

const renderSSR = (props: Partial<TabBarProps> = {}): string =>
  renderToStaticMarkup(h(TabBar, baseProps(props)));

/* ---------------------------------- SSR 形状锁 ---------------------------------- */

describe('TabBar 键盘契约 · SSR roving tabindex', () => {
  it('活动标签 tabindex="0"，其余 tabindex="-1"（roving 初态，3 枚样本）', () => {
    const html = renderSSR();
    expect(html.match(/tabindex="0"/g)).toHaveLength(1);
    expect(html.match(/tabindex="-1"/g)).toHaveLength(2);
  });

  it('tablist 容器 role="tablist" 且 groupId 透传到 data-group-id', () => {
    const html = renderSSR({ groupId: 'g-l2' });
    expect(html).toContain('role="tablist"');
    expect(html).toContain('data-group-id="g-l2"');
  });

  it('空组（0 枚标签）不崩：tablist 仍在、零 role=tab', () => {
    const html = renderSSR({ openTabs: [], activeFile: null });
    expect(html).toContain('role="tablist"');
    expect(html.match(/role="tab"/g)).toBeNull();
  });

  it('单标签时唯一 tabindex="0"，不出现 -1', () => {
    const html = renderSSR({ openTabs: ['C:/koa/solo.ERB'], activeFile: 'C:/koa/solo.ERB' });
    expect(html.match(/tabindex="0"/g)).toHaveLength(1);
    expect(html).not.toContain('tabindex="-1"');
  });
});

/* --------------------------------- happy-dom 行为面 --------------------------------- */

let container: HTMLElement;
let root: Root | null;

beforeEach(() => {
  container = document.createElement('div');
  document.body.appendChild(container);
  root = null;
});

afterEach(async () => {
  if (root) {
    await act(async () => {
      root?.unmount();
    });
  }
  container.remove();
  closeContextMenu();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

interface MountedBar {
  bar: HTMLElement;
  tabs: () => HTMLElement[];
  activate: Mock;
  close: Mock;
  rerender: (overrides?: Partial<TabBarProps>) => Promise<void>;
}

async function mount(overrides: Partial<TabBarProps> = {}): Promise<MountedBar> {
  const activate = vi.fn();
  const close = vi.fn();
  const merged: TabBarProps = {
    ...baseProps(),
    ...overrides,
    onActivateTab: activate,
    onRequestCloseTab: close,
  };
  root = createRoot(container);
  await act(async () => {
    root!.render(h(TabBar, merged));
  });
  const bar = container.querySelector('.editor-tabs') as HTMLElement;
  const tabs = (): HTMLElement[] => [...container.querySelectorAll<HTMLElement>('[role="tab"]')];
  const rerender = async (next: Partial<TabBarProps> = {}): Promise<void> => {
    Object.assign(merged, next);
    await act(async () => {
      root!.render(h(TabBar, merged));
    });
  };
  return { bar, tabs, activate, close, rerender };
}

async function press(el: HTMLElement, key: string, init: Partial<KeyboardEventInit> = {}): Promise<void> {
  await act(async () => {
    el.dispatchEvent(new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true, ...init }));
  });
}

describe('TabBar 键盘契约 · roving tabindex 挂载态', () => {
  it('挂载后活动项唯一 tabindex=0，其余 -1', async () => {
    const m = await mount();
    const tabs = m.tabs();
    expect(tabs).toHaveLength(3);
    expect(tabs[1].getAttribute('tabindex')).toBe('0');
    expect(tabs[0].getAttribute('tabindex')).toBe('-1');
    expect(tabs[2].getAttribute('tabindex')).toBe('-1');
  });

  it('切换 activeFile 重渲染：tabindex=0 跟随新活动项，旧活动项回 -1', async () => {
    const m = await mount();
    await m.rerender({ activeFile: 'C:/koa/p.ERB' });
    const tabs = m.tabs();
    expect(tabs[0].getAttribute('tabindex')).toBe('0');
    expect(tabs[1].getAttribute('tabindex')).toBe('-1');
    expect(tabs[2].getAttribute('tabindex')).toBe('-1');
  });

  it('groupId 变化重渲染：data-group-id 更新且 tabindex 仍归属本组活动项', async () => {
    const m = await mount({ groupId: 'g1' });
    expect(m.bar.getAttribute('data-group-id')).toBe('g1');
    await m.rerender({ groupId: 'g2' });
    expect(m.bar.getAttribute('data-group-id')).toBe('g2');
    expect(m.tabs()[1].getAttribute('tabindex')).toBe('0');
  });

  it('两组同屏：tabindex 各归本组活动项；g2 内 Enter 只激活 g2，不串 g1', async () => {
    const a1 = vi.fn();
    const a2 = vi.fn();
    root = createRoot(container);
    await act(async () => {
      root!.render(
        h(
          'div',
          null,
          h(TabBar, { ...baseProps(), groupId: 'g1', onActivateTab: a1 }),
          h(TabBar, { ...baseProps(), groupId: 'g2', onActivateTab: a2 }),
        ),
      );
    });
    const bars = container.querySelectorAll('.editor-tabs');
    expect(bars).toHaveLength(2);
    const t1 = (): HTMLElement[] => [...bars[0].querySelectorAll<HTMLElement>('[role="tab"]')];
    const t2 = (): HTMLElement[] => [...bars[1].querySelectorAll<HTMLElement>('[role="tab"]')];
    expect(t1()[1].getAttribute('tabindex')).toBe('0');
    expect(t2()[1].getAttribute('tabindex')).toBe('0');

    await act(async () => {
      t2()[0].focus();
      t2()[0].dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true }));
    });
    expect(a2).toHaveBeenCalledWith('C:/koa/p.ERB');
    expect(a1).not.toHaveBeenCalled();
  });
});

describe('TabBar 键盘契约 · 方向键移动与环绕', () => {
  it('ArrowRight：焦点移到下一枚，目标成为唯一 tabindex=0', async () => {
    const m = await mount();
    const tabs = m.tabs();
    tabs[1].focus();
    await press(tabs[1], 'ArrowRight');
    expect(document.activeElement).toBe(tabs[2]);
    expect(tabs[2].getAttribute('tabindex')).toBe('0');
    expect(tabs[1].getAttribute('tabindex')).toBe('-1');
  });

  it('ArrowLeft：焦点移到上一枚', async () => {
    const m = await mount();
    const tabs = m.tabs();
    tabs[1].focus();
    await press(tabs[1], 'ArrowLeft');
    expect(document.activeElement).toBe(tabs[0]);
    expect(tabs[0].getAttribute('tabindex')).toBe('0');
  });

  it('ArrowRight 在末枚环绕到首枚', async () => {
    const m = await mount({ activeFile: 'C:/koa/r.ERB' });
    const tabs = m.tabs();
    tabs[2].focus();
    await press(tabs[2], 'ArrowRight');
    expect(document.activeElement).toBe(tabs[0]);
  });

  it('ArrowLeft 在首枚环绕到末枚', async () => {
    const m = await mount({ activeFile: 'C:/koa/p.ERB' });
    const tabs = m.tabs();
    tabs[0].focus();
    await press(tabs[0], 'ArrowLeft');
    expect(document.activeElement).toBe(tabs[2]);
  });

  it('Home / End 分别落到首枚 / 末枚', async () => {
    const m = await mount();
    const tabs = m.tabs();
    tabs[1].focus();
    await press(tabs[1], 'Home');
    expect(document.activeElement).toBe(tabs[0]);
    await press(tabs[0], 'End');
    expect(document.activeElement).toBe(tabs[2]);
  });

  it('ArrowDown / ArrowUp 与左右等价（↓ 下一枚、↑ 上一枚）', async () => {
    const m = await mount();
    const tabs = m.tabs();
    tabs[1].focus();
    await press(tabs[1], 'ArrowDown');
    expect(document.activeElement).toBe(tabs[2]);
    await press(tabs[2], 'ArrowUp');
    expect(document.activeElement).toBe(tabs[1]);
  });

  it('单标签：方向键环绕到自身，不崩且焦点不丢', async () => {
    const m = await mount({ openTabs: ['C:/koa/solo.ERB'], activeFile: 'C:/koa/solo.ERB' });
    const tab = m.tabs()[0];
    tab.focus();
    expect(() => {
      tab.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowRight', bubbles: true, cancelable: true }));
      tab.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowLeft', bubbles: true, cancelable: true }));
    }).not.toThrow();
    await press(tab, 'ArrowRight');
    await press(tab, 'ArrowLeft');
    expect(document.activeElement).toBe(tab);
  });

  it('空组：tablist 上派发方向键/Home/End/Enter/Space 均不崩', async () => {
    const m = await mount({ openTabs: [], activeFile: null });
    expect(m.tabs()).toHaveLength(0);
    expect(() => {
      for (const key of ['ArrowRight', 'ArrowLeft', 'ArrowDown', 'ArrowUp', 'Home', 'End', 'Enter', ' ']) {
        m.bar.dispatchEvent(new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true }));
      }
    }).not.toThrow();
  });
});

describe('TabBar 键盘契约 · 激活与菜单', () => {
  it('Enter 激活当前聚焦的非活动标签（onActivateTab 收到该路径）', async () => {
    const m = await mount();
    const tabs = m.tabs();
    tabs[0].focus();
    await press(tabs[0], 'Enter');
    expect(m.activate).toHaveBeenCalledWith('C:/koa/p.ERB');
  });

  it('Space 激活聚焦标签并阻止默认滚动（defaultPrevented=true）', async () => {
    const m = await mount();
    const tabs = m.tabs();
    tabs[0].focus();
    const ev = new KeyboardEvent('keydown', { key: ' ', bubbles: true, cancelable: true });
    await act(async () => {
      tabs[0].dispatchEvent(ev);
    });
    expect(m.activate).toHaveBeenCalledWith('C:/koa/p.ERB');
    expect(ev.defaultPrevented).toBe(true);
  });

  it('Shift+F10 在活动标签上打开既有「标签页菜单」（含关闭/固定项）', async () => {
    const m = await mount();
    const tabs = m.tabs();
    tabs[1].focus();
    await press(tabs[1], 'F10', { shiftKey: true });
    const request = getContextMenuState().request;
    expect(request).not.toBeNull();
    expect(request!.ariaLabel).toBe('标签页菜单');
    const ids = request!.items.map((i) => i.id);
    expect(ids).toContain('close');
    expect(ids).toContain('toggle-pin');
  });

  it('Shift+F10 在非活动标签上开菜单，选中「关闭」锚定该标签路径', async () => {
    const m = await mount();
    const tabs = m.tabs();
    tabs[0].focus();
    await press(tabs[0], 'F10', { shiftKey: true });
    const request = getContextMenuState().request;
    expect(request).not.toBeNull();
    await act(async () => {
      request!.onSelect('close');
    });
    expect(m.close).toHaveBeenCalledWith('C:/koa/p.ERB');
  });
});

describe('TabBar 键盘契约 · 动效降级不影响键盘路径', () => {
  it(':root[data-motion=reduced] 下方向键移动与 Enter 激活与默认一致', async () => {
    document.documentElement.dataset.motion = 'reduced';
    try {
      const m = await mount();
      const tabs = m.tabs();
      tabs[1].focus();
      await press(tabs[1], 'ArrowRight');
      expect(document.activeElement).toBe(tabs[2]);
      tabs[0].focus();
      await press(tabs[0], 'Enter');
      expect(m.activate).toHaveBeenCalledWith('C:/koa/p.ERB');
    } finally {
      delete document.documentElement.dataset.motion;
    }
  });

  it('prefers-reduced-motion: reduce（matchMedia 桩）下方向键路径不变', async () => {
    vi.stubGlobal(
      'matchMedia',
      vi.fn((query: string) => ({
        matches: query.includes('reduce'),
        media: query,
        onchange: null,
        addEventListener: () => {},
        removeEventListener: () => {},
        addListener: () => {},
        removeListener: () => {},
        dispatchEvent: () => false,
      })),
    );
    const m = await mount();
    const tabs = m.tabs();
    tabs[1].focus();
    await press(tabs[1], 'ArrowLeft');
    expect(document.activeElement).toBe(tabs[0]);
  });
});
