/**
 * ERB 文本域诊断（ERBDIAG-FMT 车道 · U4）：跳转系语句的 `$标签` 目标存在性检查。
 *
 * ## 对账口径
 *
 * **两个命名空间，不许混判**（引擎分流见 `FunctionIdentifier.cs` / erbcc 编译器
 * `STATIC_LABEL_CODES` / 静态函数名支）：
 * - **标签命名空间**（本腿判据）：`GOTO` / `TRYGOTO` / `TRYCGOTO`，目标是当前函数内的
 *   `$标签`；动态档 `GOTOFORM` / `TRYGOTOFORM` / `TRYCGOTOFORM` 目标是表达式，裸名守卫
 *   本来就放行不了，不另列。
 * - **函数命名空间**：`JUMP` / `TRYJUMP` / `TRYCJUMP` 及其 FORM 变体，目标是 `@函数`
 *   （`CALL` 路径尾跳，bit30 jumpInto）——归调用腿判名，本腿见到这类语句直接放行，不报。
 *
 * 行首关键字之后第一个裸标识符记号是标签目标；在**当前函数**的标签集里查不到同名
 * （大小写不敏感）⇒ 报 `ERB_LABEL_TARGET_MISSING`。
 *
 * 名字尺与定义侧同一份：非空白、非 `;`（`completion.ts` 的 `LABEL_NAME_CHAR_RE`，与
 * `parseLabelDefinition` 正向对齐）。标签名可合法含全角 `＿` / `「」` / `！` 等标点；
 * 不借用色 / 改名那条 `MODEL_TOKEN_CLASS` 记号尺——它在 `＿` 处下刀，两侧尺子不一致会把
 * 全名截成前缀假红。匹配仍是**精确名**（大小写不敏感），没有"相似标签就放行"的兜底。
 *
 * 标签是**函数局部作用域**（引擎口径：`CurrentCalled.CallLabel` 按当前被调函数的定义实例
 * 查标签表，同名标签跨函数 / 跨文件永不互串）：集归属由解析器事实（`ErbFile.functions`
 * 行区间 ∩ `ErbLabel.functionStartLine`）判定，与补全 facts 的 `labelNames` 同一口径；
 * 别函数 / 别文件的同名标签不算命中。
 *
 * ## 影子先行
 *
 * 每条产出 `shadow: true`：能算、进返回值、测试 / MCP 可读，宿主不画波浪线；治理落地后
 * 统一翻闸，不许为「先上屏」绕过治理。
 *
 * ## 全静态 fail-open（不可证即整条不报；下列每一类都列出）
 *
 * 1. **无标签集**：`file`（索引里本文件解析结果）与快照覆盖位 `labelNames` 都没给 ⇒ 整条腿
 *    不出声。缺数据 ≠ 目标不存在（硬红线，比多报几条重要）；
 * 2. **标签事实缺席**：`file.labels` 字段缺省（旧快照 / 解析没收集到标签）⇒ 不当空集报；
 * 3. **函数体外**：该行不在任何函数行区间内，标签作用域边界不可证 ⇒ 该行不报；
 * 4. **动态 / 拼接目标**：括号 `(X)`、花括号 `{X}`、引号串、成员访问 `FLAG:X`、调用 `FOO()`、
 *    纯数字（行号目标）、`%X%` / `@X` 等表达式形状，以及目标第一位就是 `@` / `%` / 引号 /
 *    括号记号的形态一律不猜；
 * 5. **非标签命名空间语句**：`JUMP` / `TRYJUMP` / `TRYCJUMP` 系打 `@函数`，`CALL` 系、
 *    PRINT 系等其它指令不进本判据；
 * 6. 非 ERB 方言路径、整行注释 / `#` / `$` 定义行 / `@` 定义行 / `[SKIPSTART]` 死区——由
 *    `visibleCodeLines` 先滤掉；
 * 7. **worker / 批量快照路径**：快照上下文暂未携带标签集（`options.labelNames` 缺席）⇒ 与
 *    索引缺席逐位等价 fail-open；批量扫描这一轮不出本腿结果，待快照补标签事实后再开。
 *
 * ## 标签源纪律
 *
 * 标签定义名只读解析器事实（`ErbFile.labels`）或调用方显式给的 `labelNames` 快照；本模块
 * **不另起一份**全文 `$名字` 扫描（补全回退路径 `definedLabels` 是未索引兜底，本判据不采用——
 * 兜底扫到的名字证明不了索引口径，拿来对账就是假红）。
 *
 * 纯函数：文本 + 标签事实进、诊断数组出；不读盘、不碰工程状态。
 */
