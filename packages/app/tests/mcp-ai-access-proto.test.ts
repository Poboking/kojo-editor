// @vitest-environment happy-dom
/**
 * AI 接入原型落地（Issue #4）M2 / M3 判据：
 *  - 主面板能力档位三选（KitSelect）与「更改…」工作区行（data-settings-key 双向闭合）；
 *  - full / read 下发策略 + 同步活跃会话（撤销过的绝不重批）；custom 只 policy:null 停自动签发、
 *    不动现有会话授权并自动展开两层供逐项审批；
 *  - live 统计改「可用工具」「资源 / 提示」，纯数据驱动，数字随真源读数变；
 *  - 搜索跳转命中折叠内行 ⇒ `kojo:settings-unfold` 事件打开对应层；
 *  - start 先推策略再 mcp_start 并记 autoStart=true，stop 记 autoStart=false；
 *  - `restoreMcpAutoStartIfEnabled` 未开启零 IPC、开启先策略后启动、custom 推 null；
 *  - `queryMcpCapabilitySummary` 复用同一注册表 memo 与 scope 过滤口径。
 */
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, createElement as h, type ReactElement } from 'react';
import { createRoot } from 'react-dom/client';
import {
  SettingsAi,
  type McpCommandRunner,
  type McpScopeState,
} from '../src/mcp/settings-ai';
import {
  DEFAULT_GRANT_PRIVILEGED_TOOLS,
  restoreMcpAutoStartIfEnabled,
  type AiAccessTierMode,
} from '../src/mcp/default-grant';
import { rootIdOf } from '../src/mcp/workspace-root-id';
import {
  queryMcpCapabilitySummary,
  registerMcpHostBridge,
} from '../src/mcp/host-bridge';
import type { McpCapabilityRegistry, McpSessionScope } from '@kojo/mcp-host';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

beforeEach(() => {
  localStorage.clear();
});

const mounted: Array<{ root: ReturnType<typeof createRoot>; el: HTMLDivElement }> = [];

afterEach(async () => {
  for (const m of mounted.splice(0)) {
    await act(async () => {
      m.root.unmount();
    });
    m.el.remove();
  }
  document.body.innerHTML = '';
  localStorage.clear();
});

async function flush(): Promise<void> {
  await act(async () => {
    await new Promise((r) => setTimeout(r, 0));
  });
}

interface Mounted {
  readonly el: HTMLDivElement;
  readonly text: () => string;
  readonly find: (sel: string) => Element;
  readonly click: (el: Element) => Promise<void>;
}

async function mountView(el: ReactElement): Promise<Mounted> {
  const node = document.createElement('div');
  document.body.append(node);
  const root = createRoot(node);
  mounted.push({ root, el: node });
  await act(async () => {
    root.render(el);
  });
  await flush();
  const find = (sel: string): Element => {
    const got = node.querySelector(sel);
    if (got === null) throw new Error(`找不到元素：${sel}`);
    return got;
  };
  return {
    el: node,
    text: () => node.textContent ?? '',
    find,
    click: async (target) => {
      await act(async () => {
        (target as HTMLElement).click();
      });
      await flush();
    },
  };
}

async function selectOption(m: Mounted, value: string): Promise<void> {
  const sel = m.find('select.kit-select-input') as HTMLSelectElement;
  const setter = Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype, 'value')!.set!;
  await act(async () => {
    setter.call(sel, value);
    sel.dispatchEvent(new Event('change', { bubbles: true }));
  });
  await flush();
}

interface FakeRt {
  readonly runner: McpCommandRunner;
  readonly calls: Array<{ cmd: string; args?: Record<string, unknown> }>;
  enabled: boolean;
  roots: string[];
  readonly scope: McpScopeState;
}

function makeRt(opts: { enabled?: boolean; roots?: string[]; scope?: McpScopeState } = {}): FakeRt {
  const rt: FakeRt = {
    enabled: opts.enabled ?? false,
    roots: opts.roots ?? ['D:/ws'],
    scope: opts.scope ?? { version: 1, sessions: [] },
    calls: [],
    runner: async (cmd, args) => {
      rt.calls.push({ cmd, args });
      switch (cmd) {
        case 'mcp_status':
          return {
            enabled: rt.enabled,
            port: rt.enabled ? 7011 : null,
            clients: 0,
            connections: 0,
            authorizedSessions: rt.scope.sessions.filter((s) => !s.revokedAt).length,
            endpoint: 'http://127.0.0.1:7011/mcp',
            discoveryPath: '',
          };
        case 'mcp_start':
          rt.enabled = true;
          return { port: 7011, token: 'tok-1', endpoint: 'http://127.0.0.1:7011/mcp' };
        case 'mcp_stop':
          rt.enabled = false;
          return null;
        case 'mcp_scope_query':
          return rt.scope;
        case 'mcp_audit_query':
          return [];
        case 'workspace_roots':
          return [...rt.roots];
        default:
          return null;
      }
    },
  };
  return rt;
}

