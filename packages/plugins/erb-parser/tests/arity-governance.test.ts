/**
 * ERBDIAG-GOV U11 · 实参「少给必需」档的治理通道判据。
 *
 * 背景判断（见 `arity.ts` `MISSING_REQUIRED_DIAGNOSABLE_BY_DEFAULT` 头注）：
 * 本层事实（形参名 + 有无默认值）区分不开「函数体私有数组当形参」与「真全局数组
 * 元素」两类，收窄判据所需的第三格事实（基础名声明位置 / 作用域）不在本单表面内；
 * 故不翻默认值，整档走治理通道：编译期缺省 false，项目治理可显式放行影子档
 * `arity/missing-required`（记录字段 `missingRequiredEnabled`）。
 *
 * 硬判据：
 * 1. 两态闸：治理关 = 不报；治理开 = 报；收回后回退即不红；
 * 2. 判据收窄不是静默过滤：上屏来自 `arityOutcomeOf` 结构分档，不按文案子串筛；
 * 3. 显式调用选项优先于治理放行（既有测试通道不被治理闸挡住）；
 * 4. 记录清洗：非布尔 / 缺席 ⇒ false；折算与不可变更新保留其余格子。
 *
 * 本文件不跑真语料（本机语料不在盘，`tools/corpus.mjs --print` rc=1）；夹具只钉判据面。
 */
import { describe, expect, it } from 'vitest';
import type { ErbParam, LineDecoration } from '@kojo/plugin-api';
import {
  ARITY_MISMATCH_CODE,
  arityOutcomeOf,
  collectArityDiagnostics,
  type ErbCallSite,
} from '../src/arity';
import {
  EMPTY_RULE_SWITCH_POLICY,
  collectErbSemanticDiagnostics,
  emptyGovernanceRecord,
  governanceProjectOf,
  policyOfRecord,
  sanitizeGovernanceRecord,
  upsertGovernanceRecord,
} from '../src/offload';

const p = (name: string, hasDefault = false): ErbParam => ({ name, hasDefault });

/** 带下标、非 ARG 家族的槽：私有数组形与全局数组元素形在本层同构 */
const PRIV_ARRAY = [p('PRIV:0'), p('PRIV:1')];
const GLOBAL_ARRAY = [p('G_ARR:1'), p('G_ARR:2')];

const catalogOf = (table: Record<string, readonly ErbParam[]>) => (name: string) =>
  table[name] ?? null;

const SITE: ErbCallSite = {
  line: 1,
  name: 'FOO',
  nameStart: 5,
  nameEnd: 8,
  given: 1,
  argFirst: 9,
  argLast: 10,
  spans: [{ start: 9, end: 10 }],
};

const CALL_TEXT = 'CALL FOO, 1\n';

/* ------------------------------ 判据层：两类同构（收窄不可行的证据） ------------------------------ */

describe('outcome 层：私有数组形与全局数组元素形给出同一分档', () => {
  it('两类都判 missing-required —— 本层事实分不开，故整档默认关', () => {
    const priv = arityOutcomeOf(SITE, PRIV_ARRAY);
    const global = arityOutcomeOf(SITE, GLOBAL_ARRAY);
    expect(priv.kind).toBe('missing-required');
    expect(global.kind).toBe('missing-required');
    // 若哪天本层拿到了「基础名声明位置」事实，应当能把 PRIV 这一族摘出去；
    // 在此之前收窄判据 = 无米之炊，不许用文案子串硬筛。
  });
});

/* ------------------------------ 两态闸：治理关 / 开 / 收回 ------------------------------ */

describe('collectArityDiagnostics · 影子档两态', () => {
  const catalog = catalogOf({ FOO: GLOBAL_ARRAY });

  it('关（缺省）：少给必需不上屏；开：同一调用必报（判据活着，不是死支）', () => {
    const off = collectArityDiagnostics({ path: 'A.ERB', text: CALL_TEXT, catalog });
    expect(off).toEqual([]);

    const on = collectArityDiagnostics({
      path: 'A.ERB',
      text: CALL_TEXT,
      catalog,
      diagnoseMissingRequired: true,
    });
    expect(on).toHaveLength(1);
    expect(on[0]!.code).toBe(ARITY_MISMATCH_CODE);
  });

  it('回退即不红：显式开过后收回，装饰重新消失', () => {
    const on = collectArityDiagnostics({
      path: 'A.ERB',
      text: CALL_TEXT,
      catalog,
      diagnoseMissingRequired: true,
    });
    expect(on).toHaveLength(1);
    const off = collectArityDiagnostics({ path: 'A.ERB', text: CALL_TEXT, catalog });
    expect(off).toEqual([]);
  });
});

