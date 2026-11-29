#!/usr/bin/env node
/**
 * diag-census.mjs —— ERB 影子诊断 **真语料误报普查**（只读观测工具，不是测试包）。
 *
 * ## 它回答什么
 * 五车道（gov/fmt/flow/type/refac）落在 dev 上的静态诊断，判据正确性已由合成夹具证明，
 * 但真语料误报率一律「未实测」。本脚本拿整份基线语料跑一遍生产接线入口
 * `collectErbSemanticDiagnostics`，按码聚合：总命中数、命中文件数、Top-N 文件分布、
 * 每码抽样（`文件:行:列` + 原文行 + 文案）。**机械普查只出数；真假阳性裁决在报告里人工做。**
 *
 * ## 口径（与编辑器开项目那一轮逐位同判据）
 * - 索引：逐文件 `parseErbText` 后 `aggregateIndex` 聚合成 `ErbIndex`（与宿主索引同一构造代码），
 *   再把这份索引喂给诊断入口——实参目录 / 未定义名名录 / 跳转标签集都走项目态，不是空索引 fail-open；
 * - 解码：`decodeWithProbe`（BOM → UTF-8 严格 → 中日韩评分），与内核读路径同一把尺；
 * - 选项：`undefinedNames.maxSuggestions = 0`（批量扫描口径），治理策略 / 基线空态（缺省）；
 * - 诊断实现一行未改：本脚本只 import 既有收集器，不调 severity / shadow / 阈值；
 * - **只读纪律**：全程 `readFileSync` / `readdirSync`，绝不写语料盘、不在语料盘内建临时文件。
 *
 * ## 两档 arity 读数（U11 纪律）
 * `ERB_ARITY_MISMATCH` 的唯一投影档 `missing-required` 默认编译期关闭
 * （`MISSING_REQUIRED_DIAGNOSABLE_BY_DEFAULT = false`，D02 真语料 473 处全在不可证形态上）。
 * 主跑按生产缺省口径（该档不上屏 ⇒ 命中 0 是设计事实，不是判据没跑到）；另起一条
 * **显式放行**的对照跑（`diagnoseMissingRequired: true`），把被关在影子档里的命中单列到
 * `arityOptIn`，两档在报告里分开陈述，分母不混用。
 *
 * ## 用法（仓库根）
 *   node tools/diag-census.mjs                          # 按内容自动发现语料（扫根见 corpus.mjs）
 *   node tools/diag-census.mjs --corpus <目录>           # 显式指语料根（显式即授权）
 *   node tools/diag-census.mjs --out <json>             # 机器可读 JSON 落点（默认 .local/diag-census.json）
 *   node tools/diag-census.mjs --samples 20 --top 20    # 每码抽样 / Top 文件上限
 *   node tools/diag-census.mjs --limit 800              # 调试：只跑前 N 份（路径升序）
 *
 * 输出：stdout 人读摘要表；`--out` 写机器可读 JSON（含全部抽样的位置 / 原文 / 文案）。
 * 退出码：0 正常 / 1 语料不在位或读取失败 / 2 内部异常。
 *
 * ## 红线
 * 不改既有测试、不新增测试；不动 `docs/`；诊断源码零改动。JSON 落点在仓内 `.local/`（gitignore）
 * 或调用方指定路径，绝不落进语料盘。
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { spawnSync } from 'node:child_process';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const REPO = path.resolve(HERE, '..');

// 裸 Node 直读 TS 源码（Node ≥ 22.18 类型擦除）；与 tools/bench-io-phases.mjs 同一套自举。
if (!process.execArgv.includes('--experimental-transform-types')) {
  const child = spawnSync(
    process.execPath,
    ['--experimental-transform-types', ...process.execArgv, fileURLToPath(import.meta.url), ...process.argv.slice(2)],
    { stdio: 'inherit', env: process.env },
  );
  process.exit(child.status ?? 1);
}

import { registerHooks } from 'node:module';

registerHooks({
  resolve(specifier, context, next) {
    if (specifier.startsWith('@kojo/')) {
      const rest = specifier.slice('@kojo/'.length);
      const slash = rest.indexOf('/');
      const name = slash < 0 ? rest : rest.slice(0, slash);
      const sub = slash < 0 ? '' : rest.slice(slash + 1);
      const dirs = [path.join(REPO, 'packages', name)];
      if (name.startsWith('plugin-')) dirs.push(path.join(REPO, 'packages', 'plugins', name.slice('plugin-'.length)));
      const base = dirs.find((d) => fs.existsSync(d)) ?? dirs[0];
      const candidates =
        sub === ''
          ? [path.join(base, 'src/index.ts')]
          : [path.join(base, 'src', `${sub}.ts`), path.join(base, 'src', sub, 'index.ts')];
      for (const entry of candidates) {
        if (fs.existsSync(entry)) return { url: pathToFileURL(entry).href, shortCircuit: true };
      }
    }
    if (specifier.startsWith('.') && context.parentURL) {
      const base = fileURLToPath(new URL(specifier, context.parentURL));
      for (const c of [`${base}.ts`, base.replace(/\.js$/, '.ts'), path.join(base, 'index.ts')]) {
        if (c !== base && fs.existsSync(c)) return { url: pathToFileURL(c).href, shortCircuit: true };
      }
    }
    return next(specifier, context);
  },
});

const argv = process.argv.slice(2);
const flag = (name, fallback) => {
  const i = argv.indexOf(name);
  return i >= 0 && argv[i + 1] !== undefined ? argv[i + 1] : fallback;
};
if (argv.includes('--help')) {
  console.log('node tools/diag-census.mjs [--corpus <dir>] [--out <json>] [--samples <n>] [--top <n>] [--limit <n>]');
  process.exit(0);
}

const SAMPLES = Number(flag('--samples', '20')) || 20;
const TOP = Number(flag('--top', '20')) || 20;
const LIMIT = Number(flag('--limit', '0')) || 0;
const OUT = flag('--out', path.join(REPO, '.local', 'diag-census.json'));

/* ------------------------------ 目标码登记（LANE 接缝与 diagnostic-copy.ts 同集） ------------------------------ */

