import { describe, expect, it, vi } from 'vitest';
import type { CharaInfo, FileIO, GameProject, ProjectService, WorkspaceService } from '@kojo/plugin-api';
import {
  DEFAULT_KOJO_LANG_DOC,
  KOJO_LANG_DOC_CHOICES,
  kojoLangDocExtension,
  withKojoLangDocs,
  type KojoLangDocChoice,
  type KojoScaffoldDraft,
} from '../src/index';
import { createNewKojoProjectWizard, readProjectKind, type NewKojoProjectWizardDeps } from '../src/new-project-wizard';
import { NEW_PROJECT_NAME_FALLBACK } from '../src/new-project-flow';

/**
 * 新建向导的**档位拦路警示**（KW-1 发布诚实闸，2026-11-02）。
 *
 * 改前那句"导出 / 部署链还没接到 2.0"只是 `wizard-hint dim` 的一行灰字，而选下去之后
 * **导出与部署都会成功**、游戏里却什么都不会多出来——一行灰字拦不住这种"成功"。
 * 本批把它长成拦路档：选 2.0 ⇒ 一条 `.wizard-warn`（与部署 / 导入 / 无口上目录那几家同一
 * 既有类，不新加 CSS 体系）+ 一键切换到另两档；选原生或封存 ⇒ 那一格整个不渲染。
 *
 * 组件是 hooks + `createElement`，本包**刻意不引 react-dom**（房规见
 * `projects-panel-lifecycle.test.ts`）：hook 换平凡 shim 后直接调组件函数拿元素树。
 * 实际向导缺省优先 native；本组语言档用例预置 kind=kojo 显式走口上工作区，
 * 以便只验证档位控件与警示，不依赖主树的 ERB-first 默认分流。
 */

let cells: unknown[] = [];
let cursor = 0;

vi.mock('react', async (importOriginal) => {
  const actual = await importOriginal<typeof import('react')>();
  return {
    ...actual,
    useState: (init: unknown): [unknown, (v: unknown) => void] => {
      const i = cursor++;
      if (i >= cells.length || cells[i] === undefined) {
        cells[i] = typeof init === 'function' ? (init as () => unknown)() : init;
      }
      return [
        cells[i],
        (v: unknown): void => {
          cells[i] = typeof v === 'function' ? (v as (prev: unknown) => unknown)(cells[i]) : v;
        },
      ];
    },
    useRef: (init: unknown): { current: unknown } => ({ current: init }),
    useEffect: (): void => {},
    useMemo: (factory: () => unknown): unknown => factory(),
  };
});

interface FakeNode {
  type: unknown;
  className: string;
  text: string;
  props: Record<string, unknown>;
}

function walk(node: unknown, out: FakeNode[] = []): FakeNode[] {
  if (node === null || node === undefined || typeof node === 'boolean') return out;
  if (Array.isArray(node)) {
    for (const c of node) walk(c, out);
    return out;
  }
  if (typeof node !== 'object') return out;
  const el = node as { type?: unknown; props?: Record<string, unknown> };
  out.push({
    type: el.type,
    className: String(el.props?.className ?? ''),
    text: textOf(el.props?.children),
    props: el.props ?? {},
  });
  walk(el.props?.children, out);
  return out;
}

function textOf(node: unknown): string {
  if (node === null || node === undefined || typeof node === 'boolean') return '';
  if (typeof node === 'string' || typeof node === 'number') return String(node);
  if (Array.isArray(node)) return node.map(textOf).join('');
  return textOf((node as { props?: { children?: unknown } }).props?.children);
}

const has = (n: FakeNode, cls: string): boolean => n.className.split(/\s+/).includes(cls);

/* --------------------------- 供数替身（角色表只要有一个人） --------------------------- */

const chara: CharaInfo = { no: 1, name: '灵梦', kojoDir: 'C:/game/kojo/001 灵梦' };
const gameProject = {
  rootDir: 'C:/game',
  adapterId: 'eratw',
  kojoPaths: ['C:/game/kojo'],
  writablePaths: [],
  charaIndex: new Map<number, CharaInfo>([[1, chara]]),
} as unknown as GameProject;

const noopScaffold = (draft: KojoScaffoldDraft) => ({ dirName: draft.workName, files: {} });

