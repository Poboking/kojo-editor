// @vitest-environment happy-dom
import { readFileSync } from 'node:fs';
import * as path from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { createElement as h } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { ErbReadonlyAskDialog } from '../src/ui/editor-pane/erb-unlock-dialogs';

const HERE = path.dirname(fileURLToPath(import.meta.url));

/**
 * 只读保护弹窗的**文案口径**（2026-12-10 组长批）。
 *
 * 触发面比游戏项目宽：普通文件夹会话（`openFileByParentFolder` → `folderOnly`，EDW-P0-AUTH）
 * 里打开一枚 .ERB 同样只读。旧文案在那一刻说了两句不成立的话——「在游戏目录里」与
 * 「更稳妥的做法：新建 .kojo」——且完全没提真正的出路（按状态栏「只读」批准写入）。
 *
 * 这一节只钉三件事，钉的是"此刻一定为真"：
 * ① 只说「没有获准写入 / 保存会被拒绝」，不许断言文件在游戏目录里；
 * ② 出路必须先给「批准这个文件夹的写入」（对普通文件夹成立），.kojo 那条降为带条件的附注；
 * ③ 按钮层级不动（primary 恒等于推荐项「保持只读」，Esc 同向）。
 */
function render(): { html: string; text: string } {
  const html = renderToStaticMarkup(h(ErbReadonlyAskDialog, { fileName: 'a.ERB', onDecide: () => {} }));
  return { html, text: html.replace(/<[^>]+>/g, '') };
}

describe('只读保护弹窗：文案只许说此刻为真的事', () => {
  it('不许把「在游戏目录里」当事实断言（普通文件夹会话里它是假的）', () => {
    const { text } = render();
    expect(text).not.toContain('在游戏目录里');
    expect(text).toContain('当前没有获准写入');
  });

  it('保存后果说清楚：会被拒绝（不是"可能失败"）', () => {
    const { text } = render();
    expect(text).toContain('保存会被拒绝');
  });

  it('出路先给「批准这个文件夹的写入」——普通文件夹唯一可走的那条', () => {
    const { text } = render();
    expect(text).toContain('按状态栏的「只读」批准这个文件夹的写入');
  });

  it('.kojo 那条降为游戏项目的附注，不再冒充通用建议', () => {
    const { text } = render();
    const at = text.indexOf('.kojo');
    expect(at, '游戏项目那条稳妥做法不该整条消失').toBeGreaterThan(0);
    expect(text.slice(Math.max(0, at - 40), at), '必须带"如果是游戏项目"这个条件').toContain('如果是游戏项目');
  });

  it('按钮层级不动：仍要直接编辑(ghost) 在前、保持只读(primary) 在后', () => {
    const { html } = render();
    expect(html).toContain('aria-label="文件只读保护"');
    const ghosts = html.match(/class="ghost"/g) ?? [];
    const primaries = html.match(/class="primary"/g) ?? [];
    expect(ghosts.length).toBe(1);
    expect(primaries.length).toBe(1);
    expect(html.indexOf('仍要直接编辑')).toBeLessThan(html.indexOf('保持只读'));
  });

  it('Esc 走「保持只读」那一侧（高风险方向不给默认）', () => {
    // SSR 不序列化 Esc 接线，按源码形状钉：useModalEscape 的回调必须是 onDecide(false)
    const src = readFileSync(
      path.join(HERE, '../src/ui/editor-pane/erb-unlock-dialogs.tsx'),
      'utf8',
    );
    expect(src).toContain('useModalEscape(() => onDecide(false))');
  });
});

/**
 * 第二态：文件夹**已经**批准写入（`writeApproved`）。
 *
 * 2026-12-10 真壳取证实拍：点「只读」→ 原生「是」→ 徽章翻「可写」→ 再打字，
 * 弹窗还在说「文件夹还没交给编辑器」——假话，用户刚批过；出路也不该再指状态栏
 * （那一格已经绿了）。同一枚弹窗因此分两句话：批之前是「去哪批」，批之后是「逐文件保护」。
 */
describe('只读保护弹窗：已批准写入那一态只说逐文件保护', () => {
  function renderApproved(): { html: string; text: string } {
    const html = renderToStaticMarkup(
      h(ErbReadonlyAskDialog, { fileName: 'a.ERB', writeApproved: true, onDecide: () => {} }),
    );
    return { html, text: html.replace(/<[^>]+>/g, '') };
  }

  it('不再说「没有获准写入」（那句在批准之后是假的）', () => {
    expect(renderApproved().text).not.toContain('当前没有获准写入');
    expect(renderApproved().text).toContain('已经获准写入');
  });

  it('不把「去按状态栏只读批准」当出路（那一格已经绿了）', () => {
    expect(renderApproved().text).not.toContain('按状态栏的「只读」批准');
    expect(renderApproved().text).toContain('逐文件保护');
  });

  it('出路仍是「仍要直接编辑」，.kojo 那条照样带条件', () => {
    const { text } = renderApproved();
    expect(text).toContain('仍要直接编辑');
    const at = text.indexOf('.kojo');
    expect(at).toBeGreaterThan(0);
    expect(text.slice(Math.max(0, at - 40), at)).toContain('如果是游戏项目');
  });

  it('默认（不传）＝未批准那一态，按钮层级两态一致', () => {
    expect(render().text).toContain('当前没有获准写入');
    const { html } = renderApproved();
    expect(html.indexOf('仍要直接编辑')).toBeLessThan(html.indexOf('保持只读'));
  });
});
