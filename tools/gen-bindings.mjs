#!/usr/bin/env node
/**
 * Rust 命令 → TypeScript 绑定生成器（PERF-START 试点）。
 *
 * 用法：
 *   pnpm bindings:gen                       # 写到 packages/app/src/bridge/ipc-bindings.generated.ts
 *   node tools/gen-bindings.mjs <临时路径>   # 只导出到临时文件，用于比对是否漂移
 *
 * 两件不能省的事：
 * 1. 必须经 node 起 cargo：Git-Bash 的 `TMP=/tmp` 会让 MSVC link.exe 报 LNK1104
 *    （docs/PITFALLS.md 第 26 行）。node 继承 Windows 的真实 TMP，绕开这个坑。
 * 2. specta 默认生成 `import { invoke } from "@tauri-apps/api/core"`，这是**静态**导入，
 *    会把 Tauri API 拽进首屏图。这里把它换成桥里的 `invoke`（内部动态 import，且认
 *    web 调试宿），于是绑定文件本身也遵守「零静态 Tauri API 导入」。形态变了就红，
 *    不静默产出一份带静态导入的绑定。
 *
 * 命令白名单只在 Rust 侧 `specta_builder()` 一处，这里不重复维护。
 * 生成文件固定落在 `src/bridge/`（相对导入 './invoke' 才成立）。
 */
import { execFileSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const tauriDir = path.join(root, 'packages', 'app', 'src-tauri');
const defaultOut = path.join(root, 'packages', 'app', 'src', 'bridge', 'ipc-bindings.generated.ts');
const out = process.argv[2] ? path.resolve(process.argv[2]) : defaultOut;

const tempDir = mkdtempSync(path.join(os.tmpdir(), 'kojo-bindings-'));
try {
  const tempOut = path.join(tempDir, 'bindings.ts');
  execFileSync(
    process.platform === 'win32' ? 'cargo.exe' : 'cargo',
    ['run', '--bin', 'export-bindings', '--', tempOut],
    { cwd: tauriDir, stdio: 'inherit' },
  );

  const generated = readFileSync(tempOut, 'utf8');
  const transformed = generated.replace(
    /import \{ invoke as __TAURI_INVOKE \} from ["']@tauri-apps\/api\/core["'];/,
    "import { invoke as __TAURI_INVOKE } from './invoke';",
  );
  if (transformed === generated) {
    throw new Error('specta 生成的 invoke 导入形态变了：请核对 gen-bindings.mjs 的替换规则后再生成');
  }
  writeFileSync(out, transformed);
  console.log(`[bindings] 已生成 ${path.relative(root, out)}`);
} finally {
  rmSync(tempDir, { recursive: true, force: true });
}
