import { existsSync, readFileSync, readdirSync, statSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';

/**
 * PS-10 ①②：开机静态依赖图的闸（首屏批的"真瘦身"判据）。
 *
 * 口径与形态照 `boot-sweep-single-source.test.ts` 先例：`readFileSync` 读源码、自己走图，
 * 不起壳、不依赖 `dist`（构建产物不在测试预算里）。走图规则与 Vite 的实际行为对齐：
 * **只跟静态的"有值"依赖**——`import type` 与「整串都是 type 的具象导入」会被擦除，
 * 所以不计入；`.css` 与 `?worker` 不是主线程 JS 图，也不计入。
 *
 * 钉三件事：
 * 1. **教程正文不在开机图里**：`tutorial-content` / `tutorial-reference*` / `tutorial-overlay`
 *    / `tutorial-inline` 一枚都不许出现（PS-10 ① 的交付面；它们只在浮层被打开时动态装载）；
 * 2. **插件拆分成立**：`bootstrap.ts` 的静态插件入口只剩两个，其余 18 个走 `import()`；
 *    开机图里除**已知漏点**外，项目级插件一枚文件都不许出现；
 * 3. 图的大小闸（粗闸：抓"整包被拽回来"这种量级事故，不追 KB 级抖动）；
 * 4. **KW-31（2026-11-03）两格**：检索面一族只在懒边之下（一条动态边还回 85,428 B），
 *    而作品会话一族"拆不动的那一半"必须在图里、判据声明只住唯一落点（理由写实并钉成闸，
 *    不许只留注释）。
 *
 * ⚠ 已知漏点：**本批（PS10-LEAK）已清空**。
 *
 * `condition-extractor` 此前是唯一一枚：宿主 `compute-tasks.ts` 静态引它的**桶**，
 * 于是整包（`engine` / `snapshot` / `extract` / `expr` …8 枚 / 153 KB）挂在欢迎页上，
 * 而欢迎页一秒都用不到它们——只有项目打开后跑全量抽取才需要。修法不是"藏进懒边"，
 * 而是把装配层真正要的那一样东西（任务表工厂 `conditionExtractorTasks`）从**包叶子**
 * `@kojo/plugin-condition-extractor/offload` 取，桶留给懒边上的整包装载。
 * 读数 **200 → 197 文件 / 3,512 → 3,436 KB**（−77,645 B）。判据同时收紧：
 * `KNOWN_LEAK_PACKAGES` 现在是空集 ⇒ 它若被拽回来，成员断言当场红。
 *
 * `kojo-sugar` 那条链（`shell-overlays → diff-view → erb-language → theme → kojo-language
 * → @kojo/plugin-kojo-sugar`）已由 LAU-3b 解耦批断掉：共用词表搬进 `packages/kojo-vocab`，
 * 宿主与 ERB / kojo2 改引新包，v1 转译包不再进开机静态图（下方有专门断言）。
 */

const repoRoot = fileURLToPath(new URL('../../..', import.meta.url));
const read = (rel: string): string => readFileSync(path.join(repoRoot, rel), 'utf8');
const relOf = (abs: string): string => path.relative(repoRoot, abs).split(path.sep).join('/');

/** 与 `vite.config.ts` 的 alias 表同源（不手抄第二份名单：读它，漂了就叫） */
function aliasMap(): Map<string, string> {
  const src = read('packages/app/vite.config.ts');
  const map = new Map<string, string>();
  for (const m of src.matchAll(/['"](@kojo\/[^'"]+)['"]\s*:\s*r\('([^']+)'\)/g)) {
    map.set(m[1]!, path.resolve(repoRoot, 'packages/app', m[2]!));
  }
  // 市场两包**没有** alias（走 workspace 依赖解析）：补按各包清单的 `name` 认路，
  // 否则图里会凭空少掉两包，判据就成了假绿。
  for (const dir of readdirSync(path.join(repoRoot, 'packages/plugins'))) {
    const manifest = path.join(repoRoot, 'packages/plugins', dir, 'package.json');
    if (!existsSync(manifest)) continue;
    const name = String(JSON.parse(readFileSync(manifest, 'utf8')).name);
    if (name.startsWith('@kojo/plugin-') && !map.has(name))
      map.set(name, path.join(repoRoot, 'packages/plugins', dir, 'src/index.ts'));
  }
  return map;
}

const ALIASES = aliasMap();

/** app 包声明的插件依赖全集（真源＝`packages/app/package.json`，新增插件自动进判据） */
function declaredPluginSpecs(): string[] {
  const deps = JSON.parse(read('packages/app/package.json')).dependencies as Record<string, string>;
  return Object.keys(deps).filter((k) => k.startsWith('@kojo/plugin-') && k !== '@kojo/plugin-api');
}

/** 全部插件包目录名（真源＝磁盘上的 `packages/plugins/*`，新增包自动进判据） */
function allPluginPackages(): string[] {
  return readdirSync(path.join(repoRoot, 'packages/plugins')).filter((n) =>
    statSync(path.join(repoRoot, 'packages/plugins', n)).isDirectory(),
  );
}

function resolveSpec(spec: string, fromFile: string): string | null {
  if (spec.startsWith('@kojo/')) return ALIASES.get(spec) ?? null;
  if (!spec.startsWith('.')) return null; // node_modules（react / tauri / monaco）不在本图判据内
  const base = path.resolve(path.dirname(fromFile), spec.split('?')[0]!);
  for (const c of [base, `${base}.ts`, `${base}.tsx`, path.join(base, 'index.ts'), path.join(base, 'index.tsx')])
    if (existsSync(c) && statSync(c).isFile()) return c;
  return null;
}

const STATIC_IMPORT_RE = /(?:^|\n)\s*import\s+(?!type\b)([\s\S]*?)\s*from\s*['"]([^'"]+)['"]/g;
const BARE_IMPORT_RE = /(?:^|\n)\s*import\s*['"]([^'"]+)['"]/g;
const EXPORT_FROM_RE = /(?:^|\n)\s*export\s+(?!type\b)(?:\*|\{[\s\S]*?\})\s*from\s*['"]([^'"]+)['"]/g;
const DYNAMIC_IMPORT_RE = /import\(\s*['"]([^'"]+)['"]\s*\)/g;

/** 具名导入里是否含"有值"绑定（`{ type Foo }` 这种整串都是类型的会被擦除） */
function hasValueBinding(clause: string): boolean {
  return clause
    .split(',')
    .some((part) => part.trim() !== '' && !/^\s*type\b/.test(part.trim()));
}

/** 从入口出发走一遍静态图：返回相对路径 → 源码字节数（`followDynamic` 只给反空匹配自证用） */
function eagerClosure(entryRel: string, opts?: { followDynamic?: boolean }): Map<string, number> {
  const out = new Map<string, number>();
  const visit = (abs: string): void => {
    const rel = relOf(abs);
    if (out.has(rel)) return;
    const src = readFileSync(abs, 'utf8');
    out.set(rel, Buffer.byteLength(src));
    const specs = new Set<string>();
    for (const m of src.matchAll(STATIC_IMPORT_RE)) if (hasValueBinding(m[1]!)) specs.add(m[2]!);
    for (const m of src.matchAll(BARE_IMPORT_RE)) specs.add(m[1]!);
    for (const m of src.matchAll(EXPORT_FROM_RE)) specs.add(m[1]!);
    if (opts?.followDynamic) for (const m of src.matchAll(DYNAMIC_IMPORT_RE)) specs.add(m[1]!);
    for (const s of specs) {
      if (s.includes('?worker') || s.endsWith('.css')) continue;
      const next = resolveSpec(s, abs);
      if (next) visit(next);
    }
  };
  visit(path.resolve(repoRoot, entryRel));
  return out;
}

/** PS-10 ① 的判据面：教程正文与渲染器（懒装载壳 `tutorial-lazy.ts` 不在此列，它必须常驻） */
const TUTORIAL_PROSE_RE = /plugins\/eratw-adapter\/src\/tutorial-(content|overlay|inline|reference)/;

/**
 * 已知漏点的**插件目录名**（相对 `packages/plugins/`）。
 *
 * **2026-11-01 PS10-LEAK 批起为空集**：唯一那枚 `condition-extractor` 已收口（装配层改引
 * 包叶子 `…/offload`，见文件头 ⚠ 段）。空集不是"没有判据"，而是判据最紧的一档——
 * 任何项目级插件重新出现在开机图上都会让下面那条成员断言红，不再有"记过名就放行"的例外。
 *
 * - `kojo-sugar` **已出列**（LAU-3b 解耦批，2026-10-27）：共用词表 / 词法 / 格式化搬到
 *   `packages/kojo-vocab`（非插件包），宿主与 ERB / kojo2 改引新包之后，v1 转译包的
 *   ~900 KB 链不再被开机静态图拽进来。下面有一条专门断言它**不许回来**。
 */
const KNOWN_LEAK_PACKAGES = new Set<string>();

/** 欢迎页 / 无项目态真吃得到的两个常驻插件 */
const EAGER_PLUGINS = ['@kojo/plugin-erb-parser', '@kojo/plugin-eratw-adapter'];

describe('PS-10 开机静态依赖图（教程与项目级插件都不许在欢迎页被解析）', () => {
  const graph = eagerClosure('packages/app/src/main.tsx');
  const files = [...graph.keys()];
  const totalBytes = [...graph.values()].reduce((a, b) => a + b, 0);
  const totalKb = Math.round(totalBytes / 1024);

  it('走图工具自己先自证：入口与两个常驻插件确实在图里（否则下面的判据全是空匹配）', () => {
    expect(files.some((f) => f.endsWith('packages/app/src/main.tsx'))).toBe(true);
    expect(files.some((f) => f.startsWith('packages/plugins/erb-parser/'))).toBe(true);
    expect(files.some((f) => f.startsWith('packages/plugins/eratw-adapter/'))).toBe(true);
  });

  it('教程正文与渲染器一枚都不在开机图里（PS-10 ① 的交付面）', () => {
    const leaked = files.filter((f) => TUTORIAL_PROSE_RE.test(f));
    expect(leaked).toEqual([]);
  });

  // 动态闭包 = 整棵懒装载面（几百枚文件逐个读 + 正则走图），并行池 CPU 争用时超过
  // 20s 默认预算（2026-10-25 实测：隔离 3.5s，功能池争用 25s+ 被默认超时杀）。
  // 本用例断言的是**图内容**（教程正文在动态图上），不是耗时——显式给预算不属于
  // 放宽判据，只是不让争用把内容断言染成假红。
  it('反空匹配自证：同一条链只要**允许**跟动态边，正文就必须出现在图里', { timeout: 120_000 }, () => {
    // 上面那条"零命中"完全可能因为路径拼错而恒真——这里用同一份正则、同一个入口，
    // 只把判据换成"静态 + 动态都跟"，命中就必须出现，且命中的正是懒装载的那两坨。
    const withDynamic = [...eagerClosure('packages/app/src/main.tsx', { followDynamic: true }).keys()];
    const reached = withDynamic.filter((f) => TUTORIAL_PROSE_RE.test(f));
    expect(reached.length).toBeGreaterThanOrEqual(6);
    expect(reached.some((f) => f.endsWith('tutorial-content.ts'))).toBe(true);
    expect(reached.some((f) => /tutorial-reference(-\w+)?\.ts/.test(f))).toBe(true);
    expect(reached.some((f) => f.endsWith('tutorial-overlay.ts'))).toBe(true);
  });

  it('懒装载壳确实把正文与渲染器挂在动态边上（静态图没了它们，动态图必须有）', () => {
    const lazy = read('packages/plugins/eratw-adapter/src/tutorial-lazy.ts');
    expect(lazy).toContain(`import('./tutorial-content')`);
    expect(lazy).toContain(`import('./tutorial-overlay')`);
    // 静态值依赖不许回来（`import type` 会被擦除，允许）
    const staticSpecs = [...lazy.matchAll(STATIC_IMPORT_RE)]
      .filter((m) => hasValueBinding(m[1]!))
      .map((m) => m[2]!);
    expect(staticSpecs.filter((s) => /tutorial-(content|overlay|reference|inline)/.test(s))).toEqual([]);
  });

  it('bootstrap.ts 的静态插件入口只剩两个，其余全走动态 import（PS-10 ② 的名单）', () => {
    const src = read('packages/app/src/bootstrap.ts');
    const staticPluginSpecs = [...src.matchAll(STATIC_IMPORT_RE)]
      .filter((m) => hasValueBinding(m[1]!))
      .map((m) => m[2]!)
      .filter((s) => s.startsWith('@kojo/plugin-') && s !== '@kojo/plugin-api');
    expect([...staticPluginSpecs].sort()).toEqual([...EAGER_PLUGINS].sort());

    // 适配器的动态 import 在**清单**里（清单本身也是动态取的，不在开机静态图上）
    const manifestSrc = read('packages/app/src/adapter-manifest.ts');
    const rawSpecs = [
      ...[...src.matchAll(/import\(\s*['"](@kojo\/plugin-[^'"]+)['"]\s*\)/g)].map((m) => m[1]!),
      ...[...manifestSrc.matchAll(/import\(\s*['"](@kojo\/plugin-[^'"]+)['"]\s*\)/g)].map((m) => m[1]!),
    ];
    // **包 exports 的叶子**（`@kojo/plugin-x/<leaf>`，LAU-SURFACE-WIRE 起）不是"装载整包"：
    // 它不参与下面的覆盖计数（那枚包的整包装载已经在名单里），但包名部分仍必须是**已声明的
    // 插件**、且叶子必须解析得到——否则清单写错一个字母照样静默。
    const isLeaf = (spec: string): boolean => spec.split('/').length > 2;
    const leafSpecs = rawSpecs.filter(isLeaf);
    const dynamicSpecs = rawSpecs.filter((spec) => !isLeaf(spec));
    expect(new Set(dynamicSpecs).size).toBe(dynamicSpecs.length); // 不重复
    // 名单覆盖 = app 包声明的全部插件依赖，一枚不多一枚不少（新增插件必须进名单）
    const covered = [...EAGER_PLUGINS, ...dynamicSpecs].sort();
    expect(covered).toEqual([...declaredPluginSpecs()].sort());
    expect(dynamicSpecs.length).toBe(declaredPluginSpecs().length - EAGER_PLUGINS.length);
    // 动态 spec 必须都能按 alias / 包名解析到真文件（拼错的名字在源码里看不出来）
    for (const s of dynamicSpecs) expect(ALIASES.get(s), s).toBeTruthy();
    // 叶子 spec：包名部分必须在声明名单里（不许凭空指向一个没人装的包）
    for (const s of leafSpecs) {
      const pkg = s.split('/').slice(0, 2).join('/');
      expect(declaredPluginSpecs(), s).toContain(pkg);
    }
  });

  it('项目级插件在开机图里只剩两个常驻包（新拽进来一枚就叫，别悄悄长大）', () => {
    const presentDirs = new Set(
      files.filter((f) => f.startsWith('packages/plugins/')).map((f) => f.split('/')[2]!),
    );
    // 常驻两包之外（`KNOWN_LEAK_PACKAGES` 本批已清空），一枚都不该出现在开机图里。
    // `leafFamilies` 不是漏点：整包**不在**图上，图上只有点名的那几枚叶子——它的判据是
    // 下面那条逐文件断言（多一枚、少一枚都红），不是"记过名就放行"。
    const allowed = new Set(['erb-parser', 'eratw-adapter', ...KNOWN_LEAK_PACKAGES]);
    const leafFamilies = new Set(['condition-extractor']);
    expect([...presentDirs].filter((d) => !allowed.has(d) && !leafFamilies.has(d))).toEqual([]);
    // PS10-LEAK 批的交付判据：`condition-extractor` 整包不在图上，只剩它的 `offload` 叶子族
    // （`offload` / `extract` / `expr` / `inline` / `decorator` 五枚，任务表工厂的真实依赖）。
    // 只要 `engine` / `snapshot` / 桶 `index` 里任意一枚回来 ⇒ 说明又有人引了桶。
    // 2026-11-02 口上调试统一批：`display.ts` 进图（第六枚）——`extract.ts` 的静态依赖
    // （显示行扫描），不是桶回灌。
    const condFiles = files.filter((f) => f.startsWith('packages/plugins/condition-extractor/'));
    expect(condFiles.map((f) => path.basename(f)).sort()).toEqual([
      'decorator.ts',
      'display.ts',
      'expr.ts',
      'extract.ts',
      'inline.ts',
      'offload.ts',
    ]);
    // 拆分真的生效了：29 个插件包里 ≥15 个整包不在图上（只剩常驻两个）
    const deferredDirs = allPluginPackages().filter((d) => !allowed.has(d) && !leafFamilies.has(d));
    expect(deferredDirs.length).toBeGreaterThanOrEqual(15);
    expect(deferredDirs.filter((d) => presentDirs.has(d))).toEqual([]);
    // LAU-3b 解耦批的交付判据：v1 转译包整体不在开机图里（词表已搬去 kojo-vocab）
    expect(presentDirs.has('kojo-sugar')).toBe(false);
  });

  it('开机图体积闸（粗闸：抓整包回灌，不追 KB 级抖动）', () => {
    // 本机同规则实测：拆分前 270 文件 / 3,783 KB ⇒ 拆分后 191 文件 / 2,840 KB
    // （−79 文件 / −943 KB）。阈值只留 ~7% 余量：一枚项目级插件被静态拽回来（最小的
    // ui-plugin-status 9 KB、最大的 kojo-sugar 901 KB）里除了最小的那种都可能悄悄过关，
    // 所以真判据是上面两条成员断言，这里只是兜底 tripwire。
    //
    // 2026-10-23（右键菜单覆盖面批）：191 → 215 文件，增量**逐一对上**本批新增的 10 个
    // 面模块——context-menu-pages / context-menu-shell / editor-context-actions /
    // preview-menu / palette-menu / plugin-context-menu-bridge / plugin-panel-menu /
    // problem-menu / search-menu / tutorial-context-menu（`git diff --diff-filter=A
    // 0179079f..HEAD -- packages/app/src`）＝ 10 个，与 215−205 精确相等。
    // 右键菜单是**开机即用**的功能，没有懒加载的理由，所以这是功能增长而非整包回灌；
    // 上一行的成员断言（插件包只许两个常驻 + 两个已知漏点）仍然全绿，说明没有回灌。
    // 闸随之 205 → 220（同比例留余量）。
    //
    // ⚠ 同一批收口时 **KB 闸也撞线了**：3,057 > 3,050（超 0.2%）。此前这里写过"这 10 个
    // 模块都很小，撞不到 3,050"——那句判断是错的，合入插件面契约（plugin-api 的
    // context-surface.ts + market 面 + 宿主转发）后就撞上了，如实记在这里。成员断言仍全绿，
    // 所以性质没变（功能增长，不是回灌）。KB 闸 3,050 → 3,100（+1.6% 余量）。
    //
    // 2026-10-23 再记一笔（合入批次十之后的**同尺三树对照**，用与本文件同一套走图规则量的）：
    //   老基座 `5b509736`        190 文件 / 2,707 KB
    //   dev `76673942`（批次十） 193 文件 / 2,786 KB   ← 批次十只 +79 KB
    //   合流树（本批 + 批次十）  219 文件 / 3,139 KB   ← 本批自己 +432 KB / +29 文件
    // **增重是本批的，不是批次十的**。逐块点过：增量是菜单数据面与它真实依赖的东西，
    // 26 个新进图文件的全部重量只有三处成规模——
    //   context-menu-shell 31.8 KB + context-menu-pages 29.7 KB + context-menu-model 17.7 KB
    //   （三个面模块本身，右键菜单开机即用，没有懒加载的理由）
    //   keybindings 22.2 KB（菜单项的快捷键提示要 `keybindingSpecOf`，`context-menu-model:24`）
    //   editor-options 26.1 / editor-display-prefs 21.7 / settings-search 10.3 KB
    //   （`context-menu-pages` 的「恢复默认外观」与「按设置项 id 定位」真实用到）
    // 没有整包回灌：成员断言（插件包只许两个常驻 + 两个已知漏点）仍全绿，且「只在 dev 里」
    // 的文件集**为空**——本批的图是 dev 的超集，没有把别处的东西换进来、也没藏进懒边。
    // 已知可减面（本批不做，已立看板行 PS10-MENU-SPLIT）：把 settings / keybindings 两个面
    // 的按钮搬到各自懒页去注册（约 −58 KB），以及菜单快捷键提示换个不吃整个 keybindings 的接线。
    // 闸随之 3,100 → 3,200（+1.9% 余量）。文件闸 215→220 保持不变：现读数 219，余量只剩 1，
    // 下一枚面模块落地前必须先去拆面，**不要**顺手把这个数也抬了。
    //
    // 2026-10-23 收口 PS10-MENU-SPLIT（同尺，同一套走图规则量的本树）：
    //   本批合流后          219 文件 / 3,139 KB
    //   拆面后（本行所在提交）206 文件 / 2,992 KB   ← −13 文件 / −147 KB
    // 四处减法，全部是"搬到它真正被用到的地方"，没有一处是把功能藏进懒边：
    //   - context-menu-shell 整模块离开（通知面下沉 notification-menu，−23 KB，净 0 文件）
    //   - settings / keybindings 两面随 settings-menu.ts 进 SettingsPanel 的懒 chunk
    //     （−13 文件 / −122 KB：editor-options / editor-display-prefs / settings-search /
    //     layout-pref / glass-pref / format-pref / sealed / *-pref / word-separators 全部出图）
    //   - 菜单快捷键提示改吃纯数据叶子 keybinding-specs（keybindings 22.7 KB 离图，
    //     生效键位由 ShellLayout 挂载时注入，作者改键后菜单提示仍跟着变）
    //   - 大纲折叠是纯视图状态，不新增任何模块
    // 闸随之下调：文件 220 → 210，KB 3,200 → 3,050（约 +1.9% 余量）。这两条是**下限纪律**，
    // 不是"还能再涨 58 KB"的许可：谁要抬，先像上面这样把增量逐块点名。
    //
    // 2026-10-24（批次十一 · 视觉批；对照树 = `origin/dev` 尖端 `08814a40`，同尺 206 文件 /
    // 3,006 KB）：本树 **209 文件 / 3,052 KB**（+46 KB / +3 文件）。增量逐块点名（差集用与本
    // 文件同一套走图规则量出，脚本在组长临时目录、不入仓）：
    //   - 新进图三枚，全是"开机即用"的宿主件：`ui-kit/index.tsx` 18.8 KB（SearchPanel 与
    //     kojo2-cutover-settings 已在用 Kit 原语）、`ui/overlay-chrome.tsx` 7.1 KB（浮层统一
    //     外框，ShellLayout 的注册表直接引）、`ui/overlay-editor-appearance.ts` 3.7 KB（同批的
    //     外观档位桥）。
    //   - 原有文件变重：`WelcomeView` +9.7（欢迎页两态重构）· `icons` +2.5（L10 图标 9 档→4 档
    //     新增的注册名）· `QuickFixPreviewOverlay` +1.3 · `main.tsx` +1.2（新增的三行样式 import
    //     与注释；`.css` 本身不在图内）· `shell-overlays` +1.0 · `FileHistoryOverlay` +0.9 ·
    //     `plugin-api/slots` +0.7 · `kojo2-migrate` +0.5 · `OpsHistoryOverlay` +0.4 ·
    //     `CallHierarchyOverlay` +0.3；**减项** `kojo2-cutover-settings` −2.7（设置行拆组后模板下沉）。
    //   - 本批先自己削掉一枚不该在图里的：ui-kit 桶棒原本 re-export 了 `KitGallery`（内部对照页
    //     6.6 KB / 1 文件），而桶棒住在开机图里 ⇒ 等于把对照页挂上首屏。re-export 已删，对照页
    //     改由测试直引；将来接路由走 `import()`。
    // 没有整包回灌：成员断言（插件包只许两个常驻 + 两个已知漏点）仍全绿，涨的是宿主件与文案。
    // 已知可减面（本批不做，记在这）：`ui-kit/index.tsx` 按件拆文件，让开机侧只为真用到的那几枚
    // 付费（约 −12 KB），与第二波「ui-kit 采纳迁移」并线。
    // 闸随之 3,050 → 3,100（+1.6% 余量）；文件闸 210 不动（现读数 209，余量 1）。
    // 2026-10-24（LS-B0 · 语言服务契约扩 4 kind；rebase 到 dev 后的合尺增量）：+9 KB，**零新文件**。
    // 增量逐块点名（两枚，都在 `@kojo/plugin-api` 上，宿主开机必然 import）：
    //   - `plugin-api/slots` +8.3 KB：`ui.editor.languageService` 新增 4 个判别成员
    //     （completion / hover / formatting / signatureHelp）与 `EditorRangeEdit`，
    //     外加**为什么只加 4 个而不加 6 个**（diagnostics / codeAction 各有专用槽）那段理由。
    //     增量里九成是中文注释——契约层把"为什么"写在成员旁边是本仓的既定形态，
    //     不为过闸把理由搬走（搬走就等于下一个改这张表的人看不到它）。
    //   - `plugin-api/index` +0.4 KB：这 12 个新类型的具名导出。
    // 没有整包回灌：成员断言（插件包只许两个常驻 + 两个已知漏点）仍全绿；文件闸不动。
    // 合尺后闸 3,100 → 3,120（余量约 0.3%）：这是**下限纪律**，
    // 下一枚面模块落地前请先减面（`ui-kit/index.tsx` 按件拆文件约 −12 KB，见上一段），
    // 不要顺手把这个数再抬一格。
    // 2026-10-24（B1 · 建 `@kojo/kojo-lang`；同尺读数 **3,110 KB / 210 文件，与上一批持平**）：
    // 五个模块（constants / sourcemap / expand-view / declarations / symbols 的纯半边，
    // 共约 1.9k 行）搬进包，**开机图一分钱没涨**——旧的 `kojo2-constants.ts`（1.2 KB）换成
    // 包里的 `constants.ts`（1.5 KB），净 +0.3 KB，四舍五入仍是 3,110。
    // 但这一批**差点翻车**，记在这里给下一个人看：第一版只给了桶（`@kojo/kojo-lang`），
    // 读数当场 3,110 → **3,192**（+82 KB，整包 85 KB 全被拖进欢迎页），红的就是下面这条闸。
    // 根因：开机图里有四枚只想要扩展名/语言 id 的文件（`kojo2-cutover` / `kojo2-open` /
    // `kojo2-open-paths` / `CallHierarchyOverlay`），它们 import 桶 ⇒ 桶 re-export 了整包。
    // 修法是给包开子路径导出，开机侧一律引叶子；判据落在本文件末尾那条
    // 「开机图里对语言面库的引用必须是叶子」上——它比读数更早、更准地指出是谁干的。
    // 闸不动（3,120 / 210）。
    // 2026-10-24（erafl 线合流 dev；对照树 = `origin/dev` 尖端 `6a998d9c`，同尺 209 文件 /
    // 3,075 KB）：合流后一度 **210 文件 / 3,135 KB**（+60 KB / +1 文件），增量逐块点名：
    //   - +45.4 KB `plugin-api/game.ts` **新进图**：erafl 线把 `activeGameAdapter` 收成
    //     单源实现（替掉 14 处手写判据）并从 type-only 改成桶的值导出 ⇒ 桶的任何值引用
    //     （`WellKnownServices` 等，开机图里有约十枚）都把 45 KB 的 v1 契约面透传进欢迎页。
    //     **与 B1 的桶教训同形**（值导出决定模块图，type 导出不会）。修法照 B1 的叶子纪律：
    //     函数拆进独立模块 `plugin-api/active-adapter.ts`，桶改指它，14 个消费方 import
    //     路径一字未动（单源性不受影响）；game.ts 重新只剩 type 导出 ⇒ 出图。
    //     读数 3,135 → 3,093（−45 KB，零文件变化）。**闸因此不抬。**
    //   - +10.5 KB `plugin-api/slots.ts`：erafl 线 LS-B0/B2/B3 的语言服务契约扩员
    //     （`ui.editor.languageService` 四判别成员 + `EditorRangeEdit` 等）。
    //   - +3.8 KB `bootstrap.ts`：erafl v1 装载三处 + 入口 A（2.0 adapter 登记簿与
    //     按项目解析的 getter）。
    //   - +1.5 / −1.5 KB：B1 常量搬包（`kojo-lang/constants.ts` 换 `monaco/kojo2-constants.ts`）。
    //   - +1.1 KB `plugin-api/events.ts` / +0.8 KB `index.ts`：`RevealRange` 类型导出与
    //     上述导出面调整（type 面，不进图的只有 barrel 那一段）。
    //   - −2.3 KB `eratw-adapter/plugin.ts`：dev 侧自合流点以来的增长，本线没有（差集减项）。
    // 合流后现读数 **3,093 KB / 210 文件**（闸 3,120 / 210）。
    //   - 视觉批十四 +1 文件 `ui/window-title.ts`（窗口标题的唯一算法，App 开机即用）：
    //     210 → **211 文件**，闸随之上抬 1；KB 面 3,093 → **3,096**（+3：App 里的三处接线），
    //     KB 闸 3,120 不动（余量 24）。
    //   - 多游戏适配批（2026-10-25）：`detect` 证据化 + 多适配器冲突诊断 ⇒ 内核
    //     `kernel/src/project.ts` 的 open() 重写（+1.3 KB）、契约 `plugin-api/project.ts`
    //     新增冲突错误与归一函数（+0.9 KB）；同时把新增**类型**搬进 type-only 叶子
    //     `plugin-api/adapter-contract.ts`（不进图，−1.4 KB）、适配器清单走动态 import
    //     （不进图，−0.4 KB）。净 +3 KB ⇒ 现读数 **3,121 KB / 211 文件**，
    //     KB 闸随之上抬 3,120 → **3,130**（本闸是粗闸：抓整包回灌，不追 KB 级抖动；
    //     文件数闸 211 不动——新文件一个都没进开机图）。
    //   - 首屏性能批（2026-10-25 上游 `8a9fee1c`：浮层 / 确认框 / kojo2 存储族改懒装载）
    //     把 **24 个模块挪出开机图** ⇒ 合流后现读数 **187 文件 / 2,741 KB**。两枚闸随现值
    //     **下调**（211 → 187 文件、3,130 → 2,750 KB）：降闸不必写理由，抬闸才要——
    //     上面那笔 3,120 → 3,130 的归因留档，是因为它解释"为什么曾要抬"，不是留着当现值。
    //   - **ERB 语法缺口批（2026-10-25）**：现读数 **190 文件 / 2,779 KB**，两枚闸随之上抬
    //     （187 → 190 文件、2,750 → 2,790 KB）。增量逐块点名（+3 文件 / +38 KB）：
    //     · +12.1 KB `erb-parser/declarations.ts`（**新进图**）：`#DIM` 族五条硬规则 +
    //       `#FUNCTION` 裸 `RETURN` 体检，由 `structure.ts` 的 `checkStructure` 直接调；
    //     · +5.4 KB `condition-extractor/inline.ts`（**新进图**）：`\@条件?真#假\@` 与
    //       `{…?…#…}` 的内联三元扫描器，由 `extract.ts` 直接调；
    //     · +4.1 KB `plugin-api/erb-code-prefix.ts`（**新进图**）：`;!;` / `;#;` 行首代码前缀
    //       判据（`condition-extractor` 与宿主都要用，而插件之间禁止互相 import ⇒ 只能住契约层）；
    //     · +17 KB 既有文件变重（约 426 行，九成是中文注释）：`structure.ts` +140 行
    //       （预处理条件块配对体检）、`extract.ts` +111（内联谓词归并）、`erb-directives.ts` +94
    //       （Top 59 词表与频次归因）、`scanner.ts` +65（代码前缀 + 前缀宽度的列坐标修正）。
    //     这三枚文件都是**常驻插件的核心逻辑**（`erb-parser` / `condition-extractor` 都在
    //     `bootstrap.ts` 的静态入口名单里），没有可挪的动态边——真要减面只能走上面记着的
    //     `ui-kit/index.tsx` 按件拆分那条（约 −12 KB），与 ERB 面无关。
    //   - **A1 内建实参校验批（2026-10-25）**：现读数 **191 文件 / 2,800 KB**，两枚闸随现值
    //     上抬（190 → 191 文件、2,790 → 2,810 KB）。增量逐块点名（+1 文件 / +21 KB）：
    //     · +17.9 KB `erb-parser/builtins.ts`（**新进图**）：exmeth 静态签名表 170 名
    //       （154 wiki 载明 + 16 分支扩展名）+ 内建实参个数/类型诊断；由 `plugin.ts` 的诊断腿
    //       与宿主补全（`erb-completion-system-functions.ts` / `erb-completion-members.ts`）
    //       静态引用——erb-parser 是 `bootstrap.ts` 两个常驻插件之一，没有可挪的动态边；
    //     · +0.9 KB `erb-parser/arity.ts`：调用点共用扫描器（`ErbCallSite` / `erbCallSitesOf`）
    //       上提，内建诊断与用户函数个数诊断共用一把尺子（不写第二份扫描）；
    //     · +1.2 KB `erb-parser/plugin.ts` / +0.6 KB `index.ts`：诊断腿接线（独立 try/catch，
    //       失败进 `failedRules`）与导出面。
    //   - **ERB 体感批 v2（2026-10-26，本批）**：现读数 **191 文件 / 2,821 KB**，文件数与上一档
    //     逐字相同（**零新常驻模块**，本批纪律），KB 闸随现值 2,810 → **2,830**（+0.3% 余量，粗闸）。
    //     增量全部落在既有常驻文件（源码字节差 ≈ +45 KB，图内 ≈ +21 KB，九成是中文注释与派生
    //     名单）：`monaco/erb-language.ts` +14.2 KB（预处理器三条行首规则 + 内联三元形状构建器
    //     + 族头名单收口成 `ERB_VARIABLE_FAMILY_FORMS` 单源）、补全位置门的宿主壳（已删）
    //     +8.0 KB（九态门新增 `interp-expr` 与串内插值区判据 `erbInterpRegionAt`）、
    //     `erb-parser/folding.ts` +7.2 KB（预处理块折叠接进 `erbFoldingRanges` ⇒ 上屏）、
    //     `monaco/erb-completion.ts` +4.7 KB（`[` 位候选与行中关键字改派生）、
    //     `plugin-api/erb.ts` +4.4 KB（预处理器标记的契约真源一张表）、`kojo-sugar/index.ts`
    //     +3.8 KB（`ENGINE_VARIABLE_FAMILIES` 收 `MASTERNAME` / `ITEM`）、`monaco/erb-directives.ts`
    //     +3.6 KB（K5 批 11 枚语句词与归因），`erb-parser/structure.ts` −0.3 KB（自带三枚正则
    //     删除、改委托真源）。KB 闸随现值抬到下面那条 expect；文件闸 **191 不动且只剩 0 余量**
    //     ——下一批再往常驻面加文件，必须先减面（`ui-kit/index.tsx` 拆分那条）。
    //   - **语言面缺陷批（2026-10-26，本批）**：增量 +2 KB，全落在既有常驻文件、零新模块
    //     （文件数 191 不动，与上一档逐字相同）：· `bootstrap.ts` +1 KB —— 2.0 登记表核
    //     `facts.id === entry.id` 的对账与可见诊断；· `ui/editor-global-providers.ts` +1 KB
    //     —— 2.0 语言面安装器搬出切流开关块，装配段变长。现值 2,823 KB ≤ 闸 2,830，
    //     **本批不动闸**（余量只剩 7 KB：下一枚进图的东西必须先挪一个模块出去）。
    //   - **A5 被裁支压暗批（2026-10-26，与上两批合流后重钉）**：现读数
    //     **191 文件 / 2,835 KB**，文件闸 191 **不动**（读数一枚没涨），KB 闸
    //     2,830 → **2,840**（合流后读数顶穿上游那档 2,830 五个 KB，粗闸只剩 +0.2% 余量：
    //     下一枚进图的东西必须先挪一个模块出去）。
    //     逐块点名（读数 +10 KB；实量为下面两个字节数，其余改动全在图外）：
    //     · +10.6 KB `erb-parser/structure.ts`：预处理器标记读数（`preprocMarkerAt`，把角色 +
    //       宏名一次读全）与被裁支区间（`collectPreprocDeadRanges`，逐条对 Emuera
    //       `ErbLoader.PPState.AddKeyWord`）。**没有可挪的动态边**：`checkPreprocStructure`
    //       本来就要这份标记解析，函数与被它替代的旧分支判据同住一枚文件，拆出去只会多一条
    //       静态边（`structure.ts` 仍要 import 它）；而 erb-parser 是开机常驻两包之一。
    //       体量九成是中文注释（引擎判据表、语料读数、保守偏差清单）。
    //     · +0.2 KB `erb-parser/index.ts`：导出面（宿主装饰层与单测的入口）。
    //     · 宿主两枚新模块（`monaco/erb-preproc-dim.ts` / `erb-preproc-defines.ts`）**不在开机图**：
    //       它们的唯一消费者 `ui/editor-global-providers.ts` 随 EditorPane 走懒 chunk，
    //       所以这两枚一枚文件、一个字节都没进欢迎页（这正是文件闸不动的原因，不是漏数）。
    //   - **A3 指令名撞车批（2026-10-26，与前两批合流后重钉）**：现读数
    //     **192 文件 / 2,845 KB**，两枚闸随现值上抬（191 → **192** 文件、2,840 → **2,850** KB）。
    //     增量逐块点名（+1 文件 / +10 KB）：
    //     · +7.7 KB `erb-parser/instructions.ts`（**新进图**）：引擎指令名全集 301 条
    //       （Emuera `enum FunctionCode` 305 成员 − `__NULL__` / `SET` / `VARS` / `VARI`）
    //       + `isInstructionName`。由 `declarations.ts` 静态引用（`#DIM` 名不得与指令同名）；
    //       erb-parser 是 `bootstrap.ts` 两个常驻插件之一，**没有可挪的动态边**——真要挪只能是
    //       把判据挪到宿主，但那要带着整张表过 `plugin-api` 契约，反而把口径拆成两份。
    //       体量就是那 301 个名字本身 + 表头出处（为什么不能从 wiki 交替式抄、四个剔掉的名字
    //       各是什么理由）。
    //     · +2.1 KB `erb-parser/declarations.ts`：撞名规则（`reservedNameViolation`，指令与
    //       exmeth 两张表在规则处并集，不重抄任何名字）+ `DimLine.directive`（措辞要分
    //       "变量名 / 宏名"）+ 表头语料读数（8 盘 143,167 行 0 命中）。
    //     · +0.2 KB `erb-parser/index.ts`：导出 `ERB_INSTRUCTION_NAMES` / `isInstructionName`
    //       （宿主与单测取表的入口）。
    //   - **A4 头文件形态批（2026-10-26，本批）**：现读数 **193 文件 / 2,860 KB**，两枚闸随现值
    //     上抬（192 → **193** 文件、2,850 → **2,870** KB）。增量逐块点名（+1 文件 / +15 KB；
    //     图内源码实量合计 +14.1 KB，另 1 KB 是两次四舍五入）：
    //     · +10.4 KB `erb-parser/erh.ts`（**新进图**）：`.ERH` 形态判据（`checkHeaderIssues`）
    //       ——行可见性口径（空行 / 注释 / `;!;` 前缀 / `{}` 行连接）与引擎
    //       `ErhLoader.loadHeaderFile` + `EraStreamReader.ReadEnabledLine` 逐条对齐，
    //       白名单 `#DIM` / `#DIMS` / `#DEFINE`。由 `structure.ts` 静态引用；erb-parser 是
    //       `bootstrap.ts` 两个常驻插件之一，**没有可挪的动态边**——判据必须活在装饰器那次
    //       调用里，挪去宿主就得把引擎口径复制一份。体量九成是中文注释（引擎源码逐字引用、
    //       行可见性三条、少报一侧的说明）。
    //     · +1.3 KB `plugin-api/erb.ts`：`checkStructure?` 的可选 `path` 契约说明 +
    //       `erh-invalid` 进 kind 联合。
    //     · +1.3 KB `erb-parser/structure.ts`：第三趟分派（`isErbDeclarationPath`）与按行去重。
    //     · +0.6 KB `erb-parser/offload.ts`：装饰通道从 `checkControlFlowStructure` 切到全量
    //       入口——声明面两类与头文件形态此前只到服务面，编辑器**一条都看不到**。
    //     · +0.2 KB `plugin-api/diagnostic-copy.ts`：`erb.erh-invalid` 的中文名。
    //     · +0.1 KB `erb-parser/plugin.ts` / `index.ts`：服务面透传 `path` 与导出面。
    //   - **LAU-3b 收尾批（2026-10-27，`.kojo1` 交接工具 + 封存档首开说明）**：现读数 **194 文件 / 2,907 KB**；
    //     KB 闸随现值 **2,900 → 2,910**（口径仍是"读数进十"）。**零新增模块**，增量全在图内既有文件：
    //     · `ui/App.tsx` **+3.2 KB**——改名命令、懒加载对话框挂载、列举与落地收尾接线（对话框本体在动态边）；
    //     · `ui/kojo2-cutover.ts` **+1.3 KB**——`.kojo1` 的 `extension-kojo1` 路由与常量说明；
    //     · `ui/kojo2-cutover-settings.tsx` **+1.2 KB**——设置页入口与文案；
    //     · `monaco/languages.ts` **+0.3 KB**——descriptor 两枚扩展名并认；
    //     另 **+0.4 KB** 是变基合流（dev IC 批 + 本分支 LAU-3）后的既有余量：合流树改前已是
    //     **194 / 2,901 KB**，比上一闸多 1 KB。`legacy-sealed-notice`（EditorPane 边）与
    //     `kojo1-rename*`（动态边）都不进本图；减面候选照旧是 `ui-kit/index.tsx` 按件拆分。
    // 读数随跑随打（同 `styles-split.equivalence` E 闸的口径）：闸绿时也能从日志拿到现值，
    // 交付回执不必靠人肉复算。
    //   - **语言面缺陷批（2026-10-26，合流后重钉）**：读数见下面那条 console（现读数由闸
    //     当场打印）；本批净增全落在既有常驻文件、零新模块：`ui/editor-global-providers.ts`
    //     （2.0 语言面安装器搬出切流开关块）、`monaco/theme.ts` + `kojo-theme-rules.ts`
    //     （2.0 规则无条件并入三套 v1 主题；`kojo2-theme.ts` 因删自抄色表同时缩水）、
    //     `bootstrap.ts`（2.0 登记表核 `facts.id === entry.id` 的对账与可见诊断）、
    //     `monaco/erb-preproc-dim.ts`（语言判据改扩展名，净增几十字节）。两枚闸随上游现值
    //     走（本批不再抬闸）。
    //   - **编辑器对标批 A–E（2026-10-26，变基到本档之上重钉）**：本档基 193 文件 / 2,860 KB；
    //     A–D 四提交（命令面板桥接内核动作 / 状态栏自动换行与空白符 / 书签 / 双文件比较）落地后
    //     一度 +10 KB（**零新进图文件**，增重全在既有图内文件）——逐块点名（同尺差集）：
    //     · `ui/keybinding-specs.ts` +7.2 KB：A 批 29 条内核动作 + C 批 4 条书签 + B 批 2 条状态栏
    //       开关登进静态表（该表被图内 `context-menu-model.ts` 引来查中文标题）；
    //     · `ui/file-tree-ops.ts` +2.2 KB：D 批「比较已选文件」的出现判据（右键菜单同步必需）；
    //     · `ui/commands.ts` +1.4 KB：A 批桥接的 `buildCommandRegistry` 第三参与和弦展示。
    //     E 提交（回归减面）把这三处压回，两处减法都是「把新逻辑搬到它真正被用到的地方」：
    //     · **35 条命令型键位条目搬去懒供给模块 `ui/keybinding-specs-commands.ts`**：`ui/keybindings.ts`
    //       （实测不在开机图）把静态基础表与它拼成键位页看到的完整表；`effectiveKeybindingOf` 对
    //       合并表查缺省 ⇒ Alt+Z / Alt+F2 族仍生效、命令面板仍搜得到全部内核动作、键位页仍列全；
    //       内核动作的 title / category / 内建键说明改由 `monaco-command-specs` **派生**（第二份手抄收口）。
    //       图内 `keybinding-specs` 17.4 → **11.0 KB**（-6.4）。
    //     · **`ui-kit/index.tsx` 出图（-19.6 KB）**：这张十件桶棒此前被图内唯一消费方
    //       `kojo2-cutover-settings.tsx` 引（它只用 `KitRadio`）⇒ 等于把其余九件整包拖进欢迎页。
    //       把 `KitRadio` 拆成单品叶子 `ui-kit/kit-radio.tsx`（+2.4 KB 进图）、消费方直引叶子，
    //       桶棒整份随之下图（懒面既有 `from '../ui-kit'` 一字未改、导出面不变）。
    //     实测 **193 文件 / 2,852 KB**（本档上游变基后读数，含本批减面；较同树未减面低 13 KB），文件闸 193 不动（现读数 193，顶格 0 余量）；
    //     KB 闸随现值 **2,870 → 2,860**（降闸不写理由）。
    //   - **启动器契约补齐批（2026-10-26，L1b）**：现读数 **194 文件 / 2,860 KB**，文件闸随现值
    //     上抬 **193 → 194**（KB 闸不动：总量没变，只是这一枚文件的字节落进了既有余量）。
    //     增量逐块点名：`packages/kernel/src/launcher.ts` **+1 文件 / ≈+8 KB**——`kernel.launcher`
    //     的零逻辑透传（平台桥 `PlatformBridge.launcher?` 的实现方）。它与 `kernel/src/remote.ts`
    //     同族、同体量：都是「一种能力一个服务键」的内核表面，**不是**插件或视图被顺带拖进首屏；
    //     插件侧（`launcher-core`）与视图侧（`app/src/launcher`）仍然全在动态边上，图里不可见。
    //     想把它挪出图只能改成 `start()` 里的 `import()`——那只是把同一次解析挪到首屏之后几毫秒，
    //     反而让闸看不见真实成本，故不取。
    //   - **A2 `{`…`}` 行连接批（2026-10-26，上游 ERB 线）**：现读数 **194 文件 / 2,867 KB**，
    //     文件数不动、KB **+7**（该批落进首屏的 ERB 装配段；同一棵树上把它摘掉即读回 2,860）。
    //     闸随现值 **2,860 → 2,870**——这是"把上游已落地的红修回绿"，不是顺手放宽：
    //     增量已点名到 A2，且 2,870 正是本档在 A2 之前的上一次闸值。
    //   - **启动器 adapter 启动面批（2026-10-26，eraTW `launch.ts`）**：那一批的读数是
    //     **195 文件 / 2,899 KB**，两枚闸随之上抬（194 → 195 文件、2,870 → 2,900 KB）。
    //     增量点名：`packages/plugins/eratw-adapter/src/launch.ts` **+1 文件 / +28.8 KB**。
    //     它进图的机制是既有的、不是那一批新造的：`eratw-adapter` 是**两个 eager 插件之一**
    //     （`EAGER_PLUGINS`），`plugin.ts` 静态挂 `GameAdapter.launch` ⇒ 整份启动描述符随适配器
    //     一起在开机图里。那一批记下的欠账（把同步字段抽成小常量表、实现留懒边），下一行记它已还。
    //   - **ADAPTER-LAZY 批（2026-10-26，本批）：现读数 194 文件 / 2,879 KB**，两枚闸随现值
    //     **下调**（195 → 194 文件、2,900 → 2,880 KB；降闸不写理由，读数口径照旧）。
    //     减法只有一处（`launch.ts` 整份离图：−1 文件 / −28.8 KB），但要同时断三条边：
    //     · 适配器的同步声明面（`saveLayout` / `contentRoots` / `logRules` / `defaultEncoding`）
    //       搬进**已在图里**的 `eratw-adapter/src/constants.ts`（+6.7 KB、**零新增文件**——这是
    //       本批能回到 194 而不是停在 195 的原因：常量搬进既有 eager 文件，不另开小模块）；
    //     · `plugin.ts` 的 `launch` 对象只留同步字段 + 两个 async 转发，`probe` / `buildProfile`
    //       经 `import('./launch')` 一次装载并缓存（打开启动器才付解析钱）；
    //     · 桶 `eratw-adapter/src/index.ts`（`bootstrap.ts` 静态引它）不再值转出 `./launch`，
    //       只留 `export type`——否则 `launch.ts` 会从这条 re-export 边整份回到图里。
    //     净变化 2,899 → 2,879（−20 KB / −1 文件）；余量 1 KB：下一枚进图的东西仍须先减面。
    //   - **体感批（2026-10-26，本组 D 车道：身份带 + 底栏 dock）**：现读数 **194 文件 / 2,883 KB**；
    //     文件闸不动（194，顶格零余量），KB 闸随现值 **2,880 → 2,890**（口径仍是"读数进十"，
    //     与本档 2,852→2,860、2,879→2,880 同一条）。增量按**同一张 194 枚图逐枚对字节复算**
    //     （合并 origin/dev e8c04578 后 dev→HEAD 只差 2,533 B + 一枚新文件），只有两处、都点名：
    //     · `ui/identity-band.ts` **+3,264 B / +1 文件**——身份带插槽（`useSyncExternalStore` +
    //       ref 登记的 75 行小模块）。它进图不是被顺带拖进来的：`WindowChrome` 在真壳的**欢迎页**
    //       就要登记插槽，而"浏览器 dev 下标题栏不存在 ⇒ 工具条必须回原位渲染"这条脱钩判据只能住
    //       在这个模块里。内联进 `WindowChrome.tsx` 只是换个文件记账（字节照付），还会让懒面侧
    //       （`ShellLayout`）从一个组件模块里取 store——故不取。
    //     · `ui/WindowChrome.tsx` **+2,533 B**——身份带 portal 落点 + `bandTitleOf`（同一行里项目名
    //       只报一遍）+ 同步拖动发起器预载（`startDragging` 必须在 mousedown 调用栈里发出，晚一拍
    //       就丢手势）。
    //     ⚠ 上一行"下一枚进图先减面"的承诺**本批没兑现**，理由摆在这里：两处增量都是功能体，
    //     能减的只有注释，而这两段注释正是"调试宿与真壳必须长同一张脸"这条口径的本身——删它
    //     等于删判据。减面路线仍欠着，下一批进图者先还（候选：`tokens.css` 档位表说明与
    //     `styles-project.css` 状态栏段有重叠，可并成一处；本批不动，免得把理由拆到两处之外）。
    //   - **IC 契约批（2026-10-27，补全线的类型面）**：现读数 **194 文件 / 2,886 KB**
    //     （同一棵树改前实测 **2,885** ⇒ 本批 **+1 KB / +0 文件**；对照数是临时把三枚文件
    //     退回 dev `1b3af305` 复跑量出来的，不是估的）。零新进图模块是**设计出来的**，不是运气：
    //     新契约 `plugin-api/inline-completion.ts` 是**纯类型叶子**，桶里只给 `export type`，
    //     `slots.ts` 引它用的是 `import type` ⇒ 走图规则（本文件头第 11 行那条）把它整枚擦掉，
    //     与 B1 / erafl 两条"值导出决定模块图"的教训同形；这条纪律本身由
    //     `packages/plugin-api/tests/inline-completion.test.ts` 的「零值导出」闸钉住（注释里
    //     出现 `export const` 字样不算违纪，所以那条闸扫的是**剥掉注释后的正文**）。
    //     +1 KB 的落点只有两处，都是已在册文件里的中文说明：`plugin-api/slots` 的
    //     `'completion.source'` 条目（为什么不带 `ui.` 前缀 + 为什么不塞 `languageService`）
    //     与 `plugin-api/index` 的 IC 追加区块头。**闸不抬**（2,890 不动），
    //     上面那笔"下一批先减面"的欠账**没还也没新增**——本批没往常驻面加一枚模块。
    //     ⚠ 但落地时读数再 +1 KB ⇒ **194 文件 / 2,888 KB，余量只剩 2 KB**。那 1 KB 不是本批的：
    //     合流上游 synthwave84 欢迎页批 `e226e0bf` 给常驻件 `ui/WelcomeView.tsx` 加了 7 行。
    //     欠账现在更紧，减面候选照旧是 `ui-kit/index.tsx` 按件拆分（约 −12 KB）——别再往下传。
    //   - **LAU-3 框架批（2026-10-27，语言面统一）**：现读数 **194 文件 / 2,893 KB**；
    //   - **LAU-3 框架批（2026-10-27，语言面统一）**：现读数 **194 文件 / 2,895 KB**
    //     （并入六档主题批后 +2 KB：`monaco/theme.ts` 的三张新规则表同源改动常驻在图里）；
    //     文件闸不动（194，顶格），KB 闸随现值 **2,890 → 2,900**（口径仍是"读数进十"）。
    //     增量逐枚点名（**全是判据注释，零新增功能体**）：
    //     · `ui/kojo2-cutover.ts` **+4.5 KB**——计划 v2 迁移（v1 的 `v1-only` 抬档 +
    //       `liftedFromV1Baseline` + `kojo2StageAllowsLegacy`）的规则与取舍：`App` 开机就要挂
    //       切流控制器，这一枚本来就在图里；
    //     · `ui/kojo2-flag.ts` **+1.9 KB**——kojo1 封存门的唯一读点与解析顺序；
    //     · `ui/kojo2-cutover-settings.tsx` **+3.0 KB**——三档作者面文案纠正 + kojo1 开合读数 +
    //       迁移回执（档位控制本来就随 `installKojo2CutoverStageEffects` 常驻）；
    //     · `ui/sugar-view.ts` **+1.1 KB**——预览可用门第三道轴（kojo1 封存）的判据说明。
    //     **本批另有一处真减面**：可用性门原本由 `App.tsx` import 注册表来装（实测 **195 文件 /
    //     2,913 KB**，越闸），改成"缺省谓词住在注册表里"之后整张 descriptor 表回到懒边——
    //     文件数读回 194、字节 −15.8 KB。再想减只剩删上面四条注释，那是删判据，故不取。
    //   - **LAU-3b 解耦批（2026-10-27，kojo1 插件封存 + 词表搬家）**：现读数 **194 文件 / 2,896 KB**
    //     （+1 KB / +1 文件：`ui/legacy-plugin-gate.ts`——装配根要按切流阶段决定装不装 kojo1
    //     插件族，这一枚判据必须常驻，但门的真源仍**动态取**，不把切流控制器拖进开机图）。
    //     `@kojo/plugin-kojo-sugar` 整包**已出图**：共用词表 / 词法 / 格式化搬到
    //     `packages/kojo-vocab`（非插件包），宿主与 ERB / kojo2 改引新包之后，v1 转译的
    //     ~900 KB 链不再被开机静态 import 拽进来。成员断言随之从"两个已知漏点"收紧为
    //     "只剩 condition-extractor"，并新增一条 kojo-sugar 不许回来的断言。
    //   - **LAU-3b 收尾批（2026-10-27，`.kojo1` 交接工具 + 封存档首开说明）**：现读数 **194 文件 / 2,907 KB**；
    //     KB 闸随现值 **2,900 → 2,910**（口径仍是"读数进十"）。**零新增模块**，增量全在图内既有文件：
    //     · `ui/App.tsx` **+3.2 KB**——改名命令、懒加载对话框挂载、列举与落地收尾接线（对话框本体在动态边）；
    //     · `ui/kojo2-cutover.ts` **+1.3 KB**——`.kojo1` 的 `extension-kojo1` 路由与常量说明；
    //     · `ui/kojo2-cutover-settings.tsx` **+1.2 KB**——设置页入口与文案；
    //     · `monaco/languages.ts` **+0.3 KB**——descriptor 两枚扩展名并认；
    //     另 **+0.4 KB** 是变基合流（dev IC 批 + 本分支 LAU-3）后的既有余量：合流树改前已是
    //     **194 / 2,901 KB**，比上一闸多 1 KB。`legacy-sealed-notice`（EditorPane 边）与
    //     `kojo1-rename*`（动态边）都不进本图；减面候选照旧是 `ui-kit/index.tsx` 按件拆分。
    //   - **UI 反馈批（2026-10-27，教程展开 / 间距 / 浮出按钮去重 / 档位降档 / 口上 XML 缺省收起）**：
    //     现读数 **194 文件 / 2,907 KB，与上一档逐字相同**，两枚闸不动（194 / 2,910）。
    //     **本批零进图**不是漏量：新模块 `ui/panel-visibility.ts` 只被 `ShellLayout` 与
    //     `SettingsPanel` 引，而这两个都挂在 `ProjectView` 的动态边之下
    //     （`ui/App.tsx:188` 的 `import('./ProjectView')`）——欢迎页那条链根本走不到它。
    //     判据是同一棵树上改前/改后各跑一次本闸，两次读数一枚不差（194 / 2,907 与 194 / 2,907）。
    //   - **1027 三批合流（标签跨组 / WS-01+02 止血 / WS-03 工作区收窄；变基到 UI 反馈批之后）**：
    //     现读数见下方随跑打点；KB 闸随现值 **2,910 → 2,940**（口径仍是"读数进十"）。
    //     **零新增模块**：`view-state-store`（约 22.5 KB）本来会被 `App.tsx` 的改名收尾静态
    //     拽进图，已改成动态 import（改名是低频动作，同 `editor-model-pool-instance` 的懒边）。
    //     增量逐块点名（`Buffer.byteLength` 对 6a3fcea5 基线）：`ui/tabs-ops.ts` +7.5 KB
    //     （跨组拖拽载荷 / 落点 / 固定区钳位 / 菜单项）、`kernel/workspace.ts` +4.1 KB
    //     （projectDirs / 撤销 / 收窄注释）、`ui/App.tsx` +2.7 KB（跨组移动 + 重名收尾）、
    //     `ui/editor-groups.ts` +2.6 KB、`ui/recent-files.ts` +2.0 KB、`ui/disk-reconcile.ts`
    //     +2.0 KB、`plugin-api/workspace.ts` +1.9 KB、`plugin-api/platform.ts` +1.7 KB、
    //     `plugin-api/io.ts` +1.0 KB、`kernel/io.ts` +1.0 KB、`plugin-api/erb.ts` +0.9 KB、
    //     `ui/workspace-roots.ts` +0.9 KB、`erb-parser/plugin.ts` +0.8 KB、
    //     `bridge/tauri-bridge.ts` +0.7 KB、`use-project-session.ts` +0.2 KB、
    //     `project-scan-schedule.ts` +0.2 KB、adapter 向导 +0.03 KB（合计 ≈32.7 KB；
    //     差值 2.7 KB 是旧基线四舍五入，UI 反馈批本身零进图）。
    //   - **WS-04/05 工作区单源 + 索引增量批（2026-10-27）**：现读数 **198 文件 / 2,977 KB**；
    //     两枚闸随现值抬 **194 → 198 文件 / 2,940 → 2,980 KB**（口径仍是"读数进十"）。
    //     **四枚真新增模块**（`Buffer.byteLength` 合计 ≈25.9 KB），且每一枚都在开机链上
    //     （不是偷懒的静态边界）：
    //     · `ui/workspace-folders.ts` 11.7 KB——五条消费者（树 / Ctrl+P / 检索 / 监视 / 扫描）
    //       的唯一根模型；`use-project-session` 开机装监视时就要拿 `watchRootsOf`，必须常驻；
    //     · `ui/use-workspace-folders.ts` 2.8 KB——同一模型的 React 变化信号；
    //     · `ui/erb-index-sync.ts` 6.9 KB——盘上增删改名的增量接线（`App.tsx` 删除/改名收尾直接调）；
    //     · `plugins/erb-parser/src/incremental.ts` 4.5 KB——增量解析本体（`plugin.ts` 实现 `applyFileChanges`）。
    //     图内既有文件净增 ≈15 KB：`erb-parser/plugin.ts`（`applyFileChanges` 接线与回退判据）、
    //     `ui/FileTree.tsx`（根组 / 徽标 / 新建后增量通知）、`ui/ProjectView.tsx`、
    //     `plugin-api/erb.ts`（`applyFileChanges` 契约）、`ui/project-scan-schedule.ts` /
    //     `ui/kojo-source-scan.ts` / `ui/App.tsx` / `ui/use-project-session.ts` 合计 <2 KB。
    //     **减面口径**：四枚都是"开机就要读"的判据，没有可挪到懒边的消费面；真正的减面候选
    //     照旧是 `ui-kit/index.tsx` 按件拆分。
    //   - **WS-06/07/08 批（会话布局恢复完整 / 项目切换入口 / 附加根生命周期）**：
    //     读数见下方随跑打点（改前 194 / 2,937，落地时 194 / 2,967）；KB 闸随现值
    //     **2,940 → 2,970**（口径仍是"读数进十"），**文件闸不动（194，顶格零余量）**。
    //     两条新判据（分屏比例 / 恢复前置校验）原本各开一枚文件，落地时量到 196 文件 ⇒
    //     按本闸纪律改成**并入既有常驻模块**再进图，文件数读回 194：
    //     · `ui/editor-groups.ts` +7.5 KB——分屏比例那一节（`SPLIT_MIN_RATIO` / sanitize /
    //       align / 像素换算）与布局签名 `groupsLayoutSignature`。比例本来就是组态的一部分；
    //     · `ui/session-store.ts` +10.9 KB——恢复判据（`planSessionRestore` 纯函数 +
    //       `probeExistingPaths` 有界并发探针）与 `splitSizes` / `extraRoots` 两个 additive 字段；
    //       它读写的正是同一份会话记录的形状；
    //     · `ui/App.tsx` +5.7 KB——分屏比例状态 / 组数对齐 / 附加根移除 / 新 props 接线；
    //     · `ui/use-project-session.ts` +4.1 KB——恢复改为探盘后装回、附加根按记录恢复、
    //       flush 依赖扩到布局签名 / 比例 / 附加根；
    //     · `ui/workspace-roots.ts` +1.1 KB——`planRemoveExtraRoot`；
    //     · 零进图：`ui/project-open-menu.ts`（被 `ShellLayout` 引，在项目态懒边之下），
    //       以及 `ProjectView` / `FileTree` 的改动全部在 `import('./ProjectView')` 之后。
    //   - **B/C 合流（2026-10-27）**：两批在同两条消费者线上重叠（`App` / `FileTree` /
    //     `ProjectView` / `use-project-session`），读数按**合流后的树**重测：
    //     **198 文件 / 3,006 KB**；KB 闸 **2,980 → 3,010**（口径仍是"读数进十"），文件闸 198 不动。
    //     B 的四枚新模块与 C 的两处并入互不相干（文件数不变）；KB 按"单批增量相加"是
    //     B +40 / C +30，合流树实测 3,006（比 2,937+70 少 1 KB：两批在 `App.tsx` /
    //     `FileTree.tsx` 同一段落的改写有重叠，按实际读数进闸）。
    //   - **变基到 dev `c000a24b`（击键/光标/长列表热路径批）之后**：读数 **198 文件 / 3,010 KB**
    //     （dev 那批 `commands.ts` 键位索引 +4 KB，全部在图内既有文件）；KB 闸随之 **3,010 → 3,020**
    //     ——读数恰好压在 3,010 上等于零余量，留一档给下一枚 KB 级改动（口径不变，仍是读数进十）。
    //   - **LAU-1 / D2 合流（2026-10-27，再变基到 `3ff2ed63` 之后）**：读数 **198 文件 / 3,017 KB**
    //     （文件数不变，余量 3 KB），两枚闸不动（198 / 3,020）。⚠ **B3c 复核（2026-10-28）改对**：
    //     原台账把净 +7 KB 归给「`monaco/kojo2-event-sites.ts`（悬停 / 引用 / lint 三处共用的事件
    //     挂点扫描）入图」——**实测它从未在图里**：三枚消费方（`kojo2-hover.ts` / `kojo2-references.ts`
    //     / `kojo2-dialect-lint.ts`）全挂在 `kojo2-providers → editor-global-providers` 链上，该链
    //     自首屏批把 monaco 装配挪出欢迎页静态图后一枚都不在图上（现图内 monaco 仅 `reveal-position.ts`
    //     与 `tree-sitter/fallback.ts` 两枚；搬家后进图的 kojo2 语言面文件仍只有 `kojo-lang/src/
    //     constants.ts` 一枚 1,493 B）。该笔 +7 KB 的逐笔归属已不可从现树复原，此段按现值只留历史
    //     记账性质。反向抵消 D2b 把 `erb-language.ts` 的族头串摘成从 `@kojo/kojo-vocab/engine`
    //     派生。**下一枚进图模块仍须先挪一枚。**
    //   - **LAU-6 注入（2026-10-27）**：读数 **198 文件 / 3,018 KB**，两枚闸不动（198 / 3,020）。
    //     `tree-sitter/injection.ts` 的子解析器走共享块（`injection-*.js`，不在图上），
    //     入图的只有 `kojo2-semantic.ts` 那几条合并规则的 +1 KB。余量 2 KB。
    //   - **前端性能批（2026-10-27，自写回声抑制 / 进度条合成属性）**：读数 **198 文件 / 3,018 KB**
    //     ——与上一档逐字相同（+2 KB 源码在"读数进十"的口径下没抬档），两枚闸不动（198 / 3,020）。
    //     增量全在图内既有文件：`ui/external-change.ts` 约 +0.6 KB
    //     （自写回声判据 `isSelfWriteEcho` + `SELF_WRITE_WINDOW_MS`，注释压到最简——
    //     判据的完整说明住在 `external-change.test.ts` 的同名 describe，那里不进图）、
    //     `ui/EditorPane.tsx` 约 +0.4 KB（`selfWriteAtRef` 时刻表 + `file.changed` 腿上的一处放行）。
    //     **零新增模块**；其余改动全在 CSS（`kojo2` / `search-panel` / `shell-band` /
    //     `update-dialog` / `styles-project`）与插件侧行内样式，一枚都不进本图。
    //   - **LAU-2 角色表（2026-10-27，变基到含前端性能批的 dev 之后）**：读数 **199 文件 / 3,037 KB**
    //     （3,036 + 上游那批的 +1 KB），两枚闸随之
    //     **198 → 199 / 3,020 → 3,040**（口径仍是"读数进十"）。这**是一枚新进图模块**：
    //     `monaco/semantic-roles.ts` 18,508 B——角色表被主题/三份 Monarch/捕获侧共同静态引用，
    //     进图是本批的**代价而非副作用**（换来的是 M3 旧 token 名 254 → 64 行、只落别名表一处）。
    //     净 +18 KB ≈ 该模块原始字节（其余文件因角色名替换反向缩了）。按本节纪律，
    //     **下一枚进图模块仍须先挪一枚出去**——欠账挂在这里。
    //   - **LAU-5 结构 worker 池（2026-10-27）**：读数 **199 文件 / 3,037 KB 不动**，两枚闸不动。
    //     `monaco/tree-sitter/structure-pool.ts` 与 `structure.worker.ts` 都只在懒装配链上
    //     （`client.ts` / `injection.ts` 由语言描述符的 `structure.load()` 动态取），**不进开机图**；
    //     `editor-global-providers.ts` 里那条 `closeStructurePool` 也在懒块里。⇒ 欠账仍是一枚。
    //   - **批次 E（WS-10 检索真相面 + WS-14 编辑器组 + WS-16 命令面板覆盖面，变基到含
    //     LAU-5 的 dev 之后）**：KB 闸随之 **3,040 → 3,070**，文件闸 **199 不动**
    //     （本批**零新进图模块**）。逐笔（全部长在**图内既有文件**里）：
    //     · `ui/search-store.ts` 的按项目检索条件（`bindSearchPrefs` / 防抖落盘 / 限额驱逐）
    //       与 `ui/search-query.ts` 的派生默认面 + 排除模式解析——`ShellLayout` 值引前者；
    //     · `ui/editor-groups.ts` 三枚纯函数（排列序聚焦 / 环形切换 / 键盘调份额）；
    //     · `ui/App.tsx` 的三枚组命令回调与随之加上的 import。
    //     刻意**不落进图**的两处：`ui/command-mru.ts`（只被懒面 `Palette.tsx` 值引）与
    //     `keybinding-specs-commands.ts` 新增的 13 条（懒半表）——文件闸按本节纪律顶格，
    //     新增模块一律走懒边，这是硬约束不是偏好。
    //     基线 `3ff2ed63` 上单独测得 +28 KB（3,010 → 3,038）；**变基并入 dev 的性能批 +
    //     LAU-2 / LAU-5 之后本树实测读数 = 199 文件 / 3,062 KB**，3,070 即该读数进十（同一口径）。
    //   - **SDK B4（2026-10-28）**：读数 **199 文件 / 3,064 KB**，两枚闸都不动（上限 3,070 未抬，
    //     本批既不落进图模块也不删进图模块）。**零新进图模块**：角色表从
    //     `monaco/semantic-roles.ts`（LAU-2 那枚 18,508 B）整体搬进
    //     `packages/kojo-lang/src/semantic-roles.ts`（19,304 B）——出图一枚、入图同一枚，净涨的
    //     +0.8 KB 全是搬家时补的"为什么住 SDK"那段注（架构 §7.2「角色表住 SDK 不住 app」）；
    //     同批把 `ui/shell-overlays.ts` 那条注释里的旧住址 `monaco/kojo-theme-rules.ts` 改成包路径
    //     （+1 B，图内文件的注释照样算钱）。本批新增的四枚包内模块（词表 / Monarch / 语言配置 /
    //     主题声明）只在**插件懒链**上：`bootstrap.ts` 引 `@kojo/plugin-kojo-lang` 是动态边，
    //     宿主落点与 `theme.ts` 都不进本图。⇒ 欠账照旧：下一枚进图模块仍须先挪一枚出去。
    //   - **WS-13 2a 车（资源管理器剪贴板家族，变基到含 SDK B4 的 dev 之后）**：读数
    //     **199 文件 / 3,070 KB**——恰好压在 dev 那档（3,064）+ 本批 6 KB 上，**零新进图模块**
    //     （文件数不动就是直接证据）。涨的逐枚按 git 现算：`ui/file-tree-ops.ts` +4,699 B
    //     （四个菜单项 + 两枚能力位）、`ui/disk-reconcile.ts` +984 B（`dirtyNamesIn` 脏投影——
    //     与既有 `fileOpGuardMessage` 共用同一条匹配判据，不留第二份"脏"定义）、
    //     `ui/keybinding-specs.ts` +142 B（序表进「资源管理器」分类）= +5,825 B ≈ 该读数差；
    //     三枚都**没新增 import**（新增 import 才会拽新文件进图）。本批三枚新模块
    //     `file-clipboard` / `file-ops-plan` / `file-ops-exec`，连同改大的 `FileTree`（+19 KB）
    //     与 `ProjectView`，全在 `import('./ProjectView')` 的懒边之下，一枚不进图。
    //     闸 **3,070 → 3,080**：读数正好压在 3,070 上等于零余量，按 `c000a24b` 那次的口径
    //     留一档给下一枚 KB 级改动（仍是读数进十）。⇒ 欠账照旧：下一枚进图模块须先挪一枚出去。

    //   - **真另存为批（2026-10-28，WS 欠账 E）**：读数 **199 文件 / 3,080 KB**——**零新进图模块**
    //     （文件数不动就是直接证据）。进图六枚、净 **+9,597 B ≈ 10 KB**（`totalKb` 是全图字节
    //     一次 round，故 9.4 KB 的增量落在 +10 这一档），逐枚按 git 现算：`ui/App.tsx` +5,742 B
    //     （`saveAs()` 编排与成功回调里的逐处迁移）、`kernel/src/io.ts` +1,070 B（`pickSavePath`
    //     透传层）、`ui/editor-groups.ts` +966 B（`migrateGroupPathsAfterSaveAs` 纯函数）、
    //     `plugin-api/src/io.ts` +774 B 与 `platform.ts` +665 B（additive 契约面：`pickSavePath?`
    //     可选方法 + "为什么这不是第四条域外通道"那段裁决注）、`bridge/tauri-bridge.ts` +380 B。
    //     六枚都**没新增 import**（新增 import 才会拽新文件进图）。刻意全在懒边之下、一枚不进图：
    //     新模块 `ui/file-save-as.ts`（13,509 B，App 里动态 `import()`）、`EditorPane.tsx` +6,402 B
    //     （`readBuffer`/`transferBuffer`/`snapshots`——实测本就不在图内）、`editor-model-pool.ts`
    //     +2,128 B 与 `editor-model-pool-instance.ts` +963 B、`ProjectView.tsx` +853 B、
    //     `keybinding-specs-commands.ts` +687 B（命令登记特意落**懒半**，不落 eager 那半）、
    //     以及调试面三枚（`dialog-policy` / `install-debug` / `web-host-transport`）。
    //     闸 **3,080 → 3,090**：读数又压在顶格上等于零余量，同上口径再留一档。
    //     ⇒ 欠账照旧：下一枚进图模块仍须先挪一枚出去；另存为这条链若还想把这 10 KB 还回去，
    //     办法是把 `App.tsx` 里的 `saveAs()` 编排整体挪进 `file-save-as.ts` 的懒面（未做，
    //     因为迁移回调要持 `App` 的七张账，挪走就等于把状态所有权外移）。
    //   - **B3c 补全/悬停搬家（2026-10-28，本批）**：读数 **199 文件 / 3,087 KB**（逐文件原始字节
    //     实测：上一笔真另存为批的 3,080 档 + 6,526 B ⇒ 进位到 3,087），**两枚闸都不动**
    //     （≤199 / ≤3,090；3,090 是上一笔抬的，本批一字未抬，余量 3 KB）。
    //     搬家本体对图是**零改动**——宿主删的四枚判据 `monaco/kojo2-{completion,completion-snippets,
    //     hover,event-sites}.ts`、改瘦的 `kojo2-providers.ts`、blank 四枚的 re-export
    //     （`kojo-completion-position.ts`）与新入包的四枚叶子全在懒边（见上方 LAU-1/D2 复核段），
    //     图内文件集**一枚未增未减**（199 就是直接证据）。本批图差逐笔按 git 现算：
    //     · `plugin-api/src/slots.ts` **+6,503 B**——契约 additive：`SlotServiceKind` 两枚新槽
    //       （completion / hover）、`EditorCompletionItemKind` 六档图标契约、悬停 `format` / `range`
    //       字段与逐档语义注（slots 是常驻契约面，开机页就值引它）；
    //     · `plugin-api/src/index.ts` **+23 B**——导出面随动一行。
    //     余量 3 KB。⇒ 欠账照旧：下一枚进图模块须先挪一枚出去。
    //   - **B3d 签名/格式化搬家（2026-10-28，本批）**：读数 **199 文件 / 3,089 KB**，
    //     **两枚闸都不动**（≤199 / ≤3,090）。**零新进图模块、零出图**：宿主删的
    //     `kojo2-enter.ts` 与改瘦的 `kojo2-signature.ts` / `kojo2-format.ts`、`register-dialects.ts`
    //     全在 `editor-global-providers → monaco 装配` 这条**懒边**之下——本树实测四处一枚
    //     都不在图上（逐文件扫描：图内 kojo2 语言面文件只有 `kojo-lang/src/constants.ts`）。
    //     ⚠ 任务书原以为"删 `kojo2-enter.ts` ⇒ 199 → 198、把文件闸从顶格变成留一档"：
    //     **实测该文件从未在图里**（只有测试 import 它），所以读数与闸都没动，本批**不抬不降**。
    //     KB 那一档的增量（3,087 → 3,089）全是图内既有文件：契约面 `plugin-api/src/slots.ts`
    //     的 `lineRange` 与桶里那行 `EditorFormattingLineRange`，加上变基并入的上游写域出路批。
    //     ⇒ 欠账照旧：下一枚进图模块须先挪一枚出去（余量 1 KB / 零文件余量）。
    //   - **B3e 引用/改名搬家（2026-10-29，本批）**：读数 **199 文件 / 3,088 KB**——**零新进图
    //     模块**，增量 **+941 B** 全在契约面（`slots.ts` +919：`EditorProjectFile` 与四处请求/
    //     结果字段及注；`index.ts` +21：导出面一行）。变基到当前 dev（`26950491`）后 dev 本体
    //     实测 **3,087 KB**，本批落地 **3,088 KB** ⇒ KB 闸维持 **3,090**（余量 2 KB）；
    //     文件闸不动（199）。
    //   - **B3f 同符号高亮/扩选搬家（2026-10-29，本批）**：读数 **199 文件 / 3,090 KB**——
    //     **零新进图模块**（两枚判据叶子只在插件侧；宿主两文件在懒边之下）。车道的初读是
    //     **3,089 KB / +646 B**，但那笔读数靠**删掉 `EditorLanguageServiceContribution` 的
    //     三态 / 多源口径头注（约 2.6 KB）**换来，且腿层仍写着"与头注逐字一致"⇒ 验收修正
    //     **恢复该头注的紧凑版（+1,179 B）**，读数 **3,089 → 3,090 KB**，**余量 0**。
    //     两枚闸维持 **≤199 / ≤3,090**：零新进图模块，本批**不抬闸**；但下一枚进图模块
    //     **必须先挪一枚出去**（欠账从"余 2 KB"变成"零余量"）。
    //   - **性能线整条并入（2026-10-29，17 条提交）**：读数 **199 文件 / 3,132 KB**——
    //     **零新进图模块**（199 就是直接证据）；净 **+42,167 B ≈ 41 KB** 全落在图内既有文件里，
    //     逐枚按「本树 vs `origin/dev` 同路径原始字节」实测：`erb-parser/src/references.ts` +11,661
    //     （语义着色按窗口取数——R3 的供方腿）、`eratw-adapter/src/family-index.ts` +4,077（家族名
    //     预解析）、`erb-parser/src/plugin.ts` +3,891、`plugin-api/src/slots.ts` +3,120（行窗口
    //     契约 + 语义请求 `range`）、`plugin-api/src/paths.ts` +2,873（归一化记忆 + 路径预折叠
    //     探针）、`erb-parser/src/semantic-tokens.ts` +2,276、`app/src/bridge/invoke.ts` +2,231、
    //     `kernel/src/io.ts` +2,141、`condition-extractor/src/offload.ts` +1,843、
    //     `app/src/ui/project-diagnostics.ts` +1,395、`kernel/src/storage.ts` +1,297、
    //     `plugin-api/src/platform.ts` +941、`erb-parser/src/offload.ts` +683、
    //     `erb-parser/src/undefined-name.ts` +587，其余 185 枚合计 ≈ +3.6 KB。
    //     闸 **3,090 → 3,140**：这 17 条（P0-2 冷开 / P0-3 检索与大文件 / 折叠拆闸 / A 批 / B 批）
    //     此前只在本地分支上跑，**首次并进主干**，字节差是一次到账，不是单批膨胀。
    //     ⇒ 欠账照旧：下一枚进图模块仍须先挪一枚出去（文件闸仍是顶格 199，零文件余量）。
    //   - **内存批 MEM-1/MEM-2（2026-10-29，本批）**：读数 **199 文件 / 3,141 KB**——
    //     **零新进图模块**（199 未动）；净 **+7,706 B** 全落在图内既有四个文件，逐枚实测：
    //     `kernel/src/io.ts` +3,730（文本缓存的空闲整表释放 + 观测出口）、
    //     `erb-parser/src/scanner.ts` +3,603（`detachString` 助手与出口留存闸）、
    //     `kernel/src/kernel.ts` +331（`project.closed` → 释放一行）、
    //     `erb-parser/src/references.ts` +42（两处 `detachString` 调用与一行 import）。
    //     ⇒ 闸 **3,140 → 3,145**（余量 4 KB）。抬这一档的理由：这批加的是**能力**不是注释堆——
    //     它把整库正文的隐式留存（约 −145 MB）与文本缓存的常驻（约 −218 MB）从堆上摘掉，
    //     代码本身必须留在图里；文件数一分未涨，说明没有偷偷多拽模块进来。
    //     欠账照旧：下一枚进图模块仍须先挪一枚出去（文件闸顶格 199）。
    //   - **内存批 MEM-4（2026-10-29，本批）**：读数 **199 文件 / 3,149 KB**——同样**零新进图
    //     模块**（199 未动）；净 **+8,355 B** 全落在图内既有三个文件，逐枚实测：
    //     `erb-parser/src/snapshot.ts` +5,267（解码期的同内容字符串去重表 + 结构普查
    //     `snapshotStats`）、`erb-parser/src/plugin.ts` +1,866（`retainedSnapshot` 镜像与
    //     两个量测出口）、`plugin-api/src/erb.ts` +1,222（两条 additive 可选调试方法）。
    //     ⇒ 闸 **3,145 → 3,150**（余量 1 KB）。抬这一档的理由与上一批同构：加的是**能力**，
    //     而且直接换到堆上——去重表把 772,329 个重复字符串实例（31.3 MB）压到 16.3 MB，
    //     热载稳态 **297.3 → 271.8 MB**。量测出口本身也是能力：没有它，这一批的靶子是
    //     "索引总量 − byName" 推出来的（推错了 145 MB），详见 PITFALLS 259。
    //     欠账照旧：下一枚进图模块仍须先挪一枚出去（文件闸顶格 199）。
    //   - **内存批 MEM-5（2026-10-29，本批）**：读数 **199 文件 / 3,160 KB**——同样**零新进图
    //     模块**（199 未动）；净 **+11,362 B** 只落在图内一枚文件：
    //     `condition-extractor/src/snapshot.ts` +11,362（列式依赖表：15 个 TypedArray + 4 个
    //     字符串池的建表/物化两段，加上 v6 读数注）。同批 `tests/snapshot.test.ts` +1,803 是
    //     测试文件，不进开机图。
    //     ⇒ 闸 **3,150 → 3,162**（余量 2 KB）。抬这一档的理由与前两批同构：加的是**能力**，
    //     而且直接换到堆上——把 21.2 万条依赖的元组（79 万个 JSArray + 57 万份可去重字符串）
    //     压成一张 11.4 MB 的列式表，热载稳态 **272.4 → 203.1 MB（−69.3 / −25.4%）**，
    //     其中本插件 105.8 → 36.5 MB。文件数一分未涨。
    //     欠账照旧：下一枚进图模块仍须先挪一枚出去（文件闸顶格 199）。
    //   - **B3j 一键迁移 code action 判据搬家（2026-10-30，本批）**：读数 **199 文件 / 3,162 KB
    //     不动**——**零新进图模块**（判据叶子 `@kojo/kojo-lang/code-actions` 只在插件供方侧，
    //     宿主那枚安装器仍在 `editor-global-providers → monaco 装配` 的懒边之下）。宿主删掉的
    //     判据与新增的槽查询都在懒边内 ⇒ 两枚闸维持 **≤199 / ≤3,162**，**不抬不降**。
    //   - **内存批 MEM-6（2026-10-30，本批）**：读数 **199 文件 / 3,175 KB**——同样**零新进图
    //     模块**（199 未动）；净 **+12,885 B** 全落在图内既有三枚文件，逐枚实测：
    //     `erb-parser/src/snapshot.ts` +12,288（候选记号集的哈希化：`hashToken` + 一套
    //     base64 编解码 + v11→v12 的免费迁移 + 版本表准入位）、
    //     `erb-parser/src/plugin.ts` +524（名录对称差的哈希集算一次、逐文件复用）、
    //     `plugin-api/src/erb.ts` +73（`candidateChars` → `candidateHashes` 的统计位）。
    //     ⇒ 闸 **3,162 → 3,178**（余量 3 KB）。抬这一档的理由与前几批同构：加的是**能力**，
    //     而且直接换到堆上——每文件 16,968,188 字符的候选串（两字节 ⇒ **32.0 MB**，消融实测）
    //     压成 1,703,214 枚 32 位哈希（**6.5 MB**），热载稳态 **202.9 → 171.7 MB（−31.2 / −15.4%）**。
    //     文件数一分未涨。
    //     欠账照旧：下一枚进图模块仍须先挪一枚出去（文件闸顶格 199）。
    //   - **ERB-VOCAB 架构债批（2026-10-30，本批）**：读数 **199 文件 / 3,175 KB**
    //     （3,250,825 B）——两枚闸**不抬**（≤199 / ≤3,178）。控制流配对表从插件
    //     `erb-parser/src/scanner.ts` 上提到非插件库包 `@kojo/erb-vocab`（库 `@kojo/erb-lang`
    //     不再 import 插件包），新叶子 `erb-vocab/src/control-flow.ts` 进图、`scanner.ts` 减重；
    //     文件数一分未涨的原因：按台账"下一枚进图模块须先挪一枚出去"的口径腾了一枚——
    //     `erb-parser/src/did-you-mean.ts`（102 行纯函数、唯一调用方是 `undefined-name.ts`）
    //     并入 `undefined-name.ts`，判据与用例一字未改。
    //   - **B5b 第一步（2026-10-30，本批）**：读数 **199 文件 / 3,175 KB 不动**——删的两枚
    //     （`monaco/kojo2-symbols.ts` 164 行、`monaco/kojo2-inlay.ts` 155 行）都只在**懒边**
    //     （`editor-global-providers → monaco 装配`）之下，从不在开机图里；全图字节数与上一档
    //     逐字相同就是直接证据。两枚闸维持 **≤199 / ≤3,178**，**不抬不降**。
    //   - **内存批 MEM-7（2026-10-30，本批）**：读数 **199 文件 / 3,182 KB**（3,258,563 B）——同样
    //     **零新进图模块**（199 未动）；净 **+7,428 B** 全落在图内既有三枚文件，逐枚实测（本树 vs
    //     `origin/dev` 同路径原始字节）：`erb-parser/src/snapshot.ts` +4,817（v13 的扁平引用流水：
    //     形态注、`isRefsFlat` / `refsToFlat` 与 v12 的免费迁移、版本表准入位）、
    //     `erb-parser/src/references.ts` +2,479（`REF_STRIDE` 布局注 + `forEachRef` 唯一出口，
    //     `scanFileRefs` 由"一条一枚四元组"改成扁平 push）、
    //     `erb-parser/src/semantic-tokens.ts` +132（引用腿改走 `forEachRef`）。
    //     ⇒ 闸 **3,178 → 3,184**（余量 2 KB）。抬这一档的理由与前几批同构：加的是**能力**，
    //     而且直接换到堆上——341,779 条引用原先一条一枚 `[name, line, column, kind]`
    //     （JSArray 头 + FixedArray 底层，≈69 B/枚），消融实测 **29.1 MB**；摊成每文件一枚
    //     扁平数组后只剩 3,971 枚数组、4 格里 3 格是内联 Smi ⇒ 热载稳态
    //     **171.7 → 153.4 MB（−18.3 / −10.7%）**、索引就绪 **158.8 → 140.5 MB**。
    //     文件数一分未涨。
    //     读数口径留一句：闸读数相对上一档 **+7,738 B**、逐文件合计 +7,428 B，**残差 310 B
    //     不追**——上一档那 3,175 KB 是另一分支的落账值，不是本树在 `origin/dev` 上的重测值；
    //     本批只对"本树 vs `origin/dev`"这一对做逐字节归因，闸看的是绝对值。
    //     欠账照旧：下一枚进图模块仍须先挪一枚出去（文件闸顶格 199）。
    //   - **内存批 MEM-9（2026-10-30，本批）**：读数 **199 文件 / 3,185 KB**（3,261,066 B）——
    //     同样**零新进图模块**（199 未动）；净 **+2,503 B** 只落在图内一枚文件：
    //     `erb-parser/src/snapshot.ts`（`aggregateIndex` 里 `byName` 首条定义改 `[ref]` 字面量
    //     ＋ `makeRef` 的实测注：三条形状路线 33.2 / 35.7 / 32.8 MB）。
    //     ⇒ 闸 **3,184 → 3,188**（余量 3 KB）。这一档与以往不同：**代码多花 2.5 KB，换 13.4 MB 堆**——
    //     空字面量 `[]` push 一枚会让 V8 把容量按 `需求 + 16` 重分配（1 槽 → 17 槽，底层 152 B vs 24 B），
    //     而 110,049 个名字里 110,043 个只有一条定义。热载稳态 **153.4 → 140.0 MB**、索引就绪
    //     **140.5 → 127.1 MB**（与隔离探针的 −13.5 MB 逐字对上）。
    //     欠账照旧：下一枚进图模块仍须先挪一枚出去（文件闸顶格 199）。
    //   - **B5b 余项·第二步（2026-10-30，本批）**：读数 **199 文件 / 3,184 KB**
    //     （3,260,513 B）——两枚闸维持 **≤199 / ≤3,188**，不抬。删掉的两枚零调用安装器里，
    //     `ui/kojo2-project-scan-adapter.ts` 的 `installKojo2ProjectScan` 在图内（`App.tsx`
    //     静态 import 同文件的 `createLazyKojo2ProjectOptions`），**−553 B** 就是这一笔；
    //     `monaco/kojo2-callhierarchy.ts` 的 `installKojo2CallHierarchyProvider` 只在
    //     `ui/call-hierarchy.ts` 的动态边上、不在图里。文件数零变化（199 未动，无整文件删除）。
    //   - **2.0 源文进扫描清单（2026-10-30，本批）**：读数 **199 文件 / 3,185 KB**
    //     （3,261,951 B，较上批 +1,438 B = `project-scan-schedule.ts` 新判据与注释）——
    //     两枚闸维持 **≤199 / ≤3,188**，不抬。零新进图模块（`isKojo2Path` / `pkey` 本就在
    //     该文件的 import 里）；修的是"ERB 索引就绪 ⇒ 2.0 文件从不被列举"⇒ 未打开的
    //     `.kojo2` 进不了 `kojo2ProjectIndex`、跨文件转定义只在打开过的文件里生效。
    //   - **内存批 MEM-10~14（2026-10-30，本批，五个子任务并行）**：读数 **199 文件 / 3,202 KB**
    //     （3,278,930 B）——同样**零新进图模块**（199 未动）；净 **+16,979 B**，逐枚实测后
    //     **只落在图内两枚文件**：`erb-parser/src/snapshot.ts` +13,450（v14：形参/声明/标签
    //     摊成扁平流水 + `forEachParam/Dim/Label` + v13 免费迁移）、
    //     `condition-extractor/src/snapshot.ts` +3,529（条件壳改成"数据属性字面量 + 共享访问器"，
    //     根因注 + WeakMap 惰性状态）。另五枚改动（`app/src/monaco/*` 三枚、`convention-linter`
    //     两枚，合计 +7,135 B）**都不在开机图上**——这正是"逐文件点名"的用处：先算总量再对账，
    //     对不上就说明有文件在懒边里。
    //     ⇒ 闸 **3,188 → 3,204**（余量 3 KB）。这一档同样是"代码多花 17 KB、换 7.7 MB 堆"：
    //     热载稳态 **140.0 → 132.3 MB**、索引就绪 **127.1 → 120.6 MB**。
    //     欠账照旧：下一枚进图模块仍须先挪一枚出去（文件闸顶格 199）。
    //   - **B3 语义收口（2026-10-30，本批）**：读数 **199 文件 / 3,204 KB**（3,281,250 B）——
    //     零新进图文件（199 未动），净 **+882 B**（相对 3,280,368 B），只落在
    //     `plugin-api/src/slots.ts`（捕获快照两格 + 类别名放宽；注释压掉约 1.2 KB）与
    //     `ui/editor-global-providers.ts`（宿主预取）。**更正上一版落账**：着色判据本体
    //     `kojo-lang/src/semantic.ts` 不在开机图（monaco 层是懒边，图里只有 `constants.ts`）。
    //     两枚闸维持 **≤199 / ≤3,204**，**不抬**（余量约 1.6 KB）。
    //   - **内存批 MEM-15~17（2026-10-30，本批，三路并行 + 量具一路）**：读数 **199 文件 /
    //     3,223 KB**（3,299,843 B = 3,281,250 + 18,593）——零新进图模块（199 未动）；
    //     逐文件对账**精确相等**，且全部落在图内四枚：
    //     `erb-parser/src/snapshot.ts` +14,143（v15：函数摊成扁平流水 `FN_STRIDE` + 候选哈希
    //     32→16 位 + v14 免费迁移）、`erb-parser/src/plugin.ts` +165（`candidateHash` 单一哈希口）、
    //     `condition-extractor/src/snapshot.ts` +2,162（`__defineGetter__` + 零依赖壳数据属性）、
    //     `kernel/src/encoding.ts` +2,123（`normalizeEol/applyEol/reconstructEol` 去 ConsString）。
    //     ⇒ 闸 **3,204 → 3,225**（余量 2 KB）。这一档是"代码多花 18 KB、换同一语料 A/B 热载
    //     −6.1 / −6.4 / −12.9 MB（索引 / idle / 稳态；4,258 文件口径，见 STATE 该行）"：函数流水 −3.37 MB、
    //     候选哈希 6.5→3.6 MB、文本缓存 3× 绳索消除、条件壳装载回收费 −5.4 ms。文件闸维持 199（顶格）。
    //   - **ERB 定义判据折回常驻插件（2026-10-30，本批）**：读数 **199 文件 / 3,232 KB**
    //     （3,309,352 B = 3,299,843 + 9,509）——文件数零变化，净增逐枚点名：`symbols.ts`
    //     +7,217（`#DIM` / `$` 标签的落点判据）、`plugin.ts` +1,727（三腿合流与槽注册）、
    //     `index.ts` +558（宿主经本包读同一批函数）、`references.ts` +7。为什么躲不开：
    //     `erb-parser` 在 `bootstrap.ts` 常驻，判据只有住这里才能让宿主"不认识 ERB"；
    //     住 `@kojo/erb-lang/definition` 会把整包（含 32 KB `highlight.ts`）拖上首屏
    //     （前两版实测 201 文件 / 3,230 KB）。⇒ 闸 **3,225 → 3,234**（余量约 2 KB；文件闸仍 199）。
    //   - **B3 收口最后一格·文档级诊断进槽（2026-10-30，本批）**：读数 **199 文件 / 3,232 KB**
    //     （3,309,497 B = 上一档 + 145）——同样**零新进图文件**（199 未动）；净 **+145 B**
    //     逐枚对账只有两处：`plugin-api/src/slots.ts` +142（`LineDecoration.endLine` 一格：
    //     2.0 编译诊断的 span 可跨行，Monaco marker 原生支持多行区间；缺这一格只能塌到起始行）
    //     与 `ui/kojo2-project-analysis.ts` +3（注释里判据的落点改名）。
    //     **判据搬家对图面零增减**是另一半证据：搬进包的两枚（`kojo-lang/src/diagnostics.ts` /
    //     `diagnostic-result.ts`）与删掉的两枚宿主文件（`monaco/kojo2-diagnostics.ts` /
    //     `ui/kojo2-expand-compile.ts`）**都不在开机图上**（monaco 装配是懒边），图里既没多也没少一个文件。
    //     两枚闸维持 **≤199 / ≤3,234**，**不抬**（余量约 2.6 KB）。
    //   - **ERB 改名判据进常驻插件（2026-10-30，LAU-4 改名腿）**：读数 **199 文件 / 3,254 KB**
    //     （3,331,662 B = 3,309,497 + 22,165）——文件数零变化（199 未动）；净增**逐枚对账精确相等**，
    //     全落在图内五枚：`erb-parser/src/symbols.ts` +14,556（改名判据：取词 / 索引命中 /
    //     `$` 标签作用域 / 反向索引全集 / 跨语言全或无；并回 symbols 是为了守住 199 文件闸——
    //     单开 `rename.ts` 会多一枚进图模块）、`plugin-api/src/slots.ts` +5,453（`renameTarget` /
    //     `rename` 两枚成员与 `EditorRenameEdit.occurrenceKind` 契约）、`erb-parser/src/plugin.ts`
    //     +1,446（两条腿注册与段头）、`erb-parser/src/index.ts` +481（宿主 / 测试经包读同一批函数）、
    //     `plugin-api/src/index.ts` +229（契约再导出）。**宿主 `monaco/erb-rename.ts` −9,340 B 不进图**
    //     （monaco 装配是懒边）——这正是"判据全在图内、宿主只剩翻译"的账面形态。
    //     ⇒ 闸 **3,234 → 3,254**（余量约 0.4 KB；文件闸仍 199）。这一档加的是**能力**：
    //     改名（函数名 + `$` 标签）从此走 `ui.editor.languageService` 槽，宿主不认识 ERB；
    //     欠账照旧：下一枚进图模块仍须先挪一枚出去（文件闸顶格 199）。
    //   - **LAU-4 补全腿第二批·判据进常驻插件（2026-10-31，本批）**：读数 **199 文件 /
    //     3,318 KB**（3,397,714 B = 3,331,662 + 66,052）——补全的四枚判据（snippet / labels /
    //     families / declared）从宿主搬进插件，**文件数闸仍是 199**：新增两枚进图模块
    //     `erb-parser/src/completion.ts`（+40,063，本批新文件；含"标签 / `#DIM` 缓冲区扫描"
    //     从宿主并进来的那两枚）与 `kojo-vocab/src/engine.ts`（+19,479，只取
    //     `ENGINE_VARIABLE_FAMILIES`；它自己只 import 类型），
    //     于是**并掉同等两枚旧进图模块**：`erb-parser/src/document-symbols.ts`（2,527）并入
    //     `structure.ts`、`erb-parser/src/index-roots.ts`（4,529）并入 `index-state.ts`
    //     （两个并入目标各自只被 `plugin.ts` / 包桶引用，合并后判据与用例一字未改）。
    //     为什么躲不开：`@kojo/erb-lang` 的补全判据叶子会拖 10~12 枚 / 164~176 KB 上首屏
    //     （`completion-context` 实测 +10 文件，`completion-members` +12），文件闸必炸；
    //     `erb-parser` 常驻，判据只有重新落在这里才既不进懒边也不拖桶。
    //     逐枚字节归因（本树 vs `origin/dev` 同路径 `git cat-file -s`；新文件从 0 起算）：
    //     新增 `completion.ts` +40,063、`kojo-vocab/src/engine.ts` +19,479；
    //     合并净额 `structure.ts` +2,966 / `index-state.ts` +5,056 − 删掉 2,527 / 4,529 ⇒ +966；
    //     `erb-parser/src/plugin.ts` +1,493（槽注册与四腿合流）、`erb-parser/src/index.ts`
    //     +1,438（宿主 / 测试经包读同一批函数，含两枚缓冲区扫描的再导出）；契约面
    //     `plugin-api/src/erb.ts` +1,722（空白类与刚体名判据）、`slots.ts` +574（第 13 档
    //     `reference`）、`index.ts` +317（再导出）。
    //     合计 **+66,052 B，与全图增量精确相等**（宿主 `monaco/erb-completion-*.ts` 五枚
    //     净额在懒边之下、不在图里，所以不进这笔账）。
    //     ⇒ 闸 **3,254 → 3,319**（余量约 1.2 KB；文件闸仍 199）。这一档加的是**能力**：
    //     补全判据从此住插件（宿主只做"请求 → 契约 → Monaco 形状"）；欠账照旧：
    //     下一枚进图模块仍须先挪一枚出去（文件闸顶格 199）。
    //
    //   - **ERB 调用层级判据进常驻插件（2026-10-31，LAU-4 调用层级腿）**：读数 **199 文件 /
    //     3,332 KB**（3,412,149 B = 3,397,714 + 14,435，变基到补全腿之后重测）——文件数零变化
    //     （199 未动）；净增
    //     **逐枚对账精确相等**，落在图内**六枚**：`erb-parser/src/symbols.ts` +6,262（调用层级
    //     三条腿：入边剔 `definition` / 出边只认 `call` / 所属函数反查 `enclosingAt` 兜底）、
    //     `plugin-api/src/slots.ts` +4,348（`callHierarchy` 请求 / 结果 / 节点 / 调用点四形状）、
    //     `erb-parser/src/plugin.ts` +3,040（槽供方 + 段头）、`erb-parser/src/index.ts` +405
    //     （宿主 / 测试经包读同一批函数）、`plugin-api/src/index.ts` +276（契约再导出）、
    //     `ui/shell-overlays.ts` +104（面板依赖从 `functionAt` 换成槽贡献表——宿主本来就是
    //     开机图里的装配点，这一格只有两行接线）。
    //     **宿主 `monaco/erb-call-hierarchy.ts` −7,561 B 不进图**（monaco 装配是懒边），
    //     另五枚宿主改动（`erb-callhierarchy-provider` −527、`kojo-language-service-legs` +2,324、
    //     `CallHierarchyOverlay` +1,821、`language-capabilities` +83、`monaco/*` 其余）同样不在图上
    //     ——"判据全在图内、宿主只剩翻译"的账面形态与改名腿同款。新增测试
    //     `erb-parser/tests/call-hierarchy.test.ts`（+11,797 B）不在首屏（测试不进图）。
    //     ⇒ 闸 **3,319 → 3,332**（余量约 0.4 KB；文件闸仍 199）。
    //
    //   - **ERB-PARITY G3（implementation 槽腿，2026-10-31）**：读数 **199 文件 / 3,337 KB**
    //     （3,416,904 B；base 3,412,293 B，比上一笔台账的 3,412,149 多 144 B —— 那一格是
    //     上一笔之后另一条 dev 提交落在图内既有文件里的字节，本笔按本树实测重算）。
    //     **零新进图模块**（199 未动）。净 **+4,611 B** 全落在图内三枚，逐枚按
    //     「本树 vs `origin/dev` 同路径 `git cat-file -s`」实测：
    //     `plugin-api/src/slots.ts` **+3,904**（`implementation` 请求 / 结果两形状 + 两枚联合的
    //     末尾成员 + 契约头注）、`plugins/erb-parser/src/plugin.ts` **+525**（`provideErbDefinition`
    //     同时答 definition / implementation，产出 kind 跟随请求）、
    //     `plugin-api/src/index.ts` **+182**（契约再导出）。宿主那三枚改动
    //     （`ui/editor-global-providers.ts` +3,575、`monaco/kojo-definition.ts` +461、
    //     `monaco/erb-implementation.ts` +1,471）与 `monaco/language-registry.ts` +1,012
    //     **都不在开机图里**（monaco 装配在懒边），`ui/workspace-symbols.ts` +2,639 同理
    //     ——所以这笔账只有 4,611 B。
    //     ⇒ 闸 **3,332 → 3,337**（余量约 0.2 KB；文件闸仍 199）。这一档加的是**能力**：
    //     `Ctrl+F12` 从"借 definition 那条请求"变成一条自己点名的槽腿（kojo2 不点名 ⇒ 不挂，
    //     矩阵里如实记 `{ exempt }`）。欠账照旧：下一枚进图模块仍须先挪一枚出去（文件闸顶格 199）。
    //
    //   - **`#DIM` 家族正则上提（2026-10-31，投影单源修复批）**：读数 **199 文件 / 3,338 KB**
    //     （3,417,916 B = 3,416,904 + 1,012）——零新进图文件；`DIM_RE` / `DIM_MODIFIERS` 从
    //     `erb-parser/src/scanner.ts` 上提到 `@kojo/erb-vocab/control-flow`（构建期投影脚本
    //     `gen-erb-structure.mjs` 早已按那个落点抽正则，插件侧却还各自留着一份 ⇒ 投影闸恒红）。
    //     逐枚：`erb-vocab/src/control-flow.ts` +823（两枚正则与落点注）、
    //     `erb-parser/src/scanner.ts` +189（改成 import + 落点注）。宿主
    //     `monaco/erb-dim-navigation.ts` 的字面 NUL 改 `\u0000` 转义（+5 B，懒边不进图）。
    //     ⇒ 闸 **3,337 → 3,338**（余量约 0.2 KB；文件闸仍 199）。

    //   - **内存批 MEM-19 / MEM-20（2026-10-30，本批，`byName` 列式化）**：读数 **199 文件 /
    //     3,350 KB**（3,430,610 B = 上一条 3,417,916 + 12,694，**rebase 前在旧基底上是 +12,695**
    //     ——两次独立测量差 1 B，说明这笔账只落在本批改的那几枚文件上）——**零新进图模块**（199 未动）。
    //     台账先记一次踩空：查找表原先按独立模块 `plugin-api/src/erb-function-lookup.ts`
    //     （10,386 B）写，`index.ts` 一导出就进图 ⇒ 文件闸顶到 **200**。并回 `erb.ts`
    //     （与 `ErbFunctionRef` 同源）后回到 199，代价是 `erb.ts` 一笔 **+13,327 B**。
    //     逐文件对账（图内五枚）：`plugin-api/src/erb.ts` +13,327（查找表本体 + `byName`
    //     契约注释 + "闭包作用域不等于可回收"那条坑注）、`plugin-api/src/index.ts` +422
    //     （两条导出与理由）、`erb-parser/src/snapshot.ts` **−1,232**（`makeRef` 与 `byName`
    //     组装循环换成 `buildFunctionLookup` 回调喂数，净删）、`workspace-symbols.ts` +221
    //     （`keys()` + `defsOf()` 两段式与理由）、其余三枚合计 −28（`.get()` 换口子）。
    //     另 `ui-condition-matrix/src/workspace-index.ts` +395、`erafl-adapter/src/conventions.ts`
    //     +232 与 app 侧五枚**都不在开机图**（懒边）——逐文件点名后总和与总量差 24 B（KB 取整）。
    //     ⇒ 闸 **3,338 → 3,352**（余量 2 KB）。这一档是"代码多花 12 KB、换同一语料 A/B 热载
    //     **稳态 126.5 → 115.4 MB**（−11.1 / −8.8%，见 STATE 该行）"。
    //
    //   - **LAU-4 ERB 查引用进槽（2026-10-31，引用腿批）**：读数 **199 文件 / 3,356 KB**
    //     （3,436,998 B = 上一条 3,430,610 + 6,388）——**零新进图文件**（199 未动）。
    //     逐枚（图内只有插件三枚，其余删改全在懒边）：`erb-parser/src/symbols.ts` **+5,392**
    //     （`erbReferencesAt` 三腿合一 + `$` 标签作用域判据从宿主折进来）、
    //     `erb-parser/src/plugin.ts` **+955**（`references` 槽供方与语言门）、
    //     `erb-parser/src/index.ts` **+41**（导出）。宿主五枚的净减
    //     （`erb-label-navigation.ts` −6,263 / `erb-dim-navigation.ts` −3,942 /
    //     `find-references.ts` −413 / `languages.ts` +673 / `editor-global-providers.ts` +1,856）
    //     **都不在开机图里**（monaco 装配在懒边）。
    //     ⇒ 闸 **3,352 → 3,356**（余量约 0.2 KB；文件闸仍 199）。这一档是能力：
    //     ERB 的"查找引用"从此与 kojo2 走同一槽，跨文件那条腿由宿主随请求递索引快照。
    //   - **ERB 悬停判据进槽（2026-10-31，ERB-PARITY G1 · 悬停腿批）**：读数 **199 文件 /
    //     3,412 KB**（3,493,949 B）——文件数零变化（**199 顶格**：两枚旧进图模块并回既有文件，
    //     没有新增进图模块）。逐枚按「本树 vs `origin/dev` 同路径 `git cat-file -s`」实测，
    //     图内只有**五枚**（其余改动全在懒边）：
    //     `erb-parser/src/completion.ts` **+27,446**（六路悬停判据整块搬入：变量 / 系统函数 /
    //     指令编号 / 位号 / 函数索引 / `#DIM` 声明与原生标记；另含 `byName` 列式口子
    //     `.get()` → `.defsOf()` 的一行对齐）、`erb-parser/src/symbols.ts` **+14,525**
    //     （`usage-lens.ts` 与 `workspace-symbols.ts` 两枚模块的判据并入——`usageLenses` /
    //     `workspaceSymbolsInIndex`；并入时同步采了 dev 的 `keys()` + `defsOf()` 两段式）、
    //     `erb-parser/src/plugin.ts` **+3,732**（`erb-hover` 槽供方、段头与行上注解的落点注）、
    //     `erb-parser/src/instructions.ts` **+3,571**（指令名反查判据从宿主搬入）、
    //     `erb-parser/src/index.ts` **+284**（宿主 / 测试经包读同一批函数）。
    //     两枚被并掉的图内模块同时消失：`erb-parser/src/usage-lens.ts` **−7,162**、
    //     `erb-parser/src/workspace-symbols.ts` **−7,185**（字节进了 `symbols.ts`，所以上面
    //     那笔 +14,525 是并入后的净额）。**宿主 `monaco/kojo-hover.ts` −508 行 / −7,xxx B 与
    //     `monaco/kojo-hover-marks.ts` 整枚删除都不在图里**（monaco 装配在懒边），这正是
    //     "判据全在图内、宿主只剩请求与形状翻译"的账面形态。合计 **+49,558 B**（五枚净额；
    //     台账口径与上一条相同：只算现图内的五枚，被并掉的两枚不在现图）。
    //     ⇒ 闸 **3,356 → 3,412**（余量约 0.06 KB；文件闸仍 199）。这一档加的是**能力**：
    //     ERB 悬停从此由 `ui.editor.languageService` 的 `erb-hover` 供方作答，宿主
    //     `installHover` 只剩 kojo1 那枚旧桥；欠账照旧：下一枚进图模块仍须先挪一枚出去
    //     （文件闸顶格 199）。
    //
    //   - **LAU-4 ERB 补全余项进槽（2026-10-31，补全腿批）**：读数 **199 文件 / 3,455 KB**
    //     （3,537,725 B = 上一条 3,493,949 + 43,776）——**零新进图文件**（199 未动）。
    //     逐枚按「本树 vs `origin/dev` 同路径 `git cat-file -s`」实测，图内六枚（其余全在懒边）：
    //     `plugins/erb-parser/src/completion.ts` **+34,624**（十一源候选判据收成插件侧一份）、
    //     `plugin-api/src/slots.ts` **+5,009**（补全事实输入位 additive：变量 schema / 字典 /
    //     调用协议 / 指令表 / 系统函数别名 / `#DIM` 与标签名 / 项目函数名，全部可选）、
    //     `plugin-api/src/erb.ts` **+3,533**（事实类型与空白字符类收口）、
    //     `plugin-api/src/index.ts` **+265**（导出）、`plugins/erb-parser/src/plugin.ts` **+348**
    //     （供方与语言门）、`plugins/erb-parser/src/index.ts` **−3**（导出改指）。
    //     宿主九枚（`erb-completion-facts.ts` +9,959 新文件、`slot-service-providers.ts` +4,613、
    //     `language-registry.ts` +2,233、`languages.ts` +1,409、`erb-completion.ts` −478 等）
    //     **都不在开机图里**（monaco 装配与组合根在懒边）。
    //     ⇒ 闸 **3,412 → 3,455**（余量约 0.1 KB；文件闸仍 199）。这一档是能力：ERB 补全的
    //     候选从"宿主 11 源自装配 + 插件答 4 facet"变成"插件一份判据 + 宿主现取事实"，
    //     拼音可检索键与触发字符改为 descriptor 点名（收口不再按语言 id 分支）。
    //   - **性能线并入主干（2026-10-31，`b/workbuddy/1029-perf-trunk` 27 条提交里 13 条未落）**：
    //     读数 **199 文件 / 3,493 KB**（3,576,406 B = 上一条 3,537,725 + 38,681）——**零新进图
    //     文件**（199 未动）。逐枚按「现树 `stat` vs `origin/dev` 同路径 `git cat-file -s`」实测，
    //     图内共**九枚**：`erb-parser/src/offload.ts` **+21,988**（R4b 批量诊断任务
    //     `erb.semanticDiagnosticsBulk`＋跨文件上下文编码＋**合并出口并入**，见下）、
    //     `app/src/ui/project-diagnostics.ts` **+15,164**（C 批遗留：多块并行派发、在飞窗口、
    //     每块 128 上限）、`erb-parser/src/folding.ts` **+5,263**（折叠单源判据）、
    //     `plugin-api/src/slots.ts` **+3,302**（R4b bulk 载荷与 `EditorDecoratorContribution.bulk`
    //     additive 契约）、`erb-parser/src/arity.ts` **+945**（`agreedParamsOf` 从 `arityParamsOf`
    //     里抽出来给批量腿复用同一条判据）、`erb-parser/src/index.ts` **+495**、
    //     `app/src/ui/project-scan-schedule.ts` **+297**、`plugin-api/src/index.ts` **+59**、
    //     `erb-parser/src/plugin.ts` **−9,004**（语义诊断收集器整块搬走）。九枚合计 38,509 B，
    //     与闸取数差 172 B（登账用现树 `stat`、闸用图工具自己的取数，同一文件两条口径的微小差）。
    //     台账记一笔踩空：收集器原本在独立模块 `semantic-diagnostics.ts`（性能线 R4b 为破
    //     `plugin.ts ↔ offload.ts` 的模块环而拆出来的），并进主干后它是**第 200 枚进图模块**
    //     ⇒ 文件闸顶到 200。它的消费者只有两处（本文件的装饰贡献 + `offload.ts` 的批量任务），
    //     于是**并回 `offload.ts`**（`plugin.ts` 本来就在 import 它，环不存在），文件闸回到 199。
    //     ⇒ 闸 **3,455 → 3,493**（余量约 0.2 KB）。这一档是能力：整项目扫描的语义诊断从
    //     "逐文件 × 三腿" 变成 "一批文件一次派发 / 跨文件上下文每轮只序列化一次"
    //     （真语料 400 文件主线程 7,231.6 ms → 36.9 ms），外加折叠单源（首解 186.4 → 86.7 ms）。
    // 读数随跑随打（同 `styles-split.equivalence` E 闸的口径）：闸绿时也能从日志拿到现值，
    // 交付回执不必靠人肉复算。

    //   - **E 批·R6 快照落盘屏障（2026-10-31）**：读数 **199 文件 / 3,501 KB**
    //     （3,584,673 B = 上一条 3,576,406 + **8,267**）——**零新进图文件**（199 未动）。
    //     逐枚按「现树 `stat` vs `HEAD` 同路径 `git cat-file -s`」实测，图内共**六枚**：
    //     `kernel/src/storage.ts` **+3,052**（在途写登记表 + `flush()` + `StorageFlushReport`）、
    //     `app/src/ui/project-close.ts` **+1,677**（屏障接线 + 没等到时那句人话，两条退出路径共用）、
    //     `app/src/ui/window-close-guard.ts` **+1,497**（`beforeClose` + 桥的 `close()`：
    //     无脏也要先拦一下、等完再由守卫自己关）、`app/src/ui/App.tsx` **+1,049**
    //     （`kernelRef` + 接线）、`kernel/src/kernel.ts` **+965**（`flushStorage?` additive、
    //     `stop()` 末尾补等一拍）、`kernel/src/index.ts` **+27**（类型导出）。
    //     六枚合计 **8,267 B**，与闸取数**逐字节相等**（这一条难得对得这么齐，记一笔）。
    //     ⇒ 闸 **3,493 → 3,501**。这一档是**行为**不是能力：插件侧的写一律
    //     `void storage.set(...)`（索引快照 42.68M 码元 / 落盘 54.66 MB / 写窗口实测 0.6s 起），
    //     关窗与关项目两处原来都没人等它，进程一走整轮索引白算。文件闸仍 199 ⇒
    //     下一枚**新**进图模块依旧必须先挪一枚出去；本条只吃既有六枚里的字节。
    //
    //   - **家族锚点搜索死循环修复（2026-10-31，`c28fed2c`）**：读数 **199 文件 / 3,502 KB**
    //     （3,586,093 B = 上一条账面 3,584,673 + 1,420）——**零新进图文件**（199 未动）。
    //     逐枚按「现树 `stat` vs `0b86f3af` 同路径」实测，图内**只有一枚**变化：
    //     `plugins/eratw-adapter/src/family-index.ts` **+1,329 B**（锚点搜索退到 k=0 后
    //     `while` 没有推进出口、索引一完成就原地空转整台编辑器卡死的修复；
    //     `c28fed2c` 该文件 17 行改动）。另 91 B 是上一条**登账口径**的尾差：上一条账面
    //     3,584,673 是"逐枚增量累加"（3,576,406 + 8,267），而现树实测上一条的树是
    //     3,584,764——91 B 与本次改动无关，本条按实测值记账。
    //     ⇒ 闸 **3,501 → 3,502**。口径注意：闸比的是取整后的 `totalKb`，3,502 KB 对应
    //     3,586,048 B，现树 3,586,093 B 已**越过该字节线 45 B**、靠 `Math.round` 才落回
    //     3,502；翻到 3,503 只需再涨 467 B。下一笔进图字节必红，届时照 PITFALLS 278
    //     逐文件点名再抬。

    //   - **指令词表下沉批（2026-11-01，本批）**：读数 **199 文件 / 3,502 KB**（3,586,093 B）——
    //     **本批对图零字节零文件**（逐文件与 HEAD 对账：图内一枚不差）：判据下沉进包叶
    //     `erb-vocab/src/directives.ts`，而引它的宿主 monaco 文件全在懒边 ⇒ 不落本图；删掉的
    //     宿主 `monaco/erb-directives.ts` 本就不在图里；全表物化落 `erb-highlight-words.ts`
    //     （同在懒边）；插件与契约面一字未动。**红是本批开局就在 dev 上的**：上一笔台账的
    //     3,501 落在 `791fa93e`，其后的 `c28fed2c`（家族锚点死循环修复）把图内
    //     `eratw-adapter/src/family-index.ts` 涨了 **+1,329 B**（实测 3,584,764 → 3,586,093，
    //     同尺现树重测量得），KB 顶过闸一档而台账未随钉。**闸按 A2 批"把上游已落地的红修回绿"
    //     的先例随现读数 3,501 → 3,502**（不放宽成员断言，余量 0）；文件闸仍 199 顶格，
    //     "下一枚进图模块须先挪一枚出去"的欠账照旧。
    //
    //   - **语言面搬家第七波（2026-10-31，本批 7 枚）**：读数 **199 文件 / 3,502 KB**
    //     （3,586,474 B = 上一条 3,586,093 + 381）——**零新进图文件**（199 未动），进图的字节
    //     只有契约那一格。逐枚点名（按 `git show origin/dev:<path> | wc -c` 与图内 `stat` 对账，
    //     差集求和 = +381 B，与实测总差逐字相符）：
    //     · `plugin-api/src/slots.ts` **+385 B**（G2 的契约格：`EditorFormattingRequest.options`
    //       两枚中性布尔 fullWidthSpace / indent；宿主现读偏好、供方按它决定执行哪条规则）；
    //     · `plugin-api/src/index-slot.ts` **−1 B**、`plugins/erb-parser/src/completion.ts`
    //       **−2 B**、`kojo-lang/src/constants.ts` **−1 B**（三枚都是措辞与空行的顺手收缩）。
    //     其余全在懒边，对图零影响：拆掉的两枚宿主 re-export 壳（`monaco/kojo2-lexicon.ts` /
    //     `monaco/erb-completion-context.ts`）、退役的宿主 `monaco/erb-directives.ts`、搬空的
    //     `monaco/kojo-native-marks.ts` / `monaco/kojo-hover-native.ts`、出宿主的
    //     `monaco/kojo-xml-{dialect,event-sites}.ts`（落懒插件 `ui-kojo-xml`）、G2 重写的
    //     `monaco/kojo-format-range.ts`（−5,332 B）；新叶子 `erb-vocab/directives`、
    //     `kojo-vocab/native-{hover,marks}`、`kojo-lang/xml-attrs` 都**只加 exports、不进桶**
    //     （桶纪律见下一条判据）。
    //     ⇒ **闸值不动（仍 ≤3,502 KB / 199 文件）**，但字节余量只剩 **86 B**（翻到 3,503 KB
    //     需 3,586,560 B）。下一笔进图字节**必红**：要么按 PITFALLS 278 逐文件点名抬一档，
    //     要么先挪一枚出图；不要指望"取整还差一点"能再混一批。
    //
    //   - **R7B 换行归一收口（变基到语言面第七波之后，2026-10-31）**：读数 **200 文件 / 3,509 KB**
    //     （3,593,324 B = 上一条的 3,586,474 + **6,850**）——**新进图一枚**：
    //     `plugin-api/src/eol.ts` **+3,316 B**（契约层零依赖叶子：`normalizeEol` /
    //     `splitEolLines`，全仓 26 处 `replace(/\r\n?/g,'\n')` 判据收口到这一份）。
    //     图内既有文件按「现树 `stat` vs `origin/dev` 同路径 `git cat-file -s`」实测，逐枚点名
    //     （**差值求和 6,850 B，与实测总差逐字相符**）：
    //     · `kernel/src/io.ts` **+1,183**（`readTexts` 只给"表里可能命中"的路径付 stat）、
    //       `plugins/erb-parser/src/scanner.ts` **+902**（改引契约层叶子，删私有复制）、
    //       `kernel/src/encoding.ts` **+756**（`normalizeEol` 转一手 + `detectEol` 改
    //       `indexOf('\n')` 跳跃式）、`plugins/erb-parser/src/references.ts` **+275**、
    //       `plugin-api/src/semantic-locate.ts` **+231**（`splitModelLines` 转一手）；
    //     · `app/src/ui/kojo2-migrate-model.ts` **+37**，另六枚各 **+33**（一行 import 与一处
    //       调用替换）：`app/src/ui/kojo2-cutover.ts`、`condition-extractor/src/{engine,offload}.ts`、
    //       `erb-parser/src/{declarations,erh,structure-fix}.ts`；
    //     · 三枚**收缩**：`erb-parser/src/{completion,structure}.ts` 各 **−9**、`symbols.ts` **−30**
    //       ——删掉的私有 `normalizeEol` 与"先 join 回整串再 split"比新加的 import 还多。
    //     ⇒ 闸 **3,502 → 3,509**、**文件闸 199 → 200**。这一档是**架构 + 性能**：同一条换行判决
    //     此前写着 26 份，索引链路上同一份正文被"全文正则替换"了 5 遍；收口后真语料冷开
    //     `read+parse` 6,095 → 5,274ms（探针 3 轮中位；**单跑读数，A/B 交替的真值是 0.958，
    //     见 PITFALLS 296③ 的更正**）。
    //     口径注意：闸比的是 `Math.round(totalBytes/1024)`。
    //     **2026-11-01 LAU-SURFACE-WIRE 批：3,509 → 3,512 KB**（`round` 临界 3,596,031 B）。
    //     · 逐文件点名（**唯一一笔**）：`packages/app/src/monaco/kojo-hover.ts` **+2,381 B**
    //       ——表层↔原生表的反查接线（`HoverTables.surfaceMap` 取数格 + `kickSurfaceHint` /
    //       `withSurfaceNameHint` 两枚函数）。**文件数 200 不变**（判据本体已整块搬进
    //       `monaco/kojo-surface-name.ts`，走动态边 ⇒ 零进图；搬之前是 +7 KB 量级）。
    //     · 为什么必须进图：接线要挂在 `resolveHoverName` 的同步取数链上，而这条链的宿主文件
    //       全在图内——**这一格没有"纯懒边"形态**（表本体与读表函数都已经在懒边上，只有
    //       "把它接进悬停"这一句必须在图内）。替代方案（把整条悬停判据搬进插件）要动
    //       `GameAdapter` 契约，是另一辆车。
    //     **2026-11-01 PS10-LEAK 批：读数 197 文件 / 3,436 KB（3,518,450 B）**
    //     ——上一行是 200 文件 / 3,596,095 B ⇒ **−3 文件 / −77,645 B**。
    //     · 逐文件点名（**唯一一笔，是减法**）：`compute-tasks.ts` 的 import 从桶
    //       `@kojo/plugin-condition-extractor` 改成包叶子 `…/offload`。出图三枚：
    //       `index.ts` 10,112 B（桶自己）· `engine.ts` 26,893 B（全量抽取主循环）·
    //       `snapshot.ts` 41,325 B（快照模型）——合计 78,330 B，实测差额 77,645 B 的
    //       差（685 B）是 `compute-tasks.ts` 自己那几行注释（本仓给理由写字，不给过闸删字）。
    //     · 留在图里的五枚（`offload` / `extract` / `expr` / `inline` / `decorator`，75,041 B）
    //       是任务表工厂 `conditionExtractorTasks` 的真实依赖，**不能**再往下拆：任务实现
    //       就是那两个纯函数（`condition.extractFile` / `erb.exprSyntaxDecorations`）。
    //     · 闸随之**下调**：文件 200 → 199、KB 3,512 → 3,470（实测余量 2 文件 / 34 KB）。
    //       这是把"省下来的"留一部分给下一批、而不是原样记成 76 KB 的许可（同 PS10-MENU-SPLIT
    //       的口径：省下来的不全是下一批的额度）。
    //   - **2026-11-02 新建流程 P0 系列收口（八车：P0-1~4 / P0-5 / P0-6 / P0-6b / P0-7a / P0-7b /
    //     P1 新建类型 / P2 重名回滚）**：读数 **198 文件 / 3,484 KB**（3,567,575 B =
    //     上一条 3,519,550 + **48,025**）——**新进图一枚**：
    //     `app/src/ui/recent-workspace-projects.ts` **+10,302**
    //     （欢迎页「最近打开的口上作品」纯逻辑：记录合并 / 移除 / 首枚正文挑选 / 目录缓存判据）。
    //     逐枚按「现树 `stat` vs `83df816c`（系列起点）同路径 `git cat-file -s`」实测，
    //     图内十二枚**差值求和 48,025 B，与实测总差逐字节相等**：
    //     · `app/src/ui/App.tsx` **+11,857**（欢迎页作品卡片的记录 / 移除 / 一键重开三拍、
    //       `workspace.projectCreated` 与 `editor.revealLocation` 两个广播入口、面板拉出时机）；
    //     · `kernel/src/workspace.ts` **+8,456**（重命名 / 复制 / 删除 / 作品设置四条写路径，
    //       走既有双闸，无新写域）；`app/src/ui/WelcomeView.tsx` **+6,782**（作品卡片区渲染）；
    //     · `plugin-api/src/scaffold.ts` **+2,919**（Kojo 2.0 起手骨架与空白工作区契约）、
    //       `plugins/eratw-adapter/src/scaffold.ts` **+2,289**（起手文件正文与目录摆法）、
    //       `plugins/eratw-adapter/src/plugin.ts` **+3,601**（新项目向导选项与建后送编辑器）、
    //       `plugin-api/src/workspace.ts` **+1,071**（`rename` / `duplicate` / `remove` /
    //       `updateSettings` additive 格）、`plugin-api/src/events.ts` **+709**、
    //       `plugin-api/src/index.ts` **+75**（两处导出）；
    //     · 一枚收缩：`plugins/eratw-adapter/src/new-project-wizard.ts` **−29**（改取契约层）。
    //     · 为什么这一档必须进图：欢迎页是**首屏**（作品卡片与一键重开就在第一屏渲染），
    //       内核工作区服务在启动时就装配；没有"纯懒边"形态。设置对话框与删除确认挂在
    //       `styles-project.css` 与既有壳层，不另起模块。
    //     ⇒ 闸 **3,470 → 3,484**（余量 1,065 B；文件闸仍 199，现 198）。取整口径同前：
    //     闸比的是 `Math.round(totalBytes/1024)`，3,485 KB 需 3,568,640 B。
    //   - **2026-11-02 注入面板「无脑用」批（常用状态快捷编辑）**：读数 **199 文件 / 3,487 KB**
    //     （3,570,950 B = 上一条 3,567,575 + **3,375**）——文件 +1（199 = 闸顶），逐枚点名：
    //     · `plugins/eratw-adapter/src/quick-edit.ts` **+3,035**（新进图：eraTW 常用状态策展表
    //       `ERATW_QUICK_EDIT_FIELDS`——体力/好感度/信赖度/恋慕/恋人/所持金，实据逐条注在表上；
    //       plugin.ts 在 `GameAdapter` 装配时引用 ⇒ 整文件进图）；
    //     · `plugins/eratw-adapter/src/plugin.ts` **+322**（adapter 接线 `quickEditFields`）；
    //     · `plugin-api/src/index.ts` **+18**（`QuickEditField` 类型导出一行）。
    //     · 注入面板本体（`ui-snapshot-injector` 五枚改文件）**不在开机图**：面板是
    //       aux 按需懒载，它的 +12.4 KB 不走这条闸。
    //     ⇒ 闸 **3,484 → 3,487**（文件闸 199 顶格，余量 0 B——再进图必须先出图）。
    //   - **2026-11-02 语料门复跑批**：读数 **199 文件 / 3,488 KB**（3,571,393 B =
    //     上一条 3,570,950 + **443**）——文件数不变，逐枚实测（现树 `wc -c` vs HEAD 同文件）：
    //     · `kojo-vocab/src/identifier-chars.ts` **+443**（新增 `IDENT_START_CHARS` 导出：
    //       标识符**首字符**类的单一真源——kojo-sugar `control.ts` 的循环变量正则
    //       从它派生，eraTW 语料 CJK 循环变量 `FOR 目的地MAPID, …` 的投影缺口由此修）；
    //     · 本批其余改动文件（`kojo-vocab/keywords.ts` +1,174 / `lexer.ts` +811、
    //       `kojo-sugar/native-display/statement.ts` +889 / `control.ts` +485、
    //       `kojo-syntax-tree/src/node-types.ts` +683 / `index.ts` +163）**均不在图内**
    //       （懒边按需载，与实测总差 443 B 逐字节吻合 ⇒ 无漏点名）。
    //     · 为什么必须进图：`identifier-chars.ts` 本就在图内（词法基础件），新增导出
    //       是同文件一行常量，没有"纯懒边"形态。
    //     ⇒ 闸 **3,487 → 3,488**（文件闸 199 顶格，余量 0 B——再进图必须先出图）。
    //   - **2026-11-02 口上调试统一批（台词推演 + 注入预演）**：读数 **201 文件 / 3,511 KB**
    //     （3,594,789 B = 上一条 3,571,393 + **23,396**）——**新进图两枚**，逐枚实测
    //     （现树 `Buffer.byteLength` vs `fe18e67c` 同路径 `git cat-file -s`；差值求和
    //     23,396 B 与总差**逐字节相等**）：
    //     · `plugins/condition-extractor/src/display.ts` **+11,160**（新进图：PRINT 系显示行
    //       扫描——`extract.ts` 静态引用，是 `FunctionPredicates.displays` 的抽取侧真源）；
    //     · `plugin-api/src/snapshot-overrides.ts` **+5,600**（新进图：`applyArchiveOverrides`
    //       纯函数。**为什么单独成文件**：它起先住在 `plugin-api/src/snapshot.ts` 里，桶里
    //       一加值导出就把整枚 16,295 B 的契约文件拽进开机图（消费者只有两个动态插件）；
    //       拆叶子后进图 5,600 B，`snapshot.ts` 退回纯类型引用，实测省下 ~10.7 KB）；
    //     · 既有文件增量：`plugin-api/src/conditions.ts` **+2,993**（显示行契约）、
    //       `plugin-api/src/replay.ts` **+2,426**（`TranscriptLine` / 覆盖预演可选方法）、
    //       `plugin-api/src/events.ts` **+672**（`debug.snapshotInjected` 事件）、
    //       `plugins/condition-extractor/src/extract.ts` **+373**（接显示行 pass）、
    //       `plugin-api/src/index.ts` **+172**（两处导出）。
    //     · 不在图内（无漏点名）：`state-replay/src/transcript.ts`、两个面板插件与
    //       `styles-project.css`——全部走 aux 懒载，与实测总差吻合。
    //     ⇒ 闸 **3,488 → 3,511**（文件闸 **199 → 201**；余量 0 B——再进图必须先出图）。
    //
    //   - **更新 UI 接线批（2026-11-02，本批）**：读数 **201 文件 / 3,512 KB**
    //     （3,595,888 B = 上一条 3,594,990 + **898**）——**零新进图文件**（201 未动），
    //     图内只有一枚变化：`app/src/ui/App.tsx` **+898 B**（实测 `git cat-file -s origin/dev:…`
    //     150,002 → 现树 150,900，与总差**逐字节相等**，没有第二枚）。涨的是欢迎页那两行
    //     挂载与注释：更新宿主 `<LazyUpdateFlowHost />` 走 `lazy(() => import('./update-flow'))`
    //     动态边（同 `LazyDevNoteDialog` 先例）——**本批刻意这么做**：静态挂会把
    //     `update-flow` / `UpdateNoticeCard` / `update-dismiss-pref` / `UpdateProgress` 四枚
    //     连同 `@tauri-apps/plugin-updater` 一起拽进开机图（第一版实测 3,511 → **3,593 KB**，
    //     +82 KB / 正是"只在真有新版本时才用得上的一层浮层"给每一台机器的首屏）。
    //     `ShellLayout` 那侧的接线不落图：它本身在懒边上。
    //     ⇒ KB 闸随现读数 **3,511 → 3,512**（余量 0 B 的口径不变：再进图必须先出图）；
    //     文件闸 201 不动。
    //
    //   - **erb-deep 遗账落地 + 1028 通知展开批（2026-11-02，本批）**：读数 **201 文件 / 3,547 KB**
    //     （3,632,160 B = 上一条 3,595,888 + **36,272**）——**零新进图文件**（201 未动；
    //     `label-lens.ts` 起先独立成文件会顶到 202，按「再进图必须先出图」并入 `symbols.ts`
    //     的行上注解段，与 `usage-lens` 2026-10-31 先例同形），逐枚实测（`wc -c` 现树 vs
    //     `git cat-file -s origin/dev:…`；五项差值求和与总差**逐字节相等**）：
    //     · `plugins/condition-extractor/src/decorator.ts` **+22,428**（T8：赋值右侧 + 字符串
    //       插值的表达式表面诊断——`expressionSurfaces` 纯函数与诊断合流；必须进图：这条
    //       波浪线的运行时真路径是 worker offload，提取逻辑与 `collect` 同文件才两条走法同源）；
    //     · `plugins/erb-parser/src/symbols.ts` **+5,743**（T12：`$` 标签行上注解并入，
    //       含 `JUMP_FAMILY` 注释扩写）；
    //     · `plugins/erb-parser/src/structure-fix.ts` **+4,390**（T11：孤儿闭合的删除/注释动作）；
    //     · `app/src/ui/NotificationCenter.tsx` **+3,205**（1028 批：收起两行 + ⌄ 展开整段）；
    //     · `plugins/erb-parser/src/plugin.ts` **+506**（T11/T12 接线与 `codeLens` 合并排序）。
    //     ⇒ KB 闸 **3,512 → 3,547**（余量 0 B 口径不变）；文件闸 201 不动。
    //
    //   - **告警面一族实心化批（2026-11-02，本批）**：读数 **201 文件 / 3,548 KB**
    //     （3,632,870 B = 上一条 3,632,160 + **710**）——**零新进图文件**，图内三枚逐枚实测
    //     （`wc -c` 现树 vs `git cat-file -s e28aa55e:…`；三枚差值求和 **710 B 与总差逐字节相等**）：
    //     · `app/src/ui/project-error-notice.tsx` **+481**（错误条形状：语义图标位 +
    //       `.notice-body` 把正文与出路归一层，出路按钮不再与正文抢那 420px）；
    //     · `app/src/ui/error-boundary.tsx` **+186**（恢复卡标题挂图标 ⇒ 新引一枚 `Icon`）；
    //     · `app/src/ui/WelcomeView.tsx` **+43**（那条通知条家族的注释改口径，零逻辑）。
    //     · 本批主体是 CSS：`tokens.css` 新立 `--alert-*` 九枚与全部消费规则**不在开机图**
    //       （`.css` 不进 JS 依赖图），所以这一档只涨 710 B。
    //     ⇒ KB 闸 **3,547 → 3,548**（余量 0 B 口径不变）；文件闸 201 不动。
    //
    //   - **KW 系列三车合流补账（2026-11-02，组长合流后实测，本提交零功能改动）**：
    //     读数 **201 文件 / 3,549 KB**（3,633,964 B = 上一条 3,632,870 + **1,094**）。
    //     三车各自跑 `ps10` 都在**自己的旧基线**上、都判"闸未抬"，合流后逐枚实测才见顶：
    //     · `app/src/bridge/search.ts` **+528**（KW3：`globs` 那条"只占位不实现"的过期契约
    //       注释订正为实际语义——注释本身进图，零行为改动）；
    //     · `plugins/eratw-adapter/src/plugin.ts` **+374**（KW1：把 `kojo2Sources` 只读前置
    //       核对接进部署向导 deps）；
    //     · `app/src/ui/workspace-folders.ts` **+192**（KW4A：`projectRoot` 由必填放宽为可选
    //       + 放宽依据两行注释；判据零变化，`push()` 本就挡空串）。
    //     三枚差值求和 **1,094 B 与总差逐字节相等**（量具在仓外：图内名单 × `git cat-file -s`
    //     两 ref 对拍）。**教训**：字节闸必须在 **rebase 到 dev 之后**复跑，旧基线上的
    //     "闸未抬"不作数——本条由组长补记，后续各车简报已把这条写进验收口径。
    //     ⇒ KB 闸 **3,548 → 3,549**（余量 0 B 口径不变）；文件闸 201 不动。
    //
    //   - **KW16 可写性判据单源 + 标签色轨批（2026-11-02）**：读数 **201 文件 / 3,550 KB**
    //     （3,635,023 B = 上一条 3,633,964 + **1,059**），**零新进图文件**。图内两枚逐枚实测
    //     （现树 `stat` vs `git cat-file -s origin/dev:…`，两枚差值求和 **1,059 B 与总差逐字节相等**）：
    //     · `app/src/ui/tabs-ops.ts` **+521**（`tabClassName` 那一族多一档色轨类名与档位换算）；
    //     · `app/src/ui/editor-pane-registry.ts` **+538**（把可写性 env 交出去给标签栏现读，
    //       判据不再由 `EditorPane` 内联八遍）。
    //     本批主体**不在开机图**：`EditorPane.tsx` / `tab-row.tsx` / `ProjectView.tsx` /
    //     `file-area.ts` 与 10,893 B 的新判据模块 `ui/editor-editability.ts` 全在懒边
    //     （编辑器面本身就不是欢迎页要解析的东西）；CSS 那两枚（`tokens.css` 新立
    //     `--tab-rail-*`、规则只进重档 `styles-project.css`）按口径不进 JS 依赖图。
    //     ⇒ KB 闸 **3,549 → 3,550**（余量 0 B 口径不变）；文件闸 201 不动。
    //
    //   - **kw8a 面板行键盘协议上提批（2026-11-02）**：读数 **201 文件 / 3,562 KB**
    //     （3,647,232 B = 上一条 3,635,023 + **12,209**），**零新进图文件**。落点选
    //     `plugin-api/src/sugar-panels.ts`（已在图里的面板共享核）而**不是新立叶子**：
    //     文件闸 201 顶格（"再进图必须先出图"），而 `ui/shell-keys.ts` 本就常驻开机图——
    //     新叶子会被宿主的薄转发壳拖进图、当场顶爆文件闸（先例见 WS-06/07/08 与 A5 批）。
    //     图内三枚逐枚实测（现树 `stat` vs `git cat-file -s origin/dev:…`，求和与总差
    //     **逐字节相等**）：
    //     · `plugin-api/src/sugar-panels.ts` **+12,529**（`nextRovingIndex` 从宿主原样搬入 +
    //       `rowNavDecision` / `applyPanelRowNav` 的 DOM 腿从 `ui/panel-row-nav.ts` 搬入 +
    //       合成期放行与漫游 tabindex 两处新增；插件吃不到 `app/src/ui/`（铁律 2），共享判据
    //       的唯一合法落点是契约层）。⚠ 本批新增 260 行里 **97 行是注释**：源码字节是这枚闸的
    //       口径，minify 后运行时远小于此——记账如实，别把它读成"首屏多背 12 KB"。
    //     · `plugin-api/src/index.ts` **+415**（桶值导出面随动，同区块）；
    //     · `app/src/ui/shell-keys.ts` **−735**（实现离宿、改薄转发壳，导出面不变）；
    //     · `app/src/ui/panel-row-nav.ts` **−5,109 不落图**（它本就不在开机静态图里）；
    //       两只插件（`ui-convention-report` / `ui-kojo-navigator`）走懒边，零进图。
    //     ⇒ KB 闸 **3,550 → 3,562**（余量 0 B 口径不变）；文件闸 201 不动。
    //
    //   - **KW4C 段①（会话两态 / 根模型解闸，2026-11-02；由组长从触顶车道摘出）**：
    //     读数 **201 文件 / 3,576 KB**（3,661,323 B = 上一条 3,647,232 + **14,091**），
    //     **零新进图文件**。图内五枚逐枚实测（现树 `stat` vs `git cat-file -s origin/dev:…`，
    //     五枚求和与总差**逐字节相等**）：
    //     · `app/src/ui/use-project-session.ts` **+8,259**（新增 `WorkspaceSession` 与
    //       `openWorkspaceSession`；监视腿的闸由 `!project` 换成 `sessionRoot === null`；
    //       `useSessionFlush` 的键与判据同源换成 `sessionRoot` + `sessionKind`）；
    //     · `app/src/ui/workspace-folders.ts` **+2,207**（`workspaceFoldersOf(kernel, null, …)`
    //       不再先归零 + 新增 `isProjectRoot` / `gameRootOf` / `sessionDisplayRootOf` 三枚取根入口）；
    //     · `app/src/ui/session-store.ts` **+1,653**（`lastKind` additive：作品目录与游戏目录
    //       长得一样，"继续上次会话"回哪条路必须显式记着，不许拿路径猜）；
    //     · `app/src/ui/App.tsx` **+1,245**；`app/src/ui/use-workspace-folders.ts` **+727**
    //       （React 侧同闸撤除 + `workspace.projectCreated` 现读信号）。
    //     ⚠ **记下这笔欠账**：本段**屏上行为逐字不变**（欢迎页入口在段③，本段刻意不画
    //     "能点却进不去"的按钮），却已经先付了 14,091 B 首屏源码字节——其中 `use-project-session.ts`
    //     那 8.3 KB 大部分只在作品会话用得到。**续车待办**：把作品会话那半边拆成包叶子
    //     （先例：`plugin-api/src/snapshot-overrides.ts` 为省 10,685 B 从桶里拆出去），
    //     拆得动就还账，拆不动就在段③ 的提交信息里把理由写死。
    //     ⇒ KB 闸 **3,562 → 3,576**（余量 0 B 口径不变）；文件闸 201 不动。
    //
    //   - **KW4C 段②（文件树两态都画得出，2026-11-02）**：读数 **201 文件 / 3,579 KB**
    //     （3,664,595 B = 上一条 3,661,323 + **3,272**），**零新进图文件**。图内**只一枚**
    //     （现树 `stat` vs `git cat-file -s origin/dev:…`，与总差**逐字节相等**）：
    //     · `app/src/ui/workspace-folders.ts` **+3,272**（新增无游戏态的取根与"这一会话有没有
    //       游戏现场"入口，供文件树那侧显式判"口上域视图为什么没有"）。
    //     不落图的两枚一并点名（免得下一个人以为是漏账）：`app/src/ui/FileTree.tsx` **+2,178**、
    //     `app/src/ui/file-tree-types.ts` **+445**——文件树本体走懒边。
    //     ⇒ KB 闸 **3,576 → 3,579**（余量 0 B 口径不变）；文件闸 201 不动。
    //
    //   - **KW8C 段①（契约层可触发档，2026-11-03）**：读数 **201 文件 / 3,582 KB**
    //     （3,668,326 B = 上一条 3,664,595 + **3,731**），**零新进图文件**（文件闸顶格
    //     201 不动——这一档按闸纪律就在 `sugar-panels.ts` 里长，不新开契约层文件）。
    //     图内两枚逐枚实测（现树 `wc -c` vs `git cat-file -s origin/dev:…`，两枚求和
    //     **3,731 B 与总差逐字节相等**；除这两枚外全树零改动，git status 可复验）：
    //     · `packages/plugin-api/src/sugar-panels.ts` **+3,547**（行键盘协议补"可触发性"
    //       一档：`PANEL_ROW_TRIGGER_ATTR` 常量与两档值域 + `RowNavInput.triggerable`
    //       可选掩码 + `rowNavDecision` 功能键落点只在可触发行里找 + `applyPanelRowNav`
    //       读 DOM 标记递进纯函数——默认档=可触发，老四家宿主/插件面板行为逐字不变，
    //       由它们既有判据（expect 条数一字不动）自证）；
    //     · `packages/plugin-api/src/index.ts` **+184**（桶侧 additive 转出上述常量与类型）。
    //     不落图：`packages/plugin-api/tests/panel-row-nav.test.ts`（测试不进图）；
    //     KW8C 段②（市场接线）走懒边，零进图。
    //     ⇒ KB 闸 **3,579 → 3,582**（余量 0 B 口径不变）；文件闸 201 不动。
    //
    //   - **KW4C 段③（作品会话入口腿，2026-11-02；由组长落地、KW-4E 车道补账）**：
    //     变基到含 KW8C 段① 的 `origin/dev` 尖端后实测 **201 文件 / 3,589 KB**
    //     （3,675,123 B = 上一条 3,668,326 B + **6,797**）——**零新进图文件**（201 未动，
    //     顶格口径不变）。图内五枚逐枚实测
    //     （现树 `wc -c` vs 该批基线 `git cat-file -s`，五枚差值求和 **6,797 B 与总差逐字节相等**）：
    //     · `app/src/ui/App.tsx` **+3,053**（`planRecentWorkspaceOpen` 的点击编排与"已不在列表里"
    //       那一句人话接线、`sessionRoot` 传给编辑器面）；
    //     · `app/src/ui/recent-workspace-projects.ts` **+1,985**（作品名**现读** `hit.name` 与
    //       入口可行性判据；这一枚本就常驻，欢迎页第一屏要用）；
    //     · `app/src/ui/project-error-notice.tsx` **+1,029**（渲染闸 `editorSurfaceOpen` 由认
    //       `project` 换成认 `sessionRoot`——两态都过同一道闸）；
    //     · `app/src/ui/use-project-session.ts` **+733**（`openWorkspaceSession` 的相位推进）；
    //     · `app/src/ui/WelcomeView.tsx` **−3**（那一行去掉 disabled，净收缩）。
    //     ⇒ KB 闸 **3,582 → 3,589**（余量 0 B 口径不变）；文件闸 201 不动。
    //     ⚠ 段② 台账记下的欠账（把作品会话那半边拆成包叶子）**仍未还**：本笔涨的全是既有人在图
    //     文件，没有新模块；文件闸顶格，下一枚进图模块仍须先挪一枚出去。
    //   - **KW-4E 段②③④（作品会话真的看得见自己的文件 + 那句谎话 + 标题取作品名，2026-11-03）**：
    //     读数 **201 文件 / 3,597 KB**（3,683,411 B = 上一条 3,675,123 B + **8,288**），
    //     **零新进图文件**（201 未动，顶格口径不变）。图内五枚逐枚实测
    //     （现树 `wc -c` vs 段③ 落账后的基线 `git cat-file -s`，五枚差值求和
    //     **8,288 B 与总差逐字节相等**）：
    //     · `app/src/ui/workspace-folders.ts` **+5,987**（会话作品根那一格：`isSessionWorkspaceRoot`
    //       / `SessionWorkspaceRoot` / 建表的作者那一支 / `sessionWorkspaceRootOf` /
    //       `topLevelRootFolders` + `kojoDomainGapNotice` 那两档文案。判据必须住这张表——
    //       住渲染侧就是五条腿各抄一份根，正是 WS-04 立表要消灭的形状；增量九成为中文理由注）；
    //     · `app/src/ui/window-title.ts` **+1,284**（`windowTitleForSession` 与那一族的唯一拼法
    //       `composeWindowTitle`；作品会话的标题取作品名，不取内核生成的 id）；
    //     · `app/src/ui/App.tsx` **+615**（标题那一格改问会话族 + 把会话作品投进根表的一行接线）；
    //     · `app/src/ui/use-workspace-folders.ts` **+384**（第 4 参 additive，游戏会话零变化）；
    //     · `app/src/ui/use-project-session.ts` **+18**（同一张表多交一枚会话事实，逻辑零增）。
    //     不落图的一并点名（免得下一个人以为是漏账）：`FileTree.tsx`（作者那一支的列举换尺 +
    //     那句空态常量）、`ProjectView.tsx`（一枚透传 props）全在 `import('./ProjectView')`
    //     的懒边之下；三枚测试文件按口径不进本图。
    //     ⇒ KB 闸 **3,589 → 3,597**（余量 0 B 口径不变）；文件闸 201 不动。
    //     ⚠ 段② 台账那笔"把作品会话半边拆成包叶子"的欠账**仍未还**且更紧了：作品会话这条链
    //     三笔累计 **29,176 B**（段① 14,091 + 段③ 6,797 + 本笔 8,288），其中大部分只在作品
    //     会话用得到 ⇒ 下一辆车动这块之前先量"拆得动吗"，拆不动就把理由写死。
    //
    //   - **KW-15B 派生族具名索引（2026-11-03）**：读数 **201 文件 / 3,606 KB**
    //     （3,692,363 B = 上一条 3,683,411 + **8,952**），**零新进图文件**。图内**只一枚**，
    //     且与总差**逐字节相等**（现树 `wc -c` vs `git cat-file -s origin/dev:…`）：
    //     · `packages/plugins/eratw-adapter/src/variable-schema.ts` **+8,952**（具名索引的
    //       "派生族借姊妹族名表"这一格游戏知识：`MAXBASE`/`DOWNBASE` 借 `BASE`、`NOWEX` 借
    //       `EX`，真语料 `named-index` 328 → 42；借道只在**解析具名索引**那一腿生效，
    //       `names()` / `slotCn()` 候选与汉化不借道——那是另一条轴的假命中）。
    //     **口径纠正（组长亲测，别再抄错）**：`packages/plugins/**` **不等于**"不在开机图"——
    //     adapter 的这枚名表文件本就静态在图里（装配点直取），本批 8,952 B 全数进图；
    //     真正不吃图的是走 `import('./ProjectView')` 懒边的那一族宿主 UI 与各插件测试。
    //     ⇒ KB 闸 **3,597 → 3,606**（余量 0 B 口径不变）；文件闸 201 不动。
    //
    //   - **KW-22 两本账同向闸（2026-11-03）**：读数 **201 文件 / 3,606 KB · 3,693,036 B**
    //     （= 上一条 3,692,363 + **673**），**闸值不动**（`Math.round` 后仍落 3,606）。
    //     逐枚实测（现树 `wc -c` vs `git cat-file -s origin/dev:…`，三枚求和 **673 B 与
    //     总差逐字节相等**；本批零行为改动，只动注释/可见性 + 一枚不进图的测试）：
    //     · `packages/kojo-vocab/src/engine.ts` **+375**（`CHECKED_FAMILY_NAME_TABLES` 转
    //       export 供同向闸引真表 + 双账互相指认注）；
    //     · `packages/plugins/eratw-adapter/src/variable-schema.ts` **+268**（`DERIVED_NAME_TABLE_SOURCES`
    //       头注对向指认）；`packages/plugins/eratw-adapter/src/index.ts` **+30**（桶转出该表）。
    //     ⚠ **下一辆车的红沿在这里**：闸比的是 `Math.round(bytes/1024)`，3,606 KB 的**真实
    //     红沿 = 3,693,055 B** ⇒ 名义"余量 0 B"、机械余量只剩 **19 B**。再进图 20 B 就翻到
    //     3,607 KB（那是抬闸，归组长逐字节归因后抬），别把"没红"读成"还有空间"。
    //
    //   - **KW-15C 计数循环的循环量逐值试算（2026-11-03）**：读数 **201 文件 / 3,613 KB ·
    //     3,699,423 B**（= 上一条 3,693,036 + **6,387**），**零新进图文件**。图内四枚，
    //     逐枚实测（现树 `fs.statSync` vs `git cat-file -s origin/dev:…`，求和 **6,387 B
    //     与总差逐字节相等**）：
    //     · `packages/plugin-api/src/conditions.ts` **+2,358**（契约面新枚
    //       `FunctionLoopCounter`：槽位 / `FOR`–`NEXT` 行号 / 端点折成的闭区间 /
    //       体内第一条真代码行，加 `FunctionPredicates.loopCounters?` 那一格 additive
    //       注。区间故意取宽——步进与终值到不到都不必断言，**超近似只会少判不会误判**）；
    //     · `packages/plugins/condition-extractor/src/extract.ts` **+3,839**（抽取侧
    //       `collectLoopCounters`：字面端点 / 区间 ≤64 格 / `FOR`–`NEXT` 配对完好 /
    //       体内无标签行四道收口，任一不满足直接不发布）；
    //     · `packages/plugin-api/src/replay.ts` **+167**（未知机器码新增 `local-range`
    //       一档——"值域有限 ≠ 判定得出"那笔账有了自己的码，不再冒充 `named-index`；
    //       `local-no-write` 只把理由写实，判定口径一字未动）；
    //     · `packages/plugin-api/src/index.ts` **+23**（桶转出该契约枚）。
    //     不落图的一并点名（免得下一个人以为是漏账）：本批主体 `state-replay/src/loop-range.ts`
    //     （新枚 10,134 B）、`state-replay/src/engine.ts`、`state-replay/src/locals.ts`、
    //     `ui-state-replay/src/preview.ts` 那枚人话、`condition-extractor/src/index.ts`
    //     的桶转出，以及两枚测试——全在 `import('./ProjectView')` 的懒边之下（回放面板本身
    //     就是懒加载的），按口径不进本图。
    //     ⇒ KB 闸 **3,606 → 3,613**；文件闸 201 不动。真实红沿 = **3,700,224 B**，
    //     机械余量 **801 B**（比上一档宽，别读成"随便写"）。
    //
    //   - **KW-25 文档词护栏单源（2026-11-03）**：读数 **201 文件 / 3,616 KB · 3,702,287 B**
    //     （= 上一条 3,699,423 + **2,864**），**零新进图文件**。图内三枚，逐枚实测
    //     （现树 `fs.statSync` vs `git cat-file -s origin/dev:…`，求和 **2,864 B 与总差
    //     逐字节相等**；分解**唯一**——把第四枚加进来就超出总差）：
    //     · `packages/plugin-api/src/semantic-locate.ts` **+1,816**（新枚 `DOCUMENT_WORD_SOURCE`
    //       真源住这里：行数闸 / 候选上限 / 索引上限 / 词长上下限 / 纯数字规则 + 两侧实测读数
    //       与"闸为什么还留着"的理由。住契约不是审美——同一条判据有**两条生产路**，
    //       宿主 `document-words.ts` 服务 `.kojo`/`.kojo1`，`.erb` 早在 LAU-4 第三批搬进插件
    //       并**抄了同名同值的一份**，改一处不会有任何闸红）；
    //     · `packages/plugins/erb-parser/src/completion.ts` **+1,013**（删抄件 + 修一条
    //       **静默死路**：搬的时候切词器写成 `new RegExp(NAME_CHAR_RE.source, 'gu')`，而
    //       `MODEL_TOKEN_CLASS` 是字符类 `[\p{L}\p{N}_]`，**缺 `+` 退化成每次一个字符**，
    //       单字全被 `minWordLength`（2）滤掉 ⇒ `.erb` 文档词候选自 2026-10-31 起一条不出，
    //       且插件侧零用例覆盖这一路，所以没有一枚闸红过）；
    //     · `packages/plugin-api/src/index.ts` **+35**（桶转出该枚——注意桶的税：这一格
    //       多转一枚值导出就是把整枚真源拽上首屏的那条边）。
    //     不落图的一并点名：`packages/app/src/monaco/document-words.ts` **+877** 实测**不在**
    //     开机图（它挂在 `import('./ProjectView')` 的懒边之下；把这枚算进求和会超出总差，
    //     这就是"唯一分解"那一格的取证），两枚测试与 `docs/BOARD.md` 按口径不进本图。
    //     ⇒ KB 闸 **3,613 → 3,616**；文件闸 201 不动。真实红沿 = **3,703,296 B**，
    //     机械余量 **1,009 B**。
    //     补账（组长落地时核）：同日的 **KW-28** 只把 `packages/plugin-api/src/replay.ts` 的
    //     契约注释 **+175 B** 拽进图（`state-replay/src/locals.ts` +2,239 与 `ui-state-replay/src/preview.ts`
    //     +1,098 实测**都不在**开机图——回放那一族整条挂在 `import('./ProjectView')` 懒边之下），
    //     取整仍落在同一档 ⇒ **闸不动**，现读数从 3,702,287 变 **3,702,462 B**、机械余量随之
    //     **1,009 → 834 B**。这一格不留账，下一个人按 1,009 算就会差 175。
    //   - **KW-31 作品会话半边拆包叶子（2026-11-03，本批）**：车道在自己基线上量到
    //     **196 文件 / 3,529 KB · 3,613,995 B**（= 该基线 3,699,423 − **85,428**）；变基到本日的 dev
    //     （已含 KW-25 +2,864、KW-28 +175）后**组长合流复跑**＝**196 文件 / 3,532 KB · 3,617,034 B**
    //     （= 上一条 3,702,462 − **85,428**，与车道的差值逐字节对得上 ⇒ 这一笔拆边与本日的进图字节互不污染）。
    //     两枚闸随合流现读数**下调**（201 → 196 文件、3,616 → 3,532 KB；降闸不写理由，口径照旧）。
    //     判定 = **(c) 部分拆**。量的结果不是"作品会话那 29,176 B 拆不动"，而是**这一族在图里
    //     整块拽着的懒面另有其形**：`use-project-session.ts` 是检索五枚进开机图的**唯一**静态
    //     入口（另四枚消费者 `ProjectView` / `ShellLayout` / `SearchPanel` / `SearchFilterBar`
    //     全在 `import('./ProjectView')` 的懒边之下），而静态消费面**只有关项目那一次
    //     `resetSearch()`** ⇒ 一条动态边换回整族出图。
    //     · 逐枚字节归因（现树 `fs.statSync` vs `git cat-file -s origin/dev:…`；**差值求和
    //       −85,428 B 与总差逐字节相等**）：出图五枚 `ui/search-store.ts` −41,419 /
    //       `ui/search-query.ts` −19,311 / `ui/search-scope.ts` −13,397 /
    //       `bridge/search.ts` −7,610 / `ui/search-stream.ts` −5,501 ＝ **−87,238**；
    //       进图字节只有**一枚** `ui/use-project-session.ts` **+1,810**（动态取函数那一格 +
    //       出处注；本仓给理由写字，不给过闸删字）。**零新增文件进图**（新走动态边的东西
    //       一枚都不数，所以文件闸从顶格变成 196/201）。
    //     · 形态：`closeProject` 在**拆除序之前** `await import('./search-store')` 取到函数，
    //       `reset` 本体照旧同步逐条走完 —— `project-close.ts` 那条「必须同步执行完毕」的契约
    //       一字未动（把 `reset` 改成 async 才是行为改动，本批不这么做）。会话态下这一族本来
    //       就被 `ProjectView.tsx:31` 的静态边装好 ⇒ 这一句 `import()` 是即时命中，不给开项目
    //       加一次网络。取不到（唯一现场＝项目界面根本没装起来）⇒ 一条人话 + 拆除照走，
    //       不静默（铁律 4）。
    //     · 屏上没有行为差，只有一处**时机**差如实记着：这一族的模块级初始化（`INITIAL` 里
    //       两读 localStorage：检索开关与最近检索）原先在开机那一刻跑，现在跟着会话装起来。
    //       读到的还是同一份存储，且 `resetSearch()` 本来就"现读一次、不复用装载快照"
    //       （`search-store.ts:999` 那条注），欢迎页也没有任何一面订阅这一族 ⇒ 无可见差。
    //     ⚠ **拆不动的那一半按 (b) 写实，并钉成下面那条新闸**（「作品会话一族：拆不动的那一半
    //     钉成闸」，逐格给首屏消费点）：
    //     · `ui/use-project-session.ts` 43,057——App 渲染期同步调的三枚 hook（`App.tsx:695`
    //       `useSessionStore` / `:1458` `useProjectSession` / `:2609` `useSessionFlush`），
    //       React 的钩子挂不到动态边上；剩下的调用面各由**别人车道的源码级静态闸**钉死：
    //       `ps10-boot-order.test.ts:45`（cancel→ensure→open 次序 + 恰一处注册）、
    //       `write-domain-admission.test.ts:243`＋`:257`（写方封口：`admitProjectWriteDomain(`
    //       与 `setSessionWriteDomainFact(` 计数恰 4 处都住本文件）、
    //       `dictionary-notice-ledger.test.ts:242`（`from './dictionary-notice-ledger'` 这条边
    //       必须住本文件）⇒ 挪走 = 判据过期，本车不替别人裁闸，报组长（这三格已点名）。
    //     · `ui/workspace-folders.ts` 23,378——`use-workspace-folders.ts:76` 在**无游戏态**也要
    //       建这张表（欢迎页那一次 `projectRoot: project?.rootDir` 就是 null 那一支），监视腿
    //       取 `watchRootsOf`（`use-project-session.ts:597`）；会话根那一族搬到渲染侧就是五条腿
    //       各抄一份根（WS-04 立表要消灭的形状，KW-4E 段② 已记一次）。
    //     · `ui/session-store.ts` 21,807——`useSessionStore` / `useSessionFlush` 同为渲染期
    //       hook；恢复半边（`planSessionRestore` / `probeExistingPaths` 尾部 5,438 B）当年是
    //       **为守文件闸特意并进这一枚**的（见上方 WS-06/07/08 段），拆回去就是 +1 枚进图文件。
    //     · `ui/recent-workspace-projects.ts` 12,287 / `ui/window-title.ts` 2,619 /
    //       `ui/project-error-notice.tsx` 5,726 / `ui/use-workspace-folders.ts` 3,874——首屏
    //       本体：欢迎页作品卡片与一键重开、标题栏、编辑器面渲染闸，无项目态每帧都在读。
    //     ⇒ 欠账清偿：台账那笔 **29,176 B**（段① 14,091 + 段③ 6,797 + 段④ 8,288）本车还回
    //     **85,428 B**（2.9 倍）。红沿随闸下调：3,532 KB 的真实红沿 = **3,617,280 B**，
    //     机械余量 **246 B**（现 3,617,034）——别读成"随便写"，下一枚进图字节仍须先出图；
    //     文件闸 196/201 腾出的 5 格是本批**省下来的**，不是新额度。
    //   - **M2 项目级编译（2026-11-03，本车）**：读数 **196 文件 / 3,536 KB**
    //     （3,621,272 B = 上一条 3,617,034 + **4,238 B**；零新进图文件）。新增字节来自
    //     TargetRegistry 装载期校验（D7/D8 参数规则、segment 默认值、eventCatalog 源参数对拍）
    //     与 eraTW 九事件描述符；Project IR / Linker / Host 编译入口均在懒边或测试面。
    //     ⇒ KB 闸 **3,532 → 3,536**；文件闸 196 不动。
    //   - **默认工作区（设置页「作品位置」可设默认落点，2026-11-03，本车）**：读数
    //     **196 文件 / 3,549 KB · 3,634,105 B**（= M2 那格 3,621,272 + 同日 `f67c2f1a` 进图的
    //     `ui/App.tsx` **+24** + 本批 **+12,809**；零新进图文件，文件闸不动）。逐枚归因
    //     （当前树 `statSync` vs `git cat-file -s origin/dev:…`，**四枚求和 = 本批总差逐字节相等**）：
    //     `kernel/src/workspace.ts` **+7,305**（落点解析 `resolveDefaultRoot`
    //     零 IO / 失效回落内置根那一条 warn / 全局作用域持久化读写 + 口径注释）、
    //     `plugin-api/src/workspace.ts` **+2,355**（三枚 additive 契约与「设定只命中 `roots()`、
    //     不构成扩权」那段）、`ui/workspace-roots.ts` **+3,037**（行模型 `workspaceLocationRows`
    //     + 目录对话框禁选根 `locationForbidRoots`）、`kernel/src/kernel.ts` **+112**（把全局
    //     作用域存储接进工作区服务）。
    //     不计入的懒边同批字节（都在 `import('./ShellLayout')` / 设置浮层之下，走图实测不在图里）：
    //     `ui/SettingsPanel.tsx` +7,936、`ui/ShellLayout.tsx` +1,602、`ui/settings-search.ts` +805、
    //     `ui/settings-workspace.css` +4,147（`.css` 本就不进主线程图）、
    //     `kojo-project-kit/src/new-project-wizard.ts` +351。
    //     ⇒ KB 闸 **3,536 → 3,549**。红沿 3,634,567 B，机械余量 **462 B**。
    //   - **Editor Integration（2026-11-03 收尾车，rebase 默认工作区批后）**：读数
    //     **196 文件 / 3,553 KB · 3,638,268 B**（= 上一格 3,634,105 + **4,163 B**；零新进图文件）。
    //     新增字节只来自已在图中的两枚文件：`ui/App.tsx` 的工作流挂载段（动态 `import()`，
    //     工作流/Service/问题映射全在懒 chunk）与 `bootstrap.ts` 的 2.0 编译事实登记面
    //     （复用既有 eraTW 常驻 import，不新增插件文件）。⇒ KB 闸 **3,549 → 3,553**。
    //   - **ERH 支持补齐（2026-11-04，本批）**：读数 **197 文件 / 3,569 KB · 3,654,356 B**
    //     （对照本批基线 `928d9ca8` 的 3,638,818 B，**+15,538 B**）。这是本批唯一一处进图
    //     增量，且**新增 1 枚进图文件**：`erb-parser` 是两枚常驻插件之一（`EAGER_PLUGINS`），
    //     该包整个在图里，而 `.ERH` 跨文件声明事实的地基就住在包内。
    //     · 逐枚归因（当前树 `statSync` vs `git cat-file -s 928d9ca8:…`，**求和 = 总差逐字节
    //       相等**）：`plugins/erb-parser/src/dim-index.ts` **+7,984**（新文件进图；项目级
    //       `#DIM` 事实的**唯一**遍历点，三条投影 `projectDimEntries` / `projectDimDeclarations`
    //       / `projectDeclaredNames` 全从这一份索引出，替掉此前 `symbols.ts` 与 `offload.ts`
    //       各走一遍的两条路）、`symbols.ts` **+2,310**（`#DIM` 导航腿接索引，裸名判据改成
    //       与词法器同一把尺）、`completion.ts` **+2,002**（候选改吃全项目声明 + 折名前缀索引
    //       + 跨文件悬停的落点折叠）、`scanner.ts` **+1,620**（`isErbDimNameChar` 收口到词法层，
    //       数组维度 / 二维尺寸 / 行注释不再并进名字）、`offload.ts` **−1,074**（`projectDeclaredNames`
    //       连同它那枚 WeakMap 搬走）、`snapshot.ts` **+832**（`SNAPSHOT_VERSION` 15 → 16，
    //       `SALVAGEABLE_VERSIONS` 撤 v15——第 7 位 `name` 的语义变了，旧快照不许再洗）、
    //       `plugin-api/src/erb.ts` **+549**（`ErbDim.name` 契约注写明是裸名）、
    //       `plugin-api/src/slots.ts` **+388**（`dimNames` 契约注从"当前文件"改成"全项目"
    //       ——对外假话比多几行字贵）、`erb-parser/src/index.ts` **+389**（新出口）、
    //       `declarations.ts` **+353**、`plugin.ts` **+185**（定义腿多传一枚 `index`）。
    //     · 形态：**没有把字节挪出图的选项**——补全 / 悬停 / F12 三条腿都在常驻注册面上，
    //       `dim-index` 是纯函数模块，挂懒边只换来一次无谓的异步竞态。判据面因此如实上调：
    //       ⇒ 文件闸 **196 → 197**、KB 闸 **3,553 → 3,569**（红沿 3,655,168 B，机械余量
    //       **812 B**）。⚠ 下一枚进图字节仍须先出图。
    //     · 顺手清旧账：台账上一格写 3,638,268 B，而本批基线实测 **3,638,818 B**（**+550 B**
    //       在台账之后、本批之前，两段都量过）：`704a9158` **3,638,378 B**（+110，台账算术
    //       之外的零头）、再到 `928d9ca8` **+440**（唯一一枚 `app/src/bootstrap.ts`，出自
    //       `a31a360d` 的前端桥接线；`928d9ca8` 与其父同读数 ⇒ 不是最后那笔端点硬化带的）。
    //       这两笔本批不吃，但一并记在这儿，免得下一个人拿 3,638,268 当基线又差 550。
    //   - **数值看板（2026-11-05，lookside）**：读数 **197 文件 / 3,569 KB · 3,655,077 B**
    //     （rebase 至 `6f7eb973`（MCP 复查）后复测；基线 **3,654,766 B** + 本批 **+311 B**，
    //     逐字节全在 `app/src/bootstrap.ts` 的五行接线——动态 import / 解构位 / 工厂调用
    //     含两行注释；零新进图文件）。新插件包 `@kojo/plugin-ui-value-looker` 全程只挂
    //     动态边（aux 面板激活后才挂载），插件本体 **0 字节进图**（`KNOWN_LEAK_PACKAGES`
    //     空集断言与「声明插件全集 ⊆ 动态名单」两判据同轮验证）。⇒ 闸不动（197 / 3,569）；
    //     红沿 3,655,168 B，机械余量 **91 B**——⚠ 下一枚进图字节仍须先出图。
    //   - **项目级变量引用（2026-11-05，本批）**：读数 **197 文件 / 3,613 KB · 3,699,859 B**
    //     （rebase 至 `a0b5839a` 后测得；对照同一次变基的父读数 3,655,077 B，本批 **+44,782 B**，零新进图文件）。`erb-parser` 仍是常驻插件，
    //     本批的字节全落在它（与 `plugin-api`）既有文件里——`#DIM` 项目级引用的建表、切段、
    //     查询三面都在包内。
    //     · 逐枚归因（当前树 `statSync` vs `git cat-file -s a0b5839a:…`，**十枚求和 = 总差
    //       逐字节相等**）：`references.ts` **+13,374**（变量提及腿 `scanDimRuns` 的切段与形状门、
    //       `buildDimReferenceIndex` 与声明点归并、`dimReferencesOf` 查询、`scanDimRefs`
    //       缓冲区入口）、`dim-index.ts` **+5,521**（作用域派生 `functionStartLine` /
    //       `dimEntriesOfFiles` / 全局名表 / 遮蔽区间 `localDimShadowSpansOf`，后者的作用域
    //       判据复用同一枚派生、不写第二遍）、`plugin.ts` **+5,492**（全局名录与形状键集、
    //       `dimRefs` 随 refs 一起搬、懒装配 `dimReferences`、信封 `dimNamesFp`、增量失效）、
    //       `snapshot.ts` **+5,022**（条目第 12 位 `dimRefs`、`SNAPSHOT_VERSION` 16 → 17、
    //       v16 按 arity 11 准入）、`scanner.ts` **+4,977**（名字字符集改码位表
    //       `isErbDimNameCode` 并与 `\s` 正则逐码位等价；`forEachDimNameRun` 与它的 BMP
    //       备忘表 `DIM_NAME_CLASS`——照 `BMP_TOKEN_CLASS` 的成例，366,032 行上 258 → 122 ms）、
    //       `symbols.ts` **+4,294**（`erbDimReferencesAt` 两条腿 + 遮蔽查询时剔）、
    //       `plugin-api/src/erb.ts` **+3,990**（`ErbDimReference` 判别联合两分支 +
    //       `ErbDimReferenceIndex` + `ErbIndex.dimReferences`，三处 additive 契约）、
    //       `offload.ts` **+1,894**（载荷带变量名录、`dimRefs` 随批次回传）、
    //       `erb-parser/src/index.ts` **+113**（出口）、`plugin-api/src/index.ts` **+105**（契约出口）。
    //     · 形态：**没有把字节挪出图的选项**——查找引用的供方在常驻注册面上，判据必须同在图里
    //       （挂懒边只会让 Shift+F12 与 F12 用上两把尺子）。判据面因此如实上调：
    //       ⇒ KB 闸 **3,569 → 3,613**（红沿 3,700,224 B，机械余量 **364 B**——本格按读数贴闸，
    //       下一枚进图字节**必须先出图**）。文件闸 197 不动。
    //     · **追加：长度维修复（本批自查，同一天）**——形状键的"长度"这一维在 `ß` → `SS`
    //       这类"大写改长度"的映射上不成立（门的键取原文长度，名录里存的是大写名）。修法是让
    //       切段那一趟顺手报一枚 `exact` 旗子（`DIM_NAME_CLASS` 多一格 `3`＝名字字符但大写会
    //       改长度），旗子为假的段整个绕过门、交 `has` 裁决。逐枚归因：`scanner.ts` **+1,238**
    //       （表注 + `dimNameClassAt` 的三值 + 遍历里两处 `3` 判断）、`references.ts` **+352**
    //       （`scanDimRuns` 用旗子 + 键注写清长度维的前提），求和 **+1,590**，与读数
    //       **3,699,859 → 3,701,449 B** 逐字节相等。⇒ KB 闸 **3,613 → 3,615**（红沿
    //       3,702,784 B，机械余量 **1,335 B**）。文件闸 197 仍不动。
    //     · **收口批（2026-11-05，同日）**：三处被写成"留给下一批"的口径一次做完——
    //       ① 归一化器从"只折 `[a-zａ-ｚ]`"收口成严格等于 `toUpperCase()`（函数腿同受益），
    //       ② 提及位置也能按 Shift+F12（`dimNameRunAt` 与索引扫描同源），
    //       ③ 快照 v17 → v18 代际门 + 真语料迁移读数。读数 **197 文件 / 3,624 KB · 3,711,004 B**
    //       （对照上一批终树 **3,701,449 B**，本批 **+9,555 B**，零新进图文件）。
    //     · 逐枚归因（当前树 `statSync` vs `git cat-file -s 04e5975b:…`，**五枚求和 = 总差
    //       逐字节相等**）：`references.ts` **+2,788**（`CASE_FOLD_*` 消费、`dimNameRunAt`、
    //       `normalizedUpper` 可选 flag、形状门读表）、`snapshot.ts` **+2,128**（v18 头注、
    //       `REFS_FOLD_VERSION`、`sourceVersion` 两处装配、准入表 `[18]`）、
    //       `symbols.ts` **+1,850**（两条入口判据 + 提及取词 + 名录闸）、
    //       `scanner.ts` **+1,825**（预填表 + `DIM_NAME_CLASS` 四值 + `needsFold`）、
    //       `plugin.ts` **+964**（代际门三处短路）。测试文件 +15,802 B 不进图。
    //     · 形态不变，仍是常驻判据面。⇒ KB 闸 **3,615 → 3,624**（红沿 3,712,000 B，
    //       机械余量 **996 B**——按读数贴闸，下一枚进图字节**必须先出图**）。文件闸 197 不动。
    //   - **契约字节闸治理批（2026-11-05，本批；三路瘦身 + 契约提升）**：读数
    //     **197 文件 / 3,395 KB · 3,476,568 B**（对照本批起点 3,711,466 B，**−234,898 B**；文件数仍 197
    //     顶格）。三笔逐项（各自车道隔离 A/B，文件数均不变 ⇒ 类型文件确实被擦除、不在图里）：
    //     · `plugin-api/src/slots.ts` **116,458 → 1,774 B**（−114,684；112 条类型声明搬进
    //       `slots-types.ts`，图内只剩 3 张 `as const` 表；桶 11 个类型块改指 types、2 个值导出留原文件）；
    //     · `plugin-api/src/sugar.ts` **119,398 → 13,694 B**（−105,704；93 条声明搬进 `sugar-types.ts`，
    //       图内只剩 28 个运行时导出）；
    //     · `plugin-api/src/replay.ts` **18,226 → 3,262 B**（−14,964；类型搬进 `replay-types.ts`，图内只留
    //       `IRREDUCIBLE_PSEUDO` 与两个纯函数；`export type * from "./replay-types"` 保持旧导入路径可用）。
    //     ⇒ **闸下调 3,624 → 3,400 KB**（红沿 3,482,112 B，机械余量 ≈5.5 KB）；文件闸 197 不动。
    //     口径教训：类型文件必须**不被任何图内文件值 import**（只有 `import type` / `export type` 才擦除）；
    //     源码扫描型测试（读 `slots.ts` / `sugar.ts` / `replay.ts` 原文找闭集的那批）必须跟着改指
    //     `*-types.ts`，否则**静默变空断言 / 假绿**；`mcp.ts` 的 `declare module` 挂点也要跟着改
    //     （那一处 tsc 抓不到：挂错会在 `./slots` 上新造一份 `SlotMap`，让 `mcp.*` 静默掉出 `SlotName`）。
    //
    // 2026-11-07（MCP-PERF-S2 残账收口 · refs-live 折回）：S2 批把反向引用改成增量活视图时
    // 新增 `erb-parser/src/refs-live.ts`（16,480 B）进了开机图——读数一度 **198 文件 /
    // 3,501,261 B**（文件数与 KB 闸双红）。收口两步：
    //   ① `refs-live.ts` 整体并入既有图内文件 `incremental.ts`（导出面与语义逐字不变，
    //      消费方 import 改道；erb-parser 全量 884/894 零回退）⇒ **文件数回 197，文件闸不动**；
    //   ② 字节是编辑器运行时的常驻账（保存→引用 3s → <150ms 的增量引用流出账 + 倒排），
    //      **不是 MCP 运行时字节**（mcp-host 不在图，A/B 实证）——折叠不减少总字节
    //      （16,480 B 只是从独立文件搬进 `incremental.ts`，净 +156 B 节注）。
    //      逐项归因：`incremental.ts` **+16,636**（refs-live 全文 + 并入节注）；上游 B 系 /
    //      接入可见性 / UI kit 各批自 3,476,568 B 以来的零星增长合计约 +8.2 KB。
    //     ⇒ KB 闸 **3,400 → 3,430**（机械余量 ≈10.9 KB）。文件闸 197 不动
    //     （现读数 197 顶格，下一枚进图文件**必须先拆面**）。
    //
    //   - **MCP-PERF-S17 ps10 减面回血批（2026-11-07，本批）**：读数 **197 文件 / 3,273 KB ·
    //     3,351,259 B**（改前 **197 文件 / 3,512,830 B**，净 **−161,571 B / −157.8 KB**；
    //     文件数零变化）。**两枚闸值一字不动**（≤197 文件 / ≤3,430 KB）——减面不是抬闸：
    //     翻闸点 3,512,832 B 之下的余量从 **2 B** 回血到 **161,573 B**。
    //     · **前提先核（本批开工第一件事）**：看板卡点名的「settings / keybindings 两面的
    //       按钮搬各自懒页注册（约 −58 KB）」经走图取证**已是既成事实**——2026-10-23
    //       PS10-MENU-SPLIT 收口批（本文件上方同日段）已把那笔减法做完：现图内零
    //       settings-menu / keybindings / editor-options / editor-display-prefs /
    //       settings-search 面（逐枚探针零命中），菜单键位提示已吃纯数据叶子
    //       `keybinding-specs.ts`（11,770 B，**刻意在图**——第一波的落点形态），
    //       生效键位由 `ShellLayout` 挂载时经 `registerMenuKeybindingLookup` 注入。
    //       台账上方 282-283 行那两行是收口**之前**的欠账原文，读台账请读到同日收口段。
    //     · 本批改为执行走图报告工具（`tools/eager-graph-report.mjs`）的**可搬候选清单**：
    //       契约层七枚混装文件的类型面出图，形态照 S15 治理批（`b7e564c7`）——类型声明
    //       整块搬进 `*-types.ts` 图外叶子（**只许类型、零 const**），原文件留运行时真源
    //       并经文件尾 `export type *` 保持旧导入路径；判据注释随类型走，一字未删。
    //     · 七笔逐项（`git cat-file -s` 对账，图内净减合计 **161,571 B 与全图差逐字节相等**；
    //       括号里是图外新叶的字节）：
    //       `erb.ts` 73,462 → 28,884（−44,578；叶 46,202）·
    //       `events.ts` 37,412 → 7,790（−29,622；叶 31,200）·
    //       `platform.ts` 28,527 → 1,748（−26,779；叶 28,422）·
    //       `io.ts` 25,144 → 1,043（−24,101；叶 25,516）·
    //       `conditions.ts` 18,472 → 1,681（−16,791；叶 18,261）·
    //       `conventions.ts` 12,049 → 1,784（−10,265；叶 11,661）·
    //       `workspace.ts` 11,278 → 1,843（−9,435；叶 10,748）。
    //       **留在原文件的运行时面逐枚点名**（一枚都没进懒边、一枚都没藏）：erb 的
    //       `CANDIDATE_BUDGETS` / `ERB_PREPROC_*` / `ERB_SKIP_MARKERS` / `ERB_CONTINUATION_*`
    //       / `ERB_BLANK_*` / `ERB_ENGINE_*` 两张词表 / `buildFunctionLookup` 家族 / 槽位格式化；
    //       events 的 emit / sticky 两张白名单与分类 guard（`KernelEventName` /
    //       `StickyEventName` 派生类型随表）；platform 的 `DECODE_LABEL` / `DECODE_PROBE_POLICY`；
    //       io 的 `WriteNotAllowedError`；conditions 的 `dependencyKey`；conventions 的
    //       `CONVENTION_SEVERITY_ORDER`；workspace 的 `WORKSPACE_MANIFEST_FILE`。
    //       `CandidateBudgetTier`（`keyof typeof CANDIDATE_BUDGETS`）依赖运行时表，随之留原文件。
    //     · **判据随动（S15 口径教训的再次兑现）**：`kojo-market/tests/single-source.test.ts`
    //       三处闭集改指 `platform-types.ts`（`fetchText` / `marketDownload` 家族的**方法名
    //       原文**随 `PlatformBridge` / `RemoteService` 接口搬进类型叶），`FileIO` 负向闸
    //       补盖 `io-types.ts`——改前实拍 3 红、改指后 40/40，判据语义零放宽。
    //     · 成员断言（插件包只许两个常驻 + 已知漏点空集）全绿；「教程/项目级插件不在图」、
    //       「检索面只在懒边」、「语言面包只许叶子」等既有判据全绿；读数随跑打点在下面
    //       console（本批 197 文件与闸顶格持平——七枚新叶一枚都没进图，这正是
    //       "类型经 import type / export type 擦除"的图面形状，不是漏数）。
    //   - **ERB 诊断止血系列合流批（2026-11-07，本批；记录时 rebase 到 `a801a0f5`）**：读数
    //     **197 文件 / 3,316 KB · 3,395,213 B**（闸 ≤197 / ≤3,430 **一字未动**，余量 **117,619 B**）。
    //     改前＝dev `a801a0f5` 现取 **197 文件 / 3,360,610 B**（余量 152,222 B；上面 S17 格记的
    //     161,573 B 是 S17 当时的读数，S18–S21 又吃掉 9,351 B ⇒ 本批以现取为准，不抄台账）。
    //     ⇒ 本系列净 **+34,603 B**，逐文件归因（`--top 250` 两份榜单逐枚相减，**求和＝总差**）：
    //       `plugin-api/erb-lexical.ts` +8,937 与 `erb-code-prefix.ts` −4,111（**同一枚改名**，
    //       净 +4,826＝引擎名字尺 4,442 + 合并头注 384）· `erb-parser/references.ts` +6,869 ·
    //       `arity.ts` +6,682 · `app/ui/project-diagnostics.ts` +6,626 · `problem-store.ts` +2,549 ·
    //       `erb-vocab/control-flow.ts` +2,188 · `erb-parser/scanner.ts` +1,498 ·
    //       `project-scan-schedule.ts` +1,075 · `offload.ts` +605 · `plugin-api/index.ts` +593 ·
    //       `undefined-name.ts` +440 · `erh.ts` +435 · `structure.ts` +384 · `declarations.ts` +133 ·
    //       `symbols.ts` +82 · `completion.ts` +15 · `condition-extractor/extract.ts` −397。
    //     **文件闸为何没抬**：本系列在旧基线上曾把 197→198（新增零 import 叶子
    //     `plugin-api/erb-name-ruler.ts`）；rebase 到 S17 之后的 dev 时，197 是对面专门
    //     守回的顶（`f41dd384` 把 refs-live 折回 incremental 就为回这一格）⇒ **不抬闸**，
    //     改把两把**落点约束逐字相同**的 ERB 词法尺（行首代码前缀 + 引擎名字段）合成一枚
    //     `erb-lexical.ts`：都是契约层零 import 叶子、都被 `scanner.ts` 再导出、都受同一条裸
    //     node 约束（`gen-erb-structure.mjs` 动态 import scanner ⇒ 根入口的无扩展名导入会崩）。
    //     判据份数不变（各仍只有一份定义；守门测试改指新路径，并加钉「名字尺三符号不进桶」），
    //     图内净少一枚文件。口径教训：**预算闸不许为合流放宽**——同约束叶子合并是设计收敛，
    //     抬闸是把债留给下一批。另：S7 的缓存命中路径绕开了 D10 唯一的 `credit()`，合流时补上
    //     （不补则暖缓存下覆盖游标永不收敛，`remaining` 永远 >0）。
    //   - **终态读数（同批，rebase 到最新 dev `97e9104b` = MCP 收口六提交落地之后）**：
    //     **197 文件 / 3,321 KB · 3,400,370 B**，余量 **112,462 B**；文件顶仍顶格（196 不行，
    //     197 是对面守回的顶）。相对上一格 +5,157 B，全部来自本批随后的**诚实性修订**：
    //     结构诊断的 `source` 从调用点搬进 `structureDiagnostic` 单一形状（+字段与头注）、
    //     D10×S7 合流的三段判据头注、以及 `skip` 的分支说明。
    //     基线复核（游离树取数，不是抄台账）：dev `97e9104b` 现取 **197 文件 / 3,360,610 B**，
    //     与上一格记的 `a801a0f5` **逐字节相同** ⇒ MCP 那六提交一枚都没进开机图（设置面走懒边），
    //     故本系列对基线的净增＝3,400,370 − 3,360,610 = **+39,760 B**（上一格的 +34,603 是
    //     中途读数，之后又落了 source 搬家的字段与三段判据头注）。
    //   - **erbdiag 收口系列（2026-11-29 本批：P2-7 真值订正 + P3 上游 45 函数填账）**：
    //     本批唯一进图改动 = `erb-parser/builtins.ts` **净 +1,745 B**（45 行上游签名快照合并，
    //     P1-6 锁档钉死的 45 名欠账填账——snake 4.981 函数面 349 名全数进内建表，真源 =
    //     `tools/data/upstream-builtin-signatures.tsv`，锁档判据 (c) 改钉「差集为空 + 45 名齐 +
    //     签名抽查」）。数据是真值不是赘肉；`BUILTIN_FUNCTION_NAMES` 的单一真源就在 eager 表，
    //     无法等价出图。
    //   - **收口读数（同批，rebase 到最新 dev `8fefaca5` 之后现取）**：
    //     **197 文件 / 3,421 KB · 3,503,348 B**，距闸 3,430 KB 余量约 9 KB ⇒ **本批不抬闸**。
    //     （批次分支上曾据 rebase 前读数 3,432 KB 抬到 3,433；合流后对面 ERB-first 工作台重构
    //     把开机图净减约 11 KB，该抬闸已撤回。）文件顶仍顶格 197。口径同前：**预算闸不为合流
    //     放宽**，也不给装得下的批次留白余量。
    //   - **ERB-first 补账批（2026-11-29）**：普通文件夹会话 / Untitled / 工作流休眠等
    //     首屏真消费进图，净 +10,713 B（3,503,348 → 3,514,061 B）。文件顶仍 197；
    //     KB 闸 **3,430 → 3,433**（余量 1,331 B），不为批次留白。
    //   - **ERBDIAG 三路池铺轨批（2026-11-29，组长批）**：现读数 **200 文件 / 3,441 KB ·
    //     3,523,199 B**（+3 文件 / +9,138 B）。两枚闸按新增 eager 面逐文件归因后上抬
    //     （文件 197 → **200**、KB 3,433 → **3,441**，机械余量 385 B）：
    //       · +2,089 B `erb-parser/form-placeholders.ts`（FMT 车道影子桩，**新进图**）
    //       · +2,111 B `erb-parser/dataflow.ts`（FLOW 车道影子桩，**新进图**）
    //       · +2,000 B `erb-parser/type-check.ts`（TYPE 车道影子桩，**新进图**）
    //       · +2,328 B `erb-parser/offload.ts`（三个 LANE-SLOT 接缝 + 失败账三枚 rule 名）
    //       · +610 B `plugin-api/diagnostic-copy.ts`（三段 LANE 登记区，纯注释零运行时）
    //       · +407 B 两枚宿主影子过滤点（`decorationsToMarkers` / `EditorPane` 问题面板映射）
    //     `plugin-api/slots-types.ts` 的 `LineDecoration.shadow`（+653 B）是**类型面**、不进图，
    //     故不计入上表（类型经 `import type` 擦除）。三枚桩现在恒返回 `[]` ⇒ 行为零变化；
    //     车道填实现时的字节增量由组长逐批再归因，**不许车道自己改这一格**。
    //   - **ERBDIAG 三路池 · U5 FLOW 未使用局部 `#DIM`（2026-11-29，flow 车道落 dev，组长抬闸）**：
    //     现读数 **200 文件 / 3,454 KB · 3,537,072 B**（+13,873 B；文件数 200 不变，无新进图文件）。
    //     KB 闸 3,441 → **3,454**（余量 0 B——再进图必须先出图）。逐文件归因：
    //       · +13,634 B `erb-parser/dataflow.ts`（U5 本体：39 行恒 `[]` 桩 → 函数域归集 + 读侧扫描；
    //         全部产出 `shadow: true`，宿主上屏 0 条 ⇒ 行为零变化）
    //       · +239 B `plugin-api/diagnostic-copy.ts`（`ERB_UNUSED_LOCAL_DIM` 码 + 中文短名）
    //     真语料误报读数**未实测**（本机语料不在盘）：翻闸（治理 U1/U2 落地后）前须补真语料对拍。
    //   - **ERBDIAG 三路池 · U3 FMT 占位符对账（2026-11-29，fmt 车道落 dev，组长抬闸）**：
    //     现读数 **200 文件 / 3,467 KB · 3,549,940 B**（+12,868 B；文件数 200 不变，无新进图文件）。
    //     KB 闸 3,454 → **3,467**（余量 0 B——再进图必须先出图）。逐文件归因（git blob 字节）：
    //       · +11,851 B `erb-parser/form-placeholders.ts`（2,089 → 13,940：U3 本体，PRINTFORM 族
    //         单行解析 + 序号对账；四码全部 `shadow: true`，宿主上屏 0 条 ⇒ 行为零变化）
    //       · +1,017 B `plugin-api/diagnostic-copy.ts`（四枚 `ERB_FORM_PLACEHOLDER_*` + 中文短名；
    //         本文件自 86c46c22 累计 +1,256，其中 239 B 已计入上一格 flow 车道）
    //     真语料误报读数**未实测**（本机语料不在盘）：BOARD 判据要求误报压到个位数才许翻闸。
    //   - **ERBDIAG 三路池 · U1 GOV 单条抑制（2026-11-29，gov 车道落 dev，组长抬闸）**：
    //     现读数 **200 文件 / 3,482 KB · 3,565,663 B**（+15,723 B；文件数 200 不变，无新进图文件）。
    //     KB 闸 3,467 → **3,482**（余量 0 B——再进图必须先出图）。逐文件归因（git blob 字节）：
    //       · +13,896 B `erb-parser/offload.ts`（`/* --- GOV-PURGE --- */` 过滤段 + 抑制指令解析 /
    //         合并 / 动作计划；**刻意折进既有 eager 模块**，不为本车道新开 eager 文件——
    //         文件闸 200 已顶格，新开一枚就得先出图）
    //       · +1,236 B `erb-parser/plugin.ts`（`erb-suppress` codeAction 注册一条，order 31）
    //       · +591 B `plugin-api/diagnostic-copy.ts`（`ERB_INVALID_SUPPRESS_DIRECTIVE` + 中文短名；
    //         GOV 段刻意落在数组顶端 / labels 末尾，与三段 LANE 标记不相邻）
    //     `app/ui/problem-menu.ts`（+1,193 B，「忽略此条」菜单项）**不在开机图内**（面板懒 chunk），
    //     故不占闸；上表三项之和 15,723 B 与总增量逐字相等。
    //     抑制是**源头过滤**（不发波浪线、不进面板、MCP 读到的也不含），不是宿主画时跳过。
    //   - **ERBDIAG 三路池 · U4 FMT 跳转标签目标（2026-11-29，fmt 车道落 dev，组长抬闸）**：
    //     现读数 **201 文件 / 3,492 KB · 3,575,347 B**（+9,684 B / **+1 文件**）。逐文件归因：
    //       · +8,148 B `erb-parser/label-targets.ts`（U4 本体，**新进图**：`GOTO`/`JUMP`/`TRYJUMP`
    //         的 `$标签` 目标存在性；全部 `shadow: true`，宿主上屏 0 条）
    //       · +1,266 B `erb-parser/offload.ts`（fmt SLOT 第二条腿 + `options.labelNames` 覆盖位 +
    //         失败规则名 `label-targets`）
    //       · +272 B `plugin-api/diagnostic-copy.ts`（`ERB_LABEL_TARGET_MISSING` + 中文短名）
    //     **文件闸 200 → 201**（本批是本轮唯一一枚确有必要的进图文件：跳转目标检查是独立判据腿，
    //     与占位符对账不共语言；折进 `offload.ts` 会把两条腿的解析搅在一起，得不偿失）。
    //     KB 闸 3,482 → **3,492**（余量 0 B——再进图必须先出图）。
    //   - **ERBDIAG 三路池 · U6 FLOW 未赋值先读（2026-11-29，flow 车道落 dev，组长抬闸）**：
    //     现读数 **201 文件 / 3,503 KB · 3,586,831 B**（+11,484 B；文件数 201 不变，无新进图文件）。
    //     KB 闸 3,492 → **3,503**（余量 0 B）。逐文件归因（git blob 字节）：
    //       · +10,801 B `erb-parser/dataflow.ts`（U6 收集器 + 与 U5 共用的声明判据 `inspectDecl`
    //         + U6 口径与 fail-open 清单头注；全部 `shadow: true`）
    //       · +410 B `erb-parser/offload.ts`（flow SLOT 第二条腿 + 失败规则名 `dataflow-assign`）
    //       · +273 B `plugin-api/diagnostic-copy.ts`（`ERB_READ_BEFORE_ASSIGN` + 中文短名）
    //   - **ERBDIAG 三路池 · U2 GOV 规则开关 + baseline（2026-11-29，gov 车道落 dev，组长抬闸）**：
    //     现读数 **201 文件 / 3,524 KB · 3,608,967 B**（+22,136 B；文件数 201 不变，无新进图文件）。
    //     KB 闸 3,503 → **3,524**（余量 0 B）。逐文件归因（git blob 字节）：
    //       · +15,624 B `erb-parser/offload.ts`（治理段：规则/码策略 + 基线棘轮 + 治理态选项与
    //         结果账 `disabledByPolicy` / `baselineMatched`；空策略缺省 ⇒ 与改动前逐字同形）
    //       · +6,230 B `erb-parser/plugin.ts`（治理态读写、`governanceSnapshot()` 服务暴露、
    //         被关规则可见性那条 info 诊断）
    //       · +282 B `plugin-api/diagnostic-copy.ts`（`ERB_GOVERNANCE_SWITCH_ACTIVE` + 中文短名）
    //     `plugin-api/erb-types.ts`（+1,421 B，服务契约扩两个只读方法）是**类型面**、不进图，不计。
    //   - **ERBDIAG 三路池 · U7 FLOW 不可达代码（2026-11-29，flow 车道落 dev，组长抬闸）**：
    //     现读数 **201 文件 / 3,531 KB · 3,615,278 B**（+6,311 B；文件数 201 不变）。
    //     KB 闸 3,524 → **3,531**（余量 0 B）。逐文件归因（git blob 字节）：
    //       · +5,652 B `erb-parser/dataflow.ts`（U7 第三收集器：`RETURN` 后同层语句；
    //         `TRYGOTO` 一族不建边、`GOTO`/`JUMP` 与分支块内 RETURN 整个放行）
    //       · +414 B `erb-parser/offload.ts`（flow SLOT 第三条腿 + 失败规则名 `dataflow-unreachable`）
    //       · +245 B `plugin-api/diagnostic-copy.ts`（`ERB_UNREACHABLE_CODE` + 中文短名）
    //   - **ERBDIAG 三路池 · U8 TYPE 赋值类型不符（2026-11-29，type 车道落 dev，组长抬闸）**：
    //     现读数 **201 文件 / 3,545 KB · 3,629,862 B**（+14,584 B；文件数 201 不变）。
    //     KB 闸 3,531 → **3,545**（余量 0 B）。逐文件归因（git blob 字节）：
    //       · +14,076 B `erb-parser/type-check.ts`（1,999 → 16,076：U8 本体，`#DIM` 族声明真源 +
    //         右值可证常量对账 + 14 条 fail-open 头注；两码全部 `shadow: true`，宿主上屏 0 条）
    //       · +508 B `plugin-api/diagnostic-copy.ts`（`ERB_ASSIGN_STR_FROM_NUMBER` /
    //         `ERB_ASSIGN_NUM_FROM_STRING` + 中文短名）
    //   - **ERBDIAG 三路池 · U11 TYPE 实参档解锁（2026-11-29，gov 车道落 dev，组长抬闸）**：
    //     现读数 **201 文件 / 3,548 KB · 3,633,477 B**（+3,615 B；文件数 201 不变）。
    //     KB 闸 3,545 → **3,548**（余量 0 B）。逐文件归因（git blob 字节）：
    //       · +1,349 B `erb-parser/offload.ts`（arity 腿投影闸：显式选项 > 治理放行 > 编译期缺省）
    //       · +1,333 B `erb-parser/plugin.ts`（`missingRequiredEnabled` 持有态 / 落盘 / 服务方法）
    //       · +933 B `erb-parser/arity.ts`（影子档标识 `arity/missing-required` + 收窄判断的头注台账）
    //     `plugin-api/erb-types.ts`（+542 B，服务契约再扩一个 additive 可选方法）是类型面、不进图。
    //     本档**默认仍为关**：收窄所需的「基础名作用域」事实不在本层契约里，没有真语料读数就不翻默认值。
    //   - **ERBDIAG 三路池 · U9 TYPE 二元运算两侧（2026-11-29，type 车道落 dev，组长抬闸）**：
    //     现读数 **201 文件 / 3,558 KB · 3,643,286 B**（+9,809 B；文件数 201 不变）。
    //     KB 闸 3,548 → **3,558**（余量 0 B）。逐文件归因（git blob 字节）：
    //       · +9,330 B `erb-parser/type-check.ts`（U9 收集器 + 与 U8 共用的 `buildDeclMap` /
    //         `provenOperandType`；两码 `ERB_ARITHMETIC_WITH_STRING` / `ERB_COMPARE_CROSS_TYPE`
    //         全部 `shadow: true`；`+` 同类可加可拼、跨类放行）
    //       · +479 B `plugin-api/diagnostic-copy.ts`（两枚新码 + 中文短名）
    //   - **ERBDIAG 三路池 · U14 REFAC 调用层级不可证边（2026-11-29，refac 车道落 dev，组长抬闸）**：
    //     现读数 **201 文件 / 3,562 KB · 3,647,221 B**（+3,935 B；文件数 201 不变）。
    //     KB 闸 3,558 → **3,562**（余量 0 B）。逐文件归因（git blob 字节，三项之和与总增量逐字相等）：
    //       · +3,275 B `erb-parser/symbols.ts`（入边 / 出边两枚 `unprovable` 收集器 + fail-open 头注）
    //       · +616 B `erb-parser/plugin.ts`（`provideErbCallHierarchy` 带 `unprovable`，非空才带）
    //       · +44 B `erb-parser/index.ts`（barrel 再导出两枚收集器）
    //     不进图的两项：`app/ui/CallHierarchyOverlay.tsx`（+1,452 B，浮层懒链）、
    //     `plugin-api/slots-types.ts`（+590 B，`unprovable?: readonly string[]` 类型面）。
    //     只读视图：零写盘、零诊断产出，本单不进 `diagnostic-copy.ts` 码表。
    //   - **ERBDIAG 三路池 · U12 REFAC 提取到新函数（2026-11-29，refac 车道落 dev，组长抬闸）**：
    //     现读数 **202 文件 / 3,579 KB · 3,665,300 B**（+18,079 B，**文件数 201 → 202**）。
    //     文件闸 201 → **202**、KB 闸 3,562 → **3,579**（余量各 0）。逐文件归因（git blob，
    //     进图两项之和与总增量逐字相等）：
    //       · **+16,477 B `erb-parser/src/extract-function.ts`（新文件，进图）**——纯计划器，
    //         零 IO / 零 Monaco / 零诊断；codeAction 契约是同步提供 edits、无异步计划通道，
    //         只能被 `plugin.ts` 静态 import，走不了懒面（这是本单唯一新进图文件）
    //       · +1,602 B `erb-parser/plugin.ts`（order 32 `erb-extract-function` 注册段）
    //     不进图的三项（+1,372 B，与差额逐字相等）：`app/ui/editor-global-providers.ts`
    //     +863 B（选区放行 / 缓存键）、`app/monaco/kojo-code-action.ts` +149 B（选区透传）、
    //     `plugin-api/slots-types.ts` +360 B（`selection?` 类型面）。
    //   - **ERBDIAG 三路池 · U10 TYPE 实参↔形参对位（2026-11-29，type 车道落 dev，组长抬闸）**：
    //     现读数 **202 文件 / 3,583 KB · 3,668,976 B**（+3,676 B；文件数 202 不变）。
    //     KB 闸 3,579 → **3,583**（余量 0）。归因：`erb-parser/src/type-check.ts` **+3,676 B**，
    //     `plugin-api/diagnostic-copy.ts` **0 B**（本单零新码）。
    //     **这一格是负结果落地**：形参类型事实在契约层不可得（`ErbParam` 只有 name/hasDefault、
    //     默认值表达式被 scanner 丢弃、本腿输入不带索引），故收集器恒空、不产码，只留 seam 与
    //     头注里那三格缺失事实——字节几乎全是文档。**开机图余量已耗尽的第二笔，记账用。**
    //   - **ERBDIAG 三路池 · U13 REFAC 语义快修补齐（2026-11-29，refac 车道落 dev，组长抬闸）**：
    //     现读数 **202 文件 / 3,595 KB · 3,681,359 B**（+12,383 B；**文件数守住 202 零新进图**）。
    //     KB 闸 3,583 → **3,595**（余量 0）。逐文件归因（git blob，两项之和 = 总增量，逐字相等）：
    //       · +10,934 B `erb-parser/src/structure-fix.ts`（追加语义快修节 + 八枚码处置表头注）
    //       · +1,449 B `erb-parser/plugin.ts`（order 33 `erb-semantic-fix` 注册段）
    //     不进图（测试）：`semantic-fix.test.ts` 9,498 / `plugin.test.ts` +3,098 /
    //     `quickfix-surface-matrix.test.ts` +6,642。
    //     处置口径记账：8 枚码位里 **2 枚给快修**（EXTRA / UNUSED_LOCAL_DIM，各带改完复检归零
    //     闭环）、**6 枚明确拒修**（补位=发明值、重排序号=改映射、补标签=改控制流、补初值=猜量纲、
    //     删不可达段=替作者裁意图），拒修理由进头注，没有为凑数造快修。
    //   - **ERBDIAG 真语料误报普查后的 TYPE 收窄（2026-11-30，type 车道落 dev，组长抬闸）**：
    //     现读数 **202 文件 / 3,596 KB · 3,682,189 B**（+830 B；文件数 202 不变）。
    //     KB 闸 3,595 → **3,596**（余量 0）。归因：`erb-parser/src/type-check.ts` **+830 B**；
    //     `plugin-api/diagnostic-copy.ts` 0 B（零新码）。
    //     改动性质：**误报收窄**——真语料里 `"a/" * 3` 是引擎合法的文字列重复（`OperatorMethod.cs`
    //     的 `MultStrInt`），原判据把它当算术错报；`*` 一侧文字列一侧数值改放行（两侧顺序都收），
    //     `*` 两侧同类文字列仍报。普查读数 2/2 → **0/0**。
    //   - **ERBDIAG 真语料普查后的 FMT 标签名尺修复（2026-11-30，fmt 车道落 dev，组长抬闸）**：
    //     现读数 **202 文件 / 3,598 KB · 3,684,385 B**（+2,196 B；文件数 202 不变）。
    //     KB 闸 3,596 → **3,598**（余量 0）。逐文件归因（git blob，两项之和 = 总增量）：
    //       · +1,647 B `erb-parser/src/label-targets.ts`（目标槽改用标签尺 + 动态边界切名守卫）
    //       · +549 B `erb-parser/src/completion.ts`（导出标签字符尺 `LABEL_NAME_CHAR_RE` 作单源；
    //         `MODEL_TOKEN_CLASS` 记号尺**一字未动**，故着色/改名/引用读数零漂移）
    //     改动性质：**误报收窄**——语料标签大量用全角下划线 `＿`(U+FF3F)，目标侧此前借了不含它的
    //     记号尺、在 `＿` 处截断成前缀 ⇒ 假红。普查读数 26/11 文件 → **7/6**，改后 7 条**全是跨文件
    //     引用**（同文件内零误报）；跨文件可见性未证，按未决保留。
    //   - **ERBDIAG 真语料普查后的 FLOW 三修（2026-11-30，flow 车道落 dev，组长记账）**：
    //     现读数 **202 文件 / 3,592 KB · 3,677,750 B**（**−6,635 B，本池唯一一次负增长**；
    //     闸不动，仍是 ≤202 / ≤3,598 KB，余量回宽到 6 KB）。
    //     归因：`erb-parser/src/dataflow.ts` **−6,035 B**（U6 未赋值先读**整体退役**、U7 收集器
    //     重写为分支栈模型、U5 读侧守卫收窄）；`plugin-api/diagnostic-copy.ts` **−约 200 B**
    //     （退役码从 `NATIVE_SEMANTIC_CODES` 与 `DIAGNOSTIC_LABELS` 同时摘除）。
    //     真语料读数：`UNREACHABLE_CODE` 53,824/1,969 文件 → **568/85**（SIF 单行条件与 IF 兄弟
    //     分支毒化两条机制修掉，残余经 3,845 函数复核无机制性残留）；
    //     `UNUSED_LOCAL_DIM` 880/390 → **773/340**（`名:下标` 读位计已读）；
    //     `READ_BEFORE_ASSIGN` 459/141 → **0/0**，判据前提被证不成立（引擎装载期给未写初值的
    //     形参槽合成 0 / 空串，读到默认值是合法惯用法），**退役、永久零产出、永不翻闸**。
    //   - **U17 标签跳转槽对齐 + 全量跑三红销账（2026-11-30）**：现读数 **202 文件 / 3,594 KB ·
    //     3,679,858 B**（**闸不动**，≤202 / ≤3,598 KB，余量 4 KB）。归因：`erb-parser/symbols.ts`
    //     **+1,814 B**（跳转槽切分改跟 `LABEL_NAME_CHAR_RE`，全角 `＿` 标签的可解析引用 **0 → 18 处**）、
    //     `plugin-api/diagnostic-copy.ts` −约 40 B（`ERB_UNREACHABLE_CODE` 短名 15 字 → 11 字，
    //     过 12 字闸）、`app/ui/icons.tsx` +294 B（补注册 `eye-off`，表体 45 → 46 枚）。
    //     三处都是**全量池才暴露**的红：两条定向测试没覆盖到（`diagnostic-copy` 短名闸 /
    //     `icons-registry-closure` 图标册），一处是跨批文档漂移（MCP README 缺口账）。
    //   - **ERBDIAG 三个遗留单（2026-11-30，type + gov 两格落 dev，组长抬闸）**：
    //     现读数 **202 文件 / 3,601 KB · 3,687,699 B**（+7,841 B；文件数 202 不变）。
    //     KB 闸 3,598 → **3,601**（余量 0）。逐文件归因（git blob，五项之和 = 总增量，逐字相等）：
    //       · +4,221 B `erb-parser/src/type-check.ts`（U10 二次复核**负结果**：形参类型真源分层
    //         记账——`ARG`/`ARGS` 前缀本身已编码类型、裸私有名类型在函数体局部 `#DIM` 但契约无
    //         作用域字段；字节几乎全是带引擎出处的头注，**不扩契约、不加字段**）
    //       · +1,862 B `app/ui/problem-store.ts`（治理宿主座 seam：类型 + 注册/读取）
    //       · +940 B `erb-parser/src/plugin.ts`（五类改态后广播 `editor.decorationsInvalidated`）
    //       · +731 B `app/ui/App.tsx`（既有 effect 内动态 import 接线，静态边未增）
    //       · +87 B `erb-parser/src/index.ts`（barrel 补导出抑制解析器 + 两类型）
    //     不进图：`ProblemPanel.tsx` +3,223 / `problem-filter.ts` +3,658（均在懒 chunk）。
    //   - **ERBDIAG 跨文件标签可见性（2026-11-30，fmt 车道落 dev，组长抬闸）**：
    //     现读数 **202 文件 / 3,602 KB · 3,688,887 B**（+1,188 B；文件数 202 不变）。
    //     KB 闸 3,601 → **3,602**（余量 0）。逐文件归因（git blob，两项之和 = 总增量，逐字相等）：
    //       · +840 B `erb-parser/src/label-targets.ts`（标签腿命名空间收窄到 `GOTO/TRYGOTO/TRYCGOTO`）
    //       · +348 B `erb-parser/src/scanner.ts`（`parseLabelDefinition` 容忍 `$` 后空白）
    //     ⚠ 这两枚**在开机图里**（车道回执曾误记为懒 chunk——按文件数不变推断，未逐文件量字节；
    //     判据：进图与否只看逐文件 blob 增量，不看文件数）。
    //     改动性质：**判据纠偏**——标签表按引擎口径是**函数局部**（`ProcessRuntime.kt:4649` 按当前
    //     被调函数定义实例查 `CallLabel`），原任务假设的「项目级并集」会把真跨函数/跨文件错跳压掉，
    //     故未实现并集；真正缺的是两条：① 定义侧漏收 `$ 名`（`$` 后有空格）写法，② `JUMP` 系属
    //     `@函数` 命名空间却被塞进标签腿判。普查读数 7/6 → **0/0**。
    //     **余量归零**：下次动 `scanner.ts` / `label-targets.ts` / `type-check.ts` / `dataflow.ts`
    //     任一进图文件前，必须先出一笔负增长或抬闸需组长批。
    //   - **EDW P1 第一批（2026-12-01，CLI 转发 / git 只读 / 自动保存切窗口档 / 设置导入导出）**：
    //     现读数 **202 文件 / 3,602 KB · 3,688,939 B**（−11 B；文件数 202 不变）。
    //     闸不动（≤202 / ≤3,602 KB）。归因：只有 `app/ui/App.tsx` **−11 B**（新增两个 effect 与
    //     注释瘦身相互抵消）；`EditorPane.tsx` +786 / `SettingsPanel.tsx` +2,385 /
    //     `autosave-pref.ts` +1,128 / `settings-search.ts` +880 **均不在开机图**（逐文件 blob 增量
    //     为 0 才算不进图，文件数不变不能反推——上一条的教训）。新逻辑全部走动态边：
    //     `ui/cli-open.ts` / `ui/settings-transfer.ts` / `ui/settings-transfer-row.tsx`（lazy）/
    //     `ui/restore-session-pref.ts` 四枚一枚都不进图。
    //   - **EDW-WS-MODEL 抬闸（2026-12-01，项目 owner HOMEJIA-MAYBE 亲批）**：
    //     KB 闸 3,602 → **3,620**（机械余量 18,452 B ＝ 3,707,391 − 3,688,939）。
    //     **批件口径**：① 批准人＝项目 owner（强于「组长批」），批准理由＝EDW-WS-MODEL 剩余四格
    //     （普通文件夹进最近 / 附加根逐根授权 / Workspace Trust 前置闸 / 文件树展开位置恢复）
    //     全都要落进已有开机图文件，余额 0 时无法开工；② **文件数闸 202 一字不动**——新逻辑只许
    //     写进已在图里的模块（`recent-workspace-projects.ts` / `session-store.ts` / `WelcomeView`
    //     / `FileTree` / `App`），或挂动态边；新增一枚静态入图模块即红；③ 抬闸不当余额花：
    //     本批只许花在与四格直接相关的字节上，且收尾时把逐文件增量写回本条（照上两条的归因格式）。
    //   - **EDW-WS-MODEL 前两格（2026-12-01，最近文件夹 + 文件树展开位置恢复）**：
    //     现读数 **202 文件 / 3,613 KB · 3,699,999 B**（+11,060 B；闸 ≤202 / ≤3,620 KB，
    //     余量 **7,392 B**）。逐文件归因（git blob，三项之和 = 总增量，逐字相等）：
    //       · +4,370 B `app/ui/recent-workspace-projects.ts`（最近文件夹分表：清洗 / upsert /
    //         摘除 / 逐条等值 / KV 读写的纯逻辑）
    //       · +4,636 B `app/ui/WelcomeView.tsx`（「最近打开的文件夹」小区：列表 + 失效灰标 +
    //         探测 effect，行内不参与授权）
    //       · +2,054 B `app/ui/App.tsx`（读回 / 落盘 / 开文件夹成功即记 / 移除 / 两枚 prop）
    //     不进图：`app/ui/FileTree.tsx` **+4,284 B**（树是项目态才加载的懒 chunk——判据同前：
    //     逐文件 blob 增量与总增量之差恰等于它，故未计入图内字节）。
    //     余项两格（附加根逐根授权 / Workspace Trust 前置闸）要在内核写域与项目加载路径上动，
    //     预算也从这 7,392 B 里出；不够就再走一次抬闸申请，不许挤占判据。
    //   - **EDW-WS-MODEL 第三格（2026-12-01，附加根逐根授权）**：
    //     现读数 **202 文件 / 3,615 KB · 3,701,773 B**（+1,774 B）。归因：`app/ui/App.tsx`
    //     +1,774 B（两条 handler + 两枚 prop + `locationForbidRoots` 引一行）；
    //     `FileTree.tsx` / `ProjectView.tsx` 的改动全在懒 chunk 里（逐文件增量不计入），
    //     `src-tauri/src/lib.rs` 属 Rust 宿主不在 JS 图。
    //   - **EDW-WS-MODEL 第四 / 五格 + 抬闸（2026-12-01，组长接管后经 owner 授权）**：
    //     现读数 **203 文件 / 3,628 KB · 3,714,721 B**（+12,948 B；闸 **≤203** / **≤3,640 KB**）。
    //     **抬闸批件**：① 批准链＝owner 2026-12-01 当面授权「折中默认信任，到 3,640 KB」，
    //     组长（本 agent）执行；② KB 3,620 → **3,640**（机械上限 3,727,360 B，余 **12,639 B**）；
    //     ③ **文件数 202 → 203**——本批新增**恰一枚**静态入图模块 `app/ui/workspace-trust.ts`
    //     （信任判据 + 持久层 + 自动保存闸，7,259 B），这是「新增一枚静态入图模块即红」那条的
    //     显式豁免对象，除此之外不许有第二枚；④ 逐文件归因（git blob，三项之和 = 总增量，
    //     逐字相等）：+7,259 B 新模块 `workspace-trust.ts` / +3,838 B `use-project-session.ts`
    //     （信任判据接线、受限不载项目插件、关会话复位）/ +1,851 B `App.tsx`（trustSource
    //     在五条打开入口的接线 + 横幅两枚 prop + 多文件拖入）。
    //     不进图：`drag-drop.ts` +209 B、`ProjectView.tsx` +1,313 B、`EditorPane.tsx` +383 B
    //     （三者都是懒 chunk；差值与总增量恰等于上式三项之和 ⇒ 判据自洽）。
    //   - **AESTHETICS-1 批次 1（2026-12-02，欢迎页进标签栏）**：
    //     现读数 **205 文件 / ≈3,589 KB**（闸 **≤205** / **≤3,640 KB**；KB 不抬，吃的正是
    //     批次 0 负增长还出来的那 48,260 B）。归因：新增**两枚**静态入图模块——
    //     `app/ui/virtual-tabs.ts`（虚拟标签冻结表，`tabName` 按路径判性要先问它）与
    //     `app/ui/welcome-tab.ts`（`ensureWelcomeTab` 是启动播种/命令重开的唯一入口），
    //     两枚都是纯数据 + 纯函数，合计 < 4 KB。文件数 203 → 205 是这次唯一一次抬闸，
    //     理由是「标签身份」属于开机路径本身（不是可懒加载的界面）；此后不许再有第三枚。
    console.log(
      `[ps10-eager-graph] 开机图现读数：${files.length} 文件 / ${totalKb} KB · ${totalBytes} B（闸：≤205 文件 / ≤3,640 KB）`,
    );
    expect(totalKb).toBeLessThanOrEqual(3_640);
    expect(files.length).toBeLessThanOrEqual(205);
  });

  /**
   * **KW-31 减面批（2026-11-03）**：检索面一族从开机图里摘出去（`use-project-session.ts`
   * 关项目那一次 `resetSearch()` 改成动态边），这里把它**钉住**。
   *
   * 为什么单独一条而不靠体积闸：读数只会说"又涨了 87 KB"，说不出是谁拽的；这条直接点名
   * 一族五枚，并在涨回去的那一刻指出**是哪一枚文件重新静态引了它**。形态照文件头
   * 「教程正文一枚都不在开机图里」那条（成员断言 + 反空匹配自证两件套）。
   */
  it('检索面一族只在懒边之下（KW-31：唯一静态入口已改动态边，不许回来）', { timeout: 120_000 }, () => {
    const SEARCH_FAMILY = /app\/src\/(?:ui\/search-(?:store|query|scope|stream)|bridge\/search)\.ts$/;
    const leaked = files.filter((f) => SEARCH_FAMILY.test(f));
    expect(leaked).toEqual([]);
    // 反空匹配自证：允许跟动态边，这一族必须回图（否则上面那条可能只是正则拼错而恒真）
    const withDynamic = [...eagerClosure('packages/app/src/main.tsx', { followDynamic: true }).keys()];
    expect(withDynamic.filter((f) => SEARCH_FAMILY.test(f)).length).toBeGreaterThanOrEqual(5);
    // 静态边封口：开机图里任何一枚都不许再**静态**引这一族（谁引就点谁的名）
    const offenders: string[] = [];
    for (const rel of files) {
      const abs = path.join(repoRoot, rel);
      const src = readFileSync(abs, 'utf8');
      const specs: string[] = [];
      for (const m of src.matchAll(STATIC_IMPORT_RE)) if (hasValueBinding(m[1]!)) specs.push(m[2]!);
      for (const m of src.matchAll(EXPORT_FROM_RE)) specs.push(m[1]!);
      for (const s of specs) {
        const target = resolveSpec(s, abs);
        if (target && SEARCH_FAMILY.test(relOf(target))) offenders.push(`${rel} → ${s}`);
      }
    }
    expect(offenders).toEqual([]);
  });

  /**
   * **作品会话一族「拆不动的那一半」钉成闸（KW-31，2026-11-03）**。
   *
   * 台账那笔欠账（KW4C 段② 立、KW-4E 加严：「下一辆车先量拆得动吗，拆不动就把理由写死」）
   * 量完的结论是 **(c) 部分拆**：拆得动的那一格只有上面那条检索面的边（实测 −87,238 B /
   * −5 文件）；其余每一格都在**首屏**有真消费点（逐格读数与 `file:line` 见上一条用例的台账
   * 注释），把它们挪去懒边要么撞 React 的钩子次序（hook 不许挂在 `import()` 之后），要么
   * 就是别人车道源码级静态闸的落点（`ps10-boot-order` / `write-domain-admission` /
   * `dictionary-notice-ledger`）。**理由不能只写在注释里**——注释会变假话，所以这里钉两格：
   * ① 这一族必须在开机图里（首屏真在读，谁把它们藏进懒边就叫）；
   * ② 判据的**声明**只许住各自那一枚文件（搬到渲染侧就是五条腿各抄一份根，正是 WS-04
   *    立这张表要消灭的形状）。
   */
  it('作品会话一族：拆不动的那一半钉成闸（在图里 + 判据声明只住唯一落点）', () => {
    for (const rel of [
      'packages/app/src/ui/use-project-session.ts',
      'packages/app/src/ui/workspace-folders.ts',
      'packages/app/src/ui/use-workspace-folders.ts',
      'packages/app/src/ui/session-store.ts',
      'packages/app/src/ui/recent-workspace-projects.ts',
      'packages/app/src/ui/window-title.ts',
      'packages/app/src/ui/project-error-notice.tsx',
    ]) {
      expect(graph.has(rel), `${rel} 该在开机图里（首屏真消费；见本文件 KW-31 台账的逐格消费点）`).toBe(true);
    }
    /** 声明只住这一枚文件；别处出现同名 `export function` ⇒ 第二份根模型长了出来 */
    const SINGLE_HOME: Record<string, string> = {
      sessionWorkspaceRootOf: 'packages/app/src/ui/workspace-folders.ts',
      sessionDisplayRootOf: 'packages/app/src/ui/workspace-folders.ts',
      topLevelRootFolders: 'packages/app/src/ui/workspace-folders.ts',
      kojoDomainGapNotice: 'packages/app/src/ui/workspace-folders.ts',
      workspaceGapsOf: 'packages/app/src/ui/workspace-folders.ts',
      planRecentWorkspaceOpen: 'packages/app/src/ui/recent-workspace-projects.ts',
      windowTitleForSession: 'packages/app/src/ui/window-title.ts',
      planSessionRestore: 'packages/app/src/ui/session-store.ts',
      probeExistingPaths: 'packages/app/src/ui/session-store.ts',
      sessionLastKindOf: 'packages/app/src/ui/session-store.ts',
    };
    const appSrcFiles: string[] = [];
    const walk = (dir: string): void => {
      for (const entry of readdirSync(dir, { withFileTypes: true })) {
        const abs = path.join(dir, entry.name);
        if (entry.isDirectory()) walk(abs);
        else if (/\.tsx?$/.test(entry.name)) appSrcFiles.push(relOf(abs));
      }
    };
    walk(path.join(repoRoot, 'packages/app/src'));
    expect(appSrcFiles.length).toBeGreaterThan(100); // 自证：扫到东西了，不是空集合恒真
    const declared: Record<string, string[]> = {};
    for (const rel of appSrcFiles) {
      const src = readFileSync(path.join(repoRoot, rel), 'utf8');
      for (const name of Object.keys(SINGLE_HOME)) {
        if (new RegExp(`^export (?:async )?function ${name}\\b`, 'm').test(src))
          (declared[name] ??= []).push(rel);
      }
    }
    for (const [name, home] of Object.entries(SINGLE_HOME))
      expect(declared[name], `${name} 的声明落点`).toEqual([home]);
  });

  /**
   * **「懒而不丢」封口（KW-31，2026-11-03）**：上面那条减面把 `resetSearch` 改成动态取，
   * 于是留下一个新的偷懒形状——**把这一次清除整格删掉**同样能让开机图变小、还不用维护注释。
   * 删掉它就是铁律 4 的反面（项目关了、旧检索结果留在屏后头，作者下一次开项目看见别人的路径）。
   * 所以这里按源码顺序钉三格（口径照 `ps10-boot-order.test.ts`：判据本体就是"谁先谁后"）：
   * ① 动态取必须**在拆除序之前**（`reset` 的契约是同步执行完毕，见 `project-close.ts` 的
   *    `reset` 注 —— 把 await 挪进 `reset` 里面就是改行为）；
   * ② 取到的函数必须在 `reset` 里**真被调用**；
   * ③ 取不到那一路必须**出声**（不许 `catch {}` 把失败吞成"没做过"）。
   */
  it('关项目那条腿「懒而不丢」：动态取在拆除序之前、取到仍同步清检索态、取不到出声', () => {
    const src = read('packages/app/src/ui/use-project-session.ts');
    const load = src.indexOf(`await import('./search-store')`);
    const teardown = src.indexOf('await closeProjectSession({');
    const call = src.indexOf('resetSearch?.();');
    expect(load).toBeGreaterThan(-1);
    expect(teardown).toBeGreaterThan(-1);
    expect(call).toBeGreaterThan(-1);
    // ① 先取后拆（取函数这件事在 closeProjectSession 之前）
    expect(load).toBeLessThan(teardown);
    // ② 调用点在拆除序内部、`reset` 本体里（`reset: () => {` 之后才算）
    expect(src.indexOf('reset: () => {')).toBeLessThan(call);
    expect(call).toBeLessThan(teardown + 20_000); // 同一次 closeProject 内（远端不许另起一处调用）
    // ③ 失败出声：catch 里必须有 notify，且不许出现空 catch
    const catchBody = src.slice(src.indexOf('} catch (e: unknown) {', load), src.indexOf('}', src.indexOf('}', src.indexOf('} catch (e: unknown) {', load)) + 1) + 1);
    expect(catchBody).toContain('notify({');
    expect(src).not.toMatch(/catch\s*\{\s*\}/);
    // ④ 静态边不许以"顺手改回去"的形态复活
    expect(src).not.toMatch(/^import\s+\{[^}]*resetSearch[^}]*\}\s*from\s*'\.\/search-store'/m);
  });

  /**
   * **叶子纪律**（B1 立的，理由见上一条注释里的"差点翻车"）。
   *
   * `@kojo/kojo-lang` 的桶 re-export 了整个语言面（约 85 KB）。开机图里任何一枚文件
   * 引桶，就等于把整包挂上欢迎页。所以：**进首屏的代码只许引叶子**。
   *
   * 为什么单独一条而不并进体积闸：读数只能告诉你"涨了 82 KB"，说不清**是谁**；
   * 这条直接点名文件与 specifier。而且它在涨之前就红——体积闸要等累计够量才响。
   *
   * SDK B5a：同样的形状多了一枚 `@kojo/kojo-sdk`——它的桶把**契约面 + 结构协议 + 角色表**
   * 一起 re-export（还会经 `structure-protocol` 值引 core 的桶）。判据与 `kojo-lang` 逐字
   * 相同（"不许引桶、只许引叶子"），只是取证点从一枚包变成两枚：这不是放宽，是新包进图时
   * 必须回答的同一个问题。
   */
  it('开机图里对语言面库 / 可搬运任务包的引用必须是叶子（不许引桶：桶 = 整包）', () => {
    // PS10-LEAK 批加了第三枚：`@kojo/plugin-condition-extractor` 的桶把 `engine` / `snapshot`
    // 一起 re-export（约 78 KB），装配层要的只是 `offload` 里那一个造表工厂。
    const barrels = new Set(['@kojo/kojo-lang', '@kojo/kojo-sdk', '@kojo/plugin-condition-extractor']);
    const offenders: string[] = [];
    for (const rel of files) {
      const src = readFileSync(path.join(repoRoot, rel), 'utf8');
      for (const m of src.matchAll(STATIC_IMPORT_RE)) {
        if (!hasValueBinding(m[1]!)) continue;
        if (barrels.has(m[2]!)) offenders.push(`${rel} → ${m[2]}`);
      }
      for (const m of src.matchAll(EXPORT_FROM_RE)) {
        if (barrels.has(m[1]!)) offenders.push(`${rel} → re-export ${m[1]}`);
      }
    }
    expect(offenders).toEqual([]);
  });
});
