// @vitest-environment happy-dom
/**
 * 文件树「展开位置随会话恢复」（EDW-WS-MODEL 第四格）的持久层单测。
 *
 * 钉四件事：① 树身份取根的顺序（项目根 → 附加根 → 工作区文件夹 → 空串）；
 * ② 盘上原文的坏形态一律回空表、绝不抛；③ 去重与截断；④ 读写在同一个键上往返。
 */
import { describe, expect, it, beforeEach } from 'vitest';
import {
  TREE_OPEN_MAX_DIRS,
  TREE_OPEN_STORE_PREFIX,
  loadTreeOpenDirs,
  parseTreeOpenDirs,
  saveTreeOpenDirs,
  treeOpenStoreKey,
  treeRootIdentityOf,
} from '../src/ui/FileTree';

beforeEach(() => {
  localStorage.clear();
});

describe('treeRootIdentityOf：树身份取根的顺序', () => {
  it('有项目根 ⇒ 项目根胜（附加根 / 工作区文件夹都不参与）', () => {
    expect(
      treeRootIdentityOf({ rootDir: 'C:\\Game\\eraTW' }, ['C:\\Extra'], [{ path: 'C:\\Work' }]),
    ).toBe('c:\\game\\eratw');
  });

  it('没有项目根 ⇒ 首个附加根', () => {
    expect(treeRootIdentityOf(null, ['C:\\Extra', 'C:\\Other'], [{ path: 'C:\\Work' }])).toBe('c:\\extra');
  });

  it('两者都没有 ⇒ 首个工作区文件夹（普通文件夹会话）', () => {
    expect(treeRootIdentityOf(undefined, [], [{ path: 'C:\\Work\\proj' }])).toBe('c:\\work\\proj');
  });

  it('什么都没有 ⇒ 空串（不存不读，绝不拿空串当键写盘）', () => {
    expect(treeRootIdentityOf(null, undefined, undefined)).toBe('');
    expect(treeRootIdentityOf(null, [''], [])).toBe('');
  });
});

describe('parseTreeOpenDirs：坏形态一律回空表', () => {
  it('null / 空串 / 坏 JSON / 非数组 → []', () => {
    expect(parseTreeOpenDirs(null)).toEqual([]);
    expect(parseTreeOpenDirs('')).toEqual([]);
    expect(parseTreeOpenDirs('{oops')).toEqual([]);
    expect(parseTreeOpenDirs('{"dirs":[]}')).toEqual([]);
  });

  it('丢弃非字符串与空串项，其余保序去重', () => {
    expect(parseTreeOpenDirs('["C:\\\\a","",3,null,"C:\\\\b","C:\\\\a"]')).toEqual(['C:\\a', 'C:\\b']);
  });

  it('超过上限截到 TREE_OPEN_MAX_DIRS', () => {
    const dirs = Array.from({ length: TREE_OPEN_MAX_DIRS + 20 }, (_, i) => `C:\\d${i}`);
    expect(parseTreeOpenDirs(JSON.stringify(dirs))).toHaveLength(TREE_OPEN_MAX_DIRS);
  });
});

describe('saveTreeOpenDirs / loadTreeOpenDirs：同键往返', () => {
  it('写完能逐条读回（键 = 前缀 + 树身份）', () => {
    saveTreeOpenDirs('c:\\game\\eratw', ['C:\\Game\\eraTW\\A', 'C:\\Game\\eraTW\\B']);
    expect(localStorage.getItem(treeOpenStoreKey('c:\\game\\eratw'))).toBe(
      '["C:\\\\Game\\\\eraTW\\\\A","C:\\\\Game\\\\eraTW\\\\B"]',
    );
    expect(loadTreeOpenDirs('c:\\game\\eratw')).toEqual(['C:\\Game\\eraTW\\A', 'C:\\Game\\eraTW\\B']);
    expect(treeOpenStoreKey('c:\\game\\eratw').startsWith(TREE_OPEN_STORE_PREFIX)).toBe(true);
  });

  it('没存过 ⇒ 空表（首次进任何一个根都不该炸）', () => {
    expect(loadTreeOpenDirs('c:/never/opened')).toEqual([]);
  });

  it('空身份不写盘也不读盘（不会造出一个 "kojo.treeOpen.v1:" 空键）', () => {
    saveTreeOpenDirs('', ['C:\\a']);
    expect(localStorage.getItem(treeOpenStoreKey(''))).toBeNull();
    expect(loadTreeOpenDirs('')).toEqual([]);
  });

  it('盘上是坏形状 ⇒ 空表而不是抛错', () => {
    localStorage.setItem(treeOpenStoreKey('c:/x'), 'not-json');
    expect(loadTreeOpenDirs('c:/x')).toEqual([]);
  });
});
