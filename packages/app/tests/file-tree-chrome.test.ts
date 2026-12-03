/**
 * 文件树 Wave2 · 结构感与可访问性的收口闸。
 *
 * 两半：
 *  - **CSS 半**（静态读 `file-tree.css`）：分组头吸顶、空文件夹 11px、落点反馈、
 *    骨架低对比与 reduced-motion 停表——这些是"屏上长什么样"，SSR 看不见。
 *  - **DOM 半**（SSR）：组头 / 目录行的可读名带真实目录名与开合态；空目录只给既有
 *    说明行一枚提示，不凭空造子节点。
 */
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { createElement as h } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import type { DirEntry, ErbIndex, GameProject } from '@kojo/plugin-api';
import { FileTree } from '../src/ui/FileTree';
import { DirRows, type DirRowsProps } from '../src/ui/file-tree-dir-rows';
import type { DirState } from '../src/ui/file-tree-types';

const read = (rel: string): string => readFileSync(fileURLToPath(new URL(rel, import.meta.url)), 'utf8');
const stripComments = (src: string): string => src.replace(/\/\*[\s\S]*?\*\//g, '');
const flat = (src: string): string => stripComments(src).replace(/\s+/g, ' ').trim();

const css = read('../src/file-tree.css');
const code = flat(css);

describe('分组头吸顶 · 不占布局、不吃掉渐隐', () => {
  it('组头（角色组 / 根组两层形态）position: sticky; top: 0', () => {
    expect(code).toContain(
      '.file-tree .tree-group > .tree-group-btn, .file-tree .tree-group > .tree-group-head { position: sticky; top: 0;',
    );
  });

  it('背景取侧栏表面 token（--bg-2），分隔用 inset 阴影而不是 border（不增加 1px 行高）', () => {
    const rule = /\.file-tree \.tree-group > \.tree-group-btn, \.file-tree \.tree-group > \.tree-group-head \{[^}]*\}/.exec(code)?.[0] ?? '';
    expect(rule).toContain('background: var(--bg-2);');
    expect(rule).toContain('box-shadow: inset 0 -1px 0 var(--border-subtle);');
    expect(rule).not.toContain('border-bottom');
  });

  it('吸顶层级只吃局部 z token，不点跨面浮层（遮罩由 .tree-groups 的 mask 统一罩住）', () => {
    const rule = /\.file-tree \.tree-group > \.tree-group-btn, \.file-tree \.tree-group > \.tree-group-head \{[^}]*\}/.exec(code)?.[0] ?? '';
    expect(rule).toContain('z-index: var(--z-base);');
    expect(rule).not.toMatch(/z-index: var\(--z-(overlay|modal|menu|toast)/);
  });

  it('sticky 的包含块覆盖整组（头跨两行、自身不拉伸；折叠体显式落第 2 行）', () => {
    const rule = /\.file-tree \.tree-group > \.tree-group-btn, \.file-tree \.tree-group > \.tree-group-head \{[^}]*\}/.exec(code)?.[0] ?? '';
    expect(rule).toContain('grid-row: 1 / -1;');
    expect(rule).toContain('grid-column: 1;');
    expect(rule).toContain('align-self: start;');
    expect(code).toContain('.file-tree .tree-group > .tree-files { grid-row: 2; grid-column: 1; }');
  });

  it('组头自己的 hover 底没被吸顶背景压掉（且落点类在场时让位）', () => {
    expect(code).toContain(
      '.file-tree .tree-group > .tree-group-btn:hover:not(.kojo-drop-hover):not(.kojo-drop-nocopy) { background: var(--hover-soft); }',
    );
  });
});

describe('拖放反馈 · 合法提一档，非法不亮合法色', () => {
  it('合法落点：整行 --accent-soft 底 + --accent 描边，且排除 nocopy 同挂', () => {
    expect(code).toMatch(
      /\.file-tree :is\(\.tree-file, \.tree-dir, \.tree-package, \.tree-group-btn\)\.kojo-drop-hover:not\(\.kojo-drop-nocopy\) \{ background: var\(--accent-soft\); box-shadow: inset 0 0 0 1px var\(--accent\); \}/,
    );
  });

  it('非法落点走 --danger，不出现 --green / 合法 accent 底', () => {
    const rule = /\.file-tree :is\(\.tree-file, \.tree-dir, \.tree-package, \.tree-group-btn\)\.kojo-drop-nocopy \{[^}]*\}/.exec(code)?.[0] ?? '';
    expect(rule).toContain('box-shadow: inset 0 0 0 1px var(--danger);');
    expect(rule).toContain('cursor: not-allowed;');
    expect(rule).not.toContain('--green');
    expect(rule).not.toContain('--accent-soft');
  });
});

