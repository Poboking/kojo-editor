import { existsSync, promises as fs } from 'node:fs';
import * as nodePath from 'node:path';
import iconv from 'iconv-lite';
import { DECODE_LABEL } from '@kojo/plugin-api';
import type {
  BatchFileStat,
  DirEntry,
  FileChangeKind,
  FileEncoding,
  FileStat,
  PlatformBridge,
  RawFileRead,
  RemoteDownload,
  RemoteDownloadOptions,
  RemoteExtractLimits,
  RemoteExtractResult,
  RemoteText,
  RemoteTextOptions,
  Unsubscribe,
  WalkOptions,
  WatchCallback,
  WatchFailure,
  WatchReportCallback,
} from '@kojo/plugin-api';

/**
 * Node 平台桥（测试与 CLI 用）。
 * 生产环境由 Tauri 壳的 Rust 侧提供同接口实现（encoding_rs + notify + rfd）。
 * **刻意不实现 `PlatformBridge.launcher`**（起进程 / 原生对话框 / 信任确认都只在桌面壳里）：缺席即「无此能力」，内核透传层给一句人话，这里不造假实例库。
 */

/** 本桥原子写的临时文件名（`.{name}.{pid}.{ms}.tmp`）——与 Rust 侧同口径过滤掉 */
function isAtomicWriteTemp(relativePath: string): boolean {
  const name = relativePath.split(/[\\/]/).pop() ?? '';
  return name.startsWith('.') && name.endsWith('.tmp');
}

// 解码标签表 = `@kojo/plugin-api` 的 `DECODE_LABEL` 单源（W12 ENC-SRC）：
// 本桥与 Tauri 桥 import 同一张表，"两桥同形"在构造上成立（PITFALLS 73 教训的解码侧对应物）。

/** 批量原语的并行度（与 Rust 侧 `BATCH_READ_THREADS` 同量级：读并行 8） */
const BATCH_IO_CONCURRENCY = 8;

/**
 * `FileEncoding` → iconv-lite 编码名（**只在编码方向需要转译**）。
 *
 * 唯一一处转译：`gbk` → `gb18030`（C-2，2026-12）。
 *
 * 为什么：WHATWG 的 GBK 与 GB18030 **共用一个编码器**（spec 的 gb18030 encoder；两档只差
 * 解码侧的边界处理），`encoding_rs::GBK` 因此在产品路径上能把四字节区（如 U+20000）编成
 * 真正的 GB18030 四字节序列。iconv-lite 的 `'gbk'` 却是 cp936 **码表**（只到两字节），
 * 编不动的字符被它**静默换成 `?`**——测试桥于是在"产品会写出四字节"的地方写出一串 `0x3F`，
 * 量具与产品对不上（本项目已为此付过一次排查成本：GB18030 四字节文本在测试里读回来是
 * `"�2�6�5�7"`）。改吃 `gb18030` 码表后两个方向都对得上，且**不放松**任何判据：
 * 真编不动的字符 iconv 仍按 `?` 处理，产品侧 `encode_string_of` 仍按 `had_errors` 拒写。
 *
 * 解码方向**不转译**：`decode` 走 `TextDecoder(DECODE_LABEL[enc])`，`gbk` 标签在 WHATWG
 * 里本来就是 gb18030 解码器，与 Rust 逐字节同判据（这条由 `bridge-decode.test.ts` 钉着）。
 */
function iconvNameOf(encoding: FileEncoding): string {
  return encoding === 'gbk' ? 'gb18030' : encoding;
}

/** 保序限并发（结果按下标回位；node 侧无 IPC，等价于 Rust 侧的线程池读） */
async function mapLimitOrdered<T, R>(items: readonly T[], limit: number, fn: (x: T) => Promise<R>): Promise<R[]> {
  const out: R[] = new Array(items.length) as R[];
  let cursor = 0;
  const workers = Array.from({ length: Math.min(limit, items.length) }, async () => {
    for (;;) {
      const i = cursor++;
      if (i >= items.length) return;
      out[i] = await fn(items[i]!);
    }
  });
  await Promise.all(workers);
  return out;
}

