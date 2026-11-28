/**
 * 工作区**根集合的单一模型**（WS-04，2026-10-27）。
 *
 * 改前的形状：文件监视 / 全文检索 / Ctrl+P / 文件树 / 整项目诊断**各自拼根**，
 * 五份根集合互相对不上。账单写得出来：作者工作区（`workspaces.projectDirs()`）里的
 * 文件「搜索能搜到、监视能收到，但树里没有、Ctrl+P 找不到」——因为树只认口上域，
 * Ctrl+P 的源清单也只认口上域。根多一份副本，可见性就多一处裂缝。
 *
 * 本模块只做一件事：把「游戏根 / 口上域 / 存档 / 作者作品目录 / 会话附加根」折成
 * 一张**带能力的表**（{@link WorkspaceFolder}），五条消费者一律从这张表派生根清单，
 * 不再各写一遍「根 = A ∪ B」。判据全在这里、纯函数、可单测：
 *
 * - **去重**走 `pathKey`（折叠大小写与分隔符）：同一目录的两种写法是一个根；
 * - **同路径多角色**取**更具体**的那个（author > game > extra）：同一目录既是作品目录
 *   又是附加根时，它当然是可写的，不该被只读口径盖住；
 * - **去嵌套**：整根落在另一根之内、且能力被完全覆盖时只留外层（`isPathUnder` 的
 *   分隔符边界语义，`<根>-备份` 这类同前缀邻居不算命中）。`sav` 落在游戏根里 ⇒ 折掉；
 *   口上域虽然也在游戏根之内，但它多一条 `quickOpen`（游戏根整盘不进 Ctrl+P）⇒ 保留；
 * - **按能力取根**（`watchRootsOf` / `quickOpenRootsOf` / ...）再做一次**覆盖折叠**：
 *   外层已经按同一能力覆盖到的根不再重复交出去（否则同一批文件被走两遍）。
 *
 * 零游戏名词（铁律 1）：这里只有泛型路径与角色，不认识任何具体游戏的目录名。
 */

import type { GameProject } from '@kojo/plugin-api';
import { isPathUnder, pathKey } from '@kojo/plugin-api';
import type { Kernel } from '@kojo/kernel';
import { workspaceProjectDirsOf } from './workspace-roots';

/** 根的角色：游戏根 / 作者作品目录 / 普通文件夹 / 会话附加根 */
export type WorkspaceFolderRole = 'game' | 'author' | 'folder' | 'extra';

/**
 * 一个工作区根及其**能力**（谁能看见它）。
 *
 * 能力是布尔事实，不设"档位"：消费者按自己那一条腿取（监视取 `watch`、Ctrl+P 取
 * `quickOpen`、检索取 `search`、树取 `browsable`），不许跨腿借用别人的判断。
 */
export interface WorkspaceFolder {
  /** 绝对路径（原样保留首次出现的写法，判等一律 `pathKey`） */
  readonly path: string;
  readonly role: WorkspaceFolderRole;
  /** 人话标签：项目根 / 口上域 / 存档 / 作品目录末段 / 附加文件夹末段 */
  readonly label: string;
  /**
   * 这一格是不是**游戏项目根本身**（`input.projectRoot` 那一次 push 才有，口上域 / 存档
   * 同 role 但不是它）。
   *
   * 为什么单独立一格而不是让消费方去比 `project.rootDir`：KW4C 解闸后消费方拿到的是
   * `GameProject | null`，"这一会话有没有游戏现场"必须**只从这张表问得出来**——
   * 否则每一条腿都会自己抄一份 `project?.rootDir`（那正是本模块要消灭的第二份根）。
   */
  readonly isProjectRoot: boolean;
  /** 作者可写区（只有 `author` 为真；写闸仍在内核，这里只是"这一格是不是你的作品"） */
  readonly writable: boolean;
  /** 文件树（含文件系统视图）可以浏览 */
  readonly browsable: boolean;
  /** Ctrl+P 候选源（枚举方言文件的根） */
  readonly quickOpen: boolean;
  /** 全文检索 / 糖源枚举（按目录递归读文本的根） */
  readonly search: boolean;
  /** 文件监视 */
  readonly watch: boolean;
  /**
   * 这一格是不是**本会话那一枚作品**的目录（KW-4E 段②，2026-11-03）。
   *
   * 为什么与 `isProjectRoot` 同款单独立一格：作品会话的现场 = 作者进来的那**一枚**作品，
   * 而内核的常驻可写根是"能在哪里新建作品"的那一层（`<数据目录>/workspaces`，里面躺着
   * 所有作品、目录名是 id）。消费方要"这一会话的作品在哪"只能问这张表，不许自己
   * `join(workspacesRoot, projectId)` 再拼一次——那是第二份根。
   */
  readonly isSessionWorkspaceRoot: boolean;
}

