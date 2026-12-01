import { createElement as h, useEffect, useState, type ReactElement } from 'react';
import { overlayFrame, overlaySpinner } from './overlay-chrome';
import {
  applyConflictChoice,
  applyConflictChoiceAll,
  blockTitle,
  choiceLabel,
  conflictsHeadline,
  parseConflicts,
  problemText,
  type ConflictBlock,
  type ConflictChoice,
} from './merge-conflict';

/**
 * 合并冲突的**逐块接受** overlay（EDW-POLISH · Merge Editor 面）。
 *
 * 与 `QuickFixPreviewOverlay` 同一条形态：工厂注依赖、`h(...)` hyperscript、外框交
 * `overlay-chrome.overlayFrame`；本模块不带 Monaco（冲突预览是纯文本 `<pre>`，
 * 逐块接受后把**整份新文本**交回主编辑器的一条 `executeEdits`，撤销仍是一步）。
 *
 * 为什么不做并排三栏 Monaco 合并视图：判据要的是"逐块接受 incoming / current / both"，
 * 而一个自研三栏 view 的成本远大于收益（行对齐、滚动同步、只读镜像）。这里只读地
 * 摊开每个块的两侧原文，抉择后立刻回写正文——用户想看 diff 还有既有的 Diff 视图。
 *
 * 三条硬口径：
 * - 块来自**打开时**的正文快照；每次接受后用返回的新文本重算块（行号不漂）。
 * - `parseConflicts` 判坏 ⇒ 整份拒（面板只显示那句原因），一个字节都不写。
 * - 关闭不写盘：所有写入都在"点按钮 → `deps.apply`"那一步发生。
 */

export interface MergeConflictDeps {
  /** 当前焦点编辑器的正文快照（无焦点 / 糖视图 ⇒ null）；`editor-global-providers` 递 */
  snapshot(): Promise<{ paneId: string; path: string; text: string } | null>;
  /** 整份回写（一次撤销步）；false = 实例不在了 / 只读，面板据此报原因 */
  apply(paneId: string, text: string): Promise<boolean>;
  /** 关 overlay（`ui.overlay.close` 通道） */
  close(): void;
}

export function createMergeConflictOverlay(deps: MergeConflictDeps): () => unknown {
  return function MergeConflictOverlay(): unknown {
    const [loaded, setLoaded] = useState(false);
    const [paneId, setPaneId] = useState<string | null>(null);
    const [path, setPath] = useState<string>('');
    const [text, setText] = useState<string>('');
    const [miss, setMiss] = useState<string | null>(null);
    const [applied, setApplied] = useState(0);

    useEffect(() => {
      let alive = true;
      void Promise.resolve(deps.snapshot()).then((snap) => {
        if (!alive) return;
        if (snap !== null) {
          setPaneId(snap.paneId);
          setPath(snap.path);
          setText(snap.text);
        }
        setLoaded(true);
      });
      return () => {
        alive = false;
      };
      // deps 由工厂闭包持有，挂载期恒定
      // eslint-disable-next-line react-hooks/exhaustive-deps
    }, []);

    if (!loaded) {
      return overlayFrame({
        hostClass: 'kd-host',
        title: '合并冲突',
        tier: 'xl',
        fill: true,
        onClose: deps.close,
        children: overlaySpinner('正在读取当前文件…'),
      });
    }
    if (paneId === null) {
      return overlayFrame({
        hostClass: 'kd-host',
        title: '合并冲突',
        tier: 'md',
        onClose: deps.close,
        children: h(
          'p',
          { className: 'dim' },
          '没有可处理的编辑器（欢迎页 / 只读糖视图不参与）——先在左侧打开那个冲突文件。',
        ),
        footer: h('button', { className: 'ghost small', onClick: deps.close }, '关闭'),
      });
    }

    const parse = parseConflicts(text);

    const applyText = (next: string): void => {
      void Promise.resolve(deps.apply(paneId, next)).then((ok) => {
        if (!ok) {
          setMiss('这份文件已经不可写了（标签关了或落了只读）——关闭面板后重新打开文件再试。');
          return;
        }
        setMiss(null);
        setText(next);
        setApplied((n) => n + 1);
      });
    };

    const take = (block: ConflictBlock, choice: ConflictChoice): void => {
      applyText(applyConflictChoice(text, block, choice));
    };

    const takeAll = (choice: ConflictChoice): void => {
      if (!parse.ok) return;
      applyText(applyConflictChoiceAll(text, parse.blocks, choice));
    };

    const blocks = parse.ok ? parse.blocks : [];
    const labels = blocks[0];

    return overlayFrame({
      hostClass: 'kd-host',
      title: `合并冲突 · ${path === '' ? '当前文件' : path.split(/[\\/]/).pop() ?? path}`,
      tier: 'xl',
      fill: true,
      onClose: deps.close,
      children: [
        h(
          'p',
          { key: 'head', className: parse.ok && blocks.length > 0 ? 'dim' : 'dim kd-error' },
          parse.ok
            ? `${conflictsHeadline(parse)}${applied > 0 ? `（本次已处理 ${applied} 段，随时可 Ctrl+Z 撤销）` : ''}`
            : `${conflictsHeadline(parse)}——${problemText(parse.problem)}；先说清标记再处理。`,
        ),
        ...(parse.ok && blocks.length > 0 ? blocks.map((block) => renderBlock(block, take)) : []),
        ...(parse.ok && blocks.length === 0
          ? [h('p', { key: 'none', className: 'dim' }, '这份文件里没有冲突标记了。')]
          : []),
        miss !== null ? h('p', { key: 'miss', className: 'kd-error' }, miss) : null,
      ],
      footer: [
        h(
          'button',
          {
            key: 'all-ours',
            className: 'ghost small',
            disabled: labels === undefined,
            onClick: () => takeAll('ours'),
          },
          '全部采用当前',
        ),
        h(
          'button',
          {
            key: 'all-theirs',
            className: 'ghost small',
            disabled: labels === undefined,
            onClick: () => takeAll('theirs'),
          },
          '全部采用传入',
        ),
        h('button', { key: 'close', className: 'primary small', onClick: deps.close }, '完成（Esc）'),
      ],
    });
  };
}

function renderBlock(
  block: ConflictBlock,
  take: (block: ConflictBlock, choice: ConflictChoice) => void,
): ReactElement {
  return h(
    'section',
    { key: `block-${block.index}-${block.startLine}`, className: 'merge-block' },
    h('header', { className: 'merge-block-head' }, blockTitle(block)),
    h(
      'div',
      { className: 'merge-block-body' },
      h(
        'div',
        { className: 'merge-side' },
        h('div', { className: 'merge-side-title' }, block.oursLabel === '' ? '当前' : block.oursLabel),
        h('pre', null, block.ours.length === 0 ? '（这段是空的）' : block.ours.join('\n')),
      ),
      h(
        'div',
        { className: 'merge-side' },
        h('div', { className: 'merge-side-title' }, block.theirsLabel === '' ? '传入' : block.theirsLabel),
        h('pre', null, block.theirs.length === 0 ? '（这段是空的）' : block.theirs.join('\n')),
      ),
    ),
    h(
      'div',
      { className: 'merge-block-actions' },
      h('button', { className: 'small', onClick: () => take(block, 'ours') }, choiceLabel(block, 'ours')),
      h('button', { className: 'small', onClick: () => take(block, 'theirs') }, choiceLabel(block, 'theirs')),
      h('button', { className: 'ghost small', onClick: () => take(block, 'both') }, choiceLabel(block, 'both')),
    ),
  );
}
