// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, createElement as h } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import type { Kernel } from '@kojo/kernel';
import { isPathUnder, type GameProject, type RecentProject } from '@kojo/plugin-api';
import { ensureProjectPlugins } from '../src/bootstrap';
import { invoke } from '../src/bridge/invoke';
import { initialEditorGroups, type EditorGroupsState } from '../src/ui/editor-groups';
import { clearRecoveredContents, setRecoveredContents } from '../src/ui/recovery-store';
import { emptySessionRecord } from '../src/ui/session-store';
import { untitledPathFor } from '../src/ui/untitled-document';
import {
  useProjectSession,
  type FolderSession,
  type ProjectSession,
  type ProjectSessionHost,
  type RefLike,
} from '../src/ui/use-project-session';
import { askConfirm } from '../src/ui/app-confirm';

vi.mock('../src/bootstrap', () => ({ ensureProjectPlugins: vi.fn(async () => undefined) }));
// EDW-P0-AUTH：授权链靠宿主三条命令（describe → 确认 → confirm）+ 登记，单测拿假 invoke
// 与假确认框就能把"确认才登记"钉死，不需要起壳（2026-12-11 去原生弹窗批后框搬进 App）。
vi.mock('../src/bridge/invoke', () => ({
  invoke: vi.fn(async () => null),
  isTauri: () => true,
}));
vi.mock('../src/ui/app-confirm', () => ({
  askConfirm: vi.fn(async () => true),
  AppConfirmHost: () => null,
}));

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const invokeMock = vi.mocked(invoke);
const askMock = vi.mocked(askConfirm);

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const DIR = 'C:/notes';
const ref = <T,>(value: T): RefLike<T> => ({ current: value });
const noop = (): void => {};

interface Harness {
  readonly host: ProjectSessionHost;
  readonly phases: string[];
  readonly writable: (boolean | null)[];
  readonly notices: { kind: string; message: string }[];
  readonly errors: string[];
  readonly opened: string[];
  readonly pending: unknown[];
  readonly groupStates: EditorGroupsState[];
  readonly projectOpen: ReturnType<typeof vi.fn>;
  readonly approveWritablePaths: ReturnType<typeof vi.fn>;
  readonly folderRef: RefLike<FolderSession | null>;
  /** 会话写根（`Kernel.setSessionWriteRoots` 的落地账） */
  readonly writeRoots: string[];
  /** 会话现场根（`Kernel.setSessionScanRoots` 的落地账，2026-12-06） */
  readonly scanRoots: string[];
  /** 索引构建被踢了几脚（`erb.parser.ensureIndex` 的调用次数） */
  readonly indexKicks: number;
  /** 索引错误通道（`setIndexError` 的落地账） */
  readonly indexErrors: Array<string | null>;
}

