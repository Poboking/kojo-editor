/**
 * PRINTFORM 族 `%N%` 占位符与实参对账（ERBDIAG-FMT · U3）单测——纯函数。
 *
 * 钉死判据（判据真源在 `src/form-placeholders.ts` 头注；本文件只投影形状）：
 * (a) 缺参：占位符序号 > 实参数 → 报；
 * (b) 多余实参：实参数 > 被引用的最大序号 → 报；
 * (c) 断号：被引用序号在 1..max 内不连续 → 报；
 * (d) 越界：序号为 0（非 1 基）→ 报；
 * (e) `%N:M%` 宽度形：M 是宽度，不占第二个实参；
 * (f) 两种形态混用：`%1%` 与 `%1:4%` 指向同一实参，不重复计数；
 * (g) 全静态 fail-open：命名插值 `%NAME%` / `{…}` / 表达式实参 / 未闭合等一律不报。
 *
 * 所有产出 `shadow: true`（治理落地前不上屏）。
 */
import { describe, expect, it } from 'vitest';
import {
  ERB_FORM_PLACEHOLDER_EXTRA,
  ERB_FORM_PLACEHOLDER_GAP,
  ERB_FORM_PLACEHOLDER_INDEX,
  ERB_FORM_PLACEHOLDER_MISSING,
  collectFormPlaceholderDiagnostics,
} from '../src/form-placeholders';

const run = (text: string, path = 'A.ERB') => collectFormPlaceholderDiagnostics({ path, text });

describe('占位符对账 · 可证错误（正例）', () => {
  it('缺参：`%2%` 没有对应实参 → MISSING，range 落在占位符上', () => {
    const out = run('PRINTFORM "%1% と %2%", NAME\n');
    expect(out).toHaveLength(1);
    expect(out[0]!).toMatchObject({
      line: 1,
      severity: 'warning',
      code: ERB_FORM_PLACEHOLDER_MISSING,
      shadow: true,
    });
    expect(out[0]!.message).toContain('2');
    // `%2%` 起于第 18 列（1 基），`%2%` 占 3 码元 ⇒ 结束列 21（不含）
    expect(out[0]!.startColumn).toBe(18);
    expect(out[0]!.endColumn).toBe(21);
  });

  it('多余实参：格式只用到第 1 位，却给了 2 个实参 → EXTRA', () => {
    const out = run('PRINTFORM "%1%", NAME, OTHER\n');
    expect(out).toHaveLength(1);
    expect(out[0]!.code).toBe(ERB_FORM_PLACEHOLDER_EXTRA);
    expect(out[0]!.shadow).toBe(true);
    expect(out[0]!.message).toContain('2');
  });

  it('断号：引用 {1,3} 缺第 2 位 → GAP', () => {
    const out = run('PRINTFORM "%1% %3%", A, B, C\n');
    expect(out).toHaveLength(1);
    expect(out[0]!.code).toBe(ERB_FORM_PLACEHOLDER_GAP);
    expect(out[0]!.message).toContain('2');
  });

  it('越界：`%0%` 不是 1 基序号 → INDEX_INVALID', () => {
    const out = run('PRINTFORM "%0%", A\n');
    expect(out).toHaveLength(1);
    expect(out[0]!.code).toBe(ERB_FORM_PLACEHOLDER_INDEX);
    expect(out[0]!.shadow).toBe(true);
  });
});

