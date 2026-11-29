/**
 * 提取到新函数（ERBDIAG-REFAC 卡 ①）——纯文本重构计划器，零 IO / 零 Monaco / 零诊断。
 *
 * ## 它做什么
 *
 * 作者在 ERB 文件里选中若干行 → 本模块算出一份**只读预览计划**：
 * 1. 把原位置的选中行替换成对新函数的调用（`CALL NEW_FUNC, 实参…`）；
 * 2. 在文件末尾追加一枚 `@NEW_FUNC(形参…)` 函数体，原样包住选中语句；
 * 3. 形参最小化：只有「穿过选区边界、读自外函数形参」的名字升格成形参；
 *    选区内部赋值的名字留在新函数里当局部；文件级 `#DIM` 全局变量直引不升格。
 *
 * ## 硬红线（与卡面逐字对应，测试钉死）
 *
 * - **可逆**：计划只产出两份闭包行级改写（选区替换 + 文末追加），选区外原始行逐字不动；
 *   宿主把多段改写合并进同一次 `executeEdits`（一个撤销步），单次 Ctrl+Z 回原状。
 * - **预览 = 落地**：`applyExtractPlan(text, plan)` 与 `plan.preview` byte 级相等；
 *   预览串就是落地后整份文件的文本，没有第二套生成逻辑。
 * - **只读预览先行**：`planExtractFunction` 是纯函数，不写盘、不改文本、不发事件；
 *   计划里不带任何诊断码 / 严重度——它是编辑动作，不是诊断。
 *
 * ## fail-open 拒绝清单（搬不动就整条拒绝，不留半成品改写）
 *
 * | reason | 触发情形 |
 * | --- | --- |
 * | `empty-selection` | 选区缺行号 / 起点 > 终点 / 行号越界 |
 * | `all-comments-or-blank` | 选中行全是注释或空行，没有可提取语句 |
 * | `outside-function` | 选区落在函数区之外（顶层事件块等） |
 * | `crosses-function-boundary` | 起点与终点分属两个不同函数 |
 * | `contains-function-definition` | 选中行里含 `@NAME` 函数声明 |
 * | `contains-dim-declaration` | 选中行里含 `#DIM` 族声明（作用域绑定，不许随选区搬） |
 * | `contains-label-definition` | 选中行里含 `$LABEL` 标签定义（标签函数局部） |
 * | `contains-jump` | 选中行含跳标签语句（`GOTO` / `JUMP` / `TRYGOTO` / `TRYJUMP` 族） |
 * | `contains-control-transfer` | 选中行含函数内转移语句（`RETURN` / `BREAK` / `CONTINUE` / `RESTART` / `THROW`） |
 * | `unclosed-block` | 选中块未在选区内闭合（开块 > 闭块，或出现孤儿闭合） |
 * | `unresolved-free-variable` | 读到既非形参 / 全局 `#DIM` / 引擎保留名、又不在选区内赋值的未知变量；或读到同函数局部 `#DIM`（声明留在旧函数，搬出会变作用域） |
 * | `name-conflict` | 候选新函数名与本文件既有函数名全部冲突（`EXTRACT_FUNC` 及后缀位占满） |
 *
 * ## 故意没做的口子（v1 保守口径，见回执）
 *
 * - 形参按值传递语义不校验：新函数内对形参的回写不会传回旧函数（引擎按值传参），
 *   写穿形参的情形 v1 不识别、不拦，作者需自行确认；
 * - `[SKIPSTART]` / `[SKIPEND]` 预处理区间内的选区不做专门判定；
 * - 多维数组 / 成员表达式的左值只认首段基名；
 * - 新函数固定追加在文件末尾，不做「函数区末尾就近归位」。
 */

import type { EditorTextEdit } from '@kojo/plugin-api';
import {
  ERB_ENGINE_RESERVED_IDENTIFIERS,
  ERB_ENGINE_STRING_IDENTIFIERS,
} from '@kojo/plugin-api';
import { splitEolLines } from '@kojo/plugin-api/eol';
import {
  controlFlowToken,
  erbCodeBodyOf,
  forEachDimNameRun,
  isErbCommentLine,
  parseDimDeclaration,
  parseFunctionDefinition,
  parseLabelDefinition,
  parseErbText,
} from './scanner';
import { codeViewOf } from './references';
import { isInstructionName } from './instructions';

/** 选区（1 基，含两端行号） */
export interface ExtractSelection {
  readonly startLine: number;
  readonly endLine: number;
}

