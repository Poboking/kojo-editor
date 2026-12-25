#!/usr/bin/env node
// eslint-disable-next-line @typescript-eslint/no-explicit-any
/**
 * Web 调试宿（2026-10-24 调试模式批）：一个把 **Rust 宿主命令面**（`src-tauri/src/lib.rs`
 * 的 `generate_handler!` 全集）镜像到 Node 的本机 HTTP 服务。页面侧由
 * `packages/app/src/debug/web-host-transport.ts` 把 `?kojo-debug=1` 的浏览器请求转发过来，
 * 于是编辑器可以在纯浏览器里跑完整功能——多 agent 无桌面壳也能做体感 / UI / 功能验证。
 *
 * 协议（刻意零依赖，只用 node 内置）：
 * - `POST /invoke`  `{cmd, args}` → `{ok:true, value}` | `{ok:false, error}`
 *   二进制应答（`read_file_bytes_raw` / `read_files_raw`）装 `{__b64}` 信封，页面侧还原。
 *   「命令本身没有」这一种另按状态码 + `code` 分流（2026-10-31 可诊断性批）：
 *   `501 {code:'mirror_missing', cmd, reason, next}`（Rust 有、镜像刻意没有）与
 *   `404 {code:'unknown_command', cmd, suggestions[]}`（两边都没有，多半拼错）。
 *   其余一切（含命令执行失败）仍是 200 + 上面的信封，逐字未改。
 * - `GET /events`   SSE：具名事件 `kojo:fs-changed` / `kojo:fs-watch-error` / `kojo:debug-notice`
 *   （事件名字面与桌面壳 Tauri 事件同对——`tauri-bridge.watchDirs` 的浏览器腿直接消费）。
 * - `GET /health` / `GET /config`、`POST /policy`（运行时改对话框自动应答，CLI `open-project` 用）。
 *
 * 安全面（与产品铁律同向，**不是**产品执法的替代——那层在 Rust 宿与内核 io）：
 * - 只绑 127.0.0.1；
 * - **鉴权**（2026-10-30 升级批）：给了 `--token` 时 `/invoke`、`/events`、`/config` 要
 *   `Authorization: Bearer <token>` 或 `?token=<token>`；`/policy` 只认 CLI 专属的
 *   `x-kojo-policy-token` 头（页面拿不到它，也就改不动读写域）；`/health` 永远免鉴权。
 *   不给 `--token` 时全部闸不生效（单测 / 冒烟直连的既有路径零改动）。
 * - **Origin 白名单**（有没有 token 都生效）：只放行回环来源（127.0.0.1 / localhost / [::1]
 *   任意端口），别的网页借用浏览器打进来一律 403——这条挡的是「任意站点 fetch 本机调试面」；
 * - **读域**＝sandbox ∪ appData ∪ 各 `--readonly` 根 ∪ 运行时登记的常驻工作区根；
 * - **写域**＝sandbox ∪ appData ∪ 常驻工作区根 ∪ `register_write_domain` 登记过的根；
 *   域外读 / 写一律显式报错（fail loud），绝不静默;
 * - 对话框命令（choose_* / export_file）是**自动应答**：按 policy 里的路径答，或答 null（取消）。
 *
 * 已知边界（如实说，不静默）：
 * - `market_*` 网络命令显式失败（市场链路的安全闸在 Rust 侧，调试宿不复制那套白名单）；
 * - `encode_string` 支持 utf-8 / utf-8-bom / utf-16le / utf-16be；**shift_jis 编码**（写盘方向）
 *   Node 无原生编码器——显式报错；读取方向不受影响（解码在页面 TextDecoder）。
 *
 * 用法：
 *   node tools/debug-server.mjs [--port 17777] [--sandbox <dir>] [--appdata <dir>]
 *       [--readonly <dir>]... [--choose-dir <path>] [--choose-file <path>]
 *       [--token <hex>] [--policy-token <hex>] [--quiet]
 * 默认 sandbox / appdata 落在仓库 `.kojo-debug/` 下（已 gitignore）。
 * 退出码：0 正常收尾；1 参数错；2 端口被占。
 */
import * as http from 'node:http';
import * as fs from 'node:fs/promises';
import * as fss from 'node:fs';
import * as path from 'node:path';
import * as crypto from 'node:crypto';
import { pathToFileURL } from 'node:url';
import { debugHome } from './debug-lib.mjs';

const DEFAULT_PORT = Number(process.env.KOJO_DEBUG_PORT ?? 17777);

/* ------------------------------- 路径准入 ------------------------------- */

/** 规范化到绝对路径（不追符号链接——调试宿不做影子判定，够了） */
function norm(p) {
  return path.resolve(String(p ?? ''));
}

/** 准入比较用的形态：Windows 大小写不敏感，统一小写归一（只在命中判定用，不回写路径） */
function normLower(p) {
  return norm(p).toLowerCase();
}

/**
 * 命中判定吃**预归一化的根**（2026-10-26 性能批）：旧实现每次调用都重新
 * `norm + toLowerCase` 全部根并新建数组——批量 stat / 批读两千条路径时这一步
 * 比 stat 本身还贵（实测 stat_files 2000 条 CPU 1.7s）。根表只在域变更时重建。
 */
function insideLower(targetLower, rootsLower) {
  for (const root of rootsLower) {
    if (targetLower === root) return true;
    const base = root.endsWith(path.sep) ? root : root + path.sep;
    if (targetLower.startsWith(base)) return true;
  }
  return false;
}

/** HostError：宿主命令的「业务失败」——应答 200 + {ok:false,error}（与 Tauri reject 同消费口径） */
class HostError extends Error {}

/* ------------------------------- 命令实现 ------------------------------- */

/**
 * 帧格式镜像 `packages/app/src/bridge/read-files-frame.ts`（真源在 Rust
 * `read_files_frame`，三份实现以帧格式为唯一真源成对演进）：
 *   [u32 文件数] 每文件 [u32 pathLen][path utf-8][u32 status][i64 mtime][u64 size][u64 dataLen][data]
 */
const EMPTY_BUFFER = Buffer.alloc(0);

/**
 * 帧切片（性能批）：元数据小块 + **直接引用文件数据缓冲**（不再逐文件 Buffer.from 拷贝）。
 * 两条消费路径：JSON 信封 ⇒ `encodeReadFilesFrame` 一次分配拼成整帧再 base64；
 * 二进制直传 ⇒ 直接逐切片 `res.write`（省掉整帧拼接与 base64 两道大拷贝）。
 */
function readFilesFrameChunks(files) {
  const parts = [];
  const head = Buffer.allocUnsafe(4);
  head.writeUInt32LE(files.length, 0);
  parts.push(head);
  for (const f of files) {
    const pb = Buffer.from(f.path, 'utf-8');
    const status = f.status === 'ok' ? 0 : f.status === 'not-found' ? 1 : 2;
    const data =
      f.status === 'ok'
        ? Buffer.isBuffer(f.data)
          ? f.data
          : Buffer.from(f.data ?? [])
        : EMPTY_BUFFER;
    const pl = Buffer.allocUnsafe(4);
    pl.writeUInt32LE(pb.length, 0);
    // 帧格式：[pathLen][path][status][mtime][size][dataLen][data]
    const tail = Buffer.allocUnsafe(28);
    tail.writeUInt32LE(status, 0);
    tail.writeBigInt64LE(BigInt(Math.max(0, Math.round(f.mtimeMs ?? 0))), 4);
    tail.writeBigUInt64LE(BigInt(Math.max(0, f.size ?? 0)), 12);
    tail.writeBigUInt64LE(BigInt(data.length), 20);
    parts.push(pl, pb, tail, data);
  }
  return parts;
}

export function encodeReadFilesFrame(files) {
  const chunks = readFilesFrameChunks(files);
  let total = 0;
  for (const c of chunks) total += c.length;
  const out = Buffer.allocUnsafe(total);
  let offset = 0;
  for (const c of chunks) {
    c.copy(out, offset);
    offset += c.length;
  }
  return out;
}

/** utf-16le / utf-16be 编码器（带 BOM 的形态与 Rust encoding_rs 对齐：BOM 只在「编码档」为 bom 档时写） */
function encodeUtf16(text, be) {
  const buf = Buffer.alloc(text.length * 2);
  for (let i = 0; i < text.length; i++) {
    const c = text.charCodeAt(i);
    if (be) { buf.writeUInt16BE(c, i * 2); } else { buf.writeUInt16LE(c, i * 2); }
  }
  return buf;
}

const utf8Bom = Buffer.from([0xef, 0xbb, 0xbf]);
const utf16leBom = Buffer.from([0xff, 0xfe]);
const utf16beBom = Buffer.from([0xfe, 0xff]);

async function encodeString(text, encoding) {
  switch (encoding) {
    case 'utf-8':
      return Buffer.from(text, 'utf-8');
    case 'utf-8-bom':
      return Buffer.concat([utf8Bom, Buffer.from(text, 'utf-8')]);
    case 'utf-16le':
      return Buffer.concat([utf16leBom, encodeUtf16(text, false)]);
    case 'utf-16be':
      return Buffer.concat([utf16beBom, encodeUtf16(text, true)]);
    case 'shift_jis':
      // Node 只带 shift_jis 解码器（TextDecoder），没有编码器；如实报错不静默
      throw new HostError(
        '调试宿不支持 shift_jis 编码写盘（Node 无原生编码器）；utf-8 / utf-8-bom / utf-16le / utf-16be 可用',
      );
    default:
      throw new HostError(`调试宿不认识的编码：${String(encoding)}`);
  }
}

/* ------------------------------- 文件监视 ------------------------------- */

function createWatchHub(log) {
  const watchers = new Map(); // root -> fs.FSWatcher
  const sseClients = new Set(); // res
  return {
    sseClients,
    send(event, payload) {
      const frame = `event: ${event}\ndata: ${JSON.stringify(payload ?? null)}\n\n`;
      for (const res of sseClients) {
        try {
          res.write(frame);
        } catch {
          sseClients.delete(res);
        }
      }
    },
    async start(paths) {
      const watched = [];
      const failed = [];
      for (const raw of paths) {
        const root = norm(raw);
        if (watchers.has(root)) {
          watched.push(root);
          continue;
        }
        try {
          await fs.access(root);
          // recursive: true 在 Windows/macOS 原生支持；Linux 需 ≥20.13（不支持则退非递归逐层——够用）
          const w = fss.watch(root, { recursive: true }, (event, filename) => {
            const rel = filename ? String(filename) : '';
            const full = rel ? path.join(root, rel) : root;
            // rename 事件成对（旧名 unlink / 新名 add）；change 保持 change。去抖交给内核。
            this.send('kojo:fs-changed', { kind: event === 'rename' ? 'add' : 'change', path: full });
            fss.stat(full, (err, st) => {
              if (!err && st.isFile()) return;
              // rename 里「旧名」那半是消失：补一条 unlink（add 与 unlink 同拍到达由内核判级）
              this.send('kojo:fs-changed', { kind: 'unlink', path: full });
            });
          });
          watchers.set(root, w);
          watched.push(root);
        } catch (err) {
          failed.push({ path: root, error: `调试宿监视失败：${err?.message ?? String(err)}` });
        }
      }
      return { watched, failed };
    },
    stopAll() {
      for (const w of watchers.values()) w.close();
      watchers.clear();
    },
  };
}

/* ------------------------------- 全文检索 ------------------------------- */

// 单文件限额与 Rust `lib.rs` 的 SEARCH_MAX_FILE_BYTES 逐字同值（MCP-PERF-S21 对拍：旧 8MiB
// 是镜像自选口径，(8,10]MiB 的文件两侧账会分叉——镜像 tooLarge、Rust 照扫，读数没法对）。
const SEARCH_MAX_FILE_BYTES = 10 * 1024 * 1024;
/** 每批并行扫描的文件数（批内并发、批间按 readdir 序收口 ⇒ 上限/取消语义可预测） */
const SEARCH_CONCURRENCY = Math.max(1, Number(process.env.KOJO_DEBUG_SEARCH_CONCURRENCY ?? 8) || 8);
/** 目录遍历并发（readdir / stat 共用；Windows 上过高反而被 Defender 拖慢） */
const WALK_CONCURRENCY = Math.max(1, Number(process.env.KOJO_DEBUG_WALK_CONCURRENCY ?? 24) || 24);

