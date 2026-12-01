/**
 * 工作区覆盖（per-project settings overrides）——**纯逻辑**，零 React、零 Monaco、可 node 单测。
 *
 * ## 它是什么
 *
 * 全局设置之上的一层**稀疏覆盖**：某个项目可以单独把「行高 / 空白符 / 折行 / 缩略图 / 缩进」
 * 定成别的值，其余一切照旧继承全局。优先级固定三档：
 *
 * ```
 * 内置缺省  <  全局设置  <  当前项目覆盖
 * ```
 *
 * 「取消覆盖」= **删掉这条记录**，不是把当前全局值复制进来——否则全局一改，项目就再也
 * 跟不上（继承能力被冻结成一份快照）。
 *
 * ## 存在哪
 *
 * 本机 `localStorage`（与 `indentation-pref` / `editor-display-prefs` 同一类真源），
 * **绝不写项目目录**：设置是个人阅读习惯，不该变成仓库资产，也不该为它引入项目目录写权限。
 * 项目搬家 / 换机器后配置丢失是**明确接受的行为**。
 *
 * 标识用**规范化后的项目根路径**（`pathKey`：分隔符统一、大小写归一、去尾斜杠），
 * 不用项目名或文件夹名——同名项目到处都有，路径才是身份。
 *
 * ## 存储结构（可扩展）
 *
 * ```json
 * {
 *   "schemaVersion": 1,
 *   "projects": {
 *     "d:/game/eratw": {
 *       "schemaVersion": 1,
 *       "updatedAt": "2026-12-01T13:05:00.000Z",
 *       "overrides": { "editor.lineHeight": 1.7, "editor.minimap": "off" }
 *     }
 *   }
 * }
 * ```
 *
 * `overrides` 是**通用键值表**，不是六个固定字段：以后加一项，只需在
 * {@link OVERRIDABLE_SETTINGS} 里登记一枚键 + 校验器，存储结构一个字不动。
 * 每份项目文档自带 `schemaVersion`：将来看懂了新版本的人（或导出/导入）能按版本迁移，
 * 而不是靠猜字段。
 *
 * ## 校验与迁移
 *
 * - 写入前一律过登记表的校验器；不认识的值**拒写**并把原因告诉调用方（不静默降级）。
 * - 读盘时逐键清洗；坏键、坏项目、坏整份文件都按**该键/该项目/整份缺席**处理，绝不抛。
 * - 文件版本**高于**本程序认识的版本 ⇒ 整份只读（{@link WORKSPACE_OVERRIDES_FUTURE}）：
 *   不认识的未来结构一旦被我们写回去，等于把新版本的数据打回旧格式。
 * - 迁移入口 {@link MIGRATIONS}：键 = 源版本，值 = 「把该版本的文件升到下一版」的纯函数。
 *   现在只有 v1（首版），表空着就是本版本的迁移面；加版本时在这里加一行。
 */

import { pathKey } from '@kojo/plugin-api';

/** 存储键（壳层私事，localStorage） */
export const WORKSPACE_OVERRIDES_KEY = 'kojo.workspace.overrides.v1';

/** 当前认识的 schema 版本 */
export const WORKSPACE_OVERRIDES_SCHEMA_VERSION = 1;

/** 最多记多少个项目（超出按 `updatedAt` 逐最旧；防止长年使用后无界增长） */
export const WORKSPACE_PROJECTS_LIMIT = 64;

/** 可覆盖的键（**这是唯一名单**：UI 的开关、设置的读写都从这里取，不在别处抄第二份） */
export type WorkspaceOverrideKey =
  | 'editor.indentation'
  | 'editor.renderWhitespace'
  | 'editor.wordWrap'
  | 'editor.minimap'
  | 'editor.lineHeight';

/**
 * 缩进覆盖值：与「状态栏那枚四档控件」逐字同源（`indentation-pref.ts` 的 `IndentChoice`）。
 *
 * **为什么不拆成 `editor.tabSize` + `editor.insertSpaces` 两键**：本项目的缩进定义就是
 * 一枚四档控件（Tab / Spaces:2 / Spaces:4 / Spaces:8），拆成两键会造出
 * `insertSpaces:false + tabSize:2` 这类无意义组合，还得为它编一条「非法就回退」的规矩。
 * 一个键、四个合法值，与作者在状态栏点出来的东西一一对应。
 */
