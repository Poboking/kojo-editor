/**
 * 变量字面下标越界规则（P1-4）——只判**可证常量下标**，动态下标一律 fail-open。
 *
 * 真值与三条铁律：
 *
 * 1. **出厂值不是实读值**。`variables.yaml` 的 `size` 是引擎出厂尺寸；
 *    `CSV/VariableSize.csv` 可改（`ConstantData.cs:309-551`）。eraTW 实测：
 *    `CFLAG` 出厂 1000 → CSV 10000，语料 `CFLAG:<角色>:1000` 有 12,825 处；
 *    照出厂判就是一万多条假缺陷。规则**先读游戏 CSV，再判界**。
 * 2. **只判常量折叠的下标**。4.981 fork 把 1 维内置数组换成字典背板
 *    （`variables.yaml::array_semantics.sparse_1d_backplane`）：运行期动态下标越界
 *    不抛，执行前 Restructure 只对折成 SingleTerm 的实参调 CheckElement。
 *    故 `ITEMNAME:ARG` / `TEMP_STR:TEMP_ID` 一律不判——那不是漏，是引擎语义。
 * 3. **只对全局声明的用户数组判界**。函数内 `#DIM` 是调用栈局部，跨函数同名互不相干；
 *    拿 A 函数的尺寸去判 B 函数的同名下标就是造缺陷。
 *
 * 病灶自证：CB-002（ITEMNAME 4.981=1200 / 4.980=1000，混装包崩）、
 * CB-007（`#DIM CONST MAXPANTS=34` + `PANTS_TEMP:…:35`）、
 * CB-014（SPLIT 截断 + 动态 TEMP_ID，**必须不报**）。
 *
 * 文案取引擎官方键 `OoRVarArg`（`error-texts.yaml` zhs 原话），不另造说法。
 */
import type { ConventionCheckContext, ConventionIssue } from '@kojo/plugin-api';
import { erbCodeBodyOf, formatEngineErrorText, isErbCommentLine } from '@kojo/plugin-api';
import { splitEolLines } from '@kojo/plugin-api/eol';
import { ERB_VARIABLE_SIZES, type ErbVariableSizeEntry } from './data/variable-sizes';

export const VARIABLE_BOUNDS_RULE_ID = 'erb.variable-bounds';

/** CSV 尺寸覆盖：`CSV/VariableSize.csv`，只认整行 `NAME,size`，大小写敏感（引擎侧 nameDic 口径） */
function parseVariableSizeCsv(text: string): ReadonlyMap<string, number> {
  const out = new Map<string, number>();
  for (const raw of text.replace(/^\uFEFF/, '').split(/\r?\n/)) {
    const line = raw.replace(/^\s*;.*$/, '').trim();
    if (!line) continue;
    const m = /^([A-Za-z_][A-Za-z_0-9]*)\s*,\s*(\d+)\s*$/.exec(line);
    if (m) out.set(m[1]!, Number(m[2]));
  }
  return out;
}

/** 引擎实读尺寸 = 出厂兜底 + CSV 覆盖（只覆盖最后一维；多维尺寸口径不自造） */
function resolvedSizes(entry: ErbVariableSizeEntry, csv: ReadonlyMap<string, number>): readonly number[] {
  // CSV 名字表的出厂值随 MaxDataList 槽位（各名字不同）；快照没给逐条出厂值时
  // **不猜**，只在游戏 CSV 明确声明后才判——无 CSV ⇒ fail-open。
  const base = entry.sizes;
  const override = csv.get(entry.name);
  if (base.length === 0) return override === undefined ? [] : [override];
  if (base.length !== 1) return base;
  return override === undefined ? base : [override];
}

/**
 * 可见代码行（与 erb-parser `visibleCodeLines` 同判据：代码前缀尺、SKIP 块、注释
 * 全走 plugin-api 的单一定义；由 `variable-bounds.test.ts` 对拍两实现，防漂移）。
 */
