// @vitest-environment happy-dom
/**
 * 调试面 · DOM 结构快照的真 DOM 判据（2026-10-24 调试模式批）。
 *
 * 与 `debug-surface.test.ts` 分文件：那份跑 node 池（读源码 / 纯函数），这份要真
 * `document`。真浏览器全链路由 `tools/debug-web-smoke.mjs` 兜（phase=project 断言），
 * 这里钉的是**快照结构学**：相位判别、各面的结构锚、文本截断、主题读数。
 */
import { describe, expect, it } from 'vitest';
import { snapshotDocument } from '../src/debug/dom-snapshot';

function mount(html: string): Document {
  document.body.innerHTML = html;
  return document;
}

describe('调试面 · DOM 结构快照', () => {
  it('欢迎页：phase=welcome，卡片计数与动作按钮读数', () => {
    const doc = mount(`
      <div class="welcome welcome-screen" data-context-surface="welcome">
        <div class="welcome-card" role="region"></div>
        <button class="primary big welcome-open">打开文件夹…</button>
        <p class="notice warn welcome-notice">一条通知</p>
      </div>`);
    const snap = snapshotDocument(doc);
    expect(snap.phase).toBe('welcome');
    expect(snap.welcome?.count).toBe(1);
    expect(snap.welcome?.items?.[0]).toContain('打开');
    expect(snap.notices.count).toBe(1);
    expect(snap.tabs.count).toBe(0);
  });

  it('项目态：phase=project，标签 / 文件树 / 面板 / 状态栏 / 弹窗全读', () => {
    const doc = mount(`
      <div class="file-tree"><ul class="tree-groups"><li class="tree-file" title="X.ERB">X.ERB</li></ul></div>
      <div class="editor-tabs-bar"><span class="tab-label">X.ERB</span></div>
      <div class="panel panel-convention-report">报告</div>
      <div class="panel panel-kojo-navigator">导航</div>
      <span data-status-cell="">UTF-8</span>
      <div class="modal-mask"><div class="modal" role="dialog" aria-label="写权限确认"></div></div>`);
    const snap = snapshotDocument(doc);
    expect(snap.phase).toBe('project');
    expect(snap.tabs.count).toBe(1);
    expect(snap.treeFiles.count).toBe(1);
    expect(snap.panels.items).toEqual(['convention-report', 'kojo-navigator']);
    expect(snap.statusbar.count).toBe(1);
    expect(snap.modals.count).toBe(1);
    expect(snap.modals.items?.[0]).toBe('写权限确认');
  });

  it('主题档从 documentElement 读；超长文本截断带省略号', () => {
    document.documentElement.setAttribute('data-theme', 'mint-dark');
    const doc = mount(`<p class="notice">${'长'.repeat(300)}</p>`);
    const snap = snapshotDocument(doc);
    expect(snap.theme).toBe('mint-dark');
    expect(snap.notices.items?.[0]).toMatch(/…$/);
    expect((snap.notices.items?.[0] as string).length).toBeLessThan(130);
    document.documentElement.removeAttribute('data-theme');
  });

  /**
   * 相位判据的**权威口径**（2026-12-10 修正）：AESTHETICS 把欢迎页做成标签之后，
   * 项目开着时 `.welcome` 仍留在 DOM（那枚标签就是它），任何"某个 DOM 锚在不在"的判据都会骗人：
   * 旧口径「有 `.welcome` 就是 welcome」恒真（`debug-cli close-project` 据此短路、实际没关，
   * 冷/热开读数被污染）；只按项目面翻判又会在欢迎态翻成 `project`（标签条自己就在）。
   * 终案＝调用方传内核真值 `projectOpen`：真值优先，DOM 启发式只在不知道时兜底。
   */
  it('相位认 projectOpen 真值；纯 DOM 场景下项目面在场即 project、欢迎体兜底 welcome', () => {
    const doc = mount(`
      <div class="editor-tabs-bar"><span class="tab-label">欢迎</span><span class="tab-label">X.ERB</span></div>
      <div class="welcome welcome-screen" data-context-surface="welcome">
        <div class="welcome-card" role="region"></div>
      </div>`);
    // 真值优先：同一个 DOM，两种真值给出两种相位
    expect(snapshotDocument(doc, { projectOpen: true }).phase).toBe('project');
    expect(snapshotDocument(doc, { projectOpen: false }).phase).toBe('welcome');
    // 不知道真值时（纯 DOM 场景）：只有标签条不算项目面 ⇒ 仍是 welcome
    expect(snapshotDocument(doc).phase).toBe('welcome');
    // 真·项目面（文件树 / 编辑器）在场 ⇒ 启发式也认项目态
    expect(snapshotDocument(mount('<div class="file-tree"></div><div class="welcome"></div>')).phase).toBe('project');
  });

  it('什么都没有 ⇒ unknown 相位，读数全零不抛', () => {
    const snap = snapshotDocument(mount(''));
    expect(snap.phase).toBe('unknown');
    expect(snap.welcome).toBeNull();
    expect(snap.tabs.count).toBe(0);
  });

  /**
   * KW-23（2026-11-03）：**两族出声面各有读数、且互不串门**。
   *
   * 起因是组长真机的一条误判：作品会话里 kojo2 的 info 档"toast 没上屏"，取证用的是
   * `state().notices` —— 那一格只收 `.notice`（欢迎页卡片族），而通知中心渲的是
   * `.toast`（`NotificationCenter.tsx` 的 `toast toast-${kind}`）。链是好的，探针是瞎的。
   * 本条把两族钉成**两个面**：改类名要红，把两族合成一格也要红。
   */
  it('通知条（.notice）与 toast（.toast）分面读数，互不串门', () => {
    const doc = mount(`
      <p class="notice warn welcome-notice">当前运行在浏览器环境：文件系统能力不可用。</p>
      <div class="notification-center notification-shell">
        <div class="toast toast-info" role="alert">这份文件暂时没有实时诊断</div>
        <div class="toast toast-error toast-out" role="alert">实时诊断这次没跑成</div>
      </div>`);
    const snap = snapshotDocument(doc);
    // `.notice` 那一格只看得见通知条族
    expect(snap.notices.count).toBe(1);
    expect(snap.notices.items?.[0]).toContain('浏览器环境');
    expect(snap.notices.items?.some((t) => t.includes('暂时没有实时诊断'))).toBe(false);
    // toast 族单独一格，kind 修饰类不改变命中（`toast-out` 退场中仍在屏上 = 仍算一条）
    expect(snap.toasts.count).toBe(2);
    expect(snap.toasts.items?.[0]).toContain('暂时没有实时诊断');
    expect(snap.toasts.items?.[1]).toContain('这次没跑成');
    // 两族都没有 ⇒ 双双为零（不许拿上一拍的残留当读数）
    expect(snapshotDocument(mount('')).toasts.count).toBe(0);
  });
});