describe('M2 能力档位与工作区（原型一层折叠内真交互）', () => {
  it('默认完整档：KitSelect 三档在册、data-settings-key 锚与完整档承诺文案齐全', async () => {
    const rt = makeRt();
    const m = await mountView(h(SettingsAi, { runner: rt.runner, pollMs: 0, initialTierMode: 'full' }));
    expect(m.find('.settings-ai-more-body').hasAttribute('hidden')).toBe(true);
    await m.click(m.find('.settings-ai-more-toggle'));

    expect(m.find('[data-settings-key="ai.tier"]')).toBeTruthy();
    expect(m.find('[data-settings-key="ai.workspace"]')).toBeTruthy();
    const sel = m.find('select.kit-select-input') as HTMLSelectElement;
    expect(sel.value).toBe('full');
    expect([...sel.querySelectorAll('option')].map((o) => o.value)).toEqual(['full', 'read', 'custom']);
    expect(m.find('.settings-ai-promise').classList.contains('settings-ai-promise--read')).toBe(false);
    expect(m.find('.settings-ai-promise').textContent).toContain('由编辑器内核保证');
    expect(m.find('.settings-ai-workspace-path').textContent).toBe('D:/ws');
  });

  it('切只读档：推 read 策略、只同步未撤销活跃会话、承诺条换只读文案与琥珀类', async () => {
    const scope: McpScopeState = {
      version: 1,
      sessions: [
        { clientId: 'c-active', tier: 'edit', approvedRoots: [], approvedTools: ['x'], createdAt: 't' },
        { clientId: 'c-revoked', tier: 'edit', approvedRoots: [], approvedTools: ['x'], createdAt: 't', revokedAt: 't2' },
      ],
    };
    const rt = makeRt({ scope });
    const m = await mountView(h(SettingsAi, { runner: rt.runner, pollMs: 0, initialTierMode: 'full', scope }));
    await m.click(m.find('.settings-ai-more-toggle'));
    await selectOption(m, 'read');

    const policyCall = rt.calls.find((c) => c.cmd === 'mcp_default_grant_set');
    expect(policyCall?.args).toEqual({
      policy: { tier: 'read', approvedRoots: [], approvedTools: [], approvedRootIds: [] },
    });
    const approvals = rt.calls.filter((c) => c.cmd === 'mcp_approve');
    expect(approvals).toHaveLength(1);
    expect(approvals[0]!.args).toMatchObject({ args: { clientId: 'c-active', tier: 'read', approvedTools: [] } });
    expect(m.find('.settings-ai-promise').classList.contains('settings-ai-promise--read')).toBe(true);
    expect(m.find('.settings-ai-promise').textContent).toContain('只读档');
    expect(localStorage.getItem('kojo.mcp.tierMode')).toBe('read');
  });

  it('切档同步活跃会话以 mcp_scope_query 权威读数为准：prop 过期的已撤销会话绝不被重批', async () => {
    // 真实壳复现过的回归：外部 mcp_revoke 撤销后组件 prop 未刷新，切档时曾把已撤销会话 approve 回去。
    const staleScope: McpScopeState = {
      version: 1,
      sessions: [
        { clientId: 'revoked-probe', tier: 'edit', approvedRoots: [], approvedTools: [], createdAt: 't' },
        { clientId: 'live-one', tier: 'edit', approvedRoots: [], approvedTools: [], createdAt: 't' },
      ],
    };
    const freshScope: McpScopeState = {
      version: 1,
      sessions: [
        { clientId: 'revoked-probe', tier: 'edit', approvedRoots: [], approvedTools: [], createdAt: 't', revokedAt: 't2' },
        { clientId: 'live-one', tier: 'edit', approvedRoots: [], approvedTools: [], createdAt: 't' },
      ],
    };
    const rt = makeRt({ scope: freshScope });
    const m = await mountView(h(SettingsAi, { runner: rt.runner, pollMs: 0, initialTierMode: 'full', scope: staleScope }));
    await m.click(m.find('.settings-ai-more-toggle'));
    await selectOption(m, 'read');
    expect(rt.calls.some((c) => c.cmd === 'mcp_scope_query')).toBe(true);
    const approvedIds = rt.calls
      .filter((c) => c.cmd === 'mcp_approve')
      .map((c) => (c.args as { args: { clientId: string } }).args.clientId);
    expect(approvedIds).toEqual(['live-one']);
  });

  it('mcp_scope_query 失败时切档中止并显式报错：不推策略、不重批任何会话', async () => {
    const rt = makeRt();
    const runner: McpCommandRunner = async (cmd, args) => {
      if (cmd === 'mcp_scope_query') throw new Error('scope read failed');
      return rt.runner(cmd, args);
    };
    const m = await mountView(h(SettingsAi, { runner, pollMs: 0, initialTierMode: 'full' }));
    await m.click(m.find('.settings-ai-more-toggle'));
    await selectOption(m, 'read');
    expect(m.find('.settings-ai-policy-note').textContent).toContain('切换能力档位失败');
    expect(rt.calls.some((c) => c.cmd === 'mcp_default_grant_set')).toBe(false);
    expect(rt.calls.some((c) => c.cmd === 'mcp_approve')).toBe(false);
    expect(localStorage.getItem('kojo.mcp.tierMode')).toBeNull();
  });

  it('切自定义档：policy=null 停自动签发、零 mcp_approve、自动展开二层且承诺条换强调色', async () => {
    const scope: McpScopeState = {
      version: 1,
      sessions: [{ clientId: 'c-active', tier: 'edit', approvedRoots: [], approvedTools: [], createdAt: 't' }],
    };
    const rt = makeRt({ scope });
    const m = await mountView(h(SettingsAi, { runner: rt.runner, pollMs: 0, initialTierMode: 'full', scope }));
    await m.click(m.find('.settings-ai-more-toggle'));
    expect(m.find('.settings-ai-sub-body').hasAttribute('hidden')).toBe(true);
    await selectOption(m, 'custom');

    expect(rt.calls.find((c) => c.cmd === 'mcp_default_grant_set')?.args).toEqual({ policy: null });
    expect(rt.calls.some((c) => c.cmd === 'mcp_approve')).toBe(false);
    expect(m.find('.settings-ai-more-body').hasAttribute('hidden')).toBe(false);
    expect(m.find('.settings-ai-sub-body').hasAttribute('hidden')).toBe(false);
    expect(m.find('.settings-ai-promise').classList.contains('settings-ai-promise--custom')).toBe(true);
    expect(m.find('.settings-ai-promise').textContent).toContain('系统仍按精确列名签发');
  });

  it('可写工作区更改：取消零下发；确认后经 workspace_roots 重枚举并推新 rootId', async () => {
    const rt = makeRt({ roots: ['D:/ws-a'] });
    let cancelNext = true;
    const onChoose = vi.fn(async () => {
      if (cancelNext) {
        cancelNext = false;
        return null;
      }
      rt.roots = ['D:/ws-b']; // 对话框与登记同命令：返回非空时 workspace_roots 已含新根
      return 'D:/ws-b';
    });
    const m = await mountView(
      h(SettingsAi, {
        runner: rt.runner,
        pollMs: 0,
        initialTierMode: 'full',
        workspaceRoots: rt.roots,
        onChooseWorkspaceRoot: onChoose,
      }),
    );
    await m.click(m.find('.settings-ai-more-toggle'));
    const btn = [...m.el.querySelectorAll('button')].find((b) => b.textContent === '更改…')!;
    await m.click(btn);
    expect(m.text()).toContain('已取消选择目录');
    expect(rt.calls.some((c) => c.cmd === 'mcp_default_grant_set')).toBe(false);

    await m.click(btn);
    const pushed = rt.calls.filter((c) => c.cmd === 'mcp_default_grant_set');
    expect(pushed.length).toBe(1);
    const policy = (pushed[0]!.args as { policy: { approvedRootIds: string[] } }).policy;
    expect(policy.approvedRootIds).toEqual([rootIdOf('D:/ws-b')]);
  });

  it('已接入 live 统计为可用工具与资源 / 提示，数字随注入读数变、读数缺席显 —', async () => {
    const rt = makeRt({ enabled: true });
    const props = {
      runner: rt.runner,
      pollMs: 0,
      connections: [{ clientId: 'agent-x@abcd1234', ts: new Date().toISOString(), method: 'initialize' }],
      capabilitySummary: { tools: 87, resources: 4, prompts: 3 },
    };
    const node = document.createElement('div');
    document.body.append(node);
    const root = createRoot(node);
    mounted.push({ root, el: node });
    await act(async () => {
      root.render(h(SettingsAi, props));
    });
    await flush();
    const stats = () => [...node.querySelectorAll('.settings-ai-live-stat')].map((s) => s.textContent);
    expect(stats()).toEqual(['87可用工具', '4 / 3资源 / 提示']);
    const statsText = node.querySelector('.settings-ai-live-stats')?.textContent ?? '';
    expect(statsText).not.toContain('已连客户端');
    expect(statsText).not.toContain('本机客户端');

    await act(async () => {
      root.render(h(SettingsAi, { ...props, capabilitySummary: { tools: 12, resources: 1, prompts: 0 } }));
    });
    await flush();
    expect(stats()).toEqual(['12可用工具', '1 / 0资源 / 提示']);

    await act(async () => {
      root.render(h(SettingsAi, { ...props, capabilitySummary: null }));
    });
    await flush();
    expect(stats()).toEqual(['—可用工具', '—资源 / 提示']);
  });
});

