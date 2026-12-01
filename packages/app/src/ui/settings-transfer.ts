/**
 * 设置的导入 / 导出（EDW-POLISH，2026-12-01）。
 *
 * 真源仍是各 `*-pref` 各自的 localStorage 键：这里只做**整包搬运**，不新造第二套偏好，
 * 也不注册"设置中心"。口径：
 * - 导出 = 把 `kojo.` 前缀的全部键值拍成一份 JSON（格式/版本/时间戳 + values）；
 * - 导入 = **严格校验**：格式标记、版本、键前缀、值的长度上限；不合法的条目逐条跳过并
 *   附原因（不静默丢、也不整包拒绝——一条坏键不该让其余九十条白导）；
 * - 写入只在调用方给的可写面上发生（`Storage` 由宿主传进来，node 测试用内存替身）；
 * - **不碰项目数据、不碰写允许域**：只写 localStorage 里 `kojo.` 开头的偏好键。
 */

export const SETTINGS_FORMAT = 'kojo-settings';
export const SETTINGS_VERSION = 1;
export const SETTINGS_KEY_PREFIX = 'kojo.';
/** 单值上限（键位表这类 JSON 也就几十 KB；1 MB 之外一律当坏数据） */
export const SETTINGS_VALUE_LIMIT = 1024 * 1024;
/** 键长上限（防"整包塞进一个键"这种形态） */
export const SETTINGS_KEY_LIMIT = 120;

export interface SettingsFile {
  readonly format: typeof SETTINGS_FORMAT;
  readonly version: number;
  readonly exportedAt: string;
  readonly values: Record<string, string>;
}

export interface SettingsSkip {
  readonly key: string;
  readonly reason: string;
}

export type SettingsImportPlan =
  | { readonly ok: true; readonly values: readonly (readonly [string, string])[]; readonly skipped: readonly SettingsSkip[] }
  | { readonly ok: false; readonly error: string };

/** 这个键归不归设置管（前缀 + 长度 + 原型投毒两个名字） */
export function isSettingsKey(key: string): boolean {
  return (
    key.startsWith(SETTINGS_KEY_PREFIX) &&
    key.length <= SETTINGS_KEY_LIMIT &&
    key !== '__proto__' &&
    !key.includes('\u0000')
  );
}

/** 快照 → 导出对象（`pairs` 由调用方从 storage 现取，保持稳定序：按键名排序） */
export function collectSettings(
  pairs: Iterable<readonly [string, string]>,
  now: Date = new Date(),
): SettingsFile {
  const values: Record<string, string> = {};
  for (const [key, value] of pairs) {
    if (!isSettingsKey(key)) continue;
    if (typeof value !== 'string' || value.length > SETTINGS_VALUE_LIMIT) continue;
    values[key] = value;
  }
  const sorted: Record<string, string> = {};
  for (const key of Object.keys(values).sort()) sorted[key] = values[key]!;
  return {
    format: SETTINGS_FORMAT,
    version: SETTINGS_VERSION,
    exportedAt: now.toISOString(),
    values: sorted,
  };
}

/** 导出对象 → 文件正文（2 空格缩进 + 末尾换行：进 git 也不至于一行到底） */
export function serializeSettings(file: SettingsFile): string {
  return `${JSON.stringify(file, null, 2)}\n`;
}

/**
 * 文件正文 / 已 parse 的 JSON → 导入计划。
 * 整包级错误（不是 JSON / 格式标记不对 / 版本更高）⇒ `ok: false` 并给一句人话；
 * 条目级问题 ⇒ 跳过并记原因（`skipped`），其余照导。
 */
export function planSettingsImport(raw: unknown): SettingsImportPlan {
  if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) {
    return { ok: false, error: '这不是一份设置文件（顶层不是对象）' };
  }
  const r = raw as Record<string, unknown>;
  if (r.format !== SETTINGS_FORMAT) {
    return { ok: false, error: '这不是 kojo-editor 的设置文件（格式标记不对）' };
  }
  const version = r.version;
  if (typeof version !== 'number' || !Number.isFinite(version)) {
    return { ok: false, error: '设置文件缺版本号' };
  }
  if (version > SETTINGS_VERSION) {
    return {
      ok: false,
      error: `这份设置来自更新的版本（v${version}），当前只认到 v${SETTINGS_VERSION}`,
    };
  }
  const values = r.values;
  if (typeof values !== 'object' || values === null || Array.isArray(values)) {
    return { ok: false, error: '设置文件里没有 values 表' };
  }
  const out: Array<readonly [string, string]> = [];
  const skipped: SettingsSkip[] = [];
  for (const [key, value] of Object.entries(values as Record<string, unknown>)) {
    if (!isSettingsKey(key)) {
      skipped.push({ key, reason: '不是设置键（只认 kojo. 前缀）' });
      continue;
    }
    if (typeof value !== 'string') {
      skipped.push({ key, reason: '值不是字符串' });
      continue;
    }
    if (value.length > SETTINGS_VALUE_LIMIT) {
      skipped.push({ key, reason: '值太长' });
      continue;
    }
    out.push([key, value]);
  }
  return { ok: true, values: out, skipped };
}

/** 把计划写进目标 Storage（写失败逐条计入 failed，不中断其余条目） */
export function applySettingsImport(
  plan: Extract<SettingsImportPlan, { ok: true }>,
  storage: Pick<Storage, 'setItem'>,
): { readonly written: number; readonly failed: SettingsSkip[] } {
  let written = 0;
  const failed: SettingsSkip[] = [];
  for (const [key, value] of plan.values) {
    try {
      storage.setItem(key, value);
      written += 1;
    } catch {
      failed.push({ key, reason: '写入失败（配额满 / 隐私模式）' });
    }
  }
  return { written, failed };
}

/** 回执一句话（导入完成后给作者看；数字逐项对上，不糊成"成功"两个字） */
export function importReceipt(written: number, skipped: number, failed: number): string {
  const parts = [`已导入 ${written} 项设置`];
  if (skipped > 0) parts.push(`${skipped} 项不认识已跳过`);
  if (failed > 0) parts.push(`${failed} 项写入失败`);
  return `${parts.join('，')}。改动在重新打开设置页时全部生效。`;
}
