/**
 * ERBDIAG-GOV U2 · 规则开关（按码 / 按规则关闭）判据。
 *
 * 硬红线（BOARD ERBDIAG-GOV ② + 铁律四）：
 * 1. 关闭只影响被点名的那一码 / 那一规则：同文件 A/B 逐码对拍，其余码数量与内容一字不变；
 * 2. 每枚受影响码在「开 / 关」两态各有一条闸——不许「关了还红」，也不许「开了不红」；
 * 3. 治理账码（失败账 / 非法指令自身）永不被关闭；
 * 4. 被关掉的检查可见：`disabledByPolicy` 逐条留账，本文件被关掉的码 / 规则折成一条
 *    `ERB_GOVERNANCE_SWITCH_ACTIVE` info 诊断上屏，不许检查凭空消失。
 *
 * 本文件不跑真语料（本机语料不在盘，`tools/corpus.mjs --print` rc=1）；夹具只钉判据面。
 */
import { describe, expect, it } from 'vitest';
import type { ErbIndex, LineDecoration } from '@kojo/plugin-api';
import { aggregateIndex } from '../src/snapshot';
import { parseErbText } from '../src/scanner';
import {
  DIAGNOSTIC_RULE_KEYS,
  ERB_GOVERNANCE_SWITCH_ACTIVE,
  EMPTY_RULE_SWITCH_POLICY,
  RULE_DIAGNOSTIC_CODES,
  applyRuleSwitch,
  collectErbSemanticDiagnostics,
  emptyGovernanceRecord,
  governanceProjectOf,
  isCodeDisabledByPolicy,
  policyOfRecord,
  ruleOfCode,
  sanitizeGovernanceRecord,
  upsertGovernanceRecord,
  type DiagnosticRuleKey,
} from '../src/offload';

/* ------------------------------ 夹具 ------------------------------ */

const DECLS = ['#DIM GLOBAL_A, 10'].join('\n');

/** 两条必需下标形参；少给一条 ⇒ ERB_ARITY_MISMATCH */
const TWO_REQUIRED = [
  { name: 'ARR:1', hasDefault: false },
  { name: 'ARR:2', hasDefault: false },
];

/** 三条腿各出一条：未定义名 / 实参少给 / 内建实参越界 */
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
  return { files, byName, fingerprint: 'gov-switch-test', fileMtimes: new Map(), fileSizes: new Map() };
}

const INDEX = indexOf([
  { path: 'C:/game/ERB/DIM.ERB', text: DECLS },
  { path: CALLER_PATH, text: CALLER },
]);

/** 全部可被关闭的码（规则表展开；治理账码不在内） */
const CLOSABLE_CODES: string[] = DIAGNOSTIC_RULE_KEYS.flatMap((rule) => RULE_DIAGNOSTIC_CODES[rule]);

function deco(code: string): LineDecoration {
  return { line: 1, severity: 'warning', message: `msg ${code}`, code };
}

const policyWith = (patch: { codes?: readonly string[]; rules?: readonly DiagnosticRuleKey[] }) => ({
  disabledCodes: new Set(patch.codes ?? []),
  disabledRules: new Set(patch.rules ?? []),
  missingRequiredEnabled: false,
});

/* ------------------------------ 规则注册表对账 ------------------------------ */

describe('规则注册表：码 → 规则映射逐码可查', () => {
  it('每条登记的码都能反查到规则，且规则码表与反查表一致', () => {
    for (const rule of DIAGNOSTIC_RULE_KEYS) {
      for (const code of RULE_DIAGNOSTIC_CODES[rule]) {
        expect(ruleOfCode(code)).toBe(rule);
      }
    }
  });

  it('治理账码 / 未登记码反查为 undefined', () => {
    expect(ruleOfCode('ERB_DIAGNOSTICS_RULE_FAILED')).toBeUndefined();
    expect(ruleOfCode('ERB_INVALID_SUPPRESS_DIRECTIVE')).toBeUndefined();
    expect(ruleOfCode(undefined)).toBeUndefined();
    expect(ruleOfCode('')).toBeUndefined();
  });
});

/* ------------------------------ 过滤闸：逐码开 / 关 ------------------------------ */