/**
 * 有界限流器：把任意异步任务压到并发上限内；返回的 Promise 按调用顺序各自解析。
 * 目录树并行遍历、批量 stat、walk_dir 元数据都复用它（递归不会把并发乘成 limit^depth）。
 */
function createLimiter(limit) {
  let active = 0;
  let head = 0;
  const queue = [];
  const pump = () => {
    while (active < limit && head < queue.length) {
      const job = queue[head++];
      active += 1;
      Promise.resolve()
        .then(job.fn)
        .then(job.resolve, job.reject)
        .finally(() => {
          active -= 1;
          pump();
        });
    }
    // 已消费前缀攒多了一次性清掉（shift 每项 O(n)，两千条 stat 会白搬两百万次）
    if (head > 512 && head * 2 > queue.length) {
      queue.splice(0, head);
      head = 0;
    }
  };
  return (fn) =>
    new Promise((resolve, reject) => {
      queue.push({ fn, resolve, reject });
      pump();
    });
}

/**
 * 并行 + **顺序确定**的目录遍历：每个目录项按 readdir 序生成「文件串 / 子目录 Promise」，
 * 子目录递归立即入队（限流器压并发），展开时按原序 flatten——结果与旧串行 walkFiles
 * 逐位一致（上限截断的落点因此可复现）。
 *
 * MCP-PERF-S21 分诊账：readdir 失败（权限 / 句柄）**必须计数上报**（返回 walkErrors），
 * 由调用方 fold 进 `skipped.unreadable`——Rust 侧 `read_dir` Err 走 `count_walk_error`
 * 记账 + 出声，镜像静默吞成空名单就是漏账（ACL 目录拒读的对拍判据当场红）。
 */
async function walkFiles(root, depthBudget, limit) {
  let walkErrors = 0;
  const walk = async (dir, depth) => {
    let dirents;
    try {
      dirents = await limit(() => fs.readdir(dir, { withFileTypes: true }));
    } catch {
      walkErrors += 1;
      return [];
    }
    const parts = [];
    for (const d of dirents) {
      if (d.name === '.kojo-debug' || d.name === 'node_modules' || d.name === '.git') continue;
      const full = path.join(dir, d.name);
      if (d.isDirectory()) {
        if (depth > 0) parts.push(walk(full, depth - 1));
      } else if (d.isFile()) {
        parts.push(full);
      }
    }
    const out = [];
    for (const part of parts) {
      if (typeof part === 'string') {
        out.push(part);
      } else {
        const sub = await part;
        for (const f of sub) out.push(f);
      }
    }
    return out;
  };
  const files = await walk(root, depthBudget);
  return { files, walkErrors };
}

/** 首 8KB 探 NUL（二进制判据；原生 Buffer 搜索，不再逐字节 JS 循环） */
function hasNul(buf) {
  const n = Math.min(buf.length, 8192);
  return n > 0 && buf.subarray(0, n).indexOf(0) !== -1;
}

/** BOM → 解码器（utf-8 / utf-16le / utf-16be；BOM 由解码器自行剥离） */
function decoderFor(head) {
  if (head.length >= 2 && head[0] === 0xff && head[1] === 0xfe) return new TextDecoder('utf-16le');
  if (head.length >= 2 && head[0] === 0xfe && head[1] === 0xff) return new TextDecoder('utf-16be');
  return new TextDecoder('utf-8');
}

/**
 * 一次已命中的 exec 结果 → SearchResult 的 match 形态（列 UTF-16 码元 +1，与 Monaco 同轴；
 * 超 200 字符以命中为中心开窗，省略号含在串里）。
 */
function makeMatch(line, m) {
  const start = m.index;
  const end = start + Math.max(1, m[0].length);
  let preview = line;
  let s0 = start;
  if (line.length > 200) {
    const winStart = Math.max(0, start - 80);
    const winEnd = Math.min(line.length, end + 80);
    preview = `${winStart > 0 ? '…' : ''}${line.slice(winStart, winEnd)}${winEnd < line.length ? '…' : ''}`;
    s0 = start - winStart + (winStart > 0 ? 1 : 0);
  }
  return { column: start + 1, preview, start: s0, end: s0 + (end - start) };
}

/**
 * 整串按行扫描（正则查询路径）：逐行找**全部**不重叠命中（口径对齐 Rust
 * `scan_text` 的 `find_iter(line)`——同一行多处命中都要列出）。
 */
function scanWholeText(text, matcher, maxPerFile) {
  const entries = [];
  let overflow = false;
  let lineNo = 0;
  const take = (line, no) => {
    matcher.lastIndex = 0;
    for (;;) {
      const m = matcher.exec(line);
      if (!m) return false;
      if (entries.length >= maxPerFile) {
        overflow = true;
        return true;
      }
      entries.push({ line: no, ...makeMatch(line, m) });
      if (m[0].length === 0) {
        matcher.lastIndex += 1;
        if (matcher.lastIndex > line.length) return false;
      }
    }
  };
  const len = text.length;
  let start = 0;
  for (;;) {
    const nl = text.indexOf('\n', start);
    if (nl < 0) break;
    let end = nl;
    if (end > start && text.charCodeAt(end - 1) === 13) end -= 1;
    lineNo += 1;
    if (take(end > start ? text.slice(start, end) : '', lineNo)) return { entries, overflow };
    start = nl + 1;
  }
  if (start < len) {
    let end = len;
    if (end > start && text.charCodeAt(end - 1) === 13) end -= 1;
    lineNo += 1;
    take(end > start ? text.slice(start, end) : '', lineNo);
  }
  return { entries, overflow };
}

/**
 * 普通文本查询的**整串原生扫描**（性能批主力）：非正则、查询不含换行时，
 * 用 `indexOf`（大小写敏感）或全局正则（大小写不敏感 / 整词）在整串上一次走完，
 * 只在命中处回推行号并切预览窗。旧实现每条行一次 `RegExp.exec` + 两次 slice，
 * 300k 行语料上单这一项就是数百毫秒。
 *
 * 语义与逐行扫描一致：命中不跨行（查询本身不含换行）、非重叠、列号 UTF-16 码元 +1、
 * 预览窗口 160 字符 + 省略号；命中上限（maxPerFile）以「再命中一次即 overflow」判。
 */
function scanTextFast(text, fast, maxPerFile) {
  const entries = [];
  let overflow = false;
  let lineNo = 1;
  let lineStart = 0;
  const take = (idx, matchLen) => {
    if (entries.length >= maxPerFile) {
      overflow = true;
      return false;
    }
    // 行号/行首单调前进：匹配索引递增，整体只扫一遍换行
    for (;;) {
      const nl = text.indexOf('\n', lineStart);
      if (nl === -1 || nl >= idx) break;
      lineNo += 1;
      lineStart = nl + 1;
    }
    const start = idx - lineStart;
    const end = start + Math.max(1, matchLen);
    let lineEnd = text.indexOf('\n', idx);
    if (lineEnd === -1) lineEnd = text.length;
    if (lineEnd > lineStart && text.charCodeAt(lineEnd - 1) === 13) lineEnd -= 1;
    const lineLen = lineEnd - lineStart;
    let preview;
    let s0 = start;
    if (lineLen <= 200) {
      preview = text.slice(lineStart, lineEnd);
    } else {
      const winStart = Math.max(0, start - 80);
      const winEnd = Math.min(lineLen, end + 80);
      preview = `${winStart > 0 ? '…' : ''}${text.slice(lineStart + winStart, lineStart + winEnd)}${
        winEnd < lineLen ? '…' : ''
      }`;
      s0 = start - winStart + (winStart > 0 ? 1 : 0);
    }
    entries.push({ line: lineNo, column: start + 1, preview, start: s0, end: s0 + (end - start) });
    return true;
  };
  if (fast.kind === 'indexOf') {
    const needle = fast.needle;
    let from = 0;
    for (;;) {
      const idx = text.indexOf(needle, from);
      if (idx === -1) break;
      if (!take(idx, needle.length)) break;
      from = idx + needle.length;
    }
  } else {
    const re = fast.re;
    re.lastIndex = 0;
    for (;;) {
      const m = re.exec(text);
      if (!m) break;
      if (!take(m.index, m[0].length)) break;
      if (m[0].length === 0) re.lastIndex += 1;
    }
  }
  return { entries, overflow };
}

/**
 * 单文件扫描入口（2026-10-26 性能批）：open + fstat + readFile 一路句柄（少一次路径查找），
 * 超 10MiB 直接 tooLarge 不读；≤10MiB 整读整解。并发由批调度封顶（默认 8 ⇒ 峰值 ≤80MiB），
 * 不再需要 2026-10-25 的流式扫描（那轮是为无上限并发/整树行数组的 OOM 兜底）。
 * status 口径不变：ok / binary / too-large / unreadable。
 *
 * MCP-PERF-S21 对拍注记：
 * - 无换行巨行**不再**判 too-large（旧「行缓冲护栏」是流式时代的产物，整读形态下只剩把
 *   状态标错这一件事——Rust `scan_file` 无此判据，巨行照扫，账上无声。scan 里的那条
 *   O(最长行) 内存担忧随流式缓冲一起不存在了）；
 * - readFile 后仍复查一次字节数（stat 后文件长大的 TOCTOU 角）：Rust 侧 fs::read 全收照扫、
 *   不复查——镜像保留这道纯内存护栏，属已记录的表现层分叉，确定性输入两侧账恒同。
 * S20：`skip` = 续取凭据在本文件内要先丢掉的命中条数（0 ⇒ 逐字旧行为）——照 Rust
 * `scan_hits_after` 的形态在同一趟扫描腿上把窗口挪到 `cap + skip`，丢弃算术在收口侧做
 * （`applied = min(认出条数, skip)`）：不重扫、不重复解码，每文件每页的**返回**上限仍由
 * `cap` 说了算，多出的那一段只存在于本趟的临时向量里。
 */
async function scanFile(file, matcher, maxPerFile, fast, skip = 0) {
  let fh;
  try {
    fh = await fs.open(file, 'r');
  } catch {
    return { status: 'unreadable', entries: [], overflow: false };
  }
  try {
    const st = await fh.stat();
    if (!st.isFile()) return { status: 'unreadable', entries: [], overflow: false };
    if (st.size > SEARCH_MAX_FILE_BYTES) return { status: 'too-large', entries: [], overflow: false };
    const buf = await fh.readFile();
    if (buf.length > SEARCH_MAX_FILE_BYTES) return { status: 'too-large', entries: [], overflow: false };
    // 判序对齐 Rust `scan_file`（is_utf16_bom_hit → looks_binary）：utf-16le/be BOM 命中先走
    // 解码路径——utf-16 的 NUL 是编码产物、不是二进制信号（原序 hasNul 先于 decoderFor
    // 曾把 utf-16 文件恒判 binary，decoderFor 的 utf-16 分支沦为死代码，S1 对拍矩阵记账）。
    // BOM 不在位才按首 8KB 字节探 NUL；BOM 命中那支解码后仍查真 NUL 字符兜底。
    const utf16Bom = buf.length >= 2
      && ((buf[0] === 0xff && buf[1] === 0xfe) || (buf[0] === 0xfe && buf[1] === 0xff));
    if (!utf16Bom && hasNul(buf)) return { status: 'binary', entries: [], overflow: false };
    const text = decoderFor(buf).decode(buf);
    if (utf16Bom && text.includes('\u0000')) return { status: 'binary', entries: [], overflow: false };
    const r = fast
      ? scanTextFast(text, fast, maxPerFile + skip)
      : scanWholeText(text, matcher, maxPerFile + skip);
    return { status: 'ok', entries: r.entries, overflow: r.overflow };
  } catch {
    return { status: 'unreadable', entries: [], overflow: false };
  } finally {
    await fh.close().catch(() => {});
  }
}

