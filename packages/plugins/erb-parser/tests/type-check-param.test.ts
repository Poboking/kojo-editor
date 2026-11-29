/**
 * ERB 类型诊断（`type-check.ts`）U10「实参↔形参类型对位」单测。
 *
 * 判据红线（BOARD ERBDIAG-TYPE ③）：两侧都必须可证才对位。两轮勘察结论（详见
 * `type-check.ts` 头注 U10 段）：`ARG` / `ARGS` 族前缀类型虽可由槽名归类，但裸名 /
 * 局部 dim 槽类型缺作用域事实，数值→文字列方向受运行期开关门控；本腿输入也不带项目
 * 索引。⇒ 本腿 **parked**：收集器恒空、不产诊断码，族前缀槽这一轮同样不判。
 *
 * 本文件钉 parked 口径：可证实参的用户函数调用点、以及各种不可证实参形态，一律零产出；
 * 防未来误把不可证的形参侧当成可证而上屏。本文件不钉 U8（赋值）/ U9（二元运算）。
 */

import { describe, expect, it } from 'vitest';
import { collectParamTypeDiagnostics, collectTypeCheckDiagnostics } from '../src/type-check';

const runLeg = (text: string, path = 'A.ERB') => collectParamTypeDiagnostics({ path, text });
const runAll = (text: string, path = 'A.ERB') => collectTypeCheckDiagnostics({ path, text });

describe('U10 · parked：可证实参的用户函数调用点零产出', () => {
  it('CALL 形：实参为整数字面量 / 闭合串字面量，形参类型不可证 ⇒ 整条放行', () => {
    const text = '@FOO(NAME)\nRETURN 0\nCALL FOO(1, "x")\n';
    expect(runLeg(text)).toEqual([]);
  });

  it('表达式形：名字(…) 调用 ⇒ 放行', () => {
    const text = '@FOO(NAME)\nRETURN 0\nK = FOO(1, "x")\n';
    expect(runLeg(text)).toEqual([]);
  });

  it('族前缀槽（ARG / ARGS）：类型虽可由前缀归类，本轮 parked 同样零产出 ⇒ 放行', () => {
    expect(runLeg('@FOO(ARG, ARGS)\nRETURN 0\nCALL FOO(1, "x")\n')).toEqual([]);
    expect(runLeg('@FOO(ARG:0, ARGS:1)\nRETURN 0\nK = FOO(2, "y")\n')).toEqual([]);
  });

  it('TRY 系调用面 ⇒ 放行', () => {
    expect(runLeg('@FOO(NAME)\nRETURN 0\nTRYCALL FOO(1)\n')).toEqual([]);
    expect(runLeg('@FOO(NAME)\nRETURN 0\nTRYCCALL FOO(1, "x")\n')).toEqual([]);
  });

  it('入口总装：同一调集既有 type 腿也不产出 U10 码', () => {
    const text = '@FOO(NAME)\nRETURN 0\nCALL FOO(1, "x")\nK = BAR(2)\n';
    expect(runAll(text)).toEqual([]);
  });
});

describe('U10 · 假阳性防线：不可证实参 / 非调用形态 ⇒ 零产出', () => {
  it('实参是复合表达式 / 嵌套调用 / 拼接 / `%变量%` / 下标 ⇒ 放行', () => {
    expect(runLeg('@FOO(NAME)\nRETURN 0\nCALL FOO(A + 1)\n')).toEqual([]);
    expect(runLeg('@FOO(NAME)\nRETURN 0\nCALL FOO(BAZ(1))\n')).toEqual([]);
    expect(runLeg('@FOO(NAME)\nRETURN 0\nCALL FOO("a" + B)\n')).toEqual([]);
    expect(runLeg('@FOO(NAME)\nRETURN 0\nCALL FOO(%X%)\n')).toEqual([]);
    expect(runLeg('@FOO(NAME)\nRETURN 0\nCALL FOO(ARR[0])\n')).toEqual([]);
  });

  it('TRYCALLLIST 族 / 动态拼接形 ⇒ 放行', () => {
    expect(runLeg('@FOO(NAME)\nRETURN 0\nTRYCALLLIST FOO, BAR\n')).toEqual([]);
    expect(runLeg('@FOO(NAME)\nRETURN 0\nCALLFORM "FOO"\n')).toEqual([]);
  });

  it('控制流条件行不判 ⇒ 零产出', () => {
    expect(runLeg('@FOO(NAME)\nRETURN 0\nIF FOO(1, "x")\nENDIF\n')).toEqual([]);
  });

  it('非方言路径 / 空文本 ⇒ 空数组', () => {
    expect(runLeg('@FOO(NAME)\nRETURN 0\nCALL FOO(1)\n', 'README.md')).toEqual([]);
    expect(runLeg('')).toEqual([]);
  });
});
