/**
 * 走查的**在途合并 + 覆盖复用**（WALK-COALESCE 批，2026-12-10）。
 *
 * 真壳取证（工具栏语料）：开项目后 40ms 内，同一份 `個人口上` 被
 * `walkDir({includeFiles:true,includeDirs:false})` 问了 **6 次**——命令面板源文件清单 ×3、
 * 文件树冷开快照、文档收集、项目加载；参数逐字相同，各走各的盘，单趟墙钟因此从空闲
 * 0.21s 抬到 0.83s。更要命的是这一问整棵落在**索引那趟** `…\ERB`（4,263 份文件）之内：
 * 索引正在走同一片盘，UI 又从里面另起一趟走 2,406 份——同一批目录项，付了两份钱。
 *
 * 本文件钉五条纪律（内核 `FileIOServiceImpl.walkDir` 的合并执行器）：
 * 1. 同一 (根, 枚举参数) 在途 ⇒ 桥**只被调一次**，多方拿到同一份结果；
 * 2. `filter` 不进合并键：同一趟枚举可以喂不同的谓词，各拿各的筛后集合；
 * 3. 参数有一处不同（includeFiles / withMetadata / maxDepth）⇒ 各走各的，绝不串味；
 * 4. **覆盖复用**：子问落在在途那一趟的子树里、且祖趟给得出它要的每一格 ⇒ 按前缀切一份，
 *    不再走第二趟盘（切出来的层数按相对路径现算，元数据按子问口径摘键）；
 * 5. **落地即销账**：没有任何 TTL 缓存——下一次调用必然重新问盘（新建的文件立刻可见），
 *    桥失败也不把失败留在合并表里。
 */
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { DirEntry, Logger, PlatformBridge, WalkOptions } from '@kojo/plugin-api';
import { FileIOServiceImpl } from '../src/io';

const silentLog: Logger = { debug: () => {}, info: () => {}, warn: () => {}, error: () => {} };

let root = '';
beforeAll(() => {
  root = mkdtempSync(join(tmpdir(), 'kojo-walk-coalesce-'));
  mkdirSync(join(root, 'pkg', 'inner'), { recursive: true });
  for (const rel of ['a.ERB', 'b.txt', join('pkg', 'a.ERB'), join('pkg', 'b.txt'), join('pkg', 'inner', 'c.ERB')]) {
    writeFileSync(join(root, rel), '1\n', 'utf8');
  }
});
afterAll(() => {
  rmSync(root, { recursive: true, force: true });
});

/** 夹具的整棵树（含目录条目）：假桥按 opts 现裁，与真桥同口径（缺省列文件、不列目录） */
function treeEntries(base: string): DirEntry[] {
  const file = (rel: string): DirEntry => ({
    name: rel.split(/[\\/]/).pop()!,
    path: join(base, rel),
    isDirectory: false,
    mtimeMs: 1,
    size: 2,
  });
  const dir = (rel: string): DirEntry => ({ name: rel.split(/[\\/]/).pop()!, path: join(base, rel), isDirectory: true });
  return [
    file('a.ERB'),
    file('b.txt'),
    dir('pkg'),
    file(join('pkg', 'a.ERB')),
    file(join('pkg', 'b.txt')),
    dir(join('pkg', 'inner')),
    file(join('pkg', 'inner', 'c.ERB')),
  ];
}

interface Gate {
  bridge: PlatformBridge;
  calls: WalkOptions[];
  release: () => void;
}

/** 只看走查的桥：记次数，并把回话**卡在闸上**——闸不开谁都等不到结果，于是"在途"可控可证 */
function gatedBridge(): Gate {
  const calls: WalkOptions[] = [];
  let open: (() => void) | null = null;
  const gate = new Promise<void>((resolve) => {
    open = resolve;
  });
  const bridge = {
    walkDir: (path: string, opts?: WalkOptions) => {
      calls.push(opts ?? {});
      return gate.then(() =>
        treeEntries(path).filter((e) =>
          e.isDirectory ? opts?.includeDirs === true : opts?.includeFiles !== false,
        ),
      );
    },
  } as unknown as PlatformBridge;
  return { bridge, calls, release: () => open?.() };
}