/** 小并发池（保持逐项顺序；fn 抛错 ⇒ 整批 fail-loud，与逐个 await 同语义） */
async function mapPool(items, limit, fn) {
  const out = new Array(items.length);
  let next = 0;
  await Promise.all(
    Array.from({ length: Math.min(limit, Math.max(items.length, 1)) }, async () => {
      for (;;) {
        const i = next++;
        if (i >= items.length) return;
        out[i] = await fn(items[i], i);
      }
    }),
  );
  return out;
}

/**
 * 单次批量读的帧体上限：JSON 信封 + base64 会再放大 ~1.33×，超限 fail-loud 保护两端。
 *
 * 2026-12-08（PERF-SNAPSHOT-HIT）：32 MiB 在真语料上把浏览器端热快照**整条打死**——
 * erb-parser 的 index 快照 33.5 MiB，经 `storage.get` → `readFilesRaw([path])` 单文件读
 * 被拒（`单次批量读 33.5 MiB 超上限 32 MiB`），于是每轮都从零重建 4258 文件，
 * 浏览器端根本复现不了桌面壳的热路径（lint 9/9、condition 4258/4258 本来都命中）。
 * 真壳侧 `read_files_raw` 走 `ipc::Response` 二进制帧、无 base64 膨胀也没有这道闸，
 * 调试宿必须忠实复现而不是拿自己的保护改写产品行为。提到 128 MiB：足够容纳
 * 当前 33.5 MiB 快照并留 3.8× 余量；仍保留 fail-loud，真失控时照样出声。
 */
const READ_BATCH_MAX_BYTES = 128 * 1024 * 1024;

/* ---------------- 排除模式（WS-10）的 Node 镜像腿 ----------------
 *
 * 判据与 Rust `compile_exclude_rules` / `is_excluded` 逐字同向：`**` 跨目录、`*` / `?`
 * 不跨目录、前导 `!` 取反、**按给出顺序求值最后一条命中赢**、不含 `/` 的模式按文件名
 * 匹配任意深度、两侧分隔符都先归一成 `/`、大小写**敏感**。
 * 前端镜像在 `ui/search-query.parseExcludePatterns`（解析那半），这里是匹配那半。
 *
 * 为什么镜像必须自己认这一条：调试宿是 agent 验 UI 的唯一通道。宿侧不认识
 * `excludeGlobs` 的话，「排除」框在浏览器里永远是"打了没反应"——那是一条假读数，
 * 比没有这个功能更坏（作者会据此判定功能没做）。
 *
 * include 侧 `globs`（P2-15）已于 2026-10-30 升级批镜像补齐：与 Rust `compile_globs` 同向，
 * 复用同一个 `globToRegExpSource`，只对**相对检索根**的 `/` 形态路径做 any-of 判定
 * （见 `searchText` 里的过滤顺序：扩展名 → include globs → exclude，三者是"且"）。
 */

/** glob → 正则源码（镜像 Rust `glob_to_regex`：星号对加斜杠 = 任意层含 0 层，单星与问号不跨目录） */
function globToRegExpSource(glob) {
  const norm = String(glob).replace(/\\/g, '/');
  let out = '^';
  for (let i = 0; i < norm.length; i += 1) {
    const c = norm[i];
    if (c === '*' && norm[i + 1] === '*') {
      if (norm[i + 2] === '/') {
        out += '(?:.*/)?';
        i += 2;
      } else {
        out += '.*';
        i += 1;
      }
    } else if (c === '*') out += '[^/]*';
    else if (c === '?') out += '[^/]';
    else out += c.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  }
  return `${out}$`;
}

/** 排除模式 → 规则序列（镜像 Rust `exclude_regex_source` + `compile_exclude_rules`） */
function compileExcludeRules(patterns) {
  const rules = [];
  for (const raw of Array.isArray(patterns) ? patterns : []) {
    let g = String(raw ?? '').trim().replace(/\\/g, '/');
    if (g === '' || g === '!') continue;
    const negated = g.startsWith('!');
    if (negated) g = g.slice(1).trim();
    if (g === '') continue;
    const anchored = g.replace(/^\/+/, '');
    const body = globToRegExpSource(anchored);
    // 不含 `/` 的模式 = 按文件名匹配任意深度（前缀组必须以 `/` 收尾，段边界才不对齐错）
    const source = anchored.includes('/') ? body : `^(?:.*/)?${body.slice(1, -1)}$`;
    try {
      rules.push({ negated, re: new RegExp(source) });
    } catch {
      // 与 Rust 同口径：编译不了的那条忽略并出声，绝不静默当成"没写"
      console.warn(`[debug-host] 排除模式编译失败（该条已忽略）：${raw}`);
    }
  }
  return rules;
}

/** 某条路径是否被排除（按序求值，最后一条命中赢；相对与绝对两种写法都试） */
function isExcludedByRules(rules, rel, full) {
  let excluded = false;
  for (const rule of rules) {
    if (rule.re.test(rel) || rule.re.test(full)) excluded = !rule.negated;
  }
  return excluded;
}

/** 绝对路径 → 相对该根的 `/` 形态（strip 不掉就退回全路径，与 Rust `relative_slash_path` 同兜底） */
function relSlashPath(root, file) {
  const r = String(root).replace(/\\/g, '/').replace(/\/+$/, '');
  const f = String(file).replace(/\\/g, '/');
  const prefix = `${r}/`;
  return f.startsWith(prefix) ? f.slice(prefix.length) : f;
}

/**
 * include globs → 正则序列（镜像 Rust `compile_globs`）：空条目丢掉、编译不了的出声忽略。
 * 与排除模式不同，这里**不做**「不含 `/` 就任意深度」的补丁——Rust 端也没有，多一层
 * 归一就会让宿与真壳给出两套结果。
 */
function compileIncludeGlobs(globs) {
  const matchers = [];
  for (const raw of Array.isArray(globs) ? globs : []) {
    const g = String(raw ?? '').trim();
    if (g === '') continue;
    try {
      matchers.push(new RegExp(globToRegExpSource(g)));
    } catch {
      // 与 Rust 同口径：编译不了的那条忽略并出声（静默等于"作者写的模式悄悄失效"）
      console.warn(`[debug-host] include glob 编译失败（该条已忽略）：${raw}`);
    }
  }
  return matchers;
}

/* ---------------- MCP-PERF-S18（S8 三腿的镜像侧收口）两枚入参闸 ---------------- */

/**
 * 腿1（S8 腿1 的镜像侧）：`deadlineMs` 软时限入参闸。Rust DTO 是 `Option<u64>`
 * （lib.rs `deadline_ms`）⇒ 形状闸 = 非负整数，负数 / 小数 / 非数字显式拒收（serde 同判：
 * u64 收不下这些形状，整条请求在 Rust 侧也是直接失败）；0 = 合法（立即到点）。缺省不带键
 * ⇒ null = 无时限，请求与行为逐字同旧。越界**不夹取**——MCP 面 `searchDeadlineMsOf` 的
 * 1..120000 闸是脸级的，宿不重复第二把尺，只守引擎 DTO 的形状。
 */
function deadlineMsOf(opts) {
  const raw = opts?.deadlineMs;
  if (raw === undefined) return null;
  if (typeof raw !== 'number' || !Number.isInteger(raw) || raw < 0) {
    throw new HostError(`deadlineMs 须为非负整数（毫秒软时限；收到 ${JSON.stringify(raw)}）`);
  }
  return raw;
}

/**
 * 腿2（S8 腿2 的镜像侧）：`preview` 命中载荷模式。缺省 / "full" = 逐字旧形态；"none" ⇒
 * 收口投影剥每条命中 preview 字段（与 MCP 腿 `stripPreviewFields` 同尺：浅剥一格，
 * line/column/start/end 等其余字段原样保留；totalMatches / truncated 等账在剥之前已按
 * 全量命中算好 ⇒ 与 full 逐位一致）。枚举外脏值显式拒收，不静默当 full——静默回落就是
 * 铁律 4 那一刀（同 WS-10 的教训：宿侧不认的入参在浏览器里就是"打了没反应"的假读数）。
 */
function previewModeOf(opts) {
  const raw = opts?.preview;
  if (raw === undefined || raw === 'full') return 'full';
  if (raw === 'none') return 'none';
  throw new HostError(
    `preview 只收 "full" | "none"（缺省 full；"none" = 剥每条命中 preview 字段；收到 ${JSON.stringify(raw)}）`,
  );
}

/* ---------------- MCP-PERF-S20（B18 引擎腿的镜像侧收口）逐段续取凭据 ---------------- */

/**
 * 与 Rust 引擎同尺的两把硬数字（lib.rs `SEARCH_PER_FILE_CAP` / `SEARCH_RESUME_SKIP_MAX`）。
 * 旧镜像自定的每文件 200 与引擎的 500 不同尺——续取的段算术（段起点 = ⌊偏移/500⌋×500）在
 * 200 尺上必然串位，「同查询同结果」的对拍合同也早就要求这一格对齐；本批收口到 500。
 */
const SEARCH_PER_FILE_CAP = 500;

/** 续取凭据的资源闸：skip 的绝对上限（超限**夹取**、回显给实际值——Rust 同口径，夹紧不静默）。 */
const SEARCH_RESUME_SKIP_MAX = 50_000;

/**
 * 腿3（B18 引擎腿的镜像侧）：`resumeAfterMatches` 逐段续取凭据。Rust DTO 是 `Option<usize>`
 * ⇒ 形状闸 = 非负整数，负数 / 小数 / 非数字显式拒收（serde 同判：整条请求失败）；缺省不带键
 * ＝ 0（与 `Some(0)` 逐字同产出）。单位是「该文件内的命中条数」——对**每个**候选文件先丢
 * N 条，再按每文件闸 / maxResults 收口；实际丢弃之和收口进 `resumeAppliedMatches` 回显
 * （对账位恒在，调用方靠「回显 == 凭据」判「续上了没有」）。
 */
function resumeAfterMatchesOf(opts) {
  const raw = opts?.resumeAfterMatches;
  if (raw === undefined) return 0;
  if (typeof raw !== 'number' || !Number.isInteger(raw) || raw < 0) {
    throw new HostError(
      `resumeAfterMatches 须为非负整数（该文件内先丢弃的命中条数；收到 ${JSON.stringify(raw)}）`,
    );
  }
  if (raw > SEARCH_RESUME_SKIP_MAX) {
    console.warn(`[debug-host] 续取凭据 ${raw} 超过资源闸 ${SEARCH_RESUME_SKIP_MAX}，已夹到上限（回显给实际丢弃条数）`);
    return SEARCH_RESUME_SKIP_MAX;
  }
  return raw;
}

/**
 * `search_text` 的 Node 镜像（口径对齐 `bridge/search.ts` 的 SearchResult）：
 * 列 UTF-16 code unit 与 Monaco 同轴；命中行超长以命中为中心开窗（省略号含在串里）。
 * `admitRead` 由宿实例注入（读域闸在 createDebugServer 的闭包里，这里不复制第二份真相）。
 */