export interface VisibleLine {
  readonly line: number;
  readonly code: string;
  /** 注释尾已剥、**双引号字符串内容保留**的代码体——给需要读实参名的检查
   *  （ARRAYCOPY 等）；`code` 的字符串已剥成 ""，两字段判据同源不漂移。 */
  readonly rawCode: string;
}
export function visibleLines(
  text: string,
  /** 极便宜的**整行原文**预筛（2026-12-08 真实语料批）：返回 false 的行连 `trim`/前缀尺都不跑。
   * 调用方必须自己保证 `[SKIPSTART]` / `[SKIPEND]` 这类状态行不会被筛掉，否则跳过区间会错位。 */
  keepRaw?: (raw: string) => boolean,
): readonly VisibleLine[] {
  const out: VisibleLine[] = [];
  let inSkip = false;
  // 切行走契约层单一实现（2026-12-08）：`replace(/\r\n?/g,'\n').split('\n')` 在 CRLF 文件上
  // 是一趟整文替换（ConsString 绳索）+ 一趟切分；`splitEolLines` 直接按分隔符集切一次，
  // 元素逐位相等（`plugin-api/tests/eol.test.ts` 钉死），无 `\r` 时两者同为零拷贝。
  const lines = splitEolLines(text);
  for (let i = 0; i < lines.length; i++) {
    const original = lines[i]!;
    if (keepRaw !== undefined && !keepRaw(original)) continue;
    // 与 erb-parser::visibleCodeLines 共用 plugin-api 的代码前缀尺（`;!;` / `;#;` 后是真代码）
    const raw = original.trim();
    const trimmed = erbCodeBodyOf(raw);
    if (inSkip) {
      if (trimmed === '[SKIPEND]') inSkip = false;
      continue;
    }
    if (trimmed === '[SKIPSTART]') {
      inSkip = true;
      continue;
    }
    if (!trimmed || isErbCommentLine(trimmed) || trimmed.startsWith('#') || trimmed.startsWith('$')) continue;
    // 整行 @FUNC 定义不判；注释尾巴与双引号字符串内容不判
    if (trimmed.startsWith('@')) continue;
    // 两条 `replace` 都只在真含目标字符时才会改动字符串（`String.prototype.replace` 无命中
    // 时返回入参本身），故先探一次 `indexOf` 再决定要不要跑正则——110 万行里绝大多数
    // 行既没有 `;` 也没有 `"`，这两枚正则的逐行执行就是白烧（2026-12-08 冷路径批）。
    const rawCode = trimmed.indexOf(';') < 0 ? trimmed : trimmed.replace(/;.*$/, '');
    const code = rawCode.indexOf('"') < 0 ? rawCode : rawCode.replace(/"(?:[^"\\]|\\.)*"/g, '""');
    if (code) out.push({ line: i + 1, code, rawCode });
  }
  return out;
}

/** 全局用户 `#DIM` 数组的尺寸（CONST 先收，声明第二参再解析） */
interface UserDim {
  readonly name: string;
  readonly dim: number;
  readonly sizes: readonly number[];
  readonly source: string;
}

interface PendingDim {
  readonly name: string;
  readonly dim: number;
  readonly token: string;
  readonly source: string;
}

function collectUserDims(
  ctx: ConventionCheckContext,
  texts: ReadonlyMap<string, string>,
): ReadonlyMap<string, UserDim> {
  // 2026-12-08 真实语料批：改前是**两遍全文**——先 `matchAll(/^#DIM CONST.../gim)` 扫
  // 176 MB，再 `splitEolLines` 切出 297 万行、每行 `replace` + 正则。真盘实测 2210ms。
  // 现在只走一遍换行偏移：原文没有 `#DIM` 字样的行连 `trim` 都不做；CONST 先收进表，
  // 普通声明先攒着（CONST 可能写在声明之后），最后统一解析。语义逐位不变。
  const consts = new Map<string, number>();
  const pending: PendingDim[] = [];
  for (const [filePath, text] of texts) {
    const fns = ctx.index.files.get(filePath)?.functions ?? [];
    let line = 1;
    let start = 0;
    for (;;) {
      const nl = text.indexOf('\n', start);
      const end = nl < 0 ? text.length : nl;
      const original = text.slice(start, end);
      if (original.indexOf('#DIM') >= 0) {
        const ln = original.replace(/\s*;.*$/, '').trim();
        if (/^#DIM/i.test(ln)) {
          const cm = /^#DIM\s+CONST\s+([A-Za-z_][A-Za-z_0-9]*)\s*=\s*(\d+)\b/i.exec(ln);
          if (cm !== null) {
            const n = Number(cm[2]);
            if (n > 0) consts.set(cm[1]!.toUpperCase(), n);
          } else if (!fns.some((fn) => line >= fn.startLine && line <= fn.endLine)) {
            // 函数体内的 #DIM 是局部：跳过（跨函数同名不可共判）
            const m = /^#DIM\s+(?:CHARADATA\s+|GLOBAL\s+|SAVEDATA\s+|STATIC\s+|DYNAMIC\s+|CONST\s+|REF\s+)*([A-Za-z_][A-Za-z_0-9]*)\s*,\s*([^,\s]+)/i.exec(ln);
            if (m !== null) {
              pending.push({
                name: m[1]!.toUpperCase(),
                dim: /^#DIM\s+CHARADATA\b/i.test(ln) ? 2 : 1,
                token: m[2]!,
                source: `${filePath}:${line}`,
              });
            }
          }
        }
      }
      if (nl < 0) break;
      start = nl + 1;
      line++;
    }
  }
  const out = new Map<string, UserDim>();
  for (const p of pending) {
    const direct = /^\d+$/.test(p.token) ? Number(p.token) : consts.get(p.token.toUpperCase());
    if (direct === undefined || direct <= 0 || out.has(p.name)) continue;
    out.set(p.name, {
      name: p.name,
      dim: p.dim,
      sizes: [direct],
      source: p.source,
    });
  }
  return out;
}

