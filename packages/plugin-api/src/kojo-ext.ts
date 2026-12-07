/**
 * Kojo 源扩展名的**契约层单一出处**（DRIFT-APP 3）。
 *
 * `kojo` 是审计 A 钦定的跨游戏术语（不是某个游戏的领域知识），故这张清单住契约层，
 * 与 `erb-ext.ts` 的方言清单平级。宿主侧（`app/ui/reference-utils`、项目扫描）与
 * Monaco 注册面（`app/monaco/kojo2-language`）都指回这里，不许在各处手抄字面量。
 *
 * 2026-12-05（kojo1 退场）：kojo1 的封存扩展名 `.kojo1` 已随语言一起删除，
 * 本节只剩 2.0 的 `.kojo` 一枚。
 */

/** Kojo 2.0 的**主**源扩展名（契约层唯一清单） */
export const KOJO_SOURCE_EXTENSION = '.kojo';

/**
 * Monaco 的 `extensions` 入参：把一份扩展名清单逐枚展开成「原样 + 全大写」两种写法
 * ——与 `erb-ext.erbMonacoExtensions` **同形态**（同一个理由：Monaco 的语言注册按
 * 字面量匹配扩展名，只给小写会让盘上的大写文件落到别的语言）。
 *
 * 大小写形态是这里**现算的派生物**，不是第二处手抄：消费方不得在 app 里再写
 * `['.kojo', '.KOJO']`，要加形态只改这一处。
 */
export function kojoMonacoExtensions(exts: readonly string[] = [KOJO_SOURCE_EXTENSION]): string[] {
  const out: string[] = [];
  for (const e of exts) {
    out.push(e, e.toUpperCase());
  }
  return out;
}
