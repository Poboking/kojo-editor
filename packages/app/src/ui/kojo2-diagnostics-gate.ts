/**
 * Kojo 2.0 **诊断/问题归属**的纯判据（K2 batch-3）。
 *
 * ## 为什么单独成文件
 *
 * `EditorPane.tsx` 是冲突热点，它只需要“这一份文件的波浪线归不归 2.0 管”这一个布尔，
 * 不该为了这个布尔把整条诊断链路（core 编译 + eraTW backend）静态拖进自己的模块图。
 * 判据本身零副作用、零 Monaco、node 可单测。
 *
 * ## 2026-12-05 双轨切流退场后的口径
 *
 * `.kojo` 是唯一 kojo 源语言，**扩展名即归属、无条件成立**：
 * - `.kojo` ⇒ `resolved` / `parser: 'kojo2'`，诊断由 2.0 链路独占；
 * - 其余文件（`.erb` / `.json` / 不存在的扩展名等）⇒ `unresolved` / `kojo-v1`，不归 2.0。
 *
 * 切流控制器、stage、per-file override、`KOJO_V1_FILE_EXTENSION` 与正文指纹路由已随
 * 双轨档位整条删除；本模块不再读开关、不读阶段、不读正文。
 *
 * ## 三处消费同一个答案
 *
 * - `EditorPane.refreshMarkers`：`true` ⇒ **让路**（v1 装饰轮不发布，否则它整档写空会把
 *   2.0 刚上账的问题抹掉）；
 * - `editor-pane/use-monaco-instance.ts`：`true` ⇒ 装诊断接线 / 预览宿主；
 * - `kojo2-problem-wiring.ts`：活动 model 判定用 {@link kojo2RouteForPath}。
 */
import { isKojo2Path } from './kojo2-open';

/**
 * 2.0 诊断面开没开 —— **恒 true**（波浪线是语言面：`.kojo` 一打开就归 2.0 管）。
 *
 * 保留这枚函数是为了不给“诊断接线”单独开一条装配分支：调用方照旧问它，答案恒为真。
 * 归属仍逐文件判（{@link kojo2OwnsDiagnostics}）。
 */
export function kojo2DiagnosticsEnabled(): boolean {
  return true;
}

/**
 * 纯扩展名判据：只回答“这是不是 `.kojo`”。
 *
 * 给热路径用（诊断接线在每次击键上判目标）。判据与 `languages.ts` 的 descriptor 同一条
 * （最后一段扩展名、大小写不敏感）。
 */
export function isKojo2DiagnosticsPath(filePath: string): boolean {
  return isKojo2Path(filePath);
}

/**
 * 便宜预筛：这份路径**可能**归 2.0 管吗（扩展名）。
 *
 * 热路径（每次击键）先用它挡掉 `.erb` / `.json` 之类；它**不是**最终判据，
 * 真正归不归由 {@link kojo2RouteForPath} / {@link kojo2OwnsDiagnostics} 定。
 */
export function isKojo2RouteablePath(filePath: string): boolean {
  return isKojo2Path(filePath);
}

/** 路由结论里的解析器面（切流退场后只剩 2.0 与“非 2.0”两档） */
export type Kojo2Parser = 'kojo2' | 'kojo-v1';

/** 一份路径的路由结论（`kind` + `parser` 是消费方唯一在读的两格） */
export interface Kojo2RouteDecision {
  readonly kind: 'resolved' | 'unresolved';
  readonly parser: Kojo2Parser;
  readonly filePath: string;
}

/** 路由结论里“问题是否由 2.0 诊断链路独占”（唯一判据，别在调用方再写一遍 `parser ===`） */
export function kojo2OwnsRoute(route: Kojo2RouteDecision): boolean {
  return route.kind === 'resolved' && route.parser === 'kojo2';
}

/* ============================== path+source → route 单入口 ============================== */

/** 本模块眼里的一份 model（路径 + 正文）——故意不引 `Monaco.editor.ITextModel` */
export interface Kojo2RouteModelLike {
  /** Monaco 的 model URI（`Uri.file(path)` 建的）；桩 model 允许没有 */
  readonly uri?: { readonly fsPath?: unknown };
  getValue(): string;
}

