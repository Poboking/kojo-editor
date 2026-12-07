/**
 * 装饰贡献（`LineDecoration[]`）→ Monaco markers 的通用翻译层。
 *
 * 背景：kojo1 封存语法糖语言（`.kojo1`，`kojo-language.ts` 的 Monarch 定义）已彻底删除，
 * 原先住在 `kojo-language.ts` 里的 `decorationsToMarkers` 随之退场。它本身不依赖任何
 * kojo1 判据，只是把 `@kojo/plugin-api` 的中性装饰形状翻成 Monaco `IMarkerData`，
 * 因此搬到本模块，供 codeAction 宿主与 tree-sitter 结构装饰共用。
 */
import type * as Monaco from './entry';
import type { LineDecoration } from '@kojo/plugin-api';

/** `ui.editor.decorator` 的 severity → Monaco MarkerSeverity */
function markerSeverity(monaco: typeof Monaco, s: LineDecoration['severity']): Monaco.MarkerSeverity {
  if (s === 'error') return monaco.MarkerSeverity.Error;
  if (s === 'warning') return monaco.MarkerSeverity.Warning;
  return monaco.MarkerSeverity.Info;
}

/**
 * 把装饰贡献（`LineDecoration[]`，含可选列区间）翻译为 Monaco markers。
 * 列越界一律**夹到行内**（装饰是外部数据，不能假定它算准了列）。
 *
 * 诊断码走 `code` 字段：这是 Monaco 里"这条诊断的标识"，快速修复按它认领、
 * 同类问题按它归组；`source` 仅作悬浮提示来源。
 * 影子诊断（`shadow === true`）不上屏，但仍随返回值下传，宿主这一层是唯一画线点。
 */
export function decorationsToMarkers(
  monaco: typeof Monaco,
  model: Monaco.editor.ITextModel,
  decorations: readonly LineDecoration[],
): Monaco.editor.IMarkerData[] {
  const lineCount = model.getLineCount();
  const markers: Monaco.editor.IMarkerData[] = [];
  for (const d of decorations) {
    if (d.shadow === true) continue;
    const line = Math.min(Math.max(1, Math.trunc(d.line)), lineCount);
    const maxColumn = model.getLineMaxColumn(line);
    const startColumn = Math.min(Math.max(1, Math.trunc(d.startColumn ?? 1)), maxColumn);
    // 跨行装饰：`endLine` 缺省 = 同行；终点列按终点行的行宽夹。
    const endLine = Math.min(Math.max(line, Math.trunc(d.endLine ?? line)), lineCount);
    const endMaxColumn = model.getLineMaxColumn(endLine);
    const endColumn = Math.min(
      Math.max(endLine === line ? startColumn : 1, Math.trunc(d.endColumn ?? endMaxColumn)),
      endMaxColumn,
    );
    markers.push({
      severity: markerSeverity(monaco, d.severity),
      message: d.message,
      code: d.code,
      startLineNumber: line,
      startColumn,
      endLineNumber: endLine,
      endColumn,
    });
  }
  return markers;
}