describe('collectErbSemanticDiagnostics · 治理策略接入', () => {
  const options = {
    arityCatalog: catalogOf({ FOO: GLOBAL_ARRAY }),
    undefinedNames: { maxSuggestions: 0 } as const,
  };

  const arityReds = (list: readonly LineDecoration[]) => list.filter((d) => d.code === ARITY_MISMATCH_CODE);

  it('空策略（治理关）：arity 档不上屏', () => {
    const out = collectErbSemanticDiagnostics({ path: 'A.ERB', text: CALL_TEXT }, null, {
      ...options,
      governance: { policy: EMPTY_RULE_SWITCH_POLICY },
    });
    expect(arityReds(out.decorations)).toEqual([]);
  });

  it('治理显式放行：同一条调用上屏；收回策略后回退即不红', () => {
    const on = collectErbSemanticDiagnostics({ path: 'A.ERB', text: CALL_TEXT }, null, {
      ...options,
      governance: { policy: { ...EMPTY_RULE_SWITCH_POLICY, missingRequiredEnabled: true } },
    });
    expect(arityReds(on.decorations)).toHaveLength(1);

    const off = collectErbSemanticDiagnostics({ path: 'A.ERB', text: CALL_TEXT }, null, {
      ...options,
      governance: { policy: EMPTY_RULE_SWITCH_POLICY },
    });
    expect(arityReds(off.decorations)).toEqual([]);
  });

  it('显式调用选项优先于治理放行：显式 false 压住治理开', () => {
    const out = collectErbSemanticDiagnostics({ path: 'A.ERB', text: CALL_TEXT }, null, {
      ...options,
      diagnoseMissingRequired: false,
      governance: { policy: { ...EMPTY_RULE_SWITCH_POLICY, missingRequiredEnabled: true } },
    });
    expect(arityReds(out.decorations)).toEqual([]);
  });

  it('A/B 对拍：放行只多出 arity 少给必需一条，不冒出别的码', () => {
    const base = collectErbSemanticDiagnostics({ path: 'A.ERB', text: CALL_TEXT }, null, options);
    const opened = collectErbSemanticDiagnostics({ path: 'A.ERB', text: CALL_TEXT }, null, {
      ...options,
      governance: { policy: { ...EMPTY_RULE_SWITCH_POLICY, missingRequiredEnabled: true } },
    });
    expect(opened.decorations.length - base.decorations.length).toBe(1);
    expect(arityReds(opened.decorations)).toHaveLength(1);
  });
});

/* ------------------------------ 记录清洗 / 折算 ------------------------------ */

describe('治理记录：影子档布尔清洗与不可变更新', () => {
  it('非布尔 / 缺席 ⇒ false；true 原样保留', () => {
    const rec = sanitizeGovernanceRecord({
      v: 1,
      projects: {
        '/root/a': { disabledCodes: [], disabledRules: [], baseline: {}, missingRequiredEnabled: true },
        '/root/b': { disabledCodes: [], disabledRules: [], baseline: {}, missingRequiredEnabled: 'yes' },
        '/root/c': { disabledCodes: [], disabledRules: [], baseline: {} },
      },
    });
    expect(rec.projects['/root/a']!.missingRequiredEnabled).toBe(true);
    expect(rec.projects['/root/b']!.missingRequiredEnabled).toBe(false);
    expect(rec.projects['/root/c']!.missingRequiredEnabled).toBe(false);
  });

  it('policyOfRecord 透传放行态；缺席项目 = false', () => {
    const on = policyOfRecord({ disabledCodes: [], disabledRules: [], baseline: {}, missingRequiredEnabled: true });
    expect(on.missingRequiredEnabled).toBe(true);
    const off = policyOfRecord({ disabledCodes: [], disabledRules: [], baseline: {} });
    expect(off.missingRequiredEnabled).toBe(false);
  });

  it('upsert 只改影子档，名单 / 基线 / 其余项目原样保留', () => {
    const seed = upsertGovernanceRecord(emptyGovernanceRecord(), '/root/a', {
      disabledCodes: ['ERB_ARITY_MISMATCH'],
      disabledRules: [],
      baseline: { k: 1 },
    });
    const next = upsertGovernanceRecord(seed, '/root/a', { missingRequiredEnabled: true });
    const proj = governanceProjectOf(next, '/root/a');
    expect(proj.missingRequiredEnabled).toBe(true);
    expect(proj.disabledCodes).toEqual(['ERB_ARITY_MISMATCH']);
    expect(proj.baseline).toEqual({ k: 1 });
    // 原记录未被原地改写
    expect(governanceProjectOf(seed, '/root/a').missingRequiredEnabled).toBe(false);
  });
});
