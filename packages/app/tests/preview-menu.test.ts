/**
 * 编辑区外框右键面（1023 覆盖面批 · WP1.2 / 1.5）的判据。
 *
 * 两层（kojo1 糖预览面退场后，只剩编辑器外框）：
 * 1. **纯构建**——`buildEditorFrameMenu` 的项集合、中文 label、
 *    「能力不存在整项不显示」与「上下文暂不可用 = 禁用 + 原因」这两条不同的口径；
 * 2. **面路由与动作分发**——`data-context-surface` 就近命中，`onSelect` 真的把 id 送到了
 *    组句柄上（数组形态的"只展示不做事"陷阱在这里被钉住）。
 *
 * 2026-12-05 kojo1 退场：`buildPreviewMenu` / `PREVIEW_MENU_IDS` / `setPreviewMenuRuntime` /
 * `PreviewMenuContext` 与 sugar-preview 横幅路由整组删除；外框三项与 editor 面路由保留。
 */
// @vitest-environment happy-dom
import { afterEach, describe, expect, it } from 'vitest';
import { FALLBACK_MENU_ARIA_LABEL, isChineseMenuLabel } from '../src/ui/context-menu-model';
import { buildContextMenuRoute } from '../src/ui/context-surfaces';
import {
  buildEditorFrameMenu,
  EDITOR_FRAME_MENU_IDS,
  setEditorFrameMenuRuntime,
  type EditorFrameMenuContext,
} from '../src/ui/editor-pane/preview-menu';

const event = (): MouseEvent =>
  new MouseEvent('contextmenu', { bubbles: true, clientX: 30, clientY: 40 });

const frameCtx = (patch: Partial<EditorFrameMenuContext> = {}): EditorFrameMenuContext => ({
  filePath: 'D:/games/eraTW/ERB/口上.ERB',
  canRunCommand: () => true,
  ...patch,
});

const idsOf = (items: readonly { id: string }[]): string[] => items.map((item) => item.id);

afterEach(() => {
  // 面句柄是模块级状态：用例之间清干净，免得后一条读到前一条的组
  setEditorFrameMenuRuntime('g1', null);
});

describe('buildEditorFrameMenu · 外框三项', () => {
  it('有文件：复制路径 + 命令面板 + 打开设置，全中文', () => {
    const items = buildEditorFrameMenu(frameCtx());
    expect(idsOf(items)).toEqual([EDITOR_FRAME_MENU_IDS.copyPath, 'workbench.commandPalette', 'layout.openSettings']);
    for (const item of items) expect(isChineseMenuLabel(item.label), item.id).toBe(true);
  });

  it('空态（没有活动文件）⇒ 没有"复制文件路径"这一项（能力不存在就不摆）', () => {
    expect(idsOf(buildEditorFrameMenu(frameCtx({ filePath: null })))).not.toContain(
      EDITOR_FRAME_MENU_IDS.copyPath,
    );
    expect(idsOf(buildEditorFrameMenu(frameCtx({ filePath: '' })))).not.toContain(
      EDITOR_FRAME_MENU_IDS.copyPath,
    );
  });

  it('命令通道不可用 ⇒ 命令项禁用并说明原因', () => {
    const items = buildEditorFrameMenu(frameCtx({ canRunCommand: () => false }));
    const commands = items.filter((item) => item.id !== EDITOR_FRAME_MENU_IDS.copyPath);
    expect(commands.length).toBe(2);
    for (const item of commands) {
      expect(item.disabled, item.id).toBe(true);
      expect((item.disabledReason ?? '').length, item.id).toBeGreaterThan(0);
    }
    // 复制路径是本地剪贴板动作，不受命令通道影响
    expect(items.find((item) => item.id === EDITOR_FRAME_MENU_IDS.copyPath)?.disabled).toBeUndefined();
  });
});

/** 搭一棵最小的真实结构：组 → 外框面（对应 EditorPane 的 DOM 形状） */
function mountPane(groupId: string): { frame: HTMLElement } {
  const group = document.createElement('div');
  group.setAttribute('data-editor-group', groupId);
  const frame = document.createElement('div');
  frame.setAttribute('data-context-surface', 'editor');
  const frameChild = document.createElement('span');
  frame.appendChild(frameChild);
  group.appendChild(frame);
  document.body.appendChild(group);
  return { frame: frameChild };
}

describe('面路由与动作分发', () => {
  it('外框（非预览簇）右键 ⇒ editor 面，复制路径的动作同样落到组句柄', () => {
    const picked: string[] = [];
    setEditorFrameMenuRuntime('g1', { context: () => frameCtx(), run: (id) => picked.push(id) });
    const { frame } = mountPane('g1');
    const route = buildContextMenuRoute(frame, event());
    expect(route?.source).toBe('editor');
    expect(route?.ariaLabel).toBe('编辑器菜单');
    route?.onSelect(EDITOR_FRAME_MENU_IDS.copyPath);
    expect(picked).toEqual([EDITOR_FRAME_MENU_IDS.copyPath]);
  });

  it('没登记句柄的组 ⇒ 这一级不表态，落到兜底菜单（不弹空壳）', () => {
    const { frame } = mountPane('g-unknown');
    const route = buildContextMenuRoute(frame, event());
    expect(route?.source).toBe('app-fallback');
    expect(route?.ariaLabel).toBe(FALLBACK_MENU_ARIA_LABEL);
  });
});