/**
 * 两条判据正则（**保留为对拍基准**，见 {@link scanBounds}）。
 *
 * 生产路径已换成手写扫描器：这两条交替正则各有 160+ 个名字分支，V8 要在每一行上
 * 跑一次大 DFA；合成 45.6 MB / 110 万行实测两条正则独占 1.7 s（`variable-bounds`
 * 整条规则的 56%）。扫描器只做"找冒号 → 向前取极大单词段 → 查表"，等价性由
 * `variable-bounds.scan.test.ts` 以这两条正则为参照实现钉死。
 */
export function buildBoundsRegex(
  entries: readonly ErbVariableSizeEntry[],
  userDims: ReadonlyMap<string, UserDim>,
) {
  const globals: string[] = [];
  const charas: string[] = [];
  const user1: string[] = [];
  const user2: string[] = [];
  for (const e of entries) (e.dim === 1 ? globals : charas).push(e.name);
  for (const d of userDims.values()) (d.dim === 1 ? user1 : user2).push(d.name);
  const alt = (names: string[]) => (names.length ? names.join('|') : '(?!)');
  return {
    global: new RegExp(`(?<![:\\w])(${alt([...globals, ...user1])}):(\\d+|-\\d+)(?![:\\d])`, 'gi'),
    chara: new RegExp(`(?<![:\\w])(${alt([...charas, ...user2])}):(\\d+):(\\d+)(?![:\\d])`, 'gi'),
  };
}

/** 一行里的可证常量下标命中（{@link scanBounds} 的产出） */
export interface BoundsHit {
  /** 0 = 角色数组（判第 2 参）· 1 = 全局数组（判第 1 参） */
  readonly kind: 0 | 1;
  readonly name: string;
  readonly value: number;
}

const CH_COLON = 0x3a;
const CH_MINUS = 0x2d;

/** JS 正则 `\w` 同集（ASCII 字母 / 数字 / 下划线）——名字尺必须与判据正则逐字对齐 */
function isWordCode(c: number): boolean {
  return (c >= 0x30 && c <= 0x39) || (c >= 0x41 && c <= 0x5a) || (c >= 0x61 && c <= 0x7a) || c === 0x5f;
}
function isDigitCode(c: number): boolean {
  return c >= 0x30 && c <= 0x39;
}

/**
 * 手写扫描：一行里所有「已知变量名 + 字面下标」形态（2026-12-08 冷路径批）。
 *
 * 与 {@link buildBoundsRegex} 的两条正则**逐位等价**（`variable-bounds.scan.test.ts`
 * 以那两条正则为参照实现随机对拍）：
 *
 * - 名字 = 冒号前的**极大**单词段（`\w` 同集）——正则的 `(?<![:\w])` 恰好要求名字起点
 *   左侧不是单词字符，极大段天然满足；左侧是 `:` 时正则拒绝，这里显式同判；
 * - 全局形态 `NAME:-?\d+`，其后一位不得是 `:`（正则 `(?![: \d])` 的另一半由"数字段极大"
 *   保证，不必再判数字）；
 * - 角色形态 `NAME:\d+:\d+`（首参无负号，与正则的 `(\d+)` 一致），末位同样不得是 `:`；
 * - 名字在 `sizes` 里的 `dim` 决定它属于哪一族：`dim === 1` 只走全局形态，其余只走
 *   角色形态——与 `buildRegex` 的 `e.dim === 1 ? globals : charas` 同一分族；
 * - 产出顺序：先该行的全部角色命中、后全部全局命中（与 `check` 先跑 `re.chara`
 *   再跑 `re.global` 同序）。
 *
 * 无冒号 ⇒ 返回 `null`（调用方直接跳过整行，不再分配数组）。
 */
