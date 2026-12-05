import type * as Monaco from './entry';
import { documentWordItems } from './document-words';

/**
 * QSUG-2 · `.erb` 的文档词候选。
 *
 * 位置门（字符串 / 注释 / 指令记号 / 名字槽白名单）在 ERB 装配的 `locate` 与 `keep` 里；
 * 本路只负责取词。kojo1 封存语法糖语言（`.kojo1`）已删除，旧的糖侧词候选
 * `kojoWordCompletionItems`（`kojo-completion-words`）与 `KOJO_LANGUAGE_ID` 分支一并退场；
 * `.kojo` 源现在是 kojo2，其补全走 kojo2 槽腿，不经过本 ERB 文档词路。
 */
export function erbWordCompletionItems(
  monaco: typeof Monaco,
  model: Monaco.editor.ITextModel,
  position: Monaco.Position,
  range: Monaco.IRange,
): Monaco.languages.CompletionItem[] {
  return documentWordItems(monaco, model, position, range, 'erb');
}
