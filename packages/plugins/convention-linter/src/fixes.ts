/**
 * 约定问题的**一键修法**供给方（DIAG-LINK，2026-10-18）。
 *
 * 2026-12-05：kojo1 糖族规则随语言整体删除 ⇒ 本模块原先的两条"可证明改法"
 * （搬「续」标记、注释掉只读别名赋值）一起消失。剩下的事实是：结构族问题
 * （`erb.duplicate-function` 等）从来没有唯一确定的改法。
 *
 * 因此这里恒返回空数组：折叠层不产 quickfix，波浪线照旧由 `diagnostics.ts` 发。
 * 保留这个模块与导出签名，是为了让面板 / 测试的接线不必为"没有修法"再造一个分支。
 *
 * 纯函数：不读盘不写盘不碰 Monaco。
 */

import type { ConventionIssue } from '@kojo/plugin-api';
import type { ConventionIssueEdit } from './diagnostics';

/** 一条约定问题 → 它的一键修法；当前口径下一律没有。 */
export function conventionIssueFixes(
  _issue: ConventionIssue,
  _lines: readonly string[],
): readonly ConventionIssueEdit[] {
  return [];
}
