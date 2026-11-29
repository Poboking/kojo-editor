import { describe, expect, it } from 'vitest';
import type { EditorCommandContribution } from '@kojo/plugin-api';
import {
  buildCommandRegistry,
  buildKeybindingIndex,
  chordKey,
  chordEquals,
  chordFromEvent,
  commandEnabled,
  filterCommands,
  formatKeybinding,
  parseKeybinding,
  type CommandEntry,
  type KeyChord,
} from '../src/ui/commands';
import { rankFiles } from '../src/ui/palette-search';
import { NEW_FILE_COMMAND, OPEN_FILE_COMMAND } from '../src/ui/untitled-document';

/** 判据住在 palette-search（`Ctrl+P` 文件模式的真身）；测试要的是「只含路径」那条投影 */
const filterFileCandidates = (
  paths: readonly string[],
  q: string,
  cap?: number,
): string[] => rankFiles(paths, q, cap === undefined ? {} : { cap }).map((h) => h.path);

/**
 * 命令体系纯逻辑单测（2026-10-12 审阅补测批）。
 *
 * 覆盖 P2 引入的契约面：keybinding 解析/匹配（壳层快捷键与命令面板共用同一真源）、
 * 注册表合并（**同 id 槽贡献覆盖壳层默认**）、when 求值异常不炸交互、快速打开的
 * 「文件名命中优先于目录命中」（含 Windows `\` 路径——此处曾漏判）。
 */

const chord = (partial: Partial<KeyChord>): KeyChord => ({
  ctrl: false,
  shift: false,
  alt: false,
  meta: false,
  key: '',
  ...partial,
});

function keyEvent(e: Partial<KeyboardEvent>): KeyboardEvent {
  return {
    key: '',
    ctrlKey: false,
    shiftKey: false,
    altKey: false,
    metaKey: false,
    ...e,
  } as KeyboardEvent;
}

describe('keybinding 解析', () => {
  it('修饰键顺序无关，主键取最后一个非修饰段', () => {
    expect(parseKeybinding('ctrl+shift+p')).toEqual(chord({ ctrl: true, shift: true, key: 'p' }));
    expect(parseKeybinding('shift+ctrl+p')).toEqual(parseKeybinding('ctrl+shift+p'));
    expect(parseKeybinding('f1')).toEqual(chord({ key: 'f1' }));
    expect(parseKeybinding('ctrl+alt+b')).toEqual(chord({ ctrl: true, alt: true, key: 'b' }));
  });

  it('大小写与空白容忍（作者手写与契约常量混用时不该炸）', () => {
    expect(parseKeybinding(' Ctrl + N ')).toEqual(chord({ ctrl: true, key: 'n' }));
  });

  it('别名：control/meta/cmd/super 归一', () => {
    expect(parseKeybinding('control+n')).toEqual(parseKeybinding('ctrl+n'));
    expect(parseKeybinding('cmd+n')).toEqual(chord({ meta: true, key: 'n' }));
    expect(parseKeybinding('super+n')).toEqual(parseKeybinding('cmd+n'));
  });

  it('非法输入 → null（空串 / 只有修饰键）', () => {
    expect(parseKeybinding('')).toBeNull();
    expect(parseKeybinding('   ')).toBeNull();
    expect(parseKeybinding('ctrl')).toBeNull();
  });
});

describe('键盘事件 → chord', () => {
  it('修饰键本身按下不产 chord（否则 Ctrl 一按就命中 Ctrl+X 类命令）', () => {
    expect(chordFromEvent(keyEvent({ key: 'Control', ctrlKey: true }))).toBeNull();
    expect(chordFromEvent(keyEvent({ key: 'Shift', shiftKey: true }))).toBeNull();
    expect(chordFromEvent(keyEvent({ key: 'Meta', metaKey: true }))).toBeNull();
  });

  it('大写字母（Shift 组合）经小写归一后与声明式 keybinding 相等', () => {
    const ev = keyEvent({ key: 'P', ctrlKey: true, shiftKey: true });
    expect(chordEquals(chordFromEvent(ev)!, chord({ ctrl: true, shift: true, key: 'p' }))).toBe(true);
  });

  it('多按一个修饰键即不相等（不误触）', () => {
    const ev = keyEvent({ key: 'b', ctrlKey: true, altKey: false });
    expect(chordEquals(chordFromEvent(ev)!, chord({ ctrl: true, alt: true, key: 'b' }))).toBe(false);
  });
});