function wizardDeps(langDocs: readonly KojoLangDocChoice[]): NewKojoProjectWizardDeps {
  return {
    workspaces: {
      rootDir: () => '/appdata/workspaces',
      // 默认落点（2026-11-03 批）：这副替身没设定过，就是内置根
      defaultRoot: () => '/appdata/workspaces',
      customDefaultRoot: () => null,
      roots: () => [],
      projects: async () => [],
      current: () => null,
    } as unknown as WorkspaceService,
    io: { walkDir: async () => [] } as unknown as FileIO,
    project: { current: () => gameProject } as unknown as ProjectService,
    close: () => {},
    onCreated: () => {},
    created: () => {},
    scaffold: withKojoLangDocs(noopScaffold, langDocs),
    coreFaceCount: 8,
  };
}

/** 挂上向导（`cells` 清零 = 一张全新的表单），`draw` 只把游标归零、状态位留着 */
function mount(
  langDocs: readonly KojoLangDocChoice[],
  overrides: Partial<NewKojoProjectWizardDeps> = {},
  kind: 'blank' | 'kojo' | null = 'kojo',
): { draw: () => FakeNode[] } {
  cells = [];
  cursor = 0;
  // kind 是第 14 个 useState；传 null 时才真正执行 useState 的缺省初始化器。
  if (kind !== null) cells[13] = kind;
  const component = createNewKojoProjectWizard({ ...wizardDeps(langDocs), ...overrides });
  return {
    draw: (): FakeNode[] => {
      cursor = 0;
      return walk(component());
    },
  };
}

const warnNodes = (nodes: FakeNode[]): FakeNode[] => nodes.filter((n) => has(n, 'wizard-warn'));
const switchButtons = (nodes: FakeNode[]): FakeNode[] =>
  nodes.filter((n) => n.type === 'button' && n.text.startsWith('改用'));

function controlFor(nodes: FakeNode[], label: string): FakeNode {
  const at = nodes.findIndex((n) => n.text === label);
  if (at < 0) throw new Error(`找不到控件：${label}`);
  const type = label.includes('README') || label.includes('核心面') ? 'input' : 'select';
  const control = nodes.slice(at + 1).find((n) => n.type === type);
  if (control === undefined) throw new Error(`控件没有输入元素：${label}`);
  return control;
}

function workspaceDeps() {
  const createArtifact = vi.fn(async (_projectId: string, input: { dirName: string; files: Record<string, string>; meta?: Record<string, unknown> }) => ({
    dirName: input.dirName,
    files: input.files,
  }));
  const create = vi.fn(async (input: { name: string; meta: Record<string, unknown> }) => ({
    id: 'p1',
    ...input,
  }));
  const workspaces = {
    rootDir: () => '/appdata/workspaces',
    defaultRoot: () => '/appdata/workspaces',
    customDefaultRoot: () => null,
    roots: () => [],
    projects: async () => [],
    current: () => null,
    create,
    createArtifact,
    projectDir: () => '/appdata/workspaces/p1',
  } as unknown as WorkspaceService;
  return { workspaces, create, createArtifact };
}

describe('ERB-first 默认新建', () => {
  it('即使已打开游戏项目，缺省仍是原生 ERB，不显示口上语言档与角色字段', () => {
    const nodes = mount(KOJO_LANG_DOC_CHOICES, {}, null).draw();
    expect(controlFor(nodes, '新建什么').props.value).toBe('blank');
    expect(nodes.some((n) => n.text === '新建原生 ERB 项目')).toBe(true);
    expect(nodes.some((n) => n.text === '起手写法')).toBe(false);
    expect(nodes.some((n) => n.text === '目标角色')).toBe(false);
    expect(warnNodes(nodes)).toHaveLength(0);
  });

  it('口上文件交接明确请求 kojo 时，向导初选口上工作区并能创建作者包', async () => {
    const ws = workspaceDeps();
    const created = vi.fn();
    const { draw } = mount(KOJO_LANG_DOC_CHOICES, {
      workspaces: ws.workspaces,
      initialKind: () => readProjectKind({ requestToken: 'kojo-1', projectKind: 'kojo' }),
      created,
    }, null);
    let nodes = draw();
    expect(controlFor(nodes, '新建什么').props.value).toBe('kojo');
    (controlFor(nodes, '目标角色').props.onChange as (e: { target: { value: string } }) => void)({
      target: { value: '1' },
    });
    nodes = draw();
    const button = nodes.find((n) => n.type === 'button' && n.text === '创建项目')!;
    expect(button.props.disabled).toBe(false);
    (button.props.onClick as () => void)();
    await vi.waitFor(() => expect(created).toHaveBeenCalledOnce());
    expect(ws.createArtifact).toHaveBeenCalledOnce();
    expect(ws.createArtifact.mock.calls[0]![1].meta).toMatchObject({ charaNo: 1, charaName: '灵梦' });
  });

  it('项目意图缺省或形态不符时保持原生 ERB，不猜成口上', () => {
    expect(readProjectKind(undefined)).toBe('blank');
    expect(readProjectKind({ requestToken: 'kojo-1' })).toBe('blank');
    expect(readProjectKind({ projectKind: 'other' })).toBe('blank');
    expect(readProjectKind({ projectKind: 'kojo' })).toBe('kojo');
  });
});

