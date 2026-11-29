/**
 * 语义诊断快修（ERBDIAG-REFAC 卡 ② · U13）单测——纯函数闭环。
 *
 * 口径与 `structure-fix.test.ts` 同一条：每条有快修的用例都跑闭环——改完复检，被认领的
 * 那条波浪线必须消失；只断言「生成了 edits」不算修好。无快修的码位逐条钉死「一条动作
 * 都不给」（空壳冒充覆盖 = 红）。
 *
 * 处置决定（判据真源在 `src/structure-fix.ts` 末尾「语义诊断快修」节头注）：
 * - 有快修：`ERB_FORM_PLACEHOLDER_EXTRA`（删尾部多余实参）、`ERB_UNUSED_LOCAL_DIM`（删未使用声明行）；
 * - 无快修：MISSING / GAP / INDEX / LABEL_TARGET_MISSING / UNREACHABLE_CODE；
 * - 退役：READ_BEFORE_ASSIGN（判据前提不成立，收集器永久零产出，只剩合成件零动作守卫）。
 */
import { describe, expect, it } from 'vitest';
import type { LineDecoration } from '@kojo/plugin-api';
import { applySemanticFix, buildSemanticFixes } from '../src/structure-fix';
import {
  ERB_FORM_PLACEHOLDER_EXTRA,
  ERB_FORM_PLACEHOLDER_GAP,
  ERB_FORM_PLACEHOLDER_INDEX,
  ERB_FORM_PLACEHOLDER_MISSING,
  collectFormPlaceholderDiagnostics,
} from '../src/form-placeholders';
import { ERB_LABEL_TARGET_MISSING } from '../src/label-targets';
import {
  ERB_READ_BEFORE_ASSIGN,
  ERB_UNREACHABLE_CODE,
  ERB_UNUSED_LOCAL_DIM,
  collectDataflowDiagnostics,
  collectDefiniteAssignmentDiagnostics,
  collectUnreachableCodeDiagnostics,
} from '../src/dataflow';

const PATH = 'A.ERB';
const L = (...lines: string[]): string => lines.join('\n');

function formOf(text: string): LineDecoration[] {
  return collectFormPlaceholderDiagnostics({ path: PATH, text });
}

function codesOf(decos: readonly LineDecoration[]): string[] {
  return decos.map((d) => d.code ?? '');
}

/* ============================== 有快修 · 多余实参 ============================== */

describe('buildSemanticFixes · ERB_FORM_PLACEHOLDER_EXTRA', () => {
  it('尾部多余实参整批删掉：一次编辑只留被引用的实参，复检 EXTRA 为零', () => {
    const text = 'PRINTFORM "%1%", NAME, OTHER';
    const decos = formOf(text);
    expect(codesOf(decos)).toEqual([ERB_FORM_PLACEHOLDER_EXTRA]);

    const fixes = buildSemanticFixes(text, 1, decos, PATH);
    expect(fixes).toHaveLength(1);
    expect(fixes[0]!.diagnostic).toEqual(decos[0]!);

    const applied = applySemanticFix(text, fixes[0]!);
    expect(applied).toBe('PRINTFORM "%1%", NAME');
    // 闭环：改完同一条码复检为零，也没冒出 MISSING / GAP / INDEX
    const after = formOf(applied);
    expect(codesOf(after)).toEqual([]);
  });

  it('多枚尾部多余：B、C 在同一次编辑内一起删（不留「修完还红」的尾巴）', () => {
    const text = 'PRINTFORM "%1%", A, B, C';
    const decos = formOf(text);
    expect(codesOf(decos)).toEqual([ERB_FORM_PLACEHOLDER_EXTRA]);

    const fixes = buildSemanticFixes(text, 1, decos, PATH);
    expect(fixes).toHaveLength(1);
    const applied = applySemanticFix(text, fixes[0]!);
    expect(applied).toBe('PRINTFORM "%1%", A');
    expect(codesOf(formOf(applied))).toEqual([]);
  });

  it('配对闸：错行 / 错码 / 空诊断集 ⇒ 零动作（code+行精确应答，不近似）', () => {
    const text = 'PRINTFORM "%1%", NAME, OTHER';
    const decos = formOf(text);
    expect(buildSemanticFixes(text, 2, decos, PATH)).toEqual([]);
    expect(buildSemanticFixes(text, 1, [{ ...decos[0]!, code: ERB_FORM_PLACEHOLDER_MISSING }], PATH)).toEqual([]);
    expect(buildSemanticFixes(text, 1, [], PATH)).toEqual([]);
  });
});

