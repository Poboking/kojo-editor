/**
 * 「当前打开的文件落在哪一区」单测（2026-10-14 只读面去重批）。
 *
 * 这颗判定同时被两处消费：编辑器决定 Monaco 的 readOnly（`EditorPane.inWorkspace`）、
 * 底部状态栏决定胶囊染哪一档色。两处问的是同一个问题，判错的代价也不同：
 * - 把工作区文件认成口上区 ⇒ 作者自己的作品在屏上被标成只读（还多一颗可点的授权入口）；
 * - 把口上区 ERB 认成工作区 ⇒ 借阅件显示「可写」，而它其实一个字都写不进去——
 *   这正是"状态与事实打脸"的形状。
 * 所以每一态都配一条**反向自证**（翻输入必翻结果），防"恒真"式通过。
 */

import { describe, expect, it } from 'vitest';
import type { Kernel } from '@kojo/kernel';
import {
  fileWritableArea,
  fileWritableAreaOf,
  isInWorkspaceFile,
  WRITABLE_HINTS,
  writablePillTitle,
  writablePillTone,
} from '../src/ui/file-area';

const DEFAULT_ROOT = 'C:/Users/dev/AppData/Roaming/dev.kojo.editor/workspaces';
const EXTRA_ROOT = 'D:/作品';
const ROOTS = [DEFAULT_ROOT, EXTRA_ROOT];
/** 2026-10-27 收窄批：可写判定只认"默认根 + 作品目录"，自选根根身不在其中 */
const PROJECT_DIRS = [DEFAULT_ROOT, `${EXTRA_ROOT}/p1`];

/**
 * 只填 `workspaces.projectDirs()` 的最小 kernel 替身（口径同 workspace-roots.test.ts）。
 * `roots()` 仍然给着（可写判定已不读它）：这个替身要是还能被 `roots()` 糊过去，
 * 下面那条"自选根根身不算工作区"的自证就失去意义了。
 */
function kernelWithRoots(
  projectDirs: () => string[],
  roots: () => string[] = () => ROOTS,
): Pick<Kernel, 'workspaces'> {
  return { workspaces: { projectDirs, roots } as unknown as Kernel['workspaces'] };
}
const kernel = kernelWithRoots(() => PROJECT_DIRS);

describe('fileWritableAreaOf · 三区判定', () => {
  it('工作项目区：默认根与自选根里的**作品目录**都算（两个根各自的反向自证=游戏目录那条）', () => {
    expect(fileWritableAreaOf(`${DEFAULT_ROOT}/p1/我的口上.kojo`, PROJECT_DIRS)).toBe('workspace');
    expect(fileWritableAreaOf(`${EXTRA_ROOT}/p1/子目录/a.ERB`, PROJECT_DIRS)).toBe('workspace');
    // 反向自证：同一份文件名、换成游戏目录前缀 ⇒ 立刻不是工作区
    expect(fileWritableAreaOf('C:/Game/demo/ERB/口上関連/a.ERB', PROJECT_DIRS)).not.toBe('workspace');
  });

  it('口上区：工作区外的原生 ERB（.erb / .erm 都算）', () => {
    const erb = 'C:/Game/demo/ERB/a.ERB';
    expect(fileWritableAreaOf(erb, PROJECT_DIRS)).toBe('game-erb');
    expect(fileWritableAreaOf('C:/Game/demo/ERB/b.erm', PROJECT_DIRS)).toBe('game-erb');
    // 反向自证：同一目录里换个扩展名就不替区域作保
    expect(fileWritableAreaOf('C:/Game/demo/ERB/c.kojo', PROJECT_DIRS)).toBe('other');
  });

  it('other：没有打开的文件（空态不许替任何文件作保）', () => {
    expect(fileWritableAreaOf(null, PROJECT_DIRS)).toBe('other');
    // 反向自证：一有路径就落进某区，不再是 other
    expect(fileWritableAreaOf(`${DEFAULT_ROOT}/p1/a.kojo`, PROJECT_DIRS)).toBe('workspace');
  });

  it('没有可写目录（服务不可用 / 浏览器开发壳）⇒ 游戏目录 ERB 仍判成口上区', () => {
    expect(fileWritableAreaOf('C:/Game/demo/ERB/a.erb', [])).toBe('game-erb');
  });

  it('Windows 语义：大小写与 `/`、`\\` 混写仍认得同一个根（判错=作品被锁只读）', () => {
    const winRoots = ['C:\\Users\\dev\\AppData\\Roaming\\dev.kojo.editor\\workspaces'];
    expect(fileWritableAreaOf(`${DEFAULT_ROOT}/p1/a.ERB`, winRoots)).toBe('workspace');
    expect(fileWritableAreaOf('c:\\users\\dev\\appdata\\roaming\\dev.kojo.editor\\workspaces\\p1\\a.ERB', winRoots)).toBe(
      'workspace',
    );
    // 反向自证：同前缀的邻居目录不是工作区
    expect(fileWritableAreaOf(`${DEFAULT_ROOT}-备份/p1/a.ERB`, winRoots)).toBe('game-erb');
  });
});

