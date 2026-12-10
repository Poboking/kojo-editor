/**
 * App 内统一确认框（2026-12-11 「去原生弹窗」批）。
 *
 * 背景：`rfd::AsyncMessageDialog` 在 Windows 上是系统 TaskDialog——深灰标题栏、系统字体、
 * 与编辑器主题完全两张皮；WebView2 的 `window.confirm` 同样如此。作者一天要看好几次
 * 「允许编辑器写入这个文件夹？」，那块系统灰框比任何功能都更像"另一个软件"。
 *
 * 形态：一个**命令式**入口 + 一枚常驻宿主。
 * - `askConfirm({...}): Promise<boolean>` 随时可调（含 React 外：授权编排、桥接层）；
 * - `<AppConfirmHost />` 挂在 App 根（`app-frame` 末尾），把当前请求画成项目自己的 `.modal`。
 *
 * 纪律：
 * - **Esc = 否**（与既有五家模态同一条 HK-2 口径：退出永远落在不授权那一侧；
 *   遮罩点击不接线，和那五家一致，免得拖选路径时误触）；
 * - 默认焦点给**取消**按钮：授权类确认不该让一次回车就按下去；
 * - 队列串行：上一条没答完，下一条排队（避免两层遮罩叠着抢 Esc）；
 * - 纯 UI，不 import 桥、不 import 内核 ⇒ 哪一层都能调，单测拿假请求就能钉住。
 */

import { useEffect, useRef, useSyncExternalStore, type ReactElement } from 'react';
import { useModalEscape } from './modal-stack';

export interface AppConfirmOptions {
  /** 标题：一句问句，说清这次要确认什么 */
  readonly title: string;
  /** 主体：要逐字给作者看的东西（路径 / 文件名 / 多行摘要）；按纯文本渲染，保留换行 */
  readonly message?: string;
  /** 补充说明：小字，解释后果与不可逆性 */
  readonly detail?: string;
  /** 确认按钮文案（缺省「确定」） */
  readonly confirmLabel?: string;
  /** 取消按钮文案（缺省「取消」） */
  readonly cancelLabel?: string;
}

interface PendingConfirm {
  readonly id: number;
  readonly options: AppConfirmOptions;
  readonly resolve: (accepted: boolean) => void;
}

let current: PendingConfirm | null = null;
const queue: PendingConfirm[] = [];
let seq = 0;
const listeners = new Set<() => void>();

function emit(): void {
  for (const listener of listeners) listener();
}

function subscribe(listener: () => void): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

function snapshot(): PendingConfirm | null {
  return current;
}

function pump(): void {
  if (current !== null) return;
  const next = queue.shift();
  if (next === undefined) return;
  current = next;
  emit();
}

/** 弹一次 App 内确认框；`true` = 作者点了确认，`false` = 取消 / Esc / 遮罩。 */
export function askConfirm(options: AppConfirmOptions): Promise<boolean> {
  return new Promise<boolean>((resolve) => {
    queue.push({ id: ++seq, options, resolve });
    pump();
  });
}

function decide(id: number, accepted: boolean): void {
  if (current === null || current.id !== id) return;
  const settled = current;
  current = null;
  settled.resolve(accepted);
  pump();
  // 队列空了也要通知一次：宿主靠这一声把遮罩卸下来（`pump` 只在真有下一条时才 emit）
  emit();
}

/** 常驻宿主：没有待确认请求时什么都不画（零 DOM） */
export function AppConfirmHost(): ReactElement | null {
  const pending = useSyncExternalStore(subscribe, snapshot, snapshot);
  if (pending === null) return null;
  return <ConfirmModal key={pending.id} pending={pending} />;
}

function ConfirmModal({ pending }: { pending: PendingConfirm }): ReactElement {
  const { id, options } = pending;
  const cancelRef = useRef<HTMLButtonElement>(null);
  useModalEscape(() => decide(id, false));
  useEffect(() => {
    // 默认落点是「取消」：授权 / 覆盖一类动作，回车不该替作者按下
    cancelRef.current?.focus();
  }, []);
  return (
    <div className="modal-mask" data-app-confirm="">
      <div className="modal app-confirm" role="dialog" aria-modal="true" aria-label={options.title}>
        <h2>{options.title}</h2>
        {options.message !== undefined ? (
          <p className="app-confirm-message">{options.message}</p>
        ) : null}
        {options.detail !== undefined ? <p className="dim">{options.detail}</p> : null}
        <div className="modal-actions">
          <button ref={cancelRef} className="ghost" onClick={() => decide(id, false)}>
            {options.cancelLabel ?? '取消'}
          </button>
          <button className="primary" onClick={() => decide(id, true)}>
            {options.confirmLabel ?? '确定'}
          </button>
        </div>
      </div>
    </div>
  );
}
