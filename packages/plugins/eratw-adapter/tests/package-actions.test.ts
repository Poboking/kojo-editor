import { afterEach, describe, expect, it, vi } from 'vitest';
import type { DirEntry, FileIO, FileStat, Logger, SugarCompiledBytes } from '@kojo/plugin-api';
import {
  buildZip,
  inflateZipEntry,
  readZipContainer,
  verifyZipRoundtrip,
  zipContainerContractProblem,
  ZIP_FLAG_UTF8,
} from '@kojo/plugin-api';
import { STATUS_OK_DISMISS_MS, buildPackageZip, createPackageActions } from '@kojo/kojo-project-kit';
import type { DeployTargetOk, PendingDeploy } from '../src/deploy';
import type { PanelStatus } from '@kojo/kojo-project-kit';

/**
 * 包操作控制器（P-D 导出 / P-E 部署）单测。
 *
 * 关注点是**时序与交代**：异步动作期间面板必须有忙碌态；成功要报出落点并自动收起；
 * 失败必须常驻把原因留给用户读；用户在对话框里取消不是错误，不该留消息。
 * 部署另有一层契约：返回值决定向导留不留得下——失败必须留着窗口让用户读原因。
 */

function fakeLogger(): Logger & { warnings: string[] } {
  const warnings: string[] = [];
  return {
    warnings,
    debug: () => {},
    info: () => {},
    warn: (m: string) => warnings.push(m),
    error: () => {},
  };
}

function setup(io: Partial<FileIO>) {
  const log = fakeLogger();
  let notifies = 0;
  const actions = createPackageActions({
    io: io as unknown as FileIO,
    log,
    notify: () => {
      notifies += 1;
    },
  });
  return { actions, log, notifyCount: () => notifies };
}

/**
 * 导出链路的最小 io 替身：包内一个原生 `.ERB` + 一个 `.txt`，落点由 `exportFile` 决定。
 * （导出已从"整目录复制"改成"制品 ZIP"；2026-12-05 kojo1 封存语法糖整条退场后，
 *  制品计划不再有"转译"档，所有文件字节级原样打包，见 package-actions.ts 头注与
 *  artifact.ts 的 `planArtifacts`。）
 */
function exportSetup(
  exportFile: FileIO['exportFile'],
  overrides: Partial<FileIO> = {},
) {
  const enc = new TextEncoder();
  const files: Record<string, Uint8Array> = {
    [`${SRC}/事件.ERB`]: enc.encode('; 事件空壳\n'),
    [`${SRC}/说明.txt`]: enc.encode('原样'),
  };
  return setup(
    {
      walkDir: async () =>
        Object.keys(files).map((p) => ({ name: p.slice(SRC.length + 1), path: p, isDirectory: false })),
      readBytes: async (p: string) => files[p] ?? (() => { throw new Error(`没有这个文件：${p}`); })(),
      exportFile,
      ...overrides,
    },
  );
}

const SRC = '/appdata/workspaces/p1/东方口上-灵梦 v1.0';
const NAME = '东方口上-灵梦 v1.0';

/** 部署链路的最小 io 替身：一个文件、目标不存在、默认可写 */
function deployIo(overrides: Partial<FileIO> = {}): Partial<FileIO> {
  const srcFile: DirEntry = { name: '01 事件.ERB', path: `${SRC}/01 事件.ERB`, isDirectory: false };
  return {
    stat: async (): Promise<FileStat> => ({ size: 0, mtimeMs: 0, isDirectory: true }),
    exists: async () => false,
    isWritable: () => true,
    walkDir: async () => [srcFile],
    ensureDir: async () => {},
    readBytes: async () => new Uint8Array([0x41]),
    writeBytes: async () => {},
    ...overrides,
  };
}

const PKG: PendingDeploy = { absDir: SRC, dirName: NAME, displayName: NAME, charaNo: 1 };
const TARGET: DeployTargetOk = {
  ok: true,
  charaNo: 1,
  charaName: '灵梦',
  targetDir: 'C:/game/kojo/001 灵梦/东方口上-灵梦 v1.0',
};

