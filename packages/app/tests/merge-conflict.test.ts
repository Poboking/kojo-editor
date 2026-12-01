import { describe, expect, it } from 'vitest';
import {
  applyConflictChoice,
  applyConflictChoiceAll,
  blockTitle,
  choiceLabel,
  conflictsHeadline,
  parseConflicts,
  problemText,
  type ConflictBlock,
} from '../src/ui/merge-conflict';

const TWO_WAY = [
  'keep top',
  '<<<<<<< HEAD',
  'ours-a',
  'ours-b',
  '=======',
  'theirs-a',
  '>>>>>>> feature/x',
  'keep bottom',
].join('\n');

function first(text: string): ConflictBlock {
  const parse = parseConflicts(text);
  if (!parse.ok || parse.blocks.length === 0) throw new Error('expected a block');
  return parse.blocks[0]!;
}

describe('parseConflicts：标记识别', () => {
  it('两段式：行号、段名、两侧正文都对', () => {
    const block = first(TWO_WAY);
    expect(block.startLine).toBe(2);
    expect(block.endLine).toBe(7);
    expect(block.oursLabel).toBe('HEAD');
    expect(block.theirsLabel).toBe('feature/x');
    expect(block.baseLabel).toBeNull();
    expect(block.base).toBeNull();
    expect(block.ours).toEqual(['ours-a', 'ours-b']);
    expect(block.theirs).toEqual(['theirs-a']);
  });

  it('diff3 的 base 段认得且保留，不参与两侧', () => {
    const text = [
      '<<<<<<< HEAD',
      'ours',
      '||||||| merged common ancestors',
      'base-1',
      'base-2',
      '=======',
      'theirs',
      '>>>>>>> other',
    ].join('\n');
    const block = first(text);
    expect(block.baseLabel).toBe('merged common ancestors');
    expect(block.base).toEqual(['base-1', 'base-2']);
    expect(block.ours).toEqual(['ours']);
    expect(block.theirs).toEqual(['theirs']);
  });

  it('多块按出现顺序编号，块外正文不吞', () => {
    const text = [TWO_WAY, 'mid', ...TWO_WAY.split('\n')].join('\n');
    const parse = parseConflicts(text);
    expect(parse.ok).toBe(true);
    if (!parse.ok) return;
    expect(parse.blocks).toHaveLength(2);
    expect(parse.blocks.map((b) => b.index)).toEqual([0, 1]);
  });

  it('没有标记 = 空块表（不是坏块）', () => {
    const parse = parseConflicts('plain\ntext\n');
    expect(parse).toEqual({ ok: true, blocks: [] });
  });

  it('段名可缺省（`<<<<<<<` 顶格裸标记）', () => {
    const block = first(['<<<<<<<', 'a', '=======', 'b', '>>>>>>>'].join('\n'));
    expect(block.oursLabel).toBe('');
    expect(block.theirsLabel).toBe('');
  });

  it('缩进的同类行不算标记（不误吞正文）', () => {
    const text = ['  <<<<<<< not-a-marker', '  =======', '  >>>>>>>'].join('\n');
    expect(parseConflicts(text)).toEqual({ ok: true, blocks: [] });
  });
});

describe('parseConflicts：坏块整份拒', () => {
  it('没有 >>>>>>> ⇒ unterminated，指到起始行', () => {
    const parse = parseConflicts(['x', '<<<<<<< HEAD', 'a', '=======', 'b'].join('\n'));
    expect(parse).toEqual({ ok: false, problem: 'unterminated', line: 2 });
  });

  it('没有 ======= ⇒ missing-separator', () => {
    const parse = parseConflicts(['<<<<<<< HEAD', 'a', '>>>>>>> x'].join('\n'));
    expect(parse).toEqual({ ok: false, problem: 'missing-separator', line: 1 });
  });

  it('嵌套起始 ⇒ nested-start', () => {
    const parse = parseConflicts(
      ['<<<<<<< A', 'a', '<<<<<<< B', 'b', '=======', 'c', '>>>>>>> B'].join('\n'),
    );
    expect(parse).toEqual({ ok: false, problem: 'nested-start', line: 3 });
  });

  it('块外裸 ======= / >>>>>>> / ||||||| 各报各的', () => {
    expect(parseConflicts(['a', '=======', 'b'].join('\n'))).toEqual({
      ok: false,
      problem: 'stray-separator',
      line: 2,
    });
    expect(parseConflicts(['a', '>>>>>>> x'].join('\n'))).toEqual({
      ok: false,
      problem: 'stray-separator',
      line: 2,
    });
    expect(parseConflicts(['a', '||||||| base'].join('\n'))).toEqual({
      ok: false,
      problem: 'stray-base',
      line: 2,
    });
  });
});

