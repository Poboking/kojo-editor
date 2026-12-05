/**
 * 制品计划单测（kojo1 退场后的版本）。
 *
 * 原先这里的重点在 `.kojo1` → `.ERB` 转译与 fail-closed：「命名冲突、转译失败必须整体拒绝、
 * 非 `.kojo1` 一个字节都不能被改动」。2026-12-05 kojo1 与四个糖插件整体删除后，
 * 制品计划不再有转译腿（`transpiled` 恒 0、`ignoredDerived` 恒空），剩下要钉的是：
 *
 * ① 字节级原样携带，顺序 = 源顺序，一个字节都不许被重编码；
 * ② 大小写不敏感的重名冲突照旧 fail-closed；
 * ③ 引擎函数名跨文件唯一（大小写折叠），同文件内重复不报；
 * ④ `.kojo` 不转译但**必须点名**（`untranspiledKojo2` + 那句白话），绝不静默。
 */

import { describe, expect, it } from 'vitest';
import {
  isKojo2Source,
  kojo2UntranspiledNotice,
  KOJO2_NOTICE_MAX_PATHS,
  planArtifacts,
  toRelPath,
  type ArtifactSource,
} from '@kojo/kojo-project-kit';

const enc = new TextEncoder();
const src = (relPath: string, text: string): ArtifactSource => ({ relPath, bytes: enc.encode(text) });

describe('toRelPath / isKojo2Source', () => {
  it('反斜杠归一、去首部斜杠；2.0 源判据只看契约扩展名（大小写不敏感）', () => {
    expect(toRelPath('D:\\ws\\pkg\\a.ERB')).toBe('D:/ws/pkg/a.ERB');
    expect(toRelPath('/pkg/a.kojo')).toBe('pkg/a.kojo');
    expect(isKojo2Source('事件.kojo')).toBe(true);
    expect(isKojo2Source('子/日常.KOJO')).toBe(true);
    expect(isKojo2Source('事件.ERB')).toBe(false);
    expect(isKojo2Source('旧.kojo1')).toBe(false);
  });
});

describe('planArtifacts：原样携带', () => {
  it('条目 = 源条目，字节同一份、顺序不变，零转译', () => {
    const sources = [src('事件.ERB', '; a\n@EVENT_K1\n'), src('说明.txt', 'hello'), src('子/日常.kojo', '# 机 1\n')];
    const plan = planArtifacts(sources);

    expect(plan.entries.map((e) => e.relPath)).toEqual(['事件.ERB', '说明.txt', '子/日常.kojo']);
    for (const [i, entry] of plan.entries.entries()) {
      expect(entry.bytes).toBe(sources[i]!.bytes);
      expect(entry.sourceRel).toBe(entry.relPath);
    }
    expect(plan.transpiled).toBe(0);
    expect(plan.passthrough).toBe(3);
  });

  it('路径逃逸（含 ..）直接拒绝，不产半成品', () => {
    expect(() => planArtifacts([src('../外面.ERB', 'x')])).toThrow(/路径逃逸/);
  });

  it('大小写不敏感重名：同一份产物名只许一个来源', () => {
    expect(() => planArtifacts([src('事件.ERB', '; a'), src('事件.erb', '; b')])).toThrow(/产物名冲突/);
  });

  it('不同基名互不影响', () => {
    const plan = planArtifacts([src('事件.ERB', '; a'), src('日常.ERB', '; b')]);
    expect(plan.passthrough).toBe(2);
  });
});

describe('planArtifacts：引擎函数名全局唯一', () => {
  it('跨文件同名（含仅大小写不同）→ fail-closed，消息指认两处', () => {
    expect(() =>
      planArtifacts([src('a.ERB', '@EVENT_K1\n'), src('b.ERB', '@event_k1\n')]),
    ).toThrow(/函数名冲突/);
  });

  it('同一文件内部重复不算跨文件冲突（那是单文件自己的事）', () => {
    const plan = planArtifacts([src('a.ERB', '@EVENT_K1\n@EVENT_K1\n')]);
    expect(plan.passthrough).toBe(1);
  });

  it('`.ERH` 也是引擎会编译的产物，一样参与函数名核对', () => {
    expect(() => planArtifacts([src('a.ERB', '@FOO\n'), src('b.ERH', '@FOO\n')])).toThrow(/函数名冲突/);
  });

  it('非 ERB 文件里的 `@` 行不参与核对（说明文本不该被当函数）', () => {
    const plan = planArtifacts([src('a.ERB', '@FOO\n'), src('说明.txt', '@FOO\n')]);
    expect(plan.passthrough).toBe(2);
  });
});

describe('planArtifacts：Kojo 2.0 源点名（不转译，但不静默）', () => {
  it('.kojo 仍进制品，同时按源顺序进 untranspiledKojo2', () => {
    const plan = planArtifacts([src('a.kojo', 'x'), src('b.ERB', '; y'), src('子/b.kojo', 'z')]);

    expect(plan.passthrough).toBe(3);
    expect(plan.untranspiledKojo2.map((i) => i.relPath)).toEqual(['a.kojo', '子/b.kojo']);
  });

  it('没有 .kojo ⇒ 清单为空，两腿文案整句不出现', () => {
    const plan = planArtifacts([src('a.ERB', '; y')]);
    expect(plan.untranspiledKojo2).toEqual([]);
    expect(kojo2UntranspiledNotice(plan.untranspiledKojo2)).toBeNull();
  });
});

describe('kojo2UntranspiledNotice：一句话说清后果', () => {
  const items = [{ relPath: 'a.kojo' }, { relPath: 'b.kojo' }];

  it('数量 + 扩展名 + 后果 + 相对路径', () => {
    const text = kojo2UntranspiledNotice(items)!;
    expect(text).toContain('2 份 Kojo 2.0 源');
    expect(text).toContain('.kojo');
    expect(text).toContain('不会被转译');
    expect(text).toContain('读不到');
    expect(text).toContain('a.kojo、b.kojo');
    expect(text).not.toContain('未列出');
  });

  it('maxPaths = 0 ⇒ 只报数量（窄面标题用）', () => {
    const text = kojo2UntranspiledNotice(items, 0)!;
    expect(text).toContain('2 份');
    expect(text).not.toContain('a.kojo');
  });

  it('超过上限 ⇒ 明写「另有 N 份未列出」，不假装列全', () => {
    const many = Array.from({ length: KOJO2_NOTICE_MAX_PATHS + 2 }, (_, i) => ({ relPath: `${i}.kojo` }));
    const text = kojo2UntranspiledNotice(many)!;
    expect(text).toContain(`另有 ${many.length - KOJO2_NOTICE_MAX_PATHS} 份未列出`);
  });

  it('去黑话：不给作者看 fail-closed / untranspiled 这类开发者词', () => {
    expect(kojo2UntranspiledNotice(items)!).not.toMatch(/fail-closed|untranspiled|DSL/i);
  });
});
