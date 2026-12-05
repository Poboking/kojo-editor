import type * as Monaco from './entry';
import type { VariableInfo, VariableSchema } from '@kojo/plugin-api';
import { errorText } from '@kojo/plugin-api';
import { ENGINE_VARIABLE_FAMILIES } from '@kojo/kojo-vocab/engine';
// kojo1 封存语法糖词表（RESERVED_PRONOUNS / SUGAR_LEXICON_* / SUGAR_KEYWORD_ROLE_LABEL）
// 随糖候选源（LEXICON_SOURCE / STATIC_SUGGESTION_SPECS）整体删除；Kojo 2.0 补全由槽腿承担。
import { SYSTEM_FUNCTION_ALIASES } from '@kojo/kojo-vocab/system-functions';
import {
  kojoNativeMarkCandidateTables,
  kojoNativeMarkRange,
  kojoNativeMarkSlotAt,
} from '@kojo/kojo-vocab/native-marks';
// kojo1 语言定义模块 ./kojo-language（KOJO_LANGUAGE_ID='kojo-legacy' 等）已永久删除；
// `.kojo` 源统一是 Kojo 2.0（KOJO2_LANGUAGE_ID），旧桥装配改挂 2.0 语言 id。
import { KOJO2_LANGUAGE_ID } from './kojo2-language';
import { ERB_DECLARATION_DIRECTIVES } from '@kojo/plugin-erb-parser';
import { ERB_PREPROC_MARKERS } from '@kojo/erb-vocab/directives';
import { ERB_DIRECTIVES } from './erb-highlight-words';
import { ERB_COMPLETION_ASSEMBLY, resolveErbCompletionDetail } from './erb-completion';
import { kojoNativeZoneAt } from './kojo-native-zone';
import { kojoCodePositionAt } from './kojo-suggest-gate';
// kojo1 糖插值变量源 ./kojo-completion-variables（variableCompletionItems）已永久删除；
// `[[ … ]]` 引擎属性名腿（renameAttributeItems）自包含保留在本文件。
import { erbDimNamesOf } from './erb-completion-declared';
// kojo1 时机分野源 ./kojo-completion-faces（faceCompletionItems）已永久删除，整条腿退场。
import {
  col0Of,
  insideStringOrComment,
  isNameChar,
  lineAt,
  type KojoNameField,
} from './kojo-completion-position';
// 以下 kojo1 糖候选源模块均已永久删除，对应整条候选腿退场（不是空实现）：
// ./kojo-completion-instructions（指令/计数器）、./kojo-completion-library（库函数）、
// ./kojo-completion-functions（项目函数）、./kojo-completion-words（文档词）、
// ./kojo-completion-declarations（别名/常量声明）、./kojo-completion-snippets（块头片段）。
import {
  applyCallSnippet,
  buildCallSnippetText,
  candidateRange,
  charAfterRange,
  createCompletionProvenanceStore,
  escapeSnippetText,
  mergeSuggestions,
  rankKey,
  slotsForCallee,
  variableDetail,
  type CompletionAssembly,
  type CompletionDegrade,
  type CompletionDegradeReporter,
  type CompletionDeclaration,
  type CompletionDeclarationKind,
  type CompletionDeclarationScanner,
  type CompletionProvenance,
  type CompletionProvenanceStore,
  type CompletionResolution,
  type CompletionSource,
  type CompletionSourceContext,
  type CompletionTables,
} from './completion-core';

