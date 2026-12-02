/**
 * 冲突块模型（EDW-POLISH · Merge Editor 面）。
 *
 * 纯函数、不碰 Monaco：解析 Git / 合并工具写进正文的那套标记，并把「逐块接受」折成
 * **一次整文替换**（调用方拿新文本走既有的 `executeEdits` / 保存链路，撤销仍是一步）。
 *
 * 标记形态（Git 缺省，diff3 风格多一段 base）：
 * ```
 * <<<<<<< HEAD
 * 当前分支那几行
 * =======
 * 传入分支那几行
 * >>>>>>> feature/x
 * ```
 * - 段名可以缺省（`<<<<<<<` 后只有空格或什么都没有也算）。
 * - `|||||||` 是 diff3 的 base 段：**认得、保留、但不参与抉择**（三选一仍是 ours /
 *   theirs / both），只是让"两边的原文"在面板里可对照。
 *
 * 判据取舍：
 * - **坏块整份拒**（`ok:false` + 行号）：一块没闭合时逐块接受会让行号漂移，宁可让用户
 *   先修标记。宁可拒，不做"尽力猜"。
 * - 嵌套 `<<<<<<<` 视为坏块：真冲突不该嵌套，嵌套一定是标记写坏了。
 * - 行尾一律按 `\n` 切开再拼回：CRLF 的 `\r` 留在行文本里原样带走，不改写文件行尾风格。
 */

export type ConflictChoice = 'ours' | 'theirs' | 'both';

export type ConflictProblem =
  | 'unterminated' // 有 `<<<<<<<` 没有配对的 `=======` 或 `>>>>>>>`
  | 'missing-separator' // 有起止没有 `=======`
  | 'nested-start' // 块里又出现 `<<<<<<<`
  | 'stray-separator' // 块外出现 `=======` / `>>>>>>>`
  | 'stray-base'; // 块外出现 `|||||||`

export interface ConflictBlock {
  /** 0 起序号（面板编号从 1 显示） */
  readonly index: number;
  /** 1 起的标记行号：`<<<<<<<` */
  readonly startLine: number;
  /** 1 起的标记行号：`>>>>>>>` */
  readonly endLine: number;
  /** 段名原文（`HEAD` / `feature/x` …，可能为空串） */
  readonly oursLabel: string;
  readonly theirsLabel: string;
  readonly baseLabel: string | null;
  /** 各段正文（不含标记行、不含行尾 `\n`） */
  readonly ours: readonly string[];
  readonly theirs: readonly string[];
  readonly base: readonly string[] | null;
}

export type ConflictParse =
  | { readonly ok: true; readonly blocks: readonly ConflictBlock[] }
  | { readonly ok: false; readonly problem: ConflictProblem; readonly line: number };

const MARK_START = '<<<<<<<';
const MARK_SEP = '=======';
const MARK_BASE = '|||||||';
const MARK_END = '>>>>>>>';

/** 标记行判定：`<<<<<<< HEAD` 与 `<<<<<<<` 都算；正文里缩进的同类行不算（Git 顶格写） */
function markerOf(line: string): string | null {
  for (const mark of [MARK_START, MARK_SEP, MARK_BASE, MARK_END]) {
    if (line === mark) return mark;
    if (line.startsWith(`${mark} `)) return mark;
    if (line.startsWith(`${mark}\t`)) return mark;
  }
  return null;
}

function labelOf(line: string, mark: string): string {
  return line.slice(mark.length).trim();
}