export type IndentOverride = 'tab' | '2' | '4' | '8';

/** 空白符显示五档（与 `editor-display-prefs.ts` 的 Monaco 登记值同词） */
export const OVERRIDE_RENDER_WHITESPACE = ['none', 'boundary', 'selection', 'trailing', 'all'] as const;

/** 折行三档（与 `layout-pref.ts` 同词；`tier` = 跟随体量档） */
export const OVERRIDE_WORD_WRAP = ['tier', 'on', 'off'] as const;

/** 缩略图三档（与 `editor-display-prefs.ts` 同词） */
export const OVERRIDE_MINIMAP = ['follow', 'on', 'off'] as const;

/** 缩进四档（显示序 = 状态栏点击序） */
export const OVERRIDE_INDENT = ['tab', '2', '4', '8'] as const;

/** 行高的合法域：与 Monaco 的「字号倍数」语义一致（1.0–7.99；设置页只暴露三档预设） */
export const OVERRIDE_LINE_HEIGHT_MIN = 1;
export const OVERRIDE_LINE_HEIGHT_MAX = 7.99;

/** 一条可覆盖设置：键 + 作者面名字 + 校验器（返回清洗值，`null` = 拒收） */
export interface OverridableSetting {
  readonly key: WorkspaceOverrideKey;
  readonly label: string;
  readonly validate: (raw: unknown) => unknown | null;
}

function enumValidator<T extends string>(allowed: readonly T[]): (raw: unknown) => T | null {
  return (raw) => (typeof raw === 'string' && (allowed as readonly string[]).includes(raw) ? (raw as T) : null);
}

function indentValidator(raw: unknown): IndentOverride | null {
  if (raw === 'tab') return 'tab';
  if (raw === '2' || raw === '4' || raw === '8') return raw;
  // 数字形态宽容收下（将来若有人按 `tabSize` 口径导出过），统一成字符串档
  if (raw === 2 || raw === 4 || raw === 8) return String(raw) as IndentOverride;
  return null;
}

function lineHeightValidator(raw: unknown): number | null {
  const n = typeof raw === 'string' && raw.trim() !== '' ? Number(raw) : raw;
  if (typeof n !== 'number' || !Number.isFinite(n)) return null;
  if (n < OVERRIDE_LINE_HEIGHT_MIN || n > OVERRIDE_LINE_HEIGHT_MAX) return null;
  return Math.round(n * 100) / 100;
}

/**
 * **唯一名单**。新增一项覆盖 = 这里加一行 + 在合并点（`editor-display-prefs` /
 * `layout-pref` / `indentation-pref` 之一）认这个键；存储结构不动、迁移不动。
 */
export const OVERRIDABLE_SETTINGS: readonly OverridableSetting[] = [
  {
    // 缩进：本项目新开文件（以及没有单独存过档位的文件）默认怎么缩进
    key: 'editor.indentation',
    label: '缩进',
    validate: indentValidator,
  },
  {
    key: 'editor.renderWhitespace',
    label: '空白符显示',
    validate: enumValidator(OVERRIDE_RENDER_WHITESPACE),
  },
  { key: 'editor.wordWrap', label: '自动折行', validate: enumValidator(OVERRIDE_WORD_WRAP) },
  { key: 'editor.minimap', label: '缩略图', validate: enumValidator(OVERRIDE_MINIMAP) },
  { key: 'editor.lineHeight', label: '行高', validate: lineHeightValidator },
];

/** 键 → 登记项（UI 与读取侧共用） */
export const OVERRIDABLE_BY_KEY: Readonly<Record<WorkspaceOverrideKey, OverridableSetting>> = Object.fromEntries(
  OVERRIDABLE_SETTINGS.map((s) => [s.key, s]),
) as Record<WorkspaceOverrideKey, OverridableSetting>;

export function isOverrideKey(raw: string): raw is WorkspaceOverrideKey {
  return Object.prototype.hasOwnProperty.call(OVERRIDABLE_BY_KEY, raw);
}

/* ------------------------------ 存储结构 ------------------------------ */

