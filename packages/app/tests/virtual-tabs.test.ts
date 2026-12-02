/**
 * 虚拟标签契约 + 欢迎页组态纯函数（L1 批次 0，B4/B5/B6）。
 *
 * 本批只交付纯模块与测试，**不接线** App / ProjectView（批次 1 才接）。
 * 覆盖：冻结表单例与能力位、大小写/trim 匹配、未知路径回 null、
 * ensureWelcomeTab 的追加/激活/幂等/去重/不可变、resetGroupsToWelcome 的单组收敛。
 */
import { describe, expect, it } from 'vitest';
import {
  VIRTUAL_TABS,
  WELCOME_TAB_PATH,
  virtualTabOf,
  isVirtualTab,
} from '../src/ui/virtual-tabs';
import { ensureWelcomeTab, resetGroupsToWelcome } from '../src/ui/welcome-tab';
import {
  initialEditorGroups,
  openInActiveGroup,
  splitActiveRight,
  type EditorGroupsState,
} from '../src/ui/editor-groups';

describe('virtual-tabs：冻结表与路径判定', () => {
  it('WELCOME_TAB_PATH 是固定的 kojo://welcome', () => {
    expect(WELCOME_TAB_PATH).toBe('kojo://welcome');
  });

  it('VIRTUAL_TABS 恰有一枚欢迎标签，能力位与 §4.1 契约逐字一致', () => {
    expect(VIRTUAL_TABS).toHaveLength(1);
    const tab = VIRTUAL_TABS[0]!;
    expect(tab.path).toBe('kojo://welcome');
    expect(tab.title).toBe('欢迎');
    expect(tab.icon).toBe('home');
    expect(tab.closable).toBe(true);
    expect(tab.pinnable).toBe(false);
    expect(tab.draggable).toBe(false);
    expect(tab.persist).toBe(false);
  });

  it('表与描述符都被 Object.freeze（消费方不得改写能力位）', () => {
    expect(Object.isFrozen(VIRTUAL_TABS)).toBe(true);
    expect(Object.isFrozen(VIRTUAL_TABS[0])).toBe(true);
  });

  it('virtualTabOf 命中时返回表内同一枚描述符引用', () => {
    expect(virtualTabOf('kojo://welcome')).toBe(VIRTUAL_TABS[0]);
  });

  it('路径匹配大小写不敏感且容忍首尾空白（scheme/host/path 整体小写比较）', () => {
    expect(virtualTabOf('KOJO://WELCOME')).toBe(VIRTUAL_TABS[0]);
    expect(virtualTabOf('Kojo://Welcome')).toBe(VIRTUAL_TABS[0]);
    expect(virtualTabOf('  kojo://welcome  ')).toBe(VIRTUAL_TABS[0]);
  });

  it('未知路径（普通文件 / 空串 / 其它 scheme）一律回 null', () => {
    expect(virtualTabOf('a.ERB')).toBeNull();
    expect(virtualTabOf('C:\\game\\eraTW\\a.ERB')).toBeNull();
    expect(virtualTabOf('')).toBeNull();
    expect(virtualTabOf('kojo://other')).toBeNull();
  });

  it('isVirtualTab 是 virtualTabOf 的布尔便捷形', () => {
    expect(isVirtualTab('kojo://welcome')).toBe(true);
    expect(isVirtualTab('KOJO://WELCOME')).toBe(true);
    expect(isVirtualTab('a.ERB')).toBe(false);
  });
});