async function searchText(state, request, admitRead) {
  const started = Date.now();
  const opts = request?.options ?? {};
  // S18：软时限与命中载荷模式（都可省；缺省 = 旧请求体逐字同形、应答零漂移——除 partial 账，
  // 那格与 Rust SearchResultDto 同形恒在，见 finalize）。
  const deadlineMs = deadlineMsOf(opts);
  const previewMode = previewModeOf(opts);
  // S20：逐段续取凭据（可省；缺省 0 = 旧请求体逐字同形、应答只多一个恒 0 的对账位）。
  const resumeSkip = resumeAfterMatchesOf(opts);
  const deadlineAt = deadlineMs === null ? null : started + deadlineMs;
  let deadlineHit = false;
  const roots = Array.isArray(request?.roots) ? request.roots.map(norm) : [];
  const query = String(request?.query ?? '');
  if (query === '') throw new HostError('检索词为空');
  for (const root of roots) admitRead(root); // 读域闸补位：旧实现的 walkFiles 绕过了它
  const extensions = (opts.extensions ?? []).map((e) => String(e).toLowerCase().replace(/^\./, ''));
  // include globs（P2-15）：只认相对检索根的路径，any-of；空/缺省时整段不生效（旧路径零改动）
  const includeGlobs = compileIncludeGlobs(opts.globs);
  // 排除模式（WS-10）：DTO → 规则序列（判据与 Rust 同向，见上面「排除模式的 Node 镜像腿」）
  const excludeRules = compileExcludeRules(opts.excludeGlobs ?? []);
  let matcher;
  // 全局标志：逐行扫时同一行的多处命中都要列出（口径对齐 Rust `find_iter(line)`）
  if (opts.isRegex) {
    try {
      matcher = new RegExp(query, opts.caseSensitive ? 'g' : 'gi');
    } catch (err) {
      throw new HostError(`正则不合法：${err?.message ?? String(err)}`);
    }
  } else {
    const esc = query.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    matcher = new RegExp(opts.wholeWord ? `(?<!\\w)${esc}(?!\\w)` : esc, opts.caseSensitive ? 'g' : 'gi');
  }
  // 普通文本查询（非正则、不含换行）走整串原生扫描快路径；正则查询保持逐行语义
  // （正则可能跨行，整串搜会改变 `a.*b` 这类查询的命中）。
  let fast = null;
  if (!opts.isRegex && !query.includes('\n') && !query.includes('\r')) {
    if (opts.caseSensitive && !opts.wholeWord) {
      fast = { kind: 'indexOf', needle: query };
    } else {
      const esc = query.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
      fast = {
        kind: 'regex',
        re: new RegExp(opts.wholeWord ? `(?<!\\w)${esc}(?!\\w)` : esc, opts.caseSensitive ? 'g' : 'gi'),
      };
    }
  }
  const maxResults = Math.max(1, Number(opts.maxResults ?? 2000));
  const files = [];
  let totalMatches = 0;
  // S20：续取实际丢弃条数（逐文件求和；不带凭据恒 0）——收口进 `resumeAppliedMatches` 对账位
  let resumeApplied = 0;
  let truncated = false;
  const skipped = { binary: 0, tooLarge: 0, unreadable: 0, filtered: 0, excluded: 0 };
  let filesScanned = 0;
  // S18：过滤后的候选总数（= Rust 的 total_files），finalize 的 partial 账要它——
  // `candidates` 本体在 try 块内，函数作用域只留这个读数。
  let candidateCount = 0;
  const searchId = Number(request.searchId);
  const cancelled = () => state.cancelledSearches.has(searchId);
  let wasCancelled = false;

  try {
    // 1) 目录遍历并行（结果保持 readdir 序；多根之间也并行，收口时按 roots 序拼接）。
    //    遍历失败（权限/句柄）计数进 unreadable——Rust `count_walk_error` 同账（S21 分诊账）。
    const walkLimit = createLimiter(WALK_CONCURRENCY);
    const walked = await Promise.all(roots.map((root) => walkFiles(root, 12, walkLimit)));
    const lists = walked.map((w) => w.files);
    skipped.unreadable += walked.reduce((n, w) => n + w.walkErrors, 0);
    const candidates = [];
    for (let li = 0; li < lists.length; li += 1) {
      // 排除判据的基准 = **相对该检索根**的路径（与 Rust `collect_files` 同一条尺子）；
      // 同时拿归一后的全路径再试一遍（作者抄地址栏的绝对写法也要能兑现）。
      const root = roots[li];
      for (const file of lists[li]) {
        if (extensions.length > 0) {
          const ext = path.extname(file).slice(1).toLowerCase();
          if (!extensions.includes(ext)) {
            skipped.filtered += 1;
            continue;
          }
        }
        // include globs 只吃**相对检索根**的 `/` 形态（与 Rust `walk_consider` 同一条尺子）；
        // 不匹配计入 filtered（与扩展名同一笔账），不进 excluded——两笔账混了就看不出是谁挡的
        if (includeGlobs.length > 0) {
          const rel = relSlashPath(root, file);
          if (!includeGlobs.some((re) => re.test(rel))) {
            skipped.filtered += 1;
            continue;
          }
        }
        if (excludeRules.length > 0) {
          const rel = relSlashPath(root, file);
          if (isExcludedByRules(excludeRules, rel, String(file).replace(/\\/g, '/'))) {
            skipped.excluded += 1;
            continue;
          }
        }
        candidates.push(file);
      }
    }
    candidateCount = candidates.length;

    // 2) 逐批并行扫描：批内并发、批间按 readdir 序收口 ⇒ 截断落点确定、读盘不无限超前。
    //    取消在批界与批内逐文件检查（cancel_search 从另一条 HTTP 请求落进来）。
    outer: for (let start = 0; start < candidates.length; start += SEARCH_CONCURRENCY) {
      if (cancelled()) {
        wasCancelled = true;
        break;
      }
      // S18 腿1：软时限到点不再领新批（在手的上一批已收口 ⇒ 停在文件边界，与 Rust
      // 「领取粒度」的软保证同向；领取前判 ⇒ 被丢下的文件不进 filesScanned 账）。
      if (deadlineAt !== null && Date.now() >= deadlineAt) {
        deadlineHit = true;
        break;
      }
      const slice = candidates.slice(start, start + SEARCH_CONCURRENCY);
      const batch = await Promise.all(
        slice.map(async (file) => {
          if (cancelled()) return null;
          filesScanned += 1;
          // S20：每文件预算在领取时刻读（与 Rust 主循环同一把尺：remaining = maxResults - 已收口命中；
          // 批内同值、批界收口后更新——腿只在「一片只剩一个文件」时发凭据，稠密单文件下逐位精确）。
          const cap = Math.max(0, Math.min(SEARCH_PER_FILE_CAP, maxResults - totalMatches));
          return { path: file, ...(await scanFile(file, matcher, cap, fast, resumeSkip)) };
        }),
      );
      for (const r of batch) {
        if (!r) continue;
        if (r.status === 'binary') skipped.binary += 1;
        else if (r.status === 'too-large') skipped.tooLarge += 1;
        else if (r.status === 'unreadable') skipped.unreadable += 1;
        // S20：续取账先落——「一条不剩」也可能是「跳完正好见底」，这一笔不许丢
        // （Rust FileOutcome::Miss(applied) 同口径；回显只统计实际丢掉的，不把请求值原样抄回来）。
        const applied = Math.min(r.entries.length, resumeSkip);
        if (applied > 0) resumeApplied += applied;
        const kept = applied > 0 ? r.entries.slice(applied) : r.entries;
        if (kept.length === 0) continue;
        if (totalMatches >= maxResults) {
          truncated = true;
          continue;
        }
        const room = maxResults - totalMatches;
        const take = kept.length > room ? kept.slice(0, room) : kept;
        if (kept.length > room || r.overflow) truncated = true;
        files.push({ path: r.path, matches: take });
        totalMatches += take.length;
        if (totalMatches >= maxResults) {
          truncated = true;
          break outer;
        }
      }
      if (cancelled()) {
        wasCancelled = true;
        break;
      }
    }
  } finally {
    // 生命周期收口：取消标记用完即清（旧实现只增不减，长会话里泄漏）
    state.cancelledSearches.delete(searchId);
  }
  return finalize(wasCancelled);

  function finalize(wasCancelled) {
    // S18 腿2：preview:"none" ⇒ 投影层剥每条命中 preview 字段（浅剥一格，其余字段原样保留）。
    // 账（totalMatches / truncated / skipped）在剥之前已按全量命中算好 ⇒ 与 full 逐位一致。
    const hitFiles =
      previewMode === 'none'
        ? files.map((f) => ({ ...f, matches: f.matches.map(({ preview: _stripped, ...rest }) => rest) }))
        : files;
    // S18 腿1 收口（与 Rust lib.rs 同一句纪律）：到点**且**还有没扫到的文件才算 partial——
    // 恰好在最后一批领完时到点，结果是完整的，报 partial 会骗调用方去续取。
    const partial = deadlineHit && filesScanned < candidateCount;
    return {
      files: hitFiles,
      totalMatches,
      truncated,
      cancelled: wasCancelled,
      filesScanned,
      skipped,
      elapsedMs: Date.now() - started,
      // S20 续取对账位（wire 形态与 Rust SearchResultDto 同形恒在；不带凭据恒 0）。
      // 回显只统计实际丢弃的：旧宿主（键缺席）与「认了但文件没那么长」（回显 < 请求值）
      // 必须可区分——腿靠「回显 == 凭据」判续上了没有。
      resumeAppliedMatches: resumeApplied,
      // 软时限账（S1 wire 形态，与 Rust SearchResultDto 同形恒在）：partial=false 时
      // partialReason 恒 null；当前唯一取值 "deadline"。与 truncated（命中上限）/ cancelled
      // （取消）三账分立——"为什么不全"各答各的。
      partial,
      partialReason: partial ? 'deadline' : null,
    };
  }
}

/* ------------------------------- 鉴权与来源闸 ------------------------------- */

/** 401 的固定应答文案（契约 §1.1 逐字对齐；不解释是哪一种失败——别给猜 token 的人加信息） */
const AUTH_ERROR = '调试宿鉴权失败：缺 token 或 token 不匹配（以会话文件里的 token 为准）';

/**
 * 常数时间比较：长度不等直接失败（`timingSafeEqual` 对不等长会抛），等长才逐字节比。
 * 走 `===` 的话「前缀对了几位」会泄漏在提前返回的时间差里——本机调试面也不留这个口子。
 */
function tokenEquals(expected, provided) {
  const a = Buffer.from(String(expected), 'utf-8');
  const b = Buffer.from(String(provided ?? ''), 'utf-8');
  if (a.length !== b.length) return false;
  return crypto.timingSafeEqual(a, b);
}

/**
 * Origin 白名单：只认回环来源（任意端口）。带 `Origin` 就说明请求是从某个网页发起的，
 * 而调试宿手里是宿主的读写面——任何第三方页面都不许借用户的浏览器打进来。
 */
function isLoopbackOrigin(origin) {
  let u;
  try {
    u = new URL(origin);
  } catch {
    return false;
  }
  if (u.protocol !== 'http:') return false;
  return u.hostname === '127.0.0.1' || u.hostname === 'localhost' || u.hostname === '[::1]';
}

/* ------------------------------- 服务本体 ------------------------------- */

export const SUPPORTED_COMMANDS = Object.freeze([
  'app_data_dir', 'append_frontend_log', 'cancel_search', 'choose_directory', 'choose_file',
  'choose_workspace_root', 'clear_write_domain', 'confirm_write_domain', 'copy_file', 'create_dir_exclusive',
  'create_file_exclusive', 'describe_extra_root', 'describe_write_domain', 'encode_string', 'ensure_dir',
  'export_file', 'list_dir', 'market_device_token', 'market_download', 'market_extract',
  'market_fetch_text', 'market_publish', 'open_url_external', 'path_exists', 'read_file_bytes_raw',
  'pick_directory', 'pick_save_path', 'read_files_raw', 'register_write_domain', 'remove_dir', 'remove_file', 'rename_path',
  'revoke_workspace_root', 'search_text', 'show_in_folder', 'start_watch', 'stat_file', 'stat_files', 'stop_watch',
  'updater_env_proxy', 'walk_dir', 'walk_dir_frame', 'workspace_roots', 'write_file_bytes',
]);