const TARGET_CODES = Object.freeze({
  /* LANE: fmt */
  ERB_FORM_PLACEHOLDER_MISSING: { lane: 'fmt' },
  ERB_FORM_PLACEHOLDER_EXTRA: { lane: 'fmt' },
  ERB_FORM_PLACEHOLDER_GAP: { lane: 'fmt' },
  ERB_FORM_PLACEHOLDER_INDEX: { lane: 'fmt' },
  ERB_LABEL_TARGET_MISSING: { lane: 'fmt' },
  /* LANE: flow */
  ERB_UNUSED_LOCAL_DIM: { lane: 'flow' },
  ERB_READ_BEFORE_ASSIGN: { lane: 'flow' },
  ERB_UNREACHABLE_CODE: { lane: 'flow' },
  /* LANE: type */
  ERB_ASSIGN_STR_FROM_NUMBER: { lane: 'type' },
  ERB_ASSIGN_NUM_FROM_STRING: { lane: 'type' },
  ERB_ARITHMETIC_WITH_STRING: { lane: 'type' },
  ERB_COMPARE_CROSS_TYPE: { lane: 'type' },
  /* GOV */
  ERB_INVALID_SUPPRESS_DIRECTIVE: { lane: 'gov' },
  ERB_ARITY_MISMATCH: { lane: 'gov' },
});

/** 既有上屏 / 非本批影子码：只记读数作背景，不进抽样裁决主表。 */
const CONTEXT_CODES = new Set([
  'ERB_UNDEFINED_NAME',
  'ERB_BUILTIN_ARGS',
  'ERB_BUILTIN_ARG_TYPE',
  'ERB_BUILTIN_ARG_RANGE',
  'ERB_GOVERNANCE_SWITCH_ACTIVE',
  'ERB_DIAGNOSTICS_RULE_FAILED',
  'erb.call-undefined',
  'erb.call-try-missing',
]);

const cmpPath = (a, b) => (a < b ? -1 : a > b ? 1 : 0);

function emptyBucket() {
  return { hits: 0, files: new Set(), fileCounts: new Map(), samples: [] };
}

