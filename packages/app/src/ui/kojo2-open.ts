/**
 * Kojo 2.0 源文件（`.kojo`）的**打开 / 新建路由**（K2-EDITOR-WIRE）。
 *
 * 宿主真正的开文件链路只有一条：model 池 → 标签组 → 编辑器。本模块只做**判据**——
 * 这份 `.kojo` 文件该走“当前项目内直接打开”，还是“先开它所在的项目、再把文件排进去”
 * （`openProject` 的 `pendingOpenFile` 腿，与欢迎页最近文件点击同一条），以及新建时交给
 * 哪条既有新建通道。落盘、建 model、激活标签全在**注入的 port** 后面，这里零 IO、零 Monaco。
 *
 * 2026-12-05 双轨切流 / 封存 / 一键迁移整条从应用壳层退场后：`.kojo` 是唯一 kojo 源语言，
 * 打开与新建**无条件**成立——不再有开关档位、切流 stage 或 `off` 分支；非 `.kojo` 文件返回
 * `not-kojo2`，调用方照原样继续。
 *
 * ## 只认 `.kojo`
 *
 * 判据按**最后一段扩展名**、大小写不敏感。`x.kojo.bak` 不算（它会被语言层兜底成 plaintext）。
 *
 * ## 新建的边界
 *
 * 新建只落在**当前项目内**（与文件树内联新建的真实可达范围一致）；没有项目 / 落点跑出
 * 项目根时给一句人话（{@link KOJO2_CREATE_NEEDS_PROJECT_REASON}），不静默返回。
 */
import { extname, isPathUnder, pathKey, KOJO_SOURCE_EXTENSION } from '@kojo/plugin-api';

/**
 * Kojo 2.0 源文件扩展名清单（唯一真源）。
 *
 * 原住在已删除的 `ui/kojo2-cutover.ts`（双轨档位）；切流退场后迁到本存活模块，
 * 只保留 `.kojo`（`@kojo/plugin-api` 的 `KOJO_SOURCE_EXTENSION`）。拖放 / 快速打开 /
 * 项目扫描等只按后缀收文件的清单统一从这里取，不再各抄一份。
 */
export const KOJO2_FILE_EXTENSIONS: readonly string[] = Object.freeze([KOJO_SOURCE_EXTENSION]);

/**
 * 路由结果：
 * - `not-kojo2` = 不是 `.kojo` 文件，调用方照原样继续；
 * - `open` / `open-project` / `create` = 已经（或应当）交给哪条既有通道；
 * - `blocked` = 条件不成立，`reason` 是人话，调用方经 `notify` 说出来。
 */
export type Kojo2OpenPlan =
  | { readonly kind: 'not-kojo2' }
  | { readonly kind: 'open'; readonly path: string }
  | {
      readonly kind: 'open-project';
      readonly rootDir: string;
      readonly pendingOpenFile: string;
    }
  | { readonly kind: 'create'; readonly path: string }
  | { readonly kind: 'blocked'; readonly reason: string };

/** `open`（默认）= 打开盘上已有文件；`create` = 新建后打开 */
export type Kojo2OpenMode = 'open' | 'create';

export interface Kojo2OpenRequest {
  /** 目标文件绝对路径；新建时 = 已经定好的落点 */
  readonly path: string;
  /**
   * 文件所属项目根。当前项目内打开可省略（= {@link Kojo2OpenContext.currentRoot}）；
   * 欢迎页从最近文件进来时由调用方带上（与 `openRecentFile(path, rootDir)` 同参）。
   */
  readonly rootDir?: string | null;
  readonly mode?: Kojo2OpenMode;
}

export interface Kojo2OpenContext {
  /** 当前项目根；null = 欢迎页（没有项目在开） */
  readonly currentRoot: string | null;
  readonly projectOpen: boolean;
}

/**
 * 落地用的既有通道（全部由宿主注入；本模块不认识 App / 文件树的具体实现）：
 *
 * - `openFile`：文件树行点击 / 快速打开走的同一个入口；
 * - `openProject`：开项目并排一张待打开文件（`pendingOpenFile`）；
 * - `createFile`：既有新建通道（文件树内联新建 / 新建向导），落盘与写允许域闸门在它后面；
 * - `notify`：被拦下时说一句人话（铁律 4：不静默）。
 */
