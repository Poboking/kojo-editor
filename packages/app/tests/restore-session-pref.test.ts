/**
 * 「启动时恢复上次会话」偏好（EDW-WS-MODEL）。契约：只认 '1'；坏值/读抛错一律回默认关
 * （默认关是纪律：静默开项目不可逆）；写穿 localStorage，读不到不炸启动。
 */

import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  RESTORE_LAST_SESSION_DEFAULT,
  RESTORE_LAST_SESSION_KEY,
  loadRestoreLastSession,
  parseRestoreLastSession,
  setRestoreLastSession,
} from '../src/ui/restore-session-pref';

function fakeStorage(initial: Record<string, string> = {}): Storage {
  const map = new Map(Object.entries(initial));
  return {
    getItem: (k: string) => (map.has(k) ? map.get(k)! : null),
    setItem: (k: string, v: string) => void map.set(k, String(v)),
    removeItem: (k: string) => void map.delete(k),
    clear: () => map.clear(),
    key: () => null,
    get length() {
      return map.size;
    },
  } as unknown as Storage;
}

afterEach(() => vi.unstubAllGlobals());

describe('restore-session-pref', () => {
  it('只认 1；其余（含损坏串 / null）回默认关', () => {
    expect(RESTORE_LAST_SESSION_DEFAULT).toBe(false);
    expect(parseRestoreLastSession('1')).toBe(true);
    for (const junk of ['0', '', 'true', 'yes', null]) {
      expect(parseRestoreLastSession(junk), String(junk)).toBe(false);
    }
  });

  it('写读同一把钥匙；读抛错时回默认，不炸启动', () => {
    const storage = fakeStorage();
    vi.stubGlobal('window', { localStorage: storage });
    setRestoreLastSession(true);
    expect(storage.getItem(RESTORE_LAST_SESSION_KEY)).toBe('1');
    expect(loadRestoreLastSession()).toBe(true);
    setRestoreLastSession(false);
    expect(loadRestoreLastSession()).toBe(false);

    vi.stubGlobal('window', {
      localStorage: {
        getItem: () => {
          throw new Error('blocked');
        },
        setItem: () => undefined,
      },
    });
    expect(loadRestoreLastSession()).toBe(false);
  });

  it('没有 window（node / 浏览器未挂载）也回默认', () => {
    vi.stubGlobal('window', undefined);
    expect(loadRestoreLastSession()).toBe(false);
    expect(() => setRestoreLastSession(true)).not.toThrow();
  });
});
