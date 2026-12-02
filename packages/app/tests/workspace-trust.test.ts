import { describe, expect, it } from 'vitest';
import {
  addTrustedRoot,
  decideWorkspaceTrust,
  isTrustedRoot,
  loadTrustedRoots,
  removeTrustedRoot,
  sanitizeTrustedRoots,
  saveTrustedRoots,
  setWorkspaceTrustRestricted,
  TRUSTED_ROOTS_LIMIT,
  trustBannerText,
  workspaceAutosaveBlocked,
} from '../src/ui/workspace-trust';

/**
 * 工作区信任（EDW-WS-MODEL 第四格）：折中口径的判据表。
 *
 * 这里钉的是**授权语义**而不是存储细节：
 * - 第一手（对话框 / 拖放 / 作品会话）⇒ 信任；
 * - 读回（最近 / 恢复 / CLI / 未知）⇒ 有记录才信任，否则受限；
 * - 名单的损坏容忍与去重（Windows 折大小写、两种分隔符同一口径）。
 */
describe('decideWorkspaceTrust：折中口径（第一手信任 / 读回看记录）', () => {
  it('第一手来源（dialog / drop / workspace）一律信任，不看记录', () => {
    for (const source of ['dialog', 'drop', 'workspace'] as const) {
      expect(decideWorkspaceTrust({ source, recorded: false })).toEqual({
        restricted: false,
        reason: 'first-hand',
      });
    }
  });

  it('读回且无记录 ⇒ 受限（项目插件不载、自动保存不开）', () => {
    for (const source of ['recent', 'restore', 'cli', 'unknown'] as const) {
      expect(decideWorkspaceTrust({ source, recorded: false })).toEqual({
        restricted: true,
        reason: 'read-back',
      });
    }
  });

  it('读回但有信任记录 ⇒ 放行（记过的不再问第二遍）', () => {
    for (const source of ['recent', 'restore', 'cli', 'unknown'] as const) {
      expect(decideWorkspaceTrust({ source, recorded: true })).toEqual({
        restricted: false,
        reason: 'recorded',
      });
    }
  });

  it('第一手优先于记录：新目录第一次从对话框进来就是信任', () => {
    expect(decideWorkspaceTrust({ source: 'dialog', recorded: false }).reason).toBe('first-hand');
  });
});

describe('sanitizeTrustedRoots：损坏容忍与清洗', () => {
  it('非数组 / null / 字符串 ⇒ 空表（信任表丢了只是多问一次，绝不炸启动）', () => {
    expect(sanitizeTrustedRoots(null)).toEqual([]);
    expect(sanitizeTrustedRoots('x')).toEqual([]);
    expect(sanitizeTrustedRoots({ dir: 'a' })).toEqual([]);
  });

  it('缺字段 / 空路径 / 非法时间戳逐条剔除，合法项保留', () => {
    const raw = [
      { dir: 'D:\\a', trustedAt: 1 },
      { dir: '', trustedAt: 2 },
      { dir: 'D:\\b', trustedAt: Number.NaN },
      { dir: 'D:\\c' },
      { trustedAt: 3 },
      'x',
    ];
    expect(sanitizeTrustedRoots(raw)).toEqual([{ dir: 'D:\\a', trustedAt: 1 }]);
  });

  it('同一目录不同写法（大小写 / 分隔符）只留第一条', () => {
    const raw = [
      { dir: 'D:\\Game\\EraTW', trustedAt: 2 },
      { dir: 'd:/game/eratw', trustedAt: 1 },
    ];
    expect(sanitizeTrustedRoots(raw)).toEqual([{ dir: 'D:\\Game\\EraTW', trustedAt: 2 }]);
  });

  it('超限截断', () => {
    const raw = Array.from({ length: TRUSTED_ROOTS_LIMIT + 5 }, (_, i) => ({
      dir: `D:\\r${i}`,
      trustedAt: i,
    }));
    expect(sanitizeTrustedRoots(raw)).toHaveLength(TRUSTED_ROOTS_LIMIT);
  });
});