/**
 * 本会话那一枚作品的根（KW-4E 段②）。
 *
 * `dir` 的唯一来源是 `WorkspaceSession.dir`（= 内核 `workspaces.projectDir(projectId)`，
 * 不是自由路径参数、也不由此放宽写允许域）；`name` 是作者给作品起的名字，只用来当标签，
 * 取不到时回落目录末段。
 */
export interface SessionWorkspaceRoot {
  readonly dir: string;
  readonly name?: string | undefined;
}

/** 普通文件夹会话的根；可写性由内核 io 的既有事实决定，这里只转交读数。 */
export interface SessionFolderRoot {
  readonly dir: string;
  readonly name?: string | undefined;
  readonly writable: boolean;
}

/** `buildWorkspaceFolders` 的输入：五类根各自的原样来源（缺省 = 这一类没有根） */
export interface WorkspaceFolderInput {
  /**
   * 游戏根（`project.rootDir`）；**可选**（KW4A 2026-11-02 放宽类型、KW4C 同日解闸：
   * 缺省与交空串在模型层逐字同形，`push` 的空根丢弃早已容下缺省。两态判据见
   * `workspace-folders-project-coupling.test.ts`）。
   */
  readonly projectRoot?: string;
  /** 口上域（`project.kojoPaths`） */
  readonly kojoPaths?: readonly string[] | undefined;
  /** 存档目录（`project.savDir`；可能在、也可能没有） */
  readonly savDir?: string | null | undefined;
  /**
   * 作者作品目录（`workspaceProjectDirsOf(kernel)`，**活读**）。
   *
   * 为什么由调用方传而不是在这里读内核：本模块是纯函数面，读服务会把它变成
   * "带环境的判据"；`workspaceFoldersOf` 那一层才是接线（并且照样每次现读）。
   */
  readonly authorDirs?: readonly string[] | undefined;
  /** 会话级附加根（D1；只读：可浏览/检索/Ctrl+P/监视，不进写允许域） */
  readonly extraRoots?: readonly string[] | undefined;
  /**
   * **本会话那一枚作品**（KW-4E 段②，2026-11-03）：只有作品会话才给。
   *
   * 给了以后，作者那一支**只交这一枚作品目录**：其余作品目录（以及盖住它们的常驻可写根
   * `<数据目录>/workspaces`）是**别的会话**的现场，画进这一会话就是把两间房合成一间——
   * 段③ 之后屏上那个 `workspaces 可写 0` 的分组头就是这个错误的形状。
   * 游戏会话不给这一格 ⇒ 作者那一支逐字不变（作品目录照旧整体可见，那是"开着游戏、
   * 顺手挑别的作品"的合法形态）。
   */
  readonly sessionWorkspace?: SessionWorkspaceRoot | null;
  /** 普通文件夹会话（与作品会话互斥）：只交这一枚目录，不混入作者作品根。 */
  readonly sessionFolder?: SessionFolderRoot | null;
}

