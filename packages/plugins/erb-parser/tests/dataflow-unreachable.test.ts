/**
 * ERB 数据流诊断（`dataflow.ts`）U7「不可达代码」单测。
 *
 * 判据红线（BOARD ERBDIAG-FLOW ③）：只报**同层直线可证**的一类——同一块（同层）内
 * `RETURN` 之后还有非空、非注释、非块收束的可执行语句。TRYGOTO / TRYJUMP / TRYCCALL
 * 一族不建边，函数内出现即整函数放行；GOTO/JUMP、分支块内 RETURN、SELECTCASE/CASE、
 * 解析不成句的行、`[SKIPSTART]` 死区一律放行。
 *
 * 本文件只钉 U7；U5 在 `dataflow.test.ts`，U6 在 `dataflow-assign.test.ts`。
 */

import { describe, expect, it } from 'vitest';
import {
  ERB_UNREACHABLE_CODE,
  collectUnreachableCodeDiagnostics,
} from '../src/dataflow';

const run = (text: string, path = 'A.ERB') =>
  collectUnreachableCodeDiagnostics({ path, text });

describe('U7 · 真阳性：同层 RETURN 之后仍有可执行语句 → 报', () => {
  it('直线：RETURN 下一行的语句不可达，warning + 稳定码 + shadow', () => {
    const out = run('@FOO\nRETURN 0\nPRINT X\nRETURN 0\n');
    expect(out).toHaveLength(1);
    expect(out[0]).toMatchObject({
      line: 3,
      severity: 'warning',
      code: ERB_UNREACHABLE_CODE,
      shadow: true,
    });
  });

  it('RETURN 之后连续多条同层语句，逐条报', () => {
    const out = run('@FOO\nRETURN\nX = 1\nY = 2\nRETURN 0\n');
    expect(out).toHaveLength(2);
    expect(out.map((d) => d.line)).toEqual([3, 4]);
  });
});

describe('U7 · 防线：不可证 / 非本单范围 → 不报', () => {
  it('RETURN 在 IF 支内：不影响块外直线语句', () => {
    const text = [
      '@FOO',
      'IF C',
      '  RETURN 0',
      'ENDIF',
      'PRINT X',
      'RETURN 0',
    ].join('\n');
    expect(run(text)).toEqual([]);
  });

  it('GOTO/JUMP 出现即整函数放行（跳转不是返回，本单不判）', () => {
    expect(run('@FOO\nGOTO LABEL\nRETURN 0\nLABEL:\nPRINT X\n')).toEqual([]);
    expect(run('@FOO\nJUMP LABEL\nRETURN 0\nLABEL:\nPRINT X\n')).toEqual([]);
  });

  it('TRYGOTO / TRYJUMP / TRYCCALL 一族不建边 → 整函数放行', () => {
    expect(run('@FOO\nTRYCCALL SOMEFUNC\nRETURN 0\nPRINT X\n')).toEqual([]);
    expect(run('@FOO\nTRYGOTO LABEL\nRETURN 0\nPRINT X\n')).toEqual([]);
    expect(run('@FOO\nTRYJUMP LABEL\nRETURN 0\nPRINT X\n')).toEqual([]);
  });

  it('SELECTCASE / CASE 分支族 → 放行', () => {
    const text = [
      '@FOO',
      'SELECTCASE FLAG',
      'CASE 1',
      '  PRINT X',
      'ENDSELECT',
      'RETURN 0',
    ].join('\n');
    expect(run(text)).toEqual([]);
  });

  it('解析不成确定语句的行 → 放行', () => {
    expect(run('@FOO\nRETURN 0\n%\nRETURN 0\n')).toEqual([]);
  });
});

describe('U7 · 门与隔离', () => {
  it('非方言路径 / 空文本 ⇒ 空数组', () => {
    expect(run('@FOO\nRETURN 0\nPRINT X\n', 'README.md')).toEqual([]);
    expect(run('')).toEqual([]);
  });

  it('产出码独立：不复用 U5 / U6 语义', () => {
    expect(run('@FOO\nRETURN 0\nPRINT X\nRETURN 0\n').map((d) => d.code)).toEqual([
      ERB_UNREACHABLE_CODE,
    ]);
  });
});