export type ExtractRejectReason =
  | 'empty-selection'
  | 'all-comments-or-blank'
  | 'outside-function'
  | 'crosses-function-boundary'
  | 'contains-function-definition'
  | 'contains-dim-declaration'
  | 'contains-label-definition'
  | 'contains-jump'
  | 'contains-control-transfer'
  | 'unclosed-block'
  | 'unresolved-free-variable'
  | 'name-conflict';

export interface ExtractRejection {
  readonly ok: false;
  readonly reason: ExtractRejectReason;
  readonly message: string;
}

export interface ExtractPlan {
  readonly ok: true;
  /** 落地后整份文件的文本（与 `applyExtractPlan` 结果 byte 级相等） */
  readonly preview: string;
  /** 行级改写（宿主一次 `executeEdits` 落地，单撤销步） */
  readonly edits: readonly EditorTextEdit[];
  /** 新函数名（不含 `@`） */
  readonly functionName: string;
  /** 形参（按选区首次出现顺序） */
  readonly params: readonly string[];
  /** 💡 菜单标题 */
  readonly title: string;
}

export type ExtractResult = ExtractPlan | ExtractRejection;

/** 跳标签语句族（目标是函数局部标签，随选区搬走会断跳转） */
const JUMP_KEYWORDS = new Set([
  'GOTO',
  'JUMP',
  'TRYGOTO',
  'TRYJUMP',
  'TRYGOTOFORM',
  'TRYJUMPFORM',
  'TRYGOTOSTR',
  'TRYJUMPSTR',
]);

/** 函数内转移语句（搬出后退出的是新函数，不是旧函数，语义改变） */
const TRANSFER_KEYWORDS = new Set([
  'RETURN',
  'RETURNF',
  'BREAK',
  'CONTINUE',
  'RESTART',
  'THROW',
]);

/** 按名带实参的调用面：首枚名字记号是被调函数名，不当变量提及 */
const CALL_KEYWORDS = new Set(['CALL', 'TRYCALL', 'TRYCCALL']);

const BASE_FUNCTION_NAME = 'EXTRACT_FUNC';
const NAME_COLLISION_LIMIT = 20;

const RESERVED = new Set(
  [...ERB_ENGINE_RESERVED_IDENTIFIERS, ...ERB_ENGINE_STRING_IDENTIFIERS].map((s) => s.toUpperCase()),
);

function reject(reason: ExtractRejectReason, message: string): ExtractRejection {
  return { ok: false, reason, message };
}

/** 行首关键字（大写归一；非字母开头返回空串） */
function leadingKeyword(body: string): string {
  const m = /^([A-Za-z_]+)/.exec(body.trimStart());
  return m ? m[1]!.toUpperCase() : '';
}

/**
 * 赋值左值基名：找第一枚「不是比较运算符」的 `=`，取其左侧首枚名字记号。
 * 比较形态 `==` / `<=` / `>=` / `!=` / `<>` 不算赋值。
 */
function assignmentBaseName(view: string): string {
  for (let i = 0; i < view.length; i += 1) {
    if (view[i] !== '=') continue;
    const prev = view[i - 1] ?? '';
    const next = view[i + 1] ?? '';
    if (prev === '=' || prev === '<' || prev === '>' || prev === '!') continue;
    if (next === '=') continue;
    const left = view.slice(0, i);
    let base = '';
    forEachDimNameRun(left, (s, e) => {
      if (base === '') base = left.slice(s, e);
    });
    return base.toUpperCase();
  }
  return '';
}

/** 剥掉名字记号前导的 `@` / `$`（扫描尺把这两枚也当名字码元） */
function normalizeRunName(raw: string): string {
  const stripped = raw.replace(/^[@$]+/, '');
  return stripped.toUpperCase();
}

/**
 * 算提取计划。纯函数：不读 IO、不发事件、不改入参文本。
 * 不满足提取条件时返回 `ok: false`，不带任何改写对象。
 */