import type { ErbFile, LineDecoration } from '@kojo/plugin-api';
import { isErbDialectPath } from '@kojo/plugin-api';
import { visibleCodeLines, type VisibleCodeLine } from './references';
import { LABEL_NAME_CHAR_RE } from './completion';
import { functionInFile } from './symbols';

/** 诊断码（问题面板 / 工具提示分组；稳定标识，不许带来源限定词） */
export const ERB_LABEL_TARGET_MISSING = 'ERB_LABEL_TARGET_MISSING' as const;

/** 本车道吃的东西：与 `offload.ts` fmt SLOT 块同一份扫描产物；标签事实走两条 additive 覆盖位。 */
export interface LabelTargetsDiagnosticsInput {
  readonly path: string;
  readonly text: string;
  /** 全文按 EOL 切好的行；不传则本模块就地切 */
  readonly lines?: readonly string[];
  /** 可判行；不传则本模块摊平 */
  readonly visible?: readonly VisibleCodeLine[];
  /** 索引里本文件的解析结果（活索引路径现读 `index.files.get(path)`）；缺席 = 无标签集 */
  readonly file?: ErbFile | null;
  /** 快照覆盖位：当前函数内标签名（worker 路径）；`undefined` = 没给 ⇒ fail-open */
  readonly labelNames?: readonly string[];
}

/**
 * 标签命名空间语句（大写归一比对）：`$标签` 目标。`JUMP` / `TRYJUMP` / `TRYCJUMP` 打
 * `@函数`（函数命名空间），不在本表——本腿不替调用腿判函数存在性。
 */
const LABEL_JUMP_FAMILY: ReadonlySet<string> = new Set(['GOTO', 'TRYGOTO', 'TRYCGOTO']);

/** 行首语句关键字（与 `form-placeholders.ts` 同形）。 */
const LEADING_KEYWORD_RE = /^[\t \u3000]*([A-Za-z_]+)/;

/**
 * 标签名字符跑：与定义侧（`parseLabelDefinition`）/ 补全标签槽（`completion.ts` 的
 * `LABEL_NAME_CHAR_RE`）同一枚尺——到空白 / `;` 止。**不**用契约 `MODEL_TOKEN_CLASS`
 * （着色 / 改名记号尺，刻意不收标点）：标签名可合法含全角 `＿` / `「」` / `！` 等字符，
 * 借记号尺会在 `＿` 处下刀把全名截成前缀，两侧尺子不一致 ⇒ 假红缺失。
 */
