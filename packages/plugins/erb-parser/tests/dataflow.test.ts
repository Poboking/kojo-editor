/**
 * ERB 数据流诊断（`dataflow.ts`）U5「未使用局部 `#DIM`」单测。
 *
 * 判据红线（BOARD ERBDIAG-FLOW ①）：某 `#DIM` 声明的变量**在它所属函数体内零读**才报；
 * 函数体外（全局 / 顶层）声明一律不报；同名变量在别的函数里有读时**不猜**、不救本函数。
 * 误报比漏报致命：只要落在任何「可能是读」的位置，就必须按已读处理。
 *
 * 本文件只钉 U5；U6（未赋值先读）/ U7（不可达代码）是后续单，不在本单范围。
 */

import { describe, expect, it } from 'vitest';
import { ERB_UNUSED_LOCAL_DIM, collectDataflowDiagnostics } from '../src/dataflow';

const run = (text: string, path = 'A.ERB') => collectDataflowDiagnostics({ path, text });

const codesOf = (text: string) => run(text).map((d) => d.code);

describe('U5 · 真阳性：函数体内声明、全函数零读 → 报', () => {
  it('plain 标量局部零读：warning + 稳定码 + shadow + 列区间落在名字上', () => {
    const out = run('@FOO\n#DIM UNUSED\nRETURN 0\n');
    expect(out).toHaveLength(1);
    expect(out[0]).toMatchObject({
      line: 2,
      severity: 'warning',
      code: ERB_UNUSED_LOCAL_DIM,
      shadow: true,
      startColumn: 6,
      endColumn: 12,
    });
    expect(out[0]!.message).toContain('UNUSED');
  });

  it('只写（赋值 LHS）不算读：从未进右侧 / 条件 ⇒ 仍报', () => {
    const out = run('@FOO\n#DIM WRITE_ONLY\nWRITE_ONLY = 0\nWRITE_ONLY += 1\nRETURN 0\n');
    expect(out).toHaveLength(1);
    expect(out[0]!.line).toBe(2);
    expect(out[0]!.code).toBe(ERB_UNUSED_LOCAL_DIM);
  });
});

describe('U5 · 假阳性防线：落在可能是读的位置一律按已读', () => {
  it('表达式 / 条件里有读 → 不报', () => {
    const text = '@FOO\n#DIM USED\nIF USED == 1\n  RETURN 1\nENDIF\nRETURN 0\n';
    expect(run(text)).toEqual([]);
  });

  it('成对 `%NAME%` 展开形 → 按已读', () => {
    const text = '@FOO\n#DIM USED\nPRINTFORMW %USED%\nRETURN 0\n';
    expect(run(text)).toEqual([]);
  });

  it('CALLFORM 动态拼接行的实参位 → 按已读', () => {
    const text = '@FOO\n#DIM USED\nCALLFORM "PREFIX" + USED\nRETURN 0\n';
    expect(run(text)).toEqual([]);
  });

  it('TRYCALL 一族实参位 → 按已读（名字槽是被调函数名，不算读）', () => {
    const text = '@FOO\n#DIM USED\nTRYCALL SOMEFUNC, USED\nRETURN 0\n';
    expect(run(text)).toEqual([]);
  });

  it('插值串 `@"…%USED%…"` 内引用 → 按已读', () => {
    const text = '@FOO\n#DIM USED\nPRINTFORM @"message %USED% end"\nRETURN 0\n';
    expect(run(text)).toEqual([]);
  });

  it('声明行初始化表里引用另一局部 → 被引用者按已读', () => {
    // PEER 出现在 OTHER 的初始化表内 ⇒ PEER 已读；OTHER 自身零读才报。
    const out = run('@FOO\n#DIM PEER\n#DIM OTHER = PEER\nRETURN 0\n');
    expect(out).toHaveLength(1);
    expect(out[0]!.line).toBe(3);
    expect(out[0]!.message).toContain('OTHER');
  });
});

describe('U5 · 作用域：全局与跨函数不猜', () => {
  it('函数体外（顶层）声明一律不报', () => {
    expect(run('#DIM GLOBAL_VAR\n@FOO\nRETURN 0\n')).toEqual([]);
  });

  it('跨函数同名：F1 零读仍报，F2 的有读不救 F1', () => {
    const text = [
      '@ONE',
      '#DIM SAME',
      'RETURN 0',
      '@TWO',
      '#DIM SAME',
      'IF SAME == 1',
      '  RETURN 1',
      'ENDIF',
      'RETURN 0',
    ].join('\n');
    const out = run(text);
    expect(out).toHaveLength(1);
    expect(out[0]!.line).toBe(2);
    expect(out[0]!.message).toContain('SAME');
  });

  it('与 #FUNCTION 形参同名 → 形参遮蔽，不报', () => {
    expect(run('@FOO(USED)\n#DIM USED\nRETURN 0\n')).toEqual([]);
  });
});

describe('U5 · fail-open 声明形态：不可证即不报', () => {
  it('非 `#DIM` 族（DIMS / DIMF / DIMSTR / DIMCHAR / DEFINE）整族不判', () => {
    const text = [
      '@FOO',
      '#DIMS ARR',
      '#DIMSTR STR',
      '#DIMF FLT',
      '#DEFINE CONST_X',
      'RETURN 0',
    ].join('\n');
    expect(run(text)).toEqual([]);
  });

  it('带别名 / 动态 / 实体修饰词的声明（DYNAMIC / REF / OUT / CHARA 等）不判', () => {
    const text = [
      '@FOO',
      '#DIM DYNAMIC DYN',
      '#DIM REF R',
      '#DIM OUT O',
      '#DIM CHARA CH',
      'RETURN 0',
    ].join('\n');
    expect(run(text)).toEqual([]);
  });

  it('数组 / 下标 / 逗号尺寸槽形态不判', () => {
    const text = ['@FOO', '#DIM ARR[10]', '#DIM MAP:10:20', '#DIM CHARA, 人物上限', 'RETURN 0'].join('\n');
    expect(run(text)).toEqual([]);
  });
});

describe('U5 · 门与明记不做', () => {
  it('非 ERB 方言路径 / 空文本 ⇒ 空数组', () => {
    expect(run('@FOO\n#DIM X\nRETURN 0\n', 'README.md')).toEqual([]);
    expect(run('')).toEqual([]);
  });

  it('明记不做：「未使用函数」不可证——引擎按名直调，本检查不产函数级诊断', () => {
    // 一个全文没有任何 CALL 到的函数，本单一条不报（函数可达性另单处理）。
    expect(run('@UNUSED_FUNC\nRETURN 0\n')).toEqual([]);
  });

  it('产出的码都登记在 flow 车道（闭集闸对账用）', () => {
    expect(codesOf('@FOO\n#DIM UNUSED\nRETURN 0\n')).toEqual([ERB_UNUSED_LOCAL_DIM]);
  });
});