describe('占位符对账 · 计数纪律', () => {
  it('尾逗号是空书写尾巴：不占实参位，零诊断', () => {
    expect(run('PRINTFORM "%1%", A,\n')).toEqual([]);
  });

  it('中间空槽照样占位：`A, , C` 算 3 个实参，第 2 位悬空仍报断号', () => {
    const out = run('PRINTFORM "%1% %3%", A, , C\n');
    expect(out).toHaveLength(1);
    expect(out[0]!.code).toBe(ERB_FORM_PLACEHOLDER_GAP);
  });

  it('多枚缺参逐枚各报一条', () => {
    const out = run('PRINTFORM "%1% %2% %3%", A\n');
    expect(out).toHaveLength(2);
    expect(out.every((d) => d.code === ERB_FORM_PLACEHOLDER_MISSING)).toBe(true);
  });

  it('断号与多余实参同时成立：两条互不吞并', () => {
    const out = run('PRINTFORM "%1% %3%", A, B, C, D\n');
    expect(out).toHaveLength(2);
    expect(out.map((d) => d.code).sort()).toEqual(
      [ERB_FORM_PLACEHOLDER_EXTRA, ERB_FORM_PLACEHOLDER_GAP].sort(),
    );
  });
});

describe('占位符对账 · 宽度形与混用（不误计数）', () => {
  it('`%1:4%` 的宽度 4 不算第二个实参：1 个实参对账通过，零诊断', () => {
    expect(run('PRINTFORM "%1:4%", A\n')).toEqual([]);
  });

  it('混用 `%1%` 与 `%1:4%` 指向同一实参：不重复计数，零诊断', () => {
    expect(run('PRINTFORM "%1% / %1:4%", A\n')).toEqual([]);
  });

  it('两位实参、`%1%` + `%2:4%` 对账通过', () => {
    expect(run('PRINTFORM "%1% %2:4%", A, B\n')).toEqual([]);
  });

  it('宽度形同样参与缺参判定：`%2:4%` 缺第 2 参 → MISSING', () => {
    const out = run('PRINTFORM "%1% %2:4%", A\n');
    expect(out).toHaveLength(1);
    expect(out[0]!.code).toBe(ERB_FORM_PLACEHOLDER_MISSING);
  });
});

describe('全静态 fail-open（反例：一律零诊断）', () => {
  it('命名插值 `%NAME%` / 族:名占位符 → 不报', () => {
    expect(run('PRINTFORMW %CALLNAME:TARGET%\n')).toEqual([]);
    expect(run('PRINTFORM "%1% %NAME%", A\n')).toEqual([]);
  });

  it('花括号插值 `{…}` → 不报', () => {
    expect(run('PRINTFORM [{A}]\n')).toEqual([]);
    expect(run('PRINTFORM "%1% {A}", A\n')).toEqual([]);
  });

  it('表达式实参（拼接 / 运算 / 函数调用 / 下标）→ 整条不报', () => {
    expect(run('PRINTFORM "%1%", A + B\n')).toEqual([]);
    expect(run('PRINTFORM "%1%", FOO(1)\n')).toEqual([]);
    expect(run('PRINTFORM "%1%", ARR[0]\n')).toEqual([]);
    expect(run('PRINTFORM "%1%", A & B\n')).toEqual([]);
  });

  it('无占位符的纯文本 / 无格式占位符 → 不报（实参再多也不猜）', () => {
    expect(run('PRINTFORMW 今日は晴れ\n')).toEqual([]);
    expect(run('PRINTFORMW 台词, A, B\n')).toEqual([]);
  });

  it('未闭合引号 / 未闭合占位符 → 不报', () => {
    expect(run('PRINTFORM "%1%, A\n')).toEqual([]);
    expect(run('PRINTFORM "%1, A\n')).toEqual([]);
  });

  it('非 PRINTFORM 族语句 / 非方言路径 / 注释行 / 死区 → 不报', () => {
    expect(run('CALL FOO, 1, 2\n')).toEqual([]);
    expect(run('PRINTFORM "%1%", A\n', 'A.kojo')).toEqual([]);
    expect(run('; PRINTFORM "%1%", A, B\n')).toEqual([]);
    expect(run('[SKIPSTART]\nPRINTFORM "%1%", A, B\n[SKIPEND]\n')).toEqual([]);
  });

  it('宽度位不是数字（`%1:X%`）→ 不可证，不报', () => {
    expect(run('PRINTFORM "%1:X%", A\n')).toEqual([]);
  });
});
