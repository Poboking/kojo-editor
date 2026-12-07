import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import type { CommandEntry } from '../src/ui/commands';
import {
  GLOBAL_KEY_GATE_PRIORITY,
  KEY_SEQUENCE_TIMEOUT_MS,
  advanceKeySequence,
  buildKeySequenceTree,
  isEditableKeyTarget,
  resolveGlobalKeyGate,
  shouldRunGlobalCommand,
  type GlobalCommandDecision,
} from '../src/ui/shell-keys';

/**
 * 全局快捷键闸门（2026-10-19 语言 P0 批）。
 *
 * 守的是两条实机缺陷：
 * ① 树内改名 / 过滤输入框出现时按 Ctrl+W / Ctrl+B：标签被关、侧栏被折，输入框 blur
 *    触发 onCancel，**一次改名静默作废**；
 * ② 无项目时 Ctrl+N 仍弹新建向导，而命令面板里同一条命令是灰的——键盘与面板两套口径。
 *    ERB 编辑器优先批后：Ctrl+N 唯一归通用 Untitled 新建，口上向导只留显式命令。
 *
 * 测试环境是 node（无 jsdom）：元素替身按仓库既有做法（drag-drop.test.ts 的 fakeEl）
 * 给最小结构面，判定逻辑走 `nodeType` / `tagName` / `closest`，与真实 DOM 同一套判据。
 */

/** 最小元素替身：nodeType 1 + tagName + closest（只认本模块用到的两个选择器族） */
function fakeElement(spec: {
  readonly tagName: string;
  readonly contenteditable?: string | null;
  readonly inMonaco?: boolean;
}): EventTarget {
  const ce = spec.contenteditable ?? null;
  const el = {
    nodeType: 1,
    tagName: spec.tagName,
    closest(selector: string): unknown {
      if (selector.includes('.monaco-editor')) return spec.inMonaco === true ? el : null;
      if (selector.includes('contenteditable')) {
        return ce === '' || ce === 'true' ? el : null;
      }
      return null;
    },
  };
  return el as unknown as EventTarget;
}

describe('isEditableKeyTarget：输入面判定', () => {
  it('input / textarea / select 都算「正在输入」', () => {
    expect(isEditableKeyTarget(fakeElement({ tagName: 'INPUT' }))).toBe(true);
    expect(isEditableKeyTarget(fakeElement({ tagName: 'textarea' }))).toBe(true);
    expect(isEditableKeyTarget(fakeElement({ tagName: 'SELECT' }))).toBe(true);
  });

  it('contenteditable：空串与 "true" 算；"false" 与未设置不算', () => {
    expect(isEditableKeyTarget(fakeElement({ tagName: 'DIV', contenteditable: '' }))).toBe(true);
    expect(isEditableKeyTarget(fakeElement({ tagName: 'DIV', contenteditable: 'true' }))).toBe(true);
    expect(isEditableKeyTarget(fakeElement({ tagName: 'DIV', contenteditable: 'false' }))).toBe(false);
    expect(isEditableKeyTarget(fakeElement({ tagName: 'DIV' }))).toBe(false);
  });

  it('普通元素（body）与 null / 非元素一律 false', () => {
    expect(isEditableKeyTarget(fakeElement({ tagName: 'BODY' }))).toBe(false);
    expect(isEditableKeyTarget(null)).toBe(false);
    // 文本节点（nodeType 3）/ Document（9）/ 空对象：都不是 Element
    expect(isEditableKeyTarget({ nodeType: 3, tagName: '#text' } as unknown as EventTarget)).toBe(false);
    expect(isEditableKeyTarget({ nodeType: 9, tagName: '#document' } as unknown as EventTarget)).toBe(false);
    expect(isEditableKeyTarget({} as unknown as EventTarget)).toBe(false);
  });

  it('`.monaco-editor` 内的隐藏 textarea 不算：编辑器内 Ctrl+W / Ctrl+B 继续走宿主分发', () => {
    expect(
      isEditableKeyTarget(fakeElement({ tagName: 'TEXTAREA', inMonaco: true })),
    ).toBe(false);
  });

  it('Monaco 覆盖优先于输入面判据：可编辑子节点也在放行之列（VSCode 行为）', () => {
    expect(
      isEditableKeyTarget(
        fakeElement({ tagName: 'DIV', contenteditable: 'true', inMonaco: true }),
      ),
    ).toBe(false);
  });
});

