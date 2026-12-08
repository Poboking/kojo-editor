/**
 * eraTW 口上约定规则集（`GameAdapter.conventions`）——**全部 eraTW 领域知识集中于此**。
 *
 * 规则依据（`reverse-engineering/eratw4.980-口上机制深挖.md` 实测结论）：
 * 1. KX 占位符残留 —— 模板置换（K1→K{no}）事故化石，实测约 1.5k 处；
 * 2. 标配四件套 —— FLAGSETTING/COLOR/ENCOUNTER/EXTRASOURCE 各 ~190 家族；
 *    其中 **缺 FLAGSETTING 每次读档引擎会打印「基本标志未设定」警告**（硬后果）；
 * 3. FORM 三连符号 —— `===`/`***`/`+++`/`///`/`$$$` 在 PRINTFORM 串里会被引擎
 *    替换成角色名，用作分隔线会在无角色时崩/串味（StrForm.cs 语义）；
 * 4. MESSAGECHECK 位协议 —— 钩子应 RETURN bit0/bit1 掩码（0..3）。
 *
 * 原则：**宁可漏报不可误报**（RESEARCH.md §7）。语义拿不准的一律降级为 info。
 */

import type {
  ConventionCheckContext,
  ConventionIssue,
  ConventionProjectUnitEntry,
  ConventionRule,
  ErbFile,
  ErbParam,
} from '@kojo/plugin-api';
import type { EratwCallProtocol } from './call-protocol';
import { parseKojoFamily } from './family-index';
import { stableHash } from '@kojo/plugin-api';
import { normalizeEol } from '@kojo/plugin-api/eol';

/* ------------------------------ 工具 ------------------------------ */

const EOL_SPLIT_LINE = '\n';

/**
 * 只切出指定行号区间内的正文行（2026-12-08 冷路径批）。
 *
 * 旧写法 `readLines` 把整篇 `split(/\n/)` 成字符串数组：MESSAGECHECK 只占函数表里
 * 少数几段，却要为全文件的每一行付一次切段分配。现在按换行偏移单遍走，只为落在
 * 区间内的行切一段；走到最大结束行就收工。缺行（函数表越界）返回 undefined，
 * 调用方按空串处理，与旧 `split` 数组越界取 `''` 逐字同义。
 */
async function readLineSlices(
  ctx: ConventionCheckContext,
  path: string,
  ranges: readonly (readonly [number, number])[],
): Promise<Map<number, string> | null> {
  try {
    const text = await ctx.readFile(path);
    const out = new Map<number, string>();
    if (ranges.length === 0) return out;
    let maxLine = 0;
    for (const [, end] of ranges) if (end > maxLine) maxLine = end;
    let line = 1;
    let start = 0;
    for (;;) {
      const nl = text.indexOf(EOL_SPLIT_LINE, start);
      const end = nl < 0 ? text.length : nl;
      for (const [from, to] of ranges) {
        if (line >= from && line <= to) {
          out.set(line, text.slice(start, end));
          break;
        }
      }
      if (nl < 0 || line >= maxLine) break;
      start = nl + 1;
      line++;
    }
    return out;
  } catch (err) {
    ctx.log.warn(`convention: failed to read ${path}: ${String(err)}`);
    return null;
  }
}

/** 是否注释行 / 空行 */
function isCommentOrBlank(trimmed: string): boolean {
  return trimmed.length === 0 || trimmed.startsWith(';');
}

/* --------------------- 规则 1：KX 占位符残留 --------------------- */

const KX_RULE = 'eratw.kx-placeholder';

/**
 * 一个**函数名**一个 issue（按归一化名去重）——实测 1,546 处占位符对应
 * 约 603 个去重函数名；逐处列举会淹没面板，逐名列举才是可操作清单。
 */
/** 一个 KX 命中点（`check` 与 `partition.combine` 共用的最小形态） */
interface KxRef {
  readonly name: string;
  readonly filePath: string;
  readonly startLine: number;
}

/** 一条命中组 ⇒ 一个 issue（两路共用这一份构造 ⇒ 产出逐字同形） */
function kxIssue(hit: KxRef, where: readonly string[]): ConventionIssue {
  const m = parseKojoFamily(hit.name);
  return {
    ruleId: KX_RULE,
    severity: 'warning',
    message:
      `「${hit.name}」为 KX 占位符残留（共 ${where.length} 处）：模板以 K1 编写后需全文替换为 K{角色号}，` +
      `漏改则该口上永远不会被引擎调用。`,
    filePath: hit.filePath,
    line: hit.startLine,
    characterNo: m?.characterNo ?? undefined,
    family: m?.family || undefined,
    key: `${KX_RULE}|${hit.name.toUpperCase()}`,
  };
}

/** `check` 的命中判据（`_KX` 子串前置过滤 + 占位符解析），两路共用 */
function isKxHit(name: string): boolean {
  return name.includes('_KX') && parseKojoFamily(name)?.isPlaceholder === true;
}

/** 分区 combine 用：单元 `[原名, 行号]` 按归一化名分组；插入序 = 首现 walk 序（= `byName` 组序） */
function groupKxHits(entries: readonly ConventionProjectUnitEntry[]): Map<string, KxRef[]> {
  const groups = new Map<string, KxRef[]>();
  for (const e of entries) {
    for (const [name, startLine] of e.unit as Array<readonly [string, number]>) {
      const norm = name.toUpperCase();
      const refs = groups.get(norm);
      const ref: KxRef = { name, filePath: e.file.path, startLine };
      if (refs) refs.push(ref);
      else groups.set(norm, [ref]);
    }
  }
  return groups;
}

