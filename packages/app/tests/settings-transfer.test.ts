/**
 * 设置导入导出（EDW-POLISH）。契约：
 * ①导出只收 `kojo.` 前缀且值类型/长度合法的键；②导入严格校验整包头（格式/版本），
 * ③条目级坏键逐条跳过并给原因（不整包拒、不静默丢）；④写失败逐条计入、不中断其余；
 * ⑤回执数字逐项对上（不糊成"成功"两个字）。
 */

import { describe, expect, it } from 'vitest';
import {
  SETTINGS_FORMAT,
  SETTINGS_VERSION,
  applySettingsImport,
  collectSettings,
  importReceipt,
  isSettingsKey,
  planSettingsImport,
  serializeSettings,
} from '../src/ui/settings-transfer';

function fakeStorage(): Pick<Storage, 'setItem'> & { readonly map: Map<string, string> } {
  const map = new Map<string, string>();
  return {
    map,
    setItem: (k: string, v: string) => void map.set(k, v),
  };
}

describe('collectSettings · 导出面', () => {
  it('只收 kojo. 前缀；按键名排序；格式与版本写死', () => {
    const file = collectSettings(
      [
        ['kojo.ui.theme', 'dark'],
        ['other.key', 'x'],
        ['kojo.ui.fontSize', '14'],
      ],
      new Date('2026-12-01T00:00:00.000Z'),
    );
    expect(file.format).toBe(SETTINGS_FORMAT);
    expect(file.version).toBe(SETTINGS_VERSION);
    expect(file.exportedAt).toBe('2026-12-01T00:00:00.000Z');
    expect(Object.keys(file.values)).toEqual(['kojo.ui.fontSize', 'kojo.ui.theme']);
  });

  it('超长值 / 超长键 / 原型投毒键一律不进包', () => {
    const file = collectSettings([
      ['kojo.big', 'x'.repeat(1024 * 1024 + 1)],
      [`kojo.${'k'.repeat(200)}`, 'v'],
      ['__proto__', 'v'],
    ]);
    expect(file.values).toEqual({});
  });

  it('序列化成 2 空格缩进 + 末尾换行（进 git 不至于一行到底）', () => {
    const text = serializeSettings(collectSettings([['kojo.a', '1']], new Date('2026-12-01T00:00:00Z')));
    expect(text.endsWith('}\n')).toBe(true);
    expect(text).toContain('\n  "format"');
  });
});

describe('planSettingsImport · 整包闸', () => {
  const good = {
    format: SETTINGS_FORMAT,
    version: SETTINGS_VERSION,
    exportedAt: '2026-12-01T00:00:00.000Z',
    values: { 'kojo.a': '1' },
  };

  it('形状不对 / 格式标记不对 / 缺版本 / 版本更高 ⇒ 整包拒并给人话', () => {
    for (const raw of [[], null, 'x', 42]) {
      const plan = planSettingsImport(raw);
      expect(plan.ok).toBe(false);
    }
    const wrongFormat = planSettingsImport({ ...good, format: 'nope' });
    expect(wrongFormat.ok).toBe(false);
    const noVersion = planSettingsImport({ ...good, version: undefined });
    expect(noVersion.ok).toBe(false);
    const newer = planSettingsImport({ ...good, version: SETTINGS_VERSION + 1 });
    expect(newer.ok).toBe(false);
    if (!newer.ok) expect(newer.error).toContain('更新的版本');
  });

  it('条目级坏键逐条跳过（非设置键 / 值非字符串 / 值太长），好键照收', () => {
    const plan = planSettingsImport({
      ...good,
      values: {
        'kojo.good': 'v',
        'evil.key': 'v',
        'kojo.numeric': 5,
        'kojo.huge': 'x'.repeat(1024 * 1024 + 1),
      },
    });
    expect(plan.ok).toBe(true);
    if (!plan.ok) return;
    expect(plan.values).toEqual([['kojo.good', 'v']]);
    expect(plan.skipped.map((s) => s.key)).toEqual(['evil.key', 'kojo.numeric', 'kojo.huge']);
    expect(plan.skipped.every((s) => s.reason.length > 0)).toBe(true);
  });
});

describe('applySettingsImport · 写入', () => {
  it('逐条写；单条抛错记 failed，其余照写', () => {
    const plan = planSettingsImport({
      format: SETTINGS_FORMAT,
      version: SETTINGS_VERSION,
      exportedAt: '2026-12-01T00:00:00.000Z',
      values: { 'kojo.a': '1', 'kojo.b': '2', 'kojo.c': '3' },
    });
    expect(plan.ok).toBe(true);
    if (!plan.ok) return;
    const storage = fakeStorage();
    const wrapped = {
      setItem: (k: string, v: string) => {
        if (k === 'kojo.b') throw new Error('quota');
        storage.setItem(k, v);
      },
    };
    const result = applySettingsImport(plan, wrapped);
    expect(result.written).toBe(2);
    expect(result.failed.map((f) => f.key)).toEqual(['kojo.b']);
    expect(storage.map.get('kojo.a')).toBe('1');
    expect(storage.map.get('kojo.c')).toBe('3');
  });

  it('回执把三个数字都摆出来', () => {
    expect(importReceipt(5, 0, 0)).toContain('已导入 5 项');
    expect(importReceipt(5, 2, 1)).toContain('2 项不认识');
    expect(importReceipt(5, 2, 1)).toContain('1 项写入失败');
  });
});

describe('isSettingsKey', () => {
  it('前缀 / 长度 / NUL / __proto__ 四个口径', () => {
    expect(isSettingsKey('kojo.ui.theme')).toBe(true);
    expect(isSettingsKey('kojo.')).toBe(true);
    expect(isSettingsKey('kojo')).toBe(false);
    expect(isSettingsKey('kojo.__proto__')).toBe(true); // 只是普通键名，投毒的是裸 __proto__
    expect(isSettingsKey('__proto__')).toBe(false);
    expect(isSettingsKey(`kojo.${'k'.repeat(200)}`)).toBe(false);
    expect(isSettingsKey('kojo.a\u0000b')).toBe(false);
  });
});