describe('语言档默认原生；Kojo 2.0 仍显式可选且保留警示', () => {
  it('缺省下拉 = native，不渲染 2.0 警示', () => {
    const nodes = mount(KOJO_LANG_DOC_CHOICES).draw();
    const select = controlFor(nodes, '起手写法');
    expect(select.props.value).toBe('native');
    expect(warnNodes(nodes)).toHaveLength(0);
  });

  it('显式选 Kojo 2.0 后警示仍在，并给原生 / 封存两条出路', () => {
    const { draw } = mount(KOJO_LANG_DOC_CHOICES);
    const select = controlFor(draw(), '起手写法');
    (select.props.onChange as (e: { target: { value: string } }) => void)({ target: { value: 'kojo2' } });
    const warns = warnNodes(draw());
    expect(warns).toHaveLength(1);
    expect(warns[0]!.text).toContain('不会被转译');
    expect(warns[0]!.text).toContain('读不到');
    expect(switchButtons(draw())).toHaveLength(2);
  });

  it('清单第一项 = 原生写法：整个窗口没有 `.wizard-warn`，起手说明照旧', () => {
    const nativeFirst = [KOJO_LANG_DOC_CHOICES.find((c) => c.value === 'native')!, KOJO_LANG_DOC_CHOICES.find((c) => c.value === 'kojo2')!, KOJO_LANG_DOC_CHOICES.find((c) => c.value === 'sugar')!];
    const nodes = mount(nativeFirst).draw();
    expect(warnNodes(nodes)).toHaveLength(0);
    expect(switchButtons(nodes)).toHaveLength(0);
    expect(nodes.some((n) => n.text === '起手写法')).toBe(true);
  });

  it('清单第一项 = 封存写法（kojo1）：同样一条警示都没有', () => {
    const sugarFirst = [KOJO_LANG_DOC_CHOICES.find((c) => c.value === 'sugar')!, KOJO_LANG_DOC_CHOICES.find((c) => c.value === 'kojo2')!, KOJO_LANG_DOC_CHOICES.find((c) => c.value === 'native')!];
    const nodes = mount(sugarFirst).draw();
    expect(warnNodes(nodes)).toHaveLength(0);
  });

  it('本游戏没声明语言档（<2 档）⇒ 连「起手写法」这一格都没有，也就没有警示（历史屏逐字一致）', () => {
    const nodes = mount([]).draw();
    expect(nodes.some((n) => n.text === '起手写法')).toBe(false);
    expect(warnNodes(nodes)).toHaveLength(0);
  });
});

