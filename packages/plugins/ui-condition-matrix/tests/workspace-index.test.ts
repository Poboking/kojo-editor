/**
 * 工作区包索引（workspace-index）单测。
 *
 * kojo1 转译链删除后本模块只剩一条腿，钉三件：
 * ① ERB 方言文件原样进两份索引（显示 / 抽取坐标一致）；
 * ② Kojo 2.0 源 `.kojo` 不被静默吞掉——记一条 problem（2.0 转译尚未接入矩阵）；
 * ③ 其它扩展名不在矩阵可读清单里。
 */

import { describe, expect, it } from 'vitest';
import { parseErbText } from '@kojo/plugin-erb-parser';
import { buildWorkspaceIndex, isWorkspaceMatrixSourceName } from '../src/workspace-index';

const deps = { parseText: parseErbText };

const ERB_TEXT = [
  '@M_KOJO_MESSAGE_COM_K1_1()',
  'IF CFLAG:2 >= 500',
  'PRINTFORM 「你好」',
  'ENDIF',
  '',
].join('\n');

const KOJO_TEXT = ['# 机 少女之梦', '@COM_310', '  「呀……！」'].join('\n');

describe('workspace-index', () => {
  it('源文件判定：Kojo 2.0 源 .kojo 与 ERB 方言（大小写不敏感），其它忽略', () => {
    expect(isWorkspaceMatrixSourceName('a.kojo')).toBe(true);
    expect(isWorkspaceMatrixSourceName('B.KOJO')).toBe(true);
    expect(isWorkspaceMatrixSourceName('C.ERB')).toBe(true);
    expect(isWorkspaceMatrixSourceName('D.erm')).toBe(true);
    expect(isWorkspaceMatrixSourceName('notes.txt')).toBe(false);
    expect(isWorkspaceMatrixSourceName('old.kojo1')).toBe(false);
  });

  it('ERB 方言：两份索引同坐标，文本原文进覆盖表', () => {
    const bundle = buildWorkspaceIndex([{ path: 'D:/ws/pack/A.ERB', text: ERB_TEXT }], deps);

    expect(bundle.erbFiles).toBe(1);
    expect(bundle.kojoFiles).toBe(0);
    expect(bundle.problems).toEqual([]);
    const fn = bundle.displayIndex.files.get('D:/ws/pack/A.ERB')!.functions[0]!;
    expect(fn.startLine).toBe(1);
    expect(fn.startLine).toBe(bundle.extractIndex.files.get('D:/ws/pack/A.ERB')!.functions[0]!.startLine);
    expect(bundle.texts.get('D:/ws/pack/A.ERB')).toBe(ERB_TEXT);
    expect(bundle.displayIndex.byName.defsOf(fn.normalizedName)).toHaveLength(1);
  });

  it('.kojo：不建索引，但记一条 problem（不静默丢文件）', () => {
    const path = 'D:/ws/pack/口上.kojo';
    const bundle = buildWorkspaceIndex([{ path, text: KOJO_TEXT }], deps);

    expect(bundle.kojoFiles).toBe(0);
    expect(bundle.displayIndex.files.has(path)).toBe(false);
    expect(bundle.extractIndex.files.has(path)).toBe(false);
    expect(bundle.problems).toHaveLength(1);
    expect(bundle.problems[0]).toContain('口上.kojo');
    expect(bundle.problems[0]).toContain('2.0');
  });

  it('.kojo 与 ERB 混排：ERB 照常索引，问题清单只点名 2.0 源', () => {
    const bundle = buildWorkspaceIndex(
      [
        { path: 'D:/ws/pack/A.kojo', text: KOJO_TEXT },
        { path: 'D:/ws/pack/B.ERB', text: ERB_TEXT },
      ],
      deps,
    );

    expect(bundle.erbFiles).toBe(1);
    expect(bundle.displayIndex.files.has('D:/ws/pack/B.ERB')).toBe(true);
    expect(bundle.problems).toHaveLength(1);
    expect(bundle.problems[0]).toContain('A.kojo');
  });
});
