/**
 * `.kojo` 的**打开入口**与**宿主能力投影**（K2-EDITOR-OPEN-PATHS）。
 *
 * 真正的路由判据（当前项目内直接开 / 先开项目再排队 / 新建 / 被拒的人话）住在
 * `ui/kojo2-open.ts`。本模块只补两件它按下不表的：
 *
 * 1. **打开入口**：所有入口（文件树行点击 / 快速打开 / 拖放 / 欢迎页最近文件）共用的一拍，
 *    直接委托 `routeKojo2Open`；2026-12-05 切流退场后不再有阶段闸 / 开关闸，`.kojo` 无条件可开。
 * 2. **`UiPrefs.kojo2` 投影**：新建向导是**插件**（只许依赖 `@kojo/plugin-api`），
 *    它要产出“扩展名与模板语言一致”的文件，就需要宿主告诉它 2.0 源扩展名是哪个。
 *    切流退场后这一格**恒提供**（`.kojo`），插件据此只产 `.kojo` 文件。
 */
import { KOJO_SOURCE_EXTENSION } from '@kojo/plugin-api';
import { routeKojo2Open, type Kojo2OpenContext, type Kojo2OpenPlan } from './kojo2-open';

/**
 * 宿主下传给贡献方的 2.0 面投影（形状即契约 `UiPrefs.kojo2`；契约里那枚接口未从桶导出，
 * 这里按结构声明一份，赋值方向由 TS 的结构检查兜住）。
 */
export interface Kojo2Surface {
  /** 2.0 源扩展名（含点、小写） */
  readonly extension: string;
}

/** 打开入口要的那几条既有通道（`create` 不在打开语义里 ⇒ 端口形状不带它） */
export interface Kojo2OpenPathPorts {
  /** 文件树行点击 / 快速打开 / 拖放共用的打开入口 */
  readonly openFile: (path: string) => void;
  /** 开项目并排一张待打开文件（欢迎页最近文件切项目那条腿） */
  readonly openProject: (rootDir: string, opts: { readonly pendingOpenFile: string }) => void;
  /** 被拦下时说一句人话 */
  readonly notify: (message: string) => void;
}

export interface Kojo2OpenPathRequest {
  readonly path: string;
  /** 文件所属项目根（欢迎页最近文件带上；当前项目内打开可省 = 当前根） */
  readonly rootDir?: string | null;
}

/**
 * 打开一份文件（**所有入口共用的那一拍**）：直接走 `kojo2-open` 的既有路由。
 *
 * 返回的 plan 与 `routeKojo2Open` 同形（调用方按 `not-kojo2` 决定是否回落到改动前那条路；
 * `blocked` 时人话已经经 `notify` 上屏，一个打开通道都没碰）。
 */
export function routeKojo2OpenPath(
  request: Kojo2OpenPathRequest,
  ctx: Kojo2OpenContext,
  ports: Kojo2OpenPathPorts,
): Kojo2OpenPlan {
  return routeKojo2Open(
    { path: request.path, rootDir: request.rootDir },
    ctx,
    {
      openFile: ports.openFile,
      openProject: ports.openProject,
      // 本入口只有“打开”语义（`mode` 缺省 `open`）⇒ `create` 分支构造上不可达；
      // 端口形状仍要满足，给一个不静默的空动作。
      createFile: () => undefined,
      notify: ports.notify,
    },
  );
}

/** 恒稳的 2.0 面投影（模块级冻结对象，面板 `memo` 不会因身份变化白重渲） */
const KOJO2_SURFACE: Kojo2Surface = Object.freeze({ extension: KOJO_SOURCE_EXTENSION });

/**
 * `UiPrefs.kojo2` 的宿主侧取值（ShellLayout 用）。
 *
 * 切流退场后 Kojo 2.0 是唯一 kojo 源语言，`.kojo` 无条件成立 ⇒ 恒返回
 * `{ extension: '.kojo' }`；新建插件据此只产 `.kojo`。
 */
export function useKojo2Surface(): Kojo2Surface {
  return KOJO2_SURFACE;
}