/**
 * 等导出链落定（导出是 fire-and-forget，面板状态是唯一可见的终点）。
 *
 * 为什么不是"冲 N 拍"：链尾是 `CompressionStream`，**首次调用要冷启动约 56 ms**
 * （实测），固定拍数的 `setTimeout(0)` 冲刷会在第一个用例上稳定失败——
 * 那种测试只在"前面有别的用例先热过身"时才绿，是假的确定性。
 * `vi.waitFor` 在 fake timers 下会自动推进，两种模式共用一个 helper。
 */
const settle = (actions: { status(): PanelStatus | null }): Promise<void> =>
  vi.waitFor(
    () => {
      if (actions.status()?.kind === 'busy') throw new Error('仍在忙碌');
    },
    { timeout: 3000, interval: 5 },
  );

afterEach(() => {
  vi.useRealTimers();
});

describe('导出制品 ZIP（P-D + 2026-10-12 导出批）', () => {
  it('调用平台时带上 .zip 建议名与中文对话框标题', async () => {
    const calls: Array<{ fileName: string; title?: string; bytes: number }> = [];
    const { actions } = exportSetup(async (fileName, bytes, opts) => {
      calls.push({
        fileName,
        ...(opts?.title !== undefined ? { title: opts.title } : {}),
        bytes: bytes.length,
      });
      return null;
    });
    actions.exportArtifact(SRC, NAME);
    await settle(actions);
    expect(calls).toHaveLength(1);
    expect(calls[0]!.fileName).toBe(`${NAME}.zip`);
    expect(calls[0]!.title).toBe(`导出「${NAME}」为…`);
    expect(calls[0]!.bytes).toBeGreaterThan(0);
  });

  it('进行中为忙碌态，成功后报出落点完整路径与原样打包计数', async () => {
    const { actions } = exportSetup(async () => `D:/发布/${NAME}.zip`);
    actions.exportArtifact(SRC, NAME);
    // 尚未落定：忙碌态已经在面上（用户不会以为按钮没响应）
    expect(actions.status()).toEqual({ kind: 'busy', text: `正在导出「${NAME}」…` });
    await settle(actions);
    expect(actions.status()?.kind).toBe('ok');
    expect(actions.status()!.text).toContain(`D:/发布/${NAME}.zip`);
    // 2026-12-05 kojo1 退场后制品计划不再有转译档（`transpiled` 恒 0）：
    // 原生 `.ERB` 与 `.txt` 都字节级原样打包，成功通知只报原样份数，不再提转译。
    expect(actions.status()!.text).toContain('2 个文件原样打包');
    expect(actions.status()!.text).not.toContain('转译');
  });

  it('成功态到点自动收起（保持面板清爽）', async () => {
    vi.useFakeTimers();
    const { actions } = exportSetup(async () => 'D:/发布/out.zip');
    actions.exportArtifact(SRC, NAME);
    await settle(actions);
    expect(actions.status()?.kind).toBe('ok');
    await vi.advanceTimersByTimeAsync(STATUS_OK_DISMISS_MS);
    expect(actions.status()).toBeNull();
  });

  it('用户在对话框里取消 → 不留消息（取消是正常路径，不是错误）', async () => {
    const { actions, log } = exportSetup(async () => null);
    actions.exportArtifact(SRC, NAME);
    await settle(actions);
    expect(actions.status()).toBeNull();
    expect(log.warnings).toEqual([]);
  });

  it('平台无对话框能力（Node 桥抛错）→ 失败态常驻并自解释呈现', async () => {
    vi.useFakeTimers();
    const { actions, log } = exportSetup(async () => {
      throw new Error('exportFile is not supported by NodeBridge');
    });
    actions.exportArtifact(SRC, NAME);
    await settle(actions);
    expect(actions.status()).toEqual({
      kind: 'err',
      text: '导出失败：exportFile is not supported by NodeBridge',
    });
    // 失败原因要留给用户读完：远超成功态的收起延时也不自动消失
    await vi.advanceTimersByTimeAsync(STATUS_OK_DISMISS_MS * 10);
    expect(actions.status()?.kind).toBe('err');
    expect(log.warnings).toHaveLength(1);
  });

  /**
   * 时序契约：**制品计划 fail-closed 必须发生在弹框之前**。
   * 用户选完落点才吃到"打包失败"，比不弹框恶劣得多——他已经做完了决定。
   * 2026-12-05 kojo1 转译腿退场后，"转译失败"这一档已不存在；改由仍存活的
   * 制品计划闸（跨文件函数名全局唯一冲突，见 artifact.ts `claimNames`）承载同一条时序。
   */
  it('制品计划失败（跨文件函数名冲突）→ 根本不弹对话框，失败态常驻', async () => {
    vi.useFakeTimers();
    let dialogOpened = false;
    const { actions } = setup(
      {
        walkDir: async () => [
          { name: 'a.ERB', path: `${SRC}/a.ERB`, isDirectory: false } satisfies DirEntry,
          { name: 'b.ERB', path: `${SRC}/b.ERB`, isDirectory: false } satisfies DirEntry,
        ],
        readBytes: async (p: string) =>
          new TextEncoder().encode(p.endsWith('a.ERB') ? '@SHARED()\n' : '@SHARED()\n'),
        exportFile: async () => {
          dialogOpened = true;
          return 'D:/不该被调用.zip';
        },
      },
    );
    actions.exportArtifact(SRC, NAME);
    await settle(actions);
    expect(dialogOpened).toBe(false);
    expect(actions.status()?.kind).toBe('err');
    // 失败原因来自制品计划层（函数名全局冲突），不是本层自造文案
    expect(actions.status()!.text).toMatch(/函数名冲突|产物名冲突|entry-duplicate/);
    // 失败态远超成功态收起延时也不自动消失（原因要留给用户读完）
    await vi.advanceTimersByTimeAsync(STATUS_OK_DISMISS_MS * 10);
    expect(actions.status()?.kind).toBe('err');
  });

  it('非 Error 抛出也收敛成可读文案（不吐 [object Object]）', async () => {
    const { actions } = exportSetup(async () => {
      throw '对话框崩了';
    });
    actions.exportArtifact(SRC, NAME);
    await settle(actions);
    expect(actions.status()).toEqual({ kind: 'err', text: '导出失败：对话框崩了' });
  });

  it('手动关闭反馈条', async () => {
    const { actions } = exportSetup(async () => 'D:/发布/out.zip');
    actions.exportArtifact(SRC, NAME);
    await settle(actions);
    actions.dismiss();
    expect(actions.status()).toBeNull();
  });

  it('新动作顶掉旧反馈，且旧定时器不会把新结果误清掉', async () => {
    vi.useFakeTimers();
    let resolveFirst: (v: string | null) => void = () => {};
    const first = new Promise<string | null>((r) => {
      resolveFirst = r;
    });
    let n = 0;
    const { actions } = exportSetup(async () => {
      n += 1;
      return n === 1 ? first : 'D:/第二次.zip';
    });

    actions.exportArtifact(SRC, NAME);
    resolveFirst('D:/第一次.zip');
    await settle(actions);
    // 第二次导出紧接着发起：第一次排定的自动收起必须被取消
    actions.exportArtifact(SRC, NAME);
    await settle(actions);
    expect(actions.status()!.text).toContain('D:/第二次.zip');
    // 只剩第二次的定时器到期 → 此时才收起
    await vi.advanceTimersByTimeAsync(STATUS_OK_DISMISS_MS);
    expect(actions.status()).toBeNull();
  });
});