export interface ProjectOverridesDoc {
  readonly schemaVersion: number;
  readonly updatedAt?: string;
  readonly overrides: Readonly<Record<string, unknown>>;
}

export interface WorkspaceOverridesFile {
  readonly schemaVersion: number;
  readonly projects: Readonly<Record<string, ProjectOverridesDoc>>;
}

/**
 * 迁移表：源版本 → 升到下一版的纯函数。
 * v1 是首版，没有上游；将来读 `schemaVersion:1` 的文件要升级时，在这里登记 `MIGRATIONS[1]`。
 */
export const MIGRATIONS: Readonly<Record<number, (file: WorkspaceOverridesFile) => WorkspaceOverridesFile>> = {};

const EMPTY_FILE: WorkspaceOverridesFile = { schemaVersion: WORKSPACE_OVERRIDES_SCHEMA_VERSION, projects: {} };

/** 读盘问题的判别码（全部**可见**地交给调用方，不静默） */
export type OverridesProblem =
  | 'future-version' // 盘上是更新版本写的，整份只读
  | 'corrupt' // 整份 JSON 解析不了 / 形状不对（按空表走，写入会覆盖坏数据——由调用方提示）
  | 'no-active-project' // 还没打开任何项目
  | 'unknown-key'
  | 'invalid-value'
  | 'storage-unavailable';

export type OverrideWriteResult = { readonly ok: true } | { readonly ok: false; readonly problem: OverridesProblem };

/** localStorage 访问器（node 测试环境无 window；隐私模式可能抛错） */
function storage(): Storage | null {
  try {
    return typeof window === 'undefined' ? null : window.localStorage;
  } catch {
    return null;
  }
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/** 逐键清洗（不认识/洗不动的键直接丢掉——它们是别人的未来或不存在的笔误） */
function sanitizeOverrides(raw: unknown): Record<string, unknown> {
  if (!isRecord(raw)) return {};
  const out: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(raw)) {
    if (!isOverrideKey(key)) continue;
    const sanitized = OVERRIDABLE_BY_KEY[key].validate(value);
    if (sanitized !== null) out[key] = sanitized;
  }
  return out;
}

/** 读整份文件 + 迁移；返回 `{ file }` 或 `{ problem }`（问题不抛，交给调用方决定怎么显示） */
export function readWorkspaceOverridesFile(): { readonly file: WorkspaceOverridesFile } | { readonly problem: OverridesProblem } {
  const s = storage();
  if (!s) return { problem: 'storage-unavailable' };
  let raw: string | null;
  try {
    raw = s.getItem(WORKSPACE_OVERRIDES_KEY);
  } catch {
    return { problem: 'storage-unavailable' };
  }
  if (raw === null) return { file: EMPTY_FILE };
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    return { problem: 'corrupt' };
  }
  if (!isRecord(parsed) || typeof parsed.schemaVersion !== 'number') return { problem: 'corrupt' };
  if (parsed.schemaVersion > WORKSPACE_OVERRIDES_SCHEMA_VERSION) return { problem: 'future-version' };

  let file: WorkspaceOverridesFile = {
    schemaVersion: parsed.schemaVersion,
    projects: isRecord(parsed.projects) ? (parsed.projects as Record<string, ProjectOverridesDoc>) : {},
  };
  // 逐版升级到当前版本（表里没有源版本 = 没有迁移可走，原样留待下面的逐键清洗兜住）
  while (file.schemaVersion < WORKSPACE_OVERRIDES_SCHEMA_VERSION) {
    const migrate = MIGRATIONS[file.schemaVersion];
    if (!migrate) break;
    file = migrate(file);
  }
  // 项目文档逐个清洗（坏项目 ⇒ 该项目缺席，不拖垮整份）
  const projects: Record<string, ProjectOverridesDoc> = {};
  for (const [key, doc] of Object.entries(file.projects)) {
    if (!isRecord(doc)) continue;
    projects[key] = {
      schemaVersion: typeof doc.schemaVersion === 'number' ? doc.schemaVersion : WORKSPACE_OVERRIDES_SCHEMA_VERSION,
      ...(typeof doc.updatedAt === 'string' ? { updatedAt: doc.updatedAt } : {}),
      overrides: sanitizeOverrides(doc.overrides),
    };
  }
  return { file: { schemaVersion: WORKSPACE_OVERRIDES_SCHEMA_VERSION, projects } };
}