/** 角色优先级（同路径多角色时的裁决顺序：越具体越优先） */
const ROLE_RANK: Record<WorkspaceFolderRole, number> = { author: 3, game: 2, folder: 2, extra: 1 };

/** 游戏根：可浏览、可搜、可监视；**整盘不进 Ctrl+P**（扩展名族与体量都不该被卷进来） */
const GAME_ROOT_CAPS = { writable: false, browsable: true, quickOpen: false, search: true, watch: true } as const;
/** 口上域：多一条 Ctrl+P（这是作者真正要按名找的地方） */
const KOJO_CAPS = { writable: false, browsable: true, quickOpen: true, search: true, watch: true } as const;
/** 存档：只看不搜（存档是游戏写的数据面，不是作者找源文件的地方） */
const SAV_CAPS = { writable: false, browsable: true, quickOpen: false, search: false, watch: true } as const;
/** 作者作品目录：可写，其余能力全给 */
const AUTHOR_CAPS = { writable: true, browsable: true, quickOpen: true, search: true, watch: true } as const;
/** 会话附加根：只读，其余能力全给（加进工作区就是为了能被看到 / 找到 / 搜到） */
const EXTRA_CAPS = { writable: false, browsable: true, quickOpen: true, search: true, watch: true } as const;

/** 路径末段（标签用；空串 / 尾分隔符都按目录名处理） */
function lastSegment(path: string): string {
  const trimmed = path.replace(/[\\/]+$/, '');
  const cut = Math.max(trimmed.lastIndexOf('/'), trimmed.lastIndexOf('\\'));
  return cut >= 0 ? trimmed.slice(cut + 1) : trimmed;
}

/**
 * 外层是否**完全覆盖**内层的能力（去嵌套的唯一判据）。
 *
 * 判据是逐个能力"内层有 ⇒ 外层必须有"：有了它，`sav` 折进游戏根（能力是子集），
 * 而口上域**不**折（它多一条 `quickOpen`，折掉就丢了 Ctrl+P 的源根）。
 */
function covers(parent: WorkspaceFolder, child: WorkspaceFolder): boolean {
  return (
    (!child.writable || parent.writable) &&
    (!child.browsable || parent.browsable) &&
    (!child.quickOpen || parent.quickOpen) &&
    (!child.search || parent.search) &&
    (!child.watch || parent.watch)
  );
}

/** 同一个根能不能折进另一根：不是自己、且外层覆盖内层的全部能力 */
function foldable(parent: WorkspaceFolder, child: WorkspaceFolder): boolean {
  return pathKey(parent.path) !== pathKey(child.path) && isPathUnder(parent.path, child.path) && covers(parent, child);
}

function folderOf(
  path: string,
  role: WorkspaceFolderRole,
  label: string,
  caps: Omit<WorkspaceFolder, 'path' | 'role' | 'label' | 'isProjectRoot' | 'isSessionWorkspaceRoot'>,
  isProjectRoot = false,
  isSessionWorkspaceRoot = false,
): WorkspaceFolder {
  return { path, role, label, isProjectRoot, isSessionWorkspaceRoot, ...caps };
}

/**
 * 根集合 → 模型（去重 + 同路径取更具体角色 + 去嵌套）。
 *
 * 顺序稳定：游戏根 → 口上域 → 存档 → 作品目录 → 附加根（与"外层在前"一致，
 * 消费者拿到的根序不会因输入里根的位置抖动）。
 *
 * **没有游戏根也答得出根**（KW4C 解闸，2026-11-02）：作者只有作品会话时，这张表交出的
 * 就是作品目录 + 附加根；"先打开游戏目录才有工作区"那条耦合到此为止。
 */
