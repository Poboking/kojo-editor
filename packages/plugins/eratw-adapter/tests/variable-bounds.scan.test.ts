/**
 * `scanBounds` 与两条判据正则的**逐位等价**对拍（2026-12-08 冷路径批）。
 *
 * `checkVariableBounds` 的扫描已从"两条 160+ 分支的交替正则"换成手写扫描器
 * （`variable-bounds-impl.ts::scanBounds`）。手写扫描器快，但**判据正确性不能靠肉眼**：
 * 这里把 `buildBoundsRegex` 的产出当参照实现，用真实语料形态 + 随机拼装的行做对拍，
 * 要求两边的命中序列（顺序、名字、取值）逐条相同。
 *
 * 覆盖的边界形态（都在下面的固定用例里点名）：
 * - 名字前是 `:`（`X:FLAG:1`）与名字前是单词字符（`AFLAG:1`）——正则的 `(?<!\w)` 面；
 * - 名字是更长标识符的前缀（`FLAGS:1`）；
 * - 末位紧跟 `:` 或数字（`FLAG:1:2` / `FLAG:12` 的贪婪与回溯）；
 * - 负下标（`FLAG:-1` / `FLAG:-1:2`）、`FLAG:-`（无数字）、`FLAG:1x`；
 * - 角色形态首参带负号（`CFLAG:-1:2`，正则的 `(\d+)` 不许负号）；
 * - 连续冒号（`FLAG::1`）、行首冒号（`:FLAG:1`）、行尾冒号（`FLAG:`）。
 */
import { describe, expect, it } from 'vitest';
import { buildBoundsRegex, scanBounds, type BoundsHit } from '../src/variable-bounds-impl';

/** 一张小尺寸表（含 dim 1 / dim 2 / 前缀重叠 / 带数字的名字），只为对拍判据面 */
const SIZES = new Map(
  [
    ['FLAG', 1, 100],
    ['CFLAG', 2, 50],
    ['TALENT', 2, 80],
    ['ITEMNAME', 1, 1200],
    ['FLAGX', 1, 7],
    ['A', 1, 3],
    ['AB', 1, 9],
    ['P1V', 2, 4],
    ['X2', 1, 5],
  ].map(([name, dim, size]) => [name as string, { name: name as string, dim: dim as number, sizes: [size as number], source: 'test' }]),
);

/** 参照实现：用生产正则跑一行，产出与 `scanBounds` 同形的命中序列 */
function viaRegex(code: string): BoundsHit[] {
  // 参照正则的**名字集必须与扫描器查的表同一份**：生产里 `sizes` 由
  // `ERB_VARIABLE_SIZES + userDims` 建成，正则的交替分支也由这两份拼出 ⇒
  // 这里把 entries 传空、只用 SIZES，两边名字集才逐字对齐。
  const re = buildBoundsRegex([], SIZES);
  const out: BoundsHit[] = [];
  for (const m of code.matchAll(re.chara)) out.push({ kind: 0, name: m[1]!, value: Number(m[3]) });
  for (const m of code.matchAll(re.global)) out.push({ kind: 1, name: m[1]!, value: Number(m[2]) });
  return out;
}

function viaScan(code: string): BoundsHit[] {
  return scanBounds(code, SIZES) ?? [];
}

const FIXED = [
  'FLAG:1 = 0',
  'SIF CFLAG:2 >= 500',
  'TALENT:恋慕:3',
  'X:FLAG:1',
  'AFLAG:1',
  'FLAGS:1',
  'FLAG:1:2',
  'FLAG:-1',
  'FLAG:-1:2',
  'FLAG:-',
  'FLAG:1x',
  'CFLAG:-1:2',
  'FLAG::1',
  ':FLAG:1',
  'FLAG:',
  'AB:1',
  'A:1',
  'A:1AB:2',
  '1FLAG:2',
  'FLAG:12:34:5',
  'P1V:2:99',
  'X2:0',
  'FLAGX:3',
  'IF FLAG:5 == 1 && CFLAG:3:7 < 2',
  'PRINTFORML %ITEMNAME:9%',
  '',
  ':',
  '::',
  'FLAG:0',
  'FLAG:00',
  'FLAG:000000001',
];

/** 确定性伪随机（不引第三方库；同一 seed 同一批用例） */
function makeRng(seed: number): () => number {
  let s = seed >>> 0;
  return () => {
    s = (s * 1664525 + 1013904223) >>> 0;
    return s / 0x100000000;
  };
}

const PIECES = [
  'FLAG',
  'CFLAG',
  'TALENT',
  'ITEMNAME',
  'FLAGX',
  'A',
  'AB',
  'P1V',
  'X2',
  'Z',
  ':',
  '::',
  '-',
  '0',
  '1',
  '12',
  '_',
  ' ',
  '=',
  '>',
  '(',
  ')',
  'X',
  '%',
  '"',
];

describe('scanBounds 与判据正则逐位等价', () => {
  it('固定边界用例逐条对拍', () => {
    for (const code of FIXED) {
      expect({ code, hits: viaScan(code) }).toEqual({ code, hits: viaRegex(code) });
    }
  });

  it('随机拼装 4000 行对拍（确定性 seed）', () => {
    const rng = makeRng(0x5eed);
    for (let i = 0; i < 4000; i++) {
      const n = 1 + Math.floor(rng() * 8);
      let code = '';
      for (let k = 0; k < n; k++) code += PIECES[Math.floor(rng() * PIECES.length)]!;
      expect({ code, hits: viaScan(code) }).toEqual({ code, hits: viaRegex(code) });
    }
  });

  it('无冒号 ⇒ null（调用方省掉整行）', () => {
    expect(scanBounds('PRINTFORML こんにちは', SIZES)).toBeNull();
    expect(scanBounds('', SIZES)).toBeNull();
  });
});