/**
 * 已知缺口集合：**Rust 有、镜像刻意没有**的那批（`launcher_*` 桌面壳独占能力 + 旧 base64 读通道）。
 *
 * 为什么镜像自己也要持一份，而不是运行时去 parse `packages/app/src-tauri/src/lib.rs`：
 * 1. 调试宿是运行时代码，跑在用户机器上；为了一句报错去读仓库里的 `.rs` 源码，路径假设、
 *    编码、解析失败全都会变成「宿起不来」的风险——报错诊断不值得换这个耦合；
 * 2. 解析 `generate_handler!` 是**测试**的职责（`tools/tests/debug-server-mirror.test.ts`），
 *    那里红了可以人去看，宿这里红了就是产品事故；
 * 3. 代价是两份清单可能漂移，所以漂移必须由一道闸盯住——见
 *    `tools/tests/debug-server-missing-command.test.ts` 里「缺口集合 × MIRROR_GAPS 逐字对账」那例。
 *
 * key = 命令名，value = 一句「web 模式为什么给不出」。value 只求**够用来下判断**，
 * 不抄测试里那份长原因（那份要写清参数形状，给维护者看；这份要短，会进页面报错文本）。
 */
export const MIRROR_GAP_COMMANDS = Object.freeze({
  // 旧 base64 读通道：页面侧已全走 read_file_bytes_raw 的二进制帧
  read_file_bytes: '旧 base64 读通道，页面侧已改走 read_file_bytes_raw 的二进制帧，镜像只实现 raw 一支',

  // MCP 端点（ADR-0013）：整块是桌面壳独占能力——端点必须 bind 127.0.0.1 并由 Rust 侧持有
  // 第四张授权表 / 审计 / 发现文件；web 调试宿既不启端点，也不该伪造「已授权」的会话面。
  mcp_start: '起 MCP 端点要桌面壳内 bind 127.0.0.1 + 第四张授权表 + 发现文件落盘，web 模式没有这套运行时',
  mcp_stop: '停 MCP 端点要收回桌面壳持有的 listener 与待决请求，web 模式没有端点运行时',
  mcp_status: '端点状态（端口 / 待决数 / 凭据）只存在于桌面壳的端点运行时',
  mcp_respond: '回填一次待决 MCP 请求要端点持有的 pending 表，web 模式没有端点',
  mcp_approve: '批准 MCP 工具授权要原子写第四张表 mcp_approvals.json，web 模式没有那份授权表',
  mcp_revoke: '吊销 MCP 工具授权同上，第四张表只由桌面壳持有',
  mcp_scope_query: '查 MCP 会话授权作用域要端点侧的 scope 状态，web 模式没有',
  mcp_audit_query: '读 mcp_audit.jsonl 审计要桌面壳 app_data 下的审计文件，web 模式没有那份落盘',
  mcp_latency_query: '读耗时台账与在途预算要端点运行时宿主侧独占写入的 LatencyLedger，web 模式没有、也不伪造零延迟',
  mcp_connections_query: '接入台账是端点运行时内的有界内存表（首条已鉴权请求起记），web 模式没有端点不该伪造已握手客户端',
  mcp_harness_query: '检测本机 Agent 客户端要桌面壳定位仓库 tools 目录并 spawn Node CLI 读真实用户配置，web 调试宿不读用户级配置、也不代答「装了哪些客户端」',
  mcp_harness_configure: '一键接入会写各客户端用户级配置文件（备份 + 原子替换），web 调试宿不写用户磁盘配置，避免浏览器模式改动真实客户端设置',
  mcp_default_grant_set: '默认签发策略只驻留桌面壳 MCP 端点内存并在首帧前写第四张授权表，web 模式没有端点与第四张表，不伪造授权状态',

  // 更新完成后的「立即重启」：要重新拉起宿主进程本身，web 调试宿没有可重启的壳
  updater_relaunch: '重启桌面壳进程（先走退出屏障再拉新实例），web 调试宿是浏览器 + Node，没有可重启的壳',

  // 启动器 · 原生对话框 / 真实盘布局（launcher 根目录与实例元数据只存在于桌面壳）
  launcher_pick_source_root: '要弹系统目录对话框选游戏源根，web 模式没有原生目录选择器',
  launcher_pick_write_root: '要按实例根布局与 root_id 挑写入根，依赖桌面壳持有的实例目录结构',
  launcher_instance_list: '实例清单来自桌面壳扫描真实 launcher 根目录，web 模式没有那套根与实例元数据',
  launcher_instance_get: '按 id 读实例元数据，依赖桌面壳的 launcher 根布局',
  launcher_instance_create: '建实例要落盘目录骨架与元数据，web 模式没有 launcher 根可落',
  launcher_instance_update: '改实例元数据要合并补丁并落盘，前提同 launcher_instance_create',
  launcher_instance_remove: '删实例（含 delete_files / keep_backups）是破坏性落盘操作，web 模式连实例都没有',
  launcher_instance_duplicate: '复制实例目录树要真实 launcher 根布局',
  launcher_instance_open_folder: '在系统文件管理器里打开实例目录，是操作系统外壳能力',
  launcher_trust_describe: '算实例可执行文件摘要并出确认框正文，依赖桌面壳的实例布局与信任表',
  launcher_trust_executable: '把实例可执行文件登记进信任表，这份安全库只存在于桌面壳',

  // 启动器 · 进程控制（挂起创建 / Job 收尸 / 日志泵）
  launcher_start: '拉起游戏进程要挂起创建 + Job 对象收尸 + 日志泵，web 模式没有可被收尸的子进程树',
  launcher_stop: '停实例进程走 Job 终止语义，依赖 launcher_start 建出来的进程',
  launcher_process_status: '查实例进程状态要进程句柄与 Job 记账，web 模式没有这张表',
  launcher_process_list: '列出全部实例进程要桌面壳的进程表',
  launcher_log_tail: '读日志泵写出的日志文件，web 模式既无泵也无产物',
  launcher_log_sessions: '枚举日志会话目录，同样依赖日志泵产物',
  launcher_log_read: '按游标读日志页，依赖日志泵产物',
  launcher_log_export: '导出日志会话连同诊断打包，依赖日志泵产物与诊断落盘',

  // 启动器 · 归档 / 内容包（解压闸与暂存盘的安全执法在 Rust 侧）
  launcher_pick_archive: '弹系统文件对话框选归档包，web 模式没有原生文件选择器',
  launcher_content_list: '列实例已装内容包要读实例根下的内容清单',
  launcher_content_plan: '解归档并出安装计划要过 Rust 侧的归档解压闸与暂存盘',
  launcher_content_apply: '按 plan_id 落盘安装，plan 本身由 Rust 侧产生',
  launcher_content_uninstall: '卸载内容包要按 files 回滚落盘',
  launcher_content_set_enabled: '开关内容包要改实例清单并落盘',
  launcher_content_set_order: '重排内容包加载顺序要写回实例清单',
  launcher_content_diagnose: '内容包冲突诊断要读实例清单并判定文件归属',

  // 启动器 · 工程投影 / 解投影（LAUNCH-L7B）：落点复验与安全执法都在桌面壳
  launcher_project_hash: '对真实工程根算逐文件摘要要先复验落点在启动器三方授权表里，web 模式没有那份授权表',
  launcher_project_extract: '解工程归档的落点由桌面壳的 launcher 布局唯一合成，解包要过归档逃逸与符号链接闸',

  // 启动器 · 存档备份 / 导入导出
  launcher_save_list: '列实例存档要扫实例存档目录',
  launcher_save_backups: '列存档备份清单要扫实例备份目录，web 模式没有那份备份盘',
  launcher_save_backup: '建存档备份要拷贝并落元数据',
  launcher_save_restore: '从 backup_id 还原存档（含 RestoreOptions 决议）要真实备份盘',
  launcher_save_delete_backup: '删备份目录是破坏性操作，要真实备份盘',
  launcher_save_import: '从归档导入存档要过解压闸与暂存盘，安全执法在 Rust 侧',
  launcher_save_apply_import: '按 plan_id 落盘导入结果，plan 由 Rust 侧产生',
  launcher_save_export: '把存档打包导出要写归档与清单',

  // 启动器 · 长任务簿记
  launcher_task_list: '在跑的长任务由 Rust 侧任务表持有（任务由 plan / backup 等命令派生）',
  launcher_task_cancel: '取消长任务要按 task_id 收回桌面壳的任务句柄',

  // 附加根逐根授权（第三张表 launcher/approvals.json）：授权表与落盘只在桌面壳，web 模式没有
  confirm_extra_root: '升可写要原子写第三张授权表 approvals.json，web 调试宿没有那份授权表（确认框在 App 里，但登记腿给不出）',
  revoke_extra_root: '降回只读要改第三张授权表 approvals.json（桌面壳持有），web 模式没有那份落盘',
  // 冷启动 CLI 路径接收：真实进程 argv 只在桌面壳里，web 模式没有 CLI 启动面
  cli_take_open_paths: '冷启动从宿主进程 argv 领打开路径，web 调试宿没有 CLI 启动参数这条通道',
  // 只读 Git 面板：走 Rust spawn_blocking + git 子进程，web 调试宿不复制 git 进程面
  git_status: '查会话根 git 状态要 Rust spawn_blocking 起 git 子进程读真实仓库，web 调试宿不复制该进程面',
  git_diff: '单文件 diff 同样经 Rust git 子进程并限长，web 调试宿不复制该进程面',
  // clone 会写盘：对话框即授权 + URL 白名单安全闸都在 Rust 侧
  clone_repository: '克隆要弹系统对话框选落点（写域授权）+ Rust 侧 URL 白名单拦参数注入，web 模式没有这套写盘授权通道',
});

const hasOwn = (obj, key) => Object.prototype.hasOwnProperty.call(obj, key);

/** 这条命令是不是「Rust 有、镜像刻意没有」——只有这一种情况才配「未实现」的定性 */
function isKnownGap(cmd) {
  return typeof cmd === 'string' && hasOwn(MIRROR_GAP_COMMANDS, cmd);
}

/** 两个命令名的最小编辑距离（插入 / 删除 / 替换各算 1）。命令名都是短 snake_case，两行滚动足够 */
function editDistance(a, b) {
  if (a === b) return 0;
  if (a.length === 0) return b.length;
  if (b.length === 0) return a.length;
  let prev = Array.from({ length: b.length + 1 }, (_, j) => j);
  const cur = new Array(b.length + 1);
  for (let i = 1; i <= a.length; i++) {
    cur[0] = i;
    for (let j = 1; j <= b.length; j++) {
      const cost = a[i - 1] === b[j - 1] ? 0 : 1;
      cur[j] = Math.min(prev[j] + 1, cur[j - 1] + 1, prev[j - 1] + cost);
    }
    prev = cur.slice();
  }
  return prev[b.length];
}

/**
 * 近似命令名推荐：编辑距离 ≤2（几乎一定是手滑）或前缀互含（可能是截断了名字）。
 *
 * 为什么**必须限量**（最多 3 条）：`launcher` 这种前缀能命中二十多条缺口命令，把候选全倒出来
 * 只是把「不知道叫什么」换成「不知道该看哪条」；报错文本的价值在于给出**一个明显的下一步**。
 * 同理排序把编辑距离近的排前面：距离 1 的命中是「你打错了一个字符」，而纯前缀命中只说明
 * 「你可能没写完」，后者更模糊，排在后面。
 *
 * 候选池同时含镜像已实现与缺口两类名字：拼错了缺口命令（`launcher_strat`）时，
 * 推出来的 `launcher_start` 会在下一次调用里落到「未实现」分支——那一支自己会解释清楚。
 */
function suggestCommandNames(cmd, knownNames) {
  const q = String(cmd).toLowerCase();
  if (q === '') return [];
  const scored = [];
  for (const name of knownNames) {
    const n = name.toLowerCase();
    if (n === q) continue;
    const d = editDistance(q, n);
    const prefix = n.startsWith(q) || q.startsWith(n);
    if (d > 2 && !prefix) continue;
    scored.push({ name, d, prefix });
  }
  scored.sort(
    (x, y) =>
      Number(x.d > 2) - Number(y.d > 2) ||
      x.d - y.d ||
      Number(x.prefix) - Number(y.prefix) ||
      x.name.length - y.name.length ||
      (x.name < y.name ? -1 : 1),
  );
  return scored.slice(0, 3).map((s) => s.name);
}

