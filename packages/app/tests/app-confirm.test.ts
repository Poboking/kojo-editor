// @vitest-environment happy-dom
/**
 * App 内确认框（2026-12-11 去原生弹窗批）：命令式入口 + 常驻宿主。
 * 钉三件事：消息逐字渲染（路径不被改写）、默认焦点落在「取消」、两条请求串行不叠遮罩。
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, createElement as h } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { AppConfirmHost, askConfirm } from '../src/ui/app-confirm';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

let container: HTMLElement | null = null;
let root: Root | null = null;

beforeEach(async () => {
  container = document.createElement('div');
  document.body.appendChild(container);
  root = createRoot(container);
  await act(async () => {
    root?.render(h(AppConfirmHost));
  });
});

afterEach(async () => {
  await act(async () => {
    root?.unmount();
  });
  container?.remove();
  root = null;
  container = null;
});

function buttons(): HTMLButtonElement[] {
  return [...(container?.querySelectorAll('button') ?? [])] as HTMLButtonElement[];
}

function click(label: string): void {
  const btn = buttons().find((b) => b.textContent === label);
  if (!btn) throw new Error(`没有按钮：${label}`);
  btn.click();
}

describe('AppConfirmHost', () => {
  it('消息逐字渲染、默认焦点在「取消」、确认后 resolve true 并卸下遮罩', async () => {
    let answer: Promise<boolean> = Promise.resolve(false);
    await act(async () => {
      answer = askConfirm({
        title: '允许编辑器写入这个文件夹？',
        message: 'D:\\作品\\我的项目',
        detail: '确认之后，编辑器可以修改这个文件夹里的文件。',
        confirmLabel: '允许写入',
      });
    });
    expect(container?.querySelector('[data-app-confirm]')).not.toBeNull();
    expect(container?.textContent).toContain('D:\\作品\\我的项目');
    expect(document.activeElement?.textContent).toBe('取消');

    await act(async () => {
      click('允许写入');
    });
    await expect(answer).resolves.toBe(true);
    await vi.waitFor(() => {
      expect(container?.querySelector('[data-app-confirm]')).toBeNull();
    });
  });

  it('取消返回 false；两条请求串行（第一条答完第二条才上屏）', async () => {
    let first: Promise<boolean> = Promise.resolve(false);
    let second: Promise<boolean> = Promise.resolve(false);
    await act(async () => {
      first = askConfirm({ title: '第一条', confirmLabel: '继续' });
    });
    await act(async () => {
      second = askConfirm({ title: '第二条', confirmLabel: '继续' });
    });
    // 第二条还在队列里：屏上只有第一条
    expect(container?.textContent).toContain('第一条');
    expect(container?.textContent).not.toContain('第二条');
    expect(container?.querySelectorAll('[data-app-confirm]')).toHaveLength(1);

    await act(async () => {
      click('取消');
    });
    await expect(first).resolves.toBe(false);
    expect(container?.textContent).toContain('第二条');

    await act(async () => {
      click('取消');
    });
    await expect(second).resolves.toBe(false);
    await vi.waitFor(() => {
      expect(container?.querySelector('[data-app-confirm]')).toBeNull();
    });
  });
});
