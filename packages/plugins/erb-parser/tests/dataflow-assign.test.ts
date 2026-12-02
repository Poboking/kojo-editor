/**
 * ERB 数据流诊断（`dataflow.ts`）U6「未赋值先读」退役守卫。
 *
 * 判据前提（未赋值先读是缺陷）在本方言引擎语义下不成立：未赋值变量读到数值 0 / 字串 ""
 * 是引擎正常行为。真语料普查 459 命中 / 141 文件，抽样 20 条 19 误报 / 0 真阳 / 1 未决。
 * 收集器永久零产出、永不翻闸；本文件只钉「退役即零产出」这一事实。
 *
 * U5（未使用局部）在 `dataflow.test.ts`；U7（不可达代码）在 `dataflow-unreachable.test.ts`。
 */

import { describe, expect, it } from 'vitest';
import {
  ERB_READ_BEFORE_ASSIGN,
  collectDefiniteAssignmentDiagnostics,
} from '../src/dataflow';

const run = (text: string, path = 'A.ERB') =>
  collectDefiniteAssignmentDiagnostics({ path, text });

describe('退役 · READ_BEFORE_ASSIGN：任何形态都零产出', () => {
  it('旧真阳性形态（声明后未赋值先读）也不报', () => {
    expect(run('@FOO\n#DIM X\nPRINT X\nRETURN 0\n')).toEqual([]);
  });

  it('先赋值后读 / 带初值声明 / 形参 → 零产出', () => {
    expect(run('@FOO\n#DIM X\nX = 1\nPRINT X\nRETURN 0\n')).toEqual([]);
    expect(run('@FOO\n#DIM X = 1\nPRINT X\nRETURN 0\n')).toEqual([]);
    expect(run('@FOO(P)\nPRINT P\nRETURN 0\n')).toEqual([]);
  });

  it('分支 / 循环 / TRY-CATCH / 跳转 / 间接调用 / 存档族 → 零产出', () => {
    const text = [
      '@FOO',
      '#DIM X',
      'IF FLAG == 1',
      '  X = 1',
      'ENDIF',
      'PRINT X',
      'RETURN 0',
    ].join('\n');
    expect(run(text)).toEqual([]);
    expect(run('@FOO\n#DIM X\nTRYCALL SOMEFUNC, X\nRETURN 0\n')).toEqual([]);
    expect(run('@FOO\n#DIM X\nLOADDATA X\nRETURN 0\n')).toEqual([]);
  });

  it('真语料误报惯用法：FOR 计数器 / SPLIT·REGEXPMATCH 输出槽 / VARSET 复位 / DATAFORM 三态 / 守卫标志 ⇒ 零产出', () => {
    const forText = ['@FOO', '#DIM CNT', 'FOR CNT, 1, 10, 1', '  PRINT CNT', 'NEXT', 'RETURN 0'].join('\n');
    expect(run(forText)).toEqual([]);
    const splitText = ['@FOO', '#DIMS ARR', 'SPLIT SRC, ",", ARR', 'PRINT ARR:0', 'RETURN 0'].join('\n');
    expect(run(splitText)).toEqual([]);
    const regexpText = ['@FOO', '#DIM MATCH', 'REGEXPMATCH SRC, "\\d+", MATCH, RESULT', 'PRINT MATCH', 'RETURN 0'].join('\n');
    expect(run(regexpText)).toEqual([]);
    const varsetText = ['@FOO', '#DIM FLAG', 'VARSET FLAG', 'IF !FLAG', '  PRINT X', 'ENDIF', 'RETURN 0'].join('\n');
    expect(run(varsetText)).toEqual([]);
    const dataformText = ['@FOO', '#DIM LINETEXT', 'DATAFORM LINETEXT', 'PRINTFORML %LINETEXT%', 'RETURN 0'].join('\n');
    expect(run(dataformText)).toEqual([]);
    const guardText = ['@FOO', '#DIM GID', 'IF !GID', '  PRINT X', 'ENDIF', 'RETURN 0'].join('\n');
    expect(run(guardText)).toEqual([]);
  });

  it('非方言路径 / 空文本 ⇒ 空数组', () => {
    expect(run('@FOO\n#DIM X\nPRINT X\nRETURN 0\n', 'README.md')).toEqual([]);
    expect(run('')).toEqual([]);
  });

  it('退役码仍登记在闭集（不与 U5/U7 复用）', () => {
    expect(ERB_READ_BEFORE_ASSIGN).toBe('ERB_READ_BEFORE_ASSIGN');
  });
});
