/**
 * 命令行路径 → 打开计划（EDW-OS-GIT）。契约：
 * ①目录一律进会话；②认得的正文扩展名进父目录会话；③其余如实说一句（不静默吞）；
 * ④大小写/整名点开头的判定与拖放同一口径（`openableExtensions()` 给的那份清单）。
 */

import { describe, expect, it } from 'vitest';
import { CLI_OPEN_EVENT, planCliTarget } from '../src/ui/cli-open';

const OPENABLE = ['erb', 'erm', 'kojo', 'kojo1'].map((e) => `.${e}`);

describe('planCliTarget', () => {
  it('目录 ⇒ 进会话（游戏项目优先由调用方判，这里不改语义）', () => {
    expect(planCliTarget('D:\\proj\\scenario', true, OPENABLE)).toEqual({
      kind: 'dir',
      path: 'D:\\proj\\scenario',
    });
  });

  it('正文扩展名 ⇒ 文件（大小写不敏感，两种分隔符都认）', () => {
    for (const p of ['C:\\a\\b.ERB', '/home/u/c.erb', 'C:\\a\\D.Kojo', 'x\\e.erm']) {
      expect(planCliTarget(p, false, OPENABLE), p).toEqual({ kind: 'file', path: p });
    }
  });

  it('扩展名不认 / 没有扩展名 ⇒ skip 并带人话原因', () => {
    const md = planCliTarget('C:\\a\\README.md', false, OPENABLE);
    expect(md.kind).toBe('skip');
    if (md.kind === 'skip') expect(md.reason).toContain('扩展名');

    const none = planCliTarget('C:\\a\\Makefile', false, OPENABLE);
    expect(none.kind).toBe('skip');
  });

  it('整名以点开头的文件（.kojo 这类）不误判成扩展名命中', () => {
    // name === '.kojo'：dot 落在 0，按"无扩展名"处理（与 drag-drop 的 extensionOf 同口径）
    expect(planCliTarget('C:\\a\\.kojo', false, OPENABLE).kind).toBe('skip');
  });
});

describe('CLI_OPEN_EVENT', () => {
  it('与 Rust 侧常量逐字同名（前端听不到就是第二实例转发全哑）', () => {
    expect(CLI_OPEN_EVENT).toBe('kojo://open-paths');
  });
});