describe('walkDir 在途合并（同一份读的多个读者）', () => {
  it('同一 (根, 参数) 五方同时要 ⇒ 桥只被调一次，五方结果逐字相同', async () => {
    const gate = gatedBridge();
    const io = new FileIOServiceImpl(gate.bridge, silentLog);
    const opts: WalkOptions = { includeFiles: true, includeDirs: false };
    const reads = Array.from({ length: 5 }, () => io.walkDir(root, opts));
    gate.release();
    const results = await Promise.all(reads);
    expect(gate.calls).toHaveLength(1);
    for (const r of results) expect(r).toEqual(results[0]);
    expect(results[0]).toHaveLength(5);
  });

  it('filter 不进合并键：同一趟枚举喂两个谓词，各拿各的筛后集合', async () => {
    const gate = gatedBridge();
    const io = new FileIOServiceImpl(gate.bridge, silentLog);
    const all = io.walkDir(root, { includeFiles: true });
    const erbOnly = io.walkDir(root, { includeFiles: true, filter: (e) => /\.ERB$/.test(e.name) });
    gate.release();
    expect(await all).toHaveLength(5);
    expect((await erbOnly).map((e) => e.name)).toEqual(['a.ERB', 'a.ERB', 'c.ERB']);
    expect(gate.calls, '谓词不同不构成第二趟枚举').toHaveLength(1);
  });

  it('参数有一处不同 ⇒ 各走各的（收益不许跨语义串味）', async () => {
    const gate = gatedBridge();
    const io = new FileIOServiceImpl(gate.bridge, silentLog);
    const plain = io.walkDir(root, { includeFiles: true });
    const meta = io.walkDir(root, { includeFiles: true, withMetadata: true });
    const dirs = io.walkDir(root, { includeFiles: true, includeDirs: true });
    const keyOrder = io.walkDir(root, { includeDirs: true, includeFiles: true });
    gate.release();
    await Promise.all([plain, meta, dirs, keyOrder]);
    // 键序不同不算不同（规范化按字母排）：dirs 与 keyOrder 合并 ⇒ 共 3 趟
    expect(gate.calls).toHaveLength(3);
  });

  it('覆盖复用：子根整棵落在祖趟之下 ⇒ 不另走一趟盘，按前缀切一份出来', async () => {
    const gate = gatedBridge();
    const io = new FileIOServiceImpl(gate.bridge, silentLog);
    // 祖趟：整根、带元数据（这正是 ERB 索引那一问的形态）
    const whole = io.walkDir(root, { includeFiles: true, withMetadata: true });
    // 子问：落在祖趟之内的子目录、不要元数据（这正是文件树/命令面板那一问的形态）
    const under = io.walkDir(join(root, 'pkg'), { includeFiles: true });
    gate.release();
    expect(await whole).toHaveLength(5);
    expect(gate.calls, '祖趟已覆盖子问 ⇒ 第二趟盘不该出现').toHaveLength(1);
    const sliced = await under;
    expect(sliced.map((e) => e.path)).toEqual([join(root, 'pkg', 'a.ERB'), join(root, 'pkg', 'b.txt'), join(root, 'pkg', 'inner', 'c.ERB')]);
    expect(sliced.every((e) => e.mtimeMs === undefined && e.size === undefined), '子问没要元数据 ⇒ 整键不出现').toBe(
      true,
    );
  });

  it('覆盖复用不越界：祖先限深 / 白名单不是超集 / 子问要元数据而祖趟没有 ⇒ 一律另走一趟', async () => {
    const gate = gatedBridge();
    const io = new FileIOServiceImpl(gate.bridge, silentLog);
    const shallow = io.walkDir(root, { includeFiles: true, maxDepth: 0 });
    const extOnly = io.walkDir(root, { includeFiles: true, extensions: ['.erb'] });
    const plain = io.walkDir(root, { includeFiles: true });
    const metaUnder = io.walkDir(join(root, 'pkg'), { includeFiles: true, withMetadata: true });
    const txtUnder = io.walkDir(join(root, 'pkg'), { includeFiles: true, extensions: ['.txt'] });
    gate.release();
    await Promise.all([shallow, extOnly, plain, metaUnder, txtUnder]);
    // 三趟各自成键（限深 / 白名单 / 无白名单），元数据子问在祖趟里都找不到元数据 ⇒ 第四趟；
    // `.txt` 子问被"无白名单 + 无元数据要求"的祖趟覆盖 ⇒ 不再走盘
    expect(gate.calls).toHaveLength(4);
    expect((await txtUnder).map((e) => e.path)).toEqual([join(root, 'pkg', 'b.txt')]);
  });

  it('落地即销账：下一次调用**必然**重新问盘（没有 TTL 缓存 ⇒ 新建文件立刻可见）', async () => {
    const calls: string[] = [];
    const bridge = {
      walkDir: (path: string) => {
        calls.push(path);
        return Promise.resolve<DirEntry[]>([{ name: 'x.ERB', path: join(path, 'x.ERB'), isDirectory: false }]);
      },
    } as unknown as PlatformBridge;
    const io = new FileIOServiceImpl(bridge, silentLog);
    await io.walkDir(root, { includeFiles: true });
    await io.walkDir(root, { includeFiles: true });
    expect(calls, '串行两次调用 = 两趟桥调用，绝不复用上一次的答案').toHaveLength(2);
  });

  it('priority 不进合并键、但**要传到桥**：同一趟枚举不许因优先级分家，宿主才拿得到插队依据', async () => {
    const gate = gatedBridge();
    const io = new FileIOServiceImpl(gate.bridge, silentLog);
    const urgent = io.walkDir(root, { includeFiles: true, priority: 0 });
    const normal = io.walkDir(root, { includeFiles: true });
    gate.release();
    await Promise.all([urgent, normal]);
    expect(gate.calls, '优先级不改变枚举产物 ⇒ 只该有一趟盘').toHaveLength(1);
    expect(gate.calls[0]!.priority, '先出发那趟的优先级原样过桥（宿主据此取号）').toBe(0);
  });

  it('桥失败时也销账：错误如实上抛，且不把失败留在合并表里（下一趟照旧问盘）', async () => {
    let calls = 0;
    const bridge = {
      walkDir: () => {
        calls += 1;
        return calls === 1 ? Promise.reject(new Error('桥炸了')) : Promise.resolve<DirEntry[]>([]);
      },
    } as unknown as PlatformBridge;
    const io = new FileIOServiceImpl(bridge, silentLog);
    await expect(io.walkDir(root, { includeFiles: true })).rejects.toThrow('桥炸了');
    await expect(io.walkDir(root, { includeFiles: true })).resolves.toEqual([]);
    expect(calls).toBe(2);
  });
});