/**
 * `.kojo`（Kojo 2.0）补全的**旧桥装配册**（语言侧：只声明"有哪些源 + 位置怎么判 + 详情回哪张表"）。
 *
 * kojo1 封存语法糖语言（`.kojo1` / `kojo-legacy`）已彻底删除：原糖候选源
 * （静态词表 / 时机分野 / 指令计数器 / 库函数 / 项目函数 / 文档词 / 别名常量声明 / 块头片段）
 * 与其专属模块（`kojo-completion-words/-instructions/-faces/-functions/-variables`、
 * `kojo-completion-declarations/library/snippets`、`kojo-language`）整条退场，**不是空实现**。
 * Kojo 2.0 的主补全由槽腿 `slot-service-providers.ts` 的 completion 腿承担；本旧桥装配只保留
 * 与 ERB 原生面共用的三条腿：
 *
 * 1. **候选源集合** `KOJO_COMPLETION_SOURCES`（ERB `#`/`[` 原生标记、`[[` 引擎属性名、ERB `#DIM` 声明名）；
 * 2. **位置判定**：替换区间 = 当前词（{@link kojoCompletionRange}）；外加**跨装配路由**
 *    （{@link kojoNativeZoneAt}：ERB 原生区整轮交给 `ERB_COMPLETION_ASSEMBLY`）；
 * 3. **回表口径**：`[[` 属性名候选详情（`kojo-variable`），以及调用形态策略位 `CALL_FORM_SOURCE_IDS`。
 *
 * `[[ … ]]` 引擎 rename 写形走 `kojo-variable` 源（`VariableSchema.names(family)` 枚举 ×
 * `ENGINE_VARIABLE_FAMILIES` 族并集）；该名字位由装配 `locate` 的 sourceId 白名单
 * （{@link KOJO_RENAME_SLOT_SOURCES}）收口，口径同 `.erb` 的 `ERB_GATE_SOURCE_WHITELIST`。
 *
 * 装配实现（合并 / 去重 / 排序 / 上限 / 降级 / provenance / snippet / provider 注册）全部住在
 * `completion-core.ts`，`.erb` 与本文件共用同一实现。
 */

/* ============================== 契约面（与 `.erb` 同一张表 / 同一批类型；旧名零改动） ============================== */

export type {
  CompletionAssembly,
  CompletionDegrade,
  CompletionDegradeReporter,
  CompletionDeclaration,
  CompletionDeclarationKind,
  CompletionDeclarationScanner,
  CompletionProvenance,
  CompletionProvenanceStore,
  CompletionResolution,
  CompletionSource,
  CompletionSourceContext,
  CompletionTables,
};

/* ============================== 语言侧的回表口径（详情 / 调用形态） ============================== */

const KOJO_LOG_TAG = '[kojo-completion]';

/** 一条候选的查表键（表层名 ↔ 原生名两张面：原生名优先、表层名兜底；取不到就只用表层名） */
function calleeKeys(label: string, tables: CompletionTables): readonly (string | undefined)[] {
  let native: string | undefined;
  try {
    native = tables.libraryTable?.lookupByName(label) ?? SYSTEM_FUNCTION_ALIASES.get(label);
  } catch {
    native = undefined; // 表抛错 ⇒ 只按表层名问协议，绝不让补全链崩
  }
  return native === undefined ? [label] : [native, label];
}

/**
 * 调用形态改写的 source 白名单（`insertText` 恰为 `名字(` 才允许改写成带 tabstop 的 snippet）。
 * kojo1 库函数源（`kojo-library`）与糖词表源已随封存语法糖语言删除，现无调用形态源；
 * 白名单保留为空集以维持装配 `callForm` 形状与 `applyKojoCallSnippet` 导出。
 */
const CALL_FORM_SOURCE_IDS: ReadonlySet<string> = new Set<string>();

/**
 * `resolveCompletionItem` 的**纯**内核（可单测）：按出处分派到装配核的共用详情构造器。
 * 不认识的 source id ⇒ `undefined`（后来追加的 source 自己声明详情，**不猜它想要什么**）。
 *
 * **跨装配路由**（原生区）：`erb-*` 来源的候选一律转调 ERB 册的 resolver——变量 / 项目函数 /
 * 系统函数三路的详情措辞只有那一份实现，这里不重抄。装配核在 provider 路径上已按
 * `provenance.assembly` 直接分派；本分支守住直接调用本函数的消费方（测试 / 未来接线）。
 */
