// @vitest-environment happy-dom
/**
 * 标签行的**拖拽接线**（2026-12-10 组长验收批）。
 *
 * 钉的是一件很窄的事：`onDragOverBase` / `onDropBase` 这两个基回调的签名是
 * `(e, p) => void`，行里必须把**本行的路径**补进去再交出去。把它写成
 * `onDragOver={onDragOverBase}` 看起来等价（React 会传事件），实际是两处塌陷：
 * ① `tsc` 当场报「Target signature provides too few arguments」；
 * ② 运行时落点路径是 `undefined` ⇒ 拖拽换位的**目标格永远是空的**，
 *    而 SSR 形状判据（`tab-rail-render`）看不出这件事，单测全绿、真机拖不动。
 *
 * 事件形态照 `file-tree-drag-dom.test.ts` 的先例：happy-dom 下手工派发
 * `DragEvent`，React 合成事件读到的是同一条接线。
 */
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { act, createElement as h } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { TabRow, type TabRowProps } from '../src/ui/tab-row';
import { WELCOME_TAB_PATH } from '../src/ui/virtual-tabs';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const A = 'D:\\DSH\\作品\\a.ERB';
const B = 'D:\\DSH\\作品\\b.ERB';

let root: Root | null = null;
let host: HTMLDivElement | null = null;

beforeEach(() => {
  host = document.createElement('div');
  document.body.append(host);
  root = createRoot(host);
});

afterEach(() => {
  act(() => root?.unmount());
  host?.remove();
  root = null;
  host = null;
});

interface Calls {
  dragStart: Array<string | undefined>;
  dragOver: Array<string | undefined>;
  drop: Array<string | undefined>;
  dragEnd: number;
}

function mountRow(p: string): { row: HTMLElement; calls: Calls } {
  const calls: Calls = { dragStart: [], dragOver: [], drop: [], dragEnd: 0 };
  const props: TabRowProps = {
    p,
    isActive: false,
    isPinned: false,
    dirty: false,
    hint: null,
    onActivateTab: () => {},
    onRequestCloseTab: () => {},
    onDragStartBase: (_e, path) => void calls.dragStart.push(path),
    onDragOverBase: (_e, path) => void calls.dragOver.push(path),
    onDropBase: (_e, path) => void calls.drop.push(path),
    onDragEnd: () => void (calls.dragEnd += 1),
  };
  act(() => root?.render(h(TabRow, props)));
  const row = host?.querySelector<HTMLElement>('[role="tab"]');
  if (row === null || row === undefined) throw new Error('标签行没上屏');
  return { row, calls };
}

/** happy-dom 的 DragEvent 构造器不保证存在 ⇒ 用 MouseEvent + 同名类型（React 只读 type） */
function fire(el: HTMLElement, type: 'dragstart' | 'dragover' | 'drop' | 'dragend'): void {
  act(() => {
    el.dispatchEvent(new MouseEvent(type, { bubbles: true, cancelable: true }));
  });
}

describe('TabRow · 拖拽把本行路径交给基回调', () => {
  it('dragover / drop 都带本行路径（塌成裸引用就只剩 undefined）', () => {
    const { row, calls } = mountRow(A);
    fire(row, 'dragover');
    fire(row, 'drop');
    expect(calls.dragOver).toEqual([A]);
    expect(calls.drop).toEqual([A]);
  });

  it('每行各自带自己的路径（拖到 B 上不许报成 A）', () => {
    const seen: string[] = [];
    const row = (p: string) =>
      h(TabRow, {
        p,
        isActive: false,
        isPinned: false,
        dirty: false,
        hint: null,
        onActivateTab: () => {},
        onRequestCloseTab: () => {},
        onDragStartBase: () => {},
        onDragOverBase: (_e, path) => void seen.push(`over:${path}`),
        onDropBase: (_e, path) => void seen.push(`drop:${path}`),
        onDragEnd: () => {},
      });
    act(() => root?.render(h('div', null, row(A), row(B))));
    const rows = host?.querySelectorAll<HTMLElement>('[role="tab"]') ?? [];
    expect(rows.length).toBe(2);
    const second = rows[1];
    if (second === undefined) throw new Error('第二行没上屏');
    fire(second, 'drop');
    expect(seen).toEqual([`drop:${B}`]);
  });

  it('虚拟标签（欢迎）不拖起：dragstart 不挂、dragend 不挂，但仍是合法落点', () => {
    const { row, calls } = mountRow(WELCOME_TAB_PATH);
    expect(row.getAttribute('draggable')).toBe('false');
    fire(row, 'dragstart');
    fire(row, 'dragover');
    expect(calls.dragStart, '不可拖的行不该有 dragstart 回调').toEqual([]);
    expect(calls.dragOver, '落点侧不设限：文件可以落在欢迎标签前后').toEqual([WELCOME_TAB_PATH]);
  });

  it('普通文件行可拖且 dragstart 带路径（与欢迎行同一份判据的正例）', () => {
    const { row, calls } = mountRow(B);
    expect(row.getAttribute('draggable')).toBe('true');
    fire(row, 'dragstart');
    fire(row, 'dragend');
    expect(calls.dragStart).toEqual([B]);
    expect(calls.dragEnd).toBe(1);
  });
});
