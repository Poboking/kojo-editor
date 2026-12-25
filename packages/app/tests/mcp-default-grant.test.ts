/**
 * 默认签发纯策略与持久化偏好单测（Issue #4）。
 *
 * 判据：
 *  ① `full` = tier edit + 具名特权精确清单（与 `APPROVABLE_PRIVILEGED_TOOLS` 同集，无通配、无 market_*、
 *     绝不混入命令面板 `candidateTools`）+ 工作区 rootId；
 *  ② `read` = tier read + 三清单全空；`custom` = `null`（停止自动签发）；
 *  ③ 工作区 rootId 与 `io.workspaceRoots` 同尺（`rootIdOf`），脏输入不产脏 rootId；
 *  ④ `shouldAutoGrantClient` 对已撤销 / 已有活跃记录客户端均 false；
 *  ⑤ autoStart 首次默认 false，显式开启后为 true，显式关闭后回 false；tierMode 持久化往返合法值、坏值回落 full；
 *  ⑥ `pushDefaultGrantPolicy` / `syncPersistedDefaultGrantPolicy` 调对命令与 `{ policy }` 包装。
 */
import { describe, expect, it } from 'vitest';
import { APPROVABLE_PRIVILEGED_TOOLS } from '../src/mcp/approval-ui';
import { rootIdOf } from '../src/mcp/workspace-root-id';
import {
  DEFAULT_GRANT_PRIVILEGED_TOOLS,
  MCP_DEFAULT_GRANT_SET_COMMAND,
  buildDefaultGrantPolicy,
  pushDefaultGrantPolicy,
  readMcpAutoStart,
  readMcpTierMode,
  shouldAutoGrantClient,
  syncPersistedDefaultGrantPolicy,
  workspaceRootIdsFromPaths,
  workspaceRootPaths,
  writeMcpAutoStart,
  writeMcpTierMode,
  type StorageLike,
} from '../src/mcp/default-grant';

function memStorage(): StorageLike & { data: Map<string, string> } {
  const data = new Map<string, string>();
  return {
    data,
    getItem: (k) => (data.has(k) ? data.get(k)! : null),
    setItem: (k, v) => void data.set(k, String(v)),
  };
}