export function resolveCompletionDetail(
  item: Monaco.languages.CompletionItem,
  provenance: CompletionProvenance,
): CompletionResolution | undefined {
  const tables = provenance.tables;
  const label = provenance.label;
  if (provenance.sourceId.startsWith('erb-')) {
    return resolveErbCompletionDetail(item, provenance);
  }
  try {
    switch (provenance.sourceId) {
      // kojo1 糖候选详情分支（face/instruction/counter/library/lexicon/functions）已随对应源整条删除；
      // 仅保留 `[[` 引擎属性名（kojo-variable）与 ERB 候选详情。
      case 'kojo-variable':
        return variableDetail(label, typeof item.detail === 'string' ? item.detail : undefined, tables, '变量');
      default:
        return undefined;
    }
  } catch (e: unknown) {
    console.warn(`${KOJO_LOG_TAG} resolve '${provenance.sourceId}' 抛错：${errorText(e)}`);
    return undefined;
  }
}

/** `.kojo` 口径的 snippet 改写：调用形态名单与取键策略由本语言声明，改写实现在装配核（一份） */
export function applyKojoCallSnippet(
  monaco: typeof Monaco,
  item: Monaco.languages.CompletionItem,
  provenance: CompletionProvenance,
  charAfter: string | undefined,
): boolean {
  return applyCallSnippet(
    monaco,
    item,
    provenance,
    charAfter,
    { sourceIds: CALL_FORM_SOURCE_IDS, keysFor: calleeKeys },
    KOJO_LOG_TAG,
  );
}

/** `.kojo` 口径的取槽（原生名优先、表层名兜底）；实现在装配核 */
export function kojoSlotsForCallee(
  protocol: CompletionTables['callProtocol'],
  keys: readonly (string | undefined)[],
): ReturnType<typeof slotsForCallee> {
  return slotsForCallee(protocol, keys, KOJO_LOG_TAG);
}

/* ============================== 文件层：`别名` / `常量` / `#DIM` 声明名 ============================== */

/**
 * 本文件内 ERB `#DIM` 声明名候选面（保留的 ERB 判据）：经 `erb-completion-declared` 的
 * {@link erbDimNamesOf} 取数（解析器 `parseDimDeclaration` 的行判据 + 索引/缓冲区两态取数）。
 * kojo1 糖专属的 `别名` / `常量` 声明源（`kojo-completion-declarations`）已永久删除，
 * 对应循环整条退场；ERB `#DIM` 名单与措辞仍由本装配保留。
 * `filterText` 显式钉在声明名原文上，避免 label 装饰后隐式匹配键漂移。
 */
function declarationItems(ctx: CompletionSourceContext): Monaco.languages.CompletionItem[] {
  const K = ctx.monaco.languages.CompletionItemKind;
  const out: Monaco.languages.CompletionItem[] = [];
  const seen = new Set<string>();
  for (const name of erbDimNamesOf(ctx.model, ctx.tables.erbFileFacts)) {
    if (seen.has(name)) continue;
    seen.add(name);
    out.push({
      label: name,
      kind: K.Variable,
      insertText: name,
      filterText: name,
      detail: '#DIM 声明（本文件）',
      range: ctx.range,
      sortText: `1_${name}`,
    });
  }
  return out;
}

/** ERB `#DIM` 声明名源（本旧桥装配保留的 ERB 腿；kojo1 糖声明源已删）。 */
const DECLARATIONS_SOURCE: CompletionSource = {
  id: 'kojo-declarations',
  provide: (ctx) => declarationItems(ctx),
};

/* ============================== 语言层 source ============================== */

// kojo1 静态糖候选规格（保留代词 / 中文主形关键字 / 运算符 / 系统函数名，派生自已删除的
// kojo 糖词表与 ./kojo-language）已随封存语法糖语言整体删除；Kojo 2.0 补全由槽腿承担。

// kojo1 糖词表 source（LEXICON_SOURCE）与其位置判据（POS-LEX：块头冒号 / 时机分野 / 行首锚）
// 已随封存语法糖语言整体删除；ERB 原生区补全由 ERB_COMPLETION_ASSEMBLY 与槽腿承担。

