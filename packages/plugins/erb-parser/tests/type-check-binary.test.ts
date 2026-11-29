/**
 * ERB 类型诊断（`type-check.ts`）U9「二元运算两侧类型」单测。
 *
 * 判据红线（BOARD ERBDIAG-TYPE ②）：一枚顶层二元运算、**两侧都可证**（字面量或类型已知
 * 的变量）才判。口径：
 * - 算术 `- * / %` 与位运算 `& | ^ << >>` 只收数值；文字列操作数 ⇒ 报；
 * - 比较 `== != < > <= >=` 同类放行，跨类（数值 ↔ 文字列）才报；
 * - `+` 同类可加可拼，跨类不可证 ⇒ 放行；`&&` / `||` 复合整条放行。
 * 任一侧不可证（调用 / 下标 / 成员 / 拼接 / 插值 / 未知类型 / REF / DYNAMIC / 数组 /
 * 同名歧义 / 括号嵌套 / 多运算符）整条放行。控制流条件行不判。产出一律 `shadow: true`，
 * 新码与 U8 赋值语义不重叠。
 *
 * 本文件只钉 U9 二元运算；U8（赋值）/ U10（实参↔形参）不在本单。
 */

import { describe, expect, it } from 'vitest';
import {
  ERB_ARITHMETIC_WITH_STRING,
  ERB_COMPARE_CROSS_TYPE,
  collectTypeCheckDiagnostics,
} from '../src/type-check';

const run = (text: string, path = 'A.ERB') => collectTypeCheckDiagnostics({ path, text });

describe('U9 · 真阳性：两侧可证的跨类运算 → 报', () => {
  it('文字列做减法 → 算术吃文字列，波浪线落在文字列操作数上', () => {
    const out = run('@FOO\n#DIMS S\n#DIM I\nI = S - 1\nRETURN 0\n');
    expect(out).toHaveLength(1);
    expect(out[0]).toMatchObject({
      line: 4,
      severity: 'warning',
      code: ERB_ARITHMETIC_WITH_STRING,
      shadow: true,
      startColumn: 5,
      endColumn: 6,
    });
    expect(out[0]!.message).toContain('S');
  });

  it('文字列 × 文字列 → 算术吃文字列', () => {
    const out = run('@FOO\n#DIMS A\n#DIMS B\nC = A * B\nRETURN 0\n');
    expect(out).toHaveLength(1);
    expect(out[0]!.code).toBe(ERB_ARITHMETIC_WITH_STRING);
    expect(out[0]!.startColumn).toBe(5);
    expect(out[0]!.endColumn).toBe(6);
  });

  it('位运算吃文字列 → 算术吃文字列', () => {
    const out = run('@FOO\n#DIMS S\n#DIM I\nI = S & 1\nRETURN 0\n');
    expect(out).toHaveLength(1);
    expect(out[0]!.code).toBe(ERB_ARITHMETIC_WITH_STRING);
  });

  it('数值减文字列 → 算术吃文字列', () => {
    const out = run('@FOO\n#DIM I\n#DIMS S\nI = 1 - S\nRETURN 0\n');
    expect(out).toHaveLength(1);
    expect(out[0]!.code).toBe(ERB_ARITHMETIC_WITH_STRING);
  });

  it('跨类大小比较（数值 < 文字列）→ 跨类比较', () => {
    const out = run('@FOO\n#DIM I\n#DIMS S\nEQ = I < S\nRETURN 0\n');
    expect(out).toHaveLength(1);
    expect(out[0]!).toMatchObject({
      line: 4,
      severity: 'warning',
      code: ERB_COMPARE_CROSS_TYPE,
      shadow: true,
      startColumn: 6,
      endColumn: 7,
    });
  });

  it('跨类相等比较（文字列 == 数值）→ 跨类比较', () => {
    const out = run('@FOO\n#DIMS S\n#DIM I\nEQ = S == I\nRETURN 0\n');
    expect(out).toHaveLength(1);
    expect(out[0]!.code).toBe(ERB_COMPARE_CROSS_TYPE);
  });

  it('文字列取模 → 算术吃文字列', () => {
    const out = run('@FOO\n#DIMS S\nEQ = S % 3\nRETURN 0\n');
    expect(out).toHaveLength(1);
    expect(out[0]!.code).toBe(ERB_ARITHMETIC_WITH_STRING);
  });
});