/** 分发决策真值表：四类早退各一条 + 全通过一条 */
const DECISIONS: Array<[string, GlobalCommandDecision, boolean]> = [
  [
    '全通过（普通焦点 + 命令启用）⇒ 执行',
    { defaultPrevented: false, composing: false, editableTarget: false, enabled: true },
    true,
  ],
  [
    '早退①：内层已 preventDefault ⇒ 让位',
    { defaultPrevented: true, composing: false, editableTarget: false, enabled: true },
    false,
  ],
  [
    '早退②：输入法合成期 ⇒ 让位',
    { defaultPrevented: false, composing: true, editableTarget: false, enabled: true },
    false,
  ],
  [
    '早退③：事件目标正在输入 ⇒ 让位',
    { defaultPrevented: false, composing: false, editableTarget: true, enabled: true },
    false,
  ],
  [
    '早退④：命令禁用（when 不满足）⇒ 不吞键、不执行',
    { defaultPrevented: false, composing: false, editableTarget: false, enabled: false },
    false,
  ],
];

describe('shouldRunGlobalCommand：分发决策真值表', () => {
  it.each(DECISIONS)('%s', (_label, decision, expected) => {
    expect(shouldRunGlobalCommand(decision)).toBe(expected);
  });

  it('任一早退层命中即短路——即使命令是启用的（输入框里 Ctrl+W/Ctrl+B 不许落到布局）', () => {
    const blockers: readonly GlobalCommandDecision[] = [
      { defaultPrevented: true, composing: false, editableTarget: false, enabled: true },
      { defaultPrevented: false, composing: true, editableTarget: false, enabled: true },
      { defaultPrevented: false, composing: false, editableTarget: true, enabled: true },
    ];
    expect(blockers).toHaveLength(GLOBAL_KEY_GATE_PRIORITY.length);
    for (const decision of blockers) {
      expect(shouldRunGlobalCommand(decision)).toBe(false);
    }
  });
});

describe('resolveGlobalKeyGate：三层早退的顺序单源', () => {
  it('优先级钉死 defaultPrevented > composing > editableTarget', () => {
    expect([...GLOBAL_KEY_GATE_PRIORITY]).toEqual([
      'defaultPrevented',
      'composing',
      'editableTarget',
    ]);
  });

  it('同时命中多层只报最靠前的一层；全不命中返回 null', () => {
    expect(
      resolveGlobalKeyGate({ defaultPrevented: true, composing: true, editableTarget: true }),
    ).toBe('defaultPrevented');
    expect(
      resolveGlobalKeyGate({ defaultPrevented: false, composing: true, editableTarget: true }),
    ).toBe('composing');
    expect(
      resolveGlobalKeyGate({ defaultPrevented: false, composing: false, editableTarget: true }),
    ).toBe('editableTarget');
    expect(
      resolveGlobalKeyGate({ defaultPrevented: false, composing: false, editableTarget: false }),
    ).toBeNull();
  });
});

describe('显式回归钉：Monaco 内 Ctrl+W / Ctrl+B 仍放行', () => {
  it('隐藏 textarea 在 `.monaco-editor` 内 ⇒ editableTarget=false ⇒ 决策为 run', () => {
    const monacoTextarea = fakeElement({ tagName: 'TEXTAREA', inMonaco: true });
    expect(
      shouldRunGlobalCommand({
        defaultPrevented: false,
        composing: false,
        editableTarget: isEditableKeyTarget(monacoTextarea),
        enabled: true,
      }),
    ).toBe(true);
  });

  it('反例：树内改名框（普通 input）⇒ 决策为不 run（缺陷①的病灶）', () => {
    const renameInput = fakeElement({ tagName: 'INPUT' });
    expect(
      shouldRunGlobalCommand({
        defaultPrevented: false,
        composing: false,
        editableTarget: isEditableKeyTarget(renameInput),
        enabled: true,
      }),
    ).toBe(false);
  });
});

