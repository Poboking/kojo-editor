/**
 * U4 FMT 跳转目标存在性（ERBDIAG-FMT ②）单测——纯函数。
 *
 * 判据真源在 `src/label-targets.ts` 头注；本文件投影形状：
 * - 有标签集：本函数内裸标识符目标查不到同名标签 → 报 `ERB_LABEL_TARGET_MISSING`；
 * - 无标签集（索引缺席 / 文件不在索引 / 标签事实缺席）→ 整条腿不出声（缺数据 ≠ 目标不存在）；
 * - 动态目标（括号 / 花括号 / 引号 / 成员访问 / 调用 / 纯数字行号）→ 不报；
 * - 标签函数局部作用域：别函数的同名标签不算命中；
 * - 命名空间：`GOTO` / `TRYGOTO` / `TRYCGOTO` 打 `$标签`；`JUMP` / `TRYJUMP` / `TRYCJUMP`
 *   打 `@函数`（函数命名空间），本腿不判；
 * - 产出一律 `shadow: true`。
 */
import { describe, expect, it } from 'vitest';
import type { ErbFile, ErbFunction, ErbLabel } from '@kojo/plugin-api';
import { ERB_LABEL_TARGET_MISSING, collectLabelTargetDiagnostics, type LabelTargetsDiagnosticsInput } from '../src/label-targets';
import { parseErbText } from '../src/scanner';

const fn = (startLine: number, endLine: number, name = 'F'): ErbFunction => ({
  name,
  normalizedName: name.toUpperCase(),
  params: [],
  startLine,
  endLine,
  filePath: 'A.ERB',
});

const fileOf = (labels: ErbLabel[] | undefined, functions: ErbFunction[]): ErbFile => ({
  path: 'A.ERB',
  functions,
  dims: [],
  ...(labels === undefined ? {} : { labels }),
  hasFunctionDirective: false,
  lineCount: functions[functions.length - 1]?.endLine ?? 1,
});

const run = (text: string, extra: Partial<LabelTargetsDiagnosticsInput> = {}) =>
  collectLabelTargetDiagnostics({ path: 'A.ERB', text, ...extra });

/** 单行函数（1–10）+ 一枚本函数标签 */
const oneFnFile = (label: string | undefined): ErbFile =>
  fileOf(label === undefined ? undefined : [{ name: label, line: 3, functionStartLine: 1 }], [fn(1, 10)]);

describe('有集 · 正例（目标不存在要报）', () => {
  it('GOTO 裸名在本函数无同名标签 → MISSING，range 落在名字上，shadow', () => {
    const out = run('GOTO NOPE\n', { file: oneFnFile('LOOP') });
    expect(out).toHaveLength(1);
    expect(out[0]!).toMatchObject({
      line: 1,
      severity: 'warning',
      code: ERB_LABEL_TARGET_MISSING,
      shadow: true,
    });
    expect(out[0]!.startColumn).toBe(6);
    expect(out[0]!.endColumn).toBe(10);
  });

  it('标签命名空间：GOTO / TRYGOTO / TRYCGOTO 缺标签 → MISSING；JUMP / TRYJUMP / TRYCJUMP 走函数命名空间，标签腿不判 → 零诊断', () => {
    for (const kw of ['GOTO', 'TRYGOTO', 'TRYCGOTO']) {
      const out = run(`${kw} NOPE\n`, { file: oneFnFile('LOOP') });
      expect(out, kw).toHaveLength(1);
      expect(out[0]!.code).toBe(ERB_LABEL_TARGET_MISSING);
    }
    for (const kw of ['JUMP', 'TRYJUMP', 'TRYCJUMP']) {
      expect(run(`${kw} NOPE\n`, { file: oneFnFile('LOOP') }), kw).toEqual([]);
    }
  });

  it('标签函数局部作用域：别函数定义的同名标签不算命中 → 报', () => {
    const file = fileOf([{ name: 'LOOP', line: 8, functionStartLine: 6 }], [fn(1, 5, 'A'), fn(6, 10, 'B')]);
    const out = run('GOTO LOOP\n', { file });
    expect(out).toHaveLength(1);
    expect(out[0]!.code).toBe(ERB_LABEL_TARGET_MISSING);
  });

  it('快照覆盖位 labelNames：集里没有就报', () => {
    const out = run('GOTO NOPE\n', { labelNames: ['LOOP'] });
    expect(out).toHaveLength(1);
    expect(out[0]!.code).toBe(ERB_LABEL_TARGET_MISSING);
  });

  it('全角 `＿` 形态目标真不存在 → 仍按全名报（不放宽成相似兜底）', () => {
    const out = run('GOTO INPUT＿LOOP＿NOPE\n', { file: oneFnFile('INPUT＿LOOP＿KISS') });
    expect(out).toHaveLength(1);
    expect(out[0]!.code).toBe(ERB_LABEL_TARGET_MISSING);
    expect(out[0]!.message).toContain('INPUT＿LOOP＿NOPE');
  });
});