describe('默认签发策略纯函数', () => {
  it('① full 档 = tier edit + 30 枚具名特权精确清单 + 工作区 rootId，不混 candidateTools', () => {
    const p = buildDefaultGrantPolicy({ mode: 'full', workspaceRoots: ['D:/ws-a', 'C:\\ws-b\\'] })!;
    expect(p.tier).toBe('edit');
    expect(p.approvedRoots).toEqual([]);
    expect(p.approvedTools).toEqual([...DEFAULT_GRANT_PRIVILEGED_TOOLS]);
    expect([...DEFAULT_GRANT_PRIVILEGED_TOOLS].sort()).toEqual([...APPROVABLE_PRIVILEGED_TOOLS].sort());
    expect(DEFAULT_GRANT_PRIVILEGED_TOOLS).toHaveLength(30);
    for (const t of p.approvedTools) {
      expect(t).not.toContain('*');
      expect(t.startsWith('market_')).toBe(false);
    }
    // 命令面板命令 id 不在这份默认清单里（它们走 commands.run 的效果台账）
    expect(p.approvedTools).not.toContain('editor.save');
    expect(p.approvedTools).not.toContain('workbench.action.files.save');
    expect(p.approvedRootIds).toEqual([rootIdOf('D:/ws-a'), rootIdOf('C:\\ws-b\\')]);
  });

  it('② read 档三清单全空；custom 档为 null（停止自动签发）', () => {
    expect(buildDefaultGrantPolicy({ mode: 'read', workspaceRoots: ['D:/ws'] })).toEqual({
      tier: 'read',
      approvedRoots: [],
      approvedTools: [],
      approvedRootIds: [],
    });
    expect(buildDefaultGrantPolicy({ mode: 'custom', workspaceRoots: ['D:/ws'] })).toBeNull();
  });

  it('③ workspace_roots 脏输入与 rootId 计算守尺', () => {
    expect(workspaceRootPaths('not-array')).toEqual([]);
    expect(workspaceRootPaths(['D:/a', '', 42, null, 'D:/a', 'D:/b'])).toEqual(['D:/a', 'D:/b']);
    expect(workspaceRootIdsFromPaths(['D:/a', 'D:/a'])).toEqual([rootIdOf('D:/a')]);
    // 反斜杠与正斜杠同一目录 ⇒ 同一 rootId
    expect(rootIdOf('C:\\ws\\')).toBe(rootIdOf('C:/ws'));
  });

  it('④ shouldAutoGrantClient：无任何记录才 true，撤销记录也挡自动重批', () => {
    expect(shouldAutoGrantClient(null, 'c1')).toBe(true);
    expect(shouldAutoGrantClient({ sessions: [] }, 'c1')).toBe(true);
    expect(
      shouldAutoGrantClient({ sessions: [{ clientId: 'c1', revokedAt: '2026-12-26' }] }, 'c1'),
    ).toBe(false);
    expect(shouldAutoGrantClient({ sessions: [{ clientId: 'c2' }] }, 'c1')).toBe(true);
  });

  it('⑤ autoStart 与 tierMode 持久化往返 + 异常回落', () => {
    const s = memStorage();
    expect(readMcpAutoStart(s)).toBe(false); // 首次安装默认不自启
    writeMcpAutoStart(true, s);
    expect(readMcpAutoStart(s)).toBe(true);
    writeMcpAutoStart(false, s);
    expect(readMcpAutoStart(s)).toBe(false);

    expect(readMcpTierMode(s)).toBe('full');
    writeMcpTierMode('read', s);
    expect(readMcpTierMode(s)).toBe('read');
    writeMcpTierMode('custom', s);
    expect(readMcpTierMode(s)).toBe('custom');
    s.data.set('kojo.mcp.tierMode', 'bogus');
    expect(readMcpTierMode(s)).toBe('full');

    // 存储抛错也不炸调用方
    const throwing: StorageLike = {
      getItem: () => { throw new Error('denied'); },
      setItem: () => { throw new Error('denied'); },
    };
    expect(readMcpAutoStart(throwing)).toBe(false);
    expect(readMcpTierMode(throwing)).toBe('full');
    expect(() => writeMcpAutoStart(true, throwing)).not.toThrow();
  });

  it('⑥ pushDefaultGrantPolicy / syncPersistedDefaultGrantPolicy 命令与参数形状', async () => {
    const calls: Array<{ cmd: string; args?: Record<string, unknown> }> = [];
    const run = async (cmd: string, args?: Record<string, unknown>): Promise<unknown> => {
      calls.push({ cmd, ...(args !== undefined ? { args } : {}) });
      if (cmd === 'workspace_roots') return ['D:/ws'];
      return null;
    };
    const p = buildDefaultGrantPolicy({ mode: 'full', workspaceRoots: [] });
    await pushDefaultGrantPolicy(run, p);
    expect(calls[0]).toEqual({ cmd: MCP_DEFAULT_GRANT_SET_COMMAND, args: { policy: p } });
    await pushDefaultGrantPolicy(run, null);
    expect(calls[1]).toEqual({ cmd: MCP_DEFAULT_GRANT_SET_COMMAND, args: { policy: null } });

    const s = memStorage();
    writeMcpTierMode('read', s);
    await syncPersistedDefaultGrantPolicy(run, s);
    expect(calls.at(-1)).toEqual({
      cmd: MCP_DEFAULT_GRANT_SET_COMMAND,
      args: { policy: { tier: 'read', approvedRoots: [], approvedTools: [], approvedRootIds: [] } },
    });

    writeMcpTierMode('full', s);
    await syncPersistedDefaultGrantPolicy(run, s);
    expect(calls.at(-1)).toEqual({
      cmd: MCP_DEFAULT_GRANT_SET_COMMAND,
      args: {
        policy: expect.objectContaining({ tier: 'edit', approvedRootIds: [rootIdOf('D:/ws')] }),
      },
    });
  });
});
