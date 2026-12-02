/**
 * 欢迎页标签的组态纯函数（L1 批次 0 契约纯模块，**零 React、本批不接线**；
 * 批次 1 由 App 的启动注入 effect / 关项目复位调用）。
 *
 * 状态形与 editor-groups.ts 同源：`EditorGroupsState = { groups: [{ id, tabs, active }],
 * activeGroupId, orientation }`，标签身份是路径字符串（`tabs: readonly string[]`）。
 * 本文件只做「给一份旧态 + 一个意图 ⇒ 返回一份新态」的不可变纯函数，不碰 React、
 * 不碰内核、不做持久化（持久化过滤在批次 1 的 editor-groups.serializeGroups 侧）。
 *
 * 状态机出处：docs/AESTHETICS-PLAN.md §4.2。
 */
import { activeGroupOf, type EditorGroupsState } from './editor-groups';
import { WELCOME_TAB_PATH, virtualTabOf } from './virtual-tabs';

/**
 * 确保焦点组里有一枚欢迎标签并激活它（启动注入 / 命令 workbench.welcome 共用）。
 *
 * - 焦点组**没有**欢迎标签：追加到组尾并把组内激活切到它（`activeGroupId` 不变，
 *   焦点仍在原组）；
 * - 焦点组**已有**欢迎标签：只把激活切到那一枚，**不挪位、不重复追加、不动其它组**；
 * - 已在焦点组且已激活：原样返回同一引用（幂等，便于 React memo / effect 去重）。
 *
 * 大小写兼容：组内若以 `KOJO://WELCOME` 等异写存在，按 virtualTabOf 命中后激活
 * 存储中的原路径（不擅自改写标签身份字符串）。
 */
export function ensureWelcomeTab(state: EditorGroupsState): EditorGroupsState {
  const group = activeGroupOf(state);
  const existingIndex = group.tabs.findIndex((p) => virtualTabOf(p) !== null);

  if (existingIndex >= 0) {
    const existingPath = group.tabs[existingIndex]!;
    if (group.active === existingPath) {
      return state;
    }
    return {
      ...state,
      groups: state.groups.map((g) => (g.id === group.id ? { ...g, active: existingPath } : g)),
    };
  }

  const tabs = [...group.tabs, WELCOME_TAB_PATH];
  return {
    ...state,
    groups: state.groups.map((g) =>
      g.id === group.id ? { ...g, tabs, active: WELCOME_TAB_PATH } : g,
    ),
  };
}

/**
 * 关项目 / 重置：组态收敛为**单组、只留欢迎标签并激活**（沿用「关项目回首页」心智，
 * §4.2 末行）。保留焦点组 id（恒有效，防御式取 activeGroupOf 兜底后的组 id）与排列方向；
 * 其余组与全部文件标签一律丢弃（调用方负责脏文件 / 持久化快照的连带清理，本函数不越界）。
 */
export function resetGroupsToWelcome(state: EditorGroupsState): EditorGroupsState {
  const focusId = activeGroupOf(state).id;
  return {
    groups: [{ id: focusId, tabs: [WELCOME_TAB_PATH], active: WELCOME_TAB_PATH }],
    activeGroupId: focusId,
    orientation: state.orientation,
  };
}