describe('有集 · 反例（命中 / 合法形态零诊断）', () => {
  it('本函数内同名标签命中（大小写不敏感）→ 不报', () => {
    expect(run('GOTO LOOP\n', { file: oneFnFile('loop') })).toEqual([]);
    // JUMP 走函数命名空间：标签腿不判，标签集里有没有都不出声
    expect(run('jump loop\n', { file: oneFnFile('LOOP') })).toEqual([]);
  });

  it('定义侧容忍 `$ 名`（`$` 后空白）：同函数 GOTO 按收集到的标签命中 → 不报', () => {
    const text = '@F\nGOTO GOOUT\n$ GOOUT\n';
    const file = parseErbText(text, 'A.ERB');
    expect(file.labels?.map((l) => l.name)).toEqual(['GOOUT']);
    expect(run(text, { file })).toEqual([]);
  });

  it('快照覆盖位 labelNames 命中 → 不报', () => {
    expect(run('GOTO LOOP\n', { labelNames: ['LOOP'] })).toEqual([]);
  });

  it('可选 `$` 前缀不影响命中与查表', () => {
    expect(run('GOTO $LOOP\n', { file: oneFnFile('LOOP') })).toEqual([]);
  });

  it('全角 `＿` 标签名：目标与定义按全名同尺匹配 → 不报（尺子不在 `＿` 处截断出前缀）', () => {
    expect(run('GOTO INPUT＿LOOP＿KISS\n', { file: oneFnFile('INPUT＿LOOP＿KISS') })).toEqual([]);
  });
});

describe('无集 / 不可证（fail-open，一律零诊断）', () => {
  it('索引缺席（file 与 labelNames 都没给）→ 整条腿不出声', () => {
    expect(run('GOTO NOPE\n')).toEqual([]);
  });

  it('文件标签事实缺席（labels 字段缺省）→ 不当空集报', () => {
    expect(run('GOTO NOPE\n', { file: fileOf(undefined, [fn(1, 10)]) })).toEqual([]);
  });

  it('动态目标：括号 / 花括号 / 引号 / 成员访问 / 调用 / 纯数字行号 → 不报', () => {
    const file = oneFnFile('LOOP');
    expect(run('GOTO (ALPHA)\n', { file })).toEqual([]);
    expect(run('GOTO {ALPHA}\n', { file })).toEqual([]);
    expect(run('GOTO "ALPHA"\n', { file })).toEqual([]);
    expect(run('GOTO FLAG:X\n', { file })).toEqual([]);
    expect(run('JUMP FOO()\n', { file })).toEqual([]);
    expect(run('GOTO 123\n', { file })).toEqual([]);
  });

  it('函数体外的跳转（无包围函数）→ 作用域不可证，不报', () => {
    expect(run('GOTO NOPE\n', { file: fileOf([{ name: 'LOOP', line: 3, functionStartLine: 5 }], [fn(5, 10)]) })).toEqual([]);
  });

  it('非跳转族语句 / 非方言路径 / 注释行 → 不报', () => {
    const file = oneFnFile('LOOP');
    expect(run('CALL FOO\n', { file })).toEqual([]);
    expect(run('GOTO NOPE\n', { file, path: 'A.kojo' })).toEqual([]);
    expect(run('; GOTO NOPE\n', { file })).toEqual([]);
  });
});