describe('buildPackageZip（ZIP 组装本身）', () => {
  const enc = new TextEncoder();

  /** 解出我们自己的包：只验"名字集合对不对"，字节保真由 zip.test.ts 钉 */
  const namesIn = (zip: Uint8Array): string[] => {
    const view = new DataView(zip.buffer, zip.byteOffset, zip.byteLength);
    const out: string[] = [];
    for (let i = 0; i + 4 <= zip.length; i++) {
      if (view.getUint32(i, true) !== 0x04034b50) continue;
      const nameLen = view.getUint16(i + 26, true);
      out.push(new TextDecoder().decode(zip.subarray(i + 30, i + 30 + nameLen)));
    }
    return out;
  };

  it('包内根 = 源目录名；所有文件字节级原样打包（kojo1 转译腿已退场，无改名）', async () => {
    const io = {
      walkDir: async () =>
        [
          { name: '事件.ERB', path: `${SRC}/事件.ERB`, isDirectory: false },
          { name: '正文.kojo', path: `${SRC}/正文.kojo`, isDirectory: false },
          { name: '说明.txt', path: `${SRC}/说明.txt`, isDirectory: false },
        ] as DirEntry[],
      readBytes: async (p: string) =>
        p.endsWith('.kojo')
          ? enc.encode('# 台词\n')
          : p.endsWith('.ERB')
            ? enc.encode('; 事件\n')
            : enc.encode('原样'),
    } as unknown as FileIO;

    const { fileName, bytes, plan } = await buildPackageZip(io, SRC);
    expect(fileName).toBe(`${NAME}.zip`);
    expect(namesIn(bytes).sort()).toEqual(
      [`${NAME}/事件.ERB`, `${NAME}/正文.kojo`, `${NAME}/说明.txt`].sort(),
    );
    // kojo1 退场后 transpiled 恒 0：原生 .ERB / 2.0 .kojo / .txt 全部原样携带
    expect(plan.transpiled).toBe(0);
    expect(plan.passthrough).toBe(3);
    // .kojo 是 Kojo 2.0 源：不转译但必须被诚实闸点名
    expect(plan.untranspiledKojo2.map((s) => s.relPath)).toEqual(['正文.kojo']);
  });

  it('路径以分隔符结尾也能取到包目录名（walkDir 各家形态不一）', async () => {
    const io = { walkDir: async () => [] as DirEntry[], readBytes: async () => new Uint8Array(0) } as unknown as FileIO;
    const { fileName } = await buildPackageZip(io, `${SRC}/`);
    expect(fileName).toBe(`${NAME}.zip`);
  });

  it('根路径取不到目录名 → 明确报错，不打出无根的空包', async () => {
    const io = { walkDir: async () => [] as DirEntry[], readBytes: async () => new Uint8Array(0) } as unknown as FileIO;
    await expect(buildPackageZip(io, '/')).rejects.toThrow(/无法从源路径取到包目录名/);
  });
});

