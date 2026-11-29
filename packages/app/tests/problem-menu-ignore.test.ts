/**
 * ERBDIAG-GOV U1 · 问题面板「忽略此条诊断」菜单入口判据（纯函数层）。
 *
 * 行内 💡 通道由 `erb-suppress` code action 应答；本测试只钉菜单面：
 * - 能力闸 `canIgnore` 为真才画忽略项，缺省 / false 整项不显示（不留死按钮，铁律 4）；
 * - 分发到可选 `ignore` handler；宿主通道未接（handler 缺省）⇒ 返回 false，不静默成功。
 */
import { describe, expect, it, vi } from 'vitest';
import {
  PROBLEM_MENU_IDS,
  buildProblemRowMenu,
  runProblemRowMenuAction,
} from '../src/ui/problem-menu';
import type { EditorProblem } from '../src/ui/problem-store';

const problem: EditorProblem = {
  path: 'C:/game/ERB/A.ERB',
  line: 2,
  severity: 'warning',
  message: '未定义的名称「X」',
  code: 'ERB_UNDEFINED_NAME',
};

describe('问题面板 · 忽略入口', () => {
  it('canIgnore 为真 ⇒ 画「忽略此条诊断」项；文案全中文', () => {
    const items = buildProblemRowMenu({ canCopy: false, canQuickFix: false, canIgnore: true, code: 'ERB_UNDEFINED_NAME' });
    const ignore = items.find((i) => i.id === PROBLEM_MENU_IDS.ignore);
    expect(ignore).toBeDefined();
    expect(ignore!.label).toBe('忽略此条诊断');
  });

  it('canIgnore 缺省 / false ⇒ 忽略项整项不显示', () => {
    expect(itemsOf(buildProblemRowMenu({ canCopy: false, canQuickFix: false, code: 'X' }))).not.toContain(
      PROBLEM_MENU_IDS.ignore,
    );
    expect(
      itemsOf(buildProblemRowMenu({ canCopy: false, canQuickFix: false, canIgnore: false, code: 'X' })),
    ).not.toContain(PROBLEM_MENU_IDS.ignore);
  });

  it('分发：handler 存在则调用；缺省 ⇒ 返回 false（不静默成功）', () => {
    const ignore = vi.fn();
    expect(runProblemRowMenuAction(PROBLEM_MENU_IDS.ignore, problem, { ignore, reveal: vi.fn(), quickFix: vi.fn(), copyProblem: vi.fn(), filterByCode: vi.fn(), copyAll: vi.fn(), clearFilter: vi.fn() })).toBe(true);
    expect(ignore).toHaveBeenCalledWith(problem);

    expect(
      runProblemRowMenuAction(PROBLEM_MENU_IDS.ignore, problem, {
        reveal: vi.fn(),
        quickFix: vi.fn(),
        copyProblem: vi.fn(),
        filterByCode: vi.fn(),
        copyAll: vi.fn(),
        clearFilter: vi.fn(),
      }),
    ).toBe(false);
  });
});

function itemsOf(items: readonly { id: string }[]): string[] {
  return items.map((i) => i.id);
}
