/**
 * 美学资产层 · 批次 0 规范闸（L4 车道，2026-12-02）。
 *
 * 立论（docs/AESTHETICS-PLAN.md §3.10）：美学规范写成测试，不写成散文。
 * 本批**只立变量与闸、不接线**——没有任何组件消费新变量，视觉必须零变化。
 *
 * 五闸：
 *  ① 30 条 L1 语义变量必须在 tokens.css 定义，且五主题同名覆写（缺一条红，点名文件+变量）。
 *  ② 动效时长只允许 `--dur-*` 封闭集 + 已登记存量白名单（白名单只减不增；新裸 ms/s 即红）。
 *  ③ `ui/aesthetic/*.css` 禁止裸 hex/rgb/hsl；唯一豁免：`#000` 作 mask 且同行带
 *     `aesthetic-mask-exempt` 注释。目录尚未建立时本闸空过（批次 1/3 才建文件）。
 *  ④ z-index 新增值必须命中 `--z-*`；存量 45 条裸声明（26 个唯一 文件::值 键）进冻结台账。
 *  ⑤ 所有 `:focus-visible` 规则必须引用 `--focus-ring`；存量 69 条非环规则进冻结台账
 *     （批次 0 零接线、零视觉变化，不在本批改存量；台账只减不增，新规则全局强制）。
 *
 * 台账口径与 `helpers/debt-ledger.ts` 一致：现状 ⊆ 台账（新增即红）；收口一枚就从数组删一行，
 * 并把长度钉数改小。白名单**只减不增**。
 */
import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';

const PKG_ROOT = fileURLToPath(new URL('../../../packages', import.meta.url));
const SRC = path.join(PKG_ROOT, 'app', 'src');
const read = (rel: string): string => readFileSync(path.join(SRC, rel), 'utf8');

