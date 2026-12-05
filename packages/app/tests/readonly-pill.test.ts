/**
 * 只读面的**静态守门**（2026-10-14 只读面去重）。
 *
 * 为什么这几条只能这样查：`EditorPane` / `ShellLayout` 都挂着 Monaco 与整套内核槽位，
 * 在 node 里渲染不出来。而这几条规矩本身就是**结构**约定——"全站只剩一颗只读胶囊"
 * "区域判定只有一份"——运行期没有可观测面，少一把尺子下一批就会漂回去
 * （同款先例：layout.test.ts 的「持久化归属红线」）。
 *
 * 注：原文件里「.kojo 糖预览入口 / 预览按钮打磨」两段随糖 UI（sugar-view.ts、
 * workbench.toggleSugarView、applySugarViewPref）在 kojo1 / 糖退场时整体删除，
 * 相关用例一并移除；本文件只保留仍存活的只读胶囊与区域判定守门。
 */

import { readdirSync, readFileSync } from 'node:fs';
import * as path from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';

const SRC = fileURLToPath(new URL('../src', import.meta.url));
const rel = (abs: string): string => path.relative(SRC, abs).replaceAll('\\', '/');

function read(file: string): string {
  return readFileSync(path.join(SRC, file), 'utf8');
}

/** src 下全部 .ts / .tsx（含组件与样式无关文件） */
function sourceFiles(): string[] {
  const out: string[] = [];
  const walk = (dir: string): void => {
    for (const e of readdirSync(dir, { withFileTypes: true })) {
      const p = path.join(dir, e.name);
      if (e.isDirectory()) walk(p);
      else if (/\.tsx?$/.test(e.name)) out.push(p);
    }
  };
  walk(SRC);
  return out.sort();
}

const allFiles = sourceFiles();
const editor = read('ui/EditorPane.tsx');
const shell = read('ui/ShellLayout.tsx');
const projectView = read('ui/ProjectView.tsx');

/* ---------------- ④ 只读指示只剩一颗 ---------------- */

describe('只读指示去重：状态栏那颗是唯一的胶囊', () => {
  it('编辑器工具条里不再有第二颗 `.sb-writable`（面包屑徽章已删）', () => {
    expect(editor).not.toContain('sb-writable');
  });

  it('全 src 只有 ShellLayout 渲染这颗胶囊（真源唯一，别处不许另造同色件）', () => {
    // 探针带上左引号 = 只认**类名字面量**（`"sb-writable…`），文档里提一句配色不算"再挂一颗"。
    const hits = allFiles.filter((f) => readFileSync(f, 'utf8').includes('"sb-writable')).map(rel);
    expect(hits).toEqual(['ui/ShellLayout.tsx']);
  });

  it('ShellLayout 内部也只各写一次：绿胶囊一处、黄胶囊一处（三态靠判定分派，不靠复制 JSX）', () => {
    expect(shell.match(/sb-writable ok/g)).toHaveLength(1);
    expect(shell.match(/sb-writable ro/g)).toHaveLength(1);
  });

  it('区域化胶囊确实吃那两个纯判定（不是就地又写一遍路径比较）', () => {
    expect(shell).toContain('fileWritableArea(kernel, activeFile');
    expect(shell).toContain('writablePillTone(');
    expect(shell).toContain("writablePill === 'ok'");
  });

  it('★ 用户反馈回归：胶囊吃文件级可写态；项目已批但文件覆盖不到时只解释、不重开授权框', () => {
    // 现场：点「只读」→ 允许写入 → 文件在批准目录外，旧实现重开同一张框（批完仍只读）。
    expect(shell).toContain('kernel.io.isWritable(activeFile)');
    expect(shell).toContain('saveBlockedByHostWriteDomain(activeFile)');
    expect(shell).toContain('writablePillTone(writableArea, writableFacts)');
    expect(shell).toContain('const onWritablePillClick = ()');
    expect(shell).toContain('fileWritable === false && writable');
    expect(shell).toContain('WRITABLE_HINTS.fileOutOfScope');
    expect(shell).toMatch(/onClick={onWritablePillClick}/);
  });

  it('活动文件路径由 ProjectView 一路传进壳层（区域真源在文件所在处，不在胶囊里猜）', () => {
    expect(projectView).toContain('activeFile={activeFile}');
  });
});

/* ---------------- 区域判定只有一份 ---------------- */

describe('工作区/口上区判定：单一口径（FT-2 / PITFALLS 42 的双副本教训）', () => {
  it('调用 isUnderAnyRoot 的文件只有定义处与登记过的调用方', () => {
    // 登记表 = 这条约定的**本体**：加一个新调用方是允许的（判定仍只有一份），
    // 就地再写一遍 `roots.some(...)` 才是它要拦的那件事。
    //   ui/file-area.ts    —— 只读胶囊的区域判定（ad4e9b5）
    //   ui/search-scope.ts —— 检索范围收窄：判"范围落不落得进现有检索根"（C3，1016）
    const hits = allFiles
      .filter((f) => readFileSync(f, 'utf8').includes('isUnderAnyRoot('))
      .map(rel)
      .filter((f) => f !== 'ui/workspace-roots.ts');
    expect(hits).toEqual(['ui/file-area.ts', 'ui/search-scope.ts']);
  });

  it('EditorPane 的 inWorkspace 只是转调共享判定，不含路径比较细节', () => {
    const line = editor.split('\n').find((l) => l.includes('const inWorkspace ='));
    expect(line).toBeDefined();
    expect(line).toContain('isInWorkspaceFile(kernel, p)');
    expect(line).not.toContain('isUnderAnyRoot');
    expect(editor).not.toContain('workspace-roots');
  });
});
