import { describe, expect, it } from 'vitest';
import {
  diffLines,
  emptyDiffHint,
  statusHeadline,
  statusLabelOf,
  statusRowsOf,
  type GitStatusFact,
} from '../src/ui/git-panel-model';

/**
 * Git 面板判据（EDW-OS-GIT 收尾）：porcelain 状态码 → 人话/色调、diff → 行表。
 * 只钉纯函数——真实 git 输出在 Rust 侧有 `cli_git_tests`，这里管"上屏说什么"。
 */
describe('statusLabelOf：状态码 → 人话 + 色调', () => {
  it('未跟踪 / 忽略 两枚特殊码', () => {
    expect(statusLabelOf('??')).toEqual({ label: '未跟踪', tone: 'untracked' });
    expect(statusLabelOf('!!')).toEqual({ label: '忽略', tone: 'other' });
  });

  it('索引列与工作区列命中都按同一档说（M 两类都是「修改」）', () => {
    expect(statusLabelOf('M ')).toEqual({ label: '修改', tone: 'mod' });
    expect(statusLabelOf(' M')).toEqual({ label: '修改', tone: 'mod' });
    expect(statusLabelOf('MM')).toEqual({ label: '修改', tone: 'mod' });
  });

  it('新增 / 删除 / 重命名 / 复制', () => {
    expect(statusLabelOf('A ').tone).toBe('add');
    expect(statusLabelOf('D ').tone).toBe('del');
    expect(statusLabelOf('R ')).toEqual({ label: '重命名', tone: 'mod' });
    expect(statusLabelOf('C ')).toEqual({ label: '复制', tone: 'add' });
  });

  it('冲突优先于其它：UU / AA / DD 一律「冲突」', () => {
    for (const code of ['UU', 'AA', 'DD', 'AU', 'UA']) {
      expect(statusLabelOf(code)).toEqual({ label: '冲突', tone: 'conflict' });
    }
  });

  it('未知码不装懂：给「变化」而不是猜一个具体动作', () => {
    expect(statusLabelOf('XY')).toEqual({ label: '变化', tone: 'other' });
    expect(statusLabelOf('  ')).toEqual({ label: '无变化', tone: 'other' });
  });
});

describe('statusRowsOf / statusHeadline：面板头与行', () => {
  const repo = (over: Partial<GitStatusFact> = {}): GitStatusFact => ({
    is_repo: true,
    root: 'D:\\work',
    branch: 'dev',
    changes: [],
    ...over,
  });

  it('行带原样 badge（空白码换成 ·）与标签', () => {
    const rows = statusRowsOf(repo({ changes: [{ code: 'M ', path: 'a.erb' }, { code: '??', path: 'b.erb' }] }));
    expect(rows.map((r) => r.badge)).toEqual(['M', '??']);
    expect(rows.map((r) => r.label)).toEqual(['修改', '未跟踪']);
  });

  it('不是仓库 / 干净 / 有改动 三种头', () => {
    expect(statusHeadline({ is_repo: false, root: 'D:\\x', branch: '', changes: [] })).toContain('不是 Git 仓库');
    expect(statusHeadline(repo())).toBe('分支 dev · 工作区干净');
    expect(statusHeadline(repo({ changes: [{ code: 'M ', path: 'a' }, { code: '??', path: 'b' }] }))).toBe(
      '分支 dev · 2 处改动',
    );
  });

  it('detached HEAD 说「游离头」，不把 HEAD 当分支名', () => {
    expect(statusHeadline(repo({ branch: 'HEAD' }))).toBe('分支 游离头 · 工作区干净');
    expect(statusHeadline(repo({ branch: '' }))).toContain('游离头');
  });
});

describe('diffLines：逐行分类与截断', () => {
  const text = [
    'diff --git a/a.erb b/a.erb',
    'index 111..222 100644',
    '--- a/a.erb',
    '+++ b/a.erb',
    '@@ -1,3 +1,3 @@',
    ' 上下文',
    '-旧行',
    '+新行',
  ].join('\n');

  it('meta 行不涂增删色，+ / - 各归各档', () => {
    const { lines, truncated } = diffLines(text);
    expect(truncated).toBe(0);
    expect(lines.map((l) => l.kind)).toEqual(['meta', 'meta', 'meta', 'meta', 'meta', 'context', 'del', 'add']);
  });

  it('空 diff / 纯空白 ⇒ 零行（面板给空态文案，不摆空 pre）', () => {
    expect(diffLines('')).toEqual({ lines: [], truncated: 0 });
    expect(diffLines('  \n').lines).toEqual([]);
  });

  it('超上限截断并报剩余行数（不静默吞）', () => {
    const many = Array.from({ length: 10 }, (_, i) => `+${i}`).join('\n');
    const got = diffLines(many, 4);
    expect(got.lines).toHaveLength(4);
    expect(got.truncated).toBe(6);
  });
});

describe('emptyDiffHint：未跟踪文件没有 diff 是事实，不是失败', () => {
  it('未跟踪给一句"add 之后才有"，其余给通用一句', () => {
    expect(emptyDiffHint('??')).toContain('git add');
    expect(emptyDiffHint('M ')).toBe('这个文件没有可显示的差异。');
    expect(emptyDiffHint(null)).toBe('这个文件没有可显示的差异。');
  });
});