describe('keybinding 展示', () => {
  it('修饰键顺序固定为 Ctrl+Shift+Alt+Meta，单字符主键大写', () => {
    expect(formatKeybinding('shift+ctrl+p')).toBe('Ctrl+Shift+P');
    expect(formatKeybinding('f1')).toBe('F1');
  });

  it('与 parseKeybinding 互补：无法解析时原样回显（面板不至于空白）', () => {
    expect(formatKeybinding('ctrl')).toBe('ctrl');
  });
});

describe('命令注册表合并', () => {
  const shell = [
    { id: 'layout.toggleSidebar', title: '切换主侧栏', keybinding: 'ctrl+b', run: () => undefined },
    { id: 'workbench.commandPalette', title: '命令面板', keybinding: 'ctrl+shift+p', run: () => undefined },
  ];

  it('壳层命令归入「布局」类目，槽贡献带自身 category', () => {
    const slot: EditorCommandContribution[] = [
      { id: 'kojo.newKojoFile', title: '新建口上文件', category: '文件', run: () => undefined },
    ];
    const reg = buildCommandRegistry(shell, slot);
    expect(reg).toHaveLength(3);
    expect(reg.find((c) => c.id === 'layout.toggleSidebar')?.category).toBe('布局');
    expect(reg.find((c) => c.id === 'kojo.newKojoFile')?.category).toBe('文件');
  });

  it('同 id 时槽贡献覆盖壳层默认（插件可替换宿主命令）', () => {
    let ran = '';
    const slot: EditorCommandContribution[] = [
      { id: 'layout.toggleSidebar', title: '插件版切换', run: () => { ran = 'slot'; } },
    ];
    const reg = buildCommandRegistry(shell, slot);
    const entry = reg.find((c) => c.id === 'layout.toggleSidebar');
    expect(reg).toHaveLength(2);
    expect(entry?.title).toBe('插件版切换');
    // 覆盖后壳层原 keybinding 不再保留（键位归属随实现一起移交）
    expect(entry?.keybinding).toBeUndefined();
    entry?.run({ project: null });
    expect(ran).toBe('slot');
  });

  it('壳层命令不接收 ctx（run 形参缺省）——包装后调用不抛', () => {
    const reg = buildCommandRegistry(shell, []);
    expect(() => reg[0]!.run({ project: null })).not.toThrow();
  });

  it('第三参（内核动作）并入注册表，与槽贡献同构；缺省空数组 ⇒ 旧两参调用零变化（additive）', () => {
    expect(buildCommandRegistry(shell, [])).toHaveLength(shell.length);
    const reg = buildCommandRegistry(shell, [], [
      { id: 'editor.builtin.foldAll', title: '全部折叠', category: '折叠', run: () => undefined },
    ]);
    expect(reg).toHaveLength(shell.length + 1);
    const entry = reg.find((c) => c.id === 'editor.builtin.foldAll');
    expect(entry?.category).toBe('折叠');
    expect(entry?.title).toBe('全部折叠');
  });

  it('优先级：槽贡献 > 内核动作 > 壳层（同 id 后者覆盖前者）', () => {
    const override = buildCommandRegistry(
      [{ id: 'x', title: '壳层版', run: () => undefined }],
      [{ id: 'x', title: '插件版', run: () => undefined }],
      [{ id: 'x', title: '内核版', run: () => undefined }],
    );
    expect(override).toHaveLength(1);
    expect(override[0]!.title).toBe('插件版');
  });
});

it('两项新建命令按集中式产品优先级排序，普通文件恒在口上文件前', () => {
  const create: CommandEntry[] = [
    { id: 'kojo.newKojoFile', title: '新建口上文件', category: '文件', run: () => undefined },
    { id: 'workbench.newFile', title: '新建文件', category: '文件', run: () => undefined },
    { id: 'file.other', title: '新建其他', category: '文件', run: () => undefined },
  ];
  expect(filterCommands(create, '新建').map((c) => c.id)).toEqual([
    'workbench.newFile',
    'kojo.newKojoFile',
    'file.other',
  ]);
  expect(filterCommands([...create].reverse(), '').map((c) => c.id)).toEqual([
    'workbench.newFile',
    'kojo.newKojoFile',
    'file.other',
  ]);
  expect(filterCommands(create, '新建文件').map((c) => c.id)).toEqual(['workbench.newFile']);
  expect(filterCommands(create, '新建口上文件').map((c) => c.id)).toEqual(['kojo.newKojoFile']);
});