describe('部署到游戏目录（P-E）', () => {
  it('成功：回报文件数与落点，并告知调用方可以关窗', async () => {
    const { actions } = setup(deployIo());
    const running = actions.deployArtifact(PKG, TARGET);
    expect(actions.status()).toEqual({ kind: 'busy', text: `正在部署「${NAME}」…` });
    expect(await running).toBe(true);
    expect(actions.status()).toEqual({
      kind: 'ok',
      text: `已部署「${NAME}」1 个文件 → ${TARGET.targetDir}`,
    });
  });

  it('目标已存在：失败态写明「不覆盖」，返回 false 让向导留着窗口', async () => {
    const { actions, log } = setup(deployIo({ exists: async () => true }));
    expect(await actions.deployArtifact(PKG, TARGET)).toBe(false);
    expect(actions.status()).toEqual({
      kind: 'err',
      text: `部署失败：目标已存在，未覆盖：${TARGET.targetDir}`,
    });
    expect(log.warnings).toHaveLength(1);
  });

  it('游戏目录未批准写权限：原因直达「先授权」这一步', async () => {
    const { actions } = setup(deployIo({ isWritable: () => false }));
    expect(await actions.deployArtifact(PKG, TARGET)).toBe(false);
    expect(actions.status()?.text).toContain('请先批准游戏目录的写权限');
  });

  it('部署成功同样到点自动收起', async () => {
    vi.useFakeTimers();
    const { actions } = setup(deployIo());
    await actions.deployArtifact(PKG, TARGET);
    expect(actions.status()?.kind).toBe('ok');
    await vi.advanceTimersByTimeAsync(STATUS_OK_DISMISS_MS);
    expect(actions.status()).toBeNull();
  });

  it('部署失败不自动收起（用户要读完原因、改完再点）', async () => {
    vi.useFakeTimers();
    const { actions } = setup(deployIo({ exists: async () => true }));
    await actions.deployArtifact(PKG, TARGET);
    await vi.advanceTimersByTimeAsync(STATUS_OK_DISMISS_MS * 10);
    expect(actions.status()?.kind).toBe('err');
  });

  it('导出与部署共用同一条状态条：后落定的顶掉前一个', async () => {
    const { actions } = setup({ ...deployIo(), exportFile: async () => 'D:/发布/out.zip' });
    actions.exportArtifact(SRC, NAME);
    await settle(actions);
    expect(actions.status()?.kind).toBe('ok');
    await actions.deployArtifact(PKG, TARGET);
    expect(actions.status()?.text).toContain('已部署');
  });
});