/**
 * 分区复用（PERF-12b）：本规则的跨文件部分只是"同名去重后取首个命中"——
 * 前置过滤与占位符判定**纯看函数名**（`_KX` 子串 + `parseKojoFamily`），文件级可判。
 * 单元 = 该文件里过完前置过滤的候选 `[原名, 行号]`（合成盘几乎恒为空数组 ⇒ 每轮合并
 * 只走 O(文件数) 的空跳过，不再 O(函数数) 扫全库名）。
 * 分组的插入序 = 首现 walk 序（`erb-parser` 的 `byName` 由 `aggregateIndex` 按 walk
 * 序插入 ⇒ 与旧 `check` 遍历 `byName.values()` 的组序/组内序一致）。
 */
export const kxPlaceholderRule: ConventionRule = {
  id: KX_RULE,
  description: 'KX 占位符残留（模板置换 K1→K{角色号} 漏改，函数名永远匹配不到任何角色）',
  severity: 'warning',
  source: 'eratw4.980-口上机制深挖.md §1.2 / §11.3（模板置换发行约定）',
  partition: {
    fileUnit(_ctx, file): Array<readonly [string, number]> {
      const hits: Array<readonly [string, number]> = [];
      for (const fn of file.functions) {
        if (!isKxHit(fn.name)) continue;
        hits.push([fn.name, fn.startLine]);
      }
      return hits;
    },
    combine(_ctx, entries): ConventionIssue[] {
      const groups = groupKxHits(entries);
      const issues: ConventionIssue[] = [];
      for (const refs of groups.values()) {
        const hit = refs[0]!;
        const where = refs.map((r) => `${r.filePath}:${r.startLine}`);
        issues.push(kxIssue(hit, where));
      }
      return issues;
    },
    isUnit(v): boolean {
      return (
        Array.isArray(v) &&
        v.every((t) => Array.isArray(t) && t.length === 2 && typeof t[0] === 'string' && typeof t[1] === 'number')
      );
    },
  },
  check(ctx): ConventionIssue[] {
    const issues: ConventionIssue[] = [];
    for (const refs of ctx.index.byName.values()) {
      /**
       * **前置过滤 `includes('_KX')`**：`isPlaceholder` 为 true 只有 `family-index.ts` 里
       * 那一个分支，而它的入口条件就是 `/_KX(?:_|$)/.test(name)` ⇒ 名字不含 `_KX` 子串时
       * **必然**不是占位符。真实语料 99,101 个去重名里占位符只有 603 个，
       * 不加这道过滤就等于让这条规则替全场跑完整个解析链（实测它占校验段一半以上）。
       * 一遍收集，不再 `find` + `filter` 跑两遍。
       */
      const hits: KxRef[] = [];
      for (const r of refs) {
        if (!isKxHit(r.name)) continue;
        hits.push({ name: r.name, filePath: r.filePath, startLine: r.startLine });
      }
      const hit = hits[0];
      if (!hit) continue;
      const where = hits.map((r) => `${r.filePath}:${r.startLine}`);
      issues.push(kxIssue(hit, where));
    }
    return issues;
  },
};

/* --------------------- 规则 2：标配四件套完整性 --------------------- */

const COMPLETENESS_RULE = 'eratw.kojo-completeness';

/** 四件套：面名 → 缺失时的严重度与说明 */
const REQUIRED_FACES: ReadonlyArray<{ face: string; severity: 'warning' | 'info'; note: string }> = [
  {
    face: 'FLAGSETTING',
    severity: 'warning',
    note: '缺 FLAGSETTING：引擎每次读档都会打印「基本标志未设定」警告（门禁策略未表态）',
  },
  { face: 'COLOR', severity: 'info', note: '缺 COLOR：口上无法按角色配色（标配四件套之一）' },
  { face: 'ENCOUNTER', severity: 'info', note: '缺 ENCOUNTER：遭遇/初见场景无口上（标配四件套之一）' },
  { face: 'EXTRASOURCE', severity: 'info', note: '缺 EXTRASOURCE：指令追加文本不可扩展（标配四件套之一）' },
];

/** 完整性判定折叠后的三份事实（`check` 与 `partition.combine` 共用的中间形态） */
interface CompletenessFacts {
  readonly facesByNo: Map<number, Set<string>>;
  readonly declareNos: Set<number>;
  readonly anchorByNo: Map<number, { filePath: string; line: number }>;
}

/** 一条"家族可归属"的函数引用（两路共用） */
interface CompletenessRef {
  readonly no: number;
  readonly declare: boolean;
  readonly face: string;
  readonly filePath: string;
  readonly line: number;
}

/**
 * 折叠引用流 ⇒ 三份事实。**遍历序必须一致**（anchor = 首个带面的引用）：
 * `check` 走 `byName` 组序（组序 = 名字首现 walk 序、组内 walk 序）；
 * `combine` 走文件 walk 序 × 文件内函数序。"面"是名字派生属性 ⇒ 同组引用同面 ⇒
 * 两个口径下"某 no 的首个带面引用"取的是同一个 min(walk 位置)，结论一致（对拍用例钉死）。
 */
