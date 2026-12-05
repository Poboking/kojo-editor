/**
 * 只读 ERB 保护模态（宿主 UI，零业务知识）。
 *
 * 这枚对话框原本与已删除的旧糖预览引导同住在壳层的糖预览对话框文件里；
 * 旧糖预览整条退场后，ERB 只读保护属于**编辑器视图层**，故迁到本目录由 EditorPane 持有，
 * 不再依赖已删除的壳层文件。按钮层级与全站模态对齐：`primary` 恒等于推荐项且排在最右，
 * 其余走 `ghost`（与 SaveWarningDialog / UnsavedConfirmDialog / WritableApprovalDialog 一致）。
 *
 * 旧实现按「显示已封存功能」设置在两枚文案间分叉：完整版讲「编辑会让旧预览失效」，
 * 简易版只讲原生 ERB 只读风险。旧预览与封存档均已删除，分叉失去意义，这里只保留
 * 不依赖任何已退场功能术语的简易版——它也是封存默认态下作者实际看到的那一枚。
 */
import type { ReactElement } from 'react';
import { useModalEscape } from '../modal-stack';

/** ERB 只读确认：只讲「这份文件是只读的、直接改有风险」，由 EditorPane 持有 */
export function ErbReadonlyAskDialog({
  fileName,
  onDecide,
}: {
  fileName: string;
  /** true = 仍要直接编辑；false = 保持只读 */
  onDecide: (allow: boolean) => void;
}): ReactElement {
  // Esc = 保持只读：解锁是高风险方向，代价小的一侧是不写盘。
  useModalEscape(() => onDecide(false));
  return (
    <div className="modal-mask">
      <div className="modal" role="dialog" aria-modal="true" aria-label="文件只读保护">
        <h2>这份文件是只读的</h2>
        <p>
          <code>{fileName}</code> 在<b>游戏目录</b>里，是游戏正在读取的内容。
          <b>直接改它会影响游戏正常运行</b>，改错了也不容易恢复。
        </p>
        <p className="dim">
          更稳妥的做法：<b>新建自己的口上文件（.kojo）</b>来写内容，改完再部署到游戏目录。
        </p>
        <div className="modal-actions">
          <button className="ghost" onClick={() => onDecide(true)}>
            仍要直接编辑
          </button>
          <button className="primary" onClick={() => onDecide(false)}>
            保持只读
          </button>
        </div>
      </div>
    </div>
  );
}
