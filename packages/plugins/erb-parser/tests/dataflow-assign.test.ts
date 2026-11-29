/**
 * ERB 数据流诊断（`dataflow.ts`）U6「未赋值先读」（definite assignment）单测。
 *
 * 判据红线（BOARD ERBDIAG-FLOW ②）：候选只限「函数内 `#DIM` 且声明行无初值」的标量；
 * 只报**读发生在本函数内、且此前没有任何必经赋值**的位置。任一汇合点不可证即放行
 * （分支 / 循环 / TRY-CATCH / 跳转 / 间接调用 / 存档族 / 插值 / 解析不成句的行）。
 *
 * 本文件只钉 U6；U5（未使用局部）在 `dataflow.test.ts`，U7（不可达代码）不在本单。
 */

import { describe, expect, it } from 'vitest';
import {
  ERB_READ_BEFORE_ASSIGN,
  collectDefiniteAssignmentDiagnostics,
} from '../src/dataflow';

const run = (text: string, path = 'A.ERB') =>
  collectDefiniteAssignmentDiagnostics({ path, text });

describe('U6 · 真阳性：无必经赋值就被读 → 报', () => {
  it('直线：声明后未赋值先读 → warning + 稳定码 + shadow + 列区间落在记号上', () => {
    const out = run('@FOO\n#DIM X\nPRINT X\nRETURN 0\n');
    expect(out).toHaveLength(1);
    expect(out[0]).toMatchObject({
      line: 3,
      severity: 'warning',
      code: ERB_READ_BEFORE_ASSIGN,
      shadow: true,
      startColumn: 7,
      endColumn: 8,
    });
    expect(out[0]!.message).toContain('X');
  });

  it('赋值在读取之后：读的那一行仍报', () => {
    const out = run('@FOO\n#DIM X\nPRINT X\nX = 1\nRETURN 0\n');
    expect(out).toHaveLength(1);
    expect(out[0]!.line).toBe(3);
  });
});

describe('U6 · 假阳性防线：已有必经赋值 / 不可证汇合点 → 不报', () => {
  it('先赋值后读 → 不报', () => {
    expect(run('@FOO\n#DIM X\nX = 1\nPRINT X\nRETURN 0\n')).toEqual([]);
  });

  it('声明行带初值 → 视为已赋值，不报', () => {
    expect(run('@FOO\n#DIM X = 1\nPRINT X\nRETURN 0\n')).toEqual([]);
  });

  it('形参 → 视为已赋值，不报', () => {
    expect(run('@FOO(P)\nPRINT P\nRETURN 0\n')).toEqual([]);
  });

  it('分支汇合：只在 IF 支赋值，块外读到 → 不可证，放行', () => {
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
  });

  it('同一分支内先赋值后读 → 不报', () => {
    const text = [
      '@FOO',
      '#DIM X',
      'IF FLAG == 1',
      '  X = 1',
      '  PRINT X',
      'ENDIF',
      'RETURN 0',
    ].join('\n');
    expect(run(text)).toEqual([]);
  });

  it('循环体赋值，块外读到 → 零次迭代不可证，放行', () => {
    const text = [
      '@FOO',
      '#DIM X',
      'FOR I = 0 TO 9',
      '  X = 1',
      'NEXT',
      'PRINT X',
      'RETURN 0',
    ].join('\n');
    expect(run(text)).toEqual([]);
  });

  it('TRY/CATCH 汇合 → 放行', () => {
    const text = [
      '@FOO',
      '#DIM X',
      'TRYCCALL SOMEFUNC',
      '  X = 1',
      'CATCH',
      'ENDCATCH',
      'PRINT X',
      'RETURN 0',
    ].join('\n');
    expect(run(text)).toEqual([]);
  });

  it('间接调用（CALLFORM / TRYCALL）之后 → 放行', () => {
    expect(run('@FOO\n#DIM X\nCALLFORM "PREFIX" + X\nRETURN 0\n')).toEqual([]);
    expect(run('@FOO\n#DIM X\nTRYCALL SOMEFUNC, X\nRETURN 0\n')).toEqual([]);
  });

  it('存档装载族列名 → 放行', () => {
    expect(run('@FOO\n#DIM X\nLOADDATA X\nRETURN 0\n')).toEqual([]);
    expect(run('@FOO\n#DIM X\nSAVEDATA X\nRETURN 0\n')).toEqual([]);
  });

  it('`%X%` 成对展开 / 插值串内引用 → 放行', () => {
    expect(run('@FOO\n#DIM X\nPRINTFORMW %X%\nRETURN 0\n')).toEqual([]);
    expect(run('@FOO\n#DIM X\nPRINTFORM @"msg %X% end"\nRETURN 0\n')).toEqual([]);
  });

  it('GOTO/JUMP 跨层跳转之后 → 放行', () => {
    const text = ['@FOO', '#DIM X', 'GOTO LABEL', 'LABEL:', 'PRINT X', 'RETURN 0'].join('\n');
    expect(run(text)).toEqual([]);
  });
});

describe('U6 · 作用域与门', () => {
  it('顶层 / 函数外声明不判', () => {
    expect(run('#DIM GX\n@FOO\nPRINT GX\nRETURN 0\n')).toEqual([]);
  });

  it('跨函数同名不猜：F1 未赋值先读，F2 有赋值不救 F1', () => {
    const text = [
      '@ONE',
      '#DIM SAME',
      'PRINT SAME',
      'RETURN 0',
      '@TWO',
      '#DIM SAME',
      'SAME = 1',
      'PRINT SAME',
      'RETURN 0',
    ].join('\n');
    const out = run(text);
    expect(out).toHaveLength(1);
    expect(out[0]!.line).toBe(3);
    expect(out[0]!.message).toContain('SAME');
  });

  it('非方言路径 / 空文本 ⇒ 空数组', () => {
    expect(run('@FOO\n#DIM X\nPRINT X\nRETURN 0\n', 'README.md')).toEqual([]);
    expect(run('')).toEqual([]);
  });

  it('产出码不与 U5 复用：本腿只出 ERB_READ_BEFORE_ASSIGN', () => {
    expect(run('@FOO\n#DIM X\nPRINT X\nRETURN 0\n').map((d) => d.code)).toEqual([
      ERB_READ_BEFORE_ASSIGN,
    ]);
  });
});