export interface Kojo2RouteForOptions {
  /**
   * 宿主已知的路径（`onDidChangeModel` 那一拍 `filePathRef` 可能还是旧标签的值，
   * 所以 model URI 优先；URI 缺席时才回落到它）。
   */
  readonly filePath?: string;
}

/** 从 model 取路径（URI 优先；没有 URI / 空串时回落 `fallback`，都没有 = 空串） */
export function pathOfKojo2RouteModel(
  model: Kojo2RouteModelLike,
  fallback?: string,
): string {
  const uri = model.uri;
  const fsPath = uri === undefined ? undefined : uri.fsPath;
  if (typeof fsPath === 'string' && fsPath.length > 0) return fsPath;
  return typeof fallback === 'string' ? fallback : '';
}

/**
 * 只按**路径扩展名**路由（不读正文、不读开关 / 阶段 / override）。
 *
 * `.kojo` ⇒ `resolved` / `kojo2`；其余 ⇒ `unresolved` / `kojo-v1`。
 */
export function kojo2RouteForPath(filePath: string): Kojo2RouteDecision {
  const path = typeof filePath === 'string' ? filePath : '';
  if (isKojo2Path(path)) {
    return { kind: 'resolved', parser: 'kojo2', filePath: path };
  }
  return { kind: 'unresolved', parser: 'kojo-v1', filePath: path };
}

/**
 * **path + source → route** 的入口（`source` 保留在签名里以兼容既有调用形；
 * 切流退场后归属只认扩展名，正文不参与判定）。
 */
export function kojo2RouteForText(
  filePath: string,
  _source: string | undefined,
  _options: Kojo2RouteForOptions = {},
): Kojo2RouteDecision {
  return kojo2RouteForPath(filePath);
}

/**
 * 一份 model 的路由（**小包装**：路径取 URI；正文不再参与判定，故不调 `getValue()`）。
 */
export function kojo2RouteFor(
  model: Kojo2RouteModelLike,
  options: Kojo2RouteForOptions = {},
): Kojo2RouteDecision {
  const filePath = pathOfKojo2RouteModel(model, options.filePath);
  return kojo2RouteForPath(filePath);
}

/* ============================== 归属判据 ============================== */

/** `kojo2OwnsDiagnostics` 的对象形入参（`source` 缺省 = 只有路径；退场后仅为兼容保留） */
export interface Kojo2DiagnosticsOwnershipInput {
  /** 目标文件路径（与 `EditorPane` / model URI 同一写法均可） */
  readonly path: string;
  /** 文件正文（可选；归属只认扩展名，正文不影响结论） */
  readonly source?: string;
}

/**
 * 这一份文件的问题是否由 2.0 诊断链路**独占**。
 *
 * 兼容两种入参（旧调用点 `EditorPane.refreshMarkers` 只传路径，逐字不用改）：
 * - `kojo2OwnsDiagnostics(path)` —— 路径形；
 * - `kojo2OwnsDiagnostics({ path, source })` —— 对象形（`source` 不参与判定）。
 *
 * 判据 = 路由结论的 parser 是 `kojo2`。非 `.kojo` 文件 ⇒ `false`，调用方照原样继续。
 */
export function kojo2OwnsDiagnostics(filePath: string): boolean;
export function kojo2OwnsDiagnostics(input: Kojo2DiagnosticsOwnershipInput): boolean;
export function kojo2OwnsDiagnostics(input: string | Kojo2DiagnosticsOwnershipInput): boolean {
  if (!kojo2DiagnosticsEnabled()) return false;
  const path = typeof input === 'string' ? input : input.path;
  if (typeof path !== 'string' || path.length === 0) return false;
  // 便宜预筛：`.erb` / `.json` 之类直接 false（与路由结论一致）
  if (!isKojo2RouteablePath(path)) return false;
  return kojo2OwnsRoute(kojo2RouteForPath(path));
}