export interface Kojo2OpenPorts {
  readonly openFile: (path: string) => void;
  readonly openProject: (
    rootDir: string,
    opts: { readonly pendingOpenFile: string },
  ) => void;
  readonly createFile: (path: string) => void;
  readonly notify: (message: string) => void;
}

/** 没项目可投递（欢迎页直接点了一份 `.kojo` 文件） */
export const KOJO2_NO_PROJECT_REASON =
  '这份 Kojo 2.0 文件不属于任何已打开的项目，暂时打不开——先打开它所在的项目，再从文件树里点它。';

/** 新建只能在当前项目内落点 */
export const KOJO2_CREATE_NEEDS_PROJECT_REASON =
  '新建 Kojo 2.0 文件只能落在当前项目里：先打开项目，再从项目里的文件夹新建。';

/**
 * 是否是 Kojo 2.0 源文件（与语言层 descriptor 同一条判据：最后一段扩展名、大小写不敏感）。
 * 切流退场后 `.kojo` 无条件归 Kojo 2.0。
 */
export function isKojo2Path(filePath: string): boolean {
  return KOJO2_FILE_EXTENSIONS.includes(extname(filePath).toLowerCase());
}

/**
 * 该补进**按后缀收文件**的那几张清单的条目（恒为 `.kojo`）。
 *
 * 拖放（`OPENABLE_EXT`）、快速打开（`QUICK_OPEN_SOURCE_EXTENSIONS`）、项目扫描、文件树这些
 * 地方只需要 `[...既有清单, ...kojo2SourceExtensions()]` 追加一次，扩展名不必在每个调用点
 * 各写一份。
 */
export function kojo2SourceExtensions(): readonly string[] {
  return KOJO2_FILE_EXTENSIONS;
}

/** 把可缺省的 root 归成“有根 / 无根”（空串是历史口径里的“没有项目”，别当成一个根） */
function rootOf(value: string | null | undefined, fallback: string | null): string | null {
  if (typeof value === 'string' && value.length > 0) return value;
  return fallback;
}

/**
 * 只算不落地（纯函数，可单测）：
 *
 * 路径判据 → 三条既有通道之一。`create` 额外要求“当前项目开着且落点在项目内”；
 * `open` 要求“有项目根可投递”，否则给 {@link KOJO2_NO_PROJECT_REASON}。
 */
export function planKojo2Open(
  request: Kojo2OpenRequest,
  ctx: Kojo2OpenContext,
): Kojo2OpenPlan {
  if (!isKojo2Path(request.path)) return { kind: 'not-kojo2' };

  const rootDir = rootOf(request.rootDir, ctx.currentRoot);

  if ((request.mode ?? 'open') === 'create') {
    if (!ctx.projectOpen || ctx.currentRoot === null || rootDir === null) {
      return { kind: 'blocked', reason: KOJO2_CREATE_NEEDS_PROJECT_REASON };
    }
    if (!isPathUnder(ctx.currentRoot, request.path)) {
      return { kind: 'blocked', reason: KOJO2_CREATE_NEEDS_PROJECT_REASON };
    }
    return { kind: 'create', path: request.path };
  }

  if (rootDir === null) return { kind: 'blocked', reason: KOJO2_NO_PROJECT_REASON };
  if (ctx.projectOpen && ctx.currentRoot !== null && pathKey(rootDir) === pathKey(ctx.currentRoot)) {
    return { kind: 'open', path: request.path };
  }
  return { kind: 'open-project', rootDir, pendingOpenFile: request.path };
}

/**
 * 落地：按 {@link planKojo2Open} 的结果调用注入的既有通道，并返回实际走了哪条
 * （调用方做回执 / 测试断言用）。`not-kojo2` 时**一个 port 都不调**。
 */
export function routeKojo2Open(
  request: Kojo2OpenRequest,
  ctx: Kojo2OpenContext,
  ports: Kojo2OpenPorts,
): Kojo2OpenPlan {
  const plan = planKojo2Open(request, ctx);
  switch (plan.kind) {
    case 'open':
      ports.openFile(plan.path);
      break;
    case 'open-project':
      ports.openProject(plan.rootDir, { pendingOpenFile: plan.pendingOpenFile });
      break;
    case 'create':
      ports.createFile(plan.path);
      break;
    case 'blocked':
      ports.notify(plan.reason);
      break;
    case 'not-kojo2':
      break;
  }
  return plan;
}