export function buildWorkspaceFolders(input: WorkspaceFolderInput): WorkspaceFolder[] {
  const candidates: WorkspaceFolder[] = [];
  const push = (
    path: unknown,
    role: WorkspaceFolderRole,
    label: string,
    caps: Omit<WorkspaceFolder, 'path' | 'role' | 'label' | 'isProjectRoot' | 'isSessionWorkspaceRoot'>,
    isProjectRoot = false,
    isSessionWorkspaceRoot = false,
  ): void => {
    if (typeof path !== 'string' || path.length === 0) return; // 空根 = 没有这个根，不许把遍历带成"根为空"
    candidates.push(folderOf(path, role, label, caps, isProjectRoot, isSessionWorkspaceRoot));
  };
  push(input.projectRoot, 'game', '项目根', GAME_ROOT_CAPS, true);
  for (const root of input.kojoPaths ?? []) push(root, 'game', '口上域', KOJO_CAPS);
  push(input.savDir, 'game', '存档', SAV_CAPS);
  /**
   * **作者那一支的会话两态**（KW-4E 段②，2026-11-03；判据只在这里，消费方一律问表）。
   *
   * - **作品会话**（给了 `sessionWorkspace.dir`）⇒ 作者那一支**只交这一枚作品的目录**：
   *   `authorDirs` 里那些**盖住**它的常驻落点根（`<数据目录>/workspaces`，里面躺着所有作品、
   *   目录名是 id）与别的作品目录都是**别的会话**的现场，画进这一会话就是把两间房合成一间
   *   ——而且外层覆盖内层的那条去嵌套规则本来就会把会话目录当场折掉（实测屏上只剩
   *   `workspaces 可写 0` 那一格）。标题给作品名，不给 id。
   * - **游戏会话**（没给）⇒ 逐字旧行为，`authorDirs` 整体可见（开着游戏顺手挑别的作品
   *   是合法形态）。
   */
  const sessionDir = input.sessionWorkspace?.dir?.trim() ?? '';
  const folderDir = input.sessionFolder?.dir?.trim() ?? '';
  if (folderDir !== '') {
    const folderName = input.sessionFolder?.name?.trim() ?? '';
    push(
      folderDir,
      'folder',
      folderName !== '' ? folderName : lastSegment(folderDir) || '普通文件夹',
      { writable: input.sessionFolder?.writable === true, browsable: true, quickOpen: true, search: true, watch: true },
    );
  } else if (sessionDir !== '') {
    const sessionName = input.sessionWorkspace?.name?.trim() ?? '';
    push(sessionDir, 'author', sessionName !== '' ? sessionName : lastSegment(sessionDir) || '作品目录', AUTHOR_CAPS, false, true);
  } else {
    for (const dir of input.authorDirs ?? []) push(dir, 'author', lastSegment(dir) || '作品目录', AUTHOR_CAPS);
  }
  for (const dir of input.extraRoots ?? []) push(dir, 'extra', lastSegment(dir) || '附加文件夹', EXTRA_CAPS);

  // ① 精确去重：同一路径只留更具体的角色（位置取首次出现的那一处，顺序不因裁决而搬）
  const byKey = new Map<string, WorkspaceFolder>();
  for (const folder of candidates) {
    const key = pathKey(folder.path);
    const prev = byKey.get(key);
    if (prev === undefined || ROLE_RANK[folder.role] > ROLE_RANK[prev.role]) byKey.set(key, folder);
  }

  // ② 去嵌套：整根落在另一根之内且能力被覆盖 ⇒ 只留外层
  const unique = [...byKey.values()];
  return unique.filter((child) => !unique.some((parent) => foldable(parent, child)));
}

/* ------------------------------ 按能力取根（五条消费者的唯一入口） ------------------------------ */

/** 同一能力下，外层已覆盖的内层根不再重复交出（避免同一批文件走两遍） */
function rootsCoveredOnce(folders: readonly WorkspaceFolder[], flag: 'browsable' | 'quickOpen' | 'search' | 'watch'): string[] {
  const picked = folders.filter((f) => f[flag]);
  const out: string[] = [];
  for (const folder of picked) {
    if (out.some((kept) => pathKey(kept) !== pathKey(folder.path) && isPathUnder(kept, folder.path))) continue;
    out.push(folder.path);
  }
  return out;
}

