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
 *
 * **文案口径（2026-12-10 组长批 · 真壳取证撞出来的）**：旧文案断言「<文件> 在**游戏目录**里」
 * 并把唯一出路写成「新建 .kojo」。可这颗框的触发面比游戏项目宽：普通文件夹会话
 * （`openFileByParentFolder`，EDW-P0-AUTH）里打开一枚 .ERB 同样只读，那一刻两句话**都不成立**——
 * 文件不在游戏目录里，而真正的出路是「按状态栏『只读』批准这个文件夹写入」。判据只剩一条：
 * 文案只许说**此刻一定为真**的事（只读、保存会被拒），把游戏项目那一支的稳妥做法降为
 * 带条件的一句附注，出路按会话类型各说各的那条。
 */
import type { ReactElement } from 'react';
import { useModalEscape } from '../modal-stack';

/** ERB 只读确认：只讲「这份文件是只读的、直接改有风险」，由 EditorPane 持有 */
export function ErbReadonlyAskDialog({
  fileName,
  writeApproved = false,
  onDecide,
}: {
  fileName: string;
  /**
   * 这个文件夹**此刻**已经获准写入了吗（`kernel.io.isWritable`）。
   * 两句话必须分开：批准之前是「去哪批」，批准之后还问一次是「逐文件保护」——
   * 同一句「文件夹还没获准写入」在批准之后就是假话（2026-12-10 真壳取证实拍）。
   */
  writeApproved?: boolean;
  /** true = 仍要直接编辑；false = 保持只读 */
  onDecide: (allow: boolean) => void;
}): ReactElement {
  // Esc = 保持只读：解锁是高风险方向，代价小的一侧是不写盘。
  useModalEscape(() => onDecide(false));
  return (
    <div className="modal-mask">
      <div className="modal" role="dialog" aria-modal="true" aria-label="文件只读保护">
        <h2>这份文件是只读的</h2>
        {writeApproved ? (
          <>
            <p>
              这个文件夹<b>已经获准写入</b>，但 <code>{fileName}</code> 属于<b>逐文件保护</b>的源文件：
              编辑器默认不直接改它，改错了不容易恢复。
            </p>
            <p className="dim">
              要改这一份：点「仍要直接编辑」放行这一次，之后保存就会当场生效（每次都问，不是没批过）。
              如果是游戏项目，更稳妥的做法是新建自己的口上文件（.kojo）来写内容，改完再部署到游戏目录。
            </p>
          </>
        ) : (
          <>
            <p>
              <code>{fileName}</code> 当前没有获准写入：它所在的文件夹还没交给编辑器，
              或者它本身就是游戏正在读取的内容。<b>直接改它，保存会被拒绝</b>；改错了也不容易恢复。
            </p>
            <p className="dim">
              要在这里改：先按状态栏的「只读」批准这个文件夹的写入，批准后保存当场生效。
              如果是游戏项目，更稳妥的做法是新建自己的口上文件（.kojo）来写内容，改完再部署到游戏目录。
            </p>
          </>
        )}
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