describe('fileWritableArea / isInWorkspaceFile · 与 kernel 接线', () => {
  it('两处消费同一把尺子：inWorkspace 真值 ⟺ 区域为 workspace（双向都验）', () => {
    const ws = `${EXTRA_ROOT}/p1/a.ERB`;
    expect(isInWorkspaceFile(kernel, ws)).toBe(true);
    expect(fileWritableArea(kernel, ws)).toBe('workspace');
    const game = 'C:/Game/demo/ERB/a.ERB';
    expect(isInWorkspaceFile(kernel, game)).toBe(false);
    expect(fileWritableArea(kernel, game)).not.toBe('workspace');
  });

  it('自选根根身（可能正是游戏目录）不算工作区：可写判定读的是作品目录，不是 roots()', () => {
    // 同一个替身，roots() 里明明有 EXTRA_ROOT：判定必须装作没看见
    expect(fileWritableArea(kernel, `${EXTRA_ROOT}/散落的文件.ERB`)).toBe('game-erb');
    expect(isInWorkspaceFile(kernel, `${EXTRA_ROOT}/散落的文件.ERB`)).toBe(false);
    // 反向自证：作品目录里的同名文件照样是工作区
    expect(isInWorkspaceFile(kernel, `${EXTRA_ROOT}/p1/散落的文件.ERB`)).toBe(true);
  });

  it('projectDirs() 抛错（无平台数据目录）→ 不抛穿渲染路径，判成 other/game-erb', () => {
    const broken = kernelWithRoots(() => {
      throw new Error('Workspace service is unavailable');
    });
    expect(() => fileWritableArea(broken, 'C:/Game/demo/ERB/a.ERB')).not.toThrow();
    expect(fileWritableArea(broken, 'C:/Game/demo/ERB/a.ERB')).toBe('game-erb');
    expect(isInWorkspaceFile(broken, 'C:/Game/demo/ERB/a.ERB')).toBe(false);
  });

  it('服务只有 roots()（旧替身没实现 projectDirs）→ 一律判成无可写区，不炸', () => {
    const legacy = { workspaces: { roots: () => ROOTS } as unknown as Kernel['workspaces'] };
    expect(() => fileWritableArea(legacy, `${EXTRA_ROOT}/p1/a.ERB`)).not.toThrow();
    expect(fileWritableArea(legacy, `${EXTRA_ROOT}/p1/a.ERB`)).toBe('game-erb');
  });
});

describe('writablePillTone · 状态栏胶囊（有文件看文件、没文件看项目）', () => {
  it('工作项目区 → 绿胶囊「可写」，且**不被项目级授权状态误伤**（反向自证：项目未批准也照绿）', () => {
    expect(writablePillTone('workspace', { projectWritable: false, fileWritable: false })).toBe('ok');
    expect(writablePillTone('workspace', { projectWritable: true, fileWritable: null })).toBe('ok');
    // 反向自证：同一份可写态翻到口上区就翻档
    expect(writablePillTone('game-erb', { projectWritable: false, fileWritable: false })).toBe('ro');
  });

  it('★ 用户反馈回归：口上区文件写权限批准后（文件可写）→ 绿胶囊，不再卡在「只读」', () => {
    // 现场：点「只读」徽章 → 允许写入 → 文件已落在批准目录里、内核写闸放行，
    // 旧口径仍因区域是 game-erb 一路染只读 ⇒ 作者读作"允许写入没生效"。
    expect(writablePillTone('game-erb', { projectWritable: true, fileWritable: true })).toBe('ok');
    // 反向自证：同区域的另一份（目录覆盖不到）仍如实显示只读
    expect(writablePillTone('game-erb', { projectWritable: true, fileWritable: false })).toBe('ro');
  });

  it('口上区未获权限（文件不可写）→ 黄胶囊「只读」，两档项目态都跟', () => {
    expect(writablePillTone('game-erb', { projectWritable: false, fileWritable: false })).toBe('ro');
    expect(writablePillTone('game-erb', { projectWritable: true, fileWritable: false })).toBe('ro');
  });

  it('没有打开文件（fileWritable=null）→ 回落到既有的项目级口径，两向都跟', () => {
    expect(writablePillTone('other', { projectWritable: true, fileWritable: null })).toBe('ok');
    expect(writablePillTone('other', { projectWritable: false, fileWritable: null })).toBe('ro');
    // 反向自证：一旦有文件，项目级这一档就说了不算
    expect(writablePillTone('other', { projectWritable: true, fileWritable: false })).toBe('ro');
  });

  it('区域外的非 ERB 文件：按文件本身的可写态上色（不被项目级授权糊过去）', () => {
    expect(writablePillTone('other', { projectWritable: false, fileWritable: true })).toBe('ok');
    expect(writablePillTone('other', { projectWritable: false, fileWritable: false })).toBe('ro');
  });

  it('端到端三态：路径决定区域、文件可写态决定胶囊（各态都带一次翻输入的自证）', () => {
    const pillFor = (p: string | null, projectWritable: boolean, fileWritable: boolean | null): string =>
      writablePillTone(fileWritableArea(kernel, p), { projectWritable, fileWritable });
    expect(pillFor(`${DEFAULT_ROOT}/p1/a.kojo`, false, true)).toBe('ok');
    expect(pillFor('C:/Game/demo/ERB/a.ERB', true, true)).toBe('ok');
    expect(pillFor('C:/Game/demo/ERB/a.ERB', true, false)).toBe('ro');
    expect(pillFor(null, true, null)).toBe('ok');
    expect(pillFor(null, false, null)).toBe('ro');
  });
});

