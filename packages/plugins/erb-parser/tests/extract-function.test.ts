/**
 * 提取到新函数（REFAC 卡 ①）单测。
 *
 * 硬红线（逐条可红，实现摘走即红）：
 * - 可逆：计划只产出两份**闭包行级改写**（选区替换成调用 + 文末追加新函数），
 *   选区外的原始行逐字不动；宿主把两份改写合进同一次 `executeEdits`，单次撤销回原状。
 * - 预览 = 落地：`applyExtractPlan(text, plan)` 与 `plan.preview` byte 级相等。
 * - 只读预览先行：`planExtractFunction` 是纯函数，不碰文本外的任何状态；计划里不带诊断码。
 * - fail-open 拒绝清单：每条拒绝路径都钉死「理由精确 + 不留任何改写」。
 */

import { describe, expect, it } from 'vitest';
import {
  applyExtractPlan,
  planExtractFunction,
  type ExtractPlan,
} from '../src/extract-function';
import { parseErbText } from '../src/scanner';

const LF = (text: string): string => text.replace(/\r\n?/g, '\n');

function okPlan(text: string, startLine: number, endLine: number): ExtractPlan {
  const result = planExtractFunction(LF(text), { startLine, endLine });
  expect(result.ok, result.ok ? '' : `拒绝原因：${result.reason} / ${result.message}`).toBe(true);
  return result as ExtractPlan;
}

/* ------------------------------- 成功路径 ------------------------------- */

describe('提取到新函数 · 成功路径', () => {
  it('形参最小化：外函数形参穿过边界 → 进形参；选区内部赋值 → 新函数局部，不进形参', () => {
    const text = [
      '@MAIN(ARG)',
      'Y = ARG + 1',
      'PRINT Y',
    ].join('\n');

    const plan = okPlan(text, 2, 2);

    expect(plan.functionName).toBe('EXTRACT_FUNC');
    expect(plan.params).toEqual(['ARG']);
    expect(plan.edits).toHaveLength(2);

    const preview = [
      '@MAIN(ARG)',
      'CALL EXTRACT_FUNC, ARG',
      'PRINT Y',
      '',
      '@EXTRACT_FUNC(ARG)',
      'Y = ARG + 1',
    ].join('\n');
    expect(plan.preview).toBe(preview);
    // 调用点已改成对新函数的调用
    expect(plan.preview.split('\n')[1]).toBe('CALL EXTRACT_FUNC, ARG');
  });

  it('文件级 #DIM 全局变量留在新函数里直引，不升格成形参', () => {
    const text = [
      '#DIM GLOB',
      '@MAIN',
      'PRINT GLOB',
    ].join('\n');

    const plan = okPlan(text, 3, 3);

    expect(plan.params).toEqual([]);
    expect(plan.preview).toBe([
      '#DIM GLOB',
      '@MAIN',
      'CALL EXTRACT_FUNC',
      '',
      '@EXTRACT_FUNC',
      'PRINT GLOB',
    ].join('\n'));
  });

  it('整块平衡的控制流（IF/ENDIF）整体搬出，块结构在新函数里闭合', () => {
    const text = [
      '@MAIN(ARG)',
      'IF ARG > 0',
      'Y = ARG',
      'ENDIF',
      'PRINT Y',
    ].join('\n');

    const plan = okPlan(text, 2, 4);

    expect(plan.params).toEqual(['ARG']);
    expect(plan.preview).toBe([
      '@MAIN(ARG)',
      'CALL EXTRACT_FUNC, ARG',
      'PRINT Y',
      '',
      '@EXTRACT_FUNC(ARG)',
      'IF ARG > 0',
      'Y = ARG',
      'ENDIF',
    ].join('\n'));
  });

  it('选区直达文末时，调用行与新函数体并入同一枚区间改写（无末行重叠）', () => {
    const text = [
      '@MAIN(ARG)',
      'PRINT ARG',
      'Y = ARG + 1',
    ].join('\n');

    const plan = okPlan(text, 2, 3);

    expect(plan.edits).toHaveLength(1);
    expect(plan.edits[0]!.fromLine).toBe(2);
    expect(plan.edits[0]!.toLine).toBe(3);
    expect(plan.preview).toBe([
      '@MAIN(ARG)',
      'CALL EXTRACT_FUNC, ARG',
      '',
      '@EXTRACT_FUNC(ARG)',
      'PRINT ARG',
      'Y = ARG + 1',
    ].join('\n'));
    expect(applyExtractPlan(text, plan)).toBe(plan.preview);
  });

  it('预览与落地 byte 级相等：applyExtractPlan 结果逐字等于 plan.preview', () => {
    const text = [
      '@MAIN(ARG)',
      'Y = ARG + 1',
      'PRINT Y',
    ].join('\n');

    const plan = okPlan(text, 2, 2);
    expect(applyExtractPlan(text, plan)).toBe(plan.preview);
    expect(Buffer.byteLength(applyExtractPlan(text, plan))).toBe(Buffer.byteLength(plan.preview));
  });

  it('可逆：选区外行逐字保留，计划只含「选区替换 + 文末追加」两份闭包改写', () => {
    const text = [
      '@MAIN(ARG)',
      'Y = ARG + 1',
      'PRINT Y',
      '; 注释保留在原地',
    ].join('\n');

    const plan = okPlan(text, 2, 2);
    const before = LF(text).split('\n');
    const after = plan.preview.split('\n');

    // 选区前 / 选区后的原始行一字不动
    expect(after[0]).toBe(before[0]);
    expect(after[2]).toBe(before[2]);
    expect(after[3]).toBe(before[3]);

    // 两份改写：① 选区行号段被调用行替换；② 末行保留式替换，文末追加新函数
    const callEdit = plan.edits[0]!;
    const appendEdit = plan.edits[1]!;
    expect(callEdit.fromLine).toBe(2);
    expect(callEdit.toLine).toBe(2);
    expect(appendEdit.fromLine).toBe(before.length);
    expect(appendEdit.toLine).toBe(before.length);
    // 末行原样保留在追加改写的首段（宿主夹取规则不支持末行之后的空区间插入）
    expect(appendEdit.newText.startsWith(before[before.length - 1]!)).toBe(true);

    // 落地后函数数 +1，且原函数仍在
    const beforeFns = parseErbText(text).functions.map((fn) => fn.name);
    const afterFns = parseErbText(plan.preview).functions.map((fn) => fn.name);
    expect(afterFns).toHaveLength(beforeFns.length + 1);
    expect(afterFns).toContain('MAIN');
    expect(afterFns).toContain('EXTRACT_FUNC');
  });

  it('计划不带任何诊断字段：它是编辑动作，不是诊断', () => {
    const text = ['@MAIN(ARG)', 'Y = ARG + 1'].join('\n');
    const plan = okPlan(text, 2, 2);
    expect('diagnostics' in plan).toBe(false);
    expect('code' in plan).toBe(false);
  });
});

