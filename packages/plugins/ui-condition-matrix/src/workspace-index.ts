/**
 * 「我的口上项目」（工作区 artifact）→ 条件矩阵可消费的函数索引。
 *
 * 2026-12-05（kojo1 退场）：v1 语法糖转译链已整体删除，`.kojo` 的转译 →
 * 源行折回 → 双坐标那套随之消失。现在只索引 ERB 方言文件；`.kojo`（Kojo 2.0）
 * 一律记进 `problems` 显式告知"2.0 转译尚未接入矩阵"，不静默跳过。
 *
 * 2.0 转译服务接线后，这里会重新长出"转译产物进索引"的第二条腿。
 */

import type {
  DirEntry,
  ErbFile,
  ErbIndex,
  ErbParserService,
  FileIO,
  TextFile,
} from '@kojo/plugin-api';
import { buildFunctionLookup, isErbDialectPath, KOJO_SOURCE_EXTENSION } from '@kojo/plugin-api';

/** 工作区矩阵可读的源文件：ERB 方言（.erb/.erm/.erh）+ 待接线的 Kojo 2.0 源 `.kojo` */
export function isWorkspaceMatrixSourceName(name: string): boolean {
  return isKojoSourceName(name) || isErbDialectPath(name);
}

export function isKojoSourceName(name: string): boolean {
  return name.toLowerCase().endsWith(KOJO_SOURCE_EXTENSION);
}

/** 一份待索引的源文件（路径 = 工作区里的绝对路径） */
export interface WorkspaceSourceFile {
  readonly path: string;
  readonly text: string;
}

/** 工作区索引产物（两份坐标系 + 抽取文本覆盖表） */
export interface WorkspaceIndexBundle {
  /** 矩阵/导航用：函数行号已折回源文件；`texts` 之外的内容不承诺 */
  readonly displayIndex: ErbIndex;
  /** 条件抽取用：函数行号是生成 ERB 坐标；正文由 `texts` 提供 */
  readonly extractIndex: ErbIndex;
  /** 路径 → 抽取正文（`.kojo` = 生成 ERB；ERB 方言 = 原文） */
  readonly texts: Map<string, string>;
  readonly kojoFiles: number;
  readonly erbFiles: number;
  /** 未纳入矩阵的文件（.kojo 编译 error / 解析抛错）——面板显式显示，不静默 */
  readonly problems: readonly string[];
}

function byNameOf(files: Map<string, ErbFile>): ErbIndex['byName'] {
  // 与 `erb-parser` 的 `aggregateIndex` 同一形态（MEM-19 列式查找表）：这里只喂事实，
  // 定义句柄按需构造。工作区索引的规模是个位数文件，用列式只为与契约同形，不为省内存。
  return buildFunctionLookup((emit) => {
    for (const file of files.values()) {
      for (const fn of file.functions) {
        emit({
          name: fn.name,
          normalizedName: fn.normalizedName,
          filePath: fn.filePath,
          startLine: fn.startLine,
          endLine: fn.endLine,
          nameColumn: fn.nameColumn,
          docComment: fn.docComment,
        });
      }
    }
  });
}

function emptyBundle(): WorkspaceIndexBundle {
  return {
    displayIndex: { files: new Map(), byName: buildFunctionLookup(() => {}) },
    extractIndex: { files: new Map(), byName: buildFunctionLookup(() => {}) },
    texts: new Map(),
    kojoFiles: 0,
    erbFiles: 0,
    problems: [],
  };
}

/** 纯构建（零 IO）：ERB 方言解析 → 两份索引（2.0 源只记 problem）。 */
export function buildWorkspaceIndex(
  sources: readonly WorkspaceSourceFile[],
  deps: {
    parseText(text: string, path?: string): ErbFile;
  },
): WorkspaceIndexBundle {
  const out = emptyBundle();
  const problems: string[] = [];
  let kojoFiles = 0;
  let erbFiles = 0;

  for (const source of sources) {
    if (isKojoSourceName(source.path)) {
      // kojo1 转译链已删除；2.0 的转译服务还没接进矩阵 ⇒ 显式记为问题，不静默丢文件。
      problems.push(`${source.path}：Kojo 2.0 转译尚未接入条件矩阵，未纳入矩阵。`);
      continue;
    }

    let parsed: ErbFile;
    try {
      parsed = deps.parseText(source.text, source.path);
    } catch (err) {
      problems.push(`${source.path}：解析失败——${err instanceof Error ? err.message : String(err)}`);
      continue;
    }
    erbFiles++;
    out.texts.set(source.path, source.text);
    out.extractIndex.files.set(source.path, parsed);
    out.displayIndex.files.set(source.path, parsed);
  }

  out.extractIndex.byName = byNameOf(out.extractIndex.files);
  out.displayIndex.byName = byNameOf(out.displayIndex.files);
  return { ...out, kojoFiles, erbFiles, problems };
}

/** 列目录 + 批量读（真实链路；测试可只测上面的纯构建） */
export async function loadWorkspaceSources(
  io: Pick<FileIO, 'walkDir' | 'readTexts'>,
  rootPath: string,
): Promise<WorkspaceSourceFile[]> {
  const entries = await io.walkDir(rootPath, {
    includeFiles: true,
    includeDirs: false,
    filter: (entry: DirEntry) => !entry.isDirectory && isWorkspaceMatrixSourceName(entry.name),
  });
  const paths = entries.map((e) => e.path);
  if (paths.length === 0) return [];
  const read = await io.readTexts(paths);
  const out: WorkspaceSourceFile[] = [];
  for (let i = 0; i < paths.length; i++) {
    const file: TextFile | null | undefined = read[i];
    if (!file) continue;
    out.push({ path: paths[i]!, text: file.text });
  }
  return out;
}

/** 便捷封装：真实 IO + 解析器 → 两份索引 */
export async function loadWorkspaceIndex(
  deps: {
    io: Pick<FileIO, 'walkDir' | 'readTexts'>;
    parser: Pick<ErbParserService, 'parseText'>;
  },
  rootPath: string,
): Promise<WorkspaceIndexBundle> {
  const sources = await loadWorkspaceSources(deps.io, rootPath);
  return buildWorkspaceIndex(sources, {
    parseText: (text, path) => deps.parser.parseText(text, path),
  });
}