describe('ensureWelcomeTab：焦点组追加 / 激活 / 幂等', () => {
  it('空焦点组：追加到组尾并激活，activeGroupId 不变', () => {
    const state = initialEditorGroups();
    const next = ensureWelcomeTab(state);
    expect(next.groups).toHaveLength(1);
    expect(next.groups[0]!.tabs).toEqual([WELCOME_TAB_PATH]);
    expect(next.groups[0]!.active).toBe(WELCOME_TAB_PATH);
    expect(next.activeGroupId).toBe(state.activeGroupId);
  });

  it('幂等：已在焦点组且已激活时原样返回同一引用，不重复追加', () => {
    const once = ensureWelcomeTab(initialEditorGroups());
    const twice = ensureWelcomeTab(once);
    expect(twice).toBe(once);
    expect(once.groups[0]!.tabs).toHaveLength(1);
  });

  it('已有欢迎但未激活：只切激活，标签顺序与数量不变（不重复追加、不挪位）', () => {
    let state = initialEditorGroups();
    state = openInActiveGroup(state, WELCOME_TAB_PATH);
    state = openInActiveGroup(state, 'a.ERB'); // 新打开的 a.ERB 成为活动标签
    expect(state.groups[0]!.active).toBe('a.ERB');

    const next = ensureWelcomeTab(state);
    expect(next.groups[0]!.tabs).toEqual([WELCOME_TAB_PATH, 'a.ERB']);
    expect(next.groups[0]!.active).toBe(WELCOME_TAB_PATH);
  });

  it('欢迎已在焦点组且处于激活态：原样返回同一引用', () => {
    const state = openInActiveGroup(initialEditorGroups(), WELCOME_TAB_PATH);
    expect(state.groups[0]!.active).toBe(WELCOME_TAB_PATH);
    expect(ensureWelcomeTab(state)).toBe(state);
  });

  it('组内去重：异写路径（KOJO://WELCOME）已存在时不新增，激活存储中的原路径', () => {
    const state: EditorGroupsState = {
      groups: [{ id: 'g1', tabs: ['KOJO://WELCOME', 'a.ERB'], active: 'a.ERB' }],
      activeGroupId: 'g1',
      orientation: 'row',
    };
    const next = ensureWelcomeTab(state);
    expect(next.groups[0]!.tabs).toEqual(['KOJO://WELCOME', 'a.ERB']);
    expect(next.groups[0]!.active).toBe('KOJO://WELCOME');
  });

  it('不可变：不修改入参的 tabs 数组与 active', () => {
    const state = initialEditorGroups();
    const originalTabs = state.groups[0]!.tabs;
    ensureWelcomeTab(state);
    expect(state.groups[0]!.tabs).toBe(originalTabs);
    expect(state.groups[0]!.tabs).toEqual([]);
    expect(state.groups[0]!.active).toBeNull();
  });

  it('焦点组没有欢迎、非焦点组已有：只给焦点组追加，其它组原样不动', () => {
    const state: EditorGroupsState = {
      groups: [
        { id: 'g1', tabs: [WELCOME_TAB_PATH], active: WELCOME_TAB_PATH },
        { id: 'g2', tabs: ['a.ERB'], active: 'a.ERB' },
      ],
      activeGroupId: 'g2',
      orientation: 'row',
    };
    const next = ensureWelcomeTab(state);
    expect(next.activeGroupId).toBe('g2');
    expect(next.groups[1]!.tabs).toEqual(['a.ERB', WELCOME_TAB_PATH]);
    expect(next.groups[1]!.active).toBe(WELCOME_TAB_PATH);
    expect(next.groups[0]!.tabs).toEqual([WELCOME_TAB_PATH]);
  });
});

describe('resetGroupsToWelcome：关项目 / 重置收敛为单组欢迎', () => {
  it('多组多标签 → 单组、只留欢迎并激活，保留焦点组 id 与排列方向', () => {
    let state = initialEditorGroups();
    state = openInActiveGroup(state, 'a.ERB');
    state = splitActiveRight(state); // 新组携带 a.ERB，焦点跟到新组
    state = openInActiveGroup(state, 'b.ERB');
    state = { ...state, orientation: 'column' };

    const reset = resetGroupsToWelcome(state);
    expect(reset.groups).toHaveLength(1);
    expect(reset.groups[0]!.tabs).toEqual([WELCOME_TAB_PATH]);
    expect(reset.groups[0]!.active).toBe(WELCOME_TAB_PATH);
    expect(reset.activeGroupId).toBe(reset.groups[0]!.id);
    expect(reset.orientation).toBe('column');
  });

  it('初始空态 → 同样收敛为单组欢迎', () => {
    const reset = resetGroupsToWelcome(initialEditorGroups());
    expect(reset.groups).toHaveLength(1);
    expect(reset.groups[0]!.tabs).toEqual([WELCOME_TAB_PATH]);
    expect(reset.groups[0]!.active).toBe(WELCOME_TAB_PATH);
    expect(reset.activeGroupId).toBe(reset.groups[0]!.id);
  });

  it('不可变：reset 不修改入参的组数', () => {
    let state = initialEditorGroups();
    state = openInActiveGroup(state, 'a.ERB');
    state = splitActiveRight(state);
    const beforeGroups = state.groups.length;
    resetGroupsToWelcome(state);
    expect(state.groups).toHaveLength(beforeGroups);
  });
});
