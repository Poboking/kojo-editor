// @vitest-environment happy-dom
/**
 * ERBDIAG-GOV 面板接线批 · 治理读数面的钉子。
 *
 * 口径一句话：被按码 / 按规则关掉的检查、被文件内抑制指令压掉的条目，作者在问题面板
 * 上必须看得见「这条为什么不报」。读数与 `problem-store` 同源——关闭名单只从宿主座
 * 读到的服务快照来，面板不许自己再算一份；抑制清单复用 erb-parser 的既有纯解析器，
 * 不造第二份指令扫描。
 *
 * 四组判据：
 * 1. 投影：关闭码 / 关闭规则 / 文件内抑制三类行各自成形，基线数与影子档状态随快照过；
 * 2. 缺席即空：宿主座未装配、服务取不到、文档未打开 ⇒ 如实空读数，不猜空名单、不编文本；
 * 3. 同源：关闭名单不从问题条目反推（store 里有同码条目也不参与名单派生）；
 * 4. 面板 markup：装配后治理区上屏；未装配时旧面板零治理区（回归旧行为）。
 */
import { afterEach, describe, expect, it } from 'vitest';
import { createElement as h } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { ProblemPanel } from '../src/ui/ProblemPanel';
import {
  clearAllProblems,
  setGovernanceHost,
  setProblems,
  type EditorProblem,
  type GovernanceHost,
} from '../src/ui/problem-store';
import { buildGovernanceReadout } from '../src/ui/problem-filter';

const F1 = 'C:/game/ERB/001/M_KOJO_K1_1.ERB';

afterEach(() => {
  setGovernanceHost(null);
  clearAllProblems();
});

const mkProblem = (over: Partial<EditorProblem> = {}): EditorProblem => ({
  path: F1,
  line: 1,
  severity: 'error',
  message: '结构不闭合',
  ...over,
});

describe('治理读数投影：关闭码 / 关闭规则 / 文件内抑制三类行', () => {
  it('快照名单 + 打开文本 ⇒ 三类行成形，基线数与影子档状态随快照过', () => {
    const host: GovernanceHost = {
      snapshot: () => ({
        disabledCodes: ['ERB_ARITY_MISMATCH'],
        disabledRules: ['arity'],
        baselineCount: 3,
        missingRequiredEnabled: true,
      }),
      documentOf: (path) =>
        path === F1
          ? {
              text: [
                '@FOO',
                'PRINTL 1 ; kojo:ignore ERB_UNDEFINED_NAME',
                '',
                '',
                '; kojo:ignore',
              ].join('\n'),
            }
          : null,
    };

    const readout = buildGovernanceReadout(host, [F1]);

    expect(readout.available).toBe(true);
    expect(readout.codeRows).toEqual([
      { code: 'ERB_ARITY_MISMATCH', name: '实参少给了', title: expect.stringContaining('ERB_ARITY_MISMATCH') },
    ]);
    expect(readout.ruleRows).toEqual([{ rule: 'arity' }]);
    expect(readout.suppressRows).toEqual([
      { path: F1, line: 2, wildcard: false, codes: ['ERB_UNDEFINED_NAME'] },
      { path: F1, line: 5, wildcard: true, codes: [] },
    ]);
    expect(readout.baselineCount).toBe(3);
    expect(readout.missingRequiredEnabled).toBe(true);
  });

  it('规则行原样保留规则键；未登记码回落原码（不编造中文名）', () => {
    const host: GovernanceHost = {
      snapshot: () => ({ disabledCodes: ['ERB_NOT_REGISTERED_CODE'], disabledRules: [], baselineCount: 0, missingRequiredEnabled: false }),
      documentOf: () => null,
    };
    const readout = buildGovernanceReadout(host, []);
    expect(readout.codeRows).toEqual([
      { code: 'ERB_NOT_REGISTERED_CODE', name: 'ERB_NOT_REGISTERED_CODE', title: 'ERB_NOT_REGISTERED_CODE' },
    ]);
  });
});

describe('缺席即空：不猜空名单、不编文本', () => {
  it('宿主座 null ⇒ 不可用，三类行全空、计数归零', () => {
    const readout = buildGovernanceReadout(null, [F1]);
    expect(readout.available).toBe(false);
    expect(readout.codeRows).toEqual([]);
    expect(readout.ruleRows).toEqual([]);
    expect(readout.suppressRows).toEqual([]);
    expect(readout.baselineCount).toBe(0);
    expect(readout.missingRequiredEnabled).toBe(false);
  });

  it('服务取不到快照（snapshot 返回 null）⇒ 不可用', () => {
    const host: GovernanceHost = { snapshot: () => null, documentOf: () => ({ text: '@F\n' }) };
    expect(buildGovernanceReadout(host, [F1]).available).toBe(false);
  });

  it('文档未打开（documentOf 返回 null）⇒ 抑制行不出，不读盘猜文本', () => {
    const host: GovernanceHost = {
      snapshot: () => ({ disabledCodes: [], disabledRules: [], baselineCount: 0, missingRequiredEnabled: false }),
      documentOf: () => null,
    };
    const readout = buildGovernanceReadout(host, [F1]);
    expect(readout.suppressRows).toEqual([]);
  });
});

describe('同源：关闭名单只从服务快照来，不从问题条目反推', () => {
  it('快照空名单时，store 里即便有同码条目也不进关闭名单', () => {
    const host: GovernanceHost = {
      snapshot: () => ({ disabledCodes: [], disabledRules: [], baselineCount: 0, missingRequiredEnabled: false }),
      documentOf: () => null,
    };
    setProblems(F1, [mkProblem({ code: 'ERB_ARITY_MISMATCH' })]);
    const readout = buildGovernanceReadout(host, [F1]);
    expect(readout.codeRows).toEqual([]);
    expect(readout.ruleRows).toEqual([]);
  });
});

describe('面板 markup：治理区随宿主座装配 / 缺席', () => {
  it('装配后上屏关闭码中文名、规则键与抑制行号', () => {
    setGovernanceHost({
      snapshot: () => ({ disabledCodes: ['ERB_ARITY_MISMATCH'], disabledRules: ['arity'], baselineCount: 2, missingRequiredEnabled: false }),
      documentOf: (path) =>
        path === F1 ? { text: ['@FOO', '; kojo:ignore ERB_UNDEFINED_NAME'].join('\n') } : null,
    });
    setProblems(F1, [mkProblem()]);
    const markup = renderToStaticMarkup(h(ProblemPanel, { onReveal: () => undefined }));
    expect(markup).toContain('实参少给了');
    expect(markup).toContain('arity');
    expect(markup).toContain('data-gov-suppress-line="2"');
  });

  it('未装配宿主座 ⇒ 面板不画治理区（旧行为零回归）', () => {
    setProblems(F1, [mkProblem()]);
    const markup = renderToStaticMarkup(h(ProblemPanel, { onReveal: () => undefined }));
    expect(markup).not.toContain('prob-gov');
  });
});
