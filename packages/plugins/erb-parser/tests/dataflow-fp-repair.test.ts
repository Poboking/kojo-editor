/**
 * ERB 数据流诊断真语料误报修复夹具（2026-11-30 普查批）。
 *
 * 普查基线（`tools/diag-census.mjs`，4,258 文件 / 437 万行）：
 * - `ERB_UNREACHABLE_CODE` 53,824 命中 / 1,969 文件，抽样 20 误报 0 真阳；
 * - `ERB_READ_BEFORE_ASSIGN` 459 命中 / 141 文件，抽样 19 误报 0 真阳 1 未决；
 * - `ERB_UNUSED_LOCAL_DIM` 880 命中 / 390 文件，抽样 4 误报 16 真阳。
 *
 * 本文件钉三类修复形态；既有真阳性夹具仍在 `dataflow.test.ts` /
 * `dataflow-unreachable.test.ts`，不许回退。
 */

import { describe, expect, it } from 'vitest';
import {
  ERB_READ_BEFORE_ASSIGN,
  ERB_UNREACHABLE_CODE,
  ERB_UNUSED_LOCAL_DIM,
  collectDataflowDiagnostics,
  collectDefiniteAssignmentDiagnostics,
  collectUnreachableCodeDiagnostics,
} from '../src/dataflow';

/* ---------- U7 不可达代码：误报形态必须不报 ---------- */

describe('FP · UNREACHABLE：SIF 单行条件返回 → 之后同层语句可达', () => {
  it('SIF 条件不成立时跳过 RETURN，后续 CALL / 语句不报不可达', () => {
    const text = [
      '@FOO',
      'SIF FLAG > 0',
      '  RETURN 0',
      'CALL OTHER',
      'RETURN 0',
    ].join('\n');
    expect(collectUnreachableCodeDiagnostics({ path: 'A.ERB', text })).toEqual([]);
  });
});

describe('FP · UNREACHABLE：IF 分支 RETURN 不毒化兄弟分支与块后代码', () => {
  it('ELSEIF 分支体内语句可达；ENDIF 之后语句可达', () => {
    const text = [
      '@FOO',
      'IF RESULT == 1',
      '  RETURN',
      'ELSEIF RESULT == 2',
      '  PRINT X',
      'ENDIF',
      'RETURN 0',
    ].join('\n');
    expect(collectUnreachableCodeDiagnostics({ path: 'A.ERB', text })).toEqual([]);
  });
});

describe('TP 保留 · UNREACHABLE：直线 RETURN 之后代码仍报', () => {
  it('无条件 RETURN 下一行可执行语句依旧不可达', () => {
    const out = collectUnreachableCodeDiagnostics({
      path: 'A.ERB',
      text: '@FOO\nRETURN 0\nPRINT X\nRETURN 0\n',
    });
    expect(out).toHaveLength(1);
    expect(out[0]).toMatchObject({ line: 3, code: ERB_UNREACHABLE_CODE, shadow: true });
  });
});

/* ---------- U5 未使用局部：冒号下标读盲区必须计为已读 ---------- */

describe('FP · UNUSED：`名:下标` 形态的下标槽是读 → 不报未使用', () => {
  it('数组下标槽（`CHARA:ID = 1` 的 ID）按已读', () => {
    const text = ['@FOO', '#DIM ID', 'CHARA:ID = 1', 'RETURN 0'].join('\n');
    expect(collectDataflowDiagnostics({ path: 'A.ERB', text })).toEqual([]);
  });

  it('插值串内 `CALLNAME:DADDY` 的 DADDY 按已读', () => {
    const text = ['@FOO', '#DIM DADDY', 'PRINTFORML %CALLNAME:DADDY%', 'RETURN 0'].join('\n');
    expect(collectDataflowDiagnostics({ path: 'A.ERB', text })).toEqual([]);
  });
});

describe('TP 保留 · UNUSED：纯写局部依旧报未使用', () => {
  it('只写（赋值 LHS）不进右侧 / 下标槽 ⇒ 仍报', () => {
    const out = collectDataflowDiagnostics({
      path: 'A.ERB',
      text: '@FOO\n#DIM WRITE_ONLY\nWRITE_ONLY = 0\nRETURN 0\n',
    });
    expect(out).toHaveLength(1);
    expect(out[0]!.code).toBe(ERB_UNUSED_LOCAL_DIM);
  });
});

/* ---------- U6 未赋值先读：判据不成立，退役零产出 ---------- */

describe('退役 · READ_BEFORE_ASSIGN：本收集器永不产出', () => {
  it('旧真阳性形态（声明后未赋值先读）也零产出', () => {
    const out = collectDefiniteAssignmentDiagnostics({
      path: 'A.ERB',
      text: '@FOO\n#DIM X\nPRINT X\nRETURN 0\n',
    });
    expect(out).toEqual([]);
  });

  it('守卫标志惯用法（IF !FLAG）零产出', () => {
    const text = ['@FOO', '#DIM FIRST_DRAW', 'IF !FIRST_DRAW', '  PRINT X', 'ENDIF', 'RETURN 0'].join('\n');
    expect(collectDefiniteAssignmentDiagnostics({ path: 'A.ERB', text })).toEqual([]);
  });

  it('退役码仍登记在闭集（不与 U5/U7 复用）', () => {
    expect(ERB_READ_BEFORE_ASSIGN).toBe('ERB_READ_BEFORE_ASSIGN');
  });
});
