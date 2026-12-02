/**
 * 工作区覆盖（per-project 设置覆盖，EDW-P7）单测。
 *
 * 钉的是用户 2026-12-01 拍板的硬口径，一条一条对应：
 * ① **本机存储**、按规范化项目根隔离、**不写项目目录**（本模块压根没有写盘面）；
 * ② 存储是带 `schemaVersion` 的**通用键值覆盖表**，不是固定字段；
 * ③ 优先级「内置缺省 < 全局 < 项目覆盖」，没覆盖就继承；
 * ④ **取消覆盖 = 删记录**（不是把当前全局值抄进项目层，否则继承能力被冻结）；
 * ⑤ 三个合并点（`editor-display-prefs` / `layout-pref` / `indentation-pref`）真的按生效值给选项；
 * ⑥ 回归四场景：切换项目 / 关闭重开项目 / 改全局设置 / 清除项目覆盖。
 *
 * 单测环境是 `node`（无 window），用假 localStorage 驱动（照 `layout-pref.test.ts` 先例）。
 */

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  MIGRATIONS,
  OVERRIDABLE_SETTINGS,
  OVERRIDABLE_BY_KEY,
  WORKSPACE_OVERRIDES_KEY,
  WORKSPACE_OVERRIDES_SCHEMA_VERSION,
  WORKSPACE_PROJECTS_LIMIT,
  activeWorkspaceRoot,
  clearWorkspaceOverride,
  clearWorkspaceProject,
  isOverrideKey,
  overriddenKeysFor,
  overrideProblemText,
  readWorkspaceOverridesFile,
  resolveWorkspaceOverride,
  setActiveWorkspaceRoot,
  setWorkspaceOverride,
  subscribeWorkspaceOverrides,
  workspaceOverrideFor,
  workspaceOverridesFor,
  workspaceOverridesVersion,
} from '../src/ui/workspace-overrides';
import { loadEffectiveLayoutPref, loadLayoutPref, saveWordWrapPref } from '../src/ui/layout-pref';
import {
  EDITOR_DISPLAY_PREF_DEFAULT,
  editorDisplayOptionPatch,
  loadEffectiveDisplayPrefs,
  loadEditorDisplayPrefs,
  minimapEnabledFor,
  saveEditorDisplayPrefs,
} from '../src/ui/editor-display-prefs';
import { INDENT_DEFAULT, indentOptions, indentPrefFor, projectIndentChoice, setIndentPref } from '../src/ui/indentation-pref';
import { layoutPrefPatch } from '../src/ui/editor-options';

const PROJECT_A = 'D:\\Game\\eraTW-test';
const PROJECT_B = 'D:\\Game\\eraNAS-test';

function fakeStorage(): Storage {
  const map = new Map<string, string>();
  return {
    getItem: (k: string) => (map.has(k) ? map.get(k)! : null),
    setItem: (k: string, v: string) => void map.set(k, String(v)),
    removeItem: (k: string) => void map.delete(k),
    clear: () => map.clear(),
    key: () => null,
    get length() {
      return map.size;
    },
  } as unknown as Storage;
}

let storage: Storage;

beforeEach(() => {
  storage = fakeStorage();
  vi.stubGlobal('window', { localStorage: storage });
  // 本模块的活动根是模块级状态：每个用例从"没开项目"起步，免得上一条用例拖进来
  setActiveWorkspaceRoot(null);
  storage.clear();
});

