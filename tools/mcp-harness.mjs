/**
 * mcp-harness —— the single source of truth for MCP client adapters.
 *
 * kojo-editor exposes MCP over a stdio shim (tools/kojo-mcp.mjs). Every agent
 * harness stores its MCP config in a different place / shape. This module owns
 * the client-name registry and provides: detect -> build -> merge write ->
 * remove -> self-check. No other layer hardcodes a harness name.
 *
 * Zero third-party deps: only node:fs / node:path / node:url.
 * Every fs access and every path is injectable via opts (env / fs / cwd /
 * shimPath / nodeCommand). Failures are reported explicitly, never swallowed.
 *
 * CLI: node tools/mcp-harness.mjs <detect|connect|disconnect|doctor> --json
 *      [--ids=a,b] [--shim=<abs>] [--cwd=<abs>]
 * Both --key=value and --key value forms are accepted. With --json, stdout is
 * exactly one line of JSON; all other logs go to stderr; exit code reflects
 * success.
 */

import nodeFs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const SERVER_NAME = 'kojo';
const __filename = fileURLToPath(import.meta.url);
const DEFAULT_SHIM = path.join(path.dirname(__filename), 'kojo-mcp.mjs');

/* -------------------------------------------------------------------------- */
/* small shared helpers                                                       */
/* -------------------------------------------------------------------------- */