async function main() {
  const { resolveCorpusDir, CorpusError, detectFlavor } = await import('./corpus.mjs');
  const { collectErbSemanticDiagnostics } = await import(
    pathToFileURL(path.join(REPO, 'packages/plugins/erb-parser/src/offload.ts')).href
  );
  const { parseErbText } = await import(
    pathToFileURL(path.join(REPO, 'packages/plugins/erb-parser/src/scanner.ts')).href
  );
  const { aggregateIndex } = await import(
    pathToFileURL(path.join(REPO, 'packages/plugins/erb-parser/src/snapshot.ts')).href
  );
  const { collectArityDiagnostics, arityParamsOf } = await import(
    pathToFileURL(path.join(REPO, 'packages/plugins/erb-parser/src/arity.ts')).href
  );
  const { ERB_INSTRUCTION_NAMES } = await import(
    pathToFileURL(path.join(REPO, 'packages/plugins/erb-parser/src/instructions.ts')).href
  );
  const { ERB_JUMP_KEYWORDS } = await import(
    pathToFileURL(path.join(REPO, 'packages/plugins/erb-parser/src/completion.ts')).href
  );
  const { decodeWithProbe } = await import('@kojo/kernel/encoding');
  const { ERB_DIALECT_EXTENSIONS } = await import('@kojo/plugin-api');
  const { splitEolLines } = await import('@kojo/plugin-api/eol');

  const t0 = performance.now();

  const PRINTFORM_SET = new Set(ERB_INSTRUCTION_NAMES.filter((n) => n.startsWith('PRINTFORM')).map((n) => n.toUpperCase()));
  const JUMP_SET = new Set(ERB_JUMP_KEYWORDS.map((k) => k.toUpperCase()));
  const LEAD_RE = /^[\t \u3000]*([A-Za-z_#]+)/;
  const coverage = { totalLines: 0, nonEmptyLines: 0, printformLines: 0, jumpLines: 0, dimLines: 0, callLines: 0 };

  let corpus;
  try {
    corpus = resolveCorpusDir({ explicit: flag('--corpus', process.env.KOJO_CORPUS_DIR || ''), print: true, label: 'diag-census' });
  } catch (err) {
    if (err instanceof CorpusError) {
      console.error(`[FAIL] ${err.message}`);
      process.exit(1);
    }
    throw err;
  }
  if (!corpus) {
    console.error('[FAIL] 盘上未发现符合内容条件的语料目录（ERB/ + CSV/）；设 KOJO_CORPUS_DIR=<目录> 或 KOJO_CORPUS_SCAN_DIRS=<扫描根>');
    process.exit(1);
  }

  /* ------------------------------ 枚举语料文件（只读） ------------------------------ */
  const walkRoot = fs.existsSync(path.join(corpus, 'ERB')) ? path.join(corpus, 'ERB') : corpus;
  const extSet = new Set(ERB_DIALECT_EXTENSIONS.map((e) => e.toLowerCase()));
  const files = [];
  (function walk(dir) {
    let ents;
    try { ents = fs.readdirSync(dir, { withFileTypes: true }); } catch { return; }
    for (const ent of ents) {
      if (ent.isSymbolicLink()) continue;
      const abs = path.join(dir, ent.name);
      if (ent.isDirectory()) walk(abs);
      else if (extSet.has(path.extname(ent.name).toLowerCase())) files.push(abs);
    }
  })(walkRoot);
  files.sort(cmpPath);
  if (LIMIT > 0) files.length = Math.min(files.length, LIMIT);

  const relOf = (abs) => path.relative(corpus, abs).replace(/\\/g, '/');
  const posixOf = (abs) => abs.replace(/\\/g, '/');

  /* ------------------------------ 第一趟：解析 + 建项目索引 ------------------------------ */
  const parsed = [];
  const parseErrors = [];
  const encodings = {};
  let totalLines = 0;

  for (const abs of files) {
    let bytes;
    try { bytes = fs.readFileSync(abs); } catch (err) { parseErrors.push({ rel: relOf(abs), message: `读盘失败: ${String(err)}` }); continue; }
    let text;
    let encoding;
    try { ({ text, encoding } = decodeWithProbe(bytes)); } catch (err) { parseErrors.push({ rel: relOf(abs), message: `解码失败: ${String(err)}` }); continue; }
    encodings[encoding] = (encodings[encoding] ?? 0) + 1;
    const lines = splitEolLines(text);
    totalLines += lines.length;
    try {
      parsed.push(parseErbText(text, posixOf(abs), lines));
    } catch (err) {
      parseErrors.push({ rel: relOf(abs), message: `解析失败: ${String(err)}` });
    }
  }

  const { files: fileMap, byName } = aggregateIndex(parsed);
  const index = {
    files: fileMap,
    byName,
    fingerprint: null,
    fileMtimes: new Map(),
    fileSizes: new Map(),
  };

  /* ------------------------------ 第二趟：逐文件跑生产诊断入口 ------------------------------ */
  const target = new Map();
  const context = new Map();
  const other = new Map();
  const failedRules = new Map();
  const scanErrors = [];
  const arityOptIn = emptyBucket();

  const bucketOf = (code) => (TARGET_CODES[code] ? target : CONTEXT_CODES.has(code) ? context : other);

  function recordInto(b, code, abs, lines, d) {
    b.hits += 1;
    const rel = relOf(abs);
    b.files.add(rel);
    b.fileCounts.set(rel, (b.fileCounts.get(rel) ?? 0) + 1);
    if (b.samples.length < SAMPLES) {
      b.samples.push({
        code,
        path: posixOf(abs),
        rel,
        line: d.line,
        startColumn: d.startColumn ?? null,
        endColumn: d.endColumn ?? null,
        severity: d.severity ?? null,
        shadow: d.shadow ?? null,
        message: d.message ?? '',
        rawLine: lines[d.line - 1] ?? '',
      });
    }
  }

  function record(bucket, code, abs, lines, d) {
    const b = bucket.get(code) ?? emptyBucket();
    recordInto(b, code, abs, lines, d);
    bucket.set(code, b);
  }

  for (const abs of files) {
    let bytes;
    try { bytes = fs.readFileSync(abs); } catch (err) { scanErrors.push({ rel: relOf(abs), message: `读盘失败: ${String(err)}` }); continue; }
    let text;
    try { ({ text } = decodeWithProbe(bytes)); } catch (err) { scanErrors.push({ rel: relOf(abs), message: `解码失败: ${String(err)}` }); continue; }
    const lines = splitEolLines(text);
    const posix = posixOf(abs);

    // 粗探：各车道候选形态在语料里的露面量（不替收集器判据，只回答「0 命中是判据太窄还是语料没有」）。
    for (const raw of lines) {
      coverage.totalLines += 1;
      if (raw.trim() === '') continue;
      coverage.nonEmptyLines += 1;
      const m = LEAD_RE.exec(raw);
      if (m === null) continue;
      const kw = m[1].toUpperCase();
      if (PRINTFORM_SET.has(kw)) coverage.printformLines += 1;
      if (JUMP_SET.has(kw)) coverage.jumpLines += 1;
      if (/^#(DIM|DIMS|DIMF|DIMSTR|DIMCHAR|DEFINE)\b/.test(kw)) coverage.dimLines += 1;
      if (kw.startsWith('CALL')) coverage.callLines += 1;
    }

    let result;
    try {
      result = collectErbSemanticDiagnostics({ path: posix, text }, index, {
        undefinedNames: { maxSuggestions: 0 },
      });
    } catch (err) {
      scanErrors.push({ rel: relOf(abs), message: `诊断入口异常: ${String(err)}` });
      continue;
    }

    for (const d of result.decorations) {
      const code = d.code ?? '(no-code)';
      record(bucketOf(code), code, abs, lines, d);
    }
    for (const fr of result.failedRules) {
      const b = failedRules.get(fr.rule) ?? { count: 0, samples: [] };
      b.count += 1;
      if (b.samples.length < SAMPLES) b.samples.push({ rel: relOf(abs), message: fr.message });
      failedRules.set(fr.rule, b);
    }

    // 对照档：显式放行 missing-required 影子档（U11；非生产缺省口径，读数单列）。
    try {
      const arity = collectArityDiagnostics({
        path: posix,
        text,
        catalog: (name) => arityParamsOf(index, name),
        diagnoseMissingRequired: true,
      });
      for (const d of arity) recordInto(arityOptIn, d.code ?? 'ERB_ARITY_MISMATCH', abs, lines, d);
    } catch (err) {
      scanErrors.push({ rel: relOf(abs), message: `arity 对照档异常: ${String(err)}` });
    }
  }

  /* ------------------------------ 汇总定型 ------------------------------ */
  const settle = (bucket) => {
    const out = {};
    for (const code of Object.keys(TARGET_CODES)) {
      out[code] = { lane: TARGET_CODES[code].lane, hits: 0, files: 0, topFiles: [], samples: [] };
    }
    for (const [code, b] of bucket) {
      const topFiles = [...b.fileCounts.entries()]
        .sort((x, y) => y[1] - x[1] || cmpPath(x[0], y[0]))
        .slice(0, TOP)
        .map(([rel, count]) => ({ rel, count }));
      out[code] = {
        lane: TARGET_CODES[code]?.lane ?? null,
        hits: b.hits,
        files: b.files.size,
        topFiles,
        samples: b.samples,
      };
    }
    return out;
  };

  let repoHead = null;
  try {
    const { execSync } = await import('node:child_process');
    repoHead = execSync('git rev-parse HEAD', { cwd: REPO, encoding: 'utf8' }).trim();
  } catch { /* 非 git 树不阻塞读数 */ }

  const elapsedMs = Math.round(performance.now() - t0);

  const report = {
    meta: {
      generatedAt: new Date().toISOString(),
      repoHead,
      node: process.version,
      corpus,
      flavor: detectFlavor(corpus),
      walkRoot,
      filesScanned: files.length,
      filesParsed: parsed.length,
      totalLines,
      coverage,
      encodings,
      elapsedMs,
      samplesPerCode: SAMPLES,
      topPerCode: TOP,
      note: '机械普查读数；真假阳性裁决见同批报告。诊断实现未改动。',
    },
    target: settle(target),
    context: settle(context),
    other: settle(other),
    arityOptIn: (() => {
      const b = arityOptIn;
      return {
        hits: b.hits,
        files: b.files.size,
        topFiles: [...b.fileCounts.entries()].sort((x, y) => y[1] - x[1] || cmpPath(x[0], y[0])).slice(0, TOP).map(([rel, count]) => ({ rel, count })),
        samples: b.samples,
        gate: 'diagnoseMissingRequired=true（U11 影子档显式放行；非生产缺省口径）',
      };
    })(),
    failedRules: Object.fromEntries([...failedRules.entries()].map(([rule, b]) => [rule, b])),
    parseErrors,
    scanErrors,
  };

  /* ------------------------------ 落盘 + 人读摘要 ------------------------------ */
  fs.mkdirSync(path.dirname(OUT), { recursive: true });
  fs.writeFileSync(OUT, JSON.stringify(report, null, 2), 'utf8');

  console.log('');
  console.log(`[diag-census] 语料 ${corpus}（flavor ${report.meta.flavor}）· 文件 ${files.length} · 行 ${totalLines.toLocaleString()} · 耗时 ${(elapsedMs / 1000).toFixed(1)}s`);
  console.log(`[diag-census] JSON → ${OUT}`);
  console.log('');
  const lanes = ['fmt', 'flow', 'type', 'gov'];
  for (const lane of lanes) {
    console.log(`── ${lane} ──`);
    for (const [code, info] of Object.entries(report.target)) {
      if (info.lane !== lane) continue;
      console.log(`  ${code.padEnd(34)} 命中 ${String(info.hits).padStart(6)} · 文件 ${String(info.files).padStart(5)} · 抽样 ${info.samples.length}`);
    }
  }
  console.log('');
  console.log(`── arity 对照档（missing-required 显式放行）── 命中 ${report.arityOptIn.hits} · 文件 ${report.arityOptIn.files}`);
  if (Object.keys(report.context).length) {
    console.log('');
    console.log('── 背景码（非本批影子）──');
    for (const [code, info] of Object.entries(report.context)) {
      console.log(`  ${code.padEnd(34)} 命中 ${String(info.hits).padStart(6)} · 文件 ${String(info.files).padStart(5)}`);
    }
  }
  if (report.parseErrors.length) console.log(`[warn] 解析失败 ${report.parseErrors.length} 份`);
  if (report.scanErrors.length) console.log(`[warn] 扫描异常 ${report.scanErrors.length} 份`);
  if (Object.keys(report.failedRules).length) {
    console.log('[warn] 规则失败账：');
    for (const [rule, b] of Object.entries(report.failedRules)) console.log(`  ${rule}: ${b.count}`);
  }
}

main().catch((err) => {
  console.error(`[FAIL] ${err?.stack ?? String(err)}`);
  process.exit(2);
});