it('未登记产品优先级的命令仍按 category + title 码点稳定排序', () => {
  const rest: CommandEntry[] = [
    { id: 'z', title: '甲', category: '布局', run: () => undefined },
    { id: 'y', title: '乙', category: '布局', run: () => undefined },
    { id: 'x', title: '丙', run: () => undefined },
  ];
  expect(filterCommands(rest, '').map((c) => c.id)).toEqual(['x', 'y', 'z']);
});

describe('通用文件命令：Ctrl+N / Ctrl+O 唯一归属', () => {
  it('无项目时均 enabled；键位索引分别命中新建与打开', () => {
    const registry = buildCommandRegistry([
      { id: NEW_FILE_COMMAND, title: '新建文件', keybinding: 'ctrl+n', run: () => undefined },
      { id: OPEN_FILE_COMMAND, title: '打开文件…', keybinding: 'ctrl+o', run: () => undefined },
    ], [{ id: 'kojo.newKojoFile', title: '新建口上文件', run: () => undefined }]);
    expect(commandEnabled(registry.find((c) => c.id === NEW_FILE_COMMAND)!, { project: null })).toBe(true);
    expect(commandEnabled(registry.find((c) => c.id === OPEN_FILE_COMMAND)!, { project: null })).toBe(true);
    expect(registry.find((c) => c.id === 'kojo.newKojoFile')?.keybinding).toBeUndefined();
    const index = buildKeybindingIndex(registry);
    expect(index.get(chordKey(chord({ ctrl: true, key: 'n' })))?.id).toBe(NEW_FILE_COMMAND);
    expect(index.get(chordKey(chord({ ctrl: true, key: 'o' })))?.id).toBe(OPEN_FILE_COMMAND);
  });
});

describe('when 求值', () => {
  const entry = (when?: CommandEntry['when']): CommandEntry => ({
    id: 'x',
    title: 'x',
    ...(when ? { when } : {}),
    run: () => undefined,
  });

  it('无 when → 恒可用；when=false → 不可用', () => {
    expect(commandEnabled(entry(), { project: null })).toBe(true);
    expect(commandEnabled(entry(() => false), { project: null })).toBe(false);
  });

  it('when 抛错 → 视为不可用（不炸面板渲染）', () => {
    const boom = entry(() => {
      throw new Error('boom');
    });
    expect(commandEnabled(boom, { project: null })).toBe(false);
  });
});

describe('命令面板过滤', () => {
  const commands: CommandEntry[] = [
    { id: 'kojo.newKojoFile', title: '新建口上文件', category: '文件', run: () => undefined },
    { id: 'layout.reset', title: '重置布局', category: '布局', run: () => undefined },
    { id: 'sugar.lift', title: '升糖建议', run: () => undefined },
  ];

  it('空查询返回全部，按 category 分组（无类目排最前）', () => {
    const out = filterCommands(commands, '');
    expect(out).toHaveLength(3);
    // 无类目项（'' 字典序恒最小）排最前；两个带类目项的相对次序交给 locale 排序
    expect(out[0]!.id).toBe('sugar.lift');
    expect(new Set(out.slice(1).map((c) => c.id))).toEqual(new Set(['layout.reset', 'kojo.newKojoFile']));
  });

  it('大小写不敏感，且 id 也参与匹配（作者记得命令名而非标题时仍可搜到）', () => {
    expect(filterCommands(commands, 'NEWKOJO').map((c) => c.id)).toEqual(['kojo.newKojoFile']);
    expect(filterCommands(commands, '布局').map((c) => c.id)).toEqual(['layout.reset']);
  });

  it('无匹配 → 空数组（面板据此显示空态）', () => {
    expect(filterCommands(commands, '不存在的命令')).toEqual([]);
  });
});

