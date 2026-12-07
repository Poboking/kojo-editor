import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import type { FileEncoding } from '@kojo/plugin-api';
import { DECODE_LABEL } from '@kojo/plugin-api';
import { NodeBridge } from './helpers/node-bridge';

/**
 * 测试桥 ⇄ 产品路径的**编码对拍**（C-2，2026-12）。
 *
 * 为什么要有这一枚：`NodeBridge` 是绝大多数内核 / 宿主测试的写盘面，它与 Rust
 * `encode_string_of` 的判据一旦分叉，测试就在"产品会失败的地方绿着"、或反过来。
 * 2026-12 普查实测到的分叉只有一处：**GBK 的四字节区**——
 * 产品侧（`encoding_rs::GBK`，与 WHATWG 的 GBK/GB18030 共用 gb18030 编码器）能把它编成
 * 真正的四字节序列，而 iconv-lite 的 `'gbk'` 是 cp936 码表，编不动就**静默写 `?`**
 * （`0x3F`），于是同一份文本在测试桥里"存成功了"，盘上却是问号。
 *
 * 这里钉三件事：
 * 1. 四字节区字符经 `gbk` 写出的是**四字节序列**，不是 `?`；
 * 2. 写出来的字节按同一标签读回来**逐字相同**（写读闭环）；
 * 3. `gbk` 与 `gb18030` 编同一份文本得到**同一批字节**（两档共用一个编码器，这就是
 *    WHATWG 的口径；分叉了说明有人又给其中一档单独换了码表）。
 */

/** U+20000（𠀀）：GB18030 四字节区，GBK 两字节码表里没有 ⇒ 老实现会写成 `?` */
const FOUR_BYTE_CHAR = '\u{20000}';
const SAMPLE = `前${FOUR_BYTE_CHAR}後`;

const probeDirs: string[] = [];
const bridge = (): NodeBridge => {
  const dir = mkdtempSync(join(tmpdir(), 'kojo-enc-probe-'));
  probeDirs.push(dir);
  return new NodeBridge(dir);
};
afterEach(() => {
  for (const dir of probeDirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

describe('NodeBridge · gbk 编码方向与产品路径同判据（C-2）', () => {
  it('四字节区字符 ⇒ 四字节序列，不是 0x3F（`?`）', async () => {
    const b = bridge();
    const bytes = await b.encode(FOUR_BYTE_CHAR, 'gbk');
    expect([...bytes]).not.toEqual([0x3f]);
    expect(bytes.length, 'GB18030 四字节区 = 4 字节').toBe(4);
  });

  it('写读闭环：同一标签读回来逐字相同', async () => {
    const b = bridge();
    for (const enc of ['gbk', 'gb18030'] as FileEncoding[]) {
      const bytes = await b.encode(SAMPLE, enc);
      const back = await b.decode(bytes, enc);
      expect(back, `${enc} 写读不一致（写进去的是 ${JSON.stringify(SAMPLE)}）`).toBe(SAMPLE);
    }
  });

  it('`gbk` 与 `gb18030` 编同一份文本得到同一批字节（两档共用 gb18030 编码器）', async () => {
    const b = bridge();
    const viaGbk = await b.encode(SAMPLE, 'gbk');
    const viaGb18030 = await b.encode(SAMPLE, 'gb18030');
    expect([...viaGbk]).toEqual([...viaGb18030]);
  });

  it('解码标签仍是 WHATWG 的 `gbk`（解码方向不转译，与 Rust 同判据）', () => {
    expect(DECODE_LABEL.gbk).toBe('gbk');
    expect(DECODE_LABEL.gb18030).toBe('gb18030');
  });

  it('纯 ASCII / 常用汉字照旧：没有被这次转译带偏', async () => {
    const b = bridge();
    const plain = 'PRINTW こんにちは 中文';
    for (const enc of ['shift_jis', 'gbk', 'big5'] as FileEncoding[]) {
      const back = await b.decode(await b.encode(plain, enc), enc);
      // shift_jis / big5 不含简体字，编不动会退化成 '?'——这里只钉"能表示的部分原样往返"
      expect(back.includes('PRINTW'), `${enc} 的 ASCII 段被改动`).toBe(true);
    }
    const gbk = await b.decode(await b.encode(plain, 'gbk'), 'gbk');
    expect(gbk, 'GBK 能表示中日文常用字 ⇒ 逐字往返').toBe(plain);
  });
});
