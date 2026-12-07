import type * as Monaco from './entry';
import type { EditorRenameEdit } from '@kojo/plugin-api';

/**
 * `.kojo`（Kojo 2.0）用户函数改名的宿主注入契约。
 *
 * 直挂 Monaco `RenameProvider` 的安装函数 `installKojoRename` 已随 kojo1 退场整体删除
 * （直挂点零调用方；`.kojo` 改名改由 kojo2 descriptor 的 `slotServices.rename` 槽腿承担，
 * ERB 方言改名仍在 `erb-rename.ts`）。本模块只保留 handlers 契约类型，供槽腿 / 宿主接线对齐形状。
 */
export interface KojoRenameHandlers {
  /** 该不该应答这次请求：只认当前活动标签的真 model（与 codeAction / 转到定义同判据） */
  canAnswer(model: Monaco.editor.ITextModel): boolean;
  /**
   * 改名决策（宿主在此查 `ui.editor.languageService` 槽的 `rename` 成员）。
   * 返回拒绝理由或编辑集（含 `oldName`，供本模块做落地验证）。
   */
  resolve(
    model: Monaco.editor.ITextModel,
    position: Monaco.Position,
    newName: string,
  ): { edits: readonly EditorRenameEdit[]; oldName?: string; rejectReason?: string };
}