describe('可重绑多和弦：实际按键序列', () => {
  const entry = (id: string, keybinding: string): CommandEntry => ({
    id,
    title: id,
    keybinding,
    run: () => undefined,
  });
  const tree = buildKeySequenceTree([
    entry('layout.toggleZen', 'ctrl+k z'),
    entry('workbench.openProjectFolder', 'ctrl+k ctrl+o'),
  ]);
  const key = (value: string, init: Partial<KeyboardEvent> = {}): KeyboardEvent => ({
    key: value,
    ctrlKey: false,
    shiftKey: false,
    altKey: false,
    metaKey: false,
    repeat: false,
    ...init,
  } as KeyboardEvent);

  it('Ctrl+K Ctrl+O 命中打开文件夹，Ctrl+K Z 仍命中写作模式', () => {
    const prefix = advanceKeySequence(tree, null, key('k', { ctrlKey: true }), 100);
    expect(prefix.command).toBeNull();
    expect(prefix.pending).not.toBeNull();
    const open = advanceKeySequence(tree, prefix.pending, key('o', { ctrlKey: true }), 200);
    expect(open.command?.id).toBe('workbench.openProjectFolder');
    expect(open.pending).toBeNull();

    const zenPrefix = advanceKeySequence(tree, null, key('k', { ctrlKey: true }), 300);
    expect(advanceKeySequence(tree, zenPrefix.pending, key('z'), 400).command?.id).toBe('layout.toggleZen');
  });

  it('修饰键完全相等；多 Shift/Alt/Meta 不误触', () => {
    const prefix = advanceKeySequence(tree, null, key('k', { ctrlKey: true }), 100);
    for (const extra of [{ shiftKey: true }, { altKey: true }, { metaKey: true }, { ctrlKey: false }]) {
      expect(advanceKeySequence(tree, prefix.pending, key('o', { ctrlKey: true, ...extra }), 200).command).toBeNull();
    }
  });

  it('重复 keydown 不触发命令、不把前缀窗口续期，也不回落到单键分发', () => {
    const prefix = advanceKeySequence(tree, null, key('k', { ctrlKey: true }), 100);
    const repeatedTerminal = advanceKeySequence(tree, prefix.pending, key('o', { ctrlKey: true, repeat: true }), 200);
    expect(repeatedTerminal.command).toBeNull();
    expect(repeatedTerminal.consumed).toBe(true);
    expect(repeatedTerminal.pending).toBeNull();
    expect(advanceKeySequence(tree, prefix.pending, key('k', { ctrlKey: true, repeat: true }), 200).consumed).toBe(true);
    expect(advanceKeySequence(tree, prefix.pending, key('o', { ctrlKey: true }), 100 + KEY_SEQUENCE_TIMEOUT_MS).command).toBeNull();

    const completed = advanceKeySequence(tree, prefix.pending, key('o', { ctrlKey: true }), 200);
    const afterCompletion = advanceKeySequence(tree, completed.pending, key('o', { ctrlKey: true, repeat: true }), 250);
    expect(afterCompletion.command).toBeNull();
    expect(afterCompletion.consumed).toBe(true);
  });

  it('Ctrl 松开再按不打断和弦；无关字符打断且不吞键', () => {
    const prefix = advanceKeySequence(tree, null, key('k', { ctrlKey: true }), 100);
    const control = advanceKeySequence(tree, prefix.pending, key('Control', { ctrlKey: true }), 150);
    expect(control.pending).not.toBeNull();
    expect(advanceKeySequence(tree, control.pending, key('o', { ctrlKey: true }), 200).command?.id)
      .toBe('workbench.openProjectFolder');
    const interrupted = advanceKeySequence(tree, prefix.pending, key('x'), 200);
    expect(interrupted.command).toBeNull();
    expect(interrupted.pending).toBeNull();
  });

  it('改键后按新序列分发，旧序列失效；解绑后两段都不命中', () => {
    const rebound = buildKeySequenceTree([entry('workbench.openProjectFolder', 'ctrl+k ctrl+p')]);
    const prefix = advanceKeySequence(rebound, null, key('k', { ctrlKey: true }), 100);
    expect(advanceKeySequence(rebound, prefix.pending, key('p', { ctrlKey: true }), 200).command?.id)
      .toBe('workbench.openProjectFolder');
    expect(advanceKeySequence(rebound, prefix.pending, key('o', { ctrlKey: true }), 200).command).toBeNull();
    expect(buildKeySequenceTree([]).children.size).toBe(0);
  });
});