describe('P1-3 模板开关与空元数据创建', () => {
  it('内置骨架预览把适配器恒附带的文件计入总数', () => {
    const { draw } = mount(KOJO_LANG_DOC_CHOICES, {
      extraFileCount: 1,
      previewNote: '另含 1 份角色 CSV',
    });
    let nodes = draw();
    (controlFor(nodes, '目标角色').props.onChange as (e: { target: { value: string } }) => void)({
      target: { value: '1' },
    });
    nodes = draw();
    expect(nodes.some((n) => n.text.includes('将生成 2 个文件：1 个起手文件'))).toBe(true);
    expect(nodes.some((n) => n.text.includes('另含 1 份角色 CSV'))).toBe(true);
  });

  it('核心面 / README 默认不勾选；完整口上模板可一键显式开启', () => {
    const { draw } = mount(KOJO_LANG_DOC_CHOICES);
    let nodes = draw();
    expect(controlFor(nodes, '生成核心面空壳').props.checked).toBe(false);
    expect(controlFor(nodes, '生成中文 README').props.checked).toBe(false);
    const full = nodes.find((n) => n.type === 'button' && n.text === '使用完整口上模板')!;
    (full.props.onClick as () => void)();
    nodes = draw();
    expect(controlFor(nodes, '生成核心面空壳').props.checked).toBe(true);
    expect(controlFor(nodes, '生成中文 README').props.checked).toBe(true);
    (controlFor(nodes, '目标角色').props.onChange as (e: { target: { value: string } }) => void)({
      target: { value: '1' },
    });
    nodes = draw();
    expect(nodes.find((n) => n.type === 'button' && n.text === '创建项目')!.props.disabled).toBe(true);
    for (const [label, value] of [
      ['作品名（可留空）', '作品'],
      ['作者名（可留空）', '作者'],
      ['版本（可留空）', '1.0'],
    ] as const) {
      const at = nodes.findIndex((n) => n.text === label);
      const input = nodes.slice(at + 1).find((n) => n.type === 'input')!;
      (input.props.onChange as (e: { target: { value: string } }) => void)({ target: { value } });
      nodes = draw();
    }
    expect(nodes.find((n) => n.type === 'button' && n.text === '创建项目')!.props.disabled).toBe(false);
  });

  it('口上完整模板切回空白项目后不再被隐藏选项锁住创建', () => {
    const { draw } = mount(KOJO_LANG_DOC_CHOICES);
    let nodes = draw();
    const full = nodes.find((n) => n.type === 'button' && n.text === '使用完整口上模板')!;
    (full.props.onClick as () => void)();
    nodes = draw();
    expect(nodes.find((n) => n.type === 'button' && n.text === '创建项目')!.props.disabled).toBe(true);
    (controlFor(nodes, '新建什么').props.onChange as (e: { target: { value: string } }) => void)({
      target: { value: 'blank' },
    });
    nodes = draw();
    expect(nodes.some((n) => n.text === '生成核心面空壳')).toBe(false);
    expect(nodes.find((n) => n.type === 'button' && n.text === '创建项目')!.props.disabled).toBe(false);
  });

  it('空作品名 / 作者 / 版本 / 角色可建普通 ERB 文件夹，目录名确定且只有一枚正文', async () => {
    const ws = workspaceDeps();
    const created = vi.fn();
    const { draw } = mount([], {
      workspaces: ws.workspaces,
      project: { current: () => null } as unknown as ProjectService,
      created,
    }, 'blank');
    const nodes = draw();
    expect(nodes.some((n) => n.text === NEW_PROJECT_NAME_FALLBACK)).toBe(true);
    const button = nodes.find((n) => n.type === 'button' && n.text === '创建项目')!;
    expect(button.props.disabled).toBe(false);
    (button.props.onClick as () => void)();
    await vi.waitFor(() => expect(created).toHaveBeenCalledOnce());
    expect(ws.create.mock.calls[0]![0]).toEqual({ name: NEW_PROJECT_NAME_FALLBACK, meta: {} });
    const artifact = ws.createArtifact.mock.calls[0]![1];
    expect(artifact.dirName).toBe(NEW_PROJECT_NAME_FALLBACK);
    expect(Object.keys(artifact.files)).toEqual([`正文${kojoLangDocExtension('native')}`]);
    expect(artifact.files[`正文${kojoLangDocExtension('native')}`]).toBe('');
  });

  it('口上项目作品名 / 作者 / 版本可空；默认草稿为原生且明确关闭核心面 / README', async () => {
    const ws = workspaceDeps();
    const drafts: KojoScaffoldDraft[] = [];
    const scaffold = withKojoLangDocs((draft: KojoScaffoldDraft) => {
      drafts.push(draft);
      return { dirName: 'safe', files: { [`正文${kojoLangDocExtension(draft.langDoc ?? DEFAULT_KOJO_LANG_DOC)}`]: '' } };
    }, KOJO_LANG_DOC_CHOICES);
    const created = vi.fn();
    const { draw } = mount(KOJO_LANG_DOC_CHOICES, { workspaces: ws.workspaces, scaffold, created });
    let nodes = draw();
    (controlFor(nodes, '目标角色').props.onChange as (e: { target: { value: string } }) => void)({
      target: { value: '1' },
    });
    nodes = draw();
    const button = nodes.find((n) => n.type === 'button' && n.text === '创建项目')!;
    expect(button.props.disabled).toBe(false);
    (button.props.onClick as () => void)();
    await vi.waitFor(() => expect(created).toHaveBeenCalledOnce());
    expect(drafts).toHaveLength(1);
    expect(drafts[0]).toMatchObject({
      workName: '',
      authorName: '',
      version: '',
      license: 'none',
      langDoc: 'native',
      includeCoreFaces: false,
      includeReadme: false,
    });
  });
});