describe('GOV 开关：每条可关闭码两态闸', () => {
  for (const code of CLOSABLE_CODES) {
    it(`${code}：空策略照红；按码关闭被剔除；恢复后回红`, () => {
      // 关：空策略 ⇒ 原样保留（不许开了不红）
      const off = applyRuleSwitch([deco(code)], EMPTY_RULE_SWITCH_POLICY);
      expect(off).toHaveLength(1);

      // 开：按码关闭 ⇒ 剔除（不许关了还红）
      const named = applyRuleSwitch([deco(code)], policyWith({ codes: [code] }));
      expect(named).toHaveLength(0);

      // 回退：策略清空 ⇒ 重新上屏（回退即红）
      const restored = applyRuleSwitch([deco(code)], EMPTY_RULE_SWITCH_POLICY);
      expect(restored).toHaveLength(1);
    });
  }

  it('按规则关闭：整规则的码全被剔除，其余规则的码一字不动', () => {
    const sample: LineDecoration[] = [
      deco('ERB_ARITY_MISMATCH'), // arity
      deco('ERB_UNDEFINED_NAME'), // undefined-name
      deco('ERB_BUILTIN_ARG_RANGE'), // builtin-args
    ];
    const byRule = applyRuleSwitch(sample, policyWith({ rules: ['builtin-args'] }));
    expect(byRule.map((d) => d.code)).toEqual(['ERB_ARITY_MISMATCH', 'ERB_UNDEFINED_NAME']);
  });

  it('治理账码永不被关闭：即便点名也剔不掉失败账与非法指令自身', () => {
    const governance: LineDecoration[] = [
      { line: 1, severity: 'warning', message: 'rule failed', code: 'ERB_DIAGNOSTICS_RULE_FAILED' },
      { line: 1, severity: 'warning', message: 'bad directive', code: 'ERB_INVALID_SUPPRESS_DIRECTIVE' },
    ];
    const policy = policyWith({
      codes: ['ERB_DIAGNOSTICS_RULE_FAILED', 'ERB_INVALID_SUPPRESS_DIRECTIVE'],
    });
    expect(applyRuleSwitch(governance, policy)).toHaveLength(2);
    expect(isCodeDisabledByPolicy(policy, 'ERB_DIAGNOSTICS_RULE_FAILED')).toBe(false);
    expect(isCodeDisabledByPolicy(policy, 'ERB_INVALID_SUPPRESS_DIRECTIVE')).toBe(false);
  });

  it('无码诊断不参与按码 / 按规则关闭', () => {
    const bare: LineDecoration = { line: 1, severity: 'warning', message: 'no code' };
    expect(isCodeDisabledByPolicy(EMPTY_RULE_SWITCH_POLICY, bare.code)).toBe(false);
    expect(applyRuleSwitch([bare], policyWith({ rules: [...DIAGNOSTIC_RULE_KEYS] }))).toHaveLength(1);
  });
});

/* ------------------------------ 端到端：collect 源头过滤 + 可见性账 ------------------------------ */

function semanticOf(text: string, policy = EMPTY_RULE_SWITCH_POLICY) {
  return collectErbSemanticDiagnostics(
    { path: CALLER_PATH, text },
    INDEX,
    {
      diagnoseMissingRequired: true,
      undefinedNames: { maxSuggestions: 0 },
      arityCatalog: (name) => (name === 'FUNC_TWO' ? TWO_REQUIRED : null),
      governance: { policy },
    },
  );
}

const byCode = (list: readonly LineDecoration[]) => {
  const map = new Map<string, LineDecoration[]>();
  for (const d of list) map.set(d.code ?? '', [...(map.get(d.code ?? '') ?? []), d]);
  return map;
};