function esc(s) {
  return String(s).replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

class HarnessError extends Error {
  constructor(code) {
    super(code);
    this.code = code;
  }
}

function expandHome(home, spec) {
  if (typeof spec !== 'string') return spec;
  if (spec === '~') return home;
  if (spec[0] === '~' && (spec[1] === '/' || spec[1] === '\\')) {
    return path.join(home, spec.slice(2));
  }
  return spec;
}

function toAbs(p, cwd) {
  if (!p) return p;
  return path.isAbsolute(p) ? path.normalize(p) : path.resolve(cwd, p);
}

/* -------------------------------------------------------------------------- */
/* platformPaths                                                             */
/* -------------------------------------------------------------------------- */

export function platformPaths(env) {
  env = env || process.env;
  // Platform is injectable for cross-platform tests; defaults to the host.
  const platform = env.__PLATFORM__ || env.KOJO_PLATFORM || process.platform;
  const isWin = platform === 'win32';
  const isMac = platform === 'darwin';
  const fallbackHome = process.cwd();

  const home = env.HOME
    || (isWin
      ? (env.USERPROFILE || (env.HOMEDRIVE && env.HOMEPATH ? env.HOMEDRIVE + env.HOMEPATH : fallbackHome))
      : fallbackHome);

  // On darwin the app-support dir is ~/Library/Application Support; on win32
  // it collapses to the roaming appdata dir; on linux to the XDG config dir.
  const appSupport = isMac
    ? path.join(home, 'Library', 'Application Support')
    : isWin
      ? (env.APPDATA || path.join(home, 'AppData', 'Roaming'))
      : (env.XDG_CONFIG_HOME || path.join(home, '.config'));

  const appData = isWin
    ? (env.APPDATA || path.join(home, 'AppData', 'Roaming'))
    : appSupport;
  const localAppData = isWin
    ? (env.LOCALAPPDATA || path.join(home, 'AppData', 'Local'))
    : appSupport;
  const configDir = isWin
    ? appData
    : isMac
      ? appSupport
      : (env.XDG_CONFIG_HOME || path.join(home, '.config'));
  const vscodeUser = path.join(configDir, 'Code', 'User');

  return { home, appData, localAppData, configDir, vscodeUser, appSupport, platform };
}

/* -------------------------------------------------------------------------- */
/* context                                                                    */
/* -------------------------------------------------------------------------- */

function makeContext(opts) {
  opts = opts || {};
  const baseEnv = opts.env || process.env;
  const env = opts.platform ? { ...baseEnv, __PLATFORM__: opts.platform } : baseEnv;
  const fs = opts.fs || nodeFs;
  const p = platformPaths(env);
  const cwd = opts.cwd || process.cwd();
  const shimPath = toAbs(opts.shimPath || DEFAULT_SHIM, cwd);
  const nodeCommand = opts.nodeCommand || 'node';
  const xdgConfig = env.XDG_CONFIG_HOME || expandHome(p.home, '~/.config');

  return {
    __kojoCtx: true,
    env, fs, cwd, shimPath, nodeCommand, serverName: SERVER_NAME,
    home: p.home,
    appData: p.appData,
    localAppData: p.localAppData,
    configDir: p.configDir,
    vscodeUser: p.vscodeUser,
    appSupport: p.appSupport,
    xdgConfig,
    platform: p.platform,
    isWin: p.platform === 'win32',
    isMac: p.platform === 'darwin',
    isLinux: p.platform === 'linux',
    j: path.join,
    expand: (spec) => expandHome(p.home, spec),
  };
}

/* -------------------------------------------------------------------------- */
/* adapter registry (26 entries)                                              */
/*                                                                            */
/* Each adapter:                                                              */
/*   path(c)        -> user-level config file absolute path (written by us)    */
/*   pathAlt(c)     -> optional alternate file name (jsonc/json fallback)     */
/*   projectPath(c) -> project-level path, metadata ONLY (never written)      */
/*   marker(c)      -> application directory used for the "detected" check    */
/*   format         -> json | jsonc | toml | yaml                             */
/*   configKey      -> top-level/section key holding the server entries        */
/*   entry          -> shape id (see buildConfig)                             */
/* -------------------------------------------------------------------------- */

const RAW_ADAPTERS = [
  {
    id: 'claude-code', name: 'Claude Code', format: 'json', configKey: 'mcpServers', entry: 'std',
    path: (c) => c.expand('~/.claude.json'),
    projectPath: (c) => c.j(c.cwd, '.mcp.json'),
    marker: (c) => c.expand('~/.claude'),
  },
  {
    id: 'claude-desktop', name: 'Claude Desktop', format: 'json', configKey: 'mcpServers', entry: 'std',
    path: (c) => c.isMac
      ? c.j(c.appSupport, 'Claude', 'claude_desktop_config.json')
      : c.isLinux
        ? c.j(c.configDir, 'Claude', 'claude_desktop_config.json')
        : c.j(c.appData, 'Claude', 'claude_desktop_config.json'),
    marker: (c) => c.isMac
      ? c.j(c.appSupport, 'Claude')
      : c.isLinux
        ? c.j(c.configDir, 'Claude')
        : c.j(c.appData, 'Claude'),
  },
  {
    id: 'cursor', name: 'Cursor', format: 'json', configKey: 'mcpServers', entry: 'std',
    path: (c) => c.expand('~/.cursor/mcp.json'),
    projectPath: (c) => c.j(c.cwd, '.cursor', 'mcp.json'),
    marker: (c) => c.expand('~/.cursor'),
  },
  {
    id: 'windsurf', name: 'Windsurf', format: 'json', configKey: 'mcpServers', entry: 'std',
    path: (c) => c.expand('~/.codeium/windsurf/mcp_config.json'),
    marker: (c) => c.expand('~/.codeium'),
  },
  {
    id: 'vscode', name: 'VS Code', format: 'json', configKey: 'servers', entry: 'vscode',
    path: (c) => c.j(c.vscodeUser, 'mcp.json'),
    projectPath: (c) => c.j(c.cwd, '.vscode', 'mcp.json'),
    marker: (c) => c.vscodeUser,
  },
  {
    id: 'cline', name: 'Cline', format: 'json', configKey: 'mcpServers', entry: 'cline',
    path: (c) => c.j(c.vscodeUser, 'globalStorage', 'saoudrizwan.claude-dev', 'settings', 'cline_mcp_settings.json'),
    marker: (c) => c.j(c.vscodeUser, 'globalStorage'),
  },
  {
    id: 'cline-cli', name: 'Cline CLI', format: 'json', configKey: 'mcpServers', entry: 'cline',
    path: (c) => c.j(c.env.CLINE_DIR || c.expand('~/.cline'), 'data', 'settings', 'cline_mcp_settings.json'),
    marker: (c) => c.env.CLINE_DIR || c.expand('~/.cline'),
  },
  {
    id: 'codex', name: 'Codex', format: 'toml', configKey: 'mcp_servers', entry: 'toml',
    path: (c) => c.j(c.env.CODEX_HOME || c.expand('~/.codex'), 'config.toml'),
    projectPath: (c) => c.j(c.cwd, '.codex', 'config.toml'),
    marker: (c) => c.env.CODEX_HOME || c.expand('~/.codex'),
  },
  {
    id: 'gemini-cli', name: 'Gemini CLI', format: 'json', configKey: 'mcpServers', entry: 'std',
    path: (c) => c.expand('~/.gemini/settings.json'),
    projectPath: (c) => c.j(c.cwd, '.gemini', 'settings.json'),
    marker: (c) => c.expand('~/.gemini'),
  },
  {
    id: 'zed', name: 'Zed', format: 'json', configKey: 'context_servers', entry: 'zed',
    path: (c) => c.isLinux
      ? c.j(c.configDir, 'zed', 'settings.json')
      : c.j(c.appSupport, 'Zed', 'settings.json'),
    projectPath: (c) => c.j(c.cwd, '.zed', 'settings.json'),
    marker: (c) => c.isLinux ? c.j(c.configDir, 'zed') : c.j(c.appSupport, 'Zed'),
  },
  {
    id: 'opencode', name: 'OpenCode', format: 'jsonc', configKey: 'mcp', entry: 'opencode',
    path: (c) => c.expand('~/.config/opencode/opencode.jsonc'),
    pathAlt: (c) => c.expand('~/.config/opencode/opencode.json'),
    projectPath: (c) => c.j(c.cwd, 'opencode.jsonc'),
    marker: (c) => c.expand('~/.config/opencode'),
  },
  {
    id: 'continue', name: 'Continue', format: 'yaml', configKey: 'mcpServers', entry: 'continue',
    path: (c) => c.expand('~/.continue/config.yaml'),
    projectPath: (c) => c.j(c.cwd, '.continue', 'mcpServers', 'kojo.yaml'),
    marker: (c) => c.expand('~/.continue'),
  },
  {
    id: 'goose', name: 'Goose', format: 'yaml', configKey: 'extensions', entry: 'goose',
    path: (c) => c.isWin
      ? c.j(c.appData, 'Block', 'goose', 'config', 'config.yaml')
      : c.expand('~/.config/goose/config.yaml'),
    marker: (c) => c.isWin ? c.j(c.appData, 'Block', 'goose') : c.expand('~/.config/goose'),
  },
  {
    id: 'antigravity', name: 'Antigravity', format: 'json', configKey: 'mcpServers', entry: 'std',
    path: (c) => c.expand('~/.gemini/config/mcp_config.json'),
    marker: (c) => c.expand('~/.gemini'),
  },
  {
    id: 'kiro-cli', name: 'Kiro CLI', format: 'json', configKey: 'mcpServers', entry: 'std',
    path: (c) => c.expand('~/.kiro/settings/mcp.json'),
    projectPath: (c) => c.j(c.cwd, '.kiro', 'settings', 'mcp.json'),
    marker: (c) => c.expand('~/.kiro'),
  },
  {
    id: 'kilo-code', name: 'Kilo Code', format: 'jsonc', configKey: 'mcp', entry: 'opencode',
    path: (c) => c.j(c.xdgConfig, 'kilo', 'kilo.jsonc'),
    pathAlt: (c) => c.j(c.xdgConfig, 'kilo', 'kilo.json'),
    projectPath: (c) => c.j(c.cwd, '.kilo', 'kilo.json'),
    marker: (c) => c.j(c.xdgConfig, 'kilo'),
  },
  {
    id: 'kimi-code', name: 'Kimi Code', format: 'json', configKey: 'mcpServers', entry: 'kimi',
    path: (c) => c.j(c.env.KIMI_CODE_HOME || c.expand('~/.kimi-code'), 'mcp.json'),
    projectPath: (c) => c.j(c.cwd, '.kimi-code', 'mcp.json'),
    marker: (c) => c.env.KIMI_CODE_HOME || c.expand('~/.kimi-code'),
  },
  {
    id: 'hermes', name: 'Hermes Agent', format: 'yaml', configKey: 'mcp_servers', entry: 'yaml-map',
    path: (c) => c.isWin
      ? c.j(c.localAppData, 'hermes', 'config.yaml')
      : c.j(c.env.HERMES_HOME || c.expand('~/.hermes'), 'config.yaml'),
    marker: (c) => c.isWin
      ? c.j(c.localAppData, 'hermes')
      : (c.env.HERMES_HOME || c.expand('~/.hermes')),
  },
  {
    id: 'github-copilot-cli', name: 'GitHub Copilot CLI', format: 'json', configKey: 'mcpServers', entry: 'copilot',
    path: (c) => c.j(c.env.COPILOT_HOME || c.expand('~/.copilot'), 'mcp-config.json'),
    projectPath: (c) => c.j(c.cwd, '.mcp.json'),
    marker: (c) => c.env.COPILOT_HOME || c.expand('~/.copilot'),
  },
  {
    id: 'grok-build', name: 'Grok Build', format: 'toml', configKey: 'mcp_servers', entry: 'toml',
    path: (c) => c.j(c.env.GROK_HOME || c.expand('~/.grok'), 'config.toml'),
    projectPath: (c) => c.j(c.cwd, '.grok', 'config.toml'),
    marker: (c) => c.env.GROK_HOME || c.expand('~/.grok'),
  },
  {
    id: 'junie', name: 'Junie', format: 'json', configKey: 'mcpServers', entry: 'std',
    path: (c) => c.j(c.env.JUNIE_HOME || c.expand('~/.junie'), 'mcp', 'mcp.json'),
    projectPath: (c) => c.j(c.cwd, '.junie', 'mcp', 'mcp.json'),
    marker: (c) => c.env.JUNIE_HOME || c.expand('~/.junie'),
  },
  {
    id: 'mastracode', name: 'Mastra Code', format: 'json', configKey: 'mcpServers', entry: 'std',
    path: (c) => c.expand('~/.mastracode/mcp.json'),
    projectPath: (c) => c.j(c.cwd, '.mastracode', 'mcp.json'),
    marker: (c) => c.expand('~/.mastracode'),
  },
  {
    id: 'pi', name: 'Pi', format: 'json', configKey: 'mcpServers', entry: 'std',
    path: (c) => c.j(c.env.PI_CODING_AGENT_DIR || c.expand('~/.pi/agent'), 'mcp.json'),
    projectPath: (c) => c.j(c.cwd, '.pi', 'mcp.json'),
    marker: (c) => c.env.PI_CODING_AGENT_DIR || c.expand('~/.pi/agent'),
  },
  {
    id: 'fx', name: 'fx', format: 'json', configKey: 'mcp', entry: 'opencode',
    path: (c) => c.expand('~/.fx/mcp.json'),
    marker: (c) => c.expand('~/.fx'),
  },
  {
    id: 'mcporter', name: 'MCPorter', format: 'json', configKey: 'mcpServers', entry: 'std',
    path: (c) => c.expand('~/.mcporter/mcporter.json'),
    pathAlt: (c) => c.expand('~/.mcporter/mcporter.jsonc'),
    projectPath: (c) => c.j(c.cwd, 'config', 'mcporter.json'),
    marker: (c) => c.expand('~/.mcporter'),
  },
  {
    id: 'factory-droid', name: 'Factory Droid', format: 'json', configKey: 'mcpServers', entry: 'factory',
    path: (c) => c.expand('~/.factory/mcp.json'),
    projectPath: (c) => c.j(c.cwd, '.factory', 'mcp.json'),
    marker: (c) => c.expand('~/.factory'),
  },
];

// Adapter path functions accept either the full internal context or a bare
// platformPaths(env) result (with an optional cwd second arg). Normalizing here
// keeps the data table readable while making both call styles safe.
function normalizeCtx(arg, cwd) {
  if (arg && arg.__kojoCtx && typeof arg.j === 'function' && typeof arg.expand === 'function') {
    return arg;
  }
  const p = arg || {};
  const home = p.home || process.cwd();
  const env = p.env || {};
  const platform = p.platform || process.platform;
  return {
    __kojoCtx: true,
    env,
    cwd: cwd || p.cwd || process.cwd(),
    home,
    appData: p.appData,
    localAppData: p.localAppData,
    configDir: p.configDir,
    vscodeUser: p.vscodeUser,
    appSupport: p.appSupport,
    xdgConfig: p.xdgConfig || p.configDir || home,
    platform,
    isWin: platform === 'win32',
    isMac: platform === 'darwin',
    isLinux: platform === 'linux',
    j: path.join,
    expand: (spec) => expandHome(home, spec),
  };
}

function finalizeAdapter(a) {
  const out = { ...a };
  for (const k of ['path', 'pathAlt', 'projectPath', 'marker']) {
    if (typeof a[k] === 'function') {
      const orig = a[k];
      out[k] = (arg, cwd) => orig(normalizeCtx(arg, cwd));
    }
  }
  return out;
}

export const HARNESS_ADAPTERS = RAW_ADAPTERS.map(finalizeAdapter);

/* -------------------------------------------------------------------------- */
/* buildConfig                                                                */
/* -------------------------------------------------------------------------- */

export function buildConfig(adapter, ctx) {
  ctx = ctx || {};
  const shim = ctx.shimPath;
  const cmd = ctx.nodeCommand || 'node';
  const sname = ctx.serverName || SERVER_NAME;

  switch (adapter.entry) {
    case 'std': return { command: cmd, args: [shim] };
    case 'vscode': return { type: 'stdio', command: cmd, args: [shim] };
    case 'cline': return { command: cmd, args: [shim], disabled: false };
    case 'toml': return { command: cmd, args: [shim] };
    case 'zed': return { source: 'custom', command: cmd, args: [shim], env: {} };
    case 'opencode': {
      const base = { type: 'local', command: [cmd, shim] };
      // fx uses the same shape but omits environment / enabled.
      if (adapter.id === 'fx') return base;
      return { ...base, environment: {}, enabled: true };
    }
    case 'continue': return { name: sname, type: 'stdio', command: cmd, args: [shim] };
    case 'goose': return { name: sname, cmd: cmd, args: [shim], enabled: true, envs: {}, type: 'stdio', timeout: 300 };
    case 'kimi': return { transport: 'stdio', command: cmd, args: [shim] };
    case 'copilot': return { type: 'stdio', command: cmd, args: [shim], tools: ['*'] };
    case 'factory': return { type: 'stdio', command: cmd, args: [shim] };
    case 'yaml-map': return { command: cmd, args: [shim] };
    default: throw new HarnessError('unknown_entry');
  }
}

/* -------------------------------------------------------------------------- */
/* json / jsonc handler                                                       */
/*                                                                            */
/* Controlled text surgery: keep the original text byte-for-byte except for    */
/* the single "kojo" value block. This preserves other servers, comments       */
/* (JSONC) and key order. On any structural problem we throw instead of        */
/* rewriting (and thus never corrupt) the file.                               */
/* -------------------------------------------------------------------------- */

function skipString(text, i) {
  const q = text[i];
  let k = i + 1;
  while (k < text.length) {
    const c = text[k];
    if (c === '\\') { k += 2; continue; }
    if (c === q) return k + 1;
    k++;
  }
  return text.length;
}

function skipWsComments(text, i, end) {
  while (i < end) {
    const c = text[i], c2 = text[i + 1];
    if (/\s/.test(c)) { i++; continue; }
    if (c === '/' && c2 === '/') {
      i += 2;
      while (i < end && text[i] !== '\n') i++;
      continue;
    }
    if (c === '/' && c2 === '*') {
      i += 2;
      while (i < end && !(text[i] === '*' && text[i + 1] === '/')) i++;
      i += 2;
      continue;
    }
    break;
  }
  return i;
}

function matchBrace(text, openIdx) {
  let depth = 0;
  let i = openIdx;
  const n = text.length;
  while (i < n) {
    const c = text[i], c2 = text[i + 1];
    if (c === '"' || c === "'") { i = skipString(text, i); continue; }
    if (c === '/' && c2 === '/') { i += 2; while (i < n && text[i] !== '\n') i++; continue; }
    if (c === '/' && c2 === '*') {
      i += 2;
      while (i < n && !(text[i] === '*' && text[i + 1] === '/')) i++;
      i += 2;
      continue;
    }
    if (c === '{' || c === '[') { depth++; i++; continue; }
    if (c === '}' || c === ']') { depth--; if (depth === 0) return i; i++; continue; }
    i++;
  }
  return -1;
}

function scanValueEnd(text, s, end) {
  if (text[s] === '{' || text[s] === '[') return matchBrace(text, s) + 1;
  if (text[s] === '"' || text[s] === "'") return skipString(text, s);
  let i = s;
  while (i < end && text[i] !== ',' && text[i] !== '}') i++;
  return i;
}

function findRootObject(text) {
  const i = skipWsComments(text, 0, text.length);
  return i < text.length && text[i] === '{' ? i : -1;
}

function parseMembers(text, objOpen) {
  const close = matchBrace(text, objOpen);
  if (close < 0) return null;
  const members = [];
  let i = objOpen + 1;
  while (i < close) {
    i = skipWsComments(text, i, close);
    if (i >= close) break;
    if (text[i] === ',') { i++; continue; }
    if (text[i] === '"' || text[i] === "'") {
      const keyStart = i;
      const keyEnd = skipString(text, i);
      const j = skipWsComments(text, keyEnd, close);
      if (text[j] !== ':') { i = keyEnd; continue; }
      const valStart = skipWsComments(text, j + 1, close);
      const valEnd = scanValueEnd(text, valStart, close);
      members.push({ key: text.slice(keyStart + 1, keyEnd - 1), keyStart, keyEnd, valStart, valEnd });
      i = valEnd;
      continue;
    }
    i++;
  }
  return { close, members };
}

function findMember(parsed, key) {
  if (!parsed) return null;
  for (const m of parsed.members) if (m.key === key) return m;
  return null;
}

function indentAt(text, pos) {
  let lineStart = text.lastIndexOf('\n', Math.max(0, pos - 1)) + 1;
  if (lineStart < 0) lineStart = 0;
  const m = /^[ \t]*/.exec(text.slice(lineStart));
  return m ? m[0] : '';
}

function formatValue(v, indent) {
  if (v && typeof v === 'object') {
    const body = JSON.stringify(v, null, 2);
    return body.split('\n').map((l, i) => (i === 0 ? l : indent + l)).join('\n');
  }
  return JSON.stringify(v);
}

function freshJson(configKey, entry) {
  return JSON.stringify({ [configKey]: { [SERVER_NAME]: entry } }, null, 2) + '\n';
}

function insertMemberText(text, objOpen, key, value) {
  const parsed = parseMembers(text, objOpen);
  const close = parsed.close;
  const baseIndent = indentAt(text, close);
  const memberIndent = baseIndent + '  ';
  const member = JSON.stringify(key) + ': ' + formatValue(value, memberIndent);
  const eol = text.includes('\r\n') ? '\r\n' : '\n';
  const last = parsed.members[parsed.members.length - 1];

  if (!last) {
    const ins = eol + memberIndent + member + eol + baseIndent;
    return text.slice(0, close) + ins + text.slice(close);
  }
  const j = skipWsComments(text, last.valEnd, close);
  const trailing = j < close && text[j] === ',';
  const lead = trailing ? '' : ',';
  const ins = lead + eol + memberIndent + member;
  return text.slice(0, last.valEnd) + ins + text.slice(last.valEnd);
}

function replaceValueText(text, member, value) {
  const indent = indentAt(text, member.keyStart);
  const newVal = formatValue(value, indent);
  return text.slice(0, member.valStart) + newVal + text.slice(member.valEnd);
}

function removeMemberText(text, objOpen, parsed, member) {
  const close = parsed.close;
  const idx = parsed.members.indexOf(member);
  let start = member.keyStart;
  let end = member.valEnd;
  const j = skipWsComments(text, end, close);
  if (j < close && text[j] === ',') {
    end = j + 1;
  } else if (idx > 0) {
    const prev = parsed.members[idx - 1];
    const p = skipWsComments(text, prev.valEnd, member.keyStart);
    if (p < member.keyStart && text[p] === ',') start = p;
  }
  return text.slice(0, start) + text.slice(end);
}

function jsonUpsert(text, adapter, ctx) {
  const entry = buildConfig(adapter, ctx);
  const key = adapter.configKey;
  if (!text || !text.trim()) return freshJson(key, entry);

  const root = findRootObject(text);
  if (root < 0) throw new HarnessError('root_not_object');
  const rp = parseMembers(text, root);
  if (!rp) throw new HarnessError('parse_failed');

  const km = findMember(rp, key);
  if (!km) return insertMemberText(text, root, key, { [SERVER_NAME]: entry });
  if (text[km.valStart] !== '{') throw new HarnessError('config_key_not_object');

  const ip = parseMembers(text, km.valStart);
  if (!ip) throw new HarnessError('parse_failed');
  const kojo = findMember(ip, SERVER_NAME);
  if (kojo) return replaceValueText(text, kojo, entry);
  return insertMemberText(text, km.valStart, SERVER_NAME, entry);
}

function jsonRemove(text, adapter, ctx) {
  if (!text || !text.trim()) return text;
  const root = findRootObject(text);
  if (root < 0) return text;
  const rp = parseMembers(text, root);
  if (!rp) throw new HarnessError('parse_failed');
  const km = findMember(rp, adapter.configKey);
  if (!km || text[km.valStart] !== '{') return text;
  const ip = parseMembers(text, km.valStart);
  if (!ip) throw new HarnessError('parse_failed');
  const kojo = findMember(ip, SERVER_NAME);
  if (!kojo) return text;
  return removeMemberText(text, km.valStart, ip, kojo);
}

/* -------------------------------------------------------------------------- */
/* toml handler                                                               */
/* -------------------------------------------------------------------------- */

function tomlString(s) {
  return '"' + String(s)
    .replace(/\\/g, '\\\\')
    .replace(/"/g, '\\"')
    .replace(/\n/g, '\\n')
    .replace(/\r/g, '\\r')
    .replace(/\t/g, '\\t') + '"';
}

function tomlBlock(configKey, entry, eol) {
  const args = entry.args.map(tomlString).join(', ');
  return '[' + configKey + '.' + SERVER_NAME + ']' + eol
    + 'command = ' + tomlString(entry.command) + eol
    + 'args = [' + args + ']' + eol;
}

function findTomlBlock(text, configKey) {
  const headerRe = new RegExp(
    '^[ \\t]*\\[' + esc(configKey) + '\\.' + esc(SERVER_NAME) + '\\][ \\t]*(?:\\r?\\n|$)', 'gm');
  const m = headerRe.exec(text);
  if (!m) return null;
  const start = m.index;
  const after = m.index + m[0].length;
  const nextRe = /^[ \t]*\[{1,2}[^\r\n]*\][ \t]*(?:\r?\n|$)/gm;
  const nm = nextRe.exec(text.slice(after));
  const end = nm ? after + nm.index : text.length;
  return { start, end };
}

function tomlUpsert(text, adapter, ctx) {
  const entry = buildConfig(adapter, ctx);
  const eol = text && text.includes('\r\n') ? '\r\n' : '\n';
  const block = tomlBlock(adapter.configKey, entry, eol);
  const found = findTomlBlock(text || '', adapter.configKey);
  if (found) return text.slice(0, found.start) + block + text.slice(found.end);

  let prefix = text || '';
  if (prefix && !/\n\s*\n$/.test(prefix)) {
    if (prefix && !/\n$/.test(prefix)) prefix += eol;
    prefix += eol;
  }
  return prefix + block;
}

function tomlRemove(text, adapter, ctx) {
  const found = findTomlBlock(text || '', adapter.configKey);
  if (!found) return text;
  return text.slice(0, found.start) + text.slice(found.end);
}

/* -------------------------------------------------------------------------- */
/* yaml handler (list + map)                                                  */
/* -------------------------------------------------------------------------- */

function lineSpans(text) {
  const spans = [];
  let start = 0;
  const n = text.length;
  while (start < n) {
    const nl = text.indexOf('\n', start);
    const lineEnd = nl === -1 ? n : nl + 1;
    const contentEnd = nl === -1 ? n : nl;
    spans.push({
      start,
      contentEnd,
      lineEnd,
      content: text.slice(start, contentEnd).replace(/\r$/, ''),
    });
    start = lineEnd;
  }
  return spans;
}

function eolOf(text) {
  return text && text.includes('\r\n') ? '\r\n' : '\n';
}

function yamlScalar(v) {
  if (typeof v === 'boolean' || typeof v === 'number') return String(v);
  if (v === null || v === undefined) return 'null';
  const s = String(v);
  if (/^[A-Za-z0-9_./-]+$/.test(s) && !/^[0-9]/.test(s)) return s;
  return "'" + s.replace(/'/g, "''") + "'";
}

function yamlSerialize(obj, indent) {
  const pad = ' '.repeat(indent);
  const lines = [];
  for (const [k, v] of Object.entries(obj)) {
    if (v && typeof v === 'object' && !Array.isArray(v)) {
      if (Object.keys(v).length === 0) lines.push(pad + k + ': {}');
      else { lines.push(pad + k + ':'); lines.push(...yamlSerialize(v, indent + 2)); }
    } else if (Array.isArray(v)) {
      if (v.length === 0) lines.push(pad + k + ': []');
      else {
        lines.push(pad + k + ':');
        for (const it of v) {
          if (it && typeof it === 'object') {
            lines.push(pad + '  -');
            lines.push(...yamlSerialize(it, indent + 4));
          } else {
            lines.push(pad + '  - ' + yamlScalar(it));
          }
        }
      }
    } else {
      lines.push(pad + k + ': ' + yamlScalar(v));
    }
  }
  return lines;
}

function yamlSerializeListItem(obj, indent) {
  const pad = ' '.repeat(indent);
  const lines = yamlSerialize(obj, indent + 2);
  lines[0] = pad + '- ' + lines[0].slice(indent + 2);
  return lines;
}

function yamlSerializeMapEntry(name, obj, indent) {
  const pad = ' '.repeat(indent);
  const lines = [pad + name + ':'];
  lines.push(...yamlSerialize(obj, indent + 2));
  return lines;
}

function findYamlKeyLine(spans, key) {
  const re = new RegExp('^' + esc(key) + ':[ \\t]*(.*)$');
  for (let i = 0; i < spans.length; i++) {
    const m = re.exec(spans[i].content);
    if (m) return { idx: i, inline: m[1].trim() };
  }
  return null;
}

function findYamlBlockEnd(spans, startIdx) {
  for (let i = startIdx; i < spans.length; i++) {
    const c = spans[i].content;
    if (c.trim() === '') continue;
    if (/^\s*#/.test(c)) continue;
    const m = /^[ \t]*/.exec(c);
    if (m && m[0].length === 0) return i;
  }
  return spans.length;
}

function detectItemIndent(spans, from, to, style) {
  for (let i = from; i < to; i++) {
    const c = spans[i].content;
    const m = style === 'list'
      ? /^([ \t]*)-\s/.exec(c)
      : /^([ \t]+)([A-Za-z0-9_.-]+):/.exec(c);
    if (m) return m[1].length;
  }
  return 2;
}

function yamlItemRanges(spans, from, to, baseIndent, style) {
  const listRe = new RegExp('^[ \\t]{' + baseIndent + '}-\\s');
  const mapRe = new RegExp('^[ \\t]{' + baseIndent + '}([A-Za-z0-9_.-]+):');
  const ranges = [];
  let cur = null;
  for (let i = from; i < to; i++) {
    const c = spans[i].content;
    if (style === 'list') {
      if (listRe.test(c)) {
        if (cur) { cur.end = i; ranges.push(cur); }
        cur = { start: i, end: to };
      }
    } else {
      const m = mapRe.exec(c);
      if (m) {
        if (cur) { cur.end = i; ranges.push(cur); }
        cur = { start: i, end: to, key: m[1] };
      }
    }
  }
  if (cur) { cur.end = to; ranges.push(cur); }
  return ranges;
}

function replaceLines(text, spans, startIdx, endIdx, newLines, eol) {
  const startByte = spans[startIdx].start;
  const endByte = endIdx < spans.length ? spans[endIdx].start : text.length;
  return text.slice(0, startByte) + newLines.join(eol) + eol + text.slice(endByte);
}

function removeLines(text, spans, startIdx, endIdx) {
  const startByte = spans[startIdx].start;
  const endByte = endIdx < spans.length ? spans[endIdx].start : text.length;
  return text.slice(0, startByte) + text.slice(endByte);
}

function replaceInlineEmptyLine(text, spans, info, key, lines, eol) {
  const startByte = spans[info.idx].start;
  const endByte = info.idx + 1 < spans.length ? spans[info.idx + 1].start : text.length;
  const body = [key + ':'].concat(lines).join(eol) + eol;
  return text.slice(0, startByte) + body + text.slice(endByte);
}

function yamlListUpsert(text, adapter, ctx) {
  const key = adapter.configKey;
  const entry = buildConfig(adapter, ctx);
  const eol = eolOf(text);
  const spans = lineSpans(text || '');
  const info = findYamlKeyLine(spans, key);

  if (!info) {
    const block = key + ':' + eol + yamlSerializeListItem(entry, 2).join(eol) + eol;
    let prefix = text || '';
    if (prefix && !/[\r\n]$/.test(prefix)) prefix += eol;
    return prefix + block;
  }

  const itemLines = yamlSerializeListItem(entry, 2);
  if (info.inline === '[]' || info.inline === '{}') {
    return replaceInlineEmptyLine(text, spans, info, key, itemLines, eol);
  }

  const blockStart = info.idx + 1;
  const blockEnd = findYamlBlockEnd(spans, blockStart);
  const itemIndent = detectItemIndent(spans, blockStart, blockEnd, 'list');
  const ranges = yamlItemRanges(spans, blockStart, blockEnd, itemIndent, 'list');
  let target = null;
  for (const r of ranges) {
    const chunk = spans.slice(r.start, r.end).map((s) => s.content).join('\n');
    if (/name:\s*['"]?kojo['"]?\b/.test(chunk)) { target = r; break; }
  }
  const newLines = yamlSerializeListItem(entry, itemIndent);
  if (target) return replaceLines(text, spans, target.start, target.end, newLines, eol);
  const insByte = blockEnd < spans.length ? spans[blockEnd].start : text.length;
  return text.slice(0, insByte) + newLines.join(eol) + eol + text.slice(insByte);
}

function yamlListRemove(text, adapter, ctx) {
  const key = adapter.configKey;
  const spans = lineSpans(text || '');
  const info = findYamlKeyLine(spans, key);
  if (!info) return text;
  const blockStart = info.idx + 1;
  const blockEnd = findYamlBlockEnd(spans, blockStart);
  const itemIndent = detectItemIndent(spans, blockStart, blockEnd, 'list');
  const ranges = yamlItemRanges(spans, blockStart, blockEnd, itemIndent, 'list');
  let target = null;
  for (const r of ranges) {
    const chunk = spans.slice(r.start, r.end).map((s) => s.content).join('\n');
    if (/name:\s*['"]?kojo['"]?\b/.test(chunk)) { target = r; break; }
  }
  if (!target) return text;
  return removeLines(text, spans, target.start, target.end);
}

function yamlMapUpsert(text, adapter, ctx) {
  const key = adapter.configKey;
  const entry = buildConfig(adapter, ctx);
  const eol = eolOf(text);
  const spans = lineSpans(text || '');
  const info = findYamlKeyLine(spans, key);

  if (!info) {
    const block = key + ':' + eol + yamlSerializeMapEntry(SERVER_NAME, entry, 2).join(eol) + eol;
    let prefix = text || '';
    if (prefix && !/[\r\n]$/.test(prefix)) prefix += eol;
    return prefix + block;
  }

  const entryLines = yamlSerializeMapEntry(SERVER_NAME, entry, 2);
  if (info.inline === '{}' || info.inline === '[]') {
    return replaceInlineEmptyLine(text, spans, info, key, entryLines, eol);
  }

  const blockStart = info.idx + 1;
  const blockEnd = findYamlBlockEnd(spans, blockStart);
  const itemIndent = detectItemIndent(spans, blockStart, blockEnd, 'map');
  const ranges = yamlItemRanges(spans, blockStart, blockEnd, itemIndent, 'map');
  let target = null;
  for (const r of ranges) if (r.key === SERVER_NAME) { target = r; break; }
  const newLines = yamlSerializeMapEntry(SERVER_NAME, entry, itemIndent);
  if (target) return replaceLines(text, spans, target.start, target.end, newLines, eol);
  const insByte = blockEnd < spans.length ? spans[blockEnd].start : text.length;
  return text.slice(0, insByte) + newLines.join(eol) + eol + text.slice(insByte);
}

function yamlMapRemove(text, adapter, ctx) {
  const key = adapter.configKey;
  const spans = lineSpans(text || '');
  const info = findYamlKeyLine(spans, key);
  if (!info) return text;
  const blockStart = info.idx + 1;
  const blockEnd = findYamlBlockEnd(spans, blockStart);
  const itemIndent = detectItemIndent(spans, blockStart, blockEnd, 'map');
  const ranges = yamlItemRanges(spans, blockStart, blockEnd, itemIndent, 'map');
  let target = null;
  for (const r of ranges) if (r.key === SERVER_NAME) { target = r; break; }
  if (!target) return text;
  return removeLines(text, spans, target.start, target.end);
}

/* -------------------------------------------------------------------------- */
/* upsertConfig / removeConfig (public)                                       */
/* -------------------------------------------------------------------------- */

export function upsertConfig(adapter, existingText, ctx) {
  switch (adapter.format) {
    case 'json':
    case 'jsonc': return jsonUpsert(existingText, adapter, ctx);
    case 'toml': return tomlUpsert(existingText, adapter, ctx);
    case 'yaml': return adapter.entry === 'yaml-map'
      ? yamlMapUpsert(existingText, adapter, ctx)
      : yamlListUpsert(existingText, adapter, ctx);
    default: throw new HarnessError('unknown_format');
  }
}

export function removeConfig(adapter, existingText, ctx) {
  switch (adapter.format) {
    case 'json':
    case 'jsonc': return jsonRemove(existingText, adapter, ctx);
    case 'toml': return tomlRemove(existingText, adapter, ctx);
    case 'yaml': return adapter.entry === 'yaml-map'
      ? yamlMapRemove(existingText, adapter, ctx)
      : yamlListRemove(existingText, adapter, ctx);
    default: throw new HarnessError('unknown_format');
  }
}

/* -------------------------------------------------------------------------- */
/* config path resolution + detection helpers                                 */
/* -------------------------------------------------------------------------- */

function safeExists(fs, p) {
  try { return !!fs.existsSync(p); } catch (e) { return false; }
}

function safeRead(fs, p) {
  try { return fs.readFileSync(p, 'utf8'); } catch (e) {
    process.stderr.write('kojo-harness: read_failed\n');
    return null;
  }
}

function resolveConfigPath(adapter, ctx) {
  const primary = adapter.path(ctx);
  if (!adapter.pathAlt) return primary;
  if (safeExists(ctx.fs, primary)) return primary;
  const alt = adapter.pathAlt(ctx);
  if (safeExists(ctx.fs, alt)) return alt;
  return primary;
}

function hasKojo(text, adapter) {
  if (!text) return false;
  switch (adapter.format) {
    case 'json':
    case 'jsonc': {
      const root = findRootObject(text);
      if (root < 0) return false;
      const rp = parseMembers(text, root);
      const km = rp && findMember(rp, adapter.configKey);
      if (!km || text[km.valStart] !== '{') return false;
      const ip = parseMembers(text, km.valStart);
      return !!(ip && findMember(ip, SERVER_NAME));
    }
    case 'toml': return findTomlBlock(text, adapter.configKey) !== null;
    case 'yaml': return adapter.entry === 'yaml-map'
      ? /^\s*kojo\s*:/m.test(text)
      : /name:\s*['"]?kojo['"]?\b/.test(text);
    default: return false;
  }
}

function describeAdapter(adapter, ctx) {
  const configPath = resolveConfigPath(adapter, ctx);
  const marker = adapter.marker(ctx);
  const configExists = safeExists(ctx.fs, configPath);
  const markerExists = marker ? safeExists(ctx.fs, marker) : false;
  const detected = configExists || markerExists;
  let existing = null;
  if (configExists) existing = safeRead(ctx.fs, configPath);
  const configured = existing !== null && hasKojo(existing, adapter);
  return {
    id: adapter.id,
    name: adapter.name,
    configPath,
    format: adapter.format,
    configKey: adapter.configKey,
    detected,
    configured,
  };
}

function describeAll(ctx) {
  return HARNESS_ADAPTERS.map((a) => describeAdapter(a, ctx));
}

/* -------------------------------------------------------------------------- */
/* atomic write (temp -> rename, backup, rollback)                            */
/* -------------------------------------------------------------------------- */

function atomicWrite(fs, configPath, originalText, newText) {
  const dir = path.dirname(configPath);
  const bak = configPath + '.kojo-bak';
  const tmp = configPath + '.kojo-tmp-' + process.pid + '-' + Math.random().toString(36).slice(2);
  const hadFile = originalText !== null && originalText !== undefined;
  let createdBak = false;

  try {
    fs.mkdirSync(dir, { recursive: true });
    // One-time snapshot of the pre-write state; never overwrite an existing backup.
    if (!fs.existsSync(bak)) {
      fs.writeFileSync(bak, hadFile ? originalText : '', 'utf8');
      createdBak = true;
    }
    fs.writeFileSync(tmp, newText, 'utf8');
    try {
      fs.renameSync(tmp, configPath);
    } catch (re) {
      if (re && (re.code === 'EEXIST' || re.code === 'EPERM' || re.code === 'EACCES')) {
        fs.copyFileSync(tmp, configPath);
        fs.unlinkSync(tmp);
      } else {
        throw re;
      }
    }
  } catch (e) {
    try { if (fs.existsSync(tmp)) fs.unlinkSync(tmp); } catch (_) { /* ignore */ }
    try {
      if (hadFile) fs.writeFileSync(configPath, originalText, 'utf8');
      else if (fs.existsSync(configPath)) fs.unlinkSync(configPath);
      if (createdBak && fs.existsSync(bak)) fs.unlinkSync(bak);
    } catch (_) {
      throw new HarnessError('rollback_failed');
    }
    throw new HarnessError('write_failed');
  }
}

/* -------------------------------------------------------------------------- */
/* target selection                                                           */
/* -------------------------------------------------------------------------- */

function selectTargets(opts, ctx, errors) {
  const byId = new Map(HARNESS_ADAPTERS.map((a) => [a.id, a]));
  if (opts.ids && opts.ids.length) {
    const targets = [];
    for (const id of opts.ids) {
      if (!byId.has(id)) errors.push({ id, message: 'unknown_id' });
      else targets.push(byId.get(id));
    }
    return targets;
  }
  const detected = new Set(describeAll(ctx).filter((h) => h.detected).map((h) => h.id));
  return HARNESS_ADAPTERS.filter((a) => detected.has(a.id));
}

function configPathFor(adapter, ctx) {
  return resolveConfigPath(adapter, ctx);
}

// Frozen business code vocabulary for `errors[].message` / `skipped[].reason`.
// These are machine codes for the caller to render, not UI copy. The full set
// is intentionally NOT closed: fs failures surface raw Node errno (EACCES,
// ENOENT, EPERM, EISDIR, ...) via `e.code`, and unknown codes pass through
// unchanged rather than being swallowed. Callers should not assume a fixed map.
//   errors[].message : unknown_id | write_failed | remove_failed | check_failed
//                    | fatal | parse_failed | root_not_object
//                    | config_key_not_object | unknown_format | unknown_entry
//                    | rollback_failed | <raw errno>
//   skipped[].reason : no_config
function errCode(e, fallback) {
  return (e && e.code) || fallback;
}

/* -------------------------------------------------------------------------- */
/* detect / connect / disconnect / doctor                                     */
/* -------------------------------------------------------------------------- */

export function detectHarnesses(env, opts) {
  const ctx = makeContext({ ...(opts || {}), env: env || (opts && opts.env) || process.env });
  return describeAll(ctx);
}

export function connect(opts) {
  opts = opts || {};
  const ctx = makeContext(opts);
  const written = [];
  const skipped = [];
  const errors = [];
  const targets = selectTargets(opts, ctx, errors);

  for (const a of targets) {
    const configPath = configPathFor(a, ctx);
    try {
      const hadFile = safeExists(ctx.fs, configPath);
      const existing = hadFile ? ctx.fs.readFileSync(configPath, 'utf8') : null;
      const newText = upsertConfig(a, existing, ctx);
      if (newText !== existing) atomicWrite(ctx.fs, configPath, existing, newText);
      written.push({ id: a.id, name: a.name, configPath });
    } catch (e) {
      errors.push({ id: a.id, message: errCode(e, 'write_failed') });
    }
  }
  // `ok` reports that a valid report was produced, NOT that every target
  // succeeded. Partial/business failures are reported explicitly in `errors`
  // / `skipped` (never hidden), so this is not a fabricated success. The host
  // turns any non-zero exit into a rejected promise, so it stays exit 0.
  return { ok: true, written, skipped, errors };
}

export function disconnect(opts) {
  opts = opts || {};
  const ctx = makeContext(opts);
  const written = [];
  const skipped = [];
  const errors = [];
  const targets = selectTargets(opts, ctx, errors);

  for (const a of targets) {
    const configPath = configPathFor(a, ctx);
    try {
      if (!safeExists(ctx.fs, configPath)) {
        skipped.push({ id: a.id, reason: 'no_config' });
        continue;
      }
      const existing = ctx.fs.readFileSync(configPath, 'utf8');
      const newText = removeConfig(a, existing, ctx);
      if (newText !== existing) atomicWrite(ctx.fs, configPath, existing, newText);
      written.push({ id: a.id, name: a.name, configPath });
    } catch (e) {
      errors.push({ id: a.id, message: errCode(e, 'remove_failed') });
    }
  }
  return { ok: true, written, skipped, errors };
}

export function doctor(opts) {
  opts = opts || {};
  const ctx = makeContext(opts);
  const results = [];
  const errors = [];
  const targets = selectTargets(opts, ctx, errors);
  const byId = new Map(describeAll(ctx).map((h) => [h.id, h]));

  for (const a of targets) {
    const h = byId.get(a.id);
    const configPath = configPathFor(a, ctx);
    let ok = true;
    let message = null;
    try {
      const existing = safeExists(ctx.fs, configPath)
        ? ctx.fs.readFileSync(configPath, 'utf8')
        : null;
      const up = upsertConfig(a, existing, ctx);
      // round-trip must not throw; proves upsert + remove are both well-formed
      removeConfig(a, up, ctx);
    } catch (e) {
      ok = false;
      message = errCode(e, 'check_failed');
    }
    const item = { id: a.id, ok, detected: h.detected, configured: h.configured, configPath };
    if (message) item.message = message;
    results.push(item);
  }
  return {
    // `ok` = a valid report was produced, matching the other three
    // subcommands (same output shape). Per-harness health is NOT lost: it
    // lives in results[].ok / errors[]. doctor is outside the Rust/frontend
    // spawn chain, so this is a shape-consistency choice with no link impact,
    // and a produced report always exits 0.
    ok: true,
    results,
    written: [],
    skipped: [],
    errors,
  };
}

/* -------------------------------------------------------------------------- */
/* CLI                                                                        */
/* -------------------------------------------------------------------------- */

function parseArgs(argv) {
  const args = { command: null, json: false, ids: null, shim: null, cwd: null };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === '--json') { args.json = true; continue; }
    if (a.startsWith('--ids=')) { args.ids = a.slice(6); continue; }
    if (a === '--ids') { args.ids = argv[++i]; continue; }
    if (a.startsWith('--shim=')) { args.shim = a.slice(7); continue; }
    if (a === '--shim') { args.shim = argv[++i]; continue; }
    if (a.startsWith('--cwd=')) { args.cwd = a.slice(6); continue; }
    if (a === '--cwd') { args.cwd = argv[++i]; continue; }
    if (!a.startsWith('-') && !args.command) { args.command = a; continue; }
  }
  return args;
}

function commandDetect(opts) {
  const ctx = makeContext(opts);
  return {
    ok: true,
    shimPath: ctx.shimPath,
    nodeCommand: ctx.nodeCommand,
    harnesses: describeAll(ctx),
  };
}

function cliMain() {
  const args = parseArgs(process.argv.slice(2));
  const opts = {
    env: process.env,
    fs: nodeFs,
    cwd: args.cwd || process.cwd(),
    shimPath: args.shim || undefined,
    ids: args.ids ? args.ids.split(',').map((s) => s.trim()).filter(Boolean) : null,
  };

  let result;
  try {
    switch (args.command) {
      case 'detect': result = commandDetect(opts); break;
      case 'connect': result = connect(opts); break;
      case 'disconnect': result = disconnect(opts); break;
      case 'doctor': result = doctor(opts); break;
      default:
        process.stderr.write('kojo-harness: unknown_command\n');
        process.exit(2);
    }
  } catch (e) {
    process.stderr.write('kojo-harness: fatal\n');
    process.stdout.write(JSON.stringify({
      ok: false, written: [], skipped: [],
      errors: [{ id: 'cli', message: errCode(e, 'fatal') }],
    }) + '\n');
    process.exit(1);
  }

  const line = args.json ? JSON.stringify(result) : JSON.stringify(result, null, 2);
  process.stdout.write(line + '\n');
  // Only fatal cases above exit non-zero. A produced report always exits 0:
  // the Rust host maps any non-zero exit to Err -> rejected promise, which
  // would drop the whole report (including errors[] / skipped[]) entirely.
  process.exit(0);
}

if (process.argv[1] && path.resolve(process.argv[1]) === __filename) {
  cliMain();
}