function makeHarness(
  opts: {
    writable?: boolean;
    dirty?: boolean;
    currentRoot?: string;
    gameRoots?: readonly string[];
    extraRoots?: readonly string[];
    appDataDir?: string;
  } = {},
): Harness {
  const phases: string[] = [];
  const writable: (boolean | null)[] = [];
  const notices: { kind: string; message: string }[] = [];
  const errors: string[] = [];
  const opened: string[] = [];
  const pending: unknown[] = [];
  const groupStates: EditorGroupsState[] = [];
  const writeRoots: string[] = [];
  const scanRoots: string[] = [];
  const indexErrors: Array<string | null> = [];
  let indexKicks = 0;
  let groupState = initialEditorGroups();
  const folderRef = ref<FolderSession | null>(null);
  const projectOpen = vi.fn(async (): Promise<GameProject> => {
    const error = new Error('No registered game adapter recognized the directory');
    error.name = 'ProjectDetectionError';
    throw error;
  });
  const approveWritablePaths = vi.fn(async () => {});
  const io = {
    isWritable: (p: string) => (opts.writable ?? false) || writeRoots.some((root) => isPathUnder(root, p)),
    setWritableRoots: (roots: string[]) => {
      writeRoots.length = 0;
      writeRoots.push(...roots);
    },
    appDataDir: async () => opts.appDataDir ?? 'C:/appdata',
    exists: async () => true,
  };
  const kernel = {
    workspaces: { projectDirs: () => [], list: () => [] },
    bus: { on: () => noop, emit: noop },
    services: {
      get: () => ({ ensureIndex: async () => null }),
      tryGet: (key: string) =>
        key === 'erb.parser'
          ? {
              ensureIndex: async () => {
                indexKicks++;
                return null;
              },
            }
          : undefined,
    },
    storage: { global: () => ({ get: async () => null, set: async () => {} }) },
    io,
    // EDW-P0-AUTH：文件夹会话的写根入口（真内核 = io.setWritableRoots 的窄口）
    setSessionWriteRoots: (roots: readonly string[]) => io.setWritableRoots([...roots]),
    // 2026-12-06：会话现场根（只喂索引扫描面，与写根是两张表）
    setSessionScanRoots: (roots: readonly string[]) => {
      scanRoots.length = 0;
      scanRoots.push(...roots);
    },
    fileWatch: { start: noop, stop: noop },
    project: {
      current: () => null,
      close: async () => {},
      recent: async (): Promise<RecentProject[]> =>
        (opts.gameRoots ?? []).map((rootDir) => ({ rootDir }) as RecentProject),
      open: projectOpen,
      approvedWritableFor: async () => null,
      approveWritablePaths,
    },
  } as unknown as Kernel;
  const host: ProjectSessionHost = {
    kernel,
    project: null,
    workspaceSession: null,
    folderSession: null,
    folderSessionRef: folderRef,
    setFolderSession: (next) => {
      folderRef.current = next;
    },
    sessionRoot: opts.currentRoot ?? null,
    dirtyRef: ref(new Set(opts.dirty ? [`${DIR}/a.md`] : [])),
    extraRoots: opts.extraRoots ?? [],
    notify: (notice) => notices.push({ kind: notice.kind, message: notice.message }),
    cancelPrefetchRef: ref<(() => void) | null>(null),
    requestOpenFileRef: ref<((path: string) => void) | null>((path) => opened.push(path)),
    resetProjectUiState: noop,
    sessionRecordRef: ref(emptySessionRecord()),
    pendingRecoverRef: ref(false),
    setPhase: (phase) => phases.push(phase),
    setError: (message) => {
      if (message !== null) errors.push(message);
    },
    raiseError: (message) => errors.push(message),
    setProject: noop,
    setWorkspaceSession: noop,
    setIndex: noop,
    setIndexing: noop,
    setIndexError: (message) => indexErrors.push(message),
    setWritable: (value) => writable.push(value),
    setRecent: noop,
    setPendingApproval: noop,
    setPendingProjectSwitch: (value) => pending.push(value),
    setEditorGroups: (update) => {
      groupState = typeof update === 'function' ? update(groupState) : update;
      groupStates.push(groupState);
    },
    setPinnedPaths: noop,
    setSplitSizes: noop,
    setExtraRoots: noop,
    setReveal: noop,
    pendingApproval: null,
  };
  return {
    host,
    phases,
    writable,
    notices,
    errors,
    opened,
    pending,
    groupStates,
    projectOpen,
    approveWritablePaths,
    folderRef,
    writeRoots,
    get scanRoots() {
      return scanRoots;
    },
    get indexKicks() {
      return indexKicks;
    },
    get indexErrors() {
      return indexErrors;
    },
  };
}