/**
 * `[[ … ]]`（引擎 rename 写形 / TALENT·CHARA 属性名）的**名字段**（纯函数；`col0` = 0 基列，
 * 由 {@link col0Of} 夹进线内后传入）。命中回该名字段（0 基、左含右不含；`prefix` = 光标前
 * 已输入部分），不命中 ⇒ `null`。
 *
 * 判据（一条不猜）：
 * - 字符串 / 行内注释内 ⇒ `null`（{@link insideStringOrComment}，与词表源同一枚判据）；
 * - 名字段左侧**必须紧贴一对 `[`**（`[[`），且这对括号自身不挂在名字或另一对括号上
 *   （`A[[0]]` / `[[[[x` 那类下标 / 嵌套写法不是属性名位）；
 * - 名字段不得以数字起（同 `{…}` 插值源的"编号不是名字"口径）；
 * - 括号**未闭合也算**（作者刚敲完 `[[` 就要看名单；右侧连续名字字符吃进替换段，
 *   故 `[[好|]]` 选中候选后残留的 `]]` 不被吞）。
 *
 * 导出 = 位置判据可单测的那一半（纯函数，便于单测）。
 */
export function kojoRenameBracketSlotAt(line: string, col0: number): KojoNameField | null {
  const at = Math.min(Math.max(col0, 0), line.length);
  if (insideStringOrComment(line, at)) return null;
  let start = at;
  while (start > 0 && isNameChar(line[start - 1]!)) start--;
  let end = at;
  while (end < line.length && isNameChar(line[end]!)) end++;
  if (start < 2 || line[start - 1] !== '[' || line[start - 2] !== '[') return null;
  const before = start - 3;
  if (before >= 0 && (isNameChar(line[before]!) || line[before] === '[')) return null;
  if (start < end && /[0-9]/.test(line[start]!)) return null;
  return { start, end, prefix: line.slice(start, at) };
}

/**
 * `[[` 这一枚名字位的**候选源白名单**（装配 `locate` 的 `keep` 数据；口径同 `.erb` 的
 * `ERB_GATE_SOURCE_WHITELIST`：按 `sourceId` 收，不按 kind——同为 `Variable` kind 的声明名 /
 * 族头 / 属性名按 kind 分不开）。
 *
 * 只放 `kojo-variable` 一路：属性名候选就挂在那枚 source 上（见 {@link VARIABLE_SOURCE} 的
 * 分支注），词表整表 / 项目函数 / 文档词在 rename 括号里都是纯噪声。
 */
export const KOJO_RENAME_SLOT_SOURCES: ReadonlySet<string> = new Set(['kojo-variable']);

/**
 * `[[ … ]]` 名字位的候选 = **属性名**（来源与 `{她的…}` 那一路同一枚通道，零新名单、零游戏词）：
 * `VariableSchema.names(family)` 枚举 × `ENGINE_VARIABLE_FAMILIES` 族并集，**主表优先、追加名表
 * 补漏**（ALS-R1 分层，逐字同 `kojo-completion-variables.ts`）——族清单也是那一枚单源，
 * 本函数不认识任何族名以外的字面量。
 *
 * 缺通道 / 无 `names` 枚举能力 ⇒ `[]`（不猜）；单族 `names()` 抛错 ⇒ 跳过该族、其余族照旧
 * （装配核对 source 抛错有整轮兜底，但一族抛不该吃掉另外十九族的事实）。
 * `detail` 一律是 `族:编号`（不带装饰前缀）：`resolveCompletionItem` 的 `familyFromDetail`
 * 按第一个 `:` 切族头，措辞改了详情回表就断。
 */
