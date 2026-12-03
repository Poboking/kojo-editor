/**
 * Agent Harness 接入适配层对拍。
 *
 * 钉四件事：
 *  ① 26 个 adapter 全表唯一、每个产物形状合法、shim 为绝对路径；
 *  ② 任意产物**零凭据泄漏**（token / 端口 / 主机 / Authorization / 长随机串）；
 *  ③ 合并而非覆盖：保留用户既有 server 与注释；卸载只删自己那一项；重复接入幂等；
 *  ④ CLI 端到端：detect / connect / disconnect 在隔离临时目录里真写盘，
 *     局部失败显式进 errors，不静默、不伪造成功。
 *
 * 真源是 `tools/mcp-harness.mjs`；本文件不写死任何具体 Harness 名做判据，
 * 客户端名一律从 `HARNESS_ADAPTERS[].name` 与 CLI 回传数据里取。
 */
import { spawnSync } from 'node:child_process';
import * as fsSync from 'node:fs';
import { promises as fs } from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

const ROOT = fileURLToPath(new URL('../..', import.meta.url));
const SCRIPT = path.join(ROOT, 'tools', 'mcp-harness.mjs');
const SHIM = path.join(ROOT, 'tools', 'kojo-mcp.mjs');
const SERVER = 'kojo';

type Adapter = {
  readonly id: string;
  readonly name: string;
  readonly format: string;
  readonly configKey: string;
};
type HarnessRow = {
  readonly id: string;
  readonly name: string;
  readonly configPath: string;
  readonly format?: string;
  readonly configKey?: string;
  readonly detected?: boolean;
  readonly configured?: boolean;
};
type CliResult = {
  readonly code: number | null;
  readonly json: Record<string, unknown>;
  readonly stderr: string;
};

type HarnessModule = {
  readonly HARNESS_ADAPTERS: readonly Adapter[];
  readonly platformPaths: (env: NodeJS.ProcessEnv) => Record<string, string>;
  readonly buildConfig: (adapter: Adapter, ctx: Record<string, unknown>) => unknown;
  readonly upsertConfig: (adapter: Adapter, existing: string, ctx: Record<string, unknown>) => unknown;
  readonly removeConfig: (adapter: Adapter, existing: string, ctx: Record<string, unknown>) => unknown;
  readonly detectHarnesses: (env: NodeJS.ProcessEnv, opts?: Record<string, unknown>) => unknown;
};

const mod = (await import(pathToFileURL(SCRIPT).href)) as unknown as HarnessModule;

const ctx = { shimPath: SHIM, nodeCommand: 'node', serverName: SERVER };

/** Windows 路径写进 JSON / TOML / YAML 时反斜杠会被转义成 `\\`，两种形态都算命中。 */
const SHIM_NEEDLES = [SHIM, JSON.stringify(SHIM).slice(1, -1)];
function containsShim(text: string): boolean {
  return SHIM_NEEDLES.some((needle) => text.includes(needle));
}

function asText(value: unknown): string {
  if (typeof value === 'string') return value;
  if (value && typeof value === 'object' && 'text' in value) {
    return String((value as { text: unknown }).text);
  }
  return JSON.stringify(value);
}