describe('普通文件夹会话（Lane A：适配器识别只是增强）', () => {
  let root: Root | null = null;
  let container: HTMLElement | null = null;

  async function mount(hs: Harness): Promise<ProjectSession> {
    let captured: ProjectSession | null = null;
    function Probe(): null {
      captured = useProjectSession(hs.host);
      return null;
    }
    container = document.createElement('div');
    document.body.appendChild(container);
    root = createRoot(container);
    await act(async () => {
      root?.render(h(Probe));
    });
    if (captured === null) throw new Error('hook 没挂载上');
    return captured;
  }

  beforeEach(() => vi.clearAllMocks());

  afterEach(async () => {
    clearRecoveredContents();
    await act(async () => {
      root?.unmount();
    });
    container?.remove();
    root = null;
    container = null;
  });

  it('直接建立会话：不调 kernel.project.open / 不装项目插件，可写态只问 io.isWritable', async () => {
    const hs = makeHarness({ writable: false });
    const session = await mount(hs);
    await act(async () => {
      expect(await session.openFolderSession({ dir: DIR, name: 'notes' })).toBe(true);
    });
    expect(hs.projectOpen).not.toHaveBeenCalled();
    expect(hs.approveWritablePaths).not.toHaveBeenCalled();
    expect(ensureProjectPlugins).not.toHaveBeenCalled();
    expect(hs.folderRef.current).toEqual({ dir: DIR, name: 'notes' });
    expect(hs.phases).toContain('project');
    expect(hs.writable.at(-1)).toBe(false);
  });

  it('会话现场根进索引扫描面：登记该目录并立刻排一次构建（2026-12-06）', async () => {
    const hs = makeHarness({ writable: false });
    const session = await mount(hs);
    await act(async () => {
      expect(await session.openFolderSession({ dir: DIR, name: 'notes' })).toBe(true);
    });
    // 没有游戏项目 ⇒ 索引的扫描面只能靠这一条；不踢这一脚语言服务要等第一次 F12 才懒建
    expect(hs.scanRoots).toEqual([DIR]);
    expect(hs.indexKicks).toBe(1);
  });

  it('现场根随会话换根 / 关闭撤回：不把上一棵树的索引留给下一个会话', async () => {
    const hs = makeHarness({ writable: false });
    const session = await mount(hs);
    await act(async () => {
      await session.openFolderSession({ dir: DIR, name: 'notes' });
    });
    expect(hs.scanRoots).toEqual([DIR]);

    await act(async () => {
      await session.openFolderSession({ dir: 'C:/other', name: 'other' });
    });
    expect(hs.scanRoots).toEqual(['C:/other']);

    await act(async () => {
      await session.closeProject();
    });
    expect(hs.scanRoots).toEqual([]);
  });

  it('索引构建失败 ⇒ 进状态栏的索引读数（不静默）', async () => {
    const hs = makeHarness({ writable: false });
    const session = await mount(hs);
    // 让 ensureIndex 抛：索引建不出来是作者该知道的事实
    const kernel = hs.host.kernel as unknown as {
      services: { tryGet: (key: string) => unknown };
    };
    kernel.services.tryGet = (key: string) =>
      key === 'erb.parser'
        ? {
            ensureIndex: async () => {
              throw new Error('walkDir 读不到这个目录');
            },
          }
        : undefined;
    await act(async () => {
      await session.openFolderSession({ dir: DIR, name: 'notes' });
      // 构建 promise 的 rejection 在微任务里落地，等一拍再断言
      await new Promise((resolve) => setTimeout(resolve, 0));
    });
    expect(hs.errors).toEqual([]);
    expect(hs.notices.some((n) => n.message.includes('walkDir'))).toBe(false);
    // 失败落在 indexError 通道（状态栏那枚索引胶囊），不是 error toast
    expect(hs.indexErrors.some((e) => e?.includes('walkDir'))).toBe(true);
  });

  it('有根崩溃恢复：Untitled 虚拟路径不探盘、不误报缺失，仍装回标签组', async () => {
    const hs = makeHarness();
    const untitled = untitledPathFor(1);
    const exists = vi.spyOn(hs.host.kernel!.io, 'exists').mockResolvedValue(false);
    setRecoveredContents([{ path: untitled, text: 'PRINTFORM %CSTR("恢复")\n', encoding: 'utf-8', eol: 'crlf' }]);
    hs.host.pendingRecoverRef.current = true;
    const session = await mount(hs);
    await act(async () => {
      expect(await session.openFolderSession({ dir: DIR, name: 'notes' })).toBe(true);
    });
    expect(exists).not.toHaveBeenCalled();
    expect(hs.notices).toEqual([]);
    expect(hs.groupStates.at(-1)?.groups.flatMap((g) => g.tabs)).toContain(untitled);
  });

  it('已建立 folder 会话后检测失败：只提示普通文件夹打开，phase 保持 project，不报终止错误', async () => {
    const hs = makeHarness();
    const session = await mount(hs);
    await act(async () => {
      await session.openFolderSession({ dir: DIR, name: 'notes' });
      await session.openProject(DIR, { keepView: true, detectionFailureIsOptional: true });
    });
    expect(hs.projectOpen).toHaveBeenCalledWith(DIR);
    expect(hs.phases.at(-1)).toBe('project');
    expect(hs.errors).toEqual([]);
    expect(hs.notices).toContainEqual({ kind: 'info', message: '「notes」已作为普通文件夹打开。' });
    expect(hs.folderRef.current).toEqual({ dir: DIR, name: 'notes' });
  });

  it('同根普通文件夹升级为游戏项目：preserveActive 保住脏标签的激活与模型生命周期', async () => {
    const hs = makeHarness({ currentRoot: DIR });
    hs.projectOpen.mockResolvedValue({
      rootDir: DIR,
      adapterId: 'eratw',
      kojoPaths: [`${DIR}/ERB`],
      writablePaths: [],
      charaIndex: new Map(),
    });
    const session = await mount(hs);
    await act(async () => {
      expect(await session.openFolderSession({ dir: DIR, name: 'notes' }, { keepView: true })).toBe(true);
    });
    const path = `${DIR}/dirty.erb`;
    hs.host.setEditorGroups({
      groups: [{ id: 'eg-1', tabs: [path], active: path }],
      activeGroupId: 'eg-1',
      orientation: 'row',
    });
    await act(async () => {
      await session.openProject(DIR, { keepView: true, preserveActive: true, detectionFailureIsOptional: true });
    });
    expect(hs.projectOpen).toHaveBeenCalledWith(DIR);
    expect(hs.groupStates.at(-1)?.groups[0]?.active).toBe(path);
    expect(hs.groupStates.at(-1)?.groups[0]?.tabs).toEqual([path]);
  });

  it('单文件拖放：父目录会话就绪后打开待开文件；有脏则挂起且不打开', async () => {
    const hs = makeHarness({ dirty: true, currentRoot: 'C:/old' });
    const session = await mount(hs);
    let opened = false;
    await act(async () => {
      opened = await session.openFolderSession(
        { dir: DIR, name: 'notes' },
        { pendingOpenFile: `${DIR}/a.md`, folderOnly: true },
      );
    });
    expect(opened).toBe(false);
    expect(hs.pending).toEqual([
      {
        dir: DIR,
        paths: new Set([`${DIR}/a.md`]),
        openAsFolder: true,
        folderOnly: true,
        pendingOpenFile: `${DIR}/a.md`,
      },
    ]);
    expect(hs.opened).toEqual([]);
  });

  it('普通文件夹脏确认不标 folderOnly：续跑仍可尝试游戏增强', async () => {
    const hs = makeHarness({ dirty: true, currentRoot: 'C:/old' });
    const session = await mount(hs);
    await act(async () => {
      expect(await session.openFolderSession({ dir: DIR, name: 'notes' })).toBe(false);
    });
    expect(hs.pending).toEqual([
      { dir: DIR, paths: new Set([`${DIR}/a.md`]), openAsFolder: true },
    ]);
  });
});