export function parseConflicts(text: string): ConflictParse {
  const lines = text.split('\n');
  const blocks: ConflictBlock[] = [];
  let i = 0;
  while (i < lines.length) {
    const line = lines[i]!;
    const mark = markerOf(line);
    if (mark === null) {
      i += 1;
      continue;
    }
    if (mark === MARK_SEP || mark === MARK_END || mark === MARK_BASE) {
      return {
        ok: false,
        problem: mark === MARK_BASE ? 'stray-base' : 'stray-separator',
        line: i + 1,
      };
    }
    const startLine = i + 1;
    const oursLabel = labelOf(line, MARK_START);
    i += 1;
    const ours: string[] = [];
    let base: string[] | null = null;
    let baseLabel: string | null = null;
    let theirs: string[] | null = null;
    let theirsLabel = '';
    let closed = false;
    while (i < lines.length) {
      const cur = lines[i]!;
      const m = markerOf(cur);
      if (m === MARK_START) return { ok: false, problem: 'nested-start', line: i + 1 };
      if (m === MARK_SEP) {
        if (theirs !== null) return { ok: false, problem: 'stray-separator', line: i + 1 };
        theirs = [];
        i += 1;
        continue;
      }
      if (m === MARK_BASE) {
        if (theirs !== null || base !== null) {
          return { ok: false, problem: 'stray-base', line: i + 1 };
        }
        base = [];
        baseLabel = labelOf(cur, MARK_BASE);
        i += 1;
        continue;
      }
      if (m === MARK_END) {
        if (theirs === null) return { ok: false, problem: 'missing-separator', line: startLine };
        theirsLabel = labelOf(cur, MARK_END);
        blocks.push({
          index: blocks.length,
          startLine,
          endLine: i + 1,
          oursLabel,
          theirsLabel,
          baseLabel,
          ours,
          theirs,
          base,
        });
        i += 1;
        closed = true;
        break;
      }
      if (theirs !== null) theirs.push(cur);
      else if (base !== null) base.push(cur);
      else ours.push(cur);
      i += 1;
    }
    if (!closed) {
      return { ok: false, problem: 'unterminated', line: startLine };
    }
  }
  return { ok: true, blocks };
}

/** 一段的落选形态：`both` = 当前在上、传入在下（与 Git 的默认顺序一致） */
function chosenLines(block: ConflictBlock, choice: ConflictChoice): readonly string[] {
  switch (choice) {
    case 'ours':
      return block.ours;
    case 'theirs':
      return block.theirs;
    case 'both':
      return [...block.ours, ...block.theirs];
  }
}

/**
 * 逐块接受：把 `block` 那段标记整体换成选中的正文，其余行原样。
 *
 * `block` 必须来自同一份 `text` 的解析结果（行号对得上）——调用方别跨版本复用块。
 */
export function applyConflictChoice(
  text: string,
  block: ConflictBlock,
  choice: ConflictChoice,
): string {
  const lines = text.split('\n');
  if (block.startLine < 1 || block.endLine > lines.length) return text;
  const before = lines.slice(0, block.startLine - 1);
  const after = lines.slice(block.endLine);
  return [...before, ...chosenLines(block, choice), ...after].join('\n');
}

/**
 * 全部同一抉择（面板的「全部采用当前 / 传入」）。**倒序**替换：前面的块不会让后面的
 * 行号漂移。
 */
export function applyConflictChoiceAll(
  text: string,
  blocks: readonly ConflictBlock[],
  choice: ConflictChoice,
): string {
  let out = text;
  for (const block of [...blocks].sort((a, b) => b.startLine - a.startLine)) {
    out = applyConflictChoice(out, block, choice);
  }
  return out;
}

/** 面板标题一句话：`3 处冲突` / `没有冲突` / `第 7 行：块没闭合` */
export function conflictsHeadline(parse: ConflictParse): string {
  if (!parse.ok) return `第 ${parse.line} 行：${problemText(parse.problem)}`;
  if (parse.blocks.length === 0) return '没有冲突';
  return `${parse.blocks.length} 处冲突`;
}

export function problemText(problem: ConflictProblem): string {
  switch (problem) {
    case 'unterminated':
      return '这个冲突块没有闭合（缺 ======= 或 >>>>>>>）';
    case 'missing-separator':
      return '这个冲突块缺 ======= 分隔行';
    case 'nested-start':
      return '冲突块里又出现 <<<<<<<（嵌套冲突）';
    case 'stray-separator':
      return '块外出现了 ======= / >>>>>>> 标记';
    case 'stray-base':
      return '块外出现了 ||||||| 标记（diff3 base 段）';
  }
}

/** 段名展示：空串走「当前 / 传入」，免得面板里出现两枚空标题 */
export function blockTitle(block: ConflictBlock): string {
  const ours = block.oursLabel === '' ? '当前' : block.oursLabel;
  const theirs = block.theirsLabel === '' ? '传入' : block.theirsLabel;
  return `第 ${block.index + 1} 处 · ${ours} ↔ ${theirs}`;
}

/** 段名 → 面板按钮文案（`采用 HEAD` / `采用 feature/x`） */
export function choiceLabel(block: ConflictBlock, choice: ConflictChoice): string {
  switch (choice) {
    case 'ours':
      return `采用 ${block.oursLabel === '' ? '当前' : block.oursLabel}`;
    case 'theirs':
      return `采用 ${block.theirsLabel === '' ? '传入' : block.theirsLabel}`;
    case 'both':
      return '保留两边';
  }
}
