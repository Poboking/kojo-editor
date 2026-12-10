/**
 * 一枚编辑器标签（PS-16 自 `tabs-bar.tsx` 拆出，FE-REF ⑤ 同款纪律：模块级 ⇒
 * SSR/计数单测可用；与 `TabBar` 分居两个模块 ⇒ 行级 memo 的渲染计数可以不经
 * 组件内部绑定直接观测）。
 *
 * 1023 覆盖面批：行自己就是 `tabs` 面的根（`data-context-surface="tabs"`），
 * 标签路径写在 `data-tab-path` 上——右键由根路由统一接管，行内不再挂 `onContextMenu`
 * （就近的 `closest` 命中本行 ⇒ 行菜单优先于标签栏空白区菜单）。
 */
import { memo, type DragEvent as ReactDragEvent, type ReactElement } from 'react';
import { middleEllipsis } from './FileTree';
import { Icon } from './icons';
import { tabClassName, tabName } from './tabs-ops';
// 虚拟标签能力位（`kojo://welcome` 的 `draggable:false`）：拖拽这一格必须问表，
// 不许在行里写死 —— 契约在 `virtual-tabs.ts`，此处只是它的消费点。
import { virtualTabOf } from './virtual-tabs';
// 只取类型（`import type` ⇒ 运行时零依赖）：档位与文案由宿主经 `ui/editor-editability.ts`
// 算好后交下来，本行不许自己再判一次"这份文件能不能编辑"（判据只有一处）。
import type { TabRail } from './editor-editability';

export { tabName } from './tabs-ops';

/**
 * 标签显示名的中段省略上限（L16）：`.ERH` / `.ERB` / `.kojo` 这类后缀就是信息，
 * 尾部 ellipsis 会把它吃掉；完整路径仍挂在 title 上，裁的只是显示。
 * 函数本体暂住 `FileTree.tsx`（文件树同一条规则）——两处都用 ⇒ 正是它该进 ui-kit 的理由，
 * 见该处 `// ui-kit-candidate: middleEllipsis` 标注。
 */
const TAB_LABEL_MAX = 24;

export interface TabRowProps {
  readonly p: string;
  readonly isActive: boolean;
  readonly isPinned: boolean;
  readonly dirty: boolean;
  /** 预览态（斜体；再点一次即转正）。缺省 false ⇒ 与改动前逐字同形 */
  readonly isPreview?: boolean;
  /**
   * 左侧语义色轨（KW16 标签色轨批）：档位 + 悬停说明 + 类名，全部由宿主算好交下来。
   * `null` / 缺省 = **不给语义色**（游戏目录里未解锁的只读件走这一档）。
   */
  readonly rail?: TabRail | null;
  /** 拖拽落点指示（只在命中标签上非空；PS-6 第 7 项的进一步根治——跨行移动时只换两行） */
  readonly hint: 'before' | 'after' | null;
  /**
   * 键盘焦点序（AESTHETICS-1 批次 2 · roving tabindex）：活动标签 0，其余 -1。
   * 缺省 undefined ⇒ 不写 tabIndex（旧 SSR 形状逐字不变）。
   */
  readonly tabIndex?: number;
  /** 以下全部恒定身份（宿主 useCallback 产物）：行级 memo 的生效前提 */
  readonly onActivateTab: (p: string) => void;
  readonly onRequestCloseTab: (p: string) => void;
  readonly onDragStartBase: (e: ReactDragEvent, p: string) => void;
  readonly onDragOverBase: (e: ReactDragEvent, p: string) => void;
  readonly onDropBase: (e: ReactDragEvent, p: string) => void;
  readonly onDragEnd: () => void;
}

/**
 * 悬停说明：路径（+ 固定 / 预览那一档）在前，色轨那句在后。
 *
 * 纯函数、模块级 ⇒ 行内不建闭包；无轨时返回的就是改前那一句，一字不多。
 */
export function tabHoverTitle(p: string, isPinned: boolean, isPreview: boolean, rail: TabRail | null | undefined): string {
  const base = isPinned ? `${p}（已固定）` : isPreview ? `${p}（预览中，再点一下即固定）` : p;
  return rail ? `${base} · ${rail.hint}` : base;
}

/** 一枚标签（PS-16 行级 memo）：值 props + 恒定基回调 ⇒ 落点/活动/脏三态变化只重画命中的行。 */
export const TabRow = memo(function TabRow({
  p,
  isActive,
  isPinned,
  dirty,
  isPreview = false,
  rail = null,
  hint,
  tabIndex,
  onActivateTab,
  onRequestCloseTab,
  onDragStartBase,
  onDragOverBase,
  onDropBase,
  onDragEnd,
}: TabRowProps): ReactElement {
  // 虚拟标签（欢迎页）**不参与拖拽**：§4.4 交互矩阵与 `virtual-tabs.ts` 的 `draggable:false`
  // 是同一句话——内容不依赖位置，拖到一半落空只会让作者以为编辑器坏了。
  // 真壳取证实拍过：这一格此前写死 `draggable`，欢迎标签照样能被拎起来（§4.9「拖拽不起」不成立）。
  const dragEnabled = virtualTabOf(p)?.draggable ?? true;
  return (
    <div
      role="tab"
      aria-selected={isActive}
      tabIndex={tabIndex}
      className={tabClassName(
        p,
        isActive,
        isPinned,
        hint ? { path: p, before: hint === 'before' } : null,
        isPreview,
        rail?.railClass ?? '',
      )}
      title={tabHoverTitle(p, isPinned, isPreview, rail)}
      data-tab-rail={rail?.grade ?? 'none'}
      draggable={dragEnabled}
      data-context-surface="tabs"
      data-tab-path={p}
      onDragStart={dragEnabled ? (e) => onDragStartBase(e, p) : undefined}
      onDragOver={(e) => onDragOverBase(e, p)}
      onDrop={(e) => onDropBase(e, p)}
      onDragEnd={onDragEnd}
      onClick={() => onActivateTab(p)}
      onAuxClick={(e) => {
        if (e.button === 1) {
          e.preventDefault();
          onRequestCloseTab(p);
        }
      }}
    >
      {isPinned ? <span className="tab-pin" title="已固定（右键可取消固定）" /> : null}
      <span className="tab-label">{middleEllipsis(tabName(p), TAB_LABEL_MAX)}</span>
      {dirty ? (
        <span className="tab-dirty" title="未保存">
          <Icon name="circle-filled" size={9} />
        </span>
      ) : null}
      {/* 固定标签不渲染关闭钮（防误关，VSCode 同款）；显式关闭走右键菜单 */}
      {!isPinned ? (
        <button
          className="tab-close"
          title="关闭标签 (Ctrl+W)"
          onClick={(e) => {
            e.stopPropagation();
            onRequestCloseTab(p);
          }}
        >
          <Icon name="close" size={13} />
        </button>
      ) : null}
    </div>
  );
});