function foldCompleteness(refs: Iterable<CompletenessRef>): CompletenessFacts {
  const facesByNo = new Map<number, Set<string>>();
  const declareNos = new Set<number>();
  const anchorByNo = new Map<number, { filePath: string; line: number }>();
  for (const ref of refs) {
    if (ref.declare) declareNos.add(ref.no);
    if (ref.face) {
      let set = facesByNo.get(ref.no);
      if (!set) {
        set = new Set<string>();
        facesByNo.set(ref.no, set);
      }
      set.add(ref.face);
      if (!anchorByNo.has(ref.no)) anchorByNo.set(ref.no, { filePath: ref.filePath, line: ref.line });
    }
  }
  return { facesByNo, declareNos, anchorByNo };
}

/** 由三份事实产出问题（charaIndex 循环，两路共用的唯一一份） */
function completenessIssues(ctx: ConventionCheckContext, facts: CompletenessFacts): ConventionIssue[] {
  const issues: ConventionIssue[] = [];
  for (const chara of ctx.project.charaIndex.values()) {
    if (!chara.kojoDir) continue;
    const faces = facts.facesByNo.get(chara.no);
    // 该角色在口上域里一条可识别函数都没有 → 不是"完整性"问题（可能整目录是未接入的草稿）
    if (!faces || faces.size === 0) continue;

    const anchor = facts.anchorByNo.get(chara.no);
    const label = `#${chara.no} ${chara.name}`;

    if (!facts.declareNos.has(chara.no)) {
      issues.push({
        ruleId: COMPLETENESS_RULE,
        severity: 'warning',
        message: `${label} 缺少家族声明函数 M_KOJO_K${chara.no}：引擎存在判定会失败，整个口上不会被接通。`,
        filePath: anchor?.filePath,
        line: anchor?.line,
        characterNo: chara.no,
        key: `${COMPLETENESS_RULE}|declare|${chara.no}`,
      });
    }

    for (const req of REQUIRED_FACES) {
      if (faces.has(req.face)) continue;
      issues.push({
        ruleId: COMPLETENESS_RULE,
        severity: req.severity,
        message: `${label} ${req.note}`,
        filePath: anchor?.filePath,
        line: anchor?.line,
        characterNo: chara.no,
        key: `${COMPLETENESS_RULE}|${req.face}|${chara.no}`,
      });
    }
  }
  return issues;
}

/** 分区单元：该文件的可归属引用摘要 `[no, declare(1/0), face(''=无面), startLine]` */
type CompletenessUnit = Array<readonly [number, 0 | 1, string, number]>;

/**
 * 分区复用（PERF-12b）：本规则的 O(函数数) 部分 = 对每个名字跑 `parseKojoFamily`
 * （正则链，实测占校验段最大单项：2,000 棵盘 242–291ms/轮）；跨文件部分只是三份
 * 事实的并集 + charaIndex 循环（O(文件数 + 角色数)，微秒级 Map/Set 操作）。
 * 于是"改一棵"只重析那一棵的名字，其余文件的解析结果按 mtime 复用。
 */
export const kojoCompletenessRule: ConventionRule = {
  id: COMPLETENESS_RULE,
  description: '口上家族完整性：家族声明 + 标配四件套（FLAGSETTING/COLOR/ENCOUNTER/EXTRASOURCE）',
  severity: 'warning',
  source: 'eratw4.980-口上机制深挖.md §6（FLAGSETTING）与 §11.2（四件套数量）',
  partition: {
    fileUnit(_ctx, file): CompletenessUnit {
      const out: CompletenessUnit = [];
      for (const fn of file.functions) {
        const m = parseKojoFamily(fn.name);
        if (!m || m.characterNo === null) continue;
        const declare: 0 | 1 = m.kind === 'declare' ? 1 : 0;
        const face = m.face || '';
        if (declare === 0 && face === '') continue; // 对三份事实无贡献
        out.push([m.characterNo, declare, face, fn.startLine]);
      }
      return out;
    },
    combine(ctx, entries): ConventionIssue[] {
      const facts = foldCompleteness(
        (function* () {
          for (const e of entries) {
            for (const [no, declare, face, line] of e.unit as CompletenessUnit) {
              yield { no, declare: declare === 1, face, filePath: e.file.path, line };
            }
          }
        })(),
      );
      return completenessIssues(ctx, facts);
    },
    isUnit(v): boolean {
      return (
        Array.isArray(v) &&
        v.every(
          (t) =>
            Array.isArray(t) &&
            t.length === 4 &&
            typeof t[0] === 'number' &&
            (t[1] === 0 || t[1] === 1) &&
            typeof t[2] === 'string' &&
            typeof t[3] === 'number',
        )
      );
    },
  },
  check(ctx): ConventionIssue[] {
    const facts = foldCompleteness(
      (function* () {
        for (const refs of ctx.index.byName.values()) {
          for (const ref of refs) {
            const m = parseKojoFamily(ref.name);
            if (!m || m.characterNo === null) continue;
            yield { no: m.characterNo, declare: m.kind === 'declare', face: m.face, filePath: ref.filePath, line: ref.startLine };
          }
        }
      })(),
    );
    return completenessIssues(ctx, facts);
  },
};

/* --------------------- 规则 3：FORM 三连符号 --------------------- */

const FORM_RULE = 'eratw.form-triple-symbol';

