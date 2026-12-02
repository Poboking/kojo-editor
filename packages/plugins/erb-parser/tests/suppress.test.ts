/**
 * ERBDIAG-GOV U1 · 单条抑制（行尾指令 + 💡 忽略）判据。
 *
 * 硬红线（BOARD ERBDIAG-GOV）：
 * 1. 抑制只影响被点名的那些码：同文件 A/B 逐码对拍，其余码数量与内容一字不变；
 * 2. 每条可抑制码在「开 / 关」两态各有一条闸——不许「关了还红」，也不许「开了不红」；
 * 3. 抑制指令写错必须报「无法解析的抑制指令」，不许静默吞；
 * 4. 抑制清单随文件走：只存在于源文件的 ERB 注释里，不落外部配置。
 *
 * 本文件不跑真语料（本机语料不在盘，`tools/corpus.mjs --print` rc=1）；夹具只钉判据面。
 */
import { describe, expect, it } from 'vitest';
import type { ErbIndex, LineDecoration } from '@kojo/plugin-api';
import { aggregateIndex } from '../src/snapshot';
import { parseErbText } from '../src/scanner';
import { collectErbSemanticDiagnostics } from '../src/offload';
import {
  ERB_INVALID_SUPPRESS_DIRECTIVE,
  applySuppression,
  applySuppressAction,
  buildSuppressActions,
  isCodeSuppressed,
  parseSuppressDirectives,
} from '../src/offload';

/* ------------------------------ 夹具 ------------------------------ */

const DECLS = ['#DIM GLOBAL_A, 10'].join('\n');

/** 两条必需下标形参；少给一条 ⇒ ERB_ARITY_MISMATCH（裸名形参引擎会兜底，不判，见 arity 头注） */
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
  return { files, byName, fingerprint: 'gov-test', fileMtimes: new Map(), fileSizes: new Map() };
}

const INDEX = indexOf([
  { path: 'C:/game/ERB/DIM.ERB', text: DECLS },
  { path: CALLER_PATH, text: CALLER },
]);

function semanticOf(text: string) {
  return collectErbSemanticDiagnostics({ path: CALLER_PATH, text }, INDEX, {
    diagnoseMissingRequired: true,
    undefinedNames: { maxSuggestions: 0 },
    arityCatalog: (name) => (name === 'FUNC_TWO' ? TWO_REQUIRED : null),
  }).decorations;
}

const codesOf = (decos: readonly LineDecoration[]): string[] =>
  decos.map((d) => d.code ?? '').sort();

/* ------------------------------ 解析器单元 ------------------------------ */

describe('抑制指令解析：合法形态', () => {
  it('点名单个码', () => {
    const { directives, invalid } = parseSuppressDirectives(['; kojo:ignore ERB_UNDEFINED_NAME']);
    expect(invalid).toEqual([]);
    const dir = directives.get(1);
    expect(dir?.wildcard).toBe(false);
    expect([...(dir?.codes ?? [])]).toEqual(['ERB_UNDEFINED_NAME']);
  });

  it('逗号 / 空格两种分隔都认，大小写归一', () => {
    const comma = parseSuppressDirectives(['; kojo:ignore ERB_UNDEFINED_NAME, ERB_ARITY_MISMATCH']);
    expect([...(comma.directives.get(1)?.codes ?? [])].sort()).toEqual([
      'ERB_ARITY_MISMATCH',
      'ERB_UNDEFINED_NAME',
    ]);
    const space = parseSuppressDirectives(['; kojo:ignore ERB_BUILTIN_ARGS ERB_BUILTIN_ARG_TYPE']);
    expect([...(space.directives.get(1)?.codes ?? [])].sort()).toEqual([
      'ERB_BUILTIN_ARGS',
      'ERB_BUILTIN_ARG_TYPE',
    ]);
  });

  it('不带码名单 = 整行全部抑制（wildcard）', () => {
    const { directives, invalid } = parseSuppressDirectives(['; kojo:ignore']);
    expect(invalid).toEqual([]);
    const dir = directives.get(1);
    expect(dir?.wildcard).toBe(true);
    expect(dir?.codes.size).toBe(0);
  });

  it('普通备注注释不被当成指令', () => {
    const { directives, invalid } = parseSuppressDirectives(['; 这是作者写的备注，不是指令']);
    expect(directives.size).toBe(0);
    expect(invalid).toEqual([]);
  });

  it('字符串里的分号不是注释起点', () => {
    const { directives, invalid } = parseSuppressDirectives(['PRINT "a;b;c"']);
    expect(directives.size).toBe(0);
    expect(invalid).toEqual([]);
  });
});

