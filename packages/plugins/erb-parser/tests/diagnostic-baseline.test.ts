/**
 * ERBDIAG-GOV U2 · baseline（存量冻结棘轮）判据。
 *
 * 硬红线（BOARD ERBDIAG-GOV ②）：
 * 1. 基线内零红：命中基线的条目折进 `baselineMatched`，不计新红；基线外新增即红；
 * 2. 棘轮只拦增长：同一键当前命中数超过配额的部分算新增；收敛后由调用方重钉；
 * 3. 回退即红：清空基线后存量诊断重新上屏；
 * 4. 基线是项目级状态：不落源文件行尾注释（那是 U1 单条抑制的语义）。
 *
 * 棘轮形态照 `tools/audit-language.mjs`：键 → 计数，只拦增长、放行收敛；基线缺失按空基线。
 * 本文件不跑真语料（本机语料不在盘，`tools/corpus.mjs --print` rc=1）；夹具只钉判据面。
 */
import { describe, expect, it } from 'vitest';
import type { ErbIndex, LineDecoration } from '@kojo/plugin-api';
import { aggregateIndex } from '../src/snapshot';
import { parseErbText } from '../src/scanner';
import {
  EMPTY_DIAGNOSTIC_BASELINE,
  baselineKeyOf,
  baselineOfRecord,
  buildBaselineFrom,
  classifyByGovernance,
  collectErbSemanticDiagnostics,
  sanitizeGovernanceRecord,
} from '../src/offload';

/* ------------------------------ 夹具 ------------------------------ */

const DECLS = ['#DIM GLOBAL_A, 10'].join('\n');

const TWO_REQUIRED = [
  { name: 'ARR:1', hasDefault: false },
  { name: 'ARR:2', hasDefault: false },
];

const CALLER = [
  '@CALLER()',
  '    IF UNDEFINED_A == 1',
  '        CALL FUNC_TWO, 1',
  '        B = GETBIT(1, 64)',
  '        RETURN',
].join('\n');

const CALLER_PATH = 'C:/game/ERB/001/CALLER.ERB';

function indexOf(sources: { path: string; text: string }[]): ErbIndex {
  const parsed = sources.map((s) => parseErbText(s.text, s.path));
  const { files, byName } = aggregateIndex(parsed);
  return { files, byName, fingerprint: 'gov-baseline-test', fileMtimes: new Map(), fileSizes: new Map() };
}

const INDEX = indexOf([
  { path: 'C:/game/ERB/DIM.ERB', text: DECLS },
  { path: CALLER_PATH, text: CALLER },
]);

function semanticOf(text: string, baseline = EMPTY_DIAGNOSTIC_BASELINE) {
  return collectErbSemanticDiagnostics({ path: CALLER_PATH, text }, INDEX, {
    diagnoseMissingRequired: true,
    undefinedNames: { maxSuggestions: 0 },
    arityCatalog: (name) => (name === 'FUNC_TWO' ? TWO_REQUIRED : null),
    governance: { baseline },
  });
}

const deco = (code: string, line = 1, message = `msg ${code}`): LineDecoration => ({
  line,
  severity: 'warning',
  message,
  code,
});

/* ------------------------------ 身份键 ------------------------------ */

describe('基线身份键：路径 / 码 / 行 / 列区间 / 文案同构才算同一条存量', () => {
  it('同位置同码同文案 ⇒ 同键；任一要素不同 ⇒ 异键', () => {
    const a = baselineKeyOf(CALLER_PATH, deco('ERB_UNDEFINED_NAME', 2, 'm'));
    expect(baselineKeyOf(CALLER_PATH, deco('ERB_UNDEFINED_NAME', 2, 'm'))).toBe(a);
    expect(baselineKeyOf(CALLER_PATH, deco('ERB_UNDEFINED_NAME', 3, 'm'))).not.toBe(a);
    expect(baselineKeyOf(CALLER_PATH, deco('ERB_ARITY_MISMATCH', 2, 'm'))).not.toBe(a);
    expect(baselineKeyOf('C:/other.ERB', deco('ERB_UNDEFINED_NAME', 2, 'm'))).not.toBe(a);
  });
});

/* ------------------------------ 分类闸 ------------------------------ */