export function scanBounds(code: string, sizes: ReadonlyMap<string, UserDim>): BoundsHit[] | null {
  let at = code.indexOf(':');
  if (at < 0) return null;
  const len = code.length;
  let charaHits: BoundsHit[] | null = null;
  let globalHits: BoundsHit[] | null = null;
  while (at >= 0) {
    // 名字：从冒号往前取极大单词段
    let ns = at;
    while (ns > 0 && isWordCode(code.charCodeAt(ns - 1))) ns--;
    if (ns === at || (ns > 0 && code.charCodeAt(ns - 1) === CH_COLON)) {
      at = code.indexOf(':', at + 1);
      continue;
    }
    const dim = sizes.get(code.slice(ns, at).toUpperCase());
    if (dim === undefined) {
      at = code.indexOf(':', at + 1);
      continue;
    }
    const name = code.slice(ns, at);

    if (dim.dim === 1) {
      // 全局形态：NAME:-?\d+，后一位不得是 `:`
      let ds = at + 1;
      if (ds < len && code.charCodeAt(ds) === CH_MINUS) ds++;
      let de = ds;
      while (de < len && isDigitCode(code.charCodeAt(de))) de++;
      if (de > ds && (de === len || code.charCodeAt(de) !== CH_COLON)) {
        (globalHits ??= []).push({ kind: 1, name, value: Number(code.slice(at + 1, de)) });
      }
    } else {
      // 角色形态：NAME:\d+:\d+（首参无负号），末位不得是 `:`
      let c1e = at + 1;
      while (c1e < len && isDigitCode(code.charCodeAt(c1e))) c1e++;
      if (c1e > at + 1 && c1e < len && code.charCodeAt(c1e) === CH_COLON) {
        const c2s = c1e + 1;
        let c2e = c2s;
        while (c2e < len && isDigitCode(code.charCodeAt(c2e))) c2e++;
        if (c2e > c2s && (c2e === len || code.charCodeAt(c2e) !== CH_COLON)) {
          (charaHits ??= []).push({ kind: 0, name, value: Number(code.slice(c2s, c2e)) });
        }
      }
    }
    at = code.indexOf(':', at + 1);
  }
  if (charaHits === null) return globalHits;
  if (globalHits === null) return charaHits;
  for (const h of globalHits) charaHits.push(h);
  return charaHits;
}

/**
 * 一次性取回一批 ERB 正文（**跨文件规则**共用；顺序 = 入参顺序）。
 *
 * 宿主给了 `ctx.readFiles`（批量通道，一趟 IPC / 一次 `readFilesRaw`）就走它；没给就退回
 * 限并发的逐文件 `readFile`（32 路——比串行 2,285 趟快一个数量级，又不至于把宿主打爆）。
 * 读失败的路径**不出现在结果里**（与旧写法 `try { texts.set(...) } catch {}` 同语义：
 * 索引里有、此刻读不到 ⇒ 跳过该文件，不拿猜测补位）。
 *
 * 返回 `Map` 的插入顺序 = `paths` 顺序（并行填充后按序装桶）——`collectUserDims`
 * 的"同名声明首个生效"与 `source` 归属都依赖这个顺序，不能因为并行而漂。
 */
export async function readTextsInOrder(
  ctx: ConventionCheckContext,
  paths: readonly string[],
): Promise<Map<string, string>> {
  const out = new Map<string, string>();
  if (paths.length === 0) return out;
  const slots: Array<string | null> = new Array(paths.length).fill(null);
  if (ctx.readFiles) {
    const got = await ctx.readFiles(paths).catch(() => null);
    if (got !== null) {
      for (let i = 0; i < paths.length; i++) {
        const t = got[i];
        if (typeof t === 'string') slots[i] = t;
      }
    } else {
      // 批量通道整体失败 ⇒ 退回逐文件（旧行为），不把一次 IO 故障编造成"全库读不到"
      await readEachConcurrently(ctx, paths, slots);
    }
  } else {
    await readEachConcurrently(ctx, paths, slots);
  }
  for (let i = 0; i < paths.length; i++) {
    const t = slots[i];
    if (t !== null && t !== undefined) out.set(paths[i]!, t);
  }
  return out;
}