/** 文件监视根（游戏根 + 口上域 + 存档 + 作品目录 + 附加根） */
export function watchRootsOf(folders: readonly WorkspaceFolder[]): string[] {
  return rootsCoveredOnce(folders, 'watch');
}

/** 文件树 / 文件系统视图的浏览根 */
export function browsableRootsOf(folders: readonly WorkspaceFolder[]): string[] {
  return rootsCoveredOnce(folders, 'browsable');
}

/** Ctrl+P 候选源根（口上域 + 作品目录 + 附加根；**不含**整盘游戏根） */
export function quickOpenRootsOf(folders: readonly WorkspaceFolder[]): string[] {
  return rootsCoveredOnce(folders, 'quickOpen');
}

/** 全文检索 / 糖源枚举根（游戏根 + 口上域 + 作品目录 + 附加根） */
export function searchRootsOf(folders: readonly WorkspaceFolder[]): string[] {
  return rootsCoveredOnce(folders, 'search');
}

/**
 * 表里那枚**游戏项目根**（没有游戏现场 ⇒ null）。
 *
 * 单根显示位（标签条的相对路径、差异视图的基准根、面包屑的第一格）读这一枚，
 * 不再自己去抄 `project.rootDir`——那是"第二份根"的第三种写法。
 */
export function gameRootOf(folders: readonly WorkspaceFolder[]): string | null {
  return folders.find((f) => f.isProjectRoot)?.path ?? null;
}

/** 那枚**本会话作品**的根（作品会话才有；游戏会话 / 欢迎页 ⇒ null）。 */
export function sessionWorkspaceRootOf(folders: readonly WorkspaceFolder[]): WorkspaceFolder | null {
  return folders.find((f) => f.isSessionWorkspaceRoot) ?? null;
}

/**
 * 单根显示位的**会话根**：有游戏根用游戏根，只有作品会话用那枚作品/附加根。
 *
 * 与 `gameRootOf` 同出一张表 ⇒ 两种会话形态下这一格都只可能有一份真相；
 * 一张表也没有（欢迎页 / 内核读不动）⇒ null，由调用方按"没有现场"如实说话。
 */
export function sessionDisplayRootOf(folders: readonly WorkspaceFolder[]): string | null {
  // 作品会话那一格现读表里的会话作品根（KW-4E 段②：作品名/目录都在这张表上，
  // 消费方不比对路径）；没有它才退回"第一枚可浏览根"那条老回落
  return gameRootOf(folders) ?? sessionWorkspaceRootOf(folders)?.path ?? folders.find((f) => f.role === 'folder')?.path ?? folders.find((f) => f.browsable)?.path ?? null;
}

/**
 * 整项目诊断 / 索引的扫描根 = 口上域 + 作品目录 + 附加根。
 *
 * 与 `quickOpenRootsOf` 同一集合不是巧合：**能按名找得到的地方，就是整项目诊断要扫的地方**
 * （扫整盘游戏根是另一件事——那会连引擎与素材一起读进来）。
 */
export function scanRootsOf(folders: readonly WorkspaceFolder[]): string[] {
  return quickOpenRootsOf(folders);
}

/** 命中某路径的**最深**那个根（文件树给"这一格属于谁"上屏用；没有命中 ⇒ undefined） */
export function folderOfPath(folders: readonly WorkspaceFolder[], path: string): WorkspaceFolder | undefined {
  let hit: WorkspaceFolder | undefined;
  for (const folder of folders) {
    if (!isPathUnder(folder.path, path)) continue;
    if (hit === undefined || folder.path.length > hit.path.length) hit = folder;
  }
  return hit;
}

/* ---------------- 没有游戏现场时「显式不可用」的那一族能力（KW4C 段③） ---------------- */