/** 写整份文件（先做有界裁剪：项目数超限逐最旧）。空表 = 删键，不留空壳 */
function writeFile(file: WorkspaceOverridesFile): boolean {
  const s = storage();
  if (!s) return false;
  const entries = Object.entries(file.projects);
  let projects = file.projects;
  if (entries.length > WORKSPACE_PROJECTS_LIMIT) {
    const kept = [...entries]
      .sort((a, b) => (a[1].updatedAt ?? '').localeCompare(b[1].updatedAt ?? ''))
      .slice(entries.length - WORKSPACE_PROJECTS_LIMIT);
    projects = Object.fromEntries(kept);
  }
  try {
    if (Object.keys(projects).length === 0) s.removeItem(WORKSPACE_OVERRIDES_KEY);
    else s.setItem(WORKSPACE_OVERRIDES_KEY, JSON.stringify({ schemaVersion: WORKSPACE_OVERRIDES_SCHEMA_VERSION, projects }));
    return true;
  } catch {
    return false;
  }
}

/* ------------------------------ 活动项目 + 订阅 ------------------------------ */

let activeRoot: string | null = null;
let version = 0;
const listeners = new Set<() => void>();

function bump(): void {
  version++;
  for (const listener of listeners) listener();
}

/** 当前项目根（规范化后的键；`null` = 没有打开项目） */
export function activeWorkspaceRoot(): string | null {
  return activeRoot;
}

/**
 * 切换活动项目（项目打开 / 关闭 / 换项目时调）。
 *
 * 这里**只换坐标并广播**，不读写盘：覆盖值一律现读（设置项只在打开文件 / 改设置时才读），
 * 少一层「缓存与盘不同步」的账。
 */
export function setActiveWorkspaceRoot(root: string | null): void {
  const key = root === null || root === '' ? null : pathKey(root);
  if (key === activeRoot) return;
  activeRoot = key;
  bump();
}

/** 任一笔覆盖变化（或活动项目切换）都会通知；编辑器拿它当"重发显示偏好"的信号 */
export function subscribeWorkspaceOverrides(listener: () => void): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

/** 版本号（`useSyncExternalStore` 的快照位；值本身不参与渲染） */
export function workspaceOverridesVersion(): number {
  return version;
}

/* ------------------------------ 读写 ------------------------------ */

/** 某项目当前的覆盖表（已清洗；项目没记过 ⇒ 空表） */
export function workspaceOverridesFor(root: string | null = activeRoot): Readonly<Record<string, unknown>> {
  if (root === null || root === '') return {};
  const state = readWorkspaceOverridesFile();
  if ('problem' in state) return {};
  return state.file.projects[pathKey(root)]?.overrides ?? {};
}

/** 某一键的覆盖值；没覆盖 ⇒ `undefined`（调用方按继承处理） */
export function workspaceOverrideFor(
  key: WorkspaceOverrideKey,
  root: string | null = activeRoot,
): unknown | undefined {
  return workspaceOverridesFor(root)[key];
}

/** 这个项目覆盖了哪些键（设置页的「本项目已覆盖 N 项」与逐行状态都读它） */
export function overriddenKeysFor(root: string | null = activeRoot): WorkspaceOverrideKey[] {
  const table = workspaceOverridesFor(root);
  return OVERRIDABLE_SETTINGS.map((s) => s.key).filter((k) => table[k] !== undefined);
}

