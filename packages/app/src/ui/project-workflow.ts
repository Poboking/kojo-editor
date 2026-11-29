import { pathKey } from '@kojo/plugin-api';

/**
 * 普通文件夹的口上工作流是**显式、会话级 UI 开关**，不是项目转换：
 * 不复制 / 移动文件，不授予写域，也不改变普通 ERB 的编辑与保存链路。
 * 游戏项目始终开启；没有游戏现场时，适配器项目入口仍需游戏上下文。
 */

const WORKFLOW_PANEL_IDS = new Set([
  'kojo-navigator',
  'market',
  'state-replay',
  'archive-browser',
  'snapshot-injector',
  'condition-matrix',
  'value-looker',
  'kojo-xml',
  'sugar-preview',
  'sugar-verdict',
  'kojo.kojo2preview',
]);

const WORKFLOW_PLUGIN_IDS = new Set([
  'ui-kojo-navigator',
  'ui-market',
  'ui-state-replay',
  'ui-archive-browser',
  'ui-snapshot-injector',
  'ui-condition-matrix',
  'ui-value-looker',
  'ui-kojo-xml',
  'ui-sugar-preview',
  'ui-sugar-editor',
]);

const WORKFLOW_COMMAND_IDS = new Set([
  'workbench.stateReplay',
  'workbench.snapshotInjector',
  'workbench.valueLooker',
  'workbench.toggleSugarView',
  'workbench.jumpToState',
  'workbench.kojo2Migrate',
  'workbench.legacyRename',
]);

/** 游戏项目入口由各 adapter 注册；共享宿主只识别其命名空间约定。 */
export function isGameProjectPanelId(id: string): boolean {
  return id === 'kojo-projects' || id.endsWith('-kojo-projects');
}

/** 休眠面只隐藏、不卸载；布局清洗必须保留它们的既有位置与激活记忆。 */
export const DORMANT_PROJECT_WORKFLOW_PANEL_IDS: readonly string[] = [...WORKFLOW_PANEL_IDS];

export interface ProjectWorkflowSnapshot {
  readonly rootKey: string | null;
  readonly enabled: boolean;
}

let snapshot: ProjectWorkflowSnapshot = { rootKey: null, enabled: false };
const listeners = new Set<() => void>();

export function readProjectWorkflow(): ProjectWorkflowSnapshot {
  return snapshot;
}

export function subscribeProjectWorkflow(listener: () => void): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

export function setProjectWorkflow(rootKey: string | null, enabled: boolean): void {
  const nextKey = rootKey === null ? null : pathKey(rootKey);
  if (snapshot.rootKey === nextKey && snapshot.enabled === enabled) return;
  snapshot = { rootKey: nextKey, enabled };
  for (const listener of [...listeners]) {
    try {
      listener();
    } catch {
      // 一个订阅者出错不能阻止其它面板看到工作流变化。
    }
  }
}

export function projectWorkflowEnabledFor(
  rootKey: string | null,
  gameDetected: boolean,
  current: ProjectWorkflowSnapshot = readProjectWorkflow(),
): boolean {
  if (gameDetected) return true;
  return rootKey !== null && current.rootKey === pathKey(rootKey) && current.enabled;
}

export function isProjectWorkflowPanel(
  panel: { id: string; pluginId?: string },
  gameByPlugin: ReadonlyMap<string, string>,
): boolean {
  return (
    WORKFLOW_PANEL_IDS.has(panel.id) ||
    (panel.pluginId !== undefined && WORKFLOW_PLUGIN_IDS.has(panel.pluginId)) ||
    (panel.pluginId !== undefined && gameByPlugin.has(panel.pluginId))
  );
}

/** 普通文件夹未显式开启时，高级口上命令与面板一起休眠；通用编辑命令不受影响。 */
export function filterProjectWorkflowCommands<T extends { id: string }>(
  commands: readonly T[],
  enabled: boolean,
): T[] {
  if (enabled) return [...commands];
  return commands.filter(
    (command) =>
      !WORKFLOW_COMMAND_IDS.has(command.id) &&
      !command.id.startsWith('kojo.') &&
      !command.id.startsWith('kojo2.'),
  );
}

/** 无游戏现场时，作品部署 / 新建项目入口不能靠工作流开关绕过 adapter 闸。 */
export function isGameProjectPanel(
  panel: { id: string; pluginId?: string },
  gameByPlugin: ReadonlyMap<string, string>,
): boolean {
  return (
    isGameProjectPanelId(panel.id) ||
    (panel.pluginId !== undefined && gameByPlugin.has(panel.pluginId))
  );
}
