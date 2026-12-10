/**
 * 走查紧凑帧的解码（WALK-FRAME 批，2026-12-10）。
 *
 * 帧是 `src-tauri/src/lib.rs::walk_frame_of` 的产物，本文件是它的**唯一解码方**；
 * 两侧格式一字之差都会让"文件树少一格/多一格"，所以这里逐条钉死：
 * 四列固定、目录两格留空、空帧 = 空目录、转义按 `%25/%09/%0A/%0D` 一过还原、
 * 结构坏就当场点名（静默跳条最贵）。
 */
import { describe, expect, it } from 'vitest';
import { decodeWalkFrame } from '../src/bridge/walk-frame';

describe('decodeWalkFrame（走查紧凑帧）', () => {
  it('四列：类型 / mtime / size / 路径，元数据两格空 = undefined（不是 0）', () => {
    const frame = ['f\t1700000000000\t42\tD:\\g\\ERB\\a.ERB', 'd\t\t\tD:\\g\\ERB\\sub'].join('\n');
    const [file, dir] = decodeWalkFrame(frame);
    expect(file).toEqual({ name: 'a.ERB', path: 'D:\\g\\ERB\\a.ERB', isDirectory: false, mtimeMs: 1700000000000, size: 42 });
    expect(dir).toEqual({ name: 'sub', path: 'D:\\g\\ERB\\sub', isDirectory: true });
    expect(dir!.mtimeMs, '取不到元数据时整键不出现，绝不补 0').toBeUndefined();
  });

  it('空帧 = 空目录（零条目），不是错误', () => {
    expect(decodeWalkFrame('')).toEqual([]);
  });

  it('路径转义：%25 / %09 / %0A / %0D 一过还原，且不二次解码（%2509 仍是 %09 文本）', () => {
    const frame = ['f\t1\t2\tC:\\x\\100%25.ERB', 'f\t1\t2\tC:\\x\\a%2509b.ERB'].join('\n');
    const [pct, tricky] = decodeWalkFrame(frame);
    expect(pct!.path).toBe('C:\\x\\100%.ERB');
    expect(pct!.name).toBe('100%.ERB');
    expect(tricky!.path, '一次解码：%2509 解成 %09 文本，不再还原成制表符').toBe('C:\\x\\a%09b.ERB');
  });

  it('结构坏（列数不足）⇒ 当场点名，不静默丢条目', () => {
    expect(() => decodeWalkFrame('f\t1\t2')).toThrow(/结构损坏/);
  });

  it('顺序原样保留（前序由宿主保证，解码不许重排）', () => {
    const frame = ['d\t\t\tC:\\r\\b', 'f\t1\t1\tC:\\r\\b\\x.ERB', 'f\t1\t1\tC:\\r\\a.ERB'].join('\n');
    expect(decodeWalkFrame(frame).map((e) => e.name)).toEqual(['b', 'x.ERB', 'a.ERB']);
  });
});