/* ============================== 有快修 · 未使用局部 #DIM ============================== */

describe('buildSemanticFixes · ERB_UNUSED_LOCAL_DIM', () => {
  it('删除零读的 #DIM 声明行；复检该码为零，选区外行逐字保留', () => {
    const text = L('@FOO', '#DIM UNUSED', 'RETURN 0');
    const decos = collectDataflowDiagnostics({ path: PATH, text });
    expect(codesOf(decos)).toEqual([ERB_UNUSED_LOCAL_DIM]);

    const fixes = buildSemanticFixes(text, 2, decos, PATH);
    expect(fixes).toHaveLength(1);
    expect(fixes[0]!.diagnostic).toEqual(decos[0]!);

    const applied = applySemanticFix(text, fixes[0]!);
    expect(applied).toBe(L('@FOO', 'RETURN 0'));
    expect(codesOf(collectDataflowDiagnostics({ path: PATH, text: applied }))).toEqual([]);
  });

  it('声明在末行 ⇒ 退化为清空该行（不留叠层空行）', () => {
    const text = L('@FOO', '#DIM UNUSED');
    const decos = collectDataflowDiagnostics({ path: PATH, text });
    const fixes = buildSemanticFixes(text, 2, decos, PATH);
    expect(fixes).toHaveLength(1);
    expect(fixes[0]!.edits[0]!).toEqual({ fromLine: 2, toLine: 2, newText: '' });
    const applied = applySemanticFix(text, fixes[0]!);
    // 末行退化为清空（留一空行，口径同孤儿闭合删除）；复检该码为零
    expect(applied).toBe('@FOO\n');
    expect(codesOf(collectDataflowDiagnostics({ path: PATH, text: applied }))).toEqual([]);
  });

  it('配对闸：错行 / 错码 / 空诊断集 ⇒ 零动作', () => {
    const text = L('@FOO', '#DIM UNUSED', 'RETURN 0');
    const decos = collectDataflowDiagnostics({ path: PATH, text });
    expect(buildSemanticFixes(text, 1, decos, PATH)).toEqual([]);
    expect(buildSemanticFixes(text, 2, [{ ...decos[0]!, code: ERB_READ_BEFORE_ASSIGN }], PATH)).toEqual([]);
    expect(buildSemanticFixes(text, 2, [], PATH)).toEqual([]);
  });
});

/* ============================== 无快修 · 拒绝清单 ============================== */