/** 写一条覆盖（值先过校验器；不认识/洗不动 ⇒ 拒写并给原因） */
export function setWorkspaceOverride(
  key: string,
  raw: unknown,
  root: string | null = activeRoot,
): OverrideWriteResult {
  if (root === null || root === '') return { ok: false, problem: 'no-active-project' };
  if (!isOverrideKey(key)) return { ok: false, problem: 'unknown-key' };
  const sanitized = OVERRIDABLE_BY_KEY[key].validate(raw);
  if (sanitized === null) return { ok: false, problem: 'invalid-value' };
  const state = readWorkspaceOverridesFile();
  if ('problem' in state) return { ok: false, problem: state.problem };
  const rootKey = pathKey(root);
  const project = state.file.projects[rootKey];
  const next: WorkspaceOverridesFile = {
    schemaVersion: WORKSPACE_OVERRIDES_SCHEMA_VERSION,
    projects: {
      ...state.file.projects,
      [rootKey]: {
        schemaVersion: WORKSPACE_OVERRIDES_SCHEMA_VERSION,
        updatedAt: new Date().toISOString(),
        overrides: { ...(project?.overrides ?? {}), [key]: sanitized },
      },
    },
  };
  if (!writeFile(next)) return { ok: false, problem: 'storage-unavailable' };
  bump();
  return { ok: true };
}

/**
 * 取消一条覆盖 = **删记录**（不是把当前全局值抄进来）。
 * 删空的项目整份移除，不留空壳——空壳会让「这个项目有配置」变成一句假话。
 */
export function clearWorkspaceOverride(key: string, root: string | null = activeRoot): OverrideWriteResult {
  if (root === null || root === '') return { ok: false, problem: 'no-active-project' };
  if (!isOverrideKey(key)) return { ok: false, problem: 'unknown-key' };
  const state = readWorkspaceOverridesFile();
  if ('problem' in state) return { ok: false, problem: state.problem };
  const rootKey = pathKey(root);
  const project = state.file.projects[rootKey];
  if (!project || project.overrides[key] === undefined) return { ok: true }; // 幂等：本来就没覆盖
  const overrides = { ...project.overrides };
  delete overrides[key];
  const projects = { ...state.file.projects };
  if (Object.keys(overrides).length === 0) delete projects[rootKey];
  else projects[rootKey] = { ...project, updatedAt: new Date().toISOString(), overrides };
  if (!writeFile({ schemaVersion: WORKSPACE_OVERRIDES_SCHEMA_VERSION, projects })) {
    return { ok: false, problem: 'storage-unavailable' };
  }
  bump();
  return { ok: true };
}

/** 清掉一个项目的全部覆盖（设置页「本项目恢复全局」用） */
export function clearWorkspaceProject(root: string | null = activeRoot): OverrideWriteResult {
  if (root === null || root === '') return { ok: false, problem: 'no-active-project' };
  const state = readWorkspaceOverridesFile();
  if ('problem' in state) return { ok: false, problem: state.problem };
  const rootKey = pathKey(root);
  if (state.file.projects[rootKey] === undefined) return { ok: true };
  const projects = { ...state.file.projects };
  delete projects[rootKey];
  if (!writeFile({ schemaVersion: WORKSPACE_OVERRIDES_SCHEMA_VERSION, projects })) {
    return { ok: false, problem: 'storage-unavailable' };
  }
  bump();
  return { ok: true };
}

/* ------------------------------ 继承解析 ------------------------------ */

/**
 * 三档优先级的**唯一合并点**：给一个全局值，返回这个键此刻的生效值。
 *
 * 切记**别在这里做类型转换**：各键的语义由各自的模块负责（显示偏好走 `sanitizePrefs`、
 * 缩进走 `indentOptions`）；这里只回答"用哪个值"。
 */
export function resolveWorkspaceOverride<T>(key: WorkspaceOverrideKey, globalValue: T): T | unknown {
  const override = workspaceOverrideFor(key);
  return override === undefined ? globalValue : override;
}

/** 问题码 → 作者面一句话（设置页原样上屏，不再翻译第二遍） */
export function overrideProblemText(problem: OverridesProblem): string {
  switch (problem) {
    case 'future-version':
      return '本机存的项目设置是新版本写的，这个版本读不了也不再改写它——请升级后再改。';
    case 'corrupt':
      return '本机存的「项目设置」这份数据坏了：已按空表处理，保存会覆盖坏数据。';
    case 'no-active-project':
      return '还没打开项目：先打开一个文件夹或项目，再设「仅本项目」。';
    case 'unknown-key':
      return '这一项还不能按项目覆盖（不在可覆盖名单里）。';
    case 'invalid-value':
      return '这个值不合法，没有保存。';
    case 'storage-unavailable':
      return '本机存储不可写（隐私模式或空间不足），这次设置没有落盘。';
  }
}
