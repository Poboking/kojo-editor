/**
 * Git 面板的判据层（EDW-OS-GIT 收尾，2026-12-01 组长批）。
 *
 * 只做**显示口径**：porcelain 状态码 → 一行人话 + 色调；diff 文本 → 逐行带类别的行表。
 * 零 React、零 IPC——`GitPanel.tsx` 只负责把这里算出来的东西摆上屏，命令面在
 * `src-tauri/src/git_ops.rs`（只读 status / diff；clone 走写域法定通道）。
 *
 * 为什么状态码映射要单列：`git status --porcelain` 的 `XY` 两列（索引 / 工作区）在
 * 重命名、复制、冲突时并不是"读起来顺手"的两位；面板只说三件事——**改了什么、
 * 在索引里还是工作区、要不要紧张**（冲突才紧张）。判据不散在 JSX 里，才能单测。
 */

/** Rust `GitChange` 的同形（只读事实；`path` 是相对会话根的路径） */
export interface GitChangeFact {
  readonly code: string;
  readonly path: string;
}

/** Rust `GitStatus` 的同形 */
export interface GitStatusFact {
  readonly is_repo: boolean;
  readonly root: string;
  readonly branch: string;
  readonly changes: readonly GitChangeFact[];
}

export type GitTone = 'add' | 'mod' | 'del' | 'untracked' | 'conflict' | 'other';

export interface GitChangeRow {
  readonly code: string;
  readonly path: string;
  /** 一行人话（例：「修改」/「新增」/「冲突」/「未跟踪」） */
  readonly label: string;
  readonly tone: GitTone;
  /** 面板行尾的状态码原样（作者对照 git 输出时用） */
  readonly badge: string;
}

/**
 * `XY` 状态码 → 人话 + 色调。
 *
 * 判据顺序：冲突（`U` 任一侧 / `AA` / `DD`）＞ 重命名/复制（`R`/`C`）＞ 删除（`D`）
 * ＞ 新增（`A`）＞ 修改（`M`）＞ 未跟踪（`??`）＞ 其它原样。索引列与工作区列只要有一侧
 * 命中就按该档说——作者要的是"这个文件怎么了"，不是"两列各自怎么了"。
 */
export function statusLabelOf(code: string): { label: string; tone: GitTone } {
  const xy = code.length >= 2 ? code.slice(0, 2) : `${code} `;
  const [x = ' ', y = ' '] = [xy[0] ?? ' ', xy[1] ?? ' '];
  if (xy === '??') return { label: '未跟踪', tone: 'untracked' };
  if (xy === '!!') return { label: '忽略', tone: 'other' };
  const both = `${x}${y}`;
  if (both.includes('U') || both === 'AA' || both === 'DD') return { label: '冲突', tone: 'conflict' };
  if (both.includes('R')) return { label: '重命名', tone: 'mod' };
  if (both.includes('C')) return { label: '复制', tone: 'add' };
  if (both.includes('D')) return { label: '删除', tone: 'del' };
  if (both.includes('A')) return { label: '新增', tone: 'add' };
  if (both.includes('M')) return { label: '修改', tone: 'mod' };
  if (x === ' ' && y === ' ') return { label: '无变化', tone: 'other' };
  return { label: '变化', tone: 'other' };
}

export function statusRowsOf(status: GitStatusFact): GitChangeRow[] {
  return status.changes.map((c) => {
    const { label, tone } = statusLabelOf(c.code);
    const badge = c.code.trim();
    return { code: c.code, path: c.path, label, tone, badge: badge === '' ? '·' : badge };
  });
}

/** 面板头的一句话（分支 + 改动数；不是仓库时明说）。 */
export function statusHeadline(status: GitStatusFact): string {
  if (!status.is_repo) return '这个文件夹不是 Git 仓库（clone 或 git init 之后这里才有内容）。';
  const branch = status.branch === '' || status.branch === 'HEAD' ? '游离头' : status.branch;
  const n = status.changes.length;
  return n === 0 ? `分支 ${branch} · 工作区干净` : `分支 ${branch} · ${n} 处改动`;
}

export type DiffLineKind = 'add' | 'del' | 'meta' | 'context';

export interface DiffLine {
  readonly kind: DiffLineKind;
  readonly text: string;
}

/** 上屏行数上限：超过就截断并附一句（不静默吞掉后半篇）。 */
export const DIFF_MAX_LINES = 4000;

/**
 * diff 文本 → 逐行表（纯函数）：
 * - `+++` / `---` / `@@` / `diff --git` / `index ` 开头 = `meta`（不涂增删色）；
 * - `+` = 增、`-` = 删，其余 = 上下文；
 * - 超 `DIFF_MAX_LINES` 行截断，末行附「还有 N 行」。
 */
export function diffLines(text: string, maxLines = DIFF_MAX_LINES): { lines: DiffLine[]; truncated: number } {
  if (text.trim() === '') return { lines: [], truncated: 0 };
  const all = text.split('\n');
  // 末行若是空串（文本以 \n 结尾），不占一行显示
  if (all.length > 0 && all[all.length - 1] === '') all.pop();
  const kept = all.slice(0, maxLines);
  const lines: DiffLine[] = kept.map((raw) => {
    if (
      raw.startsWith('+++') ||
      raw.startsWith('---') ||
      raw.startsWith('@@') ||
      raw.startsWith('diff --git') ||
      raw.startsWith('index ') ||
      raw.startsWith('new file') ||
      raw.startsWith('deleted file') ||
      raw.startsWith('similarity index') ||
      raw.startsWith('rename ')
    ) {
      return { kind: 'meta', text: raw };
    }
    if (raw.startsWith('+')) return { kind: 'add', text: raw };
    if (raw.startsWith('-')) return { kind: 'del', text: raw };
    return { kind: 'context', text: raw };
  });
  return { lines, truncated: Math.max(0, all.length - kept.length) };
}

/** 空 diff 的人话（未跟踪文件没有 diff 是 git 的事实，不是失败）。 */
export function emptyDiffHint(code: string | null): string {
  if (code !== null && statusLabelOf(code).tone === 'untracked') {
    return '未跟踪的文件还没有 diff（先 git add 之后这里才会有内容）。';
  }
  return '这个文件没有可显示的差异。';
}