/**
 * EDW-P0-AUTH（2026-12-01）：只读文件夹的「允许编辑此文件夹」。
 *
 * 钉住四件事：
 * 1. 授权链只走 App 内确认框（`describe_write_domain` → 人点「允许写入」→ `confirm_write_domain`）→ 宿主登记（`register_write_domain`）→
 *    会话写根；确认之前一次登记都不许发生（确认即授权，铁律 6）；
 * 2. 三类越权落点（游戏根 / 编辑器数据目录 / 工作区附加根）**连确认框都不弹**；
 * 3. 取消不改任何状态（照旧只读）；
 * 4. 写根随会话走：关会话、换根都收回（否则上一枚文件夹的授权会踩进下一个现场）。
 */
describe('EDW-P0-AUTH 普通文件夹授权', () => {
  let root: Root | null = null;
  let container: HTMLElement | null = null;

  /**
   * 授权编排是**懒加载**的（`folder-session-auth.ts`，理由见其文件头 PS-10 一节）：
   * 单靠 microtask 冲刷等不到动态 import 落地，这里给真定时器几拍（最多 ~300ms）。
   */
  /**
   * 等到 reauth 的异步链真正走完再断言。固定 300ms 在全量并行下偶发不够
   * （宿主 confirm IPC 还没回就断言 ⇒ 假红），故给每个用例一个"完成态"判据；
   * 3s 上限只兜底，正常命中即退，不拖慢单跑。
   */
  async function settle(until?: () => boolean): Promise<void> {
    const deadline = Date.now() + 3000;
    for (let i = 0; i < 300; i++) {
      if (until?.()) return;
      await new Promise((resolve) => setTimeout(resolve, 10));
    }
  }

  /**
   * 挂载探针：`folderSession` 每次渲染都从**宿主 ref** 现取——harness 的 `setFolderSession`
   * 只写 ref（真实 App 是 setState 触发重渲），这里就得靠手动 `refresh()` 把新一帧喂进来，
   * 否则 `requestReauth` 的闭包里 `folderSession` 永远是挂载时那个 null。
   */
  async function mount(hs: Harness): Promise<{ session: () => ProjectSession; refresh: () => Promise<void> }> {
    let captured: ProjectSession | null = null;
    function Probe(): null {
      captured = useProjectSession({ ...hs.host, folderSession: hs.folderRef.current });
      return null;
    }
    container = document.createElement('div');
    document.body.appendChild(container);
    root = createRoot(container);
    await act(async () => {
      root?.render(h(Probe));
    });
    const refresh = async (): Promise<void> => {
      await act(async () => {
        root?.render(h(Probe));
      });
    };
    return {
      session: () => {
        if (captured === null) throw new Error('hook 没挂载上');
        return captured;
      },
      refresh,
    };
  }

  beforeEach(() => {
    vi.clearAllMocks();
    askMock.mockResolvedValue(true);
    invokeMock.mockImplementation(async (cmd) =>
      cmd === 'describe_write_domain'
        ? { path: DIR, description: '确认之后，编辑器可以修改这个文件夹里的文件。' }
        : null,
    );
  });

  afterEach(async () => {
    clearRecoveredContents();
    await act(async () => {
      root?.unmount();
    });
    container?.remove();
    root = null;
    container = null;
  });

  it('确认通过 ⇒ 登记 + 装写根 + 翻可写；确认之前不登记', async () => {
    const hs = makeHarness({ writable: false });
    const page = await mount(hs);
    await act(async () => {
      await page.session().openFolderSession({ dir: DIR, name: 'notes' });
    });
    expect(hs.writable.at(-1)).toBe(false);
    await page.refresh();

    invokeMock.mockImplementation(async (cmd) => {
      if (cmd === 'describe_write_domain') return { path: DIR, description: '确认之后…' };
      if (cmd === 'confirm_write_domain') return null;
      return null;
    });
    await act(async () => {
      page.session().requestReauth();
      await settle(() => hs.writeRoots.length === 1);
    });

    expect(askMock).toHaveBeenCalledTimes(1);
    expect(invokeMock).toHaveBeenCalledWith('confirm_write_domain', { root: DIR });
    expect(invokeMock).toHaveBeenCalledWith('register_write_domain', { root: DIR });
    expect(hs.writeRoots).toEqual([DIR]);
    expect(hs.host.kernel!.io.isWritable(`${DIR}/a.md`)).toBe(true);
    expect(hs.writable.at(-1)).toBe(true);
    expect(hs.notices.some((n) => n.kind === 'info' && n.message.includes('已允许编辑器写入'))).toBe(true);
  });

  it('取消（确认框按取消）⇒ 一个字节都不登记，照旧只读', async () => {
    const hs = makeHarness({ writable: false });
    const page = await mount(hs);
    await act(async () => {
      await page.session().openFolderSession({ dir: DIR, name: 'notes' });
    });
    await page.refresh();
    askMock.mockResolvedValueOnce(false);
    await act(async () => {
      page.session().requestReauth();
      await settle(() => invokeMock.mock.calls.some(([cmd]) => cmd === 'describe_write_domain'));
    });
    expect(askMock).toHaveBeenCalledTimes(1);
    expect(invokeMock).not.toHaveBeenCalledWith('confirm_write_domain', expect.anything());
    expect(invokeMock).not.toHaveBeenCalledWith('register_write_domain', expect.anything());
    expect(hs.writeRoots).toEqual([]);
    expect(hs.writable.at(-1)).toBe(false);
  });

  it('连点徽章只弹一枚确认框（在途闸；2026-12-10 真壳实拍：曾叠两枚）', async () => {
    const hs = makeHarness({ writable: false });
    const page = await mount(hs);
    await act(async () => {
      await page.session().openFolderSession({ dir: DIR, name: 'notes' });
    });
    await page.refresh();

    invokeMock.mockImplementation(async (cmd) => {
      if (cmd === 'describe_write_domain') return { path: DIR, description: '确认之后…' };
      if (cmd === 'confirm_write_domain') return true;
      return null;
    });
    await act(async () => {
      page.session().requestReauth();
      page.session().requestReauth();
      await settle(() => hs.writeRoots.length === 1);
    });

    const confirmCalls = invokeMock.mock.calls.filter(([cmd]) => cmd === 'confirm_write_domain');
    const registerCalls = invokeMock.mock.calls.filter(([cmd]) => cmd === 'register_write_domain');
    expect(confirmCalls.length, '同一次点击序列只该问一次').toBe(1);
    expect(registerCalls.length, '登记也只该发生一次').toBe(1);
    expect(hs.writeRoots).toEqual([DIR]);
  });


  it('游戏根越权：文件夹在游戏目录里 / 是游戏目录的上级 ⇒ 连确认框都不弹', async () => {
    const gameRoot = 'C:/games/eratw';
    for (const dir of [`${gameRoot}/notes`, 'C:/games']) {
      const hs = makeHarness({ writable: false, gameRoots: [gameRoot] });
      const page = await mount(hs);
      await act(async () => {
        await page.session().openFolderSession({ dir, name: 'notes' });
      });
      await page.refresh();
      await act(async () => {
        page.session().requestReauth();
        await settle(() => hs.notices.some((n) => n.message.includes('游戏目录')));
      });
      expect(askMock, `${dir} 不该弹确认框`).not.toHaveBeenCalled();
      expect(invokeMock, `${dir} 不该弹确认框`).not.toHaveBeenCalledWith('describe_write_domain', expect.anything());
      expect(hs.writeRoots).toEqual([]);
      expect(hs.writable.at(-1)).toBe(false);
      expect(hs.notices.some((n) => n.kind === 'info' && n.message.includes('游戏目录'))).toBe(true);
      await act(async () => {
        root?.unmount();
      });
      container?.remove();
      root = null;
      container = null;
    }
  });

  it('编辑器数据目录越权：不弹确认框、不装写根', async () => {
    const hs = makeHarness({ writable: false, appDataDir: 'C:/appdata' });
    const page = await mount(hs);
    await act(async () => {
      await page.session().openFolderSession({ dir: 'C:/appdata/backup', name: 'backup' });
    });
    await page.refresh();
    await act(async () => {
      page.session().requestReauth();
      await settle(() => hs.notices.some((n) => n.message.includes('编辑器自己的数据目录')));
    });
    expect(askMock).not.toHaveBeenCalled();
    expect(invokeMock).not.toHaveBeenCalledWith('describe_write_domain', expect.anything());
    expect(hs.writeRoots).toEqual([]);
    expect(hs.notices.some((n) => n.message.includes('编辑器自己的数据目录'))).toBe(true);
  });

  it('工作区附加根越权：不弹确认框、不装写根', async () => {
    const hs = makeHarness({ writable: false, extraRoots: [DIR] });
    const page = await mount(hs);
    await act(async () => {
      await page.session().openFolderSession({ dir: DIR, name: 'notes' });
    });
    await page.refresh();
    await act(async () => {
      page.session().requestReauth();
      await settle(() => hs.notices.some((n) => n.message.includes('附加文件夹')));
    });
    expect(askMock).not.toHaveBeenCalled();
    expect(invokeMock).not.toHaveBeenCalledWith('describe_write_domain', expect.anything());
    expect(hs.writeRoots).toEqual([]);
    expect(hs.notices.some((n) => n.message.includes('附加文件夹'))).toBe(true);
  });

  it('宿主登记失败 ⇒ 不装写根、不翻可写、错误原文可见', async () => {
    const hs = makeHarness({ writable: false });
    const page = await mount(hs);
    await act(async () => {
      await page.session().openFolderSession({ dir: DIR, name: 'notes' });
    });
    await page.refresh();
    invokeMock.mockImplementation(async (cmd) => {
      if (cmd === 'describe_write_domain') return { path: DIR, description: '确认之后…' };
      if (cmd === 'confirm_write_domain') return null;
      throw new Error('这个文件夹还没确认过「允许编辑器写入」');
    });
    await act(async () => {
      page.session().requestReauth();
      await settle(() => hs.notices.some((n) => n.kind === 'error' && n.message.includes('还没确认过')));
    });
    expect(hs.writeRoots).toEqual([]);
    expect(hs.writable.at(-1)).toBe(false);
    expect(hs.notices.some((n) => n.kind === 'error' && n.message.includes('还没确认过'))).toBe(true);
  });

  it('写根随会话收回：关会话 / 换根之后都不再可写', async () => {
    const hs = makeHarness({ writable: false });
    const page = await mount(hs);
    await act(async () => {
      await page.session().openFolderSession({ dir: DIR, name: 'notes' });
    });
    await page.refresh();
    invokeMock.mockImplementation(async (cmd) => {
      if (cmd === 'describe_write_domain') return { path: DIR, description: '确认之后…' };
      if (cmd === 'confirm_write_domain') return null;
      return null;
    });
    await act(async () => {
      page.session().requestReauth();
      await settle(() => hs.writeRoots.length === 1);
    });
    expect(hs.writeRoots).toEqual([DIR]);

    await act(async () => {
      await page.session().openFolderSession({ dir: 'C:/other', name: 'other' });
    });
    expect(hs.writeRoots).toEqual([]);
    expect(hs.writable.at(-1)).toBe(false);

    await act(async () => {
      await page.session().closeProject();
    });
    expect(hs.writeRoots).toEqual([]);
  });
});