export function planExtractFunction(text: string, selection: ExtractSelection): ExtractResult {
  const lines = splitEolLines(text);
  const { startLine, endLine } = selection;

  // ① 选区合法性
  if (
    !Number.isInteger(startLine) ||
    !Number.isInteger(endLine) ||
    startLine < 1 ||
    endLine < 1 ||
    startLine > endLine ||
    endLine > lines.length
  ) {
    return reject('empty-selection', '选区为空或行号越界，无法提取');
  }

  const selected = lines.slice(startLine - 1, endLine);

  // ② 全注释 / 空行
  const hasCode = selected.some((raw) => {
    const trimmed = raw.trim();
    return trimmed.length > 0 && !isErbCommentLine(trimmed);
  });
  if (!hasCode) return reject('all-comments-or-blank', '选区全是注释或空行，没有可提取的语句');

  const file = parseErbText(text);
  const fnAt = (line: number) => file.functions.find((fn) => fn.startLine <= line && line <= fn.endLine);
  const startFn = fnAt(startLine);
  const endFn = fnAt(endLine);

  // ③ 函数边界（先于逐行声明扫描：跨函数是更外层的结构事实）
  if (!startFn || !endFn) return reject('outside-function', '选区落在函数区之外，顶层语句不提取');
  if (startFn !== endFn) return reject('crosses-function-boundary', '选区跨了两个函数边界，无法整体提取');
  const fn = startFn;

  // ④ 函数声明行：选中行里含 `@NAME` 直接拒绝（含把本函数头一行也圈进来的选区）
  for (let i = startLine; i <= endLine; i += 1) {
    const trimmed = (lines[i - 1] ?? '').trim();
    if (trimmed.length === 0 || isErbCommentLine(trimmed)) continue;
    if (parseFunctionDefinition(trimmed)) {
      return reject('contains-function-definition', '选中行里含函数声明，不能随选区搬进新函数');
    }
  }

  const paramNames = new Set(fn.params.map((p) => p.name.toUpperCase()));
  const localDims = new Set(
    file.dims.filter((d) => d.line >= fn.startLine && d.line <= fn.endLine).map((d) => d.name.toUpperCase()),
  );
  const globalDims = new Set(
    file.dims.filter((d) => !(d.line >= fn.startLine && d.line <= fn.endLine)).map((d) => d.name.toUpperCase()),
  );
  const existingFns = new Set(file.functions.map((f) => f.normalizedName));

  // 第一遍：收集选区内被赋值的基名（选区内部赋值 ⇒ 新函数局部，不升格形参）
  const assigned = new Set<string>();
  for (let i = startLine; i <= endLine; i += 1) {
    const raw = lines[i - 1] ?? '';
    if (isErbCommentLine(raw.trim())) continue;
    const base = assignmentBaseName(codeViewOf(raw));
    if (base) assigned.add(base);
  }

  // ⑤ 结构 / 控制流一遍：声明、标签、跳转、转移、块配平（先于自由变量判定）
  let depth = 0;
  for (let i = startLine; i <= endLine; i += 1) {
    const raw = lines[i - 1] ?? '';
    const trimmed = raw.trim();
    if (trimmed.length === 0 || isErbCommentLine(trimmed)) continue;

    const body = erbCodeBodyOf(trimmed);

    if (parseDimDeclaration(trimmed)) {
      return reject('contains-dim-declaration', '选中行里含 #DIM 声明，作用域绑定不随选区搬移');
    }
    if (trimmed.startsWith('$') && parseLabelDefinition(trimmed)) {
      return reject('contains-label-definition', '选中行里含标签定义，标签是函数局部作用域');
    }

    const keyword = leadingKeyword(body);
    if (JUMP_KEYWORDS.has(keyword)) {
      return reject('contains-jump', `选中行含跳标签语句 ${keyword}，搬出后标签目标会失效`);
    }
    if (TRANSFER_KEYWORDS.has(keyword)) {
      return reject('contains-control-transfer', `选中行含转移语句 ${keyword}，搬出后退出的将是新函数`);
    }

    const cf = controlFlowToken(body);
    if (cf) {
      if (cf.role === 'open') depth += 1;
      else if (cf.role === 'close') {
        depth -= 1;
        if (depth < 0) return reject('unclosed-block', '选中块出现未配对的闭合语句，块结构不完整');
      }
    }
  }

  if (depth !== 0) return reject('unclosed-block', '选中块未在选区内闭合，整体搬出会留下悬空块');

  // ⑥ 自由变量一遍（代码视野：串 / 注释已刷白）
  const params: string[] = [];
  const paramSeen = new Set<string>();

  for (let i = startLine; i <= endLine; i += 1) {
    const raw = lines[i - 1] ?? '';
    const trimmed = raw.trim();
    if (trimmed.length === 0 || isErbCommentLine(trimmed)) continue;

    const body = erbCodeBodyOf(trimmed);
    const keyword = leadingKeyword(body);
    const view = codeViewOf(raw);
    let runIndex = 0;
    let unresolved = '';
    let unresolvedIsLocalDim = false;

    forEachDimNameRun(view, (s, e) => {
      if (unresolved) return;
      if (s > 0 && view[s - 1] === ':') return; // 成员名（`ARR:1` 的 `1` / `CFLAG:ALPHA` 的 `ALPHA`）
      const upper = normalizeRunName(view.slice(s, e));
      if (upper === '') return;
      if (/^[0-9]+(?:\.[0-9]+)?$/.test(upper)) return; // 数值字面量
      // 行首指令词（PRINT / IF / CALL …）是语句动词，不是变量
      if (upper === keyword && isInstructionName(upper)) return;
      if (CALL_KEYWORDS.has(keyword) && runIndex === 0) {
        runIndex += 1;
        return; // 被调函数名，不是变量
      }
      runIndex += 1;

      if (assigned.has(upper)) return; // 选区内赋值 ⇒ 新函数局部
      if (paramNames.has(upper)) {
        if (!paramSeen.has(upper)) {
          paramSeen.add(upper);
          params.push(upper);
        }
        return;
      }
      if (globalDims.has(upper)) return; // 文件级全局，新函数里直引
      if (localDims.has(upper)) {
        unresolved = upper;
        unresolvedIsLocalDim = true;
        return;
      }
      if (RESERVED.has(upper)) return; // 引擎保留名（内建 / ARG / ARGS / LOCAL 族）
      unresolved = upper;
    });

    if (unresolved) {
      return reject(
        'unresolved-free-variable',
        unresolvedIsLocalDim
          ? `变量 ${unresolved} 是同函数局部 #DIM，声明留在旧函数；搬出选区会改变它的作用域，保守拒绝`
          : `变量 ${unresolved} 的声明来源无法确定（既非形参 / 全局 #DIM / 引擎保留名，也不在选区内赋值），保守拒绝`,
      );
    }
  }

  // ⑦ 候选函数名（撞名依次加后缀；全占满才拒绝）
  let functionName = '';
  for (let i = 0; i <= NAME_COLLISION_LIMIT; i += 1) {
    const candidate = i === 0 ? BASE_FUNCTION_NAME : `${BASE_FUNCTION_NAME}_${i}`;
    if (!existingFns.has(candidate)) {
      functionName = candidate;
      break;
    }
  }
  if (!functionName) {
    return reject('name-conflict', `候选新函数名与本文件既有函数全部冲突（${BASE_FUNCTION_NAME} 及后缀位占满）`);
  }

  // ⑧ 组装闭包改写
  const firstRaw = selected[0] ?? '';
  const indent = /^[ \t　]*/.exec(firstRaw)?.[0] ?? '';
  const callLine = params.length > 0 ? `CALL ${functionName}, ${params.join(', ')}` : `CALL ${functionName}`;
  const header = params.length > 0 ? `@${functionName}(${params.join(', ')})` : `@${functionName}`;
  const bodyText = selected.join('\n');

  // 宿主落地与预览两套夹取规则都把越界行号夹回末行，**不支持「末行之后的空区间插入」**：
  // 文末追加只能落成一枚保留末行原样的末行替换；选区直达文末时，新函数体并入调用行
  // 同一枚改写（两枚区间会在末行重叠，降序替换会吃掉刚追加的函数体）。
  let edits: readonly EditorTextEdit[];
  if (endLine >= lines.length) {
    const tail = lines.length > 0 ? `\n\n${header}\n${bodyText}` : `${header}\n${bodyText}`;
    edits = [{ fromLine: startLine, toLine: endLine, newText: indent + callLine + tail }];
  } else {
    const lastRaw = lines[lines.length - 1] ?? '';
    edits = [
      { fromLine: startLine, toLine: endLine, newText: indent + callLine },
      { fromLine: lines.length, toLine: lines.length, newText: `${lastRaw}\n\n${header}\n${bodyText}` },
    ];
  }

  const preview = applyEditsToLines(lines, edits);

  return {
    ok: true,
    preview,
    edits,
    functionName,
    params,
    title: `提取到新函数 @${functionName}`,
  };
}

/** 把行级改写落到一份行数组上（降序应用，避免行号位移），返回 LF 拼接文本 */
function applyEditsToLines(lines: readonly string[], edits: readonly EditorTextEdit[]): string {
  const out = [...lines];
  const sorted = [...edits].sort((a, b) => b.fromLine - a.fromLine);
  for (const edit of sorted) {
    const replacement = splitEolLines(edit.newText);
    if (edit.fromLine > out.length) {
      out.push(...replacement);
      continue;
    }
    const from = Math.max(1, edit.fromLine);
    const to = Math.min(Math.max(from, edit.toLine), out.length);
    out.splice(from - 1, to - from + 1, ...replacement);
  }
  return out.join('\n');
}

/**
 * 落地通道：把计划里的改写真正应用到原文上。
 * 与 `planExtractFunction` 产出的 `preview` 共用同一份改写、同一套落盘算法 ⇒ byte 级相等。
 */
export function applyExtractPlan(text: string, plan: ExtractPlan): string {
  return applyEditsToLines(splitEolLines(text), plan.edits);
}