/**
 * 镜像命令表（**防漂移闸的锚点**，含实现体的全量表）。
 *
 * 为什么要有这道闸：本文件是桌面壳 `src-tauri/src/lib.rs` 命令面的手写 Node 镜像。
 * Rust 侧一加命令、这里没跟上，浏览器调试模式不会报「镜像缺了这条」，而是把
 * `invoke()` 变成一条普通的 `调试宿没有实现命令：xxx` 业务错误——看起来像功能坏了，
 * 实际是调试面落后（同 PITFALLS 275 / 277 的坑：两处实现靠人肉同步必然静默分叉）。
 * `tools/tests/debug-server-mirror.test.ts` 就是拿这张表与 `generate_handler![...]` 对账。
 *
 * 为什么是「先声明空壳、实例化时登记」而不是模块级 `export const = { ... }`：
 * 处理器闭包了**单个实例**的读写域状态（`state` / `admitRead` / `admitWrite` / 写临时名序号），
 * 脱离 `createDebugServer` 的上下文根本不存在，把字面量搬到模块作用域等于重写全部实现。
 * 因此这里只持有一份「名字 → 处理器」的登记表，由 `createDebugServer` 在命令表构造完就地并入。
 * 好处是闸读到的**不是源码文本，而是真正会被 `POST /invoke` 命中的那张表**——比正则扒字面量更硬。
 *
 * 注意：本表在第一次 `createDebugServer()` 之后才有键（同一次进程内多实例是幂等并集，
 * 键集恒定）。测试里必须先起一个实例再读，读空前请当成「实例没起来」而不是「没有命令」。
 */
export const DEBUG_HOST_COMMANDS = Object.create(null);

/**
 * 建一个调试宿实例（导出供 vitest 直接拉起；CLI 形态只是包了 argv 解析的这一层）。
 *
 * @param options {port?, sandbox, appdata, readonly?: string[], policy?: {chooseDir?, chooseFile?},
 *   token?: string, policyToken?: string, log?}
 */
