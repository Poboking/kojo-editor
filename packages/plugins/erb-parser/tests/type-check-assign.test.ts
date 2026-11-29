/**
 * ERB 类型诊断（`type-check.ts`）U8「赋值类型不符」单测。
 *
 * 判据红线（BOARD ERBDIAG-TYPE ①）：只报**可证常量形态**——
 * 左值类型来自本文件既有 `#DIM` 族声明真源；右值只认整/浮点字面量、闭合字符串字面量、
 * 以及类型已知的变量。两类：字串变量塞数值、数值变量塞字串；整数 ↔ 浮点互赋不报。
 * 任一侧不可证（表达式 / 调用 / 拼接 / 下标 / 插值 / 未知类型 / REF / DYNAMIC / 数组 /
 * 同名歧义）整条放行。产出一律 `shadow: true`，新码不复用既有语义。
 *
 * 本文件只钉 U8 赋值；U9（二元运算）/ U10（实参↔形参）不在本单。
 */

import { describe, expect, it } from 'vitest';
import {
  ERB_ASSIGN_NUM_FROM_STRING,
  ERB_ASSIGN_STR_FROM_NUMBER,
  collectTypeCheckDiagnostics,
} from '../src/type-check';

const run = (text: string, path = 'A.ERB') => collectTypeCheckDiagnostics({ path, text });

describe('U8 · 真阳性：可证的类型错位 → 报', () => {
  it('字串变量 = 整数字面量 → warning + 稳定码 + shadow，波浪线落在右值上', () => {
    const out = run('@FOO\n#DIMS S\nS = 1\nRETURN 0\n');
    expect(out).toHaveLength(1);
    expect(out[0]).toMatchObject({
      line: 3,
      severity: 'warning',
      code: ERB_ASSIGN_STR_FROM_NUMBER,
      shadow: true,
      startColumn: 5,
      endColumn: 6,
    });
    expect(out[0]!.message).toContain('S');
  });

  it('字串变量 = 浮点字面量 → 同一条码', () => {
    const out = run('@FOO\n#DIMS S\nS = 1.5\nRETURN 0\n');
    expect(out).toHaveLength(1);
    expect(out[0]!.code).toBe(ERB_ASSIGN_STR_FROM_NUMBER);
    expect(out[0]!.startColumn).toBe(5);
    expect(out[0]!.endColumn).toBe(8);
  });

  it('#DIM 数值变量 = 闭合字符串字面量 → 另一条码', () => {
    const out = run('@FOO\n#DIM I\nI = "abc"\nRETURN 0\n');
    expect(out).toHaveLength(1);
    expect(out[0]).toMatchObject({
      line: 3,
      severity: 'warning',
      code: ERB_ASSIGN_NUM_FROM_STRING,
      shadow: true,
      startColumn: 5,
      endColumn: 10,
    });
    expect(out[0]!.message).toContain('I');
  });

  it('#DIMF 浮点变量 = 闭合字符串字面量 → 数值侧同一条码', () => {
    const out = run('@FOO\n#DIMF F\nF = "x"\nRETURN 0\n');
    expect(out).toHaveLength(1);
    expect(out[0]!.code).toBe(ERB_ASSIGN_NUM_FROM_STRING);
  });

  it('右值是类型已知的变量：字串 ← 数值变量 → 报', () => {
    const text = ['@FOO', '#DIMS S', '#DIM I', 'S = I', 'RETURN 0'].join('\n');
    const out = run(text);
    expect(out).toHaveLength(1);
    expect(out[0]!.code).toBe(ERB_ASSIGN_STR_FROM_NUMBER);
    expect(out[0]!.startColumn).toBe(5);
    expect(out[0]!.endColumn).toBe(6);
  });

  it('右值是类型已知的变量：数值 ← 字串变量 → 报', () => {
    const text = ['@FOO', '#DIM I', '#DIMS S', 'I = S', 'RETURN 0'].join('\n');
    const out = run(text);
    expect(out).toHaveLength(1);
    expect(out[0]!.code).toBe(ERB_ASSIGN_NUM_FROM_STRING);
  });

  it('顶层 / 函数外声明的变量照样判', () => {
    const out = run('#DIMS G\nG = 2\n');
    expect(out).toHaveLength(1);
    expect(out[0]!.code).toBe(ERB_ASSIGN_STR_FROM_NUMBER);
  });
});

