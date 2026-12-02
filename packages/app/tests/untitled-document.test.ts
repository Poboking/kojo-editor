import { describe, expect, it, vi } from 'vitest';
import { pathLabelParts } from '../src/ui/path-label';
import { tabName } from '../src/ui/tabs-ops';
import {
  isUntitledPath,
  nextUntitledPath,
  untitledDisplayName,
  untitledPathFor,
  untitledUriString,
} from '../src/ui/untitled-document';

describe('Untitled 文档表示约定', () => {
  it('只认集中定义的虚拟路径；真实文件、相似前缀与非法序号都不误判', () => {
    expect(isUntitledPath(untitledPathFor(1))).toBe(true);
    expect(isUntitledPath('__UNTITLED__/12.ERB')).toBe(true);
    for (const path of [
      'C:/__untitled__/1.erb', '__untitled__/0.erb', '__untitled__/01.erb',
      '__untitled__/1.kojo', '__untitled__/1.erb.bak', '__untitled__x/1.erb',
    ]) expect(isUntitledPath(path), path).toBe(false);
  });

  it('已分配序号不复用，并跳过当前标签与最近关闭的虚拟文档', () => {
    expect(nextUntitledPath([])).toBe(untitledPathFor(1));
    expect(nextUntitledPath([untitledPathFor(1), untitledPathFor(3)])).toBe(untitledPathFor(2));
    expect(nextUntitledPath([untitledPathFor(1), untitledPathFor(2)])).toBe(untitledPathFor(4));
  });

  it('标签与面包屑显示 Untitled 名称，不暴露虚拟目录', () => {
    const path = untitledPathFor(2);
    expect(tabName(path)).toBe('Untitled-2.erb');
    expect(pathLabelParts(path)).toEqual({ head: '', tail: '', base: 'Untitled-2.erb' });
    expect(tabName('C:/作者区/a.erb')).toBe('a.erb');
  });

  it('URI 使用独立 in-memory scheme，与真实 file: URI 不冲突', () => {
    expect(untitledUriString(untitledPathFor(7))).toBe('inmemory://editor/untitled/7.erb');
    expect(untitledUriString(untitledPathFor(7))).not.toMatch(/^file:/i);
    expect(() => untitledUriString('C:/real/a.erb')).toThrow(/不是 Untitled/);
  });

  it('默认保存名与标签名同源；非法序号不造虚拟路径', () => {
    expect(untitledDisplayName(untitledPathFor(2))).toBe('Untitled-2.erb');
    expect(untitledDisplayName('C:/real/a.erb')).toBe('C:/real/a.erb');
    expect(() => untitledPathFor(0)).toThrow();
    expect(() => untitledPathFor(1.5)).toThrow();
  });

  it('另存为迁走逻辑路径后，不复用仍留在 Monaco 中的 URI 序号', async () => {
    vi.resetModules();
    const fresh = await import('../src/ui/untitled-document');
    const saved = fresh.nextUntitledPath([]);
    fresh.reserveUntitledPath(saved);
    expect(fresh.nextUntitledPath([])).toBe(fresh.untitledPathFor(2));
  });
});