describe('writablePillTitle · 悬停说明与胶囊同一份事实', () => {
  it('工作区取恒可写那一句（与标签色轨共用）', () => {
    expect(writablePillTitle('workspace', { projectWritable: false, fileWritable: false })).toBe(
      WRITABLE_HINTS.workspace,
    );
  });

  it('没有打开文件：两档项目级读数', () => {
    expect(writablePillTitle('other', { projectWritable: true, fileWritable: null })).toBe(
      WRITABLE_HINTS.projectWritable,
    );
    expect(writablePillTitle('other', { projectWritable: false, fileWritable: null })).toBe(
      WRITABLE_HINTS.projectReadOnly,
    );
  });

  it('口上区已可写：说清「保存已通、编辑仍受保护」（别把绿胶囊读成随便改）', () => {
    const title = writablePillTitle('game-erb', { projectWritable: true, fileWritable: true });
    expect(title).toBe(WRITABLE_HINTS.gameErbWritable);
    expect(title).toContain('可以保存');
    expect(title).toContain('仍受编辑保护');
  });

  it('口上区不可写：项目还没批 ⇒ 默认只读 + 重授权出路；项目已批 ⇒ 如实说"覆盖不到"', () => {
    expect(writablePillTitle('game-erb', { projectWritable: false, fileWritable: false })).toBe(
      WRITABLE_HINTS.gameErb,
    );
    const outOfScope = writablePillTitle('game-erb', { projectWritable: true, fileWritable: false });
    expect(outOfScope).toBe(WRITABLE_HINTS.fileOutOfScope);
    expect(outOfScope).toContain('覆盖不到');
    // 这两句不许混用：一句给"再批一次有用"，一句给"再批也没用"
    expect(outOfScope).not.toBe(WRITABLE_HINTS.gameErb);
  });

  it('普通文件夹会话（无游戏现场）：同一档只读，但不许出现游戏名词（2026-12-10 组长批）', () => {
    const plain = writablePillTitle('game-erb', {
      projectWritable: false,
      fileWritable: false,
      gameContext: false,
    });
    expect(plain).toBe(WRITABLE_HINTS.fileErbReadOnly);
    for (const word of ['游戏', '口上区', '装好的游戏内容']) {
      expect(plain, `普通文件夹会话的胶囊说明不许说「${word}」`).not.toContain(word);
    }
    // 同一环境下已批准的那一档也照旧（它本来就不带游戏名词）
    expect(
      writablePillTitle('game-erb', { projectWritable: true, fileWritable: true, gameContext: false }),
    ).toBe(WRITABLE_HINTS.gameErbWritable);
    // 缺省（老调用点 / 游戏项目会话）仍是原来的那一句
    expect(writablePillTitle('game-erb', { projectWritable: false, fileWritable: false })).toBe(
      WRITABLE_HINTS.gameErb,
    );
  });

  it('区域外的文件与口上区同一条口径（覆盖不到就说覆盖不到）', () => {
    expect(writablePillTitle('other', { projectWritable: true, fileWritable: false })).toBe(
      WRITABLE_HINTS.fileOutOfScope,
    );
    expect(writablePillTitle('other', { projectWritable: false, fileWritable: false })).toBe(
      WRITABLE_HINTS.projectReadOnly,
    );
  });
});