/**
 * 只有口上作品、没有游戏项目时**用不上**的能力（每一项都要有一句人话）。
 *
 * 为什么和根表住在一起：这五项的共同判据就是"这张表里有没有游戏根"——判据只此一处，
 * 每条消费者不许自己再拼一份"没项目就闭嘴"的分支（那正是本批要消灭的静默降级，铁律 4）。
 * 口径：**显式不可用 ≠ 静默没有**。每一项都得上屏说清"为什么没有、怎么才有"，
 * 一枚都不许长成"点了没反应的按钮"或"渲染成空的视图"。
 */
export type WorkspaceGapId = 'kojoDomain' | 'index' | 'deploy' | 'gameBoundCreate' | 'saveInject' | 'renameScan';

export interface WorkspaceGap {
  readonly id: WorkspaceGapId;
  /** 屏上那一句人话（含"怎么才有"的出路；零机制名） */
  readonly notice: string;
}

/**
 * 「口上域为什么没有」那一句的**上半句**（这一半与"下面有没有分组"无关，恒成立）。
 */
const KOJO_DOMAIN_GAP_LEAD =
  '口上域（按角色分组的那一层）要有游戏项目才画得出来——它读的是游戏里的角色表与口上目录。';

/** 下半句两档，**由同一把尺子选**（见 {@link kojoDomainGapNotice}）：屏上不许同时挂一句真话和一句谎话 */
const KOJO_DOMAIN_GAP_HAS_GROUPS =
  '这一会话只有你的作品，作品文件都在下面的分组里，一样能打开、能改、能存。';
const KOJO_DOMAIN_GAP_NO_GROUPS =
  '这一会话还没能读出任何作品目录——下面**没有**分组可展开；那枚作品多半已被删除或移动，请回欢迎页重新进入。';

/**
 * 这一会话在树的顶层**该画出几个分组**（作者作品目录 / 会话附加根；游戏侧那三格不走这里，
 * 它们由角色分组与文件系统视图覆盖 —— 与 `FileTree.tsx` 的 `rootFolders` 同一条判据）。
 */
export function topLevelRootFolders(folders: readonly WorkspaceFolder[]): WorkspaceFolder[] {
  return folders.filter((f) => f.role !== 'game');
}

/**
 * 「口上域没有」那一句的**完整**人话（KW-4E 段③，2026-11-03）。
 *
 * 为什么必须按根表现算而不是抄一句常量：段② 的原文承诺"作品文件都在下面的分组里"，
 * 而屏上那一格当时画的是 `workspaces 可写 0`（**0 个文件**）——同屏一句真话一句谎话，
 * 作者点进自己的作品仍然打不开自己的文件。文案与判据**同一把尺子**：下面真有分组才那么说，
 * 没有就照实说没有。
 */
export function kojoDomainGapNotice(folders: readonly WorkspaceFolder[]): string {
  if (folders.some((f) => f.role === 'folder')) {
    return '当前是普通文件夹会话，没有游戏角色表与口上域分组；下面的文件夹可以正常浏览、搜索和打开文件。';
  }
  return KOJO_DOMAIN_GAP_LEAD + (topLevelRootFolders(folders).length > 0 ? KOJO_DOMAIN_GAP_HAS_GROUPS : KOJO_DOMAIN_GAP_NO_GROUPS);
}