export class NodeBridge implements PlatformBridge {
  /**
   * @param dataDir 应用数据目录（等价 Rust 的 appDataDir）
   * @param authorizedRoots 假装"平台已常驻授权的项目位置根"（2026-10-14 自选位置批的测试面）：
   *   Node 侧弹不出目录对话框，多根链路靠这里喂名单。默认空 = 只有默认工作区根。
   */
  constructor(
    private readonly dataDir: string,
    private readonly authorizedRoots: string[] = [],
  ) {}

  async readFileBytes(path: string): Promise<Uint8Array> {
    const buf = await fs.readFile(path);
    return new Uint8Array(buf.buffer, buf.byteOffset, buf.byteLength);
  }

  /**
   * 批量读（2026-10-16 批量 IO 批）：与 Tauri 侧同语义——逐文件失败不抛整批、
   * 三态归类（缺文件 = not-found、其余读错 = read-error）与 Rust 侧逐字对应、
   * **保序**且读并行（并发 8，与 Rust `BATCH_READ_THREADS` 同量级）。
   * node 侧无 IPC，直接 fs；行为以契约（`RawFileRead`）为准、与 tauri 侧对齐。
   */
  async readFilesRaw(paths: readonly string[]): Promise<RawFileRead[]> {
    return mapLimitOrdered(paths, BATCH_IO_CONCURRENCY, async (path): Promise<RawFileRead> => {
      try {
        const [buf, st] = [await fs.readFile(path), await fs.stat(path)];
        return {
          path,
          status: 'ok',
          mtimeMs: st.mtimeMs,
          size: st.size,
          data: new Uint8Array(buf.buffer, buf.byteOffset, buf.byteLength),
        };
      } catch (err) {
        const code = (err as NodeJS.ErrnoException).code;
        return {
          path,
          status: code === 'ENOENT' ? 'not-found' : 'read-error',
          mtimeMs: null,
          size: null,
          data: new Uint8Array(0),
        };
      }
    });
  }

  async statFiles(paths: readonly string[]): Promise<BatchFileStat[]> {
    return mapLimitOrdered(paths, BATCH_IO_CONCURRENCY, async (path): Promise<BatchFileStat> => {
      try {
        const st = await fs.stat(path);
        return { path, exists: true, mtimeMs: st.mtimeMs, size: st.size };
      } catch {
        return { path, exists: false, mtimeMs: null, size: null };
      }
    });
  }

  async writeFileBytes(path: string, data: Uint8Array): Promise<void> {
    // 原子写：同目录临时文件 + rename
    const dir = nodePath.dirname(path);
    await fs.mkdir(dir, { recursive: true });
    const tmp = nodePath.join(dir, `.${nodePath.basename(path)}.${process.pid}.${Date.now()}.tmp`);
    await fs.writeFile(tmp, Buffer.from(data));
    await fs.rename(tmp, path);
  }

  async ensureDir(path: string): Promise<void> {
    await fs.mkdir(path, { recursive: true });
  }

  /**
   * 独占创建：本桥**不复刻**（照 `chooseFile` / `exportFile` 的缺席口径）。
   *
   * "判存在 + 创建"原子性只在桌面壳的 Rust 侧（`CREATE_NEW` / `mkdir`）成立；测试桥
   * 再实现一份 `wx` 也证明不了生产语义，反倒会造出第二份真相让人误以为已验过。
   * 判据要跑这条链路时在实例上覆盖这两个方法即可（`io.test.ts` 的 `bridgeWith` 同形）。
   */
  async createFileExclusive(): Promise<boolean> {
    throw new Error('createFileExclusive is not supported by NodeBridge');
  }

  async createDirExclusive(): Promise<boolean> {
    throw new Error('createDirExclusive is not supported by NodeBridge');
  }

  async listDir(path: string): Promise<DirEntry[]> {
    try {
      const entries = await fs.readdir(path, { withFileTypes: true });
      return entries.map((e) => ({
        name: e.name,
        path: nodePath.join(path, e.name),
        isDirectory: e.isDirectory(),
      }));
    } catch {
      return [];
    }
  }