function renameAttributeItems(
  monaco: typeof Monaco,
  schema: VariableSchema | undefined,
  slot: KojoNameField,
  lineNumber: number,
): Monaco.languages.CompletionItem[] {
  if (schema === undefined || typeof schema.names !== 'function') return [];
  const range: Monaco.IRange = {
    startLineNumber: lineNumber,
    endLineNumber: lineNumber,
    startColumn: slot.start + 1,
    endColumn: slot.end + 1,
  };
  const items: Monaco.languages.CompletionItem[] = [];
  const seen = new Set<string>();
  for (const tier of ['primary', 'append'] as const) {
    for (const family of ENGINE_VARIABLE_FAMILIES) {
      let infos: readonly VariableInfo[];
      try {
        infos = schema.names(family) ?? [];
      } catch {
        continue; // 一族查不动 ⇒ 只少这一族（不猜、不崩其余族）
      }
      for (const info of infos) {
        if ((info.source ?? 'primary') !== tier) continue;
        const name = info.name;
        if (name.length === 0 || seen.has(name)) continue;
        if (slot.prefix.length > 0 && !name.startsWith(slot.prefix)) continue;
        seen.add(name);
        const index: number | string | undefined = info.index ?? info.resolvedIndex;
        const exact = slot.prefix.length > 0 && name === slot.prefix;
        items.push({
          label: name,
          kind: monaco.languages.CompletionItemKind.Variable,
          insertText: name,
          filterText: name,
          detail: index === undefined ? family : `${family}:${index}`,
          range,
          sortText: `${exact ? '0' : '1'}_${name}`,
          ...(info.description !== undefined && info.description.length > 0
            ? { documentation: info.description }
            : {}),
        });
      }
    }
  }
  return items;
}

/**
 * 变量 / 属性补全（KC-1）：`{她的<前缀>}` / `{角色12的<前缀>}` 插值内弹变量名
 * （名字来自 `tables.variableSchema.names(...)` 枚举）。非该位置 / schema 缺省 → `[]`。
 *
 * **同一个 source 的第二枚名字位**（G 批）：`[[<前缀>` 引擎 rename 写形 ⇒ 属性名候选
 * （{@link renameAttributeItems}，同一枚 `variableSchema` 枚举通道）。该位由装配 `locate` 的
 * sourceId 白名单独占（{@link KOJO_RENAME_SLOT_SOURCES}），故本路先判 `[[` 再回落插值判据：
 * `[[` 里绝不会再产出插值名（两者位置判据互斥，判一遍即走）。
 */
const VARIABLE_SOURCE: CompletionSource = {
  id: 'kojo-variable',
  requires: 'variableSchema',
  provide({ monaco, model, position, tables }): Monaco.languages.CompletionItem[] {
    const line = lineAt(model, position.lineNumber);
    const col0 = col0Of(line, position.column);
    const renameSlot = col0 === null ? null : kojoRenameBracketSlotAt(line, col0);
    // kojo1 糖插值变量候选（variableCompletionItems，原 `{她的…}` 腿）已随封存语法糖删除；
    // 本源只保留 `[[ 属性名 ]]` 引擎 rename 写形这一枚 ERB/引擎共用腿，非该位 ⇒ 零候选。
    if (renameSlot !== null) return renameAttributeItems(monaco, tables.variableSchema, renameSlot, position.lineNumber);
    return [];
  },
};

// kojo1 糖候选源整条退场（不是空实现）：时机分野 face、指令/计数器 instruction/counter、
// 库函数 library、项目函数 functions、文档词 words —— 对应模块
// ./kojo-completion-faces/-instructions/-functions/-variables/-words 已永久删除。

/**
 * 候选表（词表注入位：判据在 `@kojo/kojo-vocab/native-marks`，词形真源分别是
 * `@kojo/plugin-erb-parser`（声明族）/ `@kojo/erb-vocab/directives`（预处理标记）/
 * `erb-highlight-words.ts`（语句全表）；停用标记走契约，本包不另抄。
 */
const NATIVE_MARK_CANDIDATES = kojoNativeMarkCandidateTables({
  declaration: ERB_DECLARATION_DIRECTIVES,
  preproc: ERB_PREPROC_MARKERS,
  statement: ERB_DIRECTIVES,
});