export async function createDebugServer(options) {
  const log = options.log ?? (() => {});
  const sandbox = norm(options.sandbox);
  const appdata = norm(options.appdata);
  // 空串等同没给（CLI 偶尔会传 `--token ""`）——否则「有 token」的判定会被空串骗过，
  // 变成一道所有人都能过的闸
  const token = typeof options.token === 'string' && options.token !== '' ? options.token : null;
  const policyToken = typeof options.policyToken === 'string' && options.policyToken !== ''
    ? options.policyToken
    : token;
  const authRequired = token !== null;
  await fs.mkdir(path.join(appdata, 'kojo-logs'), { recursive: true });
  await fs.mkdir(path.join(sandbox, 'exports'), { recursive: true });

  const state = {
    readonlyRoots: [...(options.readonly ?? []).map(norm), sandbox, appdata],
    workspaceRoots: [],
    writeDomain: [],
    policy: { chooseDir: options.policy?.chooseDir ?? null, chooseFile: options.policy?.chooseFile ?? null },
    cancelledSearches: new Set(),
    recordedShellCalls: [],
  };
  const hub = createWatchHub(log);

  // 根表缓存（性能批）：readonly / workspace / writeDomain 只在域变更时重建小写归一表；
  // 命中判定每次只归一目标路径一次。错误文案仍用原始大小写根（可读）。
  let readRootsLower = null;
  let writeRootsLower = null;
  const invalidateRoots = () => {
    readRootsLower = null;
    writeRootsLower = null;
  };
  const readRoots = () => {
    readRootsLower ??= [...state.readonlyRoots, ...state.workspaceRoots].map(normLower);
    return readRootsLower;
  };
  const writeRoots = () => {
    writeRootsLower ??= [sandbox, appdata, ...state.workspaceRoots, ...state.writeDomain].map(normLower);
    return writeRootsLower;
  };
  const readRootsDisplay = () => [...state.readonlyRoots, ...state.workspaceRoots];
  const writeRootsDisplay = () => [sandbox, appdata, ...state.workspaceRoots, ...state.writeDomain];

  function admitRead(p) {
    if (!insideLower(normLower(p), readRoots())) {
      throw new HostError(
        `调试宿读域外路径被拒：${p}（可读根：${readRootsDisplay().join('；')}；要加根用 --readonly 或先 choose_workspace_root）`,
      );
    }
  }
  function admitWrite(p) {
    if (!insideLower(normLower(p), writeRoots())) {
      throw new HostError(
        `调试宿写域外路径被拒：${p}（可写根：${writeRootsDisplay().join('；')}；项目要可写需走注册写域 / 常驻工作区根）`,
      );
    }
  }

  async function walkDir(root, opts) {
    // 并行版（2026-10-26 性能批）：readdir / stat 走同一个有界限流器，输出顺序与旧实现
    // 逐项一致（readdir 序：目录项 → 该目录子树 → 下一个兄弟），方便 UI 差分。
    const maxDepth = Number.isFinite(opts?.maxDepth) ? opts.maxDepth : Infinity;
    const includeFiles = opts?.includeFiles !== false;
    const includeDirs = opts?.includeDirs !== false;
    const withMetadata = opts?.withMetadata === true;
    const limit = createLimiter(WALK_CONCURRENCY);
    const rec = async (dir, depth) => {
      let dirents;
      try {
        dirents = await limit(() => fs.readdir(dir, { withFileTypes: true }));
      } catch {
        return []; // 路径不存在 ⇒ 空数组（契约口径）
      }
      const pieces = [];
      for (const d of dirents) {
        const full = path.join(dir, d.name);
        if (d.isDirectory()) {
          if (includeDirs) pieces.push({ name: d.name, path: full, isDirectory: true });
          if (depth < maxDepth) pieces.push(rec(full, depth + 1));
        } else if (d.isFile() && includeFiles) {
          const entry = { name: d.name, path: full, isDirectory: false };
          if (withMetadata) {
            // 先发起 stat（并发），按 readdir 序 await；取不到就不填（契约：不许拿 0 兜底）
            entry.__meta = limit(() => fs.stat(full)).then(
              (st) => ({ mtimeMs: Math.round(st.mtimeMs), size: st.size }),
              () => null,
            );
          }
          pieces.push(entry);
        }
      }
      const out = [];
      for (const piece of pieces) {
        if (typeof piece?.then === 'function') {
          const sub = await piece;
          for (const e of sub) out.push(e);
          continue;
        }
        if (piece.__meta) {
          const meta = await piece.__meta;
          delete piece.__meta;
          if (meta) Object.assign(piece, meta);
        }
        out.push(piece);
      }
      return out;
    };
    return rec(root, 0);
  }

  let tmpWriteSeq = 0;
  const commands = {
    app_data_dir: async () => appdata,
    append_frontend_log: async (args) => {
      const stamp = new Date().toISOString();
      const line = `[${stamp}] [${String(args?.level ?? 'info')}] ${String(args?.message ?? '')}${
        args?.detail ? `\n  ${String(args.detail).split('\n').join('\n  ')}` : ''
      }\n`;
      const file = path.join(appdata, 'kojo-logs', `frontend-${stamp.slice(0, 10)}.log`);
      await fs.appendFile(file, line, 'utf-8');
    },
    cancel_search: async (args) => {
      state.cancelledSearches.add(Number(args?.searchId));
    },
    choose_directory: async () => state.policy.chooseDir,
    choose_file: async () => state.policy.chooseFile,
    choose_workspace_root: async (args) => {
      const chosen = state.policy.chooseDir;
      if (!chosen) return null;
      const root = norm(chosen);
      // 游戏目录防护（与 Rust 同口径）：与任一 forbid 根双向重叠 ⇒ 登记之前就拒
      const forbid = Array.isArray(args?.forbidRoots) ? args.forbidRoots : [];
      for (const f of forbid.map(norm)) {
        if (insideLower(normLower(root), [normLower(f)]) || insideLower(normLower(f), [normLower(root)])) {
          throw new HostError(
            `这个文件夹不能当项目位置：它与当前游戏的目录重叠（${f}）。请另选一个只存你自己作品的文件夹。`,
          );
        }
      }
      if (!state.workspaceRoots.some((r) => norm(r).toLowerCase() === root.toLowerCase())) {
        state.workspaceRoots.push(root);
        invalidateRoots();
        log(`[debug-host] 常驻工作区根已登记：${root}`);
      }
      return root;
    },
    // 目录选择：只选不授权（与 Rust `pick_directory` 同口径）
    pick_directory: async () => (state.policy.chooseDir ? norm(state.policy.chooseDir) : null),
    // 另存为落点选择：只交回路径，**一字节不写、不授予任何许可**（与 Rust `pick_save_path` 同口径；
    // 1028 批——落盘照旧回内核 io 写允许域双闸，页面上的写链路不因本应答放宽）
    pick_save_path: async () => (state.policy.chooseDir ? norm(state.policy.chooseDir) : null),
    revoke_workspace_root: async (args) => {
      const target = normLower(args?.path);
      if (target === '') throw new HostError('要撤销的项目位置不能是空路径。');
      const before = state.workspaceRoots.length;
      state.workspaceRoots = state.workspaceRoots.filter((r) => normLower(r) !== target);
      if (state.workspaceRoots.length === before) {
        throw new HostError(`这个位置不在已授权的项目位置清单里：${norm(args?.path)}（可能已经撤销过）`);
      }
      invalidateRoots();
      log(`[debug-host] 常驻工作区根已撤销：${norm(args?.path)}`);
    },
    clear_write_domain: async () => {
      state.writeDomain = [];
      invalidateRoots();
    },
    copy_file: async (args) => {
      const from = norm(args?.from);
      const to = norm(args?.to);
      admitRead(from);
      admitWrite(to);
      await fs.mkdir(path.dirname(to), { recursive: true });
      await fs.copyFile(from, to);
    },
    create_dir_exclusive: async (args) => {
      // 独占建目录（WS-01 的调试宿镜像）：非递归 mkdir，EEXIST ⇒ false（与 Rust create_dir 同口径）
      const p = norm(args?.path);
      admitWrite(p);
      try {
        await fs.mkdir(p);
        return true;
      } catch (err) {
        if (err?.code === 'EEXIST') return false;
        throw err;
      }
    },
    create_file_exclusive: async (args) => {
      // O_CREAT|O_EXCL：判存在与建文件是同一个原子调用，EEXIST ⇒ false（一个字节都不动）
      const p = norm(args?.path);
      admitWrite(p);
      try {
        const handle = await fs.open(p, 'wx');
        await handle.close();
        return true;
      } catch (err) {
        if (err?.code === 'EEXIST') return false;
        throw err;
      }
    },
    encode_string: async (args) => (await encodeString(String(args?.text ?? ''), args?.encoding)).toString('base64'),
    ensure_dir: async (args) => {
      const p = norm(args?.path);
      admitWrite(p);
      await fs.mkdir(p, { recursive: true });
    },
  export_file: async (args) => {
    // 对话框即授权的调试形态：落点固定在 sandbox/exports/<文件名>，返回全路径（界面会显示它）
    const name = path.basename(String(args?.fileName ?? 'export.bin'));
    if (name === '' || name === '.' || name === '..') {
      throw new HostError(`export_file 的文件名不合法：${JSON.stringify(String(args?.fileName ?? ''))}`);
    }
    const dest = path.join(sandbox, 'exports', name);
    await fs.writeFile(dest, Buffer.from(String(args?.data ?? ''), 'base64'));
    state.recordedShellCalls.push({ cmd: 'export_file', path: dest });
    if (state.recordedShellCalls.length > 200) state.recordedShellCalls.splice(0, state.recordedShellCalls.length - 200);
    return dest;
  },
    list_dir: async (args) => {
      const p = norm(args?.path);
      admitRead(p);
      try {
        const dirents = await fs.readdir(p, { withFileTypes: true });
        return dirents.map((d) => ({ name: d.name, path: path.join(p, d.name), isDirectory: d.isDirectory() }));
      } catch {
        return []; // 契约：不存在 ⇒ 空数组
      }
    },
    market_device_token: async () => failMarket('market_device_token'),
    market_download: async () => failMarket('market_download'),
    market_extract: async () => failMarket('market_extract'),
    market_fetch_text: async () => failMarket('market_fetch_text'),
    market_publish: async () => failMarket('market_publish'),
    open_url_external: async (args) => {
      state.recordedShellCalls.push({ cmd: 'open_url_external', url: String(args?.url ?? '') });
      if (state.recordedShellCalls.length > 200) state.recordedShellCalls.splice(0, state.recordedShellCalls.length - 200);
    },
    path_exists: async (args) => {
      const p = norm(args?.path);
      admitRead(p);
      try {
        await fs.access(p);
        return true;
      } catch {
        return false;
      }
    },
    read_file_bytes_raw: async (args) => {
      const p = norm(args?.path);
      admitRead(p);
      try {
        // 返回 Buffer：JSON 应答由响应层装 {__b64} 信封，二进制直传（?binary=1）原样回字节
        return await fs.readFile(p);
      } catch (err) {
        if (err?.code === 'ENOENT') throw new HostError(`文件不存在：${p}`);
        throw new HostError(`读文件失败：${p}（${err?.message ?? String(err)}）`);
      }
    },
    read_files_raw: async (args) => {
      const paths = Array.isArray(args?.paths) ? args.paths.map(norm) : [];
      // 并发 16 + open/fstat/read 一趟句柄（少一次路径查找）：批量打开项目时是单次最大读盘口
      const files = await mapPool(paths, 16, async (p) => {
        try {
          admitRead(p);
          const fh = await fs.open(p, 'r');
          try {
            const st = await fh.stat();
            if (!st.isFile()) {
              const err = new Error('不是普通文件');
              err.code = 'EISDIR';
              throw err;
            }
            const data = await fh.readFile();
            return { path: p, status: 'ok', mtimeMs: Math.round(st.mtimeMs), size: st.size, data };
          } finally {
            await fh.close().catch(() => {});
          }
        } catch (err) {
          if (err instanceof HostError) throw err; // 域外是整批拒绝，不是逐文件失败
          return {
            path: p,
            status: err?.code === 'ENOENT' ? 'not-found' : 'read-error',
            mtimeMs: null,
            size: null,
            data: EMPTY_BUFFER,
          };
        }
      });
      const total = files.reduce((acc, f) => acc + (f.data?.length ?? 0), 0);
      if (total > READ_BATCH_MAX_BYTES) {
        throw new HostError(
          `单次批量读 ${(total / 1048576).toFixed(1)} MiB 超上限 ${(READ_BATCH_MAX_BYTES / 1048576).toFixed(0)} MiB（base64 信封会再放大）——拆小批`,
        );
      }
      // 返回帧 Buffer：JSON 应答装信封；二进制直传原样送回（省 base64 1.33× 与页面 atob）
      return encodeReadFilesFrame(files);
    },
    register_write_domain: async (args) => {
      const root = norm(args?.root);
      admitRead(root); // 注册的根至少要在读域内（--readonly / sandbox / 常驻根）
      if (!state.writeDomain.some((r) => norm(r).toLowerCase() === root.toLowerCase())) {
        state.writeDomain.push(root);
        invalidateRoots();
      }
    },
    /**
     * App 内确认框的"描述半边"（2026-12-11 去原生弹窗批）：只校验落点并交回路径 + 后果说明，
     * 不登记、不扩大写域。页面拿到它才能把框画出来；真正登记仍由页面调 `confirm_write_domain`，
     * 而 web 调试宿对那一条**恒回 false**（见下）⇒ 框点「允许写入」也不会长出授权腿。
     */
    describe_write_domain: async (args) => {
      const root = norm(args?.root);
      const st = await fs.stat(root).catch(() => null);
      if (st === null || !st.isDirectory()) throw new HostError(`找不到这个项目文件夹：${root}`);
      if (path.parse(root).root === root) {
        throw new HostError(`写入确认取消：不能把整个磁盘根 ${root} 交给编辑器写入`);
      }
      return {
        path: root,
        description:
          '确认之后，编辑器可以修改这个文件夹里的文件（含它的子目录）。\n' +
          '备份、作者工作区与未保存快照仍写在编辑器自己的文件夹里。',
      };
    },
    describe_extra_root: async (args) => {
      const root = norm(args?.root);
      const st = await fs.stat(root).catch(() => null);
      if (st === null || !st.isDirectory()) throw new HostError(`找不到这个文件夹：${root}`);
      if (path.parse(root).root === root) {
        throw new HostError(`写入确认取消：不能把整个磁盘根 ${root} 交给编辑器写入`);
      }
      return {
        path: root,
        description:
          '确认之后，编辑器可以修改这个文件夹里的文件（含它的子目录）。\n' +
          '备份、作者工作区与未保存快照仍写在编辑器自己的文件夹里。',
      };
    },
    /**
     * 「允许编辑器写入这个文件夹」的调试宿对应物（2026-10-28 出路批；2026-12-11 框搬进 App）。
     * 调试宿没有授权表，也不该在这里长出第二条授权腿 ⇒ **恒回 `false`**（等于作者按了「取消」）：
     * 不登记、写域一格都不扩大（安全面不变式见 docs/DEBUG-MODE.md §五.9）。
     * 页面拿到 false 后保持只读 + 错误条仍在，与真壳上拒授权同形。
     */
    confirm_write_domain: async (args) => {
      log(
        `[debug-host] confirm_write_domain：web 调试宿没有写域授权表 ⇒ 如实拒（写域未扩大）：${norm(args?.root ?? '')}`,
      );
      return false;
    },
    remove_dir: async (args) => {
      const p = norm(args?.path);
      admitWrite(p);
      await fs.rm(p, { recursive: true, force: true }); // 不存在幂等成功（契约）
    },
    remove_file: async (args) => {
      const p = norm(args?.path);
      admitWrite(p);
      await fs.rm(p, { force: true });
    },
    rename_path: async (args) => {
      const from = norm(args?.from);
      const to = norm(args?.to);
      admitRead(from);
      admitWrite(to);
      await fs.mkdir(path.dirname(to), { recursive: true });
      await fs.rename(from, to);
    },
    search_text: async (args) => await searchText(state, args?.request, admitRead),
    show_in_folder: async (args) => {
      state.recordedShellCalls.push({ cmd: 'show_in_folder', path: String(args?.path ?? '') });
      if (state.recordedShellCalls.length > 200) state.recordedShellCalls.splice(0, state.recordedShellCalls.length - 200);
    },
    start_watch: async (args) => {
      const paths = (Array.isArray(args?.paths) ? args.paths : []).map(norm);
      for (const p of paths) admitRead(p);
      return await hub.start(paths);
    },
    stat_file: async (args) => {
      const p = norm(args?.path);
      admitRead(p);
      try {
        const st = await fs.stat(p);
        return { size: st.size, mtimeMs: Math.round(st.mtimeMs), isDirectory: st.isDirectory() };
      } catch {
        return null;
      }
    },
    stat_files: async (args) => {
      const paths = Array.isArray(args?.paths) ? args.paths.map(norm) : [];
      // 并发 16：本机实测 32/64 反而在 Defender 下抖动，16 的 p50 最稳（2026-10-26 性能批）
      const out = await mapPool(paths, 16, async (p) => {
        try {
          admitRead(p);
          const st = await fs.stat(p);
          return { path: p, exists: true, mtimeMs: Math.round(st.mtimeMs), size: st.size };
        } catch (err) {
          if (err instanceof HostError) throw err;
          return { path: p, exists: false, mtimeMs: null, size: null };
        }
      });
      return out;
    },
    stop_watch: async () => {
      hub.stopAll();
    },
    updater_env_proxy: async () => null,
    walk_dir: async (args) => {
      const p = norm(args?.path);
      admitRead(p);
      const opts = args?.opts ?? undefined;
      return await walkDir(p, opts);
    },
    // 紧凑帧通道（WALK-FRAME 批）：格式与 Rust `walk_frame_of` / 页面 `decodeWalkFrame` 逐字对应，
    // 四列 `类型\tmtime\tsize\t路径`，`%` 先行转义。桌面壳没有这条镜像 ⇒ 浏览器里的热开读数
    // 会与真壳分叉（多付几千对象的 IPC），所以这里必须给出同形实现，而不是登记成"web 给不出"。
    walk_dir_frame: async (args) => {
      const p = norm(args?.path);
      admitRead(p);
      const entries = await walkDir(p, args?.opts ?? undefined);
      const esc = (s) => s.replace(/[%\t\n\r]/g, (c) => ({ '%': '%25', '\t': '%09', '\n': '%0A', '\r': '%0D' })[c]);
      return entries
        .map((e) =>
          [
            e.isDirectory ? 'd' : 'f',
            Number.isFinite(e.mtimeMs) ? String(Math.round(e.mtimeMs)) : '',
            Number.isFinite(e.size) ? String(e.size) : '',
            esc(e.path),
          ].join('\t'),
        )
        .join('\n');
    },
    workspace_roots: async () => [...state.workspaceRoots],
    write_file_bytes: async (args) => {
      const p = norm(args?.path);
      admitWrite(p);
      // 原子写镜像（Rust 侧同目录临时文件 + rename）
      await fs.mkdir(path.dirname(p), { recursive: true });
      // 同毫秒并发写同目录也不许撞临时名（批量化调试会并发保存多个文件）
      const tmp = path.join(path.dirname(p), `.kojo-debug-tmp-${process.pid}-${Date.now()}-${tmpWriteSeq++}`);
      await fs.writeFile(tmp, Buffer.from(String(args?.data ?? ''), 'base64'));
      await fs.rename(tmp, p);
    },
  };

  // 镜像命令表登记到模块级锚点（见 `DEBUG_HOST_COMMANDS` 的说明）。不改任何处理器，
  // 只把这张表的名字-实现对应关系挂出去，供 `tools/tests/debug-server-mirror.test.ts` 对账
  // `generate_handler![...]`——Rust 加了命令而这里没跟上时，闸先红，而不是浏览器里静默假失败。
  Object.assign(DEBUG_HOST_COMMANDS, commands);

  function failMarket(cmd) {
    throw new HostError(
      `调试宿不支持市场网络命令（${cmd}）：市场链路的出网白名单 / 签名 / 暂存闸在桌面壳（Rust）侧，浏览器调试不复制这套执法——市场面板的联网功能请走桌面壳验证`,
    );
  }

  /** 页面侧 token 的两条合法通道：`Authorization: Bearer`（页面 fetch）或 `?token=`（EventSource 不能改头） */
  function pageTokenOk(req, url) {
    const bearer = (() => {
      const h = req.headers.authorization;
      if (typeof h !== 'string') return null;
      const m = /^Bearer[ \t]+(.+)$/i.exec(h.trim());
      return m ? m[1].trim() : null;
    })();
    if (bearer !== null && tokenEquals(token, bearer)) return true;
    const q = url.searchParams.get('token');
    return q !== null && tokenEquals(token, q);
  }

  const server = http.createServer((req, res) => {
    const url = new URL(req.url ?? '/', 'http://127.0.0.1');
    // 二进制直传选入（页面 web-host-transport 对两个二进制命令自动带 ?binary=1）：
    // 应答体原样回帧/字节，不走 base64 + JSON（大文件读的 1.33× 膨胀与页面 atob 全省）。
    // 命令返回非 Buffer / 命令失败 ⇒ 仍按 JSON 应答，旧页面与 CLI 无感。
    const wantBinary = url.searchParams.get('binary') === '1';
    // 跨站来源闸（无论有没有 token 都生效；挡的是"任意网页借用户浏览器打本机调试面"）。
    // 放在 OPTIONS 之前：预检也不给非法来源放行。
    const origin = typeof req.headers.origin === 'string' ? req.headers.origin : null;
    if (origin !== null && !isLoopbackOrigin(origin)) {
      json(res, 403, { ok: false, error: `调试宿拒绝跨站来源：${origin}` });
      return;
    }
    // CORS：页面在 vite 端口（如 1420），跨 origin fetch / EventSource 都要这条。
    // 合法 Origin 回显它本身（`*` 与凭证/精确来源不能并存），无 Origin（CLI/curl）保持 `*`。
    res.setHeader('access-control-allow-origin', origin ?? '*');
    res.setHeader('vary', 'Origin');
    res.setHeader('access-control-allow-headers', 'content-type, authorization, x-kojo-policy-token');
    res.setHeader('access-control-allow-methods', 'GET,POST,OPTIONS');
    if (req.method === 'OPTIONS') {
      res.writeHead(204);
      res.end();
      return;
    }
    if (req.method === 'GET' && url.pathname === '/health') {
      // 免鉴权：CLI 的 `status` 靠它判断宿是否活着，带上秘密反而让探活变成泄密通道
      json(res, 200, { ok: true, service: 'kojo-debug-host', pid: process.pid });
      return;
    }
    if (req.method === 'POST' && url.pathname === '/policy') {
      // `/policy` 只认 CLI 头：query 里的页面 token 会在地址栏/历史里留下，
      // 而改 policy 等于改读域（`readonly` 能把任意目录读进来）——不能与页面同权。
      if (authRequired) {
        const got = req.headers['x-kojo-policy-token'];
        if (typeof got !== 'string' || !tokenEquals(policyToken, got)) {
          json(res, 401, { ok: false, error: AUTH_ERROR });
          return;
        }
      }
      readBody(req)
        .then((body) => {
          const b = JSON.parse(body || '{}');
          if ('chooseDir' in b) state.policy.chooseDir = b.chooseDir === null ? null : norm(b.chooseDir);
          if ('chooseFile' in b) state.policy.chooseFile = b.chooseFile === null ? null : norm(b.chooseFile);
          if (Array.isArray(b.readonly)) {
            for (const r of b.readonly) {
              const root = norm(r);
              if (!state.readonlyRoots.includes(root)) {
                state.readonlyRoots.push(root);
                invalidateRoots();
              }
            }
          }
          json(res, 200, { ok: true, policy: state.policy });
        })
        .catch((err) => json(res, 400, { ok: false, error: String(err?.message ?? err) }));
      return;
    }
    // 页面侧鉴权（契约 §1.1）：`/invoke`、`/events`、`/config` 要 token；`/health` 与 `/policy`
    // 各自在上面单独处置。无 token 时整段跳过 ⇒ 既有直连路径逐字不变。
    if (
      authRequired &&
      (url.pathname === '/config' || url.pathname === '/invoke' || url.pathname === '/events') &&
      !pageTokenOk(req, url)
    ) {
      json(res, 401, { ok: false, error: AUTH_ERROR });
      return;
    }
    if (req.method === 'GET' && url.pathname === '/config') {
      json(res, 200, {
        ok: true,
        sandbox,
        appdata,
        readonlyRoots: state.readonlyRoots,
        workspaceRoots: state.workspaceRoots,
        writeDomain: state.writeDomain,
        policy: state.policy,
        recordedShellCalls: state.recordedShellCalls.slice(-50),
        supportedCommands: SUPPORTED_COMMANDS,
        // 页面要知道"要不要带 token"，但 token 值一个字节都不许出现在应答里
        authRequired,
      });
      return;
    }
    if (req.method === 'POST' && url.pathname === '/invoke') {
      readBody(req)
        .then(async (body) => {
          let req2;
          try {
            req2 = JSON.parse(body || '{}');
          } catch {
            json(res, 400, { ok: false, error: '/invoke 应答体不是 JSON' });
            return;
          }
          const cmdName = typeof req2?.cmd === 'string' ? req2.cmd : '';
          const cmdLabel = cmdName === '' ? String(req2?.cmd) : cmdName;
          const handler = hasOwn(commands, cmdName) ? commands[cmdName] : undefined;
          if (!handler) {
            /* 「镜像未实现」与「命令名拼错」必须分开报——这是本批的全部意义所在。
             *
             * 未合并成一条的理由：两者的**下一步完全不同**。镜像未实现 ⇒ 功能在这个模式下就是
             * 不存在，别在 web 里继续查、换真壳；命令名拼错 ⇒ 改一个字符就好。合并成一句
             * 「没有实现命令：xxx」时，两种都会被读成「功能坏了」或「命令名写错了」，排障方向直接跑偏。
             *
             * 状态码也分开（页面不依赖它——`web-host-transport` 只看 body.ok 与 error 文本——
             * 但 CLI / 脚本 / curl 可以只凭状态码分流，不用解析中文文案）：
             * - 501 Not Implemented：服务端认识这个能力，本实现不提供 ⇒ 镜像缺口；
             * - 404 Not Found：根本没有这个名字 ⇒ 拼错。
             * 不用 200：那会让「命令失败」与「没有这条命令」在传输层同形（旧行为正是如此）。
             */
            if (isKnownGap(cmdName)) {
              const reason = MIRROR_GAP_COMMANDS[cmdName];
              const next =
                '这条命令只在桌面壳可用：换真壳模式验证 node tools/debug-cli.mjs shell';
              json(res, 501, {
                ok: false,
                code: 'mirror_missing',
                cmd: cmdName,
                reason,
                next,
                error: `调试宿没有实现命令：${cmdName}——web 模式无镜像（${reason}）。${next}`,
              });
              return;
            }
            const suggestions = suggestCommandNames(cmdLabel, [
              ...Object.keys(commands),
              ...Object.keys(MIRROR_GAP_COMMANDS),
            ]);
            const hint =
              suggestions.length > 0
                ? `你是不是想用：${suggestions.join(' / ')}`
                : '没有相近的命令名可推荐（全量清单见 GET /config 的 supportedCommands）';
            json(res, 404, {
              ok: false,
              code: 'unknown_command',
              cmd: cmdLabel,
              suggestions,
              error: `调试宿没有实现命令：${cmdLabel}——Rust 与镜像都没有这条命令，疑似拼错。${hint}`,
            });
            return;
          }
          try {
            const value = await handler(req2?.args ?? {});
            if (wantBinary && Buffer.isBuffer(value)) {
              res.writeHead(200, {
                'content-type': 'application/octet-stream',
                'content-length': value.length,
              });
              res.end(value);
              return;
            }
            json(res, 200, {
              ok: true,
              value:
                value === undefined
                  ? null
                  : Buffer.isBuffer(value)
                    ? { __b64: value.toString('base64') }
                    : value,
            });
          } catch (err) {
            const error = err instanceof HostError ? err.message : `${err?.message ?? String(err)}`;
            log(`[debug-host] 命令失败 ${req2?.cmd}: ${error}`);
            json(res, 200, { ok: false, error });
          }
        })
        .catch((err) => json(res, 400, { ok: false, error: String(err?.message ?? err) }));
      return;
    }
    if (req.method === 'GET' && url.pathname === '/events') {
      res.writeHead(200, {
        'content-type': 'text/event-stream',
        'cache-control': 'no-cache',
        connection: 'keep-alive',
      });
      res.write(`retry: 2000\n\n`);
      res.write(`event: kojo:debug-notice\ndata: ${JSON.stringify({ hello: 'kojo-debug-host' })}\n\n`);
      hub.sseClients.add(res);
      req.on('close', () => hub.sseClients.delete(res));
      return;
    }
    json(res, 404, { ok: false, error: `调试宿没有这个路由：${req.method} ${url.pathname}` });
  });

  await new Promise((resolve, reject) => {
    server.once('error', reject);
    // 只绑回环：这是一个本机调试面，不是服务
    server.listen(options.port ?? 0, '127.0.0.1', resolve);
  });

  return {
    port: server.address().port,
    sandbox,
    appdata,
    async close() {
      hub.stopAll();
      for (const res of hub.sseClients) {
        try {
          res.end();
        } catch {}
      }
      hub.sseClients.clear();
      await new Promise((resolve) => server.close(resolve));
    },
  };
}