/**
 * 接线静态守门：纯函数对了还不够，壳层「接没接上」是最后会悄悄丢的一处
 * （node 环境不能渲染 ShellLayout，照 workspace-symbols.test.ts / ps10 的做法读源码钉）。
 */
describe('通用文件命令接线（静态守门）', () => {
  const app = readFileSync(new URL('../src/ui/App.tsx', import.meta.url), 'utf8');
  // kojo1 退场（2026-12-05）：糖插件 ui-sugar-editor 整包删除，新建口上文件命令由
  // 新增的 ui-kojo-new-file 插件承接（只产 .kojo）；守卫重指到存活源，断言形态不变。
  const plugin = readFileSync(new URL('../../plugins/ui-kojo-new-file/src/new-file-plugin.ts', import.meta.url), 'utf8');
  const welcome = readFileSync(new URL('../src/ui/WelcomeView.tsx', import.meta.url), 'utf8');
  const projectView = readFileSync(new URL('../src/ui/ProjectView.tsx', import.meta.url), 'utf8');

  it('Ctrl+N/O 由 App 通用命令注册，无项目也可用；欢迎页有同一对快捷键兜底', () => {
    expect(app).toContain("id: NEW_FILE_COMMAND, title: '新建文件', category: '文件', keybinding: effectiveStartupKeybindingOf(NEW_FILE_COMMAND)");
    expect(app).toContain("id: OPEN_FILE_COMMAND, title: '打开文件…', category: '文件', keybinding: effectiveStartupKeybindingOf(OPEN_FILE_COMMAND)");
    expect(app).toContain("if (event.defaultPrevented || phase !== 'welcome' || kernel !== null || event.isComposing) return;");
    // AESTHETICS-1 批次 1（接线改名，不是判据放水）：欢迎页从「整块顶掉编辑器区的
    // Start Page」改成「组内虚拟标签 `kojo://welcome` 的正文」——`showStartPage`
    // 这个中间量随旧形态一起没了，判据改钉新接线的两件事实：
    expect(app).toContain('welcomePane={welcomeView}');
    expect(app).toContain('const hasOpenDocuments = editorGroups.groups.some((group) =>');
    expect(app).not.toContain('startPage={showStartPage ? welcomeView : undefined}');
    expect(app).toContain('kernel && workbenchMode ? (');
    expect(welcome).toContain('<span className="welcome-action-title">新建文件</span>');
    expect(welcome).toContain('<span className="welcome-action-title">打开文件…</span>');
    expect(welcome).toContain('{newFileKeybinding ? <kbd className="hint">{newFileKeybinding}</kbd> : null}');
    expect(welcome).toContain('{openFileKeybinding ? <kbd className="hint">{openFileKeybinding}</kbd> : null}');
    expect(welcome).not.toContain('>Ctrl+N<');
    expect(welcome).not.toContain('>Ctrl+O<');
  });

  it('通用文件命令 memo 跟改键版本刷新：欢迎页、空态与命令面板不再显示旧键', () => {
    expect(app).toContain('], [newUntitledFile, openChosenFile, keybindingsVersion]);');
    expect(app).toContain('newFileKeybinding={startupShortcutLabels.newFile}');
    expect(app).toContain('openFileKeybinding={startupShortcutLabels.openFile}');
    expect(projectView).toContain('return binding === undefined ? null : formatKeybinding(binding);');
    // 空态水印（AESTHETICS-1 批次 1）：键位仍旧从 labels 来，源码里不许再抄死字面量
    expect(projectView).toContain('<span>新建文件</span>');
    expect(projectView).toContain('<kbd>{fileShortcutLabels.newFile}</kbd>');
    expect(projectView).toContain('<kbd>{fileShortcutLabels.openFile}</kbd>');
    expect(projectView).not.toContain('>Ctrl+N<');
    expect(projectView).not.toContain('>Ctrl+O<');
  });

  it('空根最近文件先按父目录开普通会话，不让 .kojo/.kojo2 项目路由以无项目拦下', () => {
    const start = app.indexOf('const openRecentFile = useCallback(');
    const end = app.indexOf('\n  /**', start);
    const block = app.slice(start, end);
    expect(block).toMatch(
      /if \(rootDir === ''\) \{\s*open\(\);\s*return;\s*\}\s*routeOpenPath\(path, rootDir, open\);/,
    );
    expect(block).toContain("if (rootDir === '') {\n            await openFileByParentFolder(path);\n            return;\n          }");
  });

  it('独立文件入口显式记空根，不继承切根 microtask 前的旧项目根', () => {
    expect(app).toContain('(path: string, rootDir: string = rootDirRef.current ?? \'\')');
    expect(app).toContain("recordRecentFile(picked, '')");
    expect(app).toContain("recordRecentFile(path, '')");
    expect(app).toContain("recordRecentFile(path, root)");
    expect(app).toContain("recordRecentFile(p, root !== null && isPathUnder(root, p) ? root : '')");
  });

  it('单文件父目录的脏确认续跑保持 folderOnly，不升级成游戏项目', () => {
    const parent = app.slice(
      app.indexOf('const openFileByParentFolder = useCallback('),
      app.indexOf('\n  /**', app.indexOf('const openFileByParentFolder = useCallback(')),
    );
    expect(parent).toContain('{ pendingOpenFile: path, folderOnly: true }');
    const start = app.indexOf('const decideProjectSwitch = useCallback(');
    const end = app.indexOf('\n  /* ---------', start);
    const block = app.slice(start, end);
    expect(block).toContain('pending.openAsFolder && pending.folderOnly');
    expect(block).toContain('await openFolderSession({ dir: pending.dir, name: basename(pending.dir) }, opts);');
    expect(block).not.toMatch(/^\s*if \(pending\.openAsFolder\) await openFolderAndTryProject/m);
  });

  it('口上新建命令不再占用 Ctrl+N（保留命令面板入口）', () => {
    const start = plugin.indexOf('id: WellKnownCommands.NewKojoFile');
    expect(start).toBeGreaterThan(-1);
    const end = plugin.indexOf('\n      });', start);
    const command = plugin.slice(start, end);
    expect(command).toContain("title: '新建口上文件'");
    expect(command).not.toContain("keybinding: 'ctrl+n'");
  });

  it('Untitled model 使用 in-memory URI 与 ERB 语言，真实文件仍走 Uri.file', () => {
    const instance = readFileSync(new URL('../src/ui/editor-model-pool-instance.ts', import.meta.url), 'utf8');
    expect(instance).toContain('const languageId = languageIdForModel(path, text);');
    expect(instance).not.toContain('ERB_LANGUAGE_ID');
    expect(instance).toContain("? monaco.Uri.parse(untitledUriString(path))");
    expect(instance).toContain(': monaco.Uri.file(path)');
  });
});