const LABEL_NAME_RUN_RE = new RegExp(`^${LABEL_NAME_CHAR_RE.source}+`, 'u');
/** 纯数字名字：引擎里与行号目标有歧义，不替作者裁决。 */
const DIGITS_ONLY_RE = /^\p{N}+$/u;
/** 前导动态记号：目标第一位就是表达式 / 调用 / 串记号 ⇒ 不是裸标签名，不猜。 */
const LEADING_DYNAMIC_RE = /^[@%"'({[]/u;
/** 跑名内部的动态边界记号：成员访问冒号、调用 / 花括号 / 方括号、串 / 插值记号；切到记号前交 after 守卫。 */
const DYNAMIC_BOUNDARY_RE = /[(){[\]"%@:：]/u;

/** 一处裸标识符目标（0 基半开区间，相对整行）。 */
interface JumpTarget {
  readonly text: string;
  readonly start: number;
  readonly end: number;
}

/**
 * 行内跳转目标槽；动态 / 拼接 / 成员访问 / 纯数字形状一律 `null`（不猜）。
 * 可选 `$` 前缀留在区间外（落点只罩名字本身，与补全标签槽同口径）。
 */
function jumpTargetOf(line: string): JumpTarget | null {
  const lead = LEADING_KEYWORD_RE.exec(line);
  if (lead === null) return null;
  const keyword = lead[1]!.toUpperCase();
  if (!LABEL_JUMP_FAMILY.has(keyword)) return null;

  let i = lead[0]!.length;
  while (i < line.length && (line[i] === ' ' || line[i] === '\t' || line[i] === '\u3000')) i++;
  if (line[i] === '$') i++; // 可选标签记号，不进落点区间
  const run = LABEL_NAME_RUN_RE.exec(line.slice(i));
  if (run === null) return null;
  if (LEADING_DYNAMIC_RE.test(run[0]!)) return null;
  // 成员访问冒号、调用 / 花括号 / 方括号、串 / 插值记号是动态边界：切到记号前，交下方 after 守卫判动态。
  const boundaryRel = run[0]!.search(DYNAMIC_BOUNDARY_RE);
  const end = i + (boundaryRel >= 0 ? boundaryRel : run[0]!.length);
  const name = line.slice(i, end);
  const after = line[end];
  // 成员访问（`FLAG:X`）、调用括号、花括号 / 方括号、引号串、`%` / `@` 表达式记号 ⇒ 动态目标
  if (after === ':' || after === '：') return null;
  if (after === '(' || after === ')' || after === '{' || after === '}' || after === '[' || after === ']' || after === '"' || after === '%' || after === '@') return null;
  if (DIGITS_ONLY_RE.test(name)) return null;
  return { text: name, start: i, end };
}

/**
 * 该行所属函数的标签名集（大写归一）；不可证返回 `null`（fail-open）。
 * `labelNames` 快照优先；否则按 `file` 的函数行区间 ∩ 标签归属过滤。
 */
function scopeLabels(input: LabelTargetsDiagnosticsInput, line: VisibleCodeLine): Set<string> | null {
  if (input.labelNames !== undefined) {
    return new Set(input.labelNames.map((name) => name.toUpperCase()));
  }
  const file = input.file;
  if (file === null || file === undefined) return null; // 无标签集
  if (file.labels === undefined) return null; // 标签事实缺席，不当空集
  const fn = functionInFile(file, line.line);
  if (fn === undefined) return null; // 函数体外，作用域边界不可证
  return new Set(
    file.labels.filter((label) => label.functionStartLine === fn.startLine).map((label) => label.name.toUpperCase()),
  );
}

/** 单行对账；不可证形状返回空数组。 */
function analyzeLine(line: VisibleCodeLine, scope: Set<string>): LineDecoration[] {
  const target = jumpTargetOf(line.raw);
  if (target === null) return [];
  if (scope.has(target.text.toUpperCase())) return [];
  return [
    {
      line: line.line,
      severity: 'warning',
      message: `跳转目标「${target.text}」在当前函数内找不到同名 \`$标签\`；核对标签名拼写，或标签定义是否写在了别的函数里。`,
      startColumn: target.start + 1,
      endColumn: target.end + 1,
      code: ERB_LABEL_TARGET_MISSING,
      shadow: true,
    },
  ];
}

/**
 * 收集整篇缓冲区的跳转目标诊断（**纯函数**：文本 + 标签事实进、诊断数组出）。
 *
 * 非 ERB 方言路径、空文本、标签集缺席 ⇒ 空数组。产出按行、列升序。
 */
export function collectLabelTargetDiagnostics(input: LabelTargetsDiagnosticsInput): LineDecoration[] {
  if (!isErbDialectPath(input.path) || input.text.length === 0) return [];
  const hasLabelSet = input.file !== undefined || input.labelNames !== undefined;
  if (!hasLabelSet) return [];

  const visible = input.visible ?? [...visibleCodeLines(input.text)];
  const out: LineDecoration[] = [];
  for (const line of visible) {
    if (line.isDefinition) continue;
    const scope = scopeLabels(input, line);
    if (scope === null) continue;
    out.push(...analyzeLine(line, scope));
  }
  out.sort((a, b) => a.line - b.line || (a.startColumn ?? 0) - (b.startColumn ?? 0));
  return out;
}