describe('端到端：开关在源头过滤，其余码一字不变', () => {
  it('基线夹具三条腿都真出诊断（否则下面的对拍没有证明力）', () => {
    const base = semanticOf(CALLER).decorations;
    expect(base.some((d) => d.code === 'ERB_UNDEFINED_NAME')).toBe(true);
    expect(base.some((d) => d.code === 'ERB_ARITY_MISMATCH')).toBe(true);
    expect(base.some((d) => d.code === 'ERB_BUILTIN_ARG_RANGE')).toBe(true);
  });

  it('A/B 对拍：按码关闭一条，其余码数量与内容一字不变', () => {
    const base = semanticOf(CALLER);
    const after = semanticOf(CALLER, policyWith({ codes: ['ERB_UNDEFINED_NAME'] }));

    // 被点名的那条必须消失（不许「关了还红」）
    expect(after.decorations.some((d) => d.code === 'ERB_UNDEFINED_NAME')).toBe(false);

    // 其余码逐条相等：按码分组，除被关闭码与治理可见性码外两组深度一致
    const beforeMap = byCode(base.decorations);
    const afterMap = byCode(after.decorations);
    for (const [code, beforeList] of beforeMap) {
      if (code === 'ERB_UNDEFINED_NAME') continue;
      expect(afterMap.get(code) ?? [], `码 ${code} 关闭后不该变化`).toEqual(beforeList);
    }
    for (const code of afterMap.keys()) {
      expect(beforeMap.has(code) || code === ERB_GOVERNANCE_SWITCH_ACTIVE, `关闭后冒出基线没有的码 ${code}`).toBe(true);
    }
  });

  it('按规则关闭：规则下所有码消失，别规则的码保留', () => {
    const after = semanticOf(CALLER, policyWith({ rules: ['arity'] }));
    expect(after.decorations.some((d) => d.code === 'ERB_ARITY_MISMATCH')).toBe(false);
    expect(after.decorations.some((d) => d.code === 'ERB_UNDEFINED_NAME')).toBe(true);
    expect(after.decorations.some((d) => d.code === 'ERB_BUILTIN_ARG_RANGE')).toBe(true);
  });

  it('被关掉的条目逐条留在 disabledByPolicy 账上（铁律四：不凭空消失）', () => {
    const after = semanticOf(CALLER, policyWith({ codes: ['ERB_UNDEFINED_NAME'] }));
    expect(after.disabledByPolicy.some((d) => d.code === 'ERB_UNDEFINED_NAME')).toBe(true);
    // 未被关闭的条目不许混进关闭账
    expect(after.disabledByPolicy.every((d) => d.code === 'ERB_UNDEFINED_NAME')).toBe(true);
  });

  it('有被关掉的条目 ⇒ 上屏一条治理可见性诊断；没有 ⇒ 不出空提示', () => {
    const active = semanticOf(CALLER, policyWith({ codes: ['ERB_UNDEFINED_NAME'] }));
    const visibility = active.decorations.filter((d) => d.code === ERB_GOVERNANCE_SWITCH_ACTIVE);
    expect(visibility).toHaveLength(1);
    expect(visibility[0]!.severity).toBe('info');
    expect(visibility[0]!.message).toContain('ERB_UNDEFINED_NAME');

    const idle = semanticOf(CALLER, EMPTY_RULE_SWITCH_POLICY);
    expect(idle.decorations.some((d) => d.code === ERB_GOVERNANCE_SWITCH_ACTIVE)).toBe(false);
  });

  it('回退：从名单移除后诊断重新上屏（回退即红）', () => {
    const disabled = semanticOf(CALLER, policyWith({ codes: ['ERB_ARITY_MISMATCH'] }));
    expect(disabled.decorations.some((d) => d.code === 'ERB_ARITY_MISMATCH')).toBe(false);
    const restored = semanticOf(CALLER, EMPTY_RULE_SWITCH_POLICY);
    expect(restored.decorations.some((d) => d.code === 'ERB_ARITY_MISMATCH')).toBe(true);
  });
});

/* ------------------------------ 持久化记录：清洗 / 对账 / 不可变更新 ------------------------------ */

describe('治理记录：读盘清洗与项目级隔离', () => {
  it('坏形状一律回退空记录，绝不抛', () => {
    expect(sanitizeGovernanceRecord(undefined)).toEqual(emptyGovernanceRecord());
    expect(sanitizeGovernanceRecord(null)).toEqual(emptyGovernanceRecord());
    expect(sanitizeGovernanceRecord({ v: 2, projects: {} })).toEqual(emptyGovernanceRecord());
    expect(sanitizeGovernanceRecord('nope')).toEqual(emptyGovernanceRecord());
  });

  it('单条目损坏跳过，合法条目保留；治理账码不许进关闭名单', () => {
    const raw = {
      v: 1,
      projects: {
        '/root/a': {
          disabledCodes: ['erb_undefined_name', 'ERB_DIAGNOSTICS_RULE_FAILED', 42, ''],
          disabledRules: ['arity', 'no-such-rule', 'builtin-args'],
          baseline: { k: 2, bad: -1, o: 'x' },
        },
        '/root/b': 'not-an-object',
      },
    };
    const rec = sanitizeGovernanceRecord(raw);
    const proj = rec.projects['/root/a']!;
    expect(proj.disabledCodes).toEqual(['ERB_UNDEFINED_NAME']);
    expect(proj.disabledRules).toEqual(['arity', 'builtin-args']);
    expect(proj.baseline).toEqual({ k: 2 });
    expect(rec.projects['/root/b']).toBeUndefined();
  });

  it('upsert 只改点名项目，其余项目原样保留（不可变更新）', () => {
    const seed = upsertGovernanceRecord(emptyGovernanceRecord(), '/root/a', {
      disabledCodes: ['ERB_UNDEFINED_NAME'],
      disabledRules: [],
      baseline: {},
    });
    const next = upsertGovernanceRecord(seed, '/root/b', {
      disabledCodes: [],
      disabledRules: ['arity'],
      baseline: {},
    });
    expect(next.projects['/root/a']!.disabledCodes).toEqual(['ERB_UNDEFINED_NAME']);
    expect(next.projects['/root/b']!.disabledRules).toEqual(['arity']);
    // 原记录未被原地改写
    expect(seed.projects['/root/b']).toBeUndefined();
  });

  it('记录 → 策略折算：缺席项目 = 空策略', () => {
    const rec = sanitizeGovernanceRecord({ v: 1, projects: {} });
    const proj = governanceProjectOf(rec, '/root/x');
    expect(policyOfRecord(proj)).toEqual(EMPTY_RULE_SWITCH_POLICY);
  });
});