describe('ShellLayout 接线（静态守门）', () => {
  const src = readFileSync(new URL('../src/ui/ShellLayout.tsx', import.meta.url), 'utf8');

  it('keydown 最前面走 resolveGlobalKeyGate 单源，且早于任何按键消费（含 Ctrl+K 和弦记录）', () => {
    const gateAt = src.indexOf('resolveGlobalKeyGate(keyEvidence)');
    expect(gateAt).toBeGreaterThan(-1);
    expect(src).toContain('editableTarget: isEditableKeyTarget(e.target)');
    expect(gateAt).toBeLessThan(src.indexOf("const k = e.key.toLowerCase()"));
  });

  it('两条和弦从注册表接线，完整命中才消费且过启用态闸', () => {
    expect(src).toContain("effectiveKeybindingOf('workbench.openProjectFolder')");
    expect(src).toContain("effectiveKeybindingOf('layout.toggleZen')");
    expect(src).toContain('buildKeySequenceTree(registry)');
    expect(src).toContain('advanceKeySequence(keySequenceTreeRef.current, pending, e, Date.now())');
    const sequenceAt = src.indexOf('if (sequence.command !== null)');
    const preventAt = src.indexOf('e.preventDefault()', sequenceAt);
    const runAt = src.indexOf('void cmd.run(commandCtxRef.current)', sequenceAt);
    expect(sequenceAt).toBeGreaterThan(-1);
    expect(preventAt).toBeGreaterThan(sequenceAt);
    expect(runAt).toBeGreaterThan(preventAt);
  });

  it('自动重复在序列层显式消费，壳层立即返回，不再落入单键注册表', () => {
    const consumedAt = src.indexOf('if (sequence.consumed)');
    const commandAt = src.indexOf('if (sequence.command !== null)', consumedAt);
    const singleAt = src.indexOf('const cmd = keybindingIndexRef.current.get', commandAt);
    expect(consumedAt).toBeGreaterThan(-1);
    expect(src.slice(consumedAt, commandAt)).toMatch(/return;/);
    expect(singleAt).toBeGreaterThan(commandAt);
  });

  it('工具条先放通用新建文件，并隐藏被工作流闸过滤掉的插件命令', () => {
    expect(src).toContain("import { NEW_FILE_COMMAND } from './untitled-document'");
    expect(src).toContain("command: NEW_FILE_COMMAND");
    expect(src).toContain('...toolbarItems.filter((item) => commandIds.has(item.command))');
    expect(src).toContain('{visibleToolbarItems.map((t) => {');
    expect(src).not.toContain('{toolbarItems.map((t) => {');
  });

  it('注册表按真实会话根收敛口上高级命令；游戏项目与显式 opt-in 才放行', () => {
    expect(src).toContain('const workflowRootKey = commandCtx.project?.rootDir ?? sessionRoot ?? null;');
    expect(src).toContain('projectWorkflowEnabledFor(workflowRootKey, commandCtx.project !== null, workflow)');
    expect(src).toContain('filterProjectWorkflowCommands(');
    expect(src).toContain('[shellCommands, slotCommands, editorActionCommands, workflowEnabled]');
  });

  it('注册表分发在 cmd.run 前过启用态闸（commandEnabled + shouldRunGlobalCommand）', () => {
    // 取最后一处：workbench API 里也有一句 `void cmd.run(commandCtxRef.current)`，
    // 注册表分发那处是文件末尾的全局 keydown 处理器
    const runAt = src.lastIndexOf('void cmd.run(commandCtxRef.current)');
    const enabledAt = src.lastIndexOf('commandEnabled(cmd, commandCtxRef.current)');
    const decisionAt = src.lastIndexOf('shouldRunGlobalCommand({');
    expect(runAt).toBeGreaterThan(-1);
    expect(enabledAt).toBeGreaterThan(-1);
    expect(decisionAt).toBeGreaterThan(-1);
    expect(enabledAt).toBeLessThan(runAt);
    expect(decisionAt).toBeLessThan(runAt);
  });
});