describe('U8 · 假阳性防线：同类型 / 不可证形态 → 不报', () => {
  it('数值 = 整数、字串 = 字串 → 不报', () => {
    expect(run('@FOO\n#DIM I\nI = 1\nRETURN 0\n')).toEqual([]);
    expect(run('@FOO\n#DIMS S\nS = "abc"\nRETURN 0\n')).toEqual([]);
  });

  it('整数 ↔ 浮点互赋（#DIM ↔ #DIMF）→ 同属数值口径，不报', () => {
    expect(run('@FOO\n#DIM I\n#DIMF F\nI = F\nRETURN 0\n')).toEqual([]);
    expect(run('@FOO\n#DIMF F\n#DIM I\nF = I\nRETURN 0\n')).toEqual([]);
    expect(run('@FOO\n#DIMF F\nF = 1.5\nRETURN 0\n')).toEqual([]);
  });

  it('右值是算术表达式 / 拼接 → 放行', () => {
    expect(run('@FOO\n#DIMS S\nS = 1 + 2\nRETURN 0\n')).toEqual([]);
    expect(run('@FOO\n#DIMS S\nS = A + B\nRETURN 0\n')).toEqual([]);
    expect(run('@FOO\n#DIMS S\nS = "a" + B\nRETURN 0\n')).toEqual([]);
  });

  it('右值是函数调用 / 下标 / 成员访问 → 放行', () => {
    expect(run('@FOO\n#DIMS S\nS = FUNC()\nRETURN 0\n')).toEqual([]);
    expect(run('@FOO\n#DIMS S\nS = ARR[0]\nRETURN 0\n')).toEqual([]);
    expect(run('@FOO\n#DIMS S\nS = A:B\nRETURN 0\n')).toEqual([]);
  });

  it('右值是格式化串 / `%NAME%` 展开 / 插值 → 放行', () => {
    expect(run('@FOO\n#DIMS S\nS = @"msg %1%"\nRETURN 0\n')).toEqual([]);
    expect(run('@FOO\n#DIMS S\nS = %X%\nRETURN 0\n')).toEqual([]);
  });

  it('左值未在本文件声明（未定义名 / 形参）→ 类型不可证，放行', () => {
    expect(run('@FOO\nX = 1\nRETURN 0\n')).toEqual([]);
    expect(run('@FOO(P)\nP = 1\nRETURN 0\n')).toEqual([]);
  });

  it('同名在本文件声明两次且类型口径冲突 → 歧义，放行', () => {
    expect(run('#DIMS X\n#DIM X\nX = 1\n')).toEqual([]);
  });

  it('声明带 REF / DYNAMIC 等修饰词 → 别名 / 动态形态不可证，放行', () => {
    expect(run('@FOO\n#DIM REF R\nR = "x"\nRETURN 0\n')).toEqual([]);
    expect(run('@FOO\n#DIM DYNAMIC A\nA = 1\nRETURN 0\n')).toEqual([]);
  });

  it('数组声明 / 数组元素写位 → 元素级类型不判，放行', () => {
    expect(run('@FOO\n#DIM A[10]\nA[0] = 1\nRETURN 0\n')).toEqual([]);
  });

  it('复合赋值（+= / -= …）→ 运算后类型不可证，放行', () => {
    expect(run('@FOO\n#DIMS S\nS += "x"\nRETURN 0\n')).toEqual([]);
    expect(run('@FOO\n#DIM I\nI += 1\nRETURN 0\n')).toEqual([]);
  });

  it('右值是类型未知的变量 → 放行', () => {
    expect(run('@FOO\n#DIMS S\nS = UNKNOWN\nRETURN 0\n')).toEqual([]);
  });

  it('控制流条件行 / 循环头不按赋值句判 → 放行', () => {
    expect(run('@FOO\n#DIMS S\nIF S == 1\nENDIF\nRETURN 0\n')).toEqual([]);
    expect(run('@FOO\n#DIM I\nFOR I = 0 TO 9\nNEXT\nRETURN 0\n')).toEqual([]);
  });

  it('非方言路径 / 空文本 ⇒ 空数组', () => {
    expect(run('@FOO\n#DIMS S\nS = 1\nRETURN 0\n', 'README.md')).toEqual([]);
    expect(run('')).toEqual([]);
  });

  it('本腿只出两枚新码，不复用既有语义', () => {
    const out = run('@FOO\n#DIMS S\nS = 1\n#DIM I\nI = "x"\nRETURN 0\n');
    expect(out.map((d) => d.code)).toEqual([
      ERB_ASSIGN_STR_FROM_NUMBER,
      ERB_ASSIGN_NUM_FROM_STRING,
    ]);
  });
});
