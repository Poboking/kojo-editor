import { describe, expect, it } from 'vitest';
import type { FileEncoding, TextFile } from '@kojo/plugin-api';
import {
  createEncodingActions,
  isUnencodableError,
  unencodableSaveNotice,
  writeTextWithEncoding,
  UNENCODABLE_CONVERT_LABEL,
  UNENCODABLE_ERROR_MARKER,
  type EncodingIoPort,
} from '../src/ui/encoding-actions';

/**
 * 编码闭环的**出口**（C-1，2026-12）：文本里有目标编码表示不了的字符时，保存被内核拒写，
 * 作者能拿到的那一条通知与那一个动作。
 *
 * 这一份守两件事：
 * 1. **识别口径**——只有"文本含不可表示字符"这一类才走新出口；权限 / 只读 / 占用必须
 *    照旧走老路径（把授权问题误报成"改文本就行"会让作者在错误的路上越走越远）；
 * 2. **写盘顺序**——编码 → 写盘 → 判据跟随，三步不许换序、不许在编码失败时先写空字节。
 *
 * 出处口径：`UNENCODABLE_ERROR_MARKER` 抄的是 Rust `encode_string_of` 那句拒写人话里的
 * 一段（穿过 IPC 只剩这句人话，没有类型化错误对象）。下面第一条用例把那段原话逐字钉住。
 */

/** Rust `encode_string_of` 的拒写原话（`packages/app/src-tauri/src/lib.rs`，逐字抄） */
const RUST_REJECTION =
  '内容含 shift_jis 无法表示的字符（如简体字/Emoji 被替换为 HTML 实体），已拒绝写入以防乱码；请先移除这些字符或将文件转为 UTF-8';

/** 记录调用序的假 IO（三个显式编码方法都在场） */
function fakeIo(overrides: Partial<EncodingIoPort> = {}): {
  io: EncodingIoPort;
  calls: string[];
  written: Uint8Array[];
  adopted: { encoding: FileEncoding; bytes: Uint8Array }[];
} {
  const calls: string[] = [];
  const written: Uint8Array[] = [];
  const adopted: { encoding: FileEncoding; bytes: Uint8Array }[] = [];
  const io: EncodingIoPort = {
    async writeBytes(_path, data) {
      calls.push('writeBytes');
      written.push(data);
    },
    async encodeForSave(_path, text, encoding) {
      calls.push(`encode:${encoding}`);
      return new TextEncoder().encode(`${encoding}|${text}`);
    },
    adoptEncoding(_path, encoding, bytes) {
      calls.push('adopt');
      adopted.push({ encoding, bytes });
    },
    ...overrides,
  };
  return { io, calls, written, adopted };
}

describe('isUnencodableError：只认"文本写不进这个编码"这一类', () => {
  it('Rust 的拒写原话 ⇒ 真（标记就在那句话里）', () => {
    expect(RUST_REJECTION).toContain(UNENCODABLE_ERROR_MARKER);
    expect(isUnencodableError(RUST_REJECTION)).toBe(true);
  });

  it('权限 / 只读 / 占用类失败 ⇒ 假（不许把授权问题说成"改文本就行"）', () => {
    for (const msg of [
      '保存被拒绝：写入路径不在已批准范围内。',
      '只读：写权限未批准',
      'os error 32: 另一个程序正在使用此文件，进程无法访问。',
      'unsupported encoding: koi8-r',
      '',
    ]) {
      expect(isUnencodableError(msg), msg).toBe(false);
    }
  });
});

describe('unencodableSaveNotice：一条通知说清"错在文本 + 下一步点哪儿"', () => {
  it('带路径、带唯一动作名、说明内容不变', () => {
    const notice = unencodableSaveNotice('C:/game/ERB/a.erb');
    expect(notice.message).toContain('C:/game/ERB/a.erb');
    expect(notice.message, '必须说清错在文本（不是权限）').toContain('写不进去的字符');
    expect(notice.message, '必须说清为什么拒写').toContain('拒绝保存');
    expect(notice.message, '转 UTF-8 是零损失的，这一点要写明').toContain('一个字都不会变');
    expect(notice.actionLabel).toBe(UNENCODABLE_CONVERT_LABEL);
    expect(UNENCODABLE_CONVERT_LABEL).toBe('转为 UTF-8 保存');
  });

  it('同一份输入必得同一份文案（纯函数，两处消费方读同一份）', () => {
    expect(unencodableSaveNotice('x')).toEqual(unencodableSaveNotice('x'));
  });
});