describe('baseline 分类：基线内零红，基线外新增即红', () => {
  it('空基线：全部条目算新红，基线命中账为空', () => {
    const out = semanticOf(CALLER);
    expect(out.baselineMatched).toHaveLength(0);
    expect(out.decorations.length).toBeGreaterThan(0);
  });

  it('冻结当前诊断后：存量折进 baselineMatched，活动流里不再算新红', () => {
    const fresh = semanticOf(CALLER);
    const frozen = buildBaselineFrom(
      fresh.decorations.map((d) => ({
        path: CALLER_PATH,
        code: d.code,
        line: d.line,
        startColumn: d.startColumn,
        endColumn: d.endColumn,
        message: d.message,
      })),
    );
    const baseline = baselineOfRecord({ disabledCodes: [], disabledRules: [], baseline: frozen });

    const frozenOut = semanticOf(CALLER, baseline);
    // 存量全部命中基线
    expect(frozenOut.baselineMatched.length).toBe(fresh.decorations.length);
    // 活动流只剩治理可见性诊断（本夹具空策略 ⇒ 无可见性码），无新红
    expect(frozenOut.decorations).toHaveLength(0);
  });

  it('基线外新增：冻结后新冒出来的诊断照常上屏为新红', () => {
    const fresh = semanticOf(CALLER);
    const frozen = buildBaselineFrom(
      fresh.decorations.map((d) => ({
        path: CALLER_PATH,
        code: d.code,
        line: d.line,
        startColumn: d.startColumn,
        endColumn: d.endColumn,
        message: d.message,
      })),
    );
    const baseline = baselineOfRecord({ disabledCodes: [], disabledRules: [], baseline: frozen });

    // 同一夹具再加一条未定义名（新行）⇒ 基线外新增，必须红
    const added = CALLER.replace('        RETURN', '        IF OTHER_NEW == 2\n        RETURN');
    const after = semanticOf(added, baseline);
    expect(after.decorations.length).toBeGreaterThan(0);
    expect(after.decorations.some((d) => d.code === 'ERB_UNDEFINED_NAME')).toBe(true);
  });

  it('棘轮：同键超配额的部分算新增，不把存量账透支', () => {
    const sample = [deco('ERB_UNDEFINED_NAME', 2, 'm'), deco('ERB_UNDEFINED_NAME', 2, 'm')];
    // 配额 1：第一条算存量，第二条算新增
    const quotaOne = { entries: new Map([[baselineKeyOf(CALLER_PATH, sample[0]!), 1]]) };
    const { active, baseline: matched } = classifyByGovernance(CALLER_PATH, sample, quotaOne);
    expect(matched).toHaveLength(1);
    expect(active).toHaveLength(1);
  });

  it('分类不改动入参基线账（不可变判据）', () => {
    const entries = new Map([[baselineKeyOf(CALLER_PATH, deco('ERB_UNDEFINED_NAME')), 2]]);
    const before = new Map(entries);
    classifyByGovernance(CALLER_PATH, [deco('ERB_UNDEFINED_NAME')], { entries });
    expect(entries).toEqual(before);
  });

  it('回退即红：清空基线后存量诊断重新上屏', () => {
    const fresh = semanticOf(CALLER);
    const frozen = buildBaselineFrom(
      fresh.decorations.map((d) => ({
        path: CALLER_PATH,
        code: d.code,
        line: d.line,
        startColumn: d.startColumn,
        endColumn: d.endColumn,
        message: d.message,
      })),
    );
    const baseline = baselineOfRecord({ disabledCodes: [], disabledRules: [], baseline: frozen });
    const frozenOut = semanticOf(CALLER, baseline);
    expect(frozenOut.baselineMatched.length).toBeGreaterThan(0);

    // 清空 ⇒ 回到空基线，全部重新红
    const restored = semanticOf(CALLER, EMPTY_DIAGNOSTIC_BASELINE);
    expect(restored.decorations.length).toBe(fresh.decorations.length);
  });
});

/* ------------------------------ 记录清洗 ------------------------------ */

describe('基线记录：读盘清洗只留正计数', () => {
  it('零 / 负 / 非数值配额丢弃，合法计数保留', () => {
    const rec = sanitizeGovernanceRecord({
      v: 1,
      projects: {
        '/root/a': {
          disabledCodes: [],
          disabledRules: [],
          baseline: { keep: 3, zero: 0, neg: -2, nan: 'x' },
        },
      },
    });
    expect(rec.projects['/root/a']!.baseline).toEqual({ keep: 3 });
  });

  it('buildBaselineFrom 按键累加计数', () => {
    const frozen = buildBaselineFrom([
      { path: CALLER_PATH, code: 'ERB_UNDEFINED_NAME', line: 2, message: 'm' },
      { path: CALLER_PATH, code: 'ERB_UNDEFINED_NAME', line: 2, message: 'm' },
      { path: CALLER_PATH, code: 'ERB_ARITY_MISMATCH', line: 3, message: 'a' },
    ]);
    expect(Object.values(frozen).sort()).toEqual([1, 2]);
  });
});