const WORKSPACE_GAPS: Readonly<Record<WorkspaceGapId, string>> = {
  /** 静态那一档 = "下面有分组"的形态（与 {@link kojoDomainGapNotice} 共用同两枚常量，不另抄） */
  kojoDomain: KOJO_DOMAIN_GAP_LEAD + KOJO_DOMAIN_GAP_HAS_GROUPS,
  index:
    '口上域索引与语言服务的项目腿要有游戏现场才跑：它按角色目录铺全量方言文件。' +
    '作品会话里单文件的语法与校验照常工作，"整个口上域"的那一份名录没有。',
  deploy:
    '部署要把文件铺进游戏目录，这一会话没有打开任何游戏目录 ⇒ 没有可铺的目标。' +
    '要部署请回到欢迎页打开那款游戏，再从其「我的口上项目」面板发起。',
  gameBoundCreate:
    '「绑定游戏新建口上作品」要认游戏里的角色，因此只在开着游戏项目时提供。' +
    '这一会话里可以照常新建自己的作品与文件（落点是你的作品目录）。',
  saveInject:
    '存档注入要写游戏现场的存档目录，这一会话没有游戏目录 ⇒ 没有可注入的位置。' +
    '要注入请回到欢迎页打开那款游戏。',
  renameScan:
    '改名时枚举同名糖源要扫口上域，这一会话没有游戏现场 ⇒ 拿不出那份名录。' +
    '改名仍照常进行，只是不会替你把散在口上域里的引用一并改名；要那一份，请开着游戏项目再改。',
};

/** 那一句人话（查表，不靠肉眼看；每项都被判据钉着，见 `workspace-folders-project-coupling.test.ts`） */
export function workspaceGapNotice(id: WorkspaceGapId): string {
  return WORKSPACE_GAPS[id];
}

/** 作品会话（表里没有游戏根）⇒ 逐条显式不可用；有游戏现场 ⇒ 一枚都不缺 */
export function workspaceGapsOf(folders: readonly WorkspaceFolder[]): WorkspaceGap[] {
  if (gameRootOf(folders) !== null) return [];
  return (Object.keys(WORKSPACE_GAPS) as WorkspaceGapId[]).map((id) => ({
    id,
    // `kojoDomain` 那一句现算（KW-4E 段③）：它承诺的"下面的分组"必须与这张表真的交得出分组同形
    notice: id === 'kojoDomain' ? kojoDomainGapNotice(folders) : WORKSPACE_GAPS[id],
  }));
}

/** 这一会话有没有游戏现场（决定上面那族能力是否逐条不可用） */
export function hasGameRoot(folders: readonly WorkspaceFolder[]): boolean {
  return gameRootOf(folders) !== null;
}

/**
 * 接线版：从内核工作区服务**活读**作品目录后建模型（每次现读，缓存会把本会话刚
 * 新建的作品永久排除在外，口径同 `workspace-roots.ts`）。
 *
 * 非 React 的消费者（整项目扫描、糖源枚举）直接调它；React 侧走
 * `use-workspace-folders.ts`（同一份判据 + 一个变化信号）。
 *
 * **`project` 为 null 不再交空表**（KW4C 解闸，2026-11-02）：游戏侧那三格（项目根 /
 * 口上域 / 存档）缺席时，模型照样交出作品目录 + 会话附加根——"作者要碰自己的作品
 * 必须先打开一个游戏目录"这条 S 级耦合到此为止。判据没动，动的只是这道 `project` 闸。
 */
export function workspaceFoldersOf(
  kernel: Pick<Kernel, 'workspaces'>,
  project: GameProject | null,
  extraRoots?: readonly string[],
  /**
   * 作品会话那一枚作品的目录（KW-4E 段②）；游戏会话 / 欢迎页不交 ⇒ 作者那一支走旧行。
   * 落点决定权在**会话**（`WorkspaceSession.dir`，源自内核 `workspaces.projectDir(id)`），
   * 这里只是把它喂进表，不在此拼路径。
   */
  sessionWorkspace?: SessionWorkspaceRoot | null,
  sessionFolder?: SessionFolderRoot | null,
): WorkspaceFolder[] {
  return buildWorkspaceFolders({
    projectRoot: project?.rootDir,
    kojoPaths: project?.kojoPaths,
    savDir: project?.savDir,
    authorDirs: workspaceProjectDirsOf(kernel),
    extraRoots,
    sessionWorkspace: sessionWorkspace ?? null,
    sessionFolder: sessionFolder ?? null,
  });
}
