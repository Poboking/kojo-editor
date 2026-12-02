/**
 * 欢迎页「最近项目」乐观移除的纯函数半边（L1 批次 0 负增长批，2026-12-02）。
 *
 * 为什么从 WelcomeView.tsx 拆出来：App.tsx 的移除回调在**值引用**它
 * （`import { removeRecentOptimistic } from './WelcomeView'`），只要这条值引用在，
 * 52KB 的 WelcomeView 及其独占依赖就被静态拖进开机图（ps10 闸 203 文件 / 3,727,872 B）。
 * 本模块零 React、零视图依赖，App 直接静态 import 它即可，WelcomeView 改走 React.lazy。
 *
 * 口径与内核 `removeRecent` 对齐：按 `pathKey` 归一化（大小写 / 分隔符差异）摘条目，
 * 其余条目逐字保序；未命中原样返回（内核幂等 no-op 的 UI 侧对齐）。
 */
import type { RecentProject } from '@kojo/plugin-api';
import { pathKey } from '@kojo/plugin-api';

/** 乐观移除：返回去掉目标根目录后的新数组（不修改入参）；未命中时返回原数组引用。 */
export function removeRecentOptimistic(list: readonly RecentProject[], rootDir: string): RecentProject[] {
  const key = pathKey(rootDir);
  return list.filter((r) => pathKey(r.rootDir) !== key);
}