describe('U9 · 假阳性防线：同类 / 不可证形态 → 不报', () => {
  it('数值 + 数值、文字列 + 文字列（拼接）→ 不报', () => {
    expect(run('@FOO\n#DIM I\n#DIM J\nK = I + J\nRETURN 0\n')).toEqual([]);
    expect(run('@FOO\n#DIMS A\n#DIMS B\nK = A + B\nRETURN 0\n')).toEqual([]);
  });

  it('`+` 跨类（数值 ↔ 文字列）不可证 → 放行', () => {
    expect(run('@FOO\n#DIM I\n#DIMS S\nK = I + S\nRETURN 0\n')).toEqual([]);
  });

  it('数值 - 数值、同类大小比较 / 相等比较 → 不报', () => {
    expect(run('@FOO\n#DIM I\n#DIM J\nK = I - J\nRETURN 0\n')).toEqual([]);
    expect(run('@FOO\n#DIM I\n#DIM J\nK = I < J\nRETURN 0\n')).toEqual([]);
    expect(run('@FOO\n#DIMS A\n#DIMS B\nK = A == B\nRETURN 0\n')).toEqual([]);
  });

  it('任一侧是未知变量 → 放行', () => {
    expect(run('@FOO\n#DIMS S\nK = S - UNKNOWN\nRETURN 0\n')).toEqual([]);
  });

  it('函数调用 / 下标 / `%NAME%` 展开 → 放行', () => {
    expect(run('@FOO\nK = FUNC(A, B)\nRETURN 0\n')).toEqual([]);
    expect(run('@FOO\nK = ARR[0] - 1\nRETURN 0\n')).toEqual([]);
    expect(run('@FOO\nK = %X% - 1\nRETURN 0\n')).toEqual([]);
  });

  it('`&&` / `||` 逻辑复合、括号嵌套、多运算符 → 放行', () => {
    expect(run('@FOO\n#DIM I\n#DIM J\nK = I > 1 && J < 2\nRETURN 0\n')).toEqual([]);
    expect(run('@FOO\n#DIM I\n#DIM J\nK = (I + J) * 2\nRETURN 0\n')).toEqual([]);
    expect(run('@FOO\n#DIM I\n#DIM J\nK = I + J - 1\nRETURN 0\n')).toEqual([]);
  });

  it('控制流条件行不判 → 放行', () => {
    expect(run('@FOO\n#DIM I\n#DIMS S\nIF I == S\nENDIF\nRETURN 0\n')).toEqual([]);
  });

  it('`*` 跨类 = 引擎文字列重复（文字列 × 数值 / 数值 × 文字列）→ 放行', () => {
    expect(run('@FOO\nK = "装飾/月/爪/" * 3\nRETURN 0\n')).toEqual([]);
    expect(run('@FOO\nK = 3 * "装飾/月/爪/"\nRETURN 0\n')).toEqual([]);
    expect(run('@FOO\n#DIMS S\n#DIM I\nK = S * I\nRETURN 0\n')).toEqual([]);
    expect(run('@FOO\n#DIMS S\n#DIM I\nK = I * S\nRETURN 0\n')).toEqual([]);
  });

  it('非方言路径 / 空文本 ⇒ 空数组', () => {
    expect(run('@FOO\n#DIM I\n#DIMS S\nEQ = I < S\nRETURN 0\n', 'README.md')).toEqual([]);
    expect(run('')).toEqual([]);
  });

  it('本腿两枚新码与 U8 赋值码不混用', () => {
    const out = run(
      '@FOO\n#DIMS S\nS = 1\n#DIM I\nEQ = I < S\nRETURN 0\n',
    );
    expect(out.map((d) => d.code)).toEqual([
      'ERB_ASSIGN_STR_FROM_NUMBER',
      ERB_COMPARE_CROSS_TYPE,
    ]);
  });
});