describe('抑制指令解析：写错必须报「无法解析的抑制指令」', () => {
  it('未知码名 ⇒ 新码诊断，且不静默当成合法指令', () => {
    const { directives, invalid } = parseSuppressDirectives(['; kojo:ignore ERB_NO_SUCH_CODE']);
    expect(directives.size).toBe(0);
    expect(invalid).toHaveLength(1);
    const bad = invalid[0]!;
    expect(bad.code).toBe(ERB_INVALID_SUPPRESS_DIRECTIVE);
    expect(bad.line).toBe(1);
    expect(bad.message).toContain('ERB_NO_SUCH_CODE');
  });

  it('残片不是合法码写法 ⇒ 诊断指出位置', () => {
    const { directives, invalid } = parseSuppressDirectives(['; kojo:ignore junk! 残缺']);
    expect(invalid).toHaveLength(2);
    for (const bad of invalid) expect(bad.code).toBe(ERB_INVALID_SUPPRESS_DIRECTIVE);
    // 合法部分仍生效：残片不许把整份指令一起吞掉
    expect(directives.size).toBe(0);
  });

  it('未认识的 kojo: 动词 ⇒ 诊断（typo 不许静默通过）', () => {
    const { directives, invalid } = parseSuppressDirectives(['; kojo:banana ERB_UNDEFINED_NAME']);
    expect(directives.size).toBe(0);
    expect(invalid).toHaveLength(1);
    expect(invalid[0]!.code).toBe(ERB_INVALID_SUPPRESS_DIRECTIVE);
  });

  it('一个指令里合法码 + 残片：合法码照常抑制，残片单独报', () => {
    const { directives, invalid } = parseSuppressDirectives([
      '; kojo:ignore ERB_UNDEFINED_NAME, 残片!',
    ]);
    expect(invalid).toHaveLength(1);
    expect([...(directives.get(1)?.codes ?? [])]).toEqual(['ERB_UNDEFINED_NAME']);
  });
});

/* ------------------------------ 过滤闸：逐码开 / 关 ------------------------------ */

const SUPPRESSIBLE = [
  'ERB_UNDEFINED_NAME',
  'ERB_ARITY_MISMATCH',
  'ERB_BUILTIN_ARGS',
  'ERB_BUILTIN_ARG_TYPE',
  'ERB_BUILTIN_ARG_RANGE',
] as const;

function deco(code: string): LineDecoration {
  return { line: 1, severity: 'warning', message: `msg ${code}`, code };
}