/**
 * 糖区的**原生标记位**（v1.9 P2 整个烧进去的一枚 source）：`#` 声明族 / `[` 预处理与停用标记 /
 * 行首大写 ERB 指令。
 *
 * 为什么需要它：这三种写法在**写完整之前**都还落 `text` 行类（`#` 单枚 / `[` 单枚 / `HIT`），
 * 原生区的跨装配路由要等行类变成 `rawLine` 才接管；不补这一路，作者敲 `#` 与 `[` 永远是零候选
 * （见 `@kojo/kojo-vocab/native-marks` 头注）。候选词表由本装配点注入（声明族在
 * `@kojo/plugin-erb-parser`、预处理标记在 `@kojo/erb-vocab/directives`、全表在
 * `erb-highlight-words.ts`），本路不另抄词形。
 *
 * 替换区间**含起手字符**（`#` / `[`）：Monaco 的默认词法不含这两个字符，照默认区间替换会插出
 * `##DIM` / `[[IF]`；区间由 `kojoNativeMarkRange` 单独算。
 */
const NATIVE_MARKS_SOURCE: CompletionSource = {
  id: 'kojo-native-marks',
  provide(ctx): Monaco.languages.CompletionItem[] {
    const line = lineAt(ctx.model, ctx.position.lineNumber);
    const col0 = col0Of(line, ctx.position.column);
    if (col0 === null) return [];
    const slot = kojoNativeMarkSlotAt(line, col0);
    if (slot === null) return [];
    const K = ctx.monaco.languages.CompletionItemKind;
    const span = kojoNativeMarkRange(line, col0);
    const range: Monaco.IRange = {
      startLineNumber: ctx.position.lineNumber,
      endLineNumber: ctx.position.lineNumber,
      startColumn: span.startColumn,
      endColumn: span.endColumn,
    };
    return NATIVE_MARK_CANDIDATES[slot].map((candidate, i) => ({
      label: candidate.label,
      kind: K.Keyword,
      insertText: candidate.insertText,
      filterText: candidate.label,
      detail: candidate.detail,
      range,
      sortText: `0_${String(i).padStart(3, '0')}`,
    }));
  },
};

/**
 * 全部补全来源（**稳定扩展点**）。kojo1 糖候选源（snippet/lexicon/face/instruction/counter/
 * library/functions/words）已随封存语法糖语言整体删除；本旧桥装配只保留 ERB 原生标记源
 * （`#`/`[`）、`[[` 引擎属性名源与 ERB `#DIM` 声明名源。装配/排序/去重实现在 `completion-core.ts`。
 */
export const KOJO_COMPLETION_SOURCES: CompletionSource[] = [
  DECLARATIONS_SOURCE,
  NATIVE_MARKS_SOURCE,
  VARIABLE_SOURCE,
];

/* ============================== 位置判定 + 装配声明 ============================== */

/**
 * 当前词的**替换区间**（口径逐字沿用旧装配点：Monaco 默认词法的 `getWordUntilPosition`）。
 * 导出只为让"两语言在同一候选集合上的装配对拍"能直接取同一枚区间算法。
 */
export function kojoCompletionRange(model: Monaco.editor.ITextModel, position: Monaco.Position): Monaco.IRange {
  const word = model.getWordUntilPosition(position);
  return {
    startLineNumber: position.lineNumber,
    endLineNumber: position.lineNumber,
    startColumn: word.startColumn,
    endColumn: word.endColumn,
  };
}

