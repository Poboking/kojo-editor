import { readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';

/**
 * 启动可见性 + Tauri API 按需加载的源码级闸。
 *
 * 为什么是源码级：窗口 `visible:false` 与「React 首提交后 show」的本体是**时序**
 * （白窗闪烁是否发生在用户看得见的时间窗里），起真壳只能看一帧结果、钉不住次序；
 * 而静态 import 是否进首屏图由打包图决定，源码里出现一条静态 import 就足以把它拽进去。
 *
 * 三条判据：
 * 1. 主窗默认隐藏，但显示能力已放行（否则前端 show() 会被 ACL 拦掉，窗口永不出现）；
 * 2. App 的撤罩布局副作用里先 show 再撤罩，且 Rust 有 5s 兜底（JS 崩了也不能只留隐形进程）；
 * 3. app/src 下**零** `@tauri-apps/api` 静态 import（动态 import 是允许的，本批要的就是它）。
 *
 * 内联启动屏本身仍由 `boot-sweep-single-source.test.ts` 钉住，本文件不复述。
 */

const read = (rel: string): string =>
  readFileSync(fileURLToPath(new URL(rel, import.meta.url)), 'utf8');
const readJson = <T>(rel: string): T => JSON.parse(read(rel)) as T;

function allSourceFiles(dir: string): string[] {
  const out: string[] = [];
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const full = join(dir, entry.name);
    if (entry.isDirectory()) out.push(...allSourceFiles(full));
    else if (/\.(ts|tsx)$/.test(entry.name)) out.push(full);
  }
  return out;
}

describe('启动可见性：隐藏主窗 → React 首提交 → 显示', () => {
  it('主窗 visible:false，且 show 能力已放行', () => {
    const conf = readJson<{
      app: { windows: Array<{ visible?: boolean; backgroundColor?: string }> };
    }>('../src-tauri/tauri.conf.json');
    expect(conf.app.windows).toHaveLength(1);
    expect(conf.app.windows[0]?.visible).toBe(false);
    // 隐藏窗不等于黑窗：首帧底色仍由内联启动屏与配置共同保证
    expect(conf.app.windows[0]?.backgroundColor).toBe('#1e2227');

    const caps = readJson<{ permissions: string[] }>(
      '../src-tauri/capabilities/default.json',
    );
    expect(caps.permissions).toContain('core:window:allow-show');
  });

  it('App 首提交副作用：isTauri 守卫 → 动态 import window → show → 撤罩', () => {
    const app = read('../src/ui/App.tsx');
    const splashRemove = app.indexOf("document.getElementById('boot-splash')?.remove()");
    expect(splashRemove).toBeGreaterThan(0);
    const effectStart = app.lastIndexOf('useLayoutEffect(() => {', splashRemove);
    const effect = app.slice(effectStart, splashRemove);
    expect(effect).toContain('isTauri()');
    expect(effect).toContain("import('@tauri-apps/api/window')");
    expect(effect).toContain('getCurrentWindow().show()');

    // 显示失败不能把作者卡在隐形窗前：Rust 兜底必须仍在，且只在仍隐藏时出手
    const rust = read('../src-tauri/src/lib.rs');
    const setup = rust.slice(rust.indexOf('.setup(|app| {'), rust.indexOf('.invoke_handler('));
    expect(setup).toContain('std::thread::spawn');
    expect(setup).toContain('from_secs(5)');
    expect(setup).toContain('is_visible()');
    expect(setup).toContain('window.show()');
  });

  it('index.html 的内联启动屏仍在（隐藏窗只消除白闪，不撤掉首帧画面）', () => {
    expect(read('../index.html')).toContain('id="boot-splash"');
  });
});