/** 逐文件读的限并发兜底（32 路；`slots` 就地填充） */
async function readEachConcurrently(
  ctx: ConventionCheckContext,
  paths: readonly string[],
  slots: Array<string | null>,
): Promise<void> {
  const CONCURRENCY = 32;
  let cursor = 0;
  const worker = async (): Promise<void> => {
    for (;;) {
      const i = cursor++;
      if (i >= paths.length) return;
      try {
        slots[i] = await ctx.readFile(paths[i]!);
      } catch {
        // 读不到 ⇒ 留 null（调用方跳过），与旧写法同语义
      }
    }
  };
  await Promise.all(Array.from({ length: Math.min(CONCURRENCY, paths.length) }, worker));
}

function oor(key: 'OoRVarArg' | 'OoRCharaVar', name: string, argIndex: number, value: number, limit: number, source: string): string {
  return (
    formatEngineErrorText(key, [name, String(argIndex), String(value)]) +
    `——实读尺寸 ${limit}（${source}），静态可证的字面下标越界会在装载期/执行前抛 CodeEE。`
  );
}

export async function checkVariableBounds(ctx: ConventionCheckContext): Promise<ConventionIssue[]> {
    const root = ctx.project.rootDir;
    let csv = new Map<string, number>();
    try {
      const text = await ctx.readFile(`${root}/CSV/VariableSize.csv`.replace(/\\/g, '/'));
      csv = new Map(parseVariableSizeCsv(text));
    } catch {
      // 游戏没有这张表 ⇒ 全用出厂值（引擎同口径）。读不到不是错误，不产诊断。
    }

    const erbPaths: string[] = [];
    for (const filePath of ctx.index.files.keys()) {
      if (/\.(erb|erh)$/i.test(filePath)) erbPaths.push(filePath);
    }
    const texts = await readTextsInOrder(ctx, erbPaths);
    const userDims = collectUserDims(ctx, texts);
    const sizes = new Map<string, UserDim>();
    for (const e of ERB_VARIABLE_SIZES) {
      sizes.set(e.name, {
        name: e.name,
        dim: e.dim,
        sizes: resolvedSizes(e, csv),
        source: csv.has(e.name) ? 'CSV/VariableSize.csv' : '引擎出厂值',
      });
    }
    for (const [name, d] of userDims) sizes.set(name, d);

    const issues: ConventionIssue[] = [];
    for (const [filePath, text] of texts) {
      // 两条扫描判据都要求代码体里出现冒号；原文没有冒号的行必零命中。
      // `[` 一并放过，保证 [SKIPSTART]/[SKIPEND] 的状态机不会因预筛错位。
      for (const { line, code } of visibleLines(text, (raw) => raw.indexOf(':') >= 0 || raw.indexOf('[') >= 0)) {
        // 手写扫描（2026-12-08 冷路径批）：替代两条 160+ 分支的交替正则。
        // 行内无冒号直接返回 null（43% 的行走到这里就结束，不分配任何数组）。
        const hits = scanBounds(code, sizes);
        if (hits === null) continue;
        for (const hit of hits) {
          const d = sizes.get(hit.name.toUpperCase());
          if (!d) continue;
          const n = hit.value;
          if (hit.kind === 0) {
            // 角色数组：第 1 参是角色号（运行期，不判），第 2 参才是槽
            if (d.sizes.length !== 1) continue;
            const limit = d.sizes[0]!;
            if (n < limit) continue;
            issues.push({
              ruleId: VARIABLE_BOUNDS_RULE_ID,
              severity: 'warning',
              message: oor('OoRCharaVar', hit.name, 2, n, limit, d.source),
              filePath,
              line,
              key: `${VARIABLE_BOUNDS_RULE_ID}|${filePath}|${line}|${hit.name}|2|${n}`,
            });
            continue;
          }
          const negative = n < 0;
          if (!negative && (d.sizes.length !== 1 || n < d.sizes[0]!)) continue;
          issues.push({
            ruleId: VARIABLE_BOUNDS_RULE_ID,
            severity: 'warning',
            message: negative
              ? formatEngineErrorText('OoRVarArg', [hit.name, '1', String(n)]) +
                '——负下标必然越界（数组下标从 0 起；CB-033 病灶形态：调用方把哨兵值 -1 存进变量后动态用不在此判，字面 -1 才报）。'
              : oor('OoRVarArg', hit.name, 1, n, d.sizes[0]!, d.source),
            filePath,
            line,
            key: `${VARIABLE_BOUNDS_RULE_ID}|${filePath}|${line}|${hit.name}|1|${n}`,
          });
        }
      }
    }
    return issues;
}