/**
 * 引擎语义（源码实证 `LexicalAnalyzer.cs:1207-1219` + `CharStream.TripleSymbol():158`）：
 * FORM 串里**任意**连续 3 个 `* + = / $` 都会被词法切为 TripleSymbolSubWord 并替换为角色名
 * （`StrForm.cs:65-86`：`*`→NAME:TARGET、`+`→CALLNAME:MASTER、`=`→CALLNAME:PLAYER、
 * `/`→NAME:ASSI、`$`→CALLNAME:TARGET；受 `SystemIgnoreTripleSymbol` 开关约束）。
 *
 * 为何**排除 `+++`**：实测 43 个文件把 `+++` 作为 CALLNAME:MASTER 的**有意占位**写进正文
 * （"+++轻轻吻了…"），且 MASTER 恒存在、无崩溃风险——纳入只会制造噪声。
 * 其余四个是分隔线/AA 画事故的高发符号（实测 `///` 227 处集中在单个 AA 口上文件）。
 *
 * 报告粒度 = 每文件每符号一条（含出现次数与首次行号）：AA 事故是"整文件性质"，
 * 逐行列举只会淹没面板。
 */
const FORM_TRIPLE: ReadonlyArray<{ sym: string; note: string }> = [
  { sym: '===', note: 'CALLNAME:PLAYER' },
  { sym: '***', note: 'NAME:TARGET' },
  { sym: '///', note: 'NAME:ASSI' },
  { sym: '$$$', note: 'CALLNAME:TARGET' },
];
const PRINTFORM_HEAD = /^PRINTFORM/i;

/**
 * 命中点所在行是否以 `PRINTFORM` 开头。
 *
 * 与旧写法 `trimmed = line.trim(); PRINTFORM_HEAD.test(trimmed)` **同口径**：
 * 只对**命中点**切一次行（命中数远小于行数），所以这里的一次 `slice + trim` 不构成成本。
 */
function isPrintformLineAt(text: string, idx: number): boolean {
  const lineStart = text.lastIndexOf('\n', idx) + 1;
  const nl = text.indexOf('\n', idx);
  const lineEnd = nl < 0 ? text.length : nl;
  return PRINTFORM_HEAD.test(text.slice(lineStart, lineEnd).trim());
}

/** 命中点所在的行号（1 基）；只在该符号**首次**命中时调一次，每文件至多四次 */
function lineNumberAt(text: string, idx: number): number {
  let line = 1;
  for (let at = text.indexOf('\n'); at >= 0 && at < idx; at = text.indexOf('\n', at + 1)) line++;
  return line;
}

export const formTripleSymbolRule: ConventionRule = {
  id: FORM_RULE,
  description: 'PRINTFORM 串出现三连符号（引擎会替换为角色名；用作分隔线/AA 画会串味或报错）',
  severity: 'warning',
  source: 'eratw4.980-词法与表达式.md §FORM 三连符号 + 引擎 LexicalAnalyzer.cs:1207 / StrForm.cs:65',
  // 只看该文件正文 ⇒ 可由引擎按文件复用结论（实测这条占校验段 55%，是最值得增量化的规则）
  scope: 'file',
  /**
   * **不切行**的扫描（2026-12-08 冷路径批）。
   *
   * 旧写法 `readLines` → `text.split(EOL)` 再逐行 `trim()` + 正则：成本随**行数**线性涨，
   * 每行至少两枚临时字符串（切段 + trim 副本），2,285 文件上就是百万级分配。
   * 现在改成对整篇正文做四次原生 `indexOf`（V8 里是 SIMD 字节扫描），只在**命中点**
   * 才回溯行首、切一行判 PRINTFORM——命中数比行数小两三个数量级。
   *
   * 语义逐位不变：命中仍按 `sym.length` 步进（`====` 只算一处）、仍要求该行 trim 后
   * 以 PRINTFORM 开头（故注释行天然排除）、仍按"每文件每符号一条"聚合首次行号。
   */
  async checkFile(ctx, file): Promise<ConventionIssue[]> {
    let text: string;
    try {
      text = await ctx.readFile(file.path);
    } catch (err) {
      ctx.log.warn(`convention: failed to read ${file.path}: ${String(err)}`);
      // 读失败**抛错**而不是返回空数组：空数组会被引擎当"这个文件判过了、没问题"存进桶，
      // 于是偶发的 IO 故障会被固化成"直到下次编辑都报不出问题"。抛错 ⇒ 引擎不留桶 ⇒ 下次重算。
      throw new Error(`读取失败：${file.path}`);
    }
    const issues: ConventionIssue[] = [];
    /** sym → { count, firstLine } */
    const found = new Map<string, { count: number; firstLine: number }>();
    for (const { sym } of FORM_TRIPLE) {
      let idx = text.indexOf(sym);
      while (idx >= 0) {
        if (isPrintformLineAt(text, idx)) {
          const entry = found.get(sym);
          if (entry) entry.count++;
          else found.set(sym, { count: 1, firstLine: lineNumberAt(text, idx) });
        }
        idx = text.indexOf(sym, idx + sym.length);
      }
    }
    for (const { sym, note } of FORM_TRIPLE) {
      const hit = found.get(sym);
      if (!hit) continue;
      issues.push({
        ruleId: FORM_RULE,
        severity: 'warning',
        message:
          `PRINTFORM 串出现 ${hit.count} 处「${sym}」：引擎会把它替换为 ${note}` +
          `（连续 3 个同符号即触发，「====」这类更长串也会命中），用作分隔线/AA 画会串味或报错。`,
        filePath: file.path,
        line: hit.firstLine,
        key: `${FORM_RULE}|${file.path}|${sym}`,
      });
    }
    return issues;
  },
};

/* --------------------- 规则 4：MESSAGECHECK 结构 --------------------- */

const MESSAGECHECK_RULE = 'eratw.messagecheck-structure';
const RETURN_LINE = /^\s*RETURN\s+(.+?)\s*$/i;