describe('isTrustedRoot / addTrustedRoot / removeTrustedRoot', () => {
  const list = [{ dir: 'D:\\Game\\EraTW', trustedAt: 10 }];

  it('pathKey 口径：折大小写与分隔符', () => {
    expect(isTrustedRoot(list, 'd:/game/eratw')).toBe(true);
    expect(isTrustedRoot(list, 'D:\\Game\\EraTW')).toBe(true);
    expect(isTrustedRoot(list, 'D:\\Game\\Other')).toBe(false);
    expect(isTrustedRoot(list, '')).toBe(false);
  });

  it('add：新目录进队首，旧目录换写法不重复', () => {
    const next = addTrustedRoot(list, 'd:/game/eratw', 20);
    expect(next).toEqual([{ dir: 'd:/game/eratw', trustedAt: 20 }]);
    const two = addTrustedRoot(list, 'D:\\Work', 30);
    expect(two.map((r) => r.dir)).toEqual(['D:\\Work', 'D:\\Game\\EraTW']);
  });

  it('add：空路径原样返回（不改入参）', () => {
    expect(addTrustedRoot(list, '   ', 1)).toEqual(list);
    expect(list).toHaveLength(1);
  });

  it('add：超限淘汰队尾', () => {
    let out = list;
    for (let i = 0; i < TRUSTED_ROOTS_LIMIT + 3; i += 1) out = addTrustedRoot(out, `D:\\r${i}`, i + 1);
    expect(out).toHaveLength(TRUSTED_ROOTS_LIMIT);
    expect(out[0]?.dir).toBe(`D:\\r${TRUSTED_ROOTS_LIMIT + 2}`);
  });

  it('remove：命中即摘、未命中仍返回新数组', () => {
    expect(removeTrustedRoot(list, 'd:/game/eratw')).toEqual([]);
    const kept = removeTrustedRoot(list, 'D:\\Other');
    expect(kept).toEqual(list);
    expect(kept).not.toBe(list);
  });
});

describe('KV 持久层：损坏回空、往返一致', () => {
  function kvOf(initial: Record<string, string> = {}) {
    const map = new Map(Object.entries(initial));
    return {
      map,
      get: async (k: string) => map.get(k) ?? null,
      set: async (k: string, v: string) => {
        map.set(k, v);
      },
    };
  }

  it('空 / 坏 JSON / 缺键 ⇒ 空表', async () => {
    expect(await loadTrustedRoots(kvOf())).toEqual([]);
    expect(await loadTrustedRoots(kvOf({ 'kojo.trustedRoots.v1': '{oops' }))).toEqual([]);
    expect(await loadTrustedRoots(kvOf({ 'kojo.trustedRoots.v1': '   ' }))).toEqual([]);
  });

  it('save → load 往返一致（含清洗）', async () => {
    const kv = kvOf();
    await saveTrustedRoots(kv, [
      { dir: 'D:\\a', trustedAt: 1 },
      { dir: 'D:\\a', trustedAt: 2 },
    ]);
    expect(await loadTrustedRoots(kv)).toEqual([{ dir: 'D:\\a', trustedAt: 1 }]);
  });
});

describe('模块级闸与横幅文案', () => {
  it('受限 ⇒ 自动保存被挡；解除 ⇒ 放行（会话关闭时复位）', () => {
    setWorkspaceTrustRestricted(true);
    expect(workspaceAutosaveBlocked()).toBe(true);
    setWorkspaceTrustRestricted(false);
    expect(workspaceAutosaveBlocked()).toBe(false);
  });

  it('横幅文案点名目录，并说清"不载插件 + 不自动保存"', () => {
    const text = trustBannerText('D:\\Game\\EraTW');
    expect(text).toContain('D:\\Game\\EraTW');
    expect(text).toContain('项目插件');
    expect(text).toContain('自动保存');
    expect(text).toContain('信任');
    expect(trustBannerText(null)).toContain('这个文件夹');
  });
});