function json(res, status, body) {
  const text = JSON.stringify(body);
  res.writeHead(status, { 'content-type': 'application/json; charset=utf-8' });
  res.end(text);
}

function readBody(req, limit = 64 * 1024 * 1024) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    let size = 0;
    req.on('data', (c) => {
      size += c.length;
      if (size > limit) {
        reject(new Error('请求体超限（64 MiB）'));
        req.destroy();
        return;
      }
      chunks.push(c);
    });
    req.on('end', () => resolve(Buffer.concat(chunks).toString('utf-8')));
    req.on('error', reject);
  });
}

/* ------------------------------- CLI 形态 ------------------------------- */

function parseArgv(argv) {
  const out = { port: DEFAULT_PORT, readonly: [], _: [] };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === '--port') out.port = Number(argv[++i]);
    else if (a === '--sandbox') out.sandbox = argv[++i];
    else if (a === '--appdata') out.appdata = argv[++i];
    else if (a === '--readonly') out.readonly.push(argv[++i]);
    else if (a === '--choose-dir') out.chooseDir = argv[++i];
    else if (a === '--choose-file') out.chooseFile = argv[++i];
    else if (a === '--token') out.token = argv[++i];
    else if (a === '--policy-token') out.policyToken = argv[++i];
    else if (a === '--quiet') out.quiet = true;
    else out._.push(a);
  }
  return out;
}

// `node tools/debug-server.mjs` 直跑（被 import 时不执行——测试走 createDebugServer）
if (import.meta.url === pathToFileURL(process.argv[1] ?? '').href) {
  // 反哺修（2026-10-25）：长会话里 uncaught / unhandled rejection 不许无声带走宿——先落日志
  // 再退（退出码保留给 watchChild 记账；真 OOM 是 Rust/进程级杀，由 CLI 侧 --max-old-space-size 兜）
  process.on('uncaughtException', (err) => {
    console.error(`[debug-host] uncaughtException：${err?.stack ?? err}`);
  });
  process.on('unhandledRejection', (reason) => {
    console.error(`[debug-host] unhandledRejection：${reason?.stack ?? reason}`);
  });
  const args = parseArgv(process.argv.slice(2));
  // 默认落点在系统临时目录（debugHome）：仓库内的运行时残留会弄红对仓库建 watcher 的
  // 别的工具（PITFALLS 189 姊妹坑，2026-10-24 实测）；要放仓库用 --sandbox/--appdata 显式给。
  const base = debugHome();
  const sandbox = norm(args.sandbox ?? path.join(base, 'sandbox'));
  const appdata = norm(args.appdata ?? path.join(base, 'appdata'));
  const log = args.quiet ? () => {} : (s) => console.log(s);
  createDebugServer({
    port: args.port,
    sandbox,
    appdata,
    readonly: args.readonly,
    policy: { chooseDir: args.chooseDir ?? null, chooseFile: args.chooseFile ?? null },
    token: args.token,
    policyToken: args.policyToken,
    log,
  })
    .then((server) => {
      log(`[debug-host] 就绪：http://127.0.0.1:${server.port}（sandbox=${sandbox}，appdata=${appdata}）`);
      if (args.token) log('[debug-host] 已开启 token 鉴权（/config 的 authRequired=true）');
      log(`[debug-host] 页面侧用法：在编辑器地址后加 ?kojo-debug=1（或 ?kojo-debug=${server.port}）`);
      const shutdown = () => {
        server.close().then(() => process.exit(0));
      };
      process.on('SIGINT', shutdown);
      process.on('SIGTERM', shutdown);
    })
    .catch((err) => {
      if (err?.code === 'EADDRINUSE') {
        console.error(`[debug-host] 端口 ${args.port} 已被占用（换 --port，或先 node tools/debug-cli.mjs stop）`);
        process.exit(2);
      }
      console.error(`[debug-host] 起不来：${err?.stack ?? err}`);
      process.exit(1);
    });
}