describe('快速打开候选过滤', () => {
  const paths = [
    'D:\\Game\\eratw\\ERB\\口上\\M_KOJO_K1_日常.kojo',
    'D:\\Game\\eratw\\ERB\\口上\\M_KOJO_K12_日常.kojo',
    'D:\\Game\\eratw\\ERB\\别的目录\\日常补丁.ERB',
  ];

  it('文件名命中优先于仅目录命中（Windows `\\` 路径下同样成立）', () => {
    const out = filterFileCandidates(paths, '日常补丁');
    // 只有第三个文件的**文件名**命中「日常补丁」
    expect(out[0]).toBe(paths[2]);
  });

  it('同一查询下文件名命中整体排在目录命中之前', () => {
    const out = filterFileCandidates(paths, '口上');
    // 「口上」只是前两个文件的**目录**段命中 → 仍应全部返回，且不丢项
    expect(out).toHaveLength(2);
  });

  it('空查询返回前 cap 条（面板初始态不铺满百万行）', () => {
    expect(filterFileCandidates(paths, '', 2)).toHaveLength(2);
    expect(filterFileCandidates([], '', 2)).toEqual([]);
  });

  it('大小写不敏感（查询小写、路径含大写仍命中）', () => {
    expect(filterFileCandidates(paths, 'm_kojo_k12_日常')).toEqual([paths[1]]);
  });
});
/**
 * 键位索引（2026-10-27 前端性能批）：`buildKeybindingIndex` 与壳层原来那条
 * 「每条命令现 parse 一遍」的循环**逐字等价**——这条钉子钉的就是"等价"本身，
 * 免得下次有人图省事把某条边界（多和弦 / 同键多条 / 非法键位）改出分歧。
 */
describe('buildKeybindingIndex：与逐条比对同语义，只是提前算好', () => {
  const entry = (id: string, keybinding?: string): CommandEntry => ({
    id,
    title: id,
    ...(keybinding !== undefined ? { keybinding } : {}),
    run: () => undefined,
  });

  /** 旧实现的投影：命中第一条即返回（与 ShellLayout 的 keydown 同一条规矩） */
  const legacyFirstHit = (registry: readonly CommandEntry[], chord: KeyChord): CommandEntry | null => {
    for (const cmd of registry) {
      if (!cmd.keybinding || cmd.keybinding.includes(' ')) continue;
      const parsed = parseKeybinding(cmd.keybinding);
      if (parsed && chordEquals(parsed, chord)) return cmd;
    }
    return null;
  };

  const chords: KeyChord[] = [
    { ctrl: true, shift: false, alt: false, meta: false, key: 'b' },
    { ctrl: true, shift: true, alt: false, meta: false, key: 'p' },
    { ctrl: false, shift: false, alt: true, meta: false, key: 'arrowleft' },
    { ctrl: false, shift: false, alt: false, meta: false, key: 'x' },
    { ctrl: true, shift: false, alt: false, meta: false, key: 'k' },
  ];

  it('同一张注册表上，索引查表与逐条比对给出同一条命令', () => {
    const registry: CommandEntry[] = [
      entry('a', 'ctrl+b'),
      entry('b', 'Ctrl+Shift+P'), // 大小写不敏感
      entry('c', 'ctrl+k ctrl+x'), // 多和弦：不进索引，两侧都不命中
      entry('d'), // 无键位
      entry('e', 'shift+alt+arrowleft'),
      entry('f', 'ctrl+'), // 非法：解析为 null
    ];
    const index = buildKeybindingIndex(registry);
    for (const chord of chords) {
      expect(index.get(chordKey(chord))?.id ?? null, chordKey(chord)).toBe(legacyFirstHit(registry, chord)?.id ?? null);
    }
  });

  it('同键多条只留注册表顺序第一条（原实现命中即 return，不看 enabled）', () => {
    const registry: CommandEntry[] = [entry('first', 'ctrl+b'), entry('second', 'ctrl+b')];
    const index = buildKeybindingIndex(registry);
    expect(index.get(chordKey({ ctrl: true, shift: false, alt: false, meta: false, key: 'b' }))?.id).toBe('first');
  });

  it('多和弦（带空格）一条都不进索引——它们仍走壳层上方那条特例分支', () => {
    const index = buildKeybindingIndex([entry('chord', 'ctrl+k ctrl+x'), entry('solo', 'ctrl+j')]);
    expect([...index.keys()]).toEqual(['c:j']);
  });

  it('注册表为空 ⇒ 空索引（击键路径上不炸）', () => {
    expect(buildKeybindingIndex([]).size).toBe(0);
  });
});
