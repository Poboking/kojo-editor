/**
 * 走查**紧凑帧**的解码（WALK-FRAME 批，2026-12-10）。
 *
 * 背景（真壳读数，同一份语料 / dev 构建 / 同一台机）：`walk_dir` 返回 4,816 条时，
 * Rust 枚举段 233ms，而 JS 侧 `await` 要 771ms——那 538ms 全在"几千个对象过 IPC"上：
 * 每条 DTO 都带一遍键名（name/path/isDirectory/mtimeMs/size），4,816 条 ≈ 700KB JSON，
 * debug 构建的 serde 逐字符走。宿主新开了 `walk_dir_frame`，同一份内容压成"一行一条"
 * 的文本（1/3 字节、只序列化一次字符串），这里负责解回来。
 *
 * 帧格式（**与 `src-tauri/src/lib.rs::walk_frame_of` 逐字对应；改一侧必须改另一侧**）：
 * - 行分隔 `\n`（末行不带换行），列分隔 `\t`，四列固定：`类型 / mtime / size / 路径`；
 * - 类型 `d` = 目录、`f` = 文件；目录的 mtime、size 留空；
 * - mtime 是 epoch 毫秒的整数；size 是字节数；空 = 取不到（**不补 0**——契约里那两格是
 *   `undefined`，补 0 会让调用方以为"1970 年改过、0 字节"）；
 * - 路径里 `%` `\t` `\n` `\r` 转义为 `%25` `%09` `%0A` `%0D`（编码侧 `%` 先行，
 *   解码侧同序还原，一次过、不递归）。
 */

import { basename, type DirEntry } from '@kojo/plugin-api';

/** 单趟解码的转义还原：顺序与编码侧相反（`%25` 最后还原，避免把 `%2509` 解成 `%09`） */
function unescapeWalkPath(raw: string): string {
  if (!raw.includes('%')) return raw;
  return raw.replace(/%0D/g, '\r').replace(/%0A/g, '\n').replace(/%09/g, '\t').replace(/%25/g, '%');
}

/**
 * 帧 → 条目列表。空帧 = 空目录（零条目），不是错误。
 *
 * `name` 不在帧里（每行都存一遍它只是给路径付第二次钱）：这里按契约用 `basename()` 现算，
 * 与 Rust 侧 `entry.file_name()` 同一口径（末段，含扩展名）。
 */
export function decodeWalkFrame(frame: string): DirEntry[] {
  if (frame === '') return [];
  const out: DirEntry[] = [];
  for (const line of frame.split('\n')) {
    const tab = line.indexOf('\t');
    const tab2 = line.indexOf('\t', tab + 1);
    const tab3 = line.indexOf('\t', tab2 + 1);
    if (tab < 0 || tab2 < 0 || tab3 < 0) {
      // 结构坏就**当场点名**：静默跳过一条会让"文件树少一格"查三天（铁律 4）
      throw new Error(`走查帧结构损坏（列数不足四列）：${line.slice(0, 120)}`);
    }
    const path = unescapeWalkPath(line.slice(tab3 + 1));
    const isDirectory = line.slice(0, tab) === 'd';
    const mtimeRaw = line.slice(tab + 1, tab2);
    const sizeRaw = line.slice(tab2 + 1, tab3);
    const entry: DirEntry = { name: basename(path), path, isDirectory };
    if (mtimeRaw !== '') entry.mtimeMs = Number(mtimeRaw);
    if (sizeRaw !== '') entry.size = Number(sizeRaw);
    out.push(entry);
  }
  return out;
}
