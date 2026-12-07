/**
 * 视觉批十三的三条「说过的话要能重被抓到」：
 *
 * ① 只读是**常态**（游戏目录默认只读）⇒ 不许再长出一条常驻全宽横幅；入口只在状态栏那枚
 *    可点的「只读」徽标，保存被拒时由回执通知带「去授权」。
 * ② 函数树的角色下拉是**最后一个原生控件**（真机实测 `appearance: auto` + 13.33px 系统字）：
 *    它必须走 kit 井面 + `currentColor` 双渐变箭头，换主题时箭头跟着 `--fg` 走。
 * ③ 侧栏/检索/导航三个滚动列表滚到底不许把最后一行切成半个字：底部留白 ≥ 渐隐高度。
 *
 * 这些是**样式与装配位的判据**（真机读数见提交信息），住在默认 node 环境里按文本读源码，
 * 不开 DOM。
 */
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';

const read = (rel: string): string =>
  readFileSync(fileURLToPath(new URL(`../src/${rel}`, import.meta.url)), 'utf8');

/** 取一条规则的声明体（选择器按**行首**精确匹配，避免 `.nav-search` 误命中 `.nav-search-x`） */
function ruleBody(css: string, selector: string): string {
  const at = css.indexOf(`\n${selector} {`);
  expect(at, `找不到规则 ${selector}`).toBeGreaterThan(-1);
  const open = css.indexOf('{', at);
  const close = css.indexOf('\n}', open);
  expect(close, `规则 ${selector} 没有闭合`).toBeGreaterThan(open);
  return css.slice(open + 1, close);
}