/**
 * **W14 往返契约在导出链路上生效**（规则单源见 `plugin-api/fixtures/zip-roundtrip/contract.json`）。
 *
 * 三条各钉一件事：
 * 1. 导出的字节确实是**平台解包器认识**的容器（过解包侧的闸，且逐条目读回内容一致）；
 * 2. 违反契约的工作区（大小写重名 = Windows 上同一文件）必须**拒在弹框之前**，
 *    失败态带的是解包侧那套拒绝码，不是本层自造的一句话；
 * 3. 导出链路的**唯一写盘通道是 `exportFile`**（对话框即授权，落点由平台决定）——
 *    任何一条 `writeBytes` / `ensureDir` / `rename` 被调用都算越权，测试直接炸。
 */
describe('导出链路的往返契约（W14）', () => {
  const enc = new TextEncoder();

  /** 只有读能力的 io 替身：任何写原语被调用即红（导出没有、也不该有第二条写路径） */
  function readOnlyIo(files: Record<string, string>): FileIO {
    return {
      walkDir: async () =>
        Object.entries(files).map(
          ([rel, _]): DirEntry => ({ name: rel, path: `${SRC}/${rel}`, isDirectory: false }),
        ),
      readBytes: async (p: string) => {
        const rel = p.slice(SRC.length + 1);
        if (!(rel in files)) throw new Error(`没有这个文件：${p}`);
        return enc.encode(files[rel]);
      },
      writeBytes: async () => {
        throw new Error('导出链路不许直接写盘：落点只能由 exportFile 的对话框决定');
      },
      writeText: async () => {
        throw new Error('导出链路不许直接写盘：落点只能由 exportFile 的对话框决定');
      },
      ensureDir: async () => {
        throw new Error('导出链路不许建目录：落点只能由 exportFile 的对话框决定');
      },
      rename: async () => {
        throw new Error('导出链路不许搬运：落点只能由 exportFile 的对话框决定');
      },
    } as unknown as FileIO;
  }

  it('导出的字节是平台解包器认识的容器（逐条目读回内容与字节全平）', async () => {
    // kojo1 转译腿退场后不再有 `.kojo1 → .ERB` 改名与转译头；原生 .ERB / .txt / .md 原样入包。
    const io = readOnlyIo({ '事件.ERB': '; 事件\n', '说明.txt': '原样', '子目录/备注.md': '# 备注' });
    const { fileName, bytes } = await buildPackageZip(io, SRC);
    expect(fileName).toBe(`${NAME}.zip`);
    const container = readZipContainer(bytes);
    expect(zipContainerContractProblem(container)).toBeNull();
    expect(container.entries.map((e) => e.name)).toEqual([
      `${NAME}/事件.ERB`,
      `${NAME}/说明.txt`,
      `${NAME}/子目录/备注.md`,
    ]);
    const back: Uint8Array[] = [];
    for (const entry of container.entries) {
      expect(entry.flags & ZIP_FLAG_UTF8).toBe(ZIP_FLAG_UTF8);
      back.push(await inflateZipEntry(entry));
    }
    // 字节级原样：读回内容与源逐字一致（旧的 `; from 事件.kojo1` 转译头已随转译腿删除）
    expect(new TextDecoder().decode(back[0]!)).toBe('; 事件\n');
    expect(new TextDecoder().decode(back[1]!)).toBe('原样');
    expect(new TextDecoder().decode(back[2]!)).toBe('# 备注');
    // 自证与产品链路同一条判据：通过 = null
    expect(
      await verifyZipRoundtrip(
        bytes,
        container.entries.map((e, i) => ({ name: e.name, data: back[i]! })),
      ),
    ).toBeNull();
  });

  it('大小写重名的工作区（Windows 上是同一个文件）→ 拒在弹框之前，两层都拦', async () => {
    vi.useFakeTimers();
    let dialogOpened = false;
    const { actions } = setup(
      {
        ...readOnlyIo({ 'A.ERB': 'x\n', 'a.ERB': 'y\n' }),
        exportFile: async () => {
          dialogOpened = true;
          return 'D:/不该被调用.zip';
        },
      },
      );
    actions.exportArtifact(SRC, NAME);
    await settle(actions);
    expect(dialogOpened).toBe(false);
    expect(actions.status()?.kind).toBe('err');
    // 先响的是**制品计划层**（`artifact.ts` 的"产物名冲突"，用作者的語言说"请改名后再导出"）；
    // ZIP 契约层的 `entry-duplicate` 是第二道网（判据见 plugin-api 的 zip-roundtrip 测试）：
    // 任何绕过计划层的调用者打的包照样过不了平台解包器的闸。
    expect(actions.status()!.text).toMatch(/产物名冲突|entry-duplicate/);
  });

  it('绕过制品计划层直接打 ZIP 时，第二道网确实接得住（entry-duplicate 出自契约层）', async () => {
    await expect(
      buildZip(
        [
          { name: `${NAME}/A.ERB`, data: enc.encode('x\n') },
          { name: `${NAME}/a.ERB`, data: enc.encode('y\n') },
        ],
        { contract: 'extractable' },
      ),
    ).rejects.toThrow(/^entry-duplicate：/);
  });

  it('超深的工作区目录 → path-depth 同样拒在弹框之前', async () => {
    const deep = Array.from({ length: 14 }, (_v, i) => `d${i}`).join('/');
    const io = { ...readOnlyIo({ [`${deep}/事件.kojo1`]: '如果 A：\n' }) } as unknown as FileIO;
    await expect(buildPackageZip(io, SRC)).rejects.toThrow(/^path-depth：/);
  });
});