/** `.kojo` 的装配声明：源集合 + 位置判定 + 跨装配路由 + 回表口径（装配实现零份——吃装配核那一份） */
export const KOJO_COMPLETION_ASSEMBLY: CompletionAssembly = {
  // kojo1 的 `kojo-legacy` 语言 id 已随 ./kojo-language 永久删除；`.kojo` 源统一为 Kojo 2.0。
  // 注意：kojo2 槽腿（slot-service-providers completion）也会为 kojo2 注册补全 provider，
  // 本旧桥装配的直注册是否保留/让位由壳层装配（editor-global-providers）统一裁决。
  languageId: KOJO2_LANGUAGE_ID,
  logTag: KOJO_LOG_TAG,
  // `#` / `[` 服务 ERB 原生区（`@` 块里的 `#DIM` / `[SKIPSTART]`）与 `[[ … ]]` 引擎属性名位；
  // 原糖位触发 `{`（插值）/ `：`（时机分野）随糖候选源删除，不再作为触发字符。
  triggerCharacters: ['#', '['],
  sources: KOJO_COMPLETION_SOURCES,
  callForm: { sourceIds: CALL_FORM_SOURCE_IDS, keysFor: calleeKeys },
  /**
   * 跨装配路由（SUGGEST-2A）：原生区（`@` 块 / 全大写指令行 / `$标签`）整轮交给 ERB 册——
   * 位置门、候选源、调用形态、resolve 全用 `ERB_COMPLETION_ASSEMBLY` 那一份；糖位返回
   * `undefined`（用自己）。合并 / 去重 / 排序 / 降级 / snippet 仍只有装配核一条实现。
   *
   * 已知边界（G 批补齐的口径）：`.kojo` 通常不在 ERB 解析器索引里 ⇒ `erbFileFacts.labelsAt`
   * 返回 `undefined`，`erb-labels` 走**既定**的全文回退（`GOTO` / `JUMP` 可用）；`dimsOf` 同样
   * 返回 `undefined`，`erb-declared` 现在**照同一份纪律回退到缓冲区**（`erbDimNamesOf`）——
   * 旧口径"未索引 ⇒ 零候选不回退"就是这条腿一直空着的原因（原生区的 `#DIM` 引用侧在 `.kojo`
   * 里本来就只能靠缓冲区文本给事实）。糖面的 `#DIM` 引用位不经本路由（糖行不是原生行），由
   * {@link declarationItems} 那一路给——两路同一枚 `erbDimNamesOf`，名单与措辞逐字相同。
   *
   * 派生装配若**替换了 `sources`**（外部扩展 / 测试对拍把候选册换掉），路由让路：这本装配已不是
   * 本文件声明的糖册，再路由只会把调用方的覆盖整本掀掉（路由选的是"另一本册"，不是"覆盖另一本册"）。
   */
  route(this: CompletionAssembly | undefined, _monaco, model, position) {
    if (this?.sources !== KOJO_COMPLETION_SOURCES) return undefined;
    return kojoNativeZoneAt(model, position.lineNumber) ? ERB_COMPLETION_ASSEMBLY : undefined;
  },
  locate(_monaco, model, position) {
    // QSUG-1：`quickSuggestions` 全局打开后每次键入都会走到这里。台词 / 旁白 / 注释行
    // 整轮零候选（判据在 kojo-suggest-gate.ts；不在 Monaco 选项里靠字符白名单猜）。
    const line = lineAt(model, position.lineNumber);
    if (!kojoCodePositionAt(line, position.column)) return undefined;
    const col0 = col0Of(line, position.column);
    // G 批：`[[ … ]]` 是一枚**专有名字位** ⇒ 按 sourceId 白名单收口（词表 / 项目函数 / 文档词
    // 在 rename 括号里全是噪声）。其余位置不过滤 = 既有各源行为逐字不变（收口只新增，不收紧旧路）。
    const renameSlot = col0 === null ? null : kojoRenameBracketSlotAt(line, col0);
    return {
      range: kojoCompletionRange(model, position),
      prefix: model.getWordUntilPosition(position).word,
      ...(renameSlot === null
        ? {}
        : {
            keep: (_item: Monaco.languages.CompletionItem, sourceId: string): boolean =>
              KOJO_RENAME_SLOT_SOURCES.has(sourceId),
          }),
    };
  },
  resolveDetail(item, provenance) {
    try {
      return resolveCompletionDetail(item, provenance);
    } catch (e: unknown) {
      console.warn(`[kojo-completion] resolve '${provenance.sourceId}' 抛错：${errorText(e)}`);
      return undefined;
    }
  },
};

/* ============================== 旧导出面（同名 = 装配核那一份实现） ============================== */

export {
  buildCallSnippetText,
  candidateRange,
  charAfterRange,
  createCompletionProvenanceStore,
  escapeSnippetText,
  mergeSuggestions,
  rankKey,
};
export { applyKojoCallSnippet as applyCallSnippet };
export { kojoSlotsForCallee as slotsForCallee };