describe('M2 搜索跳转自动展开折叠层', () => {
  it('kojo:settings-unfold：ai.tier 只开一层，ai.approval 再开两层', async () => {
    const rt = makeRt();
    const m = await mountView(h(SettingsAi, { runner: rt.runner, pollMs: 0, initialTierMode: 'full' }));
    expect(m.find('.settings-ai-more-body').hasAttribute('hidden')).toBe(true);
    expect(m.find('.settings-ai-sub-body').hasAttribute('hidden')).toBe(true);

    await act(async () => {
      window.dispatchEvent(new CustomEvent('kojo:settings-unfold', { detail: { key: 'ai.tier' } }));
    });
    await flush();
    expect(m.find('.settings-ai-more-body').hasAttribute('hidden')).toBe(false);
    expect(m.find('.settings-ai-sub-body').hasAttribute('hidden')).toBe(true);

    await act(async () => {
      window.dispatchEvent(new CustomEvent('kojo:settings-unfold', { detail: { key: 'ai.approval' } }));
    });
    await flush();
    expect(m.find('.settings-ai-sub-body').hasAttribute('hidden')).toBe(false);
  });

  it('SettingsPanel.land 源码闸：先查 [hidden] 派发展开事件再 scrollIntoView，并向 AI 节透传目录选择 seam', () => {
    const src = readFileSync(join(process.cwd(), 'packages/app/src/ui/SettingsPanel.tsx'), 'utf8');
    const landIdx = src.indexOf("el.closest('[hidden]')");
    const scrollIdx = src.indexOf('el.scrollIntoView({ block: \'center\' })');
    expect(landIdx).toBeGreaterThan(0);
    expect(scrollIdx).toBeGreaterThan(landIdx);
    expect(src).toContain("new CustomEvent('kojo:settings-unfold'");
    expect(src).toContain('onChooseWorkspaceRoot={onChooseWorkspaceLocation}');
  });
});