describe('GOV 过滤：每条可抑制码两态闸', () => {
  for (const code of SUPPRESSIBLE) {
    it(`${code}：关（无指令）照红；开（点名）被抑制；开（wildcard）被抑制`, () => {
      // 关：没有指令 ⇒ 原样保留
      const off = applySuppression([deco(code)], new Map());
      expect(off).toHaveLength(1);

      // 开：点名该码 ⇒ 剔除
      const named = applySuppression([deco(code)], new Map([[1, { line: 1, wildcard: false, codes: new Set([code]) }]]));
      expect(named).toHaveLength(0);

      // 开：wildcard ⇒ 剔除
      const wild = applySuppression([deco(code)], new Map([[1, { line: 1, wildcard: true, codes: new Set() }]]));
      expect(wild).toHaveLength(0);
    });
  }

  it('治理账码永不被抑制：wildcard 也剔不掉失败账与非法指令自身', () => {
    const governance: LineDecoration[] = [
      { line: 1, severity: 'warning', message: 'rule failed', code: 'ERB_DIAGNOSTICS_RULE_FAILED' },
      { line: 1, severity: 'warning', message: 'bad directive', code: ERB_INVALID_SUPPRESS_DIRECTIVE },
    ];
    const out = applySuppression(governance, new Map([[1, { line: 1, wildcard: true, codes: new Set() }]]));
    expect(out).toHaveLength(2);
  });

  it('isCodeSuppressed：未点名 / wildcard / 点名三态', () => {
    const none = undefined;
    expect(isCodeSuppressed(none, 'ERB_UNDEFINED_NAME')).toBe(false);
    const named = { line: 1, wildcard: false, codes: new Set(['ERB_UNDEFINED_NAME']) };
    expect(isCodeSuppressed(named, 'ERB_UNDEFINED_NAME')).toBe(true);
    expect(isCodeSuppressed(named, 'ERB_ARITY_MISMATCH')).toBe(false);
    const wild = { line: 1, wildcard: true, codes: new Set<string>() };
    expect(isCodeSuppressed(wild, 'ERB_ARITY_MISMATCH')).toBe(true);
  });
});

/* ------------------------------ 端到端：collectErbSemanticDiagnostics ------------------------------ */

describe('端到端：抑制在源头过滤，其余码一字不变', () => {
  it('基线夹具三条腿都真出诊断（否则下面的对拍没有证明力）', () => {
    const base = semanticOf(CALLER);
    expect(codesOf(base)).toContain('ERB_UNDEFINED_NAME');
    expect(codesOf(base)).toContain('ERB_ARITY_MISMATCH');
    expect(codesOf(base)).toContain('ERB_BUILTIN_ARG_RANGE');
  });

  it('A/B 对拍：点名抑制一条码，其余码数量与内容一字不变', () => {
    const base = semanticOf(CALLER);
    const suppressedLine = CALLER.replace(
      '    IF UNDEFINED_A == 1',
      '    IF UNDEFINED_A == 1 ; kojo:ignore ERB_UNDEFINED_NAME',
    );
    const after = semanticOf(suppressedLine);

    // 被点名的那条必须消失（不许「关了还红」）
    expect(after.some((d) => d.code === 'ERB_UNDEFINED_NAME' && d.line === 2)).toBe(false);

    // 其余码逐条相等：按码分组，除被抑制码外两组深度一致
    const byCode = (list: readonly LineDecoration[]) => {
      const map = new Map<string, LineDecoration[]>();
      for (const d of list) {
        const key = d.code ?? '';
        map.set(key, [...(map.get(key) ?? []), d]);
      }
      return map;
    };
    const beforeMap = byCode(base);
    const afterMap = byCode(after);
    for (const [code, beforeList] of beforeMap) {
      if (code === 'ERB_UNDEFINED_NAME') continue;
      expect(afterMap.get(code) ?? [], `码 ${code} 抑制后不该变化`).toEqual(beforeList);
    }
    // 抑制后不得冒出基线没有的码
    for (const code of afterMap.keys()) {
      expect(beforeMap.has(code), `抑制后冒出基线没有的码 ${code}`).toBe(true);
    }
  });

  it('wildcard 指令只作用于本行：别行的诊断不动', () => {
    const base = semanticOf(CALLER);
    const wildLine = CALLER.replace(
      '        CALL FUNC_TWO, 1',
      '        CALL FUNC_TWO, 1 ; kojo:ignore',
    );
    const after = semanticOf(wildLine);

    expect(after.some((d) => d.code === 'ERB_ARITY_MISMATCH' && d.line === 3)).toBe(false);
    // 第 2 行未定义名、第 4 行越界照旧
    expect(after.some((d) => d.code === 'ERB_UNDEFINED_NAME' && d.line === 2)).toBe(true);
    expect(after.some((d) => d.code === 'ERB_BUILTIN_ARG_RANGE' && d.line === 4)).toBe(true);
    expect(base.length - after.length).toBe(1);
  });

  it('写错的指令上屏为「无法解析的抑制指令」，且未知码名不静默抑制任何东西', () => {
    const badLine = CALLER.replace(
      '    IF UNDEFINED_A == 1',
      '    IF UNDEFINED_A == 1 ; kojo:ignore ERB_NO_SUCH',
    );
    const out = semanticOf(badLine);
    expect(out.some((d) => d.code === ERB_INVALID_SUPPRESS_DIRECTIVE && d.line === 2)).toBe(true);
    // 指令没认成合法抑制 ⇒ 未定义名照样报
    expect(out.some((d) => d.code === 'ERB_UNDEFINED_NAME' && d.line === 2)).toBe(true);
  });
});