/**
 * **发布诚实闸**（KW-1，2026-11-02）：`.kojo` 自 LAU-3b-FLIP 起归 Kojo 2.0，而 2.0 的转译腿
 * 还没接进导出 / 部署 ⇒ 这种包**发得出去、部署得进去，游戏里却什么都不会多出来**。
 *
 * 本组钉的是**整条链上作者看得见的两句**（纯函数侧由 `kojo-project-kit/tests/kojo2-honest-gate.test.ts` 钉）：
 * 1. 导出腿：确认面是系统保存对话框（唯一确认面，落点即授权），点名进它的**标题**；
 *    取消照旧是"不发了"这条路，**按钮与出路都不收走**；
 * 2. 结果通知：有 2.0 源就带上份数与相对路径，**不再是一句光秃秃的"已导出 / 已部署"**；
 * 3. 零 2.0 源的包 ⇒ 上面每一句与改前**逐字相同**（旧消费方零改动，含"不自动收起"这条也只对有 2.0 源的包生效）。
 */
describe('发布诚实闸：导出 / 部署两腿都点名 Kojo 2.0 源', () => {
  const enc = new TextEncoder();

  /** 混包：一份原生 .ERB（原样）+ 两份 2.0 .kojo（这一版不转译，诚实闸点名）+ 一份说明 */
  function kojo2Io(exportFile: FileIO['exportFile']): Partial<FileIO> {
    const files: Record<string, Uint8Array> = {
      [`${SRC}/事件.ERB`]: enc.encode('; 事件\n'),
      [`${SRC}/正文.kojo`]: enc.encode('# 台词\n'),
      [`${SRC}/子/日常.kojo`]: enc.encode('# 别的\n'),
      [`${SRC}/说明.txt`]: enc.encode('原样'),
    };
    return {
      walkDir: async () =>
        Object.keys(files).map((p) => ({ name: p.slice(SRC.length + 1), path: p, isDirectory: false })),
      readBytes: async (p: string) => files[p] ?? (() => { throw new Error(`没有这个文件：${p}`); })(),
      exportFile,
    };
  }

  it('含 .kojo ⇒ 弹框标题就点名"不会被转译 / 游戏读不到"（确认之前先说清）', async () => {
    const titles: string[] = [];
    const { actions } = setup(
      { ...kojo2Io(async (fileName, _bytes, opts) => { titles.push(opts?.title ?? ''); return null; }) },
      );
    actions.exportArtifact(SRC, NAME);
    await settle(actions);
    expect(titles).toHaveLength(1);
    expect(titles[0]!).toContain(`导出「${NAME}」为…`); // 历史那半句一字不动
    expect(titles[0]!).toContain('本包含 2 份 Kojo 2.0 源');
    expect(titles[0]!).toContain('不会被转译');
    expect(titles[0]!).toContain('游戏读不到');
    expect(titles[0]!).toContain('正文.kojo');
  });

  it('含 .kojo ⇒ 成功通知带上份数与相对路径，并且**不自动收起**（会消失的诚实等于没有）', async () => {
    vi.useFakeTimers();
    const { actions } = setup({ ...kojo2Io(async () => 'D:/发布/out.zip') });
    actions.exportArtifact(SRC, NAME);
    await settle(actions);
    expect(actions.status()?.kind).toBe('ok');
    const text = actions.status()!.text;
    expect(text).toContain('已导出');
    // kojo1 退场后无转译档：4 个文件（原生 .ERB + 2 份 .kojo + .txt）全部原样打包
    expect(text).toContain('4 个文件原样打包');
    expect(text).toContain('本包含 2 份 Kojo 2.0 源');
    expect(text).toContain('子/日常.kojo');
    await vi.advanceTimersByTimeAsync(STATUS_OK_DISMISS_MS * 3);
    expect(actions.status()?.kind).toBe('ok');
  });

  it('不含 .kojo ⇒ 成功通知为原样打包口径、不带诚实闸（含"到点自动收起"）', async () => {
    vi.useFakeTimers();
    const titles: string[] = [];
    const { actions } = exportSetup(async (_f, _b, opts) => {
      titles.push(opts?.title ?? '');
      return 'D:/发布/out.zip';
    });
    actions.exportArtifact(SRC, NAME);
    await settle(actions);
    expect(titles).toEqual([`导出「${NAME}」为…`]);
    // kojo1 转译腿退场后零 2.0 源的包：2 个文件（.ERB + .txt）原样打包，无诚实闸后缀
    expect(actions.status()!.text).toBe(
      `已导出「${NAME}」2 个文件原样打包 → D:/发布/out.zip`,
    );
    expect(actions.status()!.text).not.toContain('Kojo 2.0');
    await vi.advanceTimersByTimeAsync(STATUS_OK_DISMISS_MS);
    expect(actions.status()).toBeNull();
  });

  it('部署腿同形：包里有 .kojo ⇒ 成功通知点名同一句（判据与导出腿共用一处）', async () => {
    const { actions } = setup(
      deployIo({
        walkDir: async () => [
          { name: '01 事件.ERB', path: `${SRC}/01 事件.ERB`, isDirectory: false },
          { name: '正文.kojo', path: `${SRC}/正文.kojo`, isDirectory: false },
        ],
      }),
    );
    expect(await actions.deployArtifact(PKG, TARGET)).toBe(true);
    const text = actions.status()!.text;
    expect(text).toContain(`已部署「${NAME}」2 个文件 → ${TARGET.targetDir}`);
    expect(text).toContain('本包含 1 份 Kojo 2.0 源');
    expect(text).toContain('不会被转译');
    expect(text).toContain('游戏读不到');
    expect(text).toContain('正文.kojo');
  });

  it('部署腿：旁路核对失败 ⇒ 明说"没能核对"，不冒认这个包干净', async () => {
    // 第一次 walkDir 是制品计划要读包（必须成功，否则整条部署就该红），
    // 第二次才是发布诚实闸的旁路核对——让它抛，钉的是"核对不上 ≠ 没有问题"。
    const entries: DirEntry[] = [{ name: '01 事件.ERB', path: `${SRC}/01 事件.ERB`, isDirectory: false }];
    let calls = 0;
    const { actions } = setup({
      ...deployIo(),
      walkDir: async () => {
        calls += 1;
        if (calls > 1) throw new Error('读目录失败');
        return entries;
      },
    });
    expect(await actions.deployArtifact(PKG, TARGET)).toBe(true);
    expect(calls).toBeGreaterThanOrEqual(2);
    expect(actions.status()!.text).toContain(`已部署「${NAME}」1 个文件 → ${TARGET.targetDir}`);
    expect(actions.status()!.text).toContain('未能核对包里有没有 Kojo 2.0 源');
  });
});