export const messageCheckStructureRule: ConventionRule = {
  id: MESSAGECHECK_RULE,
  description: 'MESSAGECHECK 钩子结构：应有 RETURN，且位掩码落在 0..3（bit0 跳情景 / bit1 跳口上）',
  severity: 'info',
  source: 'eratw4.980-口上机制深挖.md §1.3（MESSAGECHECK 位协议）',
  // 只看该文件的函数表 + 正文 ⇒ 逐文件可复用
  scope: 'file',
  async checkFile(ctx, file): Promise<ConventionIssue[]> {
    const targets = file.functions.filter((f) => parseKojoFamily(f.name)?.isMessageCheck);
    if (targets.length === 0) return []; // 没有 MESSAGECHECK 函数：判过了，结论就是"无问题"（可以留桶）
    const lines = await readLineSlices(
      ctx,
      file.path,
      targets.map((f) => [f.startLine, f.endLine] as const),
    );
    if (!lines) throw new Error(`读取失败：${file.path}`); // 同上：IO 故障不能编造成"干净"
    const issues: ConventionIssue[] = [];
    for (const fn of targets) {
      let sawReturn = false;
      for (let i = fn.startLine; i <= fn.endLine; i++) {
        const trimmed = (lines.get(i) ?? '').trim();
        if (isCommentOrBlank(trimmed) || trimmed.startsWith('#')) continue;
        const m = RETURN_LINE.exec(trimmed);
        if (!m) continue;
        sawReturn = true;
        const expr = (m[1] ?? '').trim();
        if (!/^\d+$/.test(expr)) continue; // 表达式返回值交由运行时判定
        const mask = Number(expr);
        if (mask < 0 || mask > 3) {
          issues.push({
            ruleId: MESSAGECHECK_RULE,
            severity: 'warning',
            message: `MESSAGECHECK「${fn.name}」RETURN ${mask}：位掩码应为 0..3（bit0 跳情景 / bit1 跳口上），超出范围。`,
            filePath: file.path,
            line: i,
            key: `${MESSAGECHECK_RULE}|${fn.name}|${file.path}|${i}`,
          });
        }
      }
      if (!sawReturn) {
        issues.push({
          ruleId: MESSAGECHECK_RULE,
          severity: 'info',
          message: `MESSAGECHECK「${fn.name}」没有 RETURN 语句：被调用时返回值不可预期（默认视为 0 虽无害，但通常意味着漏写）。`,
          filePath: file.path,
          line: fn.startLine,
          key: `${MESSAGECHECK_RULE}|noreturn|${fn.name}|${file.path}`,
        });
      }
    }
    return issues;
  },
};

/* ------------- 规则 5：口上函数调用槽覆盖（签名槽 vs 路由转发） ------------- */

const CALL_SLOT_RULE = 'eratw.kojo-call-slot-coverage';

/**
 * 从函数形参表统计声明槽：`ARG`/`ARG:n` → 数值槽；`ARGS`/`ARGS:n` → 字符串槽。
 * **必须先判 ARGS**（前缀包含 ARG，否则字符串槽会被误计为数值槽）。
 * 非 ARG/ARGS 形参（如 `OVERRIDE_TARGET`）不参与——它们不属于"转发实参"模型。
 */
function declaredSlotCounts(params: readonly ErbParam[]): { int: number; str: number } {
  let int = 0;
  let str = 0;
  for (const p of params) {
    const name = p.name.toUpperCase();
    if (name === 'ARGS' || /^ARGS:\d+$/.test(name)) str++;
    else if (name === 'ARG' || /^ARG:\d+$/.test(name)) int++;
  }
  return { int, str };
}

/**
 * 分区单元的越界记录：`[原名, 归一化名, 定义行, characterNo|null, family, 声明数值槽, 声明字符串槽, 转发数值槽, 转发字符串槽]`。
 * 外部输入（协议）的**判定结果也进单元**——允许的前提是 `key()` 摘要了路由表内容：
 * 路由一变 key 变 ⇒ 全部单元作废重算（fail-closed），绝不出现"旧协议的单元 × 新协议"。
 */
type CallSlotUnit = Array<readonly [string, string, number, number | null, string, number, number, number, number]>;

/**
 * 口上函数调用槽覆盖校验：**签名声明槽** vs **路由转发实参槽**。
 *
 * 路由层（KOJO_MESSAGE.ERB）按**家族模板**转发实参——如 SPEVENT 家族
 * `TRYCALLFORM …_SPEVENT_K{…}_{ARG:1}(ARG:3,ARG:4)` 转发 2 个数值槽。
 * 若某口上函数声明的槽数多于该家族被转发的槽数，多出的槽在任何调用路径上都
 * 拿不到转发值，**永远是引擎默认 0 / 空串**（声明了却收不到，作者意图落空）。
 *
 * 覆盖判定按**存在性**：一个函数名可能被多条路由模板接纳（如
 * `_EVENT_K…_CHILD_RAISING_…` 既命中 `_CHILD_%ARGS:1%`，也命中通用
 * `_EVENT_K…_%ARGS:1%`）。只有当**任何**匹配模板都不转发该槽时才算"永远收默认值"
 * （`maxForwardedSlotsFor` 的逐类最大值语义）——**宁可漏报不可误报**。
 *
 * 依据：`call-protocol.ts` 路由表解析（家族 → 转发槽位语义）+
 * `erb-parser` 函数签名解析（`ErbFunction.params`）。
 *
 * 降级（与回放面板的协议降级同源，绝不猜测）：
 * - `getProtocol()` 返回 undefined（路由表缺失 / 读取失败）→ 不产出问题；
 * - 协议**不认识**该函数名（非路由可达家族）→ 跳过，不归本规则管。
 */