describe('Tauri API 按需加载', () => {
  it('app/src 下没有 @tauri-apps/api 的静态 import', () => {
    const srcRoot = fileURLToPath(new URL('../src', import.meta.url));
    const staticImport = /^\s*import\s+.*?\s+from\s+['"]@tauri-apps\/api(?:\/[^'"]*)?['"]/m;
    // 绑定本身零静态 Tauri API 导入，可在**懒模块**里静态引；首屏链上的模块不许。
    const staticBindingsImport = /^\s*import\s+.*?\s+from\s+['"][^'"]*ipc-bindings\.generated['"]/m;
    const eagerEntryFiles = ['main.tsx', 'bootstrap.ts', 'ui/App.tsx', 'ui/ShellLayout.tsx', 'bridge/tauri-bridge.ts'];
    for (const rel of eagerEntryFiles) {
      expect(staticBindingsImport.test(readFileSync(join(srcRoot, rel), 'utf8')), `${rel} 静态引了绑定`).toBe(false);
    }
    const files = allSourceFiles(srcRoot);
    const offenders = files.filter((file) => staticImport.test(readFileSync(file, 'utf8')));
    expect(offenders.map((f) => f.slice(srcRoot.length + 1))).toEqual([]);
  });

  it('动态导入的四枚仍由 vite 合并成同一块，避免碎请求', () => {
    const vite = read('../vite.config.ts');
    expect(vite).toContain("p.includes('/node_modules/@tauri-apps/api/')");
    expect(vite).toContain("'lazy-vendor-tauri'");
  });
});

describe('Rust → TS 命令绑定（specta 试点）', () => {
  it('生成文件覆盖三条简单命令，且不把 Tauri API 静态拽回首屏', () => {
    const bindings = read('../src/bridge/ipc-bindings.generated.ts');
    expect(bindings).toContain('updaterEnvProxy:');
    expect(bindings).toContain('openUrlExternal:');
    expect(bindings).toContain('showInFolder:');
    expect(bindings).toContain("from './invoke'");
    expect(bindings).not.toContain('@tauri-apps/api/core');

    // 白名单只有 Rust 一处真源：命令不打 specta 标记就不会出现在绑定里
    const updater = read('../src-tauri/src/updater_proxy.rs');
    const shell = read('../src-tauri/src/shell.rs');
    expect(updater).toContain('#[specta::specta]\npub fn updater_env_proxy');
    expect(shell).toContain('#[specta::specta]\npub(crate) fn open_url_external');
    expect(shell).toContain('#[specta::specta]\npub(crate) async fn show_in_folder');
    expect(read('../src-tauri/src/lib.rs')).toContain('pub fn specta_builder()');
    // 第二个 bin 一旦出现，tauri dev 的裸 `cargo run` 就必须有默认目标（真壳冒烟实测过）
    expect(read('../src-tauri/Cargo.toml')).toContain('default-run = "kojo-editor"');
  });

  it('三条命令的前端调用点已改用生成的类型化 accessor', () => {
    const updateFlow = read('../src/ui/update-flow.tsx');
    const bridge = read('../src/bridge/tauri-bridge.ts');
    const reveal = read('../src/ui/reveal-explorer.ts');
    expect(updateFlow).toContain('commands.updaterEnvProxy()');
    expect(bridge).toContain('commands.openUrlExternal(url)');
    expect(reveal).toContain('commands.showInFolder(path)');

    const srcRoot = fileURLToPath(new URL('../src', import.meta.url));
    const raw = /invoke\(\s*['"](?:updater_env_proxy|open_url_external|show_in_folder)['"]/;
    const offenders = allSourceFiles(srcRoot).filter((file) => raw.test(readFileSync(file, 'utf8')));
    expect(offenders.map((f) => f.slice(srcRoot.length + 1))).toEqual([]);
  });

  it('生成器把 specta 的默认静态导入换成动态桥（形态漂了就红）', () => {
    const generator = read('../../../tools/gen-bindings.mjs');
    expect(generator).toContain("import { invoke as __TAURI_INVOKE } from './invoke';");
    expect(generator).toContain('transformed === generated');
    expect(read('../../../package.json')).toContain('"bindings:gen"');
  });
});