  /**
   * 递归遍历——**只枚举，不兑现 `filter`**（2026-10-16 桥分叉批）。
   *
   * 旧实现自己递归时顺手应用了 `opts.filter`（含"目录判 false ⇒ 剪子树"），
   * 而跨进程的 Tauri 桥**做不到**（闭包过不了 JSON）⇒ 测试口径与生产口径分叉，
   * 生产里整棵 ERB 根被当成筛过的结果逐份串行读，开项目多花 24.4 秒。
   * 现在谓词只在内核 `FileIOServiceImpl.walkDir` 兑现一次，本桥与真壳同形：
   * 收到的 opts 里已经没有 `filter`。
   */
  async walkDir(root: string, opts?: WalkOptions): Promise<DirEntry[]> {
    const out: DirEntry[] = [];
    const maxDepth = opts?.maxDepth ?? Number.POSITIVE_INFINITY;
    const includeFiles = opts?.includeFiles ?? true;
    const includeDirs = opts?.includeDirs ?? false;
    const withMetadata = opts?.withMetadata ?? false;
    // 扩展名白名单（P0-3 批 6）：与 Rust `walk_dir_of` **同一口径**——
    // 小写含点、只筛文件输出、不剪枝、目录条目不受影响。点开头（`i <= 0`）与无扩展名判否，
    // 与 `entry_path.extension()` 的行为对齐。
    const extensions = (opts?.extensions ?? []).map((x) => x.toLowerCase());
    const extOk = (name: string): boolean => {
      if (extensions.length === 0) return true;
      const i = name.lastIndexOf('.');
      if (i <= 0) return false;
      return extensions.includes(name.slice(i).toLowerCase());
    };

    const walk = async (dir: string, depth: number): Promise<void> => {
      if (depth > maxDepth) return;
      const entries = await this.listDir(dir);
      for (const entry of entries) {
        if (entry.isDirectory) {
          if (includeDirs) out.push(entry);
          await walk(entry.path, depth + 1);
        } else if (includeFiles && extOk(entry.name)) {
          let filled = entry;
          if (withMetadata) {
            // 与 stat() 同源取值：mtimeMs/size 必须与逐文件 stat 一致，否则索引的体量指纹会漂
            try {
              const s = await fs.stat(entry.path);
              filled = { ...entry, mtimeMs: s.mtimeMs, size: s.size };
            } catch {
              filled = entry; // 取不到就留空 ⇒ 调用方退化回 stat，绝不伪造 0
            }
          }
          out.push(filled);
        }
      }
    };
    await walk(root, 0);
    return out;
  }

  async exists(path: string): Promise<boolean> {
    try {
      await fs.access(path);
      return true;
    } catch {
      return false;
    }
  }

  async stat(path: string): Promise<FileStat | null> {
    try {
      const s = await fs.stat(path);
      return { size: s.size, mtimeMs: s.mtimeMs, isDirectory: s.isDirectory() };
    } catch {
      return null;
    }
  }

  async rename(from: string, to: string): Promise<void> {
    await fs.rename(from, to);
  }

  async copyFile(from: string, to: string): Promise<void> {
    await fs.mkdir(nodePath.dirname(to), { recursive: true });
    await fs.copyFile(from, to);
  }

  async removeFile(path: string): Promise<void> {
    await fs.unlink(path);
  }

  async removeDir(path: string): Promise<void> {
    await fs.rm(path, { recursive: true, force: true });
  }

  async watchDirs(
    paths: string[],
    onEvent: WatchCallback,
    onReport?: WatchReportCallback,
  ): Promise<Unsubscribe> {
    const watchers: Array<ReturnType<typeof import('node:fs').watch>> = [];
    const failures: WatchFailure[] = [];
    const watched: string[] = [];
    const { watch } = await import('node:fs');
    for (const p of paths) {
      try {
        const w = watch(p, { recursive: true }, (eventType, filename) => {
          if (!filename) return;
          // 与 Rust 侧 is_atomic_write_temp 同口径：本桥自己的原子写产物不算内容变更
          if (isAtomicWriteTemp(filename.toString())) return;
          // kind 真实化（2026-10-16 修复批）：rename 且目标已消失 = 删除 → 'unlink'
          //（与 Rust 宿主 normalize_event_kind 的 Remove/RenameFrom → unlink 同口径）。
          // 其余保守报 'change'：node 的 rename 事件区分不出"新建"，不发明 add 判定。
          const full = nodePath.join(p, filename.toString());
          const kind: FileChangeKind =
            eventType === 'rename' && !existsSync(full) ? 'unlink' : 'change';
          onEvent(kind, full);
        });
        w.on('error', (err) => onReport?.({ type: 'error', reason: String(err) }));
        watchers.push(w);
        watched.push(p);
      } catch (err) {
        failures.push({ root: p, reason: err instanceof Error ? err.message : String(err) });
      }
    }
    onReport?.({ type: 'started', watched, failures });
    return () => {
      for (const w of watchers) w.close();
    };
  }