export function createCallSlotCoverageRule(getProtocol?: () => EratwCallProtocol | undefined): ConventionRule {
  /** 越界判定的唯一实现（`check` 全量路径与 `partition.fileUnit` 共用 ⇒ 两路产出构造性同形） */
  const offenderOf = (
    protocol: EratwCallProtocol,
    fn: { name: string; normalizedName: string; startLine: number; filePath: string; params: readonly ErbParam[] },
  ): CallSlotUnit[number] | null => {
    const m = parseKojoFamily(fn.name);
    // 协议模板统一形如 `M_KOJO%口上名%_家族_K…`，口上名段要求**非空**
    // （`.+`）。空口上名函数（如 `M_KOJO_EVENT_K1_x`）协议无法可靠归属
    // （会被更短的家族模板误配）——跳过，绝不据歧义匹配产出误报。
    if (!m || m.family === '') return null;
    const fwd = protocol.maxForwardedSlotsFor(fn.name);
    if (!fwd) return null; // 协议不认识 → 非路由可达家族
    const declared = declaredSlotCounts(fn.params);
    if (declared.int <= fwd.int && declared.str <= fwd.str) return null;
    return [fn.name, fn.normalizedName, fn.startLine, m.characterNo, m.family, declared.int, declared.str, fwd.int, fwd.str];
  };
  const issueOf = (o: CallSlotUnit[number], filePath: string): ConventionIssue => {
    const parts: string[] = [];
    if (o[5] > o[7]) parts.push(`数值槽 声明 ${o[5]} / 转发 ${o[7]}`);
    if (o[6] > o[8]) parts.push(`字符串槽 声明 ${o[6]} / 转发 ${o[8]}`);
    return {
      ruleId: CALL_SLOT_RULE,
      severity: 'warning',
      message:
        `「${o[0]}」的签名槽未被路由覆盖（${parts.join('，')}）：` +
        `多出的槽在调用时永远收到引擎默认值（数值 0 / 字符串空串），声明无效。`,
      filePath,
      line: o[2],
      characterNo: o[3] ?? undefined,
      family: o[4] || undefined,
      key: `${CALL_SLOT_RULE}|${o[1]}`,
    };
  };
  return {
    id: CALL_SLOT_RULE,
    description: '口上函数签名槽未被路由转发覆盖（多出的参数槽永远收引擎默认 0/空串）',
    severity: 'warning',
    source: 'KOJO_MESSAGE.ERB 路由表（call-protocol.ts）+ erb-parser 函数签名解析（ErbFunction.params）',
    partition: {
      key(): string {
        const protocol = getProtocol?.();
        return protocol ? `r${protocol.routeDigest ?? 'nodigest'}` : 'none';
      },
      fileUnit(_ctx, file): CallSlotUnit | undefined {
        const protocol = getProtocol?.();
        if (!protocol) return undefined; // 协议缺失 ⇒ 本轮无结论（降级不产问题，也不缓存）
        const out: CallSlotUnit = [];
        for (const fn of file.functions) {
          const o = offenderOf(protocol, fn);
          if (o) out.push(o);
        }
        return out;
      },
      combine(_ctx, entries): ConventionIssue[] {
        const issues: ConventionIssue[] = [];
        for (const e of entries) {
          for (const o of e.unit as CallSlotUnit) issues.push(issueOf(o, e.file.path));
        }
        return issues;
      },
      isUnit(v): boolean {
        return (
          Array.isArray(v) &&
          v.every(
            (t) =>
              Array.isArray(t) &&
              t.length === 9 &&
              typeof t[0] === 'string' &&
              typeof t[1] === 'string' &&
              typeof t[2] === 'number' &&
              (t[3] === null || typeof t[3] === 'number') &&
              typeof t[4] === 'string' &&
              typeof t[5] === 'number' &&
              typeof t[6] === 'number' &&
              typeof t[7] === 'number' &&
              typeof t[8] === 'number',
          )
        );
      },
    },
    check(ctx: ConventionCheckContext): ConventionIssue[] {
      const protocol = getProtocol?.();
      if (!protocol) return [];
      const issues: ConventionIssue[] = [];
      for (const file of ctx.index.files.values()) {
        for (const fn of file.functions) {
          const o = offenderOf(protocol, fn);
          if (o) issues.push(issueOf(o, fn.filePath));
        }
      }
      return issues;
    },
  };
}

/* ---------------------------- 汇总 ---------------------------- */

/**
 * 构造 eraTW 约定规则集（供 `GameAdapter.conventions` 使用）。
 * `getProtocol` 为可选的调用协议提供者（适配器在 loadProject 时解析路由表后注入）；
 * 缺省 → 覆盖规则降级（不产出问题）。
 */
export function createEratwConventions(getProtocol?: () => EratwCallProtocol | undefined): readonly ConventionRule[] {
  return [
    kxPlaceholderRule,
    kojoCompletenessRule,
    formTripleSymbolRule,
    messageCheckStructureRule,
    createCallSlotCoverageRule(getProtocol),
    eraTwAuditFindingRule,
    variableBoundsRule,
    engineLineChecksRule,
  ];
}

/* --------------------- 规则 6：编译器符号审计快照 --------------------- */

