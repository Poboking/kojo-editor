/**
 * 首启非阻塞（EDW-P0-ONBOARD，2026-12-01）的接线判据。
 *
 * 要钉的四件事实（顺序 = 作者那一晚实际踩的顺序）：
 * 1. **开机不再弹**：`devNoteOpen` 初值恒 false，App 不再按 `loadDevNoteSeen()` 决定弹不弹
 *    （旧口径把一张全屏模态压在第一屏上，作者第一下点「打开文件夹」被遮罩吃掉）；
 * 2. **渲染不按 phase 闸**：纸条在项目态也要能读，否则「从关于打开」会被 `phase === 'welcome'`
 *    静默吞掉（点了没反应）；
 * 3. **有常驻入口**：设置页「关于」有 `data-settings-key="about.devnote"` 那一行，且按钮
 *    先关设置浮层再开纸条（两层模态不叠，Esc 关的永远是上面那层）；
 * 4. **入口真接上了**：`onOpenDevNote` 从 App → ProjectView → ShellLayout → SettingsPanel 逐层
 *    透传；缺一层，关于页那颗按钮就点了没反应。
 *
 * 为什么是源码接线判据而不是渲染判据：这条链跨四个组件、其中 ShellLayout 与 SettingsPanel
 * 都在懒 chunk 里，单测里整套工作台挂起来的成本远超它要证明的那句话；而"透传漏一层"恰好是
 * 源码级就能钉死的事故形态（本仓 `kit-field-converge` / `find-pref` 同款手法）。
 */

import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';

function read(name: string): string {
  return readFileSync(new URL(`../src/ui/${name}`, import.meta.url), 'utf8');
}

describe('EDW-P0-ONBOARD 首启非阻塞', () => {
  const app = read('App.tsx');

  it('纸条初值恒关：不再用 loadDevNoteSeen 决定开机弹窗', () => {
    expect(app).not.toMatch(/loadDevNoteSeen/);
    expect(app).toMatch(/const \[devNoteOpen, setDevNoteOpen\] = useState\(false\);/);
  });

  it('纸条渲染不再按 phase 闸（项目态从关于打开照样要能读到）', () => {
    expect(app).not.toMatch(/devNoteOpen && phase === 'welcome'/);
    expect(app).toMatch(/\{devNoteOpen \? \(/);
  });

  it('关于节有常驻入口：先关设置浮层，再开纸条', () => {
    const settings = read('SettingsPanel.tsx');
    expect(settings).toMatch(/data-settings-key="about\.devnote"/);
    const row = settings.slice(settings.indexOf('data-settings-key="about.devnote"'));
    const close = row.indexOf('props.onClose();');
    const open = row.indexOf('props.onOpenDevNote');
    expect(close, '先关设置').toBeGreaterThanOrEqual(0);
    expect(open, '再开纸条').toBeGreaterThan(close);
  });

  it('入口四层透传：App → ProjectView → ShellLayout → SettingsPanel', () => {
    expect(app, 'App 传给 ProjectView').toMatch(/onOpenDevNote=\{openDevNote\}/);
    expect(read('ProjectView.tsx'), 'ProjectView 传给 ShellLayout').toMatch(/onOpenDevNote=\{onOpenDevNote\}/);
    expect(read('ShellLayout.tsx'), 'ShellLayout 传给 SettingsPanel').toMatch(/onOpenDevNote=\{onOpenDevNote\}/);
    expect(read('SettingsPanel.tsx'), 'SettingsPanel 声明这个回调').toMatch(/onOpenDevNote\?: \(\) => void;/);
  });

  it('设置搜索索引登记同一枚 key（新增一行设置 = 页面锚点 + 索引条目，缺一即红）', () => {
    expect(read('settings-search.ts')).toMatch(/id: 'about\.devnote'.*key: 'about\.devnote'/);
  });
});