/* ------------------------------- 拒绝清单 ------------------------------- */

function reject(text: string, startLine: number, endLine: number) {
  const result = planExtractFunction(LF(text), { startLine, endLine });
  expect(result.ok).toBe(false);
  if (result.ok) throw new Error('应当拒绝却给出了计划');
  expect('edits' in result).toBe(false);
  expect('preview' in result).toBe(false);
  return result;
}

describe('提取到新函数 · fail-open 拒绝清单', () => {
  it('选区为空 / 越界 → empty-selection，不留痕', () => {
    const text = ['@MAIN', 'PRINT 1'].join('\n');
    expect(reject(text, 3, 2).reason).toBe('empty-selection');
    expect(reject(text, 99, 99).reason).toBe('empty-selection');
  });

  it('选区全是注释 / 空行 → all-comments-or-blank', () => {
    const text = ['@MAIN', '; 一条注释', '', '; 又一条注释'].join('\n');
    expect(reject(text, 2, 4).reason).toBe('all-comments-or-blank');
  });

  it('选区落在函数区之外（顶层）→ outside-function', () => {
    const text = ['; 顶层注释', 'X = 1', '@MAIN', 'PRINT 1'].join('\n');
    expect(reject(text, 1, 2).reason).toBe('outside-function');
  });

  it('选区跨两个函数边界 → crosses-function-boundary', () => {
    const text = ['@A', 'PRINT 1', '@B', 'PRINT 2'].join('\n');
    expect(reject(text, 2, 3).reason).toBe('crosses-function-boundary');
  });

  it('选中含函数声明行 → contains-function-definition', () => {
    const text = ['@A', 'PRINT 1'].join('\n');
    expect(reject(text, 1, 2).reason).toBe('contains-function-definition');
  });

  it('选中含 #DIM 声明 → contains-dim-declaration', () => {
    const text = ['@A', '#DIM X', 'PRINT X'].join('\n');
    expect(reject(text, 2, 2).reason).toBe('contains-dim-declaration');
  });

  it('选中含标签定义 → contains-label-definition', () => {
    const text = ['@A', '$LOOP', 'PRINT 1'].join('\n');
    expect(reject(text, 2, 2).reason).toBe('contains-label-definition');
  });

  it('选中含跳标签语句（GOTO/JUMP 族）→ contains-jump', () => {
    const text = ['@A', 'GOTO LOOP'].join('\n');
    expect(reject(text, 2, 2).reason).toBe('contains-jump');
  });

  it('选中含函数内转移语句（RETURN/BREAK 族）→ contains-control-transfer', () => {
    const text = ['@A', 'RETURN'].join('\n');
    expect(reject(text, 2, 2).reason).toBe('contains-control-transfer');
  });

  it('选中块未闭合（IF 无 ENDIF）→ unclosed-block', () => {
    const text = ['@A', 'IF X > 0', 'PRINT 1'].join('\n');
    expect(reject(text, 2, 3).reason).toBe('unclosed-block');
  });

  it('读到既未声明、也不是形参 / 全局 / 保留名的未知变量 → unresolved-free-variable', () => {
    const text = ['@A', 'PRINT UNKNOWNVAR'].join('\n');
    const r = reject(text, 2, 2);
    expect(r.reason).toBe('unresolved-free-variable');
    expect(r.message).toContain('UNKNOWNVAR');
  });

  it('读到同函数局部 #DIM（声明留在旧函数，搬出去会变语义）→ unresolved-free-variable', () => {
    const text = ['@A', '#DIM LOCALX', 'PRINT LOCALX'].join('\n');
    const r = reject(text, 3, 3);
    expect(r.reason).toBe('unresolved-free-variable');
    expect(r.message).toContain('LOCALX');
  });

  it('候选新函数名与既有函数全冲突 → name-conflict', () => {
    const lines = ['@A', 'PRINT 1'];
    for (let i = 0; i <= 20; i += 1) {
      lines.push(i === 0 ? '@EXTRACT_FUNC' : `@EXTRACT_FUNC_${i}`);
    }
    expect(reject(lines.join('\n'), 2, 2).reason).toBe('name-conflict');
  });

  it('拒绝路径不改动原文：计划函数不产生任何改写对象', () => {
    const text = ['@A', 'PRINT UNKNOWNVAR'].join('\n');
    const before = LF(text);
    reject(text, 2, 2);
    expect(LF(text)).toBe(before);
  });
});
