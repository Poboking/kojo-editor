import type * as Monaco from './entry';
import type { EditorSymbolLocation } from '@kojo/plugin-api';
import { resolveErbDimDefinition } from '@kojo/plugin-erb-parser';

// 判据已随供方搬进解析器插件（LAU-4；不留在语言面库是因为整包会进首屏）。
// 用例（`erb-dim-navigation.test.ts`）仍从本模块取这几枚，故原样转出。
export {
  dimDeclarationOf,
  mergeNavigationLegs,
  mergeSymbolLocations,
  resolveErbDimDefinition,
} from '@kojo/plugin-erb-parser';

/**
 * `#DIM` 系列声明的**宿主侧剩余部分**（kojo1 封存语法糖语言已删除）。
 *
 * `#DIM` 的名字判据（`dimDeclarationOf` / `resolveErbDimDefinition` / 声明名取词 /
 * 合并优先序）与查找引用那条腿全部住在解析器插件（`@kojo/plugin-erb-parser` 的 `symbols.ts`）；
 * 本模块只剩**定义腿的转换壳** `resolveErbDimDefinitionAt` 与原文面发问位点 `localLegPointOf`。
 *
 * 旧「升糖预览投影面坐标换算」整族（`derivedLegSurfaceOf` / `surfaceRequestPointOf` /
 * `toArchiveCoords` / `DerivedLegSurface`，依赖已删的 `sugarOwningPaneOf` / `sugarSourceOf` /
 * `sugarLineMapRef` 与 `inmemory://sugar` 派生 model）已随 kojo1 糖预览删除；现在所有可写
 * model 都是原文面，位点直通 model 行列，不再有投影 ↔ 存档换算。
 */

/**
 * 这份 model 的 URI 是不是"没有文件可依"的派生面（非 `file:` scheme）。
 *
 * 真文件 model 一律 `Uri.file(path)`（`scheme = 'file'`）；kojo1 糖预览的 `inmemory://sugar/…`
 * 已删除，此守卫保留为通用兜底：任何非 file scheme 的内存 model 都不当作可落盘文件，避免把
 * 内存 URI 当文件路径交回去造成幻影落点。桩 model 常不带 `scheme` ⇒ 不设限。
 */
export function isDerivedModelUri(model: Monaco.editor.ITextModel): boolean {
  const scheme = (model as { uri?: { scheme?: unknown } }).uri?.scheme;
  return typeof scheme === 'string' && scheme.length > 0 && scheme !== 'file';
}

/** 从 Monaco model 取当前文件路径（`fsPath` 优先；桩 model 可能只有 `path` / 都没有） */
function modelPathOf(model: Monaco.editor.ITextModel): string | null {
  if (isDerivedModelUri(model)) return null;
  const uri = (model as { uri?: { fsPath?: unknown; path?: unknown } }).uri;
  if (uri === null || typeof uri !== 'object') return null;
  if (typeof uri.fsPath === 'string' && uri.fsPath.length > 0) return uri.fsPath;
  if (typeof uri.path === 'string' && uri.path.length > 0) return uri.path;
  return null;
}

/**
 * 一次缓冲区本地腿发问的完整位点：问哪份文本、哪一行哪一列、答案是哪个路径的坐标。
 *
 * 原文面直通（一个字节都不碰）；非 file scheme 的派生 model / 取不到路径 / 空文本 ⇒ `null`
 * （这一面没有可问的文本）。kojo1 糖投影面的「原文缓冲 + 换算存档位点」分支已随糖族删除。
 */
export interface LocalLegPoint {
  readonly path: string;
  readonly text: string;
  readonly line: number;
  readonly column: number;
}

export function localLegPointOf(
  model: Monaco.editor.ITextModel,
  position: Monaco.Position,
): LocalLegPoint | null {
  try {
    if (isDerivedModelUri(model)) return null;
    const path = modelPathOf(model);
    if (path === null) return null;
    const text = model.getValue();
    return text.length === 0
      ? null
      : { path, text, line: position.lineNumber, column: position.column };
  } catch {
    return null;
  }
}

/**
 * Monaco model + 位置 → `#DIM` 定义落点（取文本 / 路径全程 fail-open）。
 *
 * 判据本身在解析器插件（`resolveErbDimDefinition`），本函数只做原文面位点取用；
 * 方言闸（`isErbDefinitionPath`）也在判据里，这里不再抄一份。
 */
export function resolveErbDimDefinitionAt(
  model: Monaco.editor.ITextModel,
  position: Monaco.Position,
): EditorSymbolLocation[] {
  const at = localLegPointOf(model, position);
  return at === null ? [] : resolveErbDimDefinition(at.text, at.line, at.column, at.path);
}