/* ------------------------------ 💡 忽略动作：改写计划 ------------------------------ */

describe('忽略动作：幂等合并、不破坏原行', () => {
  const requested: LineDecoration = {
    line: 2,
    severity: 'warning',
    message: '未定义的名称「UNDEFINED_A」',
    code: 'ERB_UNDEFINED_NAME',
  };

  it('干净行尾追加指令，代码部分原样保留', () => {
    const actions = buildSuppressActions(CALLER, [requested], 2);
    expect(actions).toHaveLength(1);
    const action = actions[0]!;
    expect(action.code).toBe('ERB_UNDEFINED_NAME');
    expect(action.edits).toHaveLength(1);
    const edit = action.edits[0]!;
    expect(edit.fromLine).toBe(2);
    expect(edit.toLine).toBe(2);
    expect(edit.newText.startsWith('    IF UNDEFINED_A == 1')).toBe(true);
    expect(edit.newText).toContain('kojo:ignore ERB_UNDEFINED_NAME');
  });

  it('已有指令时把新码合并进同一条，不堆第二条', () => {
    const text = 'X = 1 ; kojo:ignore ERB_ARITY_MISMATCH';
    const atLine1 = { ...requested, line: 1 };
    const actions = buildSuppressActions(text, [atLine1], 1);
    expect(actions).toHaveLength(1);
    expect(actions[0]!.edits[0]!.newText).toBe(
      'X = 1 ; kojo:ignore ERB_ARITY_MISMATCH, ERB_UNDEFINED_NAME',
    );
  });

  it('已有普通注释：保留原注释，另起抑制指令', () => {
    const text = '    IF UNDEFINED_A == 1 ; 旧备注';
    const atLine1 = { ...requested, line: 1 };
    const actions = buildSuppressActions(text, [atLine1], 1);
    const newText = actions[0]!.edits[0]!.newText;
    expect(newText).toContain('; 旧备注');
    expect(newText).toContain('kojo:ignore ERB_UNDEFINED_NAME');
  });

  it('幂等：指令已点名该码 ⇒ 不再产出动作（重复 Ctrl+. 不堆指令）', () => {
    const text = 'X = 1 ; kojo:ignore ERB_UNDEFINED_NAME';
    const atLine1 = { ...requested, line: 1 };
    expect(buildSuppressActions(text, [atLine1], 1)).toEqual([]);
  });

  it('applySuppressAction 落盘后文本与计划逐字相等', () => {
    const actions = buildSuppressActions(CALLER, [requested], 2);
    const applied = applySuppressAction(CALLER, actions[0]!);
    const lines = applied.split('\n');
    expect(lines[1]).toBe(actions[0]!.edits[0]!.newText);
  });

  it('治理账码不给忽略动作', () => {
    const ruleFailed: LineDecoration = {
      line: 1,
      severity: 'warning',
      message: 'rule failed',
      code: 'ERB_DIAGNOSTICS_RULE_FAILED',
    };
    expect(buildSuppressActions(CALLER, [ruleFailed], 1)).toEqual([]);
    const badDirective: LineDecoration = {
      line: 1,
      severity: 'warning',
      message: 'bad',
      code: ERB_INVALID_SUPPRESS_DIRECTIVE,
    };
    expect(buildSuppressActions(CALLER, [badDirective], 1)).toEqual([]);
  });
});