  async chooseDirectory(): Promise<string | null> {
    throw new Error('chooseDirectory is not supported by NodeBridge');
  }

  async exportFile(): Promise<string | null> {
    // 同上：单文件导出依赖系统保存对话框
    throw new Error('exportFile is not supported by NodeBridge');
  }

  async chooseWorkspaceRoot(): Promise<string | null> {
    // 同上：自选项目位置依赖系统目录对话框（且授权登记发生在平台命令内）
    throw new Error('chooseWorkspaceRoot is not supported by NodeBridge');
  }

  async revokeWorkspaceRoot(): Promise<void> {
    // 撤销同样只能走桌面壳的两份清单（workspace_roots.txt / approved_roots.txt）；
    // 本桥的授权是构造参数喂进来的内存名单，没有可撤销的落盘状态
    throw new Error('revokeWorkspaceRoot is not supported by NodeBridge');
  }

  /**
   * 远程取文本：**本桥刻意不复刻白名单**（那是 Rust 侧唯一真源，抄一份必然漂），
   * 也不降级去 `fetch()`。生产口径 = 无此能力即抛错，调用侧自解释呈现（照 `exportFile`）。
   * 判据要跑刷新链路时在实例上覆盖这一个方法即可（见 `integration-market.test.ts`）。
   */
  // 签名与契约一致（桥的替身若把参数抹掉，判据里覆盖这个方法就编不过 ⇒ 桩本身也得跟着契约走）
  async fetchText(_url?: string, _opts?: RemoteTextOptions): Promise<RemoteText> {
    throw new Error('本平台的桥没有远程取文本能力（Node 测试桥）');
  }

  /**
   * 容器下载 / 解压：**本桥同样不复刻**（出网白名单与 ZIP 安全解压的唯一真源在 Rust，
   * 在测试桥里再写一份 = 那条"不许有第二份实现"的口径当场作废）。
   * 判据要跑装包编排链路时在实例上覆盖这两个方法即可（见 `integration-market.test.ts`）——
   * 覆盖只证明**编排顺序与拒因**，不证明解压。
   */
  async marketDownload(_url?: string, _containerName?: string, _opts?: RemoteDownloadOptions): Promise<RemoteDownload> {
    throw new Error('本平台的桥没有容器下载能力（Node 测试桥）');
  }

  async marketExtract(
    _containerName?: string,
    _targetName?: string,
    _limits?: RemoteExtractLimits,
  ): Promise<RemoteExtractResult> {
    throw new Error('本平台的桥没有容器解压能力（Node 测试桥）');
  }

  async listWorkspaceRoots(): Promise<string[]> {
    // 生产侧由 Rust 从 `<appDataDir>/workspace_roots.txt` 读回；本桥用构造参数喂同一份名单
    return [...this.authorizedRoots];
  }

  appDataDir(): Promise<string> {
    return Promise.resolve(this.dataDir);
  }

  async decode(bytes: Uint8Array, encoding: FileEncoding): Promise<string> {
    const dec = new TextDecoder(DECODE_LABEL[encoding]);
    return dec.decode(bytes);
  }

  async encode(text: string, encoding: FileEncoding): Promise<Uint8Array> {
    // 多字节 CJK 族（iconv-lite 与 encoding_rs/TextDecoder 同为 WHATWG/微软代码页口径）
    if (encoding === 'shift_jis' || encoding === 'gbk' || encoding === 'gb18030' || encoding === 'big5') {
      return new Uint8Array(iconv.encode(text, iconvNameOf(encoding)));
    }
    if (encoding === 'utf-16le') {
      return new Uint8Array(iconv.encode(text, 'utf-16le'));
    }
    if (encoding === 'utf-16be') {
      return new Uint8Array(iconv.encode(text, 'utf-16be'));
    }
    const body = encoding === 'utf-8-bom' ? `\uFEFF${text}` : text;
    return new TextEncoder().encode(body);
  }
}
