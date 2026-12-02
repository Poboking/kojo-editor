/** Untitled 首次保存：写允许域内走真另存为；域外只走 exportFile（对话框即授权）。 */
import { pathKey } from '@kojo/plugin-api';
import { errorText } from '@kojo/plugin-api';
import {
  judgeSaveAs,
  runSaveAsFlow,
  saveAsFileName,
  writeSaveAsBytes,
  SAVE_AS_OPEN_BUFFER_MESSAGE,
  type SaveAsFlowDeps,
  type SaveAsFlowResult,
  type SaveAsSource,
} from './file-save-as';
import { untitledDisplayName } from './untitled-document';
import { writeDomainSaveBlockedMessage } from './write-domain';

export interface UntitledSaveDeps extends SaveAsFlowDeps {
  /** 域外唯一写通道：文件名 + 字节进，系统对话框选定并写完后返回真实路径。 */
  exportUntitled(fileName: string, bytes: Uint8Array, source: SaveAsSource): Promise<string | null>;
}

/**
 * 先按普通另存为判定；只有「域外且宿主未拒绝、无活 buffer」才进入 exportFile。
 * 取消 / 宿主拒绝 / 活 buffer 均零写。导出成功同样复核 version 并复用完整转档收尾。
 */
export async function runUntitledSaveFlow(deps: UntitledSaveDeps): Promise<SaveAsFlowResult> {
  const picked = await deps.pick({ title: '保存文件', defaultFileName: untitledDisplayName(deps.currentPath) });
  if (picked === null) return { kind: 'cancelled' };
  const source = deps.readSource(deps.currentPath);
  if (!source) return { kind: 'failed', message: '标签已不在编辑器中' };
  const decision = judgeSaveAs({
    currentPath: deps.currentPath,
    candidate: picked,
    targetWritable: deps.isWritable(picked),
    hostBlocked: deps.hostBlocked(picked),
    targetHasLiveBuffer: deps.hasLiveBuffer(picked),
    // 导出对话框自己确认覆盖；域内分支由原生保存对话框确认（测试注入缝可能再确认一次）。
    targetExistsOnDisk: false,
    dialogConfirmsOverwrite: deps.dialogConfirmsOverwrite,
  });
  if (decision.kind === 'save-current') {
    deps.notify('error', 'Untitled 首次保存必须选择真实文件路径。');
    return { kind: 'rejected', reason: '非法保存落点' };
  }
  if (decision.kind === 'proceed') {
    return runSaveAsFlow({ ...deps, pick: async () => picked });
  }
  if (decision.kind !== 'reject') {
    deps.notify('error', decision.kind === 'confirm-overwrite' ? '请先确认是否覆盖目标文件。' : '保存已取消。');
    return { kind: 'cancelled' };
  }
  // 活 buffer 与宿主拒绝不是「域外」：绝不能借导出绕开这两道闸。
  if (deps.hasLiveBuffer(picked)) {
    deps.notify('error', SAVE_AS_OPEN_BUFFER_MESSAGE);
    return { kind: 'rejected', reason: SAVE_AS_OPEN_BUFFER_MESSAGE };
  }
  if (deps.hostBlocked(picked)) {
    deps.notify('error', decision.reason);
    return { kind: 'rejected', reason: writeDomainSaveBlockedMessage };
  }
  // judgeSaveAs 此时只可能因域外拒绝（同路径/活 buffer/宿主分支已在上面处理）。
  let bytes: Uint8Array;
  try {
    // 虚拟文档没有磁盘指纹，固定 UTF-8；encodeForSave 只能接受真实路径。
    bytes = new TextEncoder().encode(source.text);
  } catch (e: unknown) {
    const message = `导出编码失败：${errorText(e)}`;
    deps.notify('error', message);
    return { kind: 'failed', message };
  }
  let target: string | null;
  try {
    target = await deps.exportUntitled(saveAsFileName(picked), bytes, source);
  } catch (e: unknown) {
    const message = `导出没有完成：${errorText(e)}`;
    deps.notify('error', message);
    return { kind: 'failed', message };
  }
  if (target === null) return { kind: 'cancelled' };
  if (pathKey(target) === pathKey(deps.currentPath)) {
    deps.notify('error', '导出不得写回 Untitled 虚拟路径。');
    return { kind: 'failed', message: '非法导出落点' };
  }
  const after = deps.readSource(deps.currentPath);
  const clean = after !== undefined && after.version === source.version;
  await deps.onTransferred(deps.currentPath, target, clean);
  deps.notify('info', clean
    ? `已导出并继续编辑 ${target}`
    : `已导出到 ${target}，但导出期间又有新输入——文件仍标记未保存。`);
  return { kind: 'saved-as', target };
}
