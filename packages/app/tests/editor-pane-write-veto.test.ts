// @vitest-environment happy-dom
/**
 * 本文件原钉「kojo1 糖预览面上写类动作被否决」整套机制（notifyPreviewWriteVeto /
 * editor.sugarView.set / sugarModelRef / 糖派生 model 三元闸）。kojo1 已被判定为错误方向
 * 并整条删除（2026-12-05），上述源码切片与糖断言随之消失，原 describe 1–4 已删。
 *
 * 保留下来的是与糖机制无关的 NotificationCenter 通用行为：带 action 的通知按钮渲染、
 * 点击先 dismiss 再执行，以及 info 通知按既有 TTL 自动消失。
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, createElement as h } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { NotificationCenter, useNotify, type Notify } from '../src/ui/NotificationCenter';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

describe('NotificationCenter 动作按钮与 TTL（糖否决机制删除后保留的通用面）', () => {
  let container: HTMLDivElement;
  let root: Root;

  beforeEach(() => {
    container = document.createElement('div');
    document.body.appendChild(container);
    root = createRoot(container);
  });

  afterEach(async () => {
    await act(async () => {
      root.unmount();
    });
    container.remove();
  });

  it('actions 里的按钮渲染出来；点击先关 toast 再执行', async () => {
    let captured: Notify | null = null;
    function Capture(): null {
      captured = useNotify();
      return null;
    }
    await act(async () => {
      root.render(h(NotificationCenter, null, h(Capture)));
    });
    expect(captured).toBeTruthy();

    const run = vi.fn();
    await act(async () => {
      captured!({
        kind: 'info',
        message: '这是一条带动作的通知。',
        actions: [{ label: '切回原文', run }],
      });
    });

    const button = [...container.querySelectorAll('button.toast-action')].find(
      (b) => b.textContent === '切回原文',
    ) as HTMLButtonElement | undefined;
    expect(button, '带出路的通知必须渲染出「切回原文」按钮').toBeTruthy();

    await act(async () => {
      button!.click();
    });
    expect(run).toHaveBeenCalledTimes(1);
    // 通知中心先 dismiss 再 run ⇒ 点击后 toast 消失
    expect(container.querySelector('.notification-center')).toBeNull();
  });

  it('info 通知仍按既有 TTL 自动消失（本批不改通知中心的存活语义）', async () => {
    vi.useFakeTimers();
    try {
      let captured: Notify | null = null;
      function Capture(): null {
        captured = useNotify();
        return null;
      }
      await act(async () => {
        root.render(h(NotificationCenter, null, h(Capture)));
      });
      await act(async () => {
        captured!({ kind: 'info', message: '临时提示', actions: [{ label: '切回原文', run: () => undefined }] });
      });
      expect(container.querySelector('.toast-action')).toBeTruthy();
      await act(async () => {
        vi.advanceTimersByTime(6100);
      });
      expect(container.querySelector('.notification-center')).toBeNull();
    } finally {
      vi.useRealTimers();
    }
  });
});