describe('applyConflictChoice', () => {
  it('ours：只留当前那几行，上下文原样', () => {
    expect(applyConflictChoice(TWO_WAY, first(TWO_WAY), 'ours')).toBe(
      ['keep top', 'ours-a', 'ours-b', 'keep bottom'].join('\n'),
    );
  });

  it('theirs：只留传入那几行', () => {
    expect(applyConflictChoice(TWO_WAY, first(TWO_WAY), 'theirs')).toBe(
      ['keep top', 'theirs-a', 'keep bottom'].join('\n'),
    );
  });

  it('both：当前在上、传入在下', () => {
    expect(applyConflictChoice(TWO_WAY, first(TWO_WAY), 'both')).toBe(
      ['keep top', 'ours-a', 'ours-b', 'theirs-a', 'keep bottom'].join('\n'),
    );
  });

  it('diff3 块接受后 base 段一并消失', () => {
    const text = ['<<<<<<< HEAD', 'ours', '||||||| base', 'b', '=======', 'theirs', '>>>>>>> o'].join(
      '\n',
    );
    expect(applyConflictChoice(text, first(text), 'theirs')).toBe('theirs');
  });

  it('行号越界（块来自别的版本）⇒ 原样返回，不炸', () => {
    const block = first(TWO_WAY);
    expect(applyConflictChoice('short', block, 'ours')).toBe('short');
  });
});

describe('applyConflictChoiceAll', () => {
  const twice = [TWO_WAY, 'mid', '<<<<<<< HEAD', 'o2', '=======', 't2', '>>>>>>> f'].join('\n');

  it('倒序替换：前面的块不让后面的行号漂移', () => {
    const parse = parseConflicts(twice);
    expect(parse.ok).toBe(true);
    if (!parse.ok) return;
    expect(applyConflictChoiceAll(twice, parse.blocks, 'theirs')).toBe(
      ['keep top', 'theirs-a', 'keep bottom', 'mid', 't2'].join('\n'),
    );
  });

  it('空块表 ⇒ 恒等', () => {
    expect(applyConflictChoiceAll('a\nb', [], 'both')).toBe('a\nb');
  });
});

describe('文案面', () => {
  it('headline：块数 / 无冲突 / 坏块行号', () => {
    const parse = parseConflicts(TWO_WAY);
    expect(conflictsHeadline(parse)).toBe('1 处冲突');
    expect(conflictsHeadline(parseConflicts('x'))).toBe('没有冲突');
    expect(conflictsHeadline({ ok: false, problem: 'unterminated', line: 7 })).toBe(
      '第 7 行：这个冲突块没有闭合（缺 ======= 或 >>>>>>>）',
    );
  });

  it('problemText 五种都能给出一句话', () => {
    for (const p of [
      'unterminated',
      'missing-separator',
      'nested-start',
      'stray-separator',
      'stray-base',
    ] as const) {
      expect(problemText(p).length).toBeGreaterThan(4);
    }
  });

  it('blockTitle / choiceLabel：空段名回落到「当前 / 传入」', () => {
    const block = first(['<<<<<<<', 'a', '=======', 'b', '>>>>>>>'].join('\n'));
    expect(blockTitle(block)).toBe('第 1 处 · 当前 ↔ 传入');
    expect(choiceLabel(block, 'ours')).toBe('采用 当前');
    expect(choiceLabel(block, 'both')).toBe('保留两边');
    const named = first(TWO_WAY);
    expect(blockTitle(named)).toBe('第 1 处 · HEAD ↔ feature/x');
    expect(choiceLabel(named, 'theirs')).toBe('采用 feature/x');
  });
});