/**
 * eraTW 编译器审计读数（`erbcc audit`）→ 约定诊断规则。
 *
 * ## 为什么是"离线读数"而不是把编译器塞进来
 *
 * 语义权威在 JVM：`SymbolLinkAudit.kt:29-46` 的八类 `FindingKind` 依赖运行期命名空间
 * （CSV 系统变量表 + 全局/私有 `#DIM` 安装 + 解析期 `SymbolUses`），Rust 腿
 * `tools/erbcc-rs/src/audit.rs` 只是确定性 TSV 写出层。编辑器跑在 Tauri 壳里，
 * 起 JVM 不现实 —— 所以走与 `kojo-vocab` / `eratw-adapter` 事实数据同一套路：
 * **离线产出确定性读数、编辑器侧只读消费**。
 *
 * 数据叶子 `audit-findings.data.ts` 由 `tools/gen-erb-audit-findings.mjs` 生成，经**动态
 * import** 装载（不进 ps10 开机图）。每条文件项带正文指纹：运行时读到的正文变了就
 * **整文件不出诊断** —— 离线快照绝不能变成作者改完代码后的陈旧波浪线（宁可漏报不可误报）。
 *
 * ## 口径锚（逐条对拍，不许自创）
 *
 * - TSV 七列 `kind/file/function/line/name/detail/count` = `SymbolLinkAudit.kt:91` /
 *   `tools/erbcc-rs/src/audit.rs:24`；`file` 是语料根下相对路径（正斜杠）；
 * - `line` 是**0 基语句行号**，`-1` = 定位不到（`:258` 的私有 `#DIM` 拒绝项）⇒
 *   本模块唯一一处 `+1` 换成契约的 1 基；`-1` 整文件级诊断（不给 `line`）；
 * - `blocking` 位 = `SymbolLinkAudit.kt:29-46`：前七类 `true`（运行期必红），
 *   只有 `COMPILE_DIM_WARNING` 是 `false`（原版 `ParserMediator.Warn(…, 2)` 只告警）⇒
 *   前七类 `error`、最后一类 `info`，三档如实不降级；
 * - `count` = 同一使用点里的出现次数（`SymbolUses.kt:51-52`），进文案不进 key
 *   （出现次数变化不应造出"新问题"）。
 */

/** 与生成器 `KINDS` 数组逐位同序（序号是数据行第 0 列，改序必须重跑生成器） */
export const AUDIT_FINDING_KINDS = [
  'VAR_UNBOUND',
  'VAR_TYPE_MISMATCH',
  'VAR_DIM_MISMATCH',
  'KEYWORD_UNBOUND',
  'KEYWORD_USER_VAR',
  'PRIVATE_DIM_REJECTED',
  'GLOBAL_DIM_REJECTED',
  'COMPILE_DIM_WARNING',
] as const;

export type AuditFindingKind = (typeof AUDIT_FINDING_KINDS)[number];

/** 八类的中文短名与严重度（依据逐条见 `SymbolLinkAudit.kt:29-46` 的注释） */
export const AUDIT_KIND_META: Readonly<
  Record<AuditFindingKind, { readonly label: string; readonly severity: 'error' | 'info' }>
> = {
  VAR_UNBOUND: { label: '未绑定变量', severity: 'error' },
  VAR_TYPE_MISMATCH: { label: '变量类型不符', severity: 'error' },
  VAR_DIM_MISMATCH: { label: '变量维度不符', severity: 'error' },
  KEYWORD_UNBOUND: { label: '字符串下标未定义', severity: 'error' },
  KEYWORD_USER_VAR: { label: '用户变量缺索引表', severity: 'error' },
  PRIVATE_DIM_REJECTED: { label: '私有 #DIM 注册被拒', severity: 'error' },
  GLOBAL_DIM_REJECTED: { label: '全局 #DIM 安装被拒', severity: 'error' },
  COMPILE_DIM_WARNING: { label: '#DIM 编译告警', severity: 'info' },
};

/** 数据行：`[kind序号, functionKey, 0基行号, name, detail, count]` */
type AuditFindingRow = readonly [number, string, number, string, string, number];
interface AuditFileEntry {
  readonly s: string;
  readonly r: readonly AuditFindingRow[];
}
type AuditFiles = Readonly<Record<string, AuditFileEntry>>;

const RULE_ID = 'eratw.audit-findings';

/** 动态 import 只装载一次；失败不缓存成"空数据"（下次校验还有机会） */
let dataPromise: Promise<AuditFiles> | null = null;
function loadAuditFiles(): Promise<AuditFiles> {
  dataPromise ??= import('./audit-findings.data').then((m) => m.AUDIT_FILES as AuditFiles);
  dataPromise.catch(() => {
    dataPromise = null;
  });
  return dataPromise;
}

/**
 * 项目里的绝对路径 → TSV 的 file 列（语料根相对路径，正斜杠、大写归一）。
 * 兼容两种项目根：游戏根（其下有 `ERB/`）与 ERB 目录本身。
 */
