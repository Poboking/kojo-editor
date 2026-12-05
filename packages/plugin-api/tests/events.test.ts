import { describe, expect, it } from 'vitest';
import { KERNEL_EVENT_CLASSIFICATION_GUARD, KERNEL_EVENT_NAMES } from '../src/index';

/**
 * 内核事件 emit 权限单一真源的运行时守门（2026-10-11 解耦修复批，M1）。
 *
 * 编译期防线在 src/events.ts（KERNEL_EVENT_CLASSIFICATION_GUARD 类型断言）；
 * 本文件是其运行时镜像：防止绕过类型层的拼错/漏项（如直接改字面量数组却
 * 拼错事件名——satisfies 只保证「键存在」，不保证集合内容符合预期口径）。
 */
describe('KERNEL_EVENT_NAMES（插件可 emit 的内核事件白名单）', () => {
  it('分类完整性守卫为 true（编译期断言的运行时镜像）', () => {
    expect(KERNEL_EVENT_CLASSIFICATION_GUARD).toBe(true);
  });

  it('白名单 = 插件可 emit 的 23 个内核事件（快照守门；kojo1 退场后 26→23）', () => {
    expect([...KERNEL_EVENT_NAMES].sort()).toEqual(
      [
        'file.changed',
        'project.opened',
        'project.closed',
        'kojo.functionChanged',
        'plugin.statusChanged',
        'state.snapshotLoaded',
        // 2026-11-02 口上调试统一批：注入写盘成功广播（回放面板热更新）
        'debug.snapshotInjected',
        'editor.revealLocation',
        'kojo.replayFunction',
        'kojo.snapshotSelected',
        'editor.activeFileChanged',
        // kojo1 退场（2026-12-05）：糖视图 / 糖提升预览三枚 emit 事件随糖插件整包删除——
        // editor.sugarView.set、editor.liftPreview.show、editor.liftPreview.hide 已不存在，
        // 白名单由 26 枚收敛为 23 枚（以 src/events.ts 的 PLUGIN_EMITTABLE_EVENT_NAMES 为唯一真源）。
        // 2026-11-29 KW-14：插件内存里的装饰真源变了（回放 publish），请宿主失效并重算
        'editor.decorationsInvalidated',
        'ui.overlay.open',
        'ui.overlay.close',
        // 用户反馈 8 批：教程打开意图（欢迎页/任意发起方只发语义 id，提供方映射到自己的 overlay）
        'ui.tutorial.open',
        // 2026-10-15 比对/历史批：通用 diff 视图意图（工作区版 vs 游戏目录版 / 历史版 vs 当前）
        'ui.diffView.open',
        // 2026-10-14 UI 浮动批：请求宿主把某面板弹出为可移动浮窗
        'ui.panel.float',
        // P0-6 欢迎页一键重开批：请求宿主把某面板切到前台（侧栏视图激活，不浮动）
        'ui.panel.reveal',
        // 2026-10-16 市场外链批：外链打开意图（闸的唯一执法点在 Rust，载荷只冻结 { url }）
        'ui.openExternal',
        // 2026-10-12 工作区批：导入意图（宿主文件树右键 → 工作区消费方）
        'workspace.importRequested',
        // 2026-10-13 反馈 3 批：请开新建项目向导（意图）+ 项目已创建（兑现）
        'workspace.newProjectRequested',
        'workspace.projectCreated',
        // 用户反馈 4 批：「发布口上」意图（市场面板只表达"要发布"，打包/许可/上传由适配器解释）
        'market.publishRequested',
      ].sort(),
    );
  });

  it('内核专属事件不在白名单（插件可 on 不可 emit——P0 批安全语义定案）', () => {
    // 白名单已强类型化（ReadonlySet<KernelEventName>），编译层本身就拒绝该键
    // （防线一）；此处展开为数组做运行时镜像断言（防线二），免于强行 cast。
    expect([...KERNEL_EVENT_NAMES]).not.toContain('project.writableApprovalMismatch');
    // BUG-5：监视状态同属"安全保证"类事件——插件不得伪造"外部改动会自动重载"
    expect([...KERNEL_EVENT_NAMES]).not.toContain('file.watchState');
    // C2：文档真相的真源在编辑器缓冲——插件伪造 = 谎报文件内容（消费方拿它当权威转译/校验）
    expect([...KERNEL_EVENT_NAMES]).not.toContain('editor.documentChanged');
  });

  it('白名单无重复（Set 语义自证：长度 = 快照清单长度）', () => {
    // 2026-11-29 KW-14 新增 editor.decorationsInvalidated（插件装饰产物换代请求）⇒ 25 → 26。
    // 2026-10-12 两线合流：工作区批 +workspace.importRequested（15）
    // ∪ 语法糖视图批 +editor.sugarView.set（16）——快照清单与计数必须同批动。
    // 2026-10-13 BUG-5 新增 file.watchState 走 **KERNEL_ONLY** 表 ⇒ 可 emit 白名单不动；
    // 2026-10-13 反馈 3 批新增 workspace.newProjectRequested + workspace.projectCreated
    // 两个语义事件（意图 / 兑现各一）⇒ 16 → 18。
    // 2026-10-14 UI 浮动批新增 ui.panel.float（面板浮动意图）⇒ 18 → 19。
    // 2026-10-15 比对/历史批新增 ui.diffView.open（通用 diff 视图意图）⇒ 19 → 20。
    // 2026-10-16 市场外链批新增 ui.openExternal（外链打开意图）⇒ 20 → 21。
    // 用户反馈 4 批新增 market.publishRequested（「发布口上」意图，市场面板 → 适配器）⇒ 21 → 22。
    // 用户反馈 8 批新增 ui.tutorial.open（教程打开意图，欢迎页 → 教程提供方）⇒ 22 → 23。
    // P0-6 欢迎页一键重开批新增 ui.panel.reveal（面板定位意图）⇒ 23 → 24。
    // 2026-11-02 口上调试统一批新增 debug.snapshotInjected（存档刚被注入写盘）⇒ 24 → 25。
    // 2026-12-05 kojo1 退场：删除 editor.sugarView.set / editor.liftPreview.show /
    // editor.liftPreview.hide 三枚糖事件 ⇒ 26 → 23（与上方快照清单同批）。
    // 计数以本行结论为准（漏项的话编译期 guard 会红）。
    expect(KERNEL_EVENT_NAMES.size).toBe(23);
  });
});
