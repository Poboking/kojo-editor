import type {
  FileIO,
  Plugin,
  ProjectService,
  SlotRegistry,
  WorkspaceService,
} from '@kojo/plugin-api';
import { KernelServices, WellKnownCommands } from '@kojo/plugin-api';
import { NEW_KOJO_OVERLAY_ID, createNewKojoWizard } from './new-file-wizard';
import { wireNewKojoFileFlow } from './new-file-wiring';

export function createNewKojoFilePlugin(): Plugin {
  return {
    id: 'ui-new-kojo-file',
    version: '1.0.0',
    requires: [
      KernelServices.IO,
      KernelServices.Project,
      KernelServices.Slots,
      KernelServices.Workspaces,
    ],
    activate(ctx) {
      const io = ctx.inject<FileIO>(KernelServices.IO);
      const project = ctx.inject<ProjectService>(KernelServices.Project);
      const slots = ctx.inject<SlotRegistry>(KernelServices.Slots);
      const workspaces = ctx.inject<WorkspaceService>(KernelServices.Workspaces);
      const { flow, revealPath } = wireNewKojoFileFlow({ ctx, io, project, workspaces });

      ctx.slots.register('editor.command', {
        id: WellKnownCommands.NewKojoFile,
        title: '新建口上文件',
        category: '文件',
        when: (c) => c.project !== null,
        run: () => {
          ctx.bus.emit('ui.overlay.open', { id: NEW_KOJO_OVERLAY_ID, source: ctx.pluginId });
        },
      });

      ctx.slots.register('ui.toolbar', {
        id: 'sugar-new-kojo-btn',
        title: '新建口上文件',
        icon: 'add',
        order: 10,
        command: WellKnownCommands.NewKojoFile,
        when: (c) => c.project !== null,
      });

      ctx.slots.register('ui.overlay', {
        id: NEW_KOJO_OVERLAY_ID,
        order: 10,
        component: createNewKojoWizard({
          project,
          slots,
          flow,
          close: () => ctx.bus.emit('ui.overlay.close', { id: NEW_KOJO_OVERLAY_ID, source: ctx.pluginId }),
          reveal: revealPath,
        }),
      });
    },
  };
}
