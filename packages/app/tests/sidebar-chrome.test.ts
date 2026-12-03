/**
 * 壳层打磨批（2026-12-04）：活动栏 / 侧栏分区头 / 分隔条的防回退判据。
 *
 * 这三件都是"壳层 chrome"——node 里没有可渲染的 DOM（ShellLayout 拖着 Monaco 与整套
 * 内核槽位），所以判据落在**源码与样式表文本**上（写法同 `ui-chrome-polish.test.ts`）：
 * 选择器还在、终值吃 token、无障碍属性没被顺手删掉。
 *
 * 覆盖：
 *  ① 活动栏：active 左缘 2px 指示条、hover 整块、切换组发丝线悬停才现、badge chip；
 *  ② 侧栏分区头：22px / 11px·600、chevron 120ms 旋转、动作钮 hover 才现形、focus-visible；
 *  ③ 分隔条：静息 1px 透明 → hover accent → 拖拽 2px；双击回落缺省宽度、方向键 8px；
 *  ④ 两级减弱动效闸（系统偏好 + 应用内开关）覆盖新增过渡。
 */
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import {
  DEFAULT_CONTAINER_SIZE,
  DEFAULT_SIDEBAR_SIZE,
  RESIZER_STEP,
  resizeByKey,
  SIZE_LIMITS,
} from '../src/ui/layout';

const read = (rel: string): string =>
  readFileSync(fileURLToPath(new URL(`../src/${rel}`, import.meta.url)), 'utf8');

/** 取一条规则的声明体（选择器按行首精确匹配；同 ui-chrome-polish 那把尺） */
function ruleBody(css: string, selector: string): string {
  const at = css.indexOf(`\n${selector} {`);
  expect(at, `找不到规则 ${selector}`).toBeGreaterThan(-1);
  const open = css.indexOf('{', at);
  const close = css.indexOf('\n}', open);
  expect(close, `规则 ${selector} 没有闭合`).toBeGreaterThan(open);
  return css.slice(open + 1, close);
}

const band = read('shell-band.css');
const shell = read('ui/ShellLayout.tsx');

describe('① 活动栏对齐 VS Code', () => {
  it('active 左侧 2px 指示条吃 --accent，节奏收在 120ms（不是 200ms 档）', () => {
    const body = ruleBody(band, '.shell .activitybar .ab-item::before');
    expect(body).toContain('background: var(--accent)');
    expect(body).toContain('border-radius: var(--radius-xs)');
    expect(body).toContain('transition: transform var(--dur-1) var(--ease-out)');
    // 视图项图标 22px、容器开关 20px：在 20–22px 档内
    expect(shell).toContain('<Icon name={v.icon ?? v.title.slice(0, 1)} size={22} />');
    expect(shell).toContain('<Icon name="layout-panel-bottom" size={20} />');
  });

  it('容器切换组与视图项之间的发丝线静息不画，hover / 键盘进入才显现', () => {
    const line = ruleBody(band, '.shell .activitybar .ab-containers::before');
    expect(line).toContain('background: var(--border)');
    expect(line).toContain('opacity: 0');
    expect(line).toContain('transition: opacity var(--dur-1) var(--ease-out)');
    expect(band).toContain('.shell .activitybar .ab-containers:hover::before,');
    expect(band).toContain('.shell .activitybar .ab-containers:focus-within::before {');
  });

  it('badge 是 10px 圆角 chip（有数据才长；当前无消费方也不许写成方角）', () => {
    const badge = ruleBody(band, '.shell .activitybar .ab-badge');
    expect(badge).toContain('border-radius: var(--radius-lg)');
    expect(badge).toContain('background: var(--accent)');
    expect(badge).toContain('color: var(--on-accent)');
    expect(badge).toContain('font-size: var(--fs-0)');
  });
});

describe('② 侧栏分区头', () => {
  it('22px 行高、11px/600 弱化标题（与 explorer-empty 的密度同尺）', () => {
    const head = ruleBody(band, '.shell .sidebar-views.split .sidebar-section-head');
    expect(head).toContain('height: 22px');
    expect(head).toContain('color: var(--fg-dim)');
    const toggle = ruleBody(band, '.shell .sidebar-views.split .sidebar-section-toggle');
    expect(toggle).toContain('font-size: var(--fs-0)');
    expect(toggle).toContain('font-weight: 600');
    expect(toggle).toContain('letter-spacing: 0.04em');
  });

  it('chevron 恒画一枚、展开态 120ms 旋转（不硬换图标）', () => {
    const caret = ruleBody(band, '.shell .sidebar-views.split .sidebar-section-head .caret');
    expect(caret).toContain('transition: transform var(--dur-1) var(--ease-out)');
    const rotated = ruleBody(
      band,
      ".shell .sidebar-views.split .sidebar-section-toggle[aria-expanded='true'] .caret",
    );
    expect(rotated).toContain('transform: rotate(90deg)');
    expect(shell).toContain('<Icon name="chevron-right" size={12} />');
    expect(shell).not.toContain("name={isCollapsed ? 'chevron-right' : 'chevron-down'}");
  });

  it('右侧动作钮常态隐形，hover / focus-within 才浮现，键盘有独立焦点环', () => {
    const action = ruleBody(band, '.shell .sidebar-views.split .sidebar-section-action');
    expect(action).toContain('opacity: 0');
    expect(action).toContain('pointer-events: none');
    expect(band).toContain('.shell .sidebar-views.split .sidebar-section-head:hover .sidebar-section-action,');
    expect(band).toContain('.shell .sidebar-views.split .sidebar-section-head:focus-within .sidebar-section-action {');
    expect(ruleBody(band, '.shell .sidebar-views.split .sidebar-section-action:focus-visible')).toContain(
      'outline: 1px solid var(--focus-ring)',
    );
    expect(shell).toContain('className="sidebar-section-action"');
    expect(shell).toContain('aria-expanded={!isCollapsed}');
  });
});