afterEach(() => {
  setActiveWorkspaceRoot(null);
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

describe('存储结构 · 可扩展的键值覆盖表（口径 ②）', () => {
  it('落盘形状 = { schemaVersion, projects: { <规范化根>: { schemaVersion, updatedAt, overrides } } }', () => {
    setActiveWorkspaceRoot(PROJECT_A);
    expect(setWorkspaceOverride('editor.lineHeight', 1.7)).toEqual({ ok: true });
    const raw = storage.getItem(WORKSPACE_OVERRIDES_KEY);
    expect(raw).not.toBeNull();
    const parsed = JSON.parse(raw!);
    expect(parsed.schemaVersion).toBe(WORKSPACE_OVERRIDES_SCHEMA_VERSION);
    const roots = Object.keys(parsed.projects);
    expect(roots).toHaveLength(1);
    const doc = parsed.projects[roots[0]!];
    expect(doc.schemaVersion).toBe(WORKSPACE_OVERRIDES_SCHEMA_VERSION);
    expect(typeof doc.updatedAt).toBe('string');
    // **通用键值表**：不是六个固定字段，键就是设置键名
    expect(doc.overrides).toEqual({ 'editor.lineHeight': 1.7 });
  });

  it('名单是唯一真源：五个键，覆盖六项意图（缩进合成为一枚键）', () => {
    expect(OVERRIDABLE_SETTINGS.map((s) => s.key)).toEqual([
      'editor.indentation',
      'editor.renderWhitespace',
      'editor.wordWrap',
      'editor.minimap',
      'editor.lineHeight',
    ]);
    expect(Object.keys(OVERRIDABLE_BY_KEY)).toHaveLength(5);
    expect(isOverrideKey('editor.lineHeight')).toBe(true);
    expect(isOverrideKey('editor.fontFamily')).toBe(false);
  });

  it('加一项只需登记 + 校验器：存储结构不动（这里用名单长度与键表自证）', () => {
    for (const setting of OVERRIDABLE_SETTINGS) {
      expect(typeof setting.label).toBe('string');
      expect(typeof setting.validate).toBe('function');
    }
    expect(MIGRATIONS).toEqual({});
  });
});

describe('值校验 · 认不出的拒写并给原因（不静默降级）', () => {
  beforeEach(() => setActiveWorkspaceRoot(PROJECT_A));

  it('行高域 1–7.99，超域 / 非数拒写', () => {
    expect(setWorkspaceOverride('editor.lineHeight', 1.7)).toEqual({ ok: true });
    expect(setWorkspaceOverride('editor.lineHeight', 0.5)).toEqual({ ok: false, problem: 'invalid-value' });
    expect(setWorkspaceOverride('editor.lineHeight', 99)).toEqual({ ok: false, problem: 'invalid-value' });
    expect(setWorkspaceOverride('editor.lineHeight', 'tall')).toEqual({ ok: false, problem: 'invalid-value' });
    // 两位小数归一（与设置页三档同一把尺）
    expect(setWorkspaceOverride('editor.lineHeight', 1.666)).toEqual({ ok: true });
    expect(workspaceOverrideFor('editor.lineHeight')).toBe(1.67);
  });

  it('枚举键只收登记值；游客键（不在名单）拒写', () => {
    expect(setWorkspaceOverride('editor.wordWrap', 'on')).toEqual({ ok: true });
    expect(setWorkspaceOverride('editor.wordWrap', 'maybe')).toEqual({ ok: false, problem: 'invalid-value' });
    expect(setWorkspaceOverride('editor.minimap', 'off')).toEqual({ ok: true });
    expect(setWorkspaceOverride('editor.minimap', true)).toEqual({ ok: false, problem: 'invalid-value' });
    expect(setWorkspaceOverride('editor.fontFamily', 'Consolas')).toEqual({ ok: false, problem: 'unknown-key' });
  });

  it('缩进收 Tab / 2 / 4 / 8（数字形态归一成档位字符串）', () => {
    expect(setWorkspaceOverride('editor.indentation', 4)).toEqual({ ok: true });
    expect(workspaceOverrideFor('editor.indentation')).toBe('4');
    expect(setWorkspaceOverride('editor.indentation', 3)).toEqual({ ok: false, problem: 'invalid-value' });
  });

  it('没有活动项目 ⇒ 明确拒绝，不凭空造一份配置', () => {
    setActiveWorkspaceRoot(null);
    expect(setWorkspaceOverride('editor.lineHeight', 1.5)).toEqual({ ok: false, problem: 'no-active-project' });
    expect(storage.getItem(WORKSPACE_OVERRIDES_KEY)).toBeNull();
  });
});

describe('项目身份 · 规范化路径（不用项目名，口径 ①）', () => {
  it('同一目录的不同写法落在同一条记录上（分隔符 / 大小写 / 尾斜杠）', () => {
    setActiveWorkspaceRoot(PROJECT_A);
    setWorkspaceOverride('editor.lineHeight', 1.7);
    const roots = Object.keys(JSON.parse(storage.getItem(WORKSPACE_OVERRIDES_KEY)!).projects);
    expect(roots).toHaveLength(1);
    // 换一种写法读同一项目 ⇒ 读得到
    expect(workspaceOverrideFor('editor.lineHeight', 'D:/Game/eraTW-test/')).toBe(1.7);
    // 同名不同路径（eraNAS）⇒ 读不到
    expect(workspaceOverrideFor('editor.lineHeight', PROJECT_B)).toBeUndefined();
  });

  it('项目搬家 = 新身份（明确接受的行为，不是 bug）', () => {
    setActiveWorkspaceRoot(PROJECT_A);
    setWorkspaceOverride('editor.minimap', 'off');
    expect(workspaceOverrideFor('editor.minimap', 'D:\\Game\\eraTW-moved')).toBeUndefined();
  });
});

describe('继承与优先级（口径 ③）', () => {
  it('没有覆盖 ⇒ 生效值 = 全局值（同一个引用也要能过）', () => {
    setActiveWorkspaceRoot(PROJECT_A);
    expect(resolveWorkspaceOverride('editor.lineHeight', 1.5)).toBe(1.5);
    expect(loadEffectiveLayoutPref()).toEqual(loadLayoutPref());
  });

  it('有覆盖 ⇒ 项目覆盖压过全局', () => {
    setActiveWorkspaceRoot(PROJECT_A);
    saveWordWrapPref('off');
    setWorkspaceOverride('editor.wordWrap', 'on');
    expect(loadEffectiveLayoutPref().wordWrap).toBe('on');
    // 设置页那份"全局"读数不受影响（本层不篡改全局）
    expect(loadLayoutPref().wordWrap).toBe('off');
  });

  it('显示偏好三项逐项合并，未覆盖的键仍继承全局', () => {
    setActiveWorkspaceRoot(PROJECT_A);
    saveEditorDisplayPrefs({ lineHeight: 1.35, renderWhitespace: 'trailing', minimap: 'follow' });
    setWorkspaceOverride('editor.lineHeight', 1.7);
    const effective = loadEffectiveDisplayPrefs();
    expect(effective.lineHeight).toBe(1.7);
    expect(effective.renderWhitespace).toBe('trailing');
    expect(effective.minimap).toBe('follow');
  });

  it('缩进三层：按文件存的档位 > 项目覆盖 > 内置缺省 Tab', () => {
    setActiveWorkspaceRoot(PROJECT_A);
    expect(projectIndentChoice()).toBeNull();
    expect(indentPrefFor('D:\\Game\\eraTW-test\\a.erb')).toBe(INDENT_DEFAULT);
    setWorkspaceOverride('editor.indentation', '2');
    expect(indentOptions(indentPrefFor('D:\\Game\\eraTW-test\\a.erb'))).toEqual({ insertSpaces: true, tabSize: 2 });
    setIndentPref('D:\\Game\\eraTW-test\\b.erb', 8);
    expect(indentPrefFor('D:\\Game\\eraTW-test\\b.erb')).toBe(8);
    expect(indentPrefFor('D:\\Game\\eraTW-test\\a.erb')).toBe(2);
  });
});

describe('取消覆盖 = 删记录（口径 ④，本轮回归重点）', () => {
  const root = PROJECT_A;

  it('清除后记录真的没了；此后全局再改，项目跟着变（继承没被冻结）', () => {
    setActiveWorkspaceRoot(root);
    saveWordWrapPref('off');
    setWorkspaceOverride('editor.wordWrap', 'tier');
    expect(loadEffectiveLayoutPref().wordWrap).toBe('tier');

    expect(clearWorkspaceOverride('editor.wordWrap')).toEqual({ ok: true });
    expect(workspaceOverrideFor('editor.wordWrap')).toBeUndefined();
    expect(overriddenKeysFor()).toEqual([]);
    // 关键判据：不是"抄了一份 off 进来"，而是回到跟随 ⇒ 全局改成 on 也跟得上
    saveWordWrapPref('on');
    expect(loadEffectiveLayoutPref().wordWrap).toBe('on');
  });

  it('删空的项目整份移除，不留空壳', () => {
    setActiveWorkspaceRoot(root);
    setWorkspaceOverride('editor.lineHeight', 1.7);
    clearWorkspaceOverride('editor.lineHeight');
    expect(storage.getItem(WORKSPACE_OVERRIDES_KEY)).toBeNull();
    expect(readWorkspaceOverridesFile()).toEqual({ file: { schemaVersion: 1, projects: {} } });
  });

  it('幂等：没覆盖过的键 / 没配置过的项目，清除不报错也不落盘', () => {
    setActiveWorkspaceRoot(root);
    expect(clearWorkspaceOverride('editor.minimap')).toEqual({ ok: true });
    expect(storage.getItem(WORKSPACE_OVERRIDES_KEY)).toBeNull();
    expect(clearWorkspaceProject()).toEqual({ ok: true });
    expect(clearWorkspaceOverride('editor.nope')).toEqual({ ok: false, problem: 'unknown-key' });
  });

  it('clearWorkspaceProject 一次清掉本项目全部覆盖，别的项目一份不动', () => {
    setActiveWorkspaceRoot(root);
    setWorkspaceOverride('editor.lineHeight', 1.7);
    setWorkspaceOverride('editor.minimap', 'off');
    setWorkspaceOverride('editor.wordWrap', 'on', PROJECT_B);
    expect(clearWorkspaceProject(root)).toEqual({ ok: true });
    expect(overriddenKeysFor(root)).toEqual([]);
    expect(overriddenKeysFor(PROJECT_B)).toEqual(['editor.wordWrap']);
  });
});

describe('落到 Monaco 选项（口径 ⑤：合并点真的生效，不只是模型自嗨）', () => {
  it('折行：项目覆盖压过全局，且 `tier` 档仍走体量档表', () => {
    setActiveWorkspaceRoot(PROJECT_A);
    saveWordWrapPref('off');
    expect(layoutPrefPatch(10, loadEffectiveLayoutPref()).wordWrap).toBe('off');
    setWorkspaceOverride('editor.wordWrap', 'on');
    expect(layoutPrefPatch(10, loadEffectiveLayoutPref()).wordWrap).toBe('on');
    // 覆盖成 tier ⇒ 回到档位表（10 行 = small 档 ⇒ 'on'）
    setWorkspaceOverride('editor.wordWrap', 'tier');
    expect(layoutPrefPatch(10, loadEffectiveLayoutPref()).wordWrap).toBe('on');
  });

  it('行高 / 空白符 / 缩略图：三条都进 `editorDisplayOptionPatch`', () => {
    setActiveWorkspaceRoot(PROJECT_A);
    setWorkspaceOverride('editor.lineHeight', 1.7);
    setWorkspaceOverride('editor.renderWhitespace', 'all');
    setWorkspaceOverride('editor.minimap', 'off');
    const patch = editorDisplayOptionPatch(10, loadEffectiveDisplayPrefs());
    expect(patch.lineHeight).toBe(1.7);
    expect(patch.renderWhitespace).toBe('all');
    expect(patch.minimap).toEqual({ enabled: false, renderCharacters: false, maxColumn: 72 });
  });

  it('缩略图「跟随」档：项目覆盖不改内容判据（预览投影仍然不画）', () => {
    setActiveWorkspaceRoot(PROJECT_A);
    setWorkspaceOverride('editor.minimap', 'follow');
    expect(minimapEnabledFor(10, loadEffectiveDisplayPrefs().minimap, {})).toBe(true);
    expect(minimapEnabledFor(10, loadEffectiveDisplayPrefs().minimap, { preview: true })).toBe(false);
  });
});

describe('回归四场景（用户点名的验证面）', () => {
  it('① 切换项目：各项目只看自己的覆盖，换过去当场回全局 / 换回来覆盖还在', () => {
    setActiveWorkspaceRoot(PROJECT_A);
    setWorkspaceOverride('editor.lineHeight', 1.7);
    expect(loadEffectiveDisplayPrefs().lineHeight).toBe(1.7);

    setActiveWorkspaceRoot(PROJECT_B);
    expect(loadEffectiveDisplayPrefs().lineHeight).toBe(loadEditorDisplayPrefs().lineHeight);

    setActiveWorkspaceRoot(PROJECT_A);
    expect(loadEffectiveDisplayPrefs().lineHeight).toBe(1.7);
  });

  it('② 关闭 / 重开项目：关闭回全局，重开恢复覆盖（同一台机器、同一路径）', () => {
    setActiveWorkspaceRoot(PROJECT_A);
    setWorkspaceOverride('editor.minimap', 'on');
    setActiveWorkspaceRoot(null);
    expect(activeWorkspaceRoot()).toBeNull();
    expect(loadEffectiveDisplayPrefs().minimap).toBe(EDITOR_DISPLAY_PREF_DEFAULT.minimap);
    setActiveWorkspaceRoot(PROJECT_A);
    expect(loadLiveMinimap()).toBe('on');
  });

  it('③ 改全局设置：项目覆盖的项目不动，未覆盖的项目跟着变', () => {
    saveEditorDisplayPrefs({ renderWhitespace: 'none' });
    setActiveWorkspaceRoot(PROJECT_A);
    setWorkspaceOverride('editor.renderWhitespace', 'all');
    setActiveWorkspaceRoot(PROJECT_B);

    saveEditorDisplayPrefs({ renderWhitespace: 'trailing' });
    expect(loadEffectiveDisplayPrefs().renderWhitespace).toBe('trailing'); // B：跟随全局
    setActiveWorkspaceRoot(PROJECT_A);
    expect(loadEffectiveDisplayPrefs().renderWhitespace).toBe('all'); // A：覆盖仍生效
  });

  it('④ 清除项目覆盖：当场回落到全局值（不是回落到内置缺省）', () => {
    saveEditorDisplayPrefs({ lineHeight: 1.35 });
    setActiveWorkspaceRoot(PROJECT_A);
    setWorkspaceOverride('editor.lineHeight', 1.7);
    expect(loadEffectiveDisplayPrefs().lineHeight).toBe(1.7);
    clearWorkspaceOverride('editor.lineHeight');
    expect(loadEffectiveDisplayPrefs().lineHeight).toBe(1.35);
    expect(loadEffectiveDisplayPrefs().lineHeight).not.toBe(EDITOR_DISPLAY_PREF_DEFAULT.lineHeight);
  });
});

/** 小工具：读一次"此刻生效的缩略图档"（`loadEffectiveDisplayPrefs` 的直读面） */
function loadLiveMinimap(): string {
  return loadEffectiveDisplayPrefs().minimap;
}

describe('订阅与活动根', () => {
  it('换活动根 / 写覆盖 / 清覆盖都会 bump 并通知（编辑器靠它重发选项）', () => {
    const seen: number[] = [];
    const off = subscribeWorkspaceOverrides(() => seen.push(workspaceOverridesVersion()));
    const v0 = workspaceOverridesVersion();

    setActiveWorkspaceRoot(PROJECT_A);
    expect(workspaceOverridesVersion()).toBeGreaterThan(v0);
    setActiveWorkspaceRoot(PROJECT_A); // 同根重复设置：不 bump
    const v1 = workspaceOverridesVersion();
    expect(v1).toBe(seen[seen.length - 1]);

    setWorkspaceOverride('editor.lineHeight', 1.7);
    clearWorkspaceOverride('editor.lineHeight');
    expect(seen).toHaveLength(3);
    off();
    setActiveWorkspaceRoot(null);
    expect(seen).toHaveLength(3); // 退订后不再收
  });
});

describe('坏数据与版本（不静默、也不崩）', () => {
  it('整份 JSON 坏 ⇒ corrupt，读侧按空表，写侧拒写（不覆盖坏数据）', () => {
    storage.setItem(WORKSPACE_OVERRIDES_KEY, '{not json');
    expect(readWorkspaceOverridesFile()).toEqual({ problem: 'corrupt' });
    setActiveWorkspaceRoot(PROJECT_A);
    expect(workspaceOverridesFor()).toEqual({});
    expect(setWorkspaceOverride('editor.lineHeight', 1.7)).toEqual({ ok: false, problem: 'corrupt' });
    expect(storage.getItem(WORKSPACE_OVERRIDES_KEY)).toBe('{not json');
  });

  it('盘上版本高于本程序 ⇒ future-version，整份只读（不把新数据打回旧格式）', () => {
    storage.setItem(
      WORKSPACE_OVERRIDES_KEY,
      JSON.stringify({ schemaVersion: 99, projects: { x: { schemaVersion: 99, overrides: { 'editor.lineHeight': 2 } } } }),
    );
    expect(readWorkspaceOverridesFile()).toEqual({ problem: 'future-version' });
    setActiveWorkspaceRoot(PROJECT_A);
    expect(setWorkspaceOverride('editor.lineHeight', 1.7)).toEqual({ ok: false, problem: 'future-version' });
  });

  it('坏键 / 坏值逐条丢掉，好键照留；坏项目单丢不拖垮整份', () => {
    const rootKey = Object.keys(
      JSON.parse(
        JSON.stringify({
          a: 1,
        }),
      ),
    )[0];
    expect(rootKey).toBe('a');
    setActiveWorkspaceRoot(PROJECT_A);
    setWorkspaceOverride('editor.lineHeight', 1.7);
    const stored = JSON.parse(storage.getItem(WORKSPACE_OVERRIDES_KEY)!);
    const roots = Object.keys(stored.projects);
    stored.projects[roots[0]!].overrides['editor.wordWrap'] = 'nonsense';
    stored.projects[roots[0]!].overrides['editor.fontFamily'] = 'Consolas';
    stored.projects['not-a-project'] = 'garbage';
    storage.setItem(WORKSPACE_OVERRIDES_KEY, JSON.stringify(stored));

    const state = readWorkspaceOverridesFile();
    expect('file' in state).toBe(true);
    if (!('file' in state)) return;
    expect(Object.keys(state.file.projects)).toHaveLength(1);
    expect(state.file.projects[roots[0]!]!.overrides).toEqual({ 'editor.lineHeight': 1.7 });
  });

  it('没有 localStorage ⇒ storage-unavailable（隐私模式不炸，只拒写）', () => {
    vi.stubGlobal('window', {});
    expect(readWorkspaceOverridesFile()).toEqual({ problem: 'storage-unavailable' });
    expect(setWorkspaceOverride('editor.lineHeight', 1.7, PROJECT_A)).toEqual({
      ok: false,
      problem: 'storage-unavailable',
    });
  });

  it('每个问题码都有一句人话（设置页原样上屏）', () => {
    for (const problem of [
      'future-version',
      'corrupt',
      'no-active-project',
      'unknown-key',
      'invalid-value',
      'storage-unavailable',
    ] as const) {
      expect(overrideProblemText(problem).length).toBeGreaterThan(0);
    }
  });
});

describe('有界增长：项目数封顶（长年使用不会无限膨胀）', () => {
  it(`超过 ${WORKSPACE_PROJECTS_LIMIT} 个项目按 updatedAt 逐最旧`, () => {
    vi.useFakeTimers();
    const total = WORKSPACE_PROJECTS_LIMIT + 3;
    for (let i = 0; i < total; i++) {
      // 每条错开 1 秒，updatedAt 才有先后可言
      vi.setSystemTime(new Date(Date.UTC(2026, 0, 1, 0, 0, i)));
      setActiveWorkspaceRoot(`D:\\Game\\p${String(i).padStart(3, '0')}`);
      setWorkspaceOverride('editor.lineHeight', 1.5);
    }
    const state = readWorkspaceOverridesFile();
    if (!('file' in state)) throw new Error('应当读到一份有效文件');
    const roots = Object.keys(state.file.projects);
    expect(roots).toHaveLength(WORKSPACE_PROJECTS_LIMIT);
    // 最旧的三条被裁掉，最新的还在
    expect(workspaceOverridesFor('D:\\Game\\p000')).toEqual({});
    expect(workspaceOverridesFor(`D:\\Game\\p${String(total - 1).padStart(3, '0')}`)).toEqual({
      'editor.lineHeight': 1.5,
    });
  });
});