describe('buildSemanticFixes · 不可机械修的码位一条动作都不给', () => {
  const rejectCases: Array<{ code: string; text: string; collect: (t: string) => LineDecoration[] }> = [
    {
      code: ERB_FORM_PLACEHOLDER_MISSING,
      text: 'PRINTFORM "%1% と %2%", NAME',
      collect: (t) => formOf(t),
    },
    {
      code: ERB_FORM_PLACEHOLDER_GAP,
      text: 'PRINTFORM "%1% %3%", A, B, C',
      collect: (t) => formOf(t),
    },
    {
      code: ERB_FORM_PLACEHOLDER_INDEX,
      text: 'PRINTFORM "%0%", A',
      collect: (t) => formOf(t),
    },
    {
      code: ERB_UNREACHABLE_CODE,
      text: L('@FOO', 'RETURN 0', 'PRINT X', 'RETURN 0'),
      collect: (t) => collectUnreachableCodeDiagnostics({ path: PATH, text: t }),
    },
  ];

  for (const row of rejectCases) {
    it(`${row.code}：fixture 真产出该码，但零动作（拒绝且不留痕）`, () => {
      const decos = row.collect(row.text);
      expect(codesOf(decos)).toContain(row.code);
      expect(buildSemanticFixes(row.text, decos[0]!.line, decos, PATH)).toEqual([]);
    });

    it(`${row.code}：合成波浪线直接点名 ⇒ 同样零动作（不假装能修）`, () => {
      const synthetic: LineDecoration = {
        line: 1,
        severity: 'warning',
        message: `${row.code} 合成`,
        code: row.code,
      };
      expect(buildSemanticFixes(row.text, 1, [synthetic], PATH)).toEqual([]);
    });
  }

  it(`${ERB_LABEL_TARGET_MISSING}：标签目标名是作者意图，无安全修法（合成件零动作）`, () => {
    const synthetic: LineDecoration = {
      line: 1,
      severity: 'warning',
      message: 'GOTO NOPE 找不到同名标签',
      code: ERB_LABEL_TARGET_MISSING,
    };
    expect(buildSemanticFixes('GOTO NOPE\n', 1, [synthetic], PATH)).toEqual([]);
  });

  it(`${ERB_READ_BEFORE_ASSIGN}：退役码合成波浪线 ⇒ 同样零动作（不假装能修）`, () => {
    const synthetic: LineDecoration = {
      line: 1,
      severity: 'warning',
      message: `${ERB_READ_BEFORE_ASSIGN} 合成`,
      code: ERB_READ_BEFORE_ASSIGN,
    };
    expect(buildSemanticFixes('@FOO\n#DIM X\nPRINT X\nRETURN 0\n', 3, [synthetic], PATH)).toEqual([]);
  });
});

/* ============================== 可逆 / 预览=落地 / 零诊断污染 ============================== */

describe('buildSemanticFixes · 判据红线', () => {
  it('预览与落地同一套改写：applySemanticFix 即 edits 的落盘结果（byte 级对拍）', () => {
    const text = 'PRINTFORM "%1%", NAME, OTHER';
    const fix = buildSemanticFixes(text, 1, formOf(text), PATH)[0]!;
    const applied = applySemanticFix(text, fix);
    // 同一枚行级 edit 重放一遍，结果逐字相等（没有第二套落地算法）
    const lines = text.split('\n');
    for (const e of [...fix.edits].sort((a, b) => b.fromLine - a.fromLine)) {
      const from = Math.min(Math.max(1, e.fromLine), lines.length);
      const to = Math.min(Math.max(from, e.toLine), lines.length);
      lines.splice(from - 1, to - from + 1, ...e.newText.split('\n'));
    }
    expect(lines.join('\n')).toBe(applied);
  });

  it('每条快修只含一枚闭包行级改写：宿主合并成一次可撤销编辑，单次撤销回原状', () => {
    const extra = buildSemanticFixes('PRINTFORM "%1%", A, B, C', 1, formOf('PRINTFORM "%1%", A, B, C'), PATH)[0]!;
    expect(extra.edits).toHaveLength(1);
    const text = L('@FOO', '#DIM UNUSED', 'RETURN 0');
    const dim = buildSemanticFixes(text, 2, collectDataflowDiagnostics({ path: PATH, text }), PATH)[0]!;
    expect(dim.edits).toHaveLength(1);
  });

  it('快修不产生新诊断：改后再扫，除被消解的那条外不冒出别的码位', () => {
    const text = L('@FOO', '#DIM UNUSED', 'RETURN 0');
    const fix = buildSemanticFixes(text, 2, collectDataflowDiagnostics({ path: PATH, text }), PATH)[0]!;
    const applied = applySemanticFix(text, fix);
    expect(collectDataflowDiagnostics({ path: PATH, text: applied })).toEqual([]);
    expect(collectDefiniteAssignmentDiagnostics({ path: PATH, text: applied })).toEqual([]);
    expect(collectUnreachableCodeDiagnostics({ path: PATH, text: applied })).toEqual([]);
  });
});