describe('③ 分隔条：视觉三态 + 键盘 / 双击 / 无障碍', () => {
  it('静息 1px 透明，hover 吃 --accent，按住拖拽加粗到 2px', () => {
    expect(ruleBody(band, '.shell .resizer-x::before')).toContain('width: 1px');
    expect(ruleBody(band, '.shell .resizer-y::before')).toContain('height: 1px');
    const line = ruleBody(band, '.shell .resizer::before');
    expect(line).toContain('background: var(--accent)');
    expect(line).toContain('opacity: 0');
    expect(ruleBody(band, '.shell .resizer-x:active::before')).toContain('width: 2px');
    expect(ruleBody(band, '.shell .resizer-y:active::before')).toContain('height: 2px');
    expect(ruleBody(band, '.shell .resizer:hover::before')).toContain('opacity: 0.85');
    expect(ruleBody(band, '.shell .resizer:focus-visible::before')).toContain('opacity: 0.85');
    // 键盘聚焦与鼠标 hover 分色：焦点态显式吃 --focus-ring（aesthetic-tokens ⑤ 闸同判据）
    expect(ruleBody(band, '.shell .resizer:focus-visible::before')).toContain('background: var(--focus-ring)');
  });

  it('四个容器把手都带完整 separator 语义（orientation / now / min / max）', () => {
    expect(shell).toContain("role: 'separator' as const");
    expect(shell).toContain("'aria-orientation': container === 'bottom' ? 'horizontal' : 'vertical'");
    expect(shell).toContain("'aria-valuenow': layout[container].size");
    expect(shell).toContain("'aria-valuemin': limits.min");
    expect(shell).toContain("'aria-valuemax': limits.max");
    // 四个把手都走同一份 props（三处容器 + 一处侧栏分区把手自带的 orientation）
    expect(shell.match(/containerResizerProps\('/g)).toHaveLength(3);
    expect(shell).toContain('aria-orientation="horizontal"');
  });

  it('双击回落该容器的缺省尺寸（与初值同源，不抄第二份数字）', () => {
    expect(shell).toContain("onDoubleClick: (): void => {");
    expect(shell).toContain("dispatch({ type: 'resize', container, size: DEFAULT_CONTAINER_SIZE[container] })");
    expect(DEFAULT_CONTAINER_SIZE.sidebar).toBe(DEFAULT_SIDEBAR_SIZE);
    expect(DEFAULT_CONTAINER_SIZE.aux).toBe(360);
    expect(DEFAULT_CONTAINER_SIZE.bottom).toBe(200);
  });

  it('方向键 8px 步进：只认本轴，越界钳回 SIZE_LIMITS，其它键让位', () => {
    expect(RESIZER_STEP).toBe(8);
    expect(resizeByKey('sidebar', 260, 'ArrowRight')).toBe(268);
    expect(resizeByKey('sidebar', 260, 'ArrowLeft')).toBe(252);
    // 副侧栏在右：按住左移 = 变宽
    expect(resizeByKey('aux', 360, 'ArrowLeft')).toBe(368);
    expect(resizeByKey('aux', 360, 'ArrowRight')).toBe(352);
    expect(resizeByKey('bottom', 200, 'ArrowUp')).toBe(208);
    expect(resizeByKey('bottom', 200, 'ArrowDown')).toBe(192);
    // 横向把手不认上下、纵向把手不认左右；Tab / Enter 一律让位
    expect(resizeByKey('sidebar', 260, 'ArrowUp')).toBeNull();
    expect(resizeByKey('bottom', 200, 'ArrowLeft')).toBeNull();
    expect(resizeByKey('sidebar', 260, 'Tab')).toBeNull();
    // 钳制
    expect(resizeByKey('sidebar', SIZE_LIMITS.sidebar.max, 'ArrowRight')).toBe(SIZE_LIMITS.sidebar.max);
    expect(resizeByKey('sidebar', SIZE_LIMITS.sidebar.min, 'ArrowLeft')).toBe(SIZE_LIMITS.sidebar.min);
  });
});

describe('④ 减弱动效两道闸 + token 纪律', () => {
  it('系统偏好与应用内开关都压平本批新增的过渡', () => {
    const reduced = band.slice(band.indexOf('@media (prefers-reduced-motion: reduce)'));
    expect(reduced).toContain('.shell .resizer::before');
    expect(reduced).toContain('.shell .sidebar-views.split .sidebar-section-head .caret');
    expect(reduced).toContain('.shell .activitybar .ab-containers::before');
    const appSwitch = band.slice(band.indexOf(":root[data-motion='reduced']"));
    expect(appSwitch).toContain('.shell .resizer::before');
    expect(appSwitch).toContain('.shell .sidebar-views.split .sidebar-section-action');
  });

  it('壳层打磨切片零硬编码 hex（颜色只许 var(--…) / rgb(var(--…))）', () => {
    expect(band).not.toMatch(/#[0-9a-fA-F]{3,8}/);
  });
});