describe('空文件夹 · 11px 弱化提示不造假节点', () => {
  it('CSS 只给既有 .tree-note 行补 11px / 弱化色', () => {
    expect(code).toMatch(/\.file-tree \.tree-note\.tree-empty-folder \{ font-size: var\(--fs-0\); color: var\(--fg-dim\); \}/);
  });

  it('DirRows 空目录只渲染一枚 role=presentation 的说明行，无 role=treeitem', () => {
    const dir = 'C:/koa/001/包A/empty';
    const props: DirRowsProps = {
      dir,
      depth: 0,
      skip: new Set<string>(),
      dirCache: new Map<string, DirState>([[dir, []]]),
      subOpen: new Set<string>(),
      edit: null,
      editValue: '',
      glossOf: (n: string) => n,
      setEditValue: () => {},
      commitEdit: () => {},
      cancelEdit: () => {},
      toggleSub: () => {},
      onOpenFile: () => {},
    };
    const html = renderToStaticMarkup(h(DirRows, props));
    expect(html).toContain('class="tree-note tree-empty-folder"');
    expect(html).toContain('空文件夹');
    expect(html).not.toContain('role="treeitem"');
    expect((html.match(/<li/g) ?? []).length).toBe(1);
  });
});

describe('目录行 · 可读名带真实目录名与开合态', () => {
  const dir = 'C:/koa/001/包A';
  const sub = `${dir}/sub`;
  const base = (open: boolean): DirRowsProps => ({
    dir,
    depth: 0,
    skip: new Set<string>(),
    dirCache: new Map<string, DirState>([[dir, [{ name: 'sub', path: sub, isDirectory: true }]]]),
    subOpen: open ? new Set<string>([sub]) : new Set<string>(),
    edit: null,
    editValue: '',
    glossOf: (n: string) => n,
    setEditValue: () => {},
    commitEdit: () => {},
    cancelEdit: () => {},
    toggleSub: () => {},
    onOpenFile: () => {},
  });

  it('收起态：aria-label 是「目录名（展开文件夹）」，aria-expanded=false', () => {
    const html = renderToStaticMarkup(h(DirRows, base(false)));
    expect(html).toContain('aria-label="sub（展开文件夹）"');
    expect(html).toContain('aria-expanded="false"');
  });

  it('展开态：同一枚按钮变成「目录名（收起文件夹）」', () => {
    const html = renderToStaticMarkup(h(DirRows, base(true)));
    expect(html).toContain('aria-label="sub（收起文件夹）"');
    expect(html).toContain('aria-expanded="true"');
  });

  it('可读名跟着数据走（换目录名就换名，不是写死的两个词）', () => {
    const other = `${dir}/别的名字`;
    const html = renderToStaticMarkup(
      h(DirRows, {
        ...base(false),
        dirCache: new Map<string, DirState>([[dir, [{ name: '别的名字', path: other, isDirectory: true }]]]),
      }),
    );
    expect(html).toContain('aria-label="别的名字（展开文件夹）"');
  });
});

describe('组头 · 可读名带分组名 / 文件数 / 开合态', () => {
  const project = {
    charaIndex: new Map([[1, { no: 1, name: '灵梦', kojoDir: 'C:/koa/001' }]]),
    kojoPaths: ['C:/koa'],
    rootDir: 'C:/game',
  } as unknown as GameProject;
  const index = {
    files: new Map([['C:/koa/001/包A/a.ERB', null]]),
    byName: new Map(),
  } as unknown as ErbIndex;

  it('SSR 出来的组头 aria-label 用真实组名与总数，不写死', () => {
    const html = renderToStaticMarkup(
      h(FileTree, { project, index, activeFile: null, onOpenFile: () => {} }),
    );
    expect(html).toContain('aria-label="#1 灵梦（展开，1 个文件）"');
  });
});

describe('冷开骨架 · 低对比且 reduced-motion 停表', () => {
  it('骨架整体再压低一档（只动 opacity，不碰排布）', () => {
    expect(code).toContain('.tree-loading .ov-skeleton { opacity: 0.72; }');
  });

  it('系统 reduced-motion 与应用内 reduced 都把扫光停表', () => {
    expect(code).toContain(
      '@media (prefers-reduced-motion: reduce) { .tree-loading .skeleton::after { animation: none; } }',
    );
    expect(code).toContain(":root[data-motion='reduced'] .tree-loading .skeleton::after { animation: none; }");
  });
});

describe('焦点可见 · 改前那条整行环没被本批挤掉', () => {
  it('四类行仍共用整行 focus-visible 环（--focus-ring）', () => {
    expect(code).toContain(
      '.file-tree :is(.tree-group-btn, .tree-package, .tree-dir, .tree-file):focus-visible { outline: 1px solid var(--focus-ring); outline-offset: -2px; }',
    );
  });
});

describe('本批新增片段的颜色纪律', () => {
  it('新增段里没有裸 hex / rgb 色值（一律 token）', () => {
    const tail = css.slice(css.indexOf('Wave2 · 结构感与可访问性'));
    expect(stripComments(tail)).not.toMatch(/#[0-9a-f]{3,8}\b/i);
    expect(stripComments(tail)).not.toMatch(/\brgba?\(/i);
  });
});
