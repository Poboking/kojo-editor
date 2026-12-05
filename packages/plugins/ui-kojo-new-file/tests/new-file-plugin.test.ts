import { describe, expect, it } from 'vitest';
import type {
  EditorCommandContribution,
  OverlayContribution,
  Plugin,
  ToolbarContribution,
} from '@kojo/plugin-api';
import { KernelServices, WellKnownCommands } from '@kojo/plugin-api';
import { NEW_KOJO_OVERLAY_ID } from '../src/new-file-wizard';
import { createNewKojoFilePlugin } from '../src/new-file-plugin';
import { wireNewKojoFileFlow } from '../src/new-file-wiring';

function boot(adapterId?: string) {
  const contributions = new Map<string, unknown[]>();
  const events: Array<{ type: string; payload: unknown }> = [];
  const services = new Map<string, unknown>([
    [KernelServices.IO, {}],
    [KernelServices.Project, { current: () => (adapterId === undefined ? null : { adapterId }) }],
    [KernelServices.Slots, { query: () => [] }],
    [KernelServices.Workspaces, { rootDir: () => '/workspaces', projectDir: (id: string) => `/workspaces/${id}` }],
  ]);
  const ctx = {
    pluginId: 'ui-new-kojo-file',
    log: { debug() {}, info() {}, warn() {}, error() {} },
    inject: (key: string) => {
      if (!services.has(key)) throw new Error(`未注册服务：${key}`);
      return services.get(key);
    },
    slots: {
      register: (slot: string, contribution: unknown) => {
        const list = contributions.get(slot) ?? [];
        list.push(contribution);
        contributions.set(slot, list);
      },
    },
    bus: {
      on: () => () => {},
      emit: (type: string, payload: unknown) => events.push({ type, payload }),
    },
    onDispose: () => {},
  };
  createNewKojoFilePlugin().activate(ctx as never);
  return { contributions, events, ctx, services };
}

describe('kojo2 兼容的新建口上文件插件', () => {
  it('只依赖内核基础服务，不把 kojo1 转译器拖进来', () => {
    const plugin: Plugin = createNewKojoFilePlugin();
    expect(plugin.id).toBe('ui-new-kojo-file');
    expect(plugin.requires).toEqual([
      KernelServices.IO,
      KernelServices.Project,
      KernelServices.Slots,
      KernelServices.Workspaces,
    ]);
    expect(plugin.requires).not.toContain('sugar.transpile');
  });

  it('注册唯一显式命令、同 id 工具栏按钮与向导 overlay；不占用 Ctrl+N', () => {
    const { contributions, events } = boot();
    const commands = contributions.get('editor.command') as EditorCommandContribution[];
    expect(commands).toHaveLength(1);
    expect(commands[0]).toMatchObject({
      id: WellKnownCommands.NewKojoFile,
      title: '新建口上文件',
      category: '文件',
    });
    expect(commands[0]!.keybinding).toBeUndefined();
    expect(commands[0]!.when?.({ project: null } as never)).toBe(false);
    expect(commands[0]!.when?.({ project: {} } as never)).toBe(true);
    commands[0]!.run({ project: {} } as never);
    expect(events).toContainEqual({
      type: 'ui.overlay.open',
      payload: { id: NEW_KOJO_OVERLAY_ID, source: 'ui-new-kojo-file' },
    });

    const toolbar = contributions.get('ui.toolbar') as ToolbarContribution[];
    expect(toolbar).toHaveLength(1);
    expect(toolbar[0]!.command).toBe(WellKnownCommands.NewKojoFile);
    const overlays = contributions.get('ui.overlay') as OverlayContribution[];
    expect(overlays).toHaveLength(1);
    expect(overlays[0]!.id).toBe(NEW_KOJO_OVERLAY_ID);
    expect(typeof overlays[0]!.component).toBe('function');
  });

  it('交接新建项目时明确请求 kojo，避免落到原生 ERB 默认档', () => {
    const { ctx, services, events } = boot();
    const wiring = wireNewKojoFileFlow({
      ctx: ctx as never,
      io: services.get(KernelServices.IO) as never,
      project: services.get(KernelServices.Project) as never,
      workspaces: services.get(KernelServices.Workspaces) as never,
    });
    wiring.flow.handoffToNewProject({ fileName: 'M_KOJO_K1.kojo1', text: '; 草稿' });
    const request = events.find((event) => event.type === 'workspace.newProjectRequested');
    expect(request?.payload).toMatchObject({
      projectKind: 'kojo',
      source: 'ui-new-kojo-file',
    });
    expect((request?.payload as { requestToken?: string }).requestToken).toBeTruthy();
    wiring.flow.dispose();
  });

  it('已有游戏项目时把当前 adapterId 带上，避免其他适配器争抢向导', () => {
    const { ctx, services, events } = boot('eratw');
    const wiring = wireNewKojoFileFlow({
      ctx: ctx as never,
      io: services.get(KernelServices.IO) as never,
      project: services.get(KernelServices.Project) as never,
      workspaces: services.get(KernelServices.Workspaces) as never,
    });
    wiring.flow.handoffToNewProject({ fileName: 'M_KOJO_K1.kojo1', text: '; 草稿' });
    expect(events.find((event) => event.type === 'workspace.newProjectRequested')?.payload).toMatchObject({
      projectKind: 'kojo',
      adapterId: 'eratw',
    });
    wiring.flow.dispose();
  });
});