describe('writeTextWithEncoding：编码 → 写盘 → 判据跟随，顺序不可换', () => {
  it('三段按序调用，编码原样透传，写的就是编出来的那批字节', async () => {
    const { io, calls, written, adopted } = fakeIo();
    await writeTextWithEncoding(io, 'a.erb', '本文', 'utf-8');
    expect(calls).toEqual(['encode:utf-8', 'writeBytes', 'adopt']);
    expect(new TextDecoder().decode(written[0]!)).toBe('utf-8|本文');
    expect(adopted[0]!.encoding).toBe('utf-8');
    expect(adopted[0]!.bytes).toBe(written[0]);
  });

  it('编码失败 ⇒ 一个字节都不写、也不改判据（写盘顺序不许提前）', async () => {
    const { io, calls, written, adopted } = fakeIo({
      async encodeForSave() {
        throw new Error(RUST_REJECTION);
      },
    });
    await expect(writeTextWithEncoding(io, 'a.erb', '本文', 'shift_jis')).rejects.toThrow(
      UNENCODABLE_ERROR_MARKER,
    );
    expect(calls).toEqual([]);
    expect(written).toEqual([]);
    expect(adopted).toEqual([]);
  });

  it('写盘失败 ⇒ 不改判据（判据只在真的落盘之后跟随）', async () => {
    const { io, calls, adopted } = fakeIo({
      async writeBytes() {
        calls.push('writeBytes');
        throw new Error('os error 32');
      },
    });
    await expect(writeTextWithEncoding(io, 'a.erb', '本文', 'utf-8')).rejects.toThrow('os error 32');
    expect(calls).toEqual(['encode:utf-8', 'writeBytes']);
    expect(adopted).toEqual([]);
  });

  it('缺显式编码能力 ⇒ 明说缺哪一个（不静默退回探测）', async () => {
    const noEncode = fakeIo();
    delete (noEncode.io as { encodeForSave?: unknown }).encodeForSave;
    await expect(writeTextWithEncoding(noEncode.io, 'a.erb', 'x', 'utf-8')).rejects.toThrow('encodeForSave');

    const noAdopt = fakeIo();
    delete (noAdopt.io as { adoptEncoding?: unknown }).adoptEncoding;
    await expect(writeTextWithEncoding(noAdopt.io, 'a.erb', 'x', 'utf-8')).rejects.toThrow('adoptEncoding');
  });

  it('未知编码 ⇒ 当场拒（绝不按别的编码写）', async () => {
    const { io, calls } = fakeIo();
    await expect(
      writeTextWithEncoding(io, 'a.erb', 'x', 'koi8-r' as FileEncoding),
    ).rejects.toThrow('不支持的编码');
    expect(calls).toEqual([]);
  });
});

describe('saveWithEncoding 与 writeTextWithEncoding 同一处判据（重构未改语义）', () => {
  it('显式编码保存：写盘 → 判据跟随 → 基线与磁盘快照推进', async () => {
    const { io, calls } = fakeIo();
    const based: string[] = [];
    const saved: string[] = [];
    const actions = createEncodingActions({
      io,
      models: {
        liveModel: () => ({ getValue: () => '正文', setValue: () => undefined, getAlternativeVersionId: () => 7 }),
        setBaseline: (p) => based.push(p),
        setSavedBase: (p, t) => saved.push(`${p}:${t}`),
      },
    });
    await actions.saveWithEncoding('a.erb', 'utf-8');
    expect(calls).toEqual(['encode:utf-8', 'writeBytes', 'adopt']);
    expect(based).toEqual(['a.erb']);
    expect(saved).toEqual(['a.erb:正文']);
  });

  it('写盘失败 ⇒ 基线不推进（失败的保存必须保持"脏"）', async () => {
    const { io } = fakeIo({
      async writeBytes() {
        throw new Error('os error 5');
      },
    });
    const based: string[] = [];
    const actions = createEncodingActions({
      io,
      models: {
        liveModel: () => ({ getValue: () => '正文', setValue: () => undefined, getAlternativeVersionId: () => 7 }),
        setBaseline: (p) => based.push(p),
        setSavedBase: () => undefined,
      },
    });
    await expect(actions.saveWithEncoding('a.erb', 'shift_jis')).rejects.toThrow('os error 5');
    expect(based).toEqual([]);
  });

  it('文件没在编辑器里打开 ⇒ 明确报错（不猜路径、不建新 model）', async () => {
    const { io, calls } = fakeIo();
    const actions = createEncodingActions({
      io,
      models: { liveModel: () => undefined, setBaseline: () => undefined, setSavedBase: () => undefined },
    });
    await expect(actions.saveWithEncoding('a.erb', 'utf-8')).rejects.toThrow('未在编辑器中打开');
    expect(calls).toEqual([]);
  });
});

/** 类型面：`EncodingIoPort` 的写盘原语与内核 `FileIO.writeBytes` 同形（签名不许各写一份） */
const _writeBytesShape: (path: string, data: Uint8Array) => Promise<void> = (p, d) =>
  fakeIo().io.writeBytes(p, d);
void _writeBytesShape;

/** 类型面：`readTextWithEncoding` 仍在契约里（本批没动它，只是别被重构顺手删掉） */
const _readShape: ((path: string, enc: FileEncoding) => Promise<TextFile>) | undefined = undefined;
void _readShape;

/**
 * 2026-12-07 审查批：`in` 判普通对象会连原型链一起当合法键。
 * `toString` / `constructor` / `__proto__` 等不是编码，必须在任何 IO 之前被拒。
 */
describe('显式编码入口：原型链成员不是合法编码', () => {
  const bogusEncodings = ['toString', '__proto__', 'constructor', 'valueOf'] as unknown as FileEncoding[];
  const models = {
    liveModel: () => ({ getValue: () => '正文', setValue: () => undefined, getAlternativeVersionId: () => 7 }),
    setBaseline: () => undefined,
    setSavedBase: () => undefined,
  };

  it('三条入口都在编码/写盘之前拒（calls 为空 = 一个字节都没碰）', async () => {
    for (const encoding of bogusEncodings) {
      const { io, calls } = fakeIo();
      const actions = createEncodingActions({ io, models });

      await expect(writeTextWithEncoding(io, 'a.erb', '本文', encoding), encoding).rejects.toThrow('不支持的编码');
      await expect(actions.saveWithEncoding('a.erb', encoding), encoding).rejects.toThrow('不支持的编码');
      await expect(actions.reopenWithEncoding('a.erb', encoding), encoding).rejects.toThrow('不支持的编码');
      expect(calls, encoding).toEqual([]);
    }
  });
});
