/**
 * EDW-P0-AUTH 的纯判据（2026-12-01）：普通文件夹授权的落点红线 + 四条出路。
 *
 * 为什么这些必须是红测：授权一旦放松，代价不是"多写一份文件"，而是**整段游戏目录（含存档）
 * 变成可写**（铁律 5 的唯一防线）。所以三类重叠各按三个方向钉（在里面 / 相等 / 是上级），
 * 并且"越权"那一路连原生确认框都不许弹——弹了就等于把"要不要开游戏目录"交给作者误点。
 */

import { describe, expect, it, vi } from 'vitest';
import { folderWriteRefusal, grantFolderWrite, type FolderWriteFacts } from '../src/ui/folder-write-auth';

const DIR = 'C:/notes';

function factsOf(patch: Partial<FolderWriteFacts> = {}): FolderWriteFacts {
  return { dir: DIR, gameRoots: [], extraRoots: [], appDataDir: 'C:/appdata', ...patch };
}

describe('folderWriteRefusal：三类重叠一律拒绝', () => {
  it('普通文件夹（不与任何根重叠）⇒ 可以授权', () => {
    expect(folderWriteRefusal(factsOf())).toBeNull();
  });

  it('游戏根：在里面 / 相等 / 是它的上级 ⇒ 拒绝，且说人话点出游戏目录', () => {
    const root = 'C:/games/eratw';
    for (const dir of [`${root}/ERB`, root, 'C:/games']) {
      const refusal = folderWriteRefusal(factsOf({ dir, gameRoots: [root] }));
      expect(refusal, `${dir} 必须拒绝`).not.toBeNull();
      expect(refusal!.reason).toContain('游戏目录');
    }
  });

  it('编辑器数据目录：在里面 / 相等 / 是它的上级 ⇒ 拒绝', () => {
    const appData = 'C:/Users/x/AppData/Roaming/kojo';
    for (const dir of [`${appData}/backup`, appData, 'C:/Users/x/AppData/Roaming']) {
      const refusal = folderWriteRefusal(factsOf({ dir, appDataDir: appData }));
      expect(refusal, `${dir} 必须拒绝`).not.toBeNull();
    }
  });

  it('工作区附加根：在里面 / 相等 / 是它的上级 ⇒ 拒绝', () => {
    for (const dir of [`${DIR}/sub`, DIR, 'C:/']) {
      // 数据目录这一条不参与（否则 'C:/' 会先撞数据目录那句，测不到附加根这条）
      const refusal = folderWriteRefusal(factsOf({ dir, extraRoots: [DIR], appDataDir: null }));
      expect(refusal, `${dir} 必须拒绝`).not.toBeNull();
      expect(refusal!.reason).toContain('附加文件夹');
    }
  });

  it('数据目录取不到（null）⇒ 那一条不参与判定，普通文件夹照旧可授权', () => {
    expect(folderWriteRefusal(factsOf({ appDataDir: null }))).toBeNull();
  });
});

describe('grantFolderWrite：确认 → 登记 → 装写根', () => {
  function deps(overrides: Partial<Parameters<typeof grantFolderWrite>[0]> = {}) {
    const calls: string[] = [];
    const writeRoots: string[][] = [];
    const writable: boolean[] = [];
    const notices: { kind: string; message: string }[] = [];
    const base = {
      dir: DIR,
      facts: vi.fn(async () => factsOf()),
      confirm: vi.fn(async () => {
        calls.push('confirm');
        return true;
      }),
      register: vi.fn(async () => {
        calls.push('register');
      }),
      armWritableRoots: vi.fn((roots: readonly string[]) => {
        calls.push('arm');
        writeRoots.push([...roots]);
      }),
      setWritable: vi.fn((value: boolean) => writable.push(value)),
      notify: vi.fn((notice: { kind: 'info' | 'error'; message: string }) => notices.push(notice)),
    };
    const merged = { ...base, ...overrides };
    return { deps: merged, calls, writeRoots, writable, notices, base };
  }

  it('授权成功：顺序 = 确认 → 登记 → 装写根，写根只装这一个文件夹', async () => {
    const t = deps();
    await expect(grantFolderWrite(t.deps)).resolves.toBe('granted');
    expect(t.calls).toEqual(['confirm', 'register', 'arm']);
    expect(t.writeRoots).toEqual([[DIR]]);
    expect(t.writable).toEqual([true]);
    expect(t.notices).toContainEqual({ kind: 'info', message: expect.stringContaining('已允许编辑器写入') });
  });

  it('取消：什么都不发生，也不出声（对话框本身就是回答）', async () => {
    const t = deps({ confirm: vi.fn(async () => false) });
    await expect(grantFolderWrite(t.deps)).resolves.toBe('cancelled');
    expect(t.deps.register).not.toHaveBeenCalled();
    expect(t.writeRoots).toEqual([]);
    expect(t.writable).toEqual([]);
    expect(t.notices).toEqual([]);
  });

  it('越权落点：blocked，确认框一次都不弹', async () => {
    const t = deps({ facts: vi.fn(async () => factsOf({ gameRoots: ['C:/games/eratw'] })), dir: 'C:/games/eratw/x' });
    await expect(grantFolderWrite(t.deps)).resolves.toBe('blocked');
    expect(t.deps.confirm).not.toHaveBeenCalled();
    expect(t.writeRoots).toEqual([]);
    expect(t.notices[0]?.message).toContain('游戏目录');
  });

  it('确认框起不来 ⇒ failed，不登记、不装写根', async () => {
    const t = deps({
      confirm: vi.fn(async () => {
        throw new Error('宿主拒绝这个落点');
      }),
    });
    await expect(grantFolderWrite(t.deps)).resolves.toBe('failed');
    expect(t.deps.register).not.toHaveBeenCalled();
    expect(t.writeRoots).toEqual([]);
    expect(t.notices[0]).toMatchObject({ kind: 'error' });
  });

  it('登记失败 ⇒ failed，写根不装、可写态不翻', async () => {
    const t = deps({
      register: vi.fn(async () => {
        throw new Error('还没确认过「允许编辑器写入」');
      }),
    });
    await expect(grantFolderWrite(t.deps)).resolves.toBe('failed');
    expect(t.writeRoots).toEqual([]);
    expect(t.writable).toEqual([]);
    expect(t.notices[0]?.message).toContain('还没确认过');
  });

  it('装写根失败（宿主没这条入口）⇒ failed，绝不假装可写', async () => {
    const t = deps({
      armWritableRoots: vi.fn(() => {
        throw new Error('当前宿主没有给文件夹开写的入口');
      }),
    });
    await expect(grantFolderWrite(t.deps)).resolves.toBe('failed');
    expect(t.writable).toEqual([]);
    expect(t.notices[0]?.message).toContain('没能启用');
  });

  it('核事实失败 ⇒ failed，连确认框都不弹', async () => {
    const t = deps({
      facts: vi.fn(async () => {
        throw new Error('app_data_dir 取不到');
      }),
    });
    await expect(grantFolderWrite(t.deps)).resolves.toBe('failed');
    expect(t.deps.confirm).not.toHaveBeenCalled();
    expect(t.notices[0]?.kind).toBe('error');
  });
});