describe('M4 主面板视觉打磨（2026-12-26）：档位工具数 / 速览网格 / 二层分区', () => {
  it('档位选项带注册表工具数；seam 缺席（null）时省略数字不编造', async () => {
    const rt = makeRt();
    const m = await mountView(
      h(SettingsAi, {
        runner: rt.runner,
        pollMs: 0,
        initialTierMode: 'full',
        tierToolCounts: { full: 86, read: 41 },
      }),
    );
    await m.click(m.find('.settings-ai-more-toggle'));
    const labelsOf = (root: Element): string[] =>
      [...root.querySelectorAll('select.kit-select-input option')].map((o) => (o.textContent ?? '').trim());
    expect(labelsOf(m.el)).toEqual([
      '完整（推荐）· 86 个工具',
      '只读 · 41 个工具',
      '自定义 · 见下方高级项',
    ]);

    const m2 = await mountView(
      h(SettingsAi, {
        runner: rt.runner,
        pollMs: 0,
        initialTierMode: 'full',
        tierToolCounts: null,
      }),
    );
    await m2.click(m2.find('.settings-ai-more-toggle'));
    expect(labelsOf(m2.el)).toEqual(['完整（推荐）', '只读', '自定义 · 见下方高级项']);
  });

  it('二层速览 8 项 + 详细区分区：advanced 面板物理上收在二层折叠体内', async () => {
    const rt = makeRt({ enabled: true });
    const m = await mountView(
      h(SettingsAi, {
        runner: rt.runner,
        pollMs: 0,
        tierToolCounts: null,
        advanced: h('div', { className: 'probe-advanced' }, 'advanced-probe'),
      }),
    );
    await m.click(m.find('.settings-ai-more-toggle'));
    await m.click(m.find('.settings-ai-sub-toggle'));
    const items = [...m.find('.settings-ai-sub-grid').querySelectorAll('.settings-ai-sub-item')].map(
      (e) => e.textContent ?? '',
    );
    expect(items).toHaveLength(8);
    for (const key of [
      '逐工具精确批准', '常驻可写根', '凭据与端点', '会话台账',
      '调用审计', '读数与轮询', '写前确认', '接入三步',
    ]) {
      expect(items.some((t) => t.includes(key)), `速览缺「${key}」`).toBe(true);
    }
    for (const label of ['运行读数', '接入确认', '凭据与端点', '会话与撤销']) {
      const sec = m.el.querySelector(`section.settings-ai-detail-sec[aria-label="${label}"]`);
      expect(sec, `缺分区 ${label}`).not.toBeNull();
      expect(sec!.closest('.settings-ai-sub-body')).not.toBeNull();
    }
    const probe = m.find('.probe-advanced');
    expect(probe.closest('.settings-ai-sub-body')).not.toBeNull();
    expect(probe.closest('.settings-ai')).not.toBeNull();
  });

  it('hero / live 卡结构对齐原型：eyebrow + 标题 + 副句；live 左绿标题 + 副行，右两枚读数 + 重新配置同行', async () => {
    const rt = makeRt({ enabled: true });
    const m = await mountView(
      h(SettingsAi, {
        runner: rt.runner,
        pollMs: 0,
        tierToolCounts: null,
        connections: [{ clientId: 'agent-x@abcd1234', ts: new Date().toISOString(), method: 'initialize' }],
        capabilitySummary: { tools: 87, resources: 4, prompts: 3 },
      }),
    );
    expect(m.find('.settings-ai-hero .settings-ai-eyebrow').textContent).toBeTruthy();
    expect(m.find('.settings-ai-hero .settings-ai-hero-title').textContent).toContain('让 Agent 用上这台编辑器');
    expect(m.find('.settings-ai-hero .settings-ai-hero-sub').textContent).toContain('开一次');
    expect(m.find('.settings-ai-lamp-txt').textContent).toContain('已接入');
    expect(m.find('.settings-ai-lamp-txt strong').textContent).toBe('已接入');
    const live = m.find('.settings-ai-live');
    expect(live.querySelector('.settings-ai-live-big em')?.textContent).toContain('已连上');
    expect(live.querySelector('.settings-ai-live-sub')?.textContent).toContain('自动重连已开启');
    expect(live.querySelectorAll('.settings-ai-live-stat')).toHaveLength(2);
    const btn = [...live.querySelectorAll('button')].find((b) => (b.textContent ?? '').includes('重新配置'));
    expect(btn, 'live 卡缺「重新配置」').toBeTruthy();
    // 统计与按钮同为 live 的直接子元素（横排靠同一 flex 行；窄档才塌单列）
    expect(live.querySelector('.settings-ai-live-stats')?.parentElement).toBe(live);
    expect(btn!.parentElement).toBe(live);
  });

  it('容器断点按内容区校准：阈值 < 默认内容区 ~688px，默认宽度不触发窄档竖排', () => {
    const css = readFileSync(join(process.cwd(), 'packages/app/src/mcp/settings-ai.css'), 'utf8');
    const hit = css.match(/@container\s*\(width\s*<\s*(\d+)px\)/);
    expect(hit, '缺容器断点').not.toBeNull();
    expect(Number(hit![1])).toBeLessThan(688);
    expect(css).toMatch(/\.settings-ai-sub-grid\s*\{[^}]*grid-template-columns:\s*repeat\(2/);
    expect(css).toContain('.settings-ai-sub-body > .settings-ai-detail-sec');
  });
});

describe('M3 持久化自启与偏好', () => {
  it('面板开关：start 先推策略再 mcp_start 并写 autoStart=1；stop 写 autoStart=0', async () => {
    const rt = makeRt({ enabled: false });
    const m = await mountView(h(SettingsAi, { runner: rt.runner, pollMs: 0, initialTierMode: 'full' }));
    const input = m.find('input[type="checkbox"]') as HTMLInputElement;

    await m.click(input);
    expect(localStorage.getItem('kojo.mcp.autoStart')).toBe('1');
    const names = rt.calls.map((c) => c.cmd);
    expect(names.indexOf('mcp_default_grant_set')).toBeGreaterThanOrEqual(0);
    expect(names.indexOf('mcp_default_grant_set')).toBeLessThan(names.indexOf('mcp_start'));

    await m.click(m.find('input[type="checkbox"]'));
    expect(localStorage.getItem('kojo.mcp.autoStart')).toBe('0');
    expect(rt.calls.some((c) => c.cmd === 'mcp_stop')).toBe(true);
  });

  it('restoreMcpAutoStartIfEnabled：未开启零 IPC；开启按持久化档位先策略后启动；custom 推 null', async () => {
    const calls: Array<{ cmd: string; args?: Record<string, unknown> }> = [];
    const run = async (cmd: string, args?: Record<string, unknown>): Promise<unknown> => {
      calls.push({ cmd, args });
      if (cmd === 'workspace_roots') return ['D:/ws'];
      return null;
    };
    const mem = new Map<string, string>();
    const storage = {
      getItem: (k: string) => mem.get(k) ?? null,
      setItem: (k: string, v: string) => void mem.set(k, v),
    };

    expect(await restoreMcpAutoStartIfEnabled(run, storage)).toBe(false);
    expect(calls).toEqual([]);

    storage.setItem('kojo.mcp.autoStart', '1');
    storage.setItem('kojo.mcp.tierMode', 'full');
    expect(await restoreMcpAutoStartIfEnabled(run, storage)).toBe(true);
    expect(calls.map((c) => c.cmd)).toEqual(['workspace_roots', 'mcp_default_grant_set', 'mcp_start']);
    const p = (calls[1]!.args as { policy: { tier: string; approvedTools: string[]; approvedRootIds: string[] } }).policy;
    expect(p.tier).toBe('edit');
    expect(p.approvedTools).toEqual([...DEFAULT_GRANT_PRIVILEGED_TOOLS]);
    expect(p.approvedRootIds).toEqual([rootIdOf('D:/ws')]);

    calls.length = 0;
    storage.setItem('kojo.mcp.tierMode', 'custom');
    await restoreMcpAutoStartIfEnabled(run, storage);
    expect(calls[1]!.args).toEqual({ policy: null });
  });
});

describe('M2 queryMcpCapabilitySummary：复用桥同一注册表与 scope', () => {
  it('listTools 收到的 scope 原样透传，计数取自同一实例 memo', async () => {
    let factoryCalls = 0;
    const seenScopes: McpSessionScope[] = [];
    const fakeReg = {
      listTools: (scope: McpSessionScope) => {
        seenScopes.push(scope);
        return scope.tier === 'read' ? [{ name: 'r' }] : [{ name: 'r' }, { name: 'e' }];
      },
      listResources: () => [{}, {}],
      listPrompts: () => [{}],
    } as unknown as McpCapabilityRegistry;
    const off = registerMcpHostBridge({
      transport: { listen: async () => () => {}, respond: async () => {} },
      registryFactory: () => {
        factoryCalls += 1;
        return fakeReg;
      },
    });
    try {
      const scope: McpSessionScope = {
        sessionId: 's', clientId: 'c', tier: 'edit', approvedRoots: [], approvedTools: [],
      };
      const a = await queryMcpCapabilitySummary(scope);
      const b = await queryMcpCapabilitySummary({ ...scope, tier: 'read' });
      expect(a).toEqual({ tools: 2, resources: 2, prompts: 1 });
      expect(b.tools).toBe(1);
      expect(factoryCalls).toBe(1); // 同一份 memo 注册表，不重复装配
      expect(seenScopes[0]).toEqual(scope);
    } finally {
      off();
    }
  });
});
