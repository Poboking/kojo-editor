/**
 * 条件矩阵行视图的 DOM 结构回归（CM-4 体感二轮）。
 *
 * 为什么住 app 侧：react-dom（SSR）只有 app 包依赖它；断言对象是矩阵插件的
 * `MatrixRowView`（相对导入其 src，与 face-list-render 同口径）。
 *
 * 判据：
 * - 折叠的面在行内只收成**一只跨列占位**（旧实现仍按原列数铺隐藏格，折叠不降 DOM）；
 * - 空缺格只有「·」一态——填格子功能已整条删除，行组件不再收任何"选格"props。
 */

import { describe, expect, it } from 'vitest';
import { createElement as h } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { MatrixRowView } from '../../plugins/ui-condition-matrix/src/row-view';
import type { MatrixColumnGroup, MatrixRow } from '../../plugins/ui-condition-matrix/src/matrix-logic';

function group(face: string, n: number): MatrixColumnGroup {
  return {
    face,
    label: face,
    columns: Array.from({ length: n }, (_, i) => ({
      key: `${face}#${i}`,
      face,
      label: `#${i}`,
      instructionNo: i,
      functions: [],
      universeFunctions: [],
      fillCount: 0,
      gapCount: 0,
    })),
  };
}

const row: MatrixRow = {
  key: 'CFLAG:318',
  name: 'CFLAG',
  indices: ['318'],
  label: '好感',
  totalCount: 0,
  comparisons: [],
  universeComparisons: [],
  cells: {},
  gapCount: 8,
};

const groups = [group('A', 5), group('B', 3)];

function render(folded: readonly string[]): string {
  return renderToStaticMarkup(
    h(MatrixRowView, {
      row,
      groups,
      foldedFaces: new Set(folded),
      selectedColumn: null,
      cursorColumn: null,
      rowIndex: 0,
      onCell: () => {},
    }),
  );
}

const count = (markup: string, pattern: RegExp): number => (markup.match(pattern) ?? []).length;

describe('MatrixRowView（折叠 / 空缺）', () => {
  it('折叠整面：该组只渲染一只 colspan 占位，不是每列一只隐藏格', () => {
    const markup = render(['A']);
    // B 组 3 只真实格 + A 组 1 只跨列占位
    expect(count(markup, /<td/g)).toBe(4);
    expect(markup.toLowerCase()).toContain('colspan="5"');
    expect(count(markup, /cm-hid/g)).toBe(1);
  });

  it('全部展开：每列一只数据格，与列数一致', () => {
    const markup = render([]);
    expect(count(markup, /<td/g)).toBe(8);
    expect(markup).not.toContain('colspan');
  });

  it('空缺格只有一种外观：文本是 ·，没有 ✓ / aria-pressed / fill-sel', () => {
    const markup = render([]);
    expect(markup).toContain('空缺：点击选中');
    expect(count(markup, />·</g)).toBe(8);
    expect(markup).not.toContain('✓');
    expect(markup).not.toContain('aria-pressed');
    expect(markup).not.toContain('fill-sel');
  });
});