/** 客户端配置里绝不许出现的东西：凭据、端口、主机、Authorization、长随机串。 */
function assertNoLeak(label: string, src: string): void {
  expect(src, `${label}: 不得出现 Bearer 实值`).not.toMatch(/Bearer\s+[A-Za-z0-9+/=_-]{8,}/);
  expect(src, `${label}: 不得回显主机`).not.toMatch(/127\.0\.0\.1|localhost|https?:\/\//i);
  expect(src, `${label}: 不得写死端口`).not.toMatch(/["']?port["']?\s*[:=]\s*\d{4,5}/i);
  expect(src, `${label}: 不得出现 Authorization 头`).not.toMatch(/authorization/i);
  expect(src, `${label}: 不得出现长随机串（疑似凭据）`).not.toMatch(/[A-Za-z0-9+/=_-]{40,}/);
  const secretKey = /["']?(?:token|secret|api[_-]?key|password)["']?\s*[:=]\s*["']([^"']+)["']/gi;
  for (const m of src.matchAll(secretKey)) {
    expect(m[1], `${label}: 键 ${m[0]} 疑似内嵌凭据`).toMatch(/^</);
  }
}

function runCli(args: readonly string[], env: NodeJS.ProcessEnv = {}): CliResult {
  const r = spawnSync(process.execPath, [SCRIPT, ...args], {
    encoding: 'utf8',
    cwd: ROOT,
    env: { ...process.env, ...env },
  });
  const out = (r.stdout ?? '').trim();
  let json: Record<string, unknown>;
  try {
    json = JSON.parse(out) as Record<string, unknown>;
  } catch {
    throw new Error(`stdout 不是单行合法 JSON: ${out.slice(0, 400)}\nstderr: ${(r.stderr ?? '').slice(0, 400)}`);
  }
  return { code: r.status, json, stderr: r.stderr ?? '' };
}

let tmp = '';
let isolatedEnv: NodeJS.ProcessEnv = {};

beforeAll(async () => {
  tmp = await fs.mkdtemp(path.join(os.tmpdir(), 'kojo-harness-'));
  const appData = path.join(tmp, 'AppData', 'Roaming');
  const localAppData = path.join(tmp, 'AppData', 'Local');
  const configDir = path.join(tmp, '.config');
  isolatedEnv = {
    HOME: tmp,
    USERPROFILE: tmp,
    APPDATA: appData,
    LOCALAPPDATA: localAppData,
    XDG_CONFIG_HOME: configDir,
    CODEX_HOME: path.join(tmp, '.codex'),
    COPILOT_HOME: path.join(tmp, '.copilot'),
    CLINE_DIR: path.join(tmp, '.cline'),
    HERMES_HOME: path.join(tmp, '.hermes'),
    GROK_HOME: path.join(tmp, '.grok'),
    JUNIE_HOME: path.join(tmp, '.junie'),
    KIMI_CODE_HOME: path.join(tmp, '.kimi-code'),
    PI_CODING_AGENT_DIR: path.join(tmp, '.pi', 'agent'),
  };
  await fs.mkdir(appData, { recursive: true });
  await fs.mkdir(localAppData, { recursive: true });
  await fs.mkdir(configDir, { recursive: true });
});

afterAll(async () => {
  if (tmp !== '') await fs.rm(tmp, { recursive: true, force: true });
});

describe('Harness adapter 注册表', () => {
  it('26 项齐备、id 唯一、name 非空、format / configKey 合法', () => {
    expect(mod.HARNESS_ADAPTERS).toHaveLength(26);
    const ids = mod.HARNESS_ADAPTERS.map((a) => a.id);
    expect(new Set(ids).size).toBe(ids.length);
    for (const a of mod.HARNESS_ADAPTERS) {
      expect(a.id, 'id 非空').toMatch(/^[a-z0-9-]+$/);
      expect(a.name.length, `${a.id}: 显示名非空`).toBeGreaterThan(0);
      expect(['json', 'jsonc', 'toml', 'yaml']).toContain(a.format);
      expect(a.configKey.length).toBeGreaterThan(0);
    }
  });

  it.each(mod.HARNESS_ADAPTERS.map((a) => [a.id, a] as const))(
    '%s 产物零泄漏、shim 为绝对路径',
    (_id, adapter) => {
      const built = asText(mod.buildConfig(adapter, ctx));
      const merged = asText(mod.upsertConfig(adapter, '', ctx));
      assertNoLeak(`${adapter.id}:buildConfig`, built);
      assertNoLeak(`${adapter.id}:upsertConfig`, merged);
      expect(containsShim(built + merged), `${adapter.id}: 必须含 shim 绝对路径`).toBe(true);
    },
  );

  it('四种格式的 upsert 都保留用户既有 server 与注释', () => {
    const samples: ReadonlyArray<readonly [string, string]> = [
      ['claude-code', '{\n  "mcpServers": { "other": { "command": "x" } }\n}\n'],
      ['codex', '# 用户注释\n[mcp_servers.other]\ncommand = "x"\n'],
      ['continue', '# 用户注释\nmcpServers:\n  - name: other\n    command: x\n'],
      ['zed', '{\n  "context_servers": { "other": { "command": "x" } }\n}\n'],
    ];
    for (const [id, text] of samples) {
      const adapter = mod.HARNESS_ADAPTERS.find((a) => a.id === id);
      expect(adapter, `找不到 ${id}`).toBeDefined();
      const merged = asText(mod.upsertConfig(adapter!, text, ctx));
      expect(merged, `${id}: 用户既有项丢失`).toContain('other');
      if (text.includes('注释')) expect(merged, `${id}: 用户注释丢失`).toContain('注释');
      expect(merged, `${id}: 未写入 kojo 项`).toContain(SERVER);
      assertNoLeak(`${id}:merged`, merged);
    }
  });

  it('removeConfig 只删 kojo 项、重复调用幂等', () => {
    const adapter = mod.HARNESS_ADAPTERS.find((a) => a.id === 'cursor');
    expect(adapter).toBeDefined();
    const original = '{ "mcpServers": { "other": { "command": "x" } } }';
    const once = asText(mod.removeConfig(adapter!, original, ctx));
    const twice = asText(mod.removeConfig(adapter!, once, ctx));
    expect(once).not.toContain(`"${SERVER}"`);
    expect(once).toContain('other');
    expect(twice).toBe(once);
  });

  it('platformPaths 可注入，win / mac / linux 各自解析出主目录', () => {
    for (const env of [
      { USERPROFILE: 'C:\\Users\\x', APPDATA: 'C:\\Users\\x\\AppData\\Roaming', LOCALAPPDATA: 'C:\\Users\\x\\AppData\\Local' },
      { HOME: '/Users/x' },
      { HOME: '/home/x', XDG_CONFIG_HOME: '/home/x/.config' },
    ]) {
      const p = mod.platformPaths(env);
      expect(p.home.length).toBeGreaterThan(0);
    }
  });
});

describe('CLI 端到端：隔离目录里真写盘', () => {
  it('detect --json 输出单行 JSON、26 项、检测到的客户端由应用目录判定', async () => {
    await fs.mkdir(path.join(tmp, '.cursor'), { recursive: true });
    const r = runCli(['detect', '--json'], isolatedEnv);
    expect(r.code).toBe(0);
    expect(r.json.ok).toBe(true);
    const rows = r.json.harnesses as HarnessRow[];
    expect(rows).toHaveLength(26);
    const found = rows.find((x) => x.id === 'cursor');
    expect(found?.detected).toBe(true);
    expect(found?.name.length).toBeGreaterThan(0);
    expect(found?.configPath).toContain(tmp);
  });

  it('connect 合并保留既有 server、产物零泄漏、写前留备份、重复接入幂等', async () => {
    const config = path.join(tmp, '.cursor', 'mcp.json');
    await fs.writeFile(config, '{ "mcpServers": { "other": { "command": "x" } } }\n', 'utf8');

    const first = runCli(['connect', '--json', `--shim=${SHIM}`, '--ids=cursor'], isolatedEnv);
    expect(first.code).toBe(0);
    expect((first.json.written as HarnessRow[]).map((x) => x.id)).toContain('cursor');
    expect(first.json.errors).toEqual([]);

    const written = await fs.readFile(config, 'utf8');
    expect(written).toContain('other');
    expect(written).toContain(SERVER);
    expect(containsShim(written)).toBe(true);
    assertNoLeak('cursor 配置', written);
    expect(fsSync.existsSync(`${config}.kojo-bak`), '写前备份未留').toBe(true);

    const again = runCli(['connect', '--json', `--shim=${SHIM}`, '--ids=cursor'], isolatedEnv);
    expect(again.code).toBe(0);
    expect(await fs.readFile(config, 'utf8')).toBe(written);
  });

  it('disconnect 只删自己那一项，用户既有 server 原样保留', async () => {
    const config = path.join(tmp, '.cursor', 'mcp.json');
    const r = runCli(['disconnect', '--json', `--shim=${SHIM}`, '--ids=cursor'], isolatedEnv);
    expect(r.code).toBe(0);
    const after = await fs.readFile(config, 'utf8');
    expect(after).toContain('other');
    expect(after).not.toContain(`"${SERVER}"`);
  });

  it('TOML 合并：既有表与注释保留，kojo 表用 node + 绝对路径', async () => {
    const dir = path.join(tmp, '.codex');
    await fs.mkdir(dir, { recursive: true });
    const config = path.join(dir, 'config.toml');
    await fs.writeFile(config, '# 用户注释\n[mcp_servers.other]\ncommand = "x"\n', 'utf8');
    const r = runCli(['connect', '--json', `--shim=${SHIM}`, '--ids=codex'], isolatedEnv);
    expect(r.code).toBe(0);
    expect((r.json.written as HarnessRow[]).map((x) => x.id)).toContain('codex');
    const text = await fs.readFile(config, 'utf8');
    expect(text).toContain('# 用户注释');
    expect(text).toContain('[mcp_servers.other]');
    expect(text).toMatch(/\[mcp_servers\.kojo\]/);
    expect(text).toContain('node');
    expect(containsShim(text)).toBe(true);
    assertNoLeak('codex 配置', text);
  });

  it('YAML 合并：既有列表项保留，kojo 项可卸载', async () => {
    const dir = path.join(tmp, '.continue');
    await fs.mkdir(dir, { recursive: true });
    const config = path.join(dir, 'config.yaml');
    await fs.writeFile(config, '# 用户注释\nmcpServers:\n  - name: other\n    command: x\n', 'utf8');
    const r = runCli(['connect', '--json', `--shim=${SHIM}`, '--ids=continue'], isolatedEnv);
    expect(r.code).toBe(0);
    expect((r.json.written as HarnessRow[]).map((x) => x.id)).toContain('continue');
    const text = await fs.readFile(config, 'utf8');
    expect(text).toContain('name: other');
    expect(text).toContain(SERVER);
    assertNoLeak('continue 配置', text);

    const off = runCli(['disconnect', '--json', `--shim=${SHIM}`, '--ids=continue'], isolatedEnv);
    expect(off.code).toBe(0);
    const after = await fs.readFile(config, 'utf8');
    expect(after).toContain('name: other');
    expect(after).not.toContain(SERVER);
  });

  it('未知 id 显式进 errors，不静默跳过、不伪造成功', () => {
    const r = runCli(['connect', '--json', `--shim=${SHIM}`, '--ids=no-such-harness'], isolatedEnv);
    const errors = r.json.errors as Array<{ id: string; message: string }>;
    expect(errors.length).toBeGreaterThan(0);
    expect(errors.some((e) => e.message.length > 0)).toBe(true);
    expect((r.json.written as HarnessRow[])).toEqual([]);
  });

  it('单个客户端配置损坏时逐项报错，不拖累其它客户端', async () => {
    const bad = path.join(tmp, '.cursor', 'mcp.json');
    await fs.writeFile(bad, '{ 这不是合法 JSON', 'utf8');
    const good = path.join(tmp, '.gemini');
    await fs.mkdir(good, { recursive: true });
    const r = runCli(
      ['connect', '--json', `--shim=${SHIM}`, '--ids=cursor,gemini-cli'],
      isolatedEnv,
    );
    const errors = (r.json.errors ?? []) as Array<{ id: string; message: string }>;
    const written = (r.json.written ?? []) as HarnessRow[];
    expect(errors.some((e) => e.id === 'cursor')).toBe(true);
    expect(written.map((x) => x.id)).toContain('gemini-cli');
    expect(await fs.readFile(bad, 'utf8')).toBe('{ 这不是合法 JSON');
  });
});