function walk(dir: string, acc: string[] = []): string[] {
  for (const e of readdirSync(dir)) {
    if (e === 'node_modules' || e === 'dist' || e === 'coverage') continue;
    const p = path.join(dir, e);
    if (statSync(p).isDirectory()) walk(p, acc);
    else acc.push(p);
  }
  return acc;
}
const allSrc = walk(SRC);
const relOf = (p: string): string => path.relative(SRC, p).split(path.sep).join('/');
/** 块注释 + 行注释都剥（注释里的示例值不该被当成活代码） */
const stripComments = (s: string): string => s.replace(/\/\*[\s\S]*?\*\//g, ' ').replace(/\/\/[^\n]*/g, ' ');
const normWs = (s: string): string => s.replace(/\s+/g, ' ').trim();

/** 全量源码语料在模块加载时只读一次（本机 D: 盘 + Defender 下 515 文件 / 7MB 读盘约 23s，
 *  放进每个 it 会撞 20s testTimeout；模块顶层读盘不计入单测超时，后续闸全部走内存）。 */
interface CorpusFile { rel: string; body: string; }
const CORPUS: CorpusFile[] = allSrc
  .filter((p) => /\.(css|ts|tsx)$/.test(p))
  .map((p) => ({ rel: relOf(p), body: readFileSync(p, 'utf8') }));
const CSS_CORPUS = CORPUS.filter((f) => f.rel.endsWith('.css'));

/* ============================ ① 五主题同名覆盖 ============================ */

/** §3.2 权威变量表（30 条；--z-overlay/--z-menu/--z-toast 与既有七档同名，tokens.css 早已定义） */
const REQUIRED_VARS: readonly string[] = [
  // 标签 13
  '--tab-h', '--tab-h-compact',
  '--tab-bg-active', '--tab-bg-inactive', '--tab-bg-hover',
  '--tab-fg-active', '--tab-fg-inactive',
  '--tab-indicator', '--tab-indicator-dirty',
  '--tab-divider', '--tab-pin-zone',
  '--tab-close-hit', '--tab-close-icon',
  // 标签内距 2（批次 7 · L2 几何细分：左右不对称留白，主题可整套改标签密度）
  '--tab-pad-start', '--tab-pad-end',
  // 密度 3
  '--density-row', '--density-pad-x', '--density-pad-y',
  // 层级 7
  '--z-base', '--z-tabs', '--z-sticky', '--z-overlay', '--z-dialog', '--z-menu', '--z-toast',
  // 阴影 4
  '--shadow-sm', '--shadow-md', '--shadow-lg', '--shadow-xl',
  // 动效 3
  '--dur-hover', '--dur-indicator', '--dur-overlay',
];

const THEME_FILES = [
  'themes/light.css',
  'themes/mint-dark.css',
  'themes/one-dark.css',
  'themes/rose-pine.css',
  'themes/synthwave84.css',
] as const;

function definedIn(body: string, name: string): boolean {
  const esc = name.replace(/-/g, '\\-');
  return new RegExp(`^\\s*${esc}\\s*:`, 'm').test(body);
}

describe('① L1 语义变量 · tokens.css 主源 + 五主题同名覆写', () => {
  it('tokens.css 定义全部 32 条（含既有 --z-overlay/menu/toast 三档）', () => {
    const body = read('tokens.css');
    const missing = REQUIRED_VARS.filter((v) => !definedIn(body, v));
    expect(missing, `tokens.css 缺语义变量：${missing.join(', ')}`).toEqual([]);
  });

  for (const theme of THEME_FILES) {
    it(`${theme} 同名覆写全部 32 条（缺一条即静默继承深色，点名文件+变量）`, () => {
      const body = read(theme);
      const missing = REQUIRED_VARS.filter((v) => !definedIn(body, v));
      expect(missing, `${theme} 缺覆写：${missing.join(', ')}`).toEqual([]);
    });
  }

  /**
   * 立档不消费 = 白立（批次 5 起钉）：`--tab-close-hit` / `--tab-close-icon` 曾被五主题
   * 各写一遍却没有任何规则读它们——关闭钮实际吃的是裸 24px。度量口径取自 VSCode
   * `multieditortabscontrol.css`（`.tab-actions` 28px 宽，图标 16px 字盒）。
   * 同一批把标签三态 / 前景 / 顶线 / 分隔 / 固定区 / 热区 / 阴影全部接上（值与原裸值逐字相等）：
   * 从此主题改标签才真的生效。`--tab-h-compact` 留给密度档，暂不纳入。
   */
  const CONSUMED_NOW: readonly string[] = [
    '--tab-h',
    '--tab-bg-active',
    '--tab-bg-hover',
    '--tab-fg-active',
    '--tab-fg-inactive',
    '--tab-indicator',
    '--tab-indicator-dirty',
    '--tab-divider',
    '--tab-pin-zone',
    '--tab-close-hit',
    '--tab-close-icon',
    '--tab-pad-start',
    '--tab-pad-end',
    '--shadow-sm',
    '--dur-hover',
    '--dur-indicator',
  ];

  it('标签语义层真被 CSS 消费（不许只立档）', () => {
    const css = CSS_CORPUS.map((f) => stripComments(f.body)).join('\n');
    const dead = CONSUMED_NOW.filter((v) => !css.includes(`var(${v})`));
    expect(dead, `定义了却没人读：${dead.join(', ')}`).toEqual([]);
  });
});

/* ====================== ⑥ L2 标签几何（批次 7 收口） ======================
 *
 * 批次 5 把度量接进了语义层，但三件事当时按"一像素级、需级联终态对拍"暂缓，本批补齐：
 * ① 标签左右内距（10 / 6，VSCode 实测口径）；② 未保存标签的顶 2px 脏线；
 * ③ 固定区右缘分隔线。三条都用**DOM 语义**判定（`:has`），宿主不再多算一个类——
 * 脏点在不在、后面还有没有非固定标签，就是唯一事实。这一节把"写成测试"继续下去：
 * 谁把裸值塞回来、谁把脏线画到活动标签上、谁让滑动层与静止层分叉，都会在这里红。
 */
describe('⑥ L2 标签几何（批次 7）', () => {
  const STRIPPED = (rel: string): string => stripComments(read(rel));
  /** 取某条规则从选择器到右花括号的原文（选择器里不含 `}`，够用） */
  const ruleOf = (css: string, needle: string): string => {
    const at = css.indexOf(needle);
    if (at < 0) return '';
    const start = css.lastIndexOf('}', at) + 1;
    const end = css.indexOf('}', at);
    return end < 0 ? '' : css.slice(start, end + 1);
  };

  it('标签内距吃语义层两枚 token（大切片里不再留 space 档裸值）', () => {
    const block = ruleOf(STRIPPED('styles-project.css'), '.editor-tab {').replace(/\s+/g, ' ');
    expect(block, '.editor-tab 主块没读到').toContain('padding: 0 var(--tab-pad-end) 0 var(--tab-pad-start);');
    expect(block, '右内距还在吃 --space-2（说明内距没接线）').not.toContain('padding: 0 var(--space-2)');
  });

  it('顶 2px 脏线：只画非活动标签、只吃语义色、与悬停/落点三态互斥', () => {
    const rule = ruleOf(STRIPPED('styles-project.css'), ':has(> .tab-dirty)').replace(/\s+/g, ' ');
    expect(rule, '脏线规则缺席').toContain('inset 0 2px 0 var(--tab-indicator-dirty);');
    for (const gate of [':not(.active)', ':not(:hover)', ':not(.drop-before)', ':not(.drop-after)']) {
      expect(rule, `脏线缺${gate}（会把活动态/悬停/落点叠糊）`).toContain(gate);
    }
  });

  it('固定区右缘分隔线只画在最后一枚固定标签上，且不新增盒模型', () => {
    const rule = ruleOf(STRIPPED('styles-project.css'), ':has(+ .editor-tab:not(.pinned))').replace(/\s+/g, ' ');
    expect(rule, '固定区分隔线缺席').toContain('border-right-color: color-mix(in srgb, var(--tab-pin-zone) 45%, transparent);');
    expect(rule, '分隔线不许改 border 宽度（会推动标签宽）').not.toMatch(/border-right\s*:/);
    expect(rule, '分隔线不许引入 sticky（会把可滚动区压成缝）').not.toContain('sticky');
  });

  it('滑动层与静止层同源：指示条动画吃 --tab-indicator，不再裸引 --accent', () => {
    const tabsBar = STRIPPED('tabs-bar.css');
    const after = ruleOf(tabsBar, '.editor-tab::after').replace(/\s+/g, ' ');
    expect(after, '指示条动画层的 box-shadow 缺席').toContain('inset 0 2px 0 var(--tab-indicator);');
    expect(after, '滑动层还在裸引 --accent ⇒ 主题改色会与静止层分叉').not.toContain('var(--accent)');
  });
});

/* ============================ ② 动效时长封闭集 + 存量白名单 ============================ */

/** tokens.css 既有 --dur 族 / --anim 族 / --stagger 刻度（ms 归一；0 为隐式零档） */
const CLOSED_DURATIONS: readonly number[] = [0, 45, 70, 120, 200, 320, 480, 700, 1250, 2800, 26000];

/**
 * 存量裸时长白名单（审计 2026-12-02 登记的 25 档去重值；只减不增）。
 * 新写的裸 ms/s 一律红——组件里出现裸值即算债，收口后从本数组删行并把长度钉数改小。
 */
const FROZEN_BARE_DURATIONS: readonly number[] = [
  0, 8, 32, 45, 50, 70, 100, 120, 160, 200, 320, 480, 700, 900, 1150,
  1200, 1250, 1400, 2800, 4000, 7000, 12000, 14000, 26000, 34000,
];

describe('② 动效时长 · 封闭集 + 存量白名单（只减不增）', () => {
  it('白名单登记 25 档（新增档位必须先改本钉数并在提交信息说明）', () => {
    expect(FROZEN_BARE_DURATIONS).toHaveLength(25);
  });

  it('packages/app/src 内所有带单位时长都落在封闭集 ∪ 白名单', () => {
    const allowed = new Set<number>([...CLOSED_DURATIONS, ...FROZEN_BARE_DURATIONS]);
    const violations: string[] = [];
    const durRe = /(\d+(?:\.\d+)?)\s*(ms|s)\b/g;
    for (const f of CORPUS) {
      const body = stripComments(f.body);
      for (const m of body.matchAll(durRe)) {
        const ms = Math.round(parseFloat(m[1]!) * (m[2] === 's' ? 1000 : 1));
        if (!allowed.has(ms)) violations.push(`${f.rel}: ${m[0]} → ${ms}ms`);
      }
    }
    expect(violations, `出现封闭集/白名单外的时长：\n${violations.join('\n')}`).toEqual([]);
  });
});

/* ============================ ③ ui/aesthetic 裸色值禁令 ============================ */

describe('③ ui/aesthetic/*.css · 禁裸 hex/rgb/hsl（#000 mask 需同行豁免注释）', () => {
  it('目录不存在时空过（批次 1/3 才建 aesthetic 切片）', () => {
    const dir = path.join(SRC, 'ui', 'aesthetic');
    if (!existsSync(dir)) {
      console.log('[aesthetic-tokens] ui/aesthetic/ 尚不存在，③ 空过');
      return;
    }
    const violations: string[] = [];
    const hexRe = /#[0-9a-fA-F]{3,8}\b/g;
    const funcRe = /(?:rgb|rgba|hsl|hsla)\s*\(/g;
    for (const f of readdirSync(dir).filter((n) => n.endsWith('.css'))) {
      const lines = readFileSync(path.join(dir, f), 'utf8').split('\n');
      lines.forEach((raw, i) => {
        const exempt = raw.includes('aesthetic-mask-exempt');
        const code = stripComments(raw);
        for (const h of code.matchAll(hexRe)) {
          const v = h[0]!.toLowerCase();
          if ((v === '#000' || v === '#000000') && exempt) continue;
          violations.push(`ui/aesthetic/${f}:${i + 1} 裸 hex ${h[0]}（仅 #000 作 mask 且同行带 aesthetic-mask-exempt 可豁免）`);
        }
        for (const fn of code.matchAll(funcRe)) {
          violations.push(`ui/aesthetic/${f}:${i + 1} 裸函数色 ${fn[0]}（aesthetic 层只许 var(--*)）`);
        }
      });
    }
    expect(violations, violations.join('\n')).toEqual([]);
  });
});

/* ============================ ④ z-index 裸值冻结台账 ============================ */

/**
 * 存量裸 z-index 键（文件::归一化值）。`calc(var(--z-*)…)` 与 `var(--z-*)` 视为已命中七档，不入账。
 * 改前实测 45 条声明（含重复值）/ 26 个唯一键；收编一条就删一行并把钉数改小。
 */
const FROZEN_Z_LEDGER: readonly string[] = [
  'dev-note.css::1',
  'keybindings.css::1',
  'market.css::2',
  'mcp/settings-ai.css::2',
  'motion-visual.css::1',
  'motion-visual.css::2',
  'outline-panel.css::1',
  'styles-project.css::0',
  'styles-project.css::1',
  'styles-project.css::2',
  'styles-project.css::3',
  'styles-project.css::5',
  'styles-project.css::var(--sticky-z, 1)',
  'styles.css::0',
  'styles.css::1',
  'styles.css::var(--sticky-z, 1)',
  'ui-kit/ui-kit.css::2',
  'ui/editor-crumb-band.css::3',
  'ui/palette.css::1',
  'ui/welcome.css::-1',
  'ui/welcome.css::0',
  'ui/welcome.css::1',
  'ui/welcome.css::2',
  'window-chrome.css::2',
  'window-chrome.css::3',
  'window-chrome.css::auto',
];

describe('④ z-index · 新增值必须命中 --z-*（存量 45 条裸声明冻结）', () => {
  it('台账登记 26 个唯一键 / 45 条声明（收编即删行并改钉数）', () => {
    expect(FROZEN_Z_LEDGER).toHaveLength(26);
  });

  it('src 内裸 z-index/zIndex 全部在冻结台账内，且声明总数仍为 45', () => {
    const violations: string[] = [];
    let occurrences = 0;
    for (const f of CORPUS) {
      const body = stripComments(f.body);
      const r = f.rel;
      const collect = (value: string) => {
        const v = normWs(value);
        if (v.includes('var(--z-')) return; // 已命中七档（含 calc(var(--z-*)…)）
        occurrences++;
        const key = `${r}::${v}`;
        if (!FROZEN_Z_LEDGER.includes(key)) violations.push(key);
      };
      for (const m of body.matchAll(/z-index\s*:\s*([^;}]+)/g)) collect(m[1]!);
      for (const m of body.matchAll(/zIndex\s*:\s*['"`]?([^'"`;,}]+)/g)) collect(m[1]!);
    }
    expect(violations, `新增裸 z-index（必须吃 --z-* 或先登记台账）：\n${violations.join('\n')}`).toEqual([]);
    expect(occurrences, `裸 z-index 声明数改前为 45，现测 ${occurrences}；收编后应同步删台账行`).toBe(45);
  });
});

/* ============================ ⑤ :focus-visible 必须引用 --focus-ring ============================ */

/**
 * 存量非环 :focus-visible 规则（文件::归一化选择器）。改前 108 条中 39 条已引用 --focus-ring，
 * 余 69 条（含 outline:none 复位与 hover/focus 共享选择器）冻结。批次 0 不改存量（零视觉变化）；
 * 新写的 :focus-visible 规则必须在规则体引用 --focus-ring，否则红。
 */
const FROZEN_FOCUS_LEDGER: readonly string[] = [
  'context-menu.css::.context-menu button:hover .context-menu-arrow, .context-menu button:focus-visible .context-menu-arrow',
  'context-menu.css::.context-menu button:hover .context-menu-icon, .context-menu button:focus-visible .context-menu-icon',
  'context-menu.css::.context-menu.context-menu button.danger:focus-visible',
  'context-menu.css::.context-menu.context-menu button:focus-visible',
  'context-menu.css::.context-menu:has(button:hover:not(:focus)) button:focus-visible',
  'dev-note.css::.dev-note:focus-visible',
  'file-tree.css::.tree-root-remove:hover, .tree-root-remove:focus-visible',
  'keybindings.css::.kb-page .kb-icon-btn-danger:hover, .kb-page .kb-icon-btn-danger:focus-visible',
  'kojo2.css::.kojo2-preview__row:focus-visible',
  'kojo2.css::.kojo2-wizard__file-row:focus-visible',
  'launcher/launcher.css::.launcher-tab:focus-visible',
  'mcp/settings-ai.css::.settings-ai button:focus-visible, .settings-mcp button:focus-visible, .settings-mcp input:focus-visible, .settings-mcp select:focus-visible',
  'outline-panel.css::.outline-row__body:focus-visible',
  'outline-panel.css::.outline-row__fold:focus-visible',
  'problem-panel.css::.panel-problems.prob .prob-fix:focus-visible, .panel-problems.prob .prob-copy:focus-visible',
  'problem-panel.css::.panel-problems.prob .prob-group-head:focus-visible',
  'problem-panel.css::.panel-problems.prob .prob-item:hover .prob-row, .panel-problems.prob .prob-row:focus-visible',
  'problem-panel.css::.panel-problems.prob .prob-row:focus-visible',
  'search-panel.css::.panel-search.ksp .search-match-row:hover .ksp-row-replace, .panel-search.ksp .search-match-row:focus-within .ksp-row-replace, .panel-search.ksp .ksp-row-replace:focus-visible',
  'shell-notices.css::.toast-expand:focus-visible',
  'styles-project.css::.cm-filter:focus-visible, .cm-pack-select:focus-visible',
  'styles-project.css::.cmfill-select:focus-visible, .cmfill-input:focus-visible',
  'styles-project.css::.dbg-fold-head:focus-visible',
  'styles-project.css::.dbg-jump:focus-visible',
  'styles-project.css::.editor-tab:hover .tab-close, .editor-tab.active .tab-close, .editor-tab .tab-close:focus-visible',
  'styles-project.css::.floating-panel:hover .floating-panel-resize, .floating-panel:focus-within .floating-panel-resize, .floating-panel-resize:focus-visible',
  'styles-project.css::.kb-icon-btn:focus-visible',
  'styles-project.css::.kb-keys-btn:focus-visible',
  'styles-project.css::.kb-row:focus-visible',
  'styles-project.css::.kb-search-clear:focus-visible',
  'styles-project.css::.kd-tab:hover .kd-tab-close, .kd-tab.active .kd-tab-close, .kd-tab .kd-tab-close:focus-visible',
  'styles-project.css::.recent-remove:focus-visible',
  'styles-project.css::.settings-nav-close:focus-visible',
  'styles-project.css::.settings-nav-item:focus-visible',
  'styles-project.css::.settings-nav-panel:focus-visible',
  'styles-project.css::.settings-stepper > button:focus-visible',
  'styles-project.css::.switch input:focus-visible ~ .switch-track',
  'styles-project.css::.theme-seg-btn.on:focus-visible',
  'styles-project.css::.theme-seg-btn:focus-visible',
  'styles-project.css::.toast-close:focus-visible',
  'styles-project.css::.tutorial-toc-item:focus-visible',
  'styles-project.css::.u-focus-glow:active:not(:disabled):focus-visible',
  'styles-project.css::.u-focus-glow:focus-visible',
  'styles-project.css::.wizard.ov .ov-close:focus-visible',
  'styles.css::.recent-remove:focus-visible',
  'styles.css::.switch input:focus-visible ~ .switch-track',
  'styles.css::.toast-close:focus-visible',
  'styles.css::.tutorial-toc-item:focus-visible',
  'styles.css::.u-focus-glow:active:not(:disabled):focus-visible',
  'styles.css::.u-focus-glow:focus-visible',
  'tutorial-surface.css::.wizard.tutorial .tutorial-toc .tutorial-toc-item:hover .tutorial-toc-num, .wizard.tutorial .tutorial-toc .tutorial-toc-item:focus-visible .tutorial-toc-num, .wizard.tutorial .tutorial-toc .tutorial-toc-item[aria-current=\'true\'] .tutorial-toc-num',
  'tutorial-surface.css::.wizard.tutorial .tutorial-toc .tutorial-toc-item:hover::before, .wizard.tutorial .tutorial-toc .tutorial-toc-item:focus-visible::before, .wizard.tutorial .tutorial-toc .tutorial-toc-item[aria-current=\'true\']::before',
  'ui-kit/ui-kit.css::.kit-check-input:focus-visible ~ .kit-check-box',
  'ui-kit/ui-kit.css::.kit-empty-action:focus-visible',
  'ui-kit/ui-kit.css::.kit-icon-btn:focus-visible',
  'ui-kit/ui-kit.css::.kit-radio-input:focus-visible ~ .kit-radio-dot',
  'ui-kit/ui-kit.css::.kit-seg-btn.on:focus-visible',
  'ui-kit/ui-kit.css::.kit-seg-btn:focus-visible',
  'ui/settings-appearance.css::.theme-card:focus-visible',
  'ui/settings-font.css::.font-picker .font-picker-current:focus-visible',
  'ui/settings-font.css::.font-picker .font-picker-option:has(.kit-radio-input:focus-visible)',
  'ui/welcome.css::.welcome-screen .welcome-action:focus-visible',
  'ui/welcome.css::.welcome-screen .welcome-fold-summary:focus-visible',
  'ui/welcome.css::.welcome-screen .welcome-recent-remove:focus-visible',
  'ui/welcome.css::.welcome-screen .welcome-tutorial:focus-visible',
  'update-dialog.css::.update-dialog .update-dialog-close:focus-visible',
  'update-dialog.css::.update-dialog-note-link:hover, .update-dialog-note-link:focus-visible',
  'update-dialog.css::.update-dialog:focus-visible',
  'update-notice-card.css::.update-notice-card .update-notice-card-close:focus-visible',
];

describe('⑤ :focus-visible · 新规则必须引用 --focus-ring（存量 69 条冻结）', () => {
  it('台账登记 69 条存量规则（收口即删行并改钉数）', () => {
    expect(FROZEN_FOCUS_LEDGER).toHaveLength(69);
  });

  it('src 内所有 :focus-visible 规则要么引用 --focus-ring，要么在冻结台账内', () => {
    const violations: string[] = [];
    const fvRe = /([^{}]*:focus-visible[^{}]*)\{([^{}]*)\}/g;
    for (const f of CSS_CORPUS) {
      const body = stripComments(f.body);
      const r = f.rel;
      for (const m of body.matchAll(fvRe)) {
        const selector = normWs(m[1]!);
        const ruleBody = m[2]!;
        if (ruleBody.includes('--focus-ring')) continue;
        const key = `${r}::${selector}`;
        if (!FROZEN_FOCUS_LEDGER.includes(key)) violations.push(key);
      }
    }
    expect(violations, `新增 :focus-visible 规则未引用 --focus-ring（或先登记台账）：\n${violations.join('\n')}`).toEqual([]);
  });
});

/* ============================ 防零跑 ============================ */

describe('防零文件假绿', () => {
  it('扫到了真实样式与脚本（css ≥25、ts/tsx >300）', () => {
    const cssCount = allSrc.filter((p) => p.endsWith('.css')).length;
    const tsCount = allSrc.filter((p) => /\.(ts|tsx)$/.test(p)).length;
    expect(cssCount).toBeGreaterThanOrEqual(25);
    expect(tsCount).toBeGreaterThan(300);
  });
});
