import { createElement as h, useCallback, useEffect, useRef, useState, type ReactElement } from 'react';
import { invoke } from '../bridge/invoke';
import {
  diffLines,
  emptyDiffHint,
  statusHeadline,
  statusRowsOf,
  type DiffLine,
  type GitChangeRow,
  type GitStatusFact,
} from './git-panel-model';

/**
 * 底部「Git」视图（EDW-OS-GIT 收尾，2026-12-01 组长批）。
 *
 * 只读三件事：**这个会话根的分支与改动列表**（`git_status`）、**单文件的 diff**
 * （`git_diff`）、**刷新**。没有暂存/提交/推送——写 git 的面还没设计（且写盘要过
 * 写域法定通道，不在这一批）。
 *
 * 判据全在 `git-panel-model.ts`（状态码→人话、diff→行表、空态文案），本组件只做
 * 取数与渲染；取不到（不是仓库 / 没装 git / 浏览器壳）一律上屏**原因原文**，不静默。
 */
export interface GitPanelProps {
  /** 会话根（用户打开的那个目录；空 = 不查） */
  readonly root: string | null;
  /** 点一行打开那个文件（复用宿主既有的开标签链路） */
  readonly onOpenFile?: (path: string) => void;
}

type LoadState =
  | { readonly kind: 'idle' }
  | { readonly kind: 'loading' }
  | { readonly kind: 'ready'; readonly status: GitStatusFact }
  | { readonly kind: 'error'; readonly message: string };

export function GitPanel({ root, onOpenFile }: GitPanelProps): ReactElement {
  const [state, setState] = useState<LoadState>({ kind: 'idle' });
  const [selected, setSelected] = useState<string | null>(null);
  const [diff, setDiff] = useState<{ text: string; error: string | null; loading: boolean }>({
    text: '',
    error: null,
    loading: false,
  });
  /** 竞态护栏：刷新/切文件时旧响应不许覆盖新选择 */
  const seqRef = useRef(0);

  const refresh = useCallback(async (): Promise<void> => {
    if (root === null) {
      setState({ kind: 'idle' });
      return;
    }
    const seq = seqRef.current + 1;
    seqRef.current = seq;
    setState({ kind: 'loading' });
    try {
      const status = await invoke<GitStatusFact>('git_status', { root });
      if (seqRef.current !== seq) return;
      setState({ kind: 'ready', status });
      // 选中的文件没了（被提交 / 改名）⇒ 清掉 diff 面，不显示别人的旧内容
      setSelected((prev) => (prev !== null && status.changes.some((c) => c.path === prev) ? prev : null));
    } catch (e: unknown) {
      if (seqRef.current !== seq) return;
      setState({ kind: 'error', message: errText(e) });
    }
  }, [root]);

  useEffect(() => {
    setSelected(null);
    setDiff({ text: '', error: null, loading: false });
    void refresh();
  }, [refresh]);

  const openDiff = useCallback(
    async (row: GitChangeRow): Promise<void> => {
      if (root === null) return;
      setSelected(row.path);
      setDiff({ text: '', error: null, loading: true });
      try {
        const text = await invoke<string>('git_diff', { root, path: row.path });
        setDiff({ text, error: null, loading: false });
      } catch (e: unknown) {
        setDiff({ text: '', error: errText(e), loading: false });
      }
    },
    [root],
  );

  const rows = state.kind === 'ready' ? statusRowsOf(state.status) : [];
  const headline = state.kind === 'ready' ? statusHeadline(state.status) : '';
  const diffView = diffLines(diff.text);

  return h(
    'div',
    { className: 'git-panel' },
    h(
      'div',
      { className: 'git-panel-head' },
      h('span', { className: 'git-panel-title' }, 'Git'),
      h(
        'span',
        { className: `git-panel-headline${state.kind === 'error' ? ' is-error' : ''}` },
        state.kind === 'loading' ? '正在读取…' : state.kind === 'error' ? state.message : headline,
      ),
      h(
        'button',
        {
          type: 'button',
          className: 'git-panel-refresh',
          onClick: () => void refresh(),
          disabled: root === null || state.kind === 'loading',
          title: '重新读取 git 状态',
        },
        '刷新',
      ),
    ),
    state.kind === 'ready' && !state.status.is_repo ? null : h(
      'div',
      { className: 'git-panel-body' },
      h(
        'div',
        { className: 'git-panel-list', role: 'list' },
        rows.length === 0
          ? h('div', { className: 'git-panel-empty' }, state.kind === 'ready' ? '没有改动' : '')
          : rows.map((row) =>
              h(
                'div',
                {
                  key: row.path,
                  className: `git-panel-row${selected === row.path ? ' is-active' : ''} tone-${row.tone}`,
                  role: 'listitem',
                },
                h('span', { className: 'git-panel-code' }, row.badge),
                h(
                  'button',
                  {
                    type: 'button',
                    className: 'git-panel-path',
                    onClick: () => void openDiff(row),
                    title: '看这个文件的 diff',
                  },
                  row.path,
                ),
                h('span', { className: 'git-panel-label' }, row.label),
                onOpenFile === undefined
                  ? null
                  : h(
                      'button',
                      {
                        type: 'button',
                        className: 'git-panel-open',
                        title: '打开这个文件',
                        onClick: () => onOpenFile(row.path),
                      },
                      '打开',
                    ),
              ),
            ),
      ),
      h(
        'div',
        { className: 'git-panel-diff' },
        selected === null
          ? h('div', { className: 'git-panel-empty' }, '点左边一行看 diff（只读）')
          : diff.loading
            ? h('div', { className: 'git-panel-empty' }, '正在取 diff…')
            : diff.error !== null
              ? h('div', { className: 'git-panel-empty is-error' }, diff.error)
              : diffView.lines.length === 0
                ? h(
                    'div',
                    { className: 'git-panel-empty' },
                    emptyDiffHint(rows.find((r) => r.path === selected)?.code ?? null),
                  )
                : h(
                    'pre',
                    { className: 'git-panel-pre' },
                    ...diffView.lines.map((line: DiffLine, i: number) =>
                      h('span', { key: i, className: `git-diff-line is-${line.kind}` }, `${line.text}\n`),
                    ),
                    diffView.truncated > 0
                      ? h(
                          'span',
                          { className: 'git-diff-line is-meta' },
                          `…（还有 ${diffView.truncated} 行没显示）\n`,
                        )
                      : null,
                  ),
      ),
    ),
  );
}

/** 宿主错误的原样上屏（不吞英文栈，也不把它翻成看不懂的中文） */
function errText(e: unknown): string {
  if (typeof e === 'string') return e;
  if (e instanceof Error) return e.message;
  return String(e);
}