describe('视觉批十三 · 壳层打磨的防回退判据', () => {
  it('只读常态不再占整条横幅：ProjectView 里没有 `.ro-banner` 的装配位', () => {
    const src = read('ui/ProjectView.tsx');
    expect(src).not.toContain('className="ro-banner"');
    // 权限入口仍在：状态栏那枚只读徽标接 `onReauth`
    expect(src).toContain('onReauth={onReauth}');
  });

  it('函数树角色下拉走 kit：appearance:none + currentColor 箭头（跟随三档主题）', () => {
    const body = ruleBody(read('styles-project.css'), '.nav-chara-select');
    expect(body).toContain('appearance: none');
    expect(body).toContain('currentColor 50%');
    expect(body).toContain('var(--surface-sunken)');
    // 原生档的系统字（13.3333px）不再出现：字号只认 token
    expect(body).toContain('font-size: var(--fs-2)');
  });

  it('四个滚动面都是「底部留白 + 同一份渐隐配方」，留白不小于渐隐带（到底整行可见）', () => {
    const { y } = fadeSizes();
    const project = read('styles-project.css');

    // ① 树列表：留白 ≥ 渐隐带（数值仍比，避免"引了 token 但留白不够"的假绿）
    const trees = ruleBody(project, '.tree-groups');
    const pad = Number(/padding:\s*0 0 (\d+)px/.exec(trees)?.[1] ?? -1);
    expect(pad, '树列表缺底部留白').toBeGreaterThan(0);
    expect(pad).toBeGreaterThanOrEqual(y);
    expect(trees).toContain('mask-image: var(--scroll-fade)');

    // ② 导航树 / ③ 检索结果：同一枚纵向 token
    const nav = ruleBody(project, '.nav-tree,\n.nav-hits');
    expect(nav).toContain('mask-image: var(--scroll-fade)');
    expect(nav).toContain('padding: 6px 0 20px');
    const search = read('search-panel.css');
    const results = ruleBody(search, '.panel-search.ksp > .ksp-results');
    expect(results).toContain('mask-image: var(--scroll-fade)');
    expect(results).toContain('20px');

    // ④ 标签条：横向那一枚（AE-SCROLLFADE 收口前它自写 `to right` 16px）
    //    f7678464 起渐隐按滚动方向分档：`.editor-tabs[data-fade='end']` 吃 --scroll-fade-x，
    //    start / both 各吃对应方向的 token，未溢出（none）时 mask-image: none。取证点搬到状态规则。
    expect(ruleBody(project, ".editor-tabs[data-fade='end']")).toContain('mask-image: var(--scroll-fade-x)');
    expect(ruleBody(project, ".editor-tabs[data-fade='start']")).toContain('mask-image: var(--scroll-fade-x-start)');
    expect(ruleBody(project, ".editor-tabs[data-fade='both']")).toContain('mask-image: var(--scroll-fade-x-both)');
    expect(ruleBody(project, '.editor-tabs')).toContain('mask-image: none');
  });

  it('渐隐配方只有一处真源：全站不许再自写 mask-image: linear-gradient', () => {
    const tokens = read('tokens.css');
    expect(tokens.match(/--scroll-fade(?:-x)?:/g), 'tokens.css 应恰好两枚配方').toHaveLength(2);
    // 只钉"尺寸是 token、不是散装字面量"，**不钉具体像素**——改高度是设计决定，不该让这条红
    expect(tokens).toMatch(/--scroll-fade-size:\s*\d+px/);
    expect(tokens).toMatch(/--scroll-fade-x-size:\s*\d+px/);
    // 消费方只许引 token：这几份 css 里出现自写配方就是回退（新增滚动面也照这条）
    for (const css of [
      'styles-project.css',
      'search-panel.css',
      'styles.css',
      'tabs-bar.css',
      'file-tree.css',
      'problem-panel.css',
      'outline-panel.css',
      'market.css',
      'settings-search.css',
    ]) {
      expect(read(css), `${css} 又自写了一份渐隐配方`).not.toMatch(/mask-image:\s*linear-gradient/);
    }
  });

  it('浮层退场覆盖设置面：壳层保活 + 两处渲染都挂 `.ov-exiting`', () => {
    const shell = read('ui/ShellLayout.tsx');
    expect(shell).toContain('useOverlayPresence(settingsOpen)');
    expect(shell).toContain('exiting={settingsPresence.exiting}');
    // 设置面板自带 backdrop/host，两处返回都要能挂类（防御性空壳 + 正常面）
    const settings = read('ui/SettingsPanel.tsx');
    expect(settings.match(/ov-exiting/g)?.length).toBe(2);
    expect(settings.match(/ov-closing/g)?.length).toBe(2);
    expect(settings).toContain('exiting?: boolean');
  });

  it('窗口标题限宽：长目录名省略、完整标题进 title', () => {
    const chrome = read('ui/WindowChrome.tsx');
    expect(chrome).toContain('title={title}');
    const css = readFileSync(fileURLToPath(new URL('../src/window-chrome.css', import.meta.url)), 'utf8');
    expect(css).toContain('max-width: min(42vw, 520px)');
    expect(css).toContain('text-overflow: ellipsis');
  });
  it('窗口标题三处同源：自绘标题栏 / document.title / Tauri 系统标题都读同一个算法', () => {
    const app = read('ui/App.tsx');
    // 算法住在 window-title.ts（纯函数另有一份真值测试）；这里只钉"三条出口都接上了"
    expect(app).toContain("from './window-title'");
    // KW-4E 段④ 翻新：标题改问会话族（游戏会话取项目根、作品会话取**作品名**，
    // 不再把内核生成的作品 id 当标题上屏）。旧形状不得以另一种写法回来。
    expect(app).toContain('windowTitleForSession(project?.rootDir, workspaceSession?.name ?? folderSession?.name)');
    expect(app).not.toContain('windowTitleFor(project?.rootDir');
    expect(app).toContain('document.title = windowTitle');
    expect(app).toContain('getCurrentWindow().setTitle(windowTitle)');
    expect(app).toContain('<WindowChrome title={windowTitle} />');
  });
});

/**
 * 渐隐带尺寸的**真源在 `tokens.css`**（AE-SCROLLFADE 收口）：各站点不再写自己的
 * `calc(100% - Npx)`，所以这里也不能再从元素那一格里读像素——那样只能证明"有人写了数字"，
 * 证明不了"四个面用的是同一份"。
 */
function fadeSizes(): { y: number; x: number } {
  const tokens = read('tokens.css');
  const y = Number(/--scroll-fade-size:\s*(\d+)px/.exec(tokens)?.[1] ?? -1);
  const x = Number(/--scroll-fade-x-size:\s*(\d+)px/.exec(tokens)?.[1] ?? -1);
  expect(y, '纵向渐隐带尺寸缺失').toBeGreaterThan(0);
  expect(x, '横向渐隐带尺寸缺失').toBeGreaterThan(0);
  return { y, x };
}