export function auditPathOf(ctx: ConventionCheckContext, file: ErbFile): string {
  const p = file.path.replace(/\\/g, '/');
  const root = ctx.project.rootDir.replace(/\\/g, '/').replace(/\/$/, '');
  let rel = p.startsWith(`${root}/`) ? p.slice(root.length + 1) : p;
  if (/^ERB\//i.test(rel)) rel = rel.slice(4);
  return rel.replace(/^\.\//, '').toUpperCase();
}

/** 一条读数 → 一条契约问题；行号换算只在这里发生一次 */
export function issueOf(row: AuditFindingRow, filePath: string, rel: string): ConventionIssue | null {
  const [ki, fn, line0, name, detail, count] = row;
  const kind = AUDIT_FINDING_KINDS[ki];
  if (!kind) return null; // 数据契约生成器已在源头拒收表外 kind；这里是第二道
  const meta = AUDIT_KIND_META[kind];
  const where = fn ? `（@${fn}）` : '';
  const times = count > 1 ? `〔同点 ${count} 次〕` : '';
  return {
    ruleId: `${RULE_ID}.${kind.toLowerCase()}`,
    severity: meta.severity,
    message: `编译器审计 · ${meta.label}「${name}」${where}：${detail}${times}`,
    filePath,
    // 0 基 → 1 基的唯一换算点；-1 = 定位不到 ⇒ 整文件级诊断
    ...(line0 >= 0 ? { line: line0 + 1 } : {}),
    key: `${RULE_ID}|${kind}|${rel}|${line0}|${name}|${fn}`,
  };
}

/**
 * eraTW 符号审计规则（`scope: 'file'`）。
 *
 * 逐文件结论由指纹门保证新鲜：正文与快照指纹不符（作者改过）或文件不在快照里 ⇒
 * 返回空数组（**这一文件没有结论**，不是"没问题"的断言 —— 引擎仍会把它当成该规则
 * 的逐文件结论缓存，但下一次编辑会重算；见 `checkFile` 契约）。
 *
 * `dataProvider` 可注入 —— 测试据此覆盖真实快照里当期为零的 kind（8 类全谱），
 * 生产装配走默认的动态 import 数据叶子（不进开机图）。
 */
export function createEratwAuditFindingRule(
  dataProvider: () => Promise<AuditFiles> = loadAuditFiles,
): ConventionRule {
  return {
    id: RULE_ID,
    description: 'eraTW 编译器符号审计快照（8 类 Finding：未绑定/类型/维度/关键字/DIM 注册/编译告警）',
    severity: 'error',
    source:
      'SymbolLinkAudit.kt:29-46（FindingKind 八类 + blocking 位）与 :89-104（TSV 七列 / 0 基行号）',
    scope: 'file',
    async checkFile(ctx, file): Promise<ConventionIssue[]> {
      const files = await dataProvider();
      const rel = auditPathOf(ctx, file);
      const entry = files[rel];
      if (!entry) return [];
      const text = await ctx.readFile(file.path);
      if (stableHash(normalizeEol(text)) !== entry.s) return [];
      const issues: ConventionIssue[] = [];
      for (const row of entry.r) {
        const issue = issueOf(row, file.path, rel);
        if (issue) issues.push(issue);
      }
      return issues;
    },
  };
}

export const eraTwAuditFindingRule = createEratwAuditFindingRule();

/* --------------------- 规则 7：变量字面下标越界（尺寸按游戏 CSV 覆盖） --------------------- */

/** 约定面板 / 诊断码表共用的规则 id（生产方单一字面量） */
export const VARIABLE_BOUNDS_RULE_ID = 'erb.variable-bounds';

/**
 * eraTW 变量下标越界规则（`scope: 'project'`）。
 *
 * 实现与 119 条引擎尺寸表经**动态 import** 装载（不进 PS-10 开机图），与审计规则同模式。
 * 领域知识全在 eraTW 侧：出厂尺寸取 eratw `specs/variables.yaml`（逐条 C# 行锚），
 * 实读尺寸先被游戏的 `CSV/VariableSize.csv` 覆盖——CB-002 实证照出厂判会造出
 * 12,825 条 `CFLAG:*:1000` 假缺陷。动态下标（SPLIT/TEMP_ID 一类）一律 fail-open。
 */
export const variableBoundsRule: ConventionRule = {
  id: VARIABLE_BOUNDS_RULE_ID,
  description: '变量字面下标越界（引擎尺寸先按游戏 CSV/VariableSize.csv 覆盖；动态下标不判）',
  severity: 'warning',
  source: 'eratw specs/variables.yaml（VariableData.cs / ConstantData.cs 锚）；CB-002/007/014',
  scope: 'project',
  async check(ctx: ConventionCheckContext): Promise<ConventionIssue[]> {
    const { checkVariableBounds } = await import('./variable-bounds-impl');
    return checkVariableBounds(ctx);
  },
};

/* --------------------- 规则 8：引擎词法/字面实参相位检查 --------------------- */

/** 约定面板 / 诊断码表共用的规则 id（生产方单一字面量） */
export const ENGINE_LINE_CHECKS_RULE_ID = 'erb.engine-line-checks';

/**
 * 引擎原话相位检查（`scope: 'project'`，实现动态 import 不进 PS-10 图）：
 * - 赋值位 `==`（引擎 level 0 提示照常按 = 执行）→ info
 * - SETCOLOR/SETBGCOLOR 三值形态字面分量越界（第 4 实参=整值形态不查）、
 *   ASSERT 字面量 0（非 debug 也抛）→ error
 * 语料 4,371 文件全量 0 命中（eraTW 作者没写过这几类引擎会说话的行）。
 */
export const engineLineChecksRule: ConventionRule = {
  id: ENGINE_LINE_CHECKS_RULE_ID,
  description: '引擎词法与字面实参相位（== 赋值位提示；SETCOLOR/ASSERT 字面量越界）',
  severity: 'warning',
  source:
    'eratw LineParser.kt / StatementExecutor.kt；spec LogicalLineParser.cs:548-554、Process.cs:1409-1439 / 1790-1795',
  scope: 'project',
  async check(ctx: ConventionCheckContext): Promise<ConventionIssue[]> {
    const { checkEngineLineChecks } = await import('./engine-line-checks-impl');
    return checkEngineLineChecks(ctx);
  },
};
