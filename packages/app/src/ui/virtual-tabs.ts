/**
 * 虚拟标签冻结表（L1 批次 0 契约纯模块，**本批不接线**；批次 1 由 App/ProjectView 消费）。
 *
 * 设计出处：docs/AESTHETICS-PLAN.md §4.1（ADR-AESTH-001）。
 * - 身份就是路径字符串 `kojo://welcome`，**不新增 `kind` 字段**：组态内核
 *   （editor-groups.ts）、拖拽载荷、MRU、恢复全按 string 路径工作，加字段要改 6 处
 *   纯逻辑 + 全套测试，收益为零。
 * - 本表是「哪些路径是虚拟标签、各自的标签栏能力位」的唯一登记处；渲染旁路、
 *   序列化过滤、tabName 取名、拖拽/固定/关闭菜单裁剪都从这里查。
 * - `icon` 是 `ui/icons.tsx` 的 ICONS 注册表键名（Icon 组件按字符串取名，未命中回退字形）。
 * - 能力位语义（§4.4 交互矩阵）：welcome 可关闭（×/中键/Ctrl+W/批量关闭），
 *   不可固定、不可拖拽重排、不进持久化快照（与 `__untitled__/N.ERB` 同款虚拟先例）。
 */

/** 欢迎页虚拟标签的固定路径（scheme + host 大小写不敏感匹配，见 virtualTabOf）。 */
export const WELCOME_TAB_PATH = 'kojo://welcome';

/** 虚拟标签描述符（冻结；字段全部 readonly，消费方不得改写）。 */
export interface VirtualTabDescriptor {
  /** 标签身份路径（组态 `tabs: readonly string[]` 里的那一枚）。 */
  readonly path: string;
  /** 标签栏显示标题（tabName 先查本表，返回「欢迎」）。 */
  readonly title: string;
  /** 图标注册表名（ui/icons.tsx ICONS 键）。 */
  readonly icon: string;
  /** 是否允许关闭（× / 中键 / Ctrl+W / 批量关闭）。 */
  readonly closable: boolean;
  /** 是否允许固定（pin）；welcome 无防误关价值，右键不出现「固定」。 */
  readonly pinnable: boolean;
  /** 是否允许拖拽重排 / 跨组移动；内容不依赖位置，禁用避免「拖到一半落空」。 */
  readonly draggable: boolean;
  /** 是否进 serializeGroups 持久化快照；false = 不跨会话恢复（与 untitled 同款）。 */
  readonly persist: boolean;
}

const WELCOME_TAB: VirtualTabDescriptor = Object.freeze({
  path: WELCOME_TAB_PATH,
  title: '欢迎',
  icon: 'home',
  closable: true,
  pinnable: false,
  draggable: false,
  persist: false,
});

/** 全部虚拟标签（冻结数组 + 逐枚冻结描述符）。批次 1 若新增虚拟页，在此追加一枚。 */
export const VIRTUAL_TABS: readonly VirtualTabDescriptor[] = Object.freeze([WELCOME_TAB]);

/**
 * 路径 → 虚拟标签描述符；非虚拟路径（含普通文件路径、空串、未知 scheme）返回 null。
 * 匹配口径：trim 后整体小写比较（scheme/host/path 均大小写不敏感，与文件路径
 *  `pathKey` 的宽松判等精神一致）；不做分隔符归一（`kojo://` 是 URL 形态，不是文件路径）。
 */
export function virtualTabOf(path: string): VirtualTabDescriptor | null {
  const normalized = path.trim().toLowerCase();
  for (const tab of VIRTUAL_TABS) {
    if (tab.path.toLowerCase() === normalized) {
      return tab;
    }
  }
  return null;
}

/** 路径是否为虚拟标签（virtualTabOf 的布尔便捷形）。 */
export function isVirtualTab(path: string): boolean {
  return virtualTabOf(path) !== null;
}
