import { describe, expect, it, vi } from 'vitest';
import { SAVE_AS_OPEN_BUFFER_MESSAGE, type SaveAsSource } from '../src/ui/file-save-as';
import { runUntitledSaveFlow, type UntitledSaveDeps } from '../src/ui/untitled-save';
import { untitledPathFor } from '../src/ui/untitled-document';
import { writeDomainSaveBlockedMessage } from '../src/ui/write-domain';

const VIRTUAL = untitledPathFor(1);
const DOMAIN = 'C:/作者区/Untitled-1.erb';
const OUTSIDE = 'D:/Game/Untitled-1.erb';

function harness(over: Partial<UntitledSaveDeps> = {}) {
  let source: SaveAsSource | undefined = { text: '<% hello %>', encoding: 'utf-8', version: 3 };
  const deps: UntitledSaveDeps = {
    currentPath: VIRTUAL,
    io: {
      exists: vi.fn(async () => false),
      writeBytes: vi.fn(async () => {}),
      encodeForSave: vi.fn(async () => new Uint8Array([1])),
      adoptEncoding: vi.fn(),
    },
    pick: vi.fn(async () => DOMAIN),
    isWritable: () => true,
    hostBlocked: () => false,
    hasLiveBuffer: () => false,
    readSource: vi.fn(() => source),
    saveCurrent: vi.fn(async () => true),
    onTransferred: vi.fn(async () => {}),
    notify: vi.fn(),
    dialogConfirmsOverwrite: true,
    exportUntitled: vi.fn(async () => OUTSIDE),
    ...over,
  };
  return {
    deps,
    setSource(next: SaveAsSource | undefined) { source = next; },
  };
}

describe('Untitled 首次保存编排', () => {
  it('默认文件名是 Untitled-N.erb；取消时零写、不迁移', async () => {
    const h = harness({ pick: vi.fn(async () => null) });
    expect(await runUntitledSaveFlow(h.deps)).toEqual({ kind: 'cancelled' });
    expect(h.deps.pick).toHaveBeenCalledWith({ title: '保存文件', defaultFileName: 'Untitled-1.erb' });
    expect(h.deps.io.writeBytes).not.toHaveBeenCalled();
    expect(h.deps.exportUntitled).not.toHaveBeenCalled();
    expect(h.deps.onTransferred).not.toHaveBeenCalled();
  });

  it('写允许域内复用真另存为，绝不调用 exportFile', async () => {
    const h = harness();
    expect(await runUntitledSaveFlow(h.deps)).toEqual({ kind: 'saved-as', target: DOMAIN });
    expect(h.deps.io.writeBytes).toHaveBeenCalledWith(DOMAIN, new Uint8Array([1]));
    expect(h.deps.exportUntitled).not.toHaveBeenCalled();
    expect(h.deps.onTransferred).toHaveBeenCalledWith(VIRTUAL, DOMAIN, true);
  });

  it('域外走 exportFile 唯一通道，UTF-8 编码不探测虚拟路径，迁移同一 buffer', async () => {
    const h = harness({
      pick: vi.fn(async () => OUTSIDE),
      isWritable: () => false,
      exportUntitled: vi.fn(async () => OUTSIDE),
    });
    expect(await runUntitledSaveFlow(h.deps)).toEqual({ kind: 'saved-as', target: OUTSIDE });
    expect(h.deps.io.writeBytes).not.toHaveBeenCalled();
    expect(h.deps.io.encodeForSave).not.toHaveBeenCalled();
    expect(h.deps.exportUntitled).toHaveBeenCalledWith(
      'Untitled-1.erb', new TextEncoder().encode('<% hello %>'),
      { text: '<% hello %>', encoding: 'utf-8', version: 3 },
    );
    expect(h.deps.onTransferred).toHaveBeenCalledWith(VIRTUAL, OUTSIDE, true);
  });

  it('域外但宿主拒绝：不借导出绕过准入', async () => {
    const h = harness({ pick: vi.fn(async () => OUTSIDE), isWritable: () => false, hostBlocked: () => true });
    expect(await runUntitledSaveFlow(h.deps)).toEqual({ kind: 'rejected', reason: writeDomainSaveBlockedMessage });
    expect(h.deps.exportUntitled).not.toHaveBeenCalled();
  });

  it('域外目标已有活 buffer：不覆盖另一格，也不借导出绕过', async () => {
    const h = harness({ pick: vi.fn(async () => OUTSIDE), isWritable: () => false, hasLiveBuffer: () => true });
    expect(await runUntitledSaveFlow(h.deps)).toEqual({ kind: 'rejected', reason: SAVE_AS_OPEN_BUFFER_MESSAGE });
    expect(h.deps.exportUntitled).not.toHaveBeenCalled();
  });

  it('保存对话框打开期间标签被关：零写', async () => {
    const h = harness({ readSource: () => undefined });
    expect(await runUntitledSaveFlow(h.deps)).toEqual({ kind: 'failed', message: '标签已不在编辑器中' });
    expect(h.deps.io.writeBytes).not.toHaveBeenCalled();
    expect(h.deps.exportUntitled).not.toHaveBeenCalled();
  });

  it('导出期间又有输入：照常迁移但保持未保存', async () => {
    const h = harness({ pick: vi.fn(async () => OUTSIDE), isWritable: () => false });
    const readSource = h.deps.readSource as ReturnType<typeof vi.fn>;
    readSource.mockImplementationOnce(() => ({ text: 'old', encoding: 'utf-8', version: 3 }))
      .mockImplementation(() => ({ text: 'new', encoding: 'utf-8', version: 4 }));
    expect(await runUntitledSaveFlow(h.deps)).toEqual({ kind: 'saved-as', target: OUTSIDE });
    expect(h.deps.onTransferred).toHaveBeenCalledWith(VIRTUAL, OUTSIDE, false);
  });

  it('导出取消不迁移；导出抛错不迁移且如实上屏', async () => {
    const cancelled = harness({ pick: vi.fn(async () => OUTSIDE), isWritable: () => false, exportUntitled: vi.fn(async () => null) });
    expect(await runUntitledSaveFlow(cancelled.deps)).toEqual({ kind: 'cancelled' });
    expect(cancelled.deps.onTransferred).not.toHaveBeenCalled();
    const failed = harness({
      pick: vi.fn(async () => OUTSIDE), isWritable: () => false,
      exportUntitled: vi.fn(async () => { throw new Error('dialog denied'); }),
    });
    expect(await runUntitledSaveFlow(failed.deps)).toEqual({ kind: 'failed', message: '导出没有完成：dialog denied' });
    expect(failed.deps.onTransferred).not.toHaveBeenCalled();
    expect(failed.deps.notify).toHaveBeenCalledWith('error', expect.stringContaining('dialog denied'));
  });

  it('不得把虚拟路径交回普通保存（会递归或写虚拟路径）', async () => {
    const h = harness({ pick: vi.fn(async () => VIRTUAL) });
    expect(await runUntitledSaveFlow(h.deps)).toEqual({ kind: 'rejected', reason: '非法保存落点' });
    expect(h.deps.saveCurrent).not.toHaveBeenCalled();
    expect(h.deps.io.writeBytes).not.toHaveBeenCalled();
  });
});
