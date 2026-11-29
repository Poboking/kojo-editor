// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, createElement as h } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import type { Kernel } from '@kojo/kernel';
import type { GameProject, RecentProject } from '@kojo/plugin-api';
import { ensureProjectPlugins } from '../src/bootstrap';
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

vi.mock('../src/bootstrap', () => ({ ensureProjectPlugins: vi.fn(async () => undefined) }));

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
}

function makeHarness(opts: { writable?: boolean; dirty?: boolean; currentRoot?: string } = {}): Harness {
  const phases: string[] = [];
  const writable: (boolean | null)[] = [];
  const notices: { kind: string; message: string }[] = [];
  const errors: string[] = [];
  const opened: string[] = [];
  const pending: unknown[] = [];
  const groupStates: EditorGroupsState[] = [];
  let groupState = initialEditorGroups();
  const folderRef = ref<FolderSession | null>(null);
  const projectOpen = vi.fn(async (): Promise<GameProject> => {
    const error = new Error('No registered game adapter recognized the directory');
    error.name = 'ProjectDetectionError';
    throw error;
  });
  const approveWritablePaths = vi.fn(async () => {});
  const kernel = {
    workspaces: { projectDirs: () => [], list: () => [] },
    bus: { on: () => noop, emit: noop },
    services: { get: () => ({ ensureIndex: async () => null }) },
    storage: { global: () => ({ get: async () => null, set: async () => {} }) },
    io: { isWritable: () => opts.writable ?? false, exists: async () => true },
    fileWatch: { start: noop, stop: noop },
    project: {
      current: () => null,
      close: async () => {},
      recent: async (): Promise<RecentProject[]> => [],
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
    extraRoots: [],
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
    setIndexError: noop,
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
  return { host, phases, writable, notices, errors, opened, pending, groupStates, projectOpen, approveWritablePaths, folderRef };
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
