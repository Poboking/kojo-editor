/**
 * 「启动时恢复上次会话」开关（EDW-WS-MODEL，2026-12-01）。
 *
 * 单独成文件的理由与 `folder-session-auth.ts` 同款：读它的 App 在开机图里，写它的设置页
 * 在懒边之下——放 `session-store.ts` 会把这一小格字节永久摊到首屏预算上。
 *
 * **默认关**：启动就开一个项目是不可逆动作（磁盘会话一旦装上，作者得自己关），
 * 与自动保存同一条纪律——静默动作必须是显式选择。
 */

export const RESTORE_LAST_SESSION_KEY = 'kojo.ui.restoreLastSession.v1';
export const RESTORE_LAST_SESSION_DEFAULT = false;

function storage(): Storage | null {
  try {
    return typeof window === 'undefined' ? null : window.localStorage;
  } catch {
    return null;
  }
}

/** 只认 '1'；其余（含损坏串 / null）回默认——坏值不许把默认翻成"开" */
export function parseRestoreLastSession(raw: string | null): boolean {
  return raw === '1';
}

export function loadRestoreLastSession(): boolean {
  const s = storage();
  if (!s) return RESTORE_LAST_SESSION_DEFAULT;
  try {
    return parseRestoreLastSession(s.getItem(RESTORE_LAST_SESSION_KEY));
  } catch {
    return RESTORE_LAST_SESSION_DEFAULT;
  }
}

export function setRestoreLastSession(on: boolean): void {
  const s = storage();
  if (!s) return;
  try {
    s.setItem(RESTORE_LAST_SESSION_KEY, on ? '1' : '0');
  } catch {
    /* 隐私模式 / 配额满：本次会话内仍是你的选择 */
  }
}
