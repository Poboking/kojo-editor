/**
 * 查找所有引用（`find-references.ts`）单测——**不依赖真 Monaco**。
 *
 * 纯逻辑腿：多贡献方合并的隔离（单个抛错不影响其余）与去重（文件+行列键）。
 * Monaco 绑定腿：桩 monaco（`registerReferenceProvider` / `registerEditorOpener` /
 * `Uri.file`）+ 桩 model，钉死三条腿的行为契约：
 * (a) 已打开文件用真 model 的 uri（Peek 预览与就地跳的数据源）；
 * (b) 未打开文件发 file URI（ReferencesModel 逐条 catch，树项保留、计数不说谎），
 *     且点击经本模块的 opener 落回 `navigate` 通道；
 * (c) 已打开文件的 URI **不进** opener 反查表（不抢 kojo-definition opener 的活）。
 *
 * W8 XLANG-RENAME 追加（判据④）：出现点**分类随位置穿过槽**（`EditorSymbolLocation.kind`），
 * F12 的"N 处"与「被调用 M 处」在**同一份** tally 上读数、差值可解释，
 * 同位多方上报取最具体分类，且旧消费方看到的位置形状零改动。
 *
 * LAU-DUALLEG 车 3（2026-10-31）追加：落点通道 `createReferenceLanding` 与 provider 注册**分家**。
 * 本文件的挂载组因此改判到新形状——宿主腿只服务**没**点名 `references` 的旧桥语言，
 * 而未开文件的点击通道 / 行号夹取 / 台账读数是一枚可被子（装配点）借走的对象：
 * 借来 ⇒ 不再自建第二枚 opener、撤宿主腿也不许带走槽腿还在用的那枚；
 * 没借 ⇒ 自建一枚，行为与分离前逐字相同。读数归属路径改为现算（两侧共用一枚通道之后，
 * 任何"上一次问的是谁"的记忆都会把读数报在隔壁文件上）。
 */

import { functionLookupOf } from '@kojo/plugin-api';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type * as Monaco from 'monaco-editor';
import type { EditorLanguageServiceContribution, EditorSymbolLocation, ErbFunction, ErbIndex, ErbReference } from '@kojo/plugin-api';
import {
  collectReferenceLocations,
  collectReferenceReport,
  createReferenceLanding,
  installReferenceProvider,
  KNOWN_PATHS_LIMIT,
  type ReferenceLanding,
} from '../src/monaco/find-references';
import { livePanes, type PaneCtx } from '../src/ui/editor-pane-registry';
import { incomingCalls, outgoingCalls } from '@kojo/plugin-erb-parser';
import { erbOccurrences, explainReferenceCounts, tallyReferenceOccurrences } from '../src/ui/reference-utils';

// 宿主腿的注册收口 `registerForLanguageServices` 依赖真实语言描述符表；本文件的桩 monaco
// 不提供描述符枚举，且 kojo1 的 `kojo-legacy` 描述符已随退场删除、ERB 又被 excludeNamed 让位，
// 真实收口在桩下注册 0 枚（旧测试靠 kojo-legacy 描述符捕获 provider，已过期）。这里把收口
// 换成"立即用一门未点名 references 的测试桥语言回调 register"，既捕获**真实 provider 闭包**
// 驱动下面全部 provideReferences 行为用例，又把让位口径钉在注册缝的调用形状上。
const registerCalls = vi.hoisted(() => [] as Array<{ kind: unknown; options: unknown }>);
vi.mock('../src/monaco/register-dialects', () => ({
  registerForLanguageServices: vi.fn(
    (monaco: unknown, register: (m: unknown, id: string) => { dispose: () => void }, kind: unknown, options: unknown) => {
      registerCalls.push({ kind, options });
      const sub = register(monaco, 'test-bridge');
      return { dispose: () => sub.dispose() };
    },
  ),
}));

/* ============================== 纯逻辑：合并与去重 ============================== */

const contributionOf = (
  id: string,
  locations: readonly EditorSymbolLocation[],
  boom = false,
): EditorLanguageServiceContribution => ({
  id,
  order: 20,
  provide: (request) => {
    if (request.kind !== 'references') return undefined;
    if (boom) throw new Error(id + ' 炸了');
    return { kind: 'references', locations };
  },
});

describe('collectReferenceLocations', () => {
  it('按槽序合并；同文件同行同列去重', () => {
    const locations = collectReferenceLocations(
      [
        contributionOf('a', [
          { filePath: '/t/A.ERB', line: 1, column: 2 },
          { filePath: '/t/B.ERB', line: 3 },
        ]),
        contributionOf('b', [{ filePath: '/t/A.ERB', line: 1, column: 2 }]),
      ],
      { kind: 'references', path: '/t/A.ERB', text: '', line: 1, column: 1, project: null },
    );
    expect(locations).toEqual([
      { filePath: '/t/A.ERB', line: 1, column: 2 },
      { filePath: '/t/B.ERB', line: 3 },
    ]);
  });

  it('单个贡献方抛错不影响其余（隔离：能力退化可见，不让整条查找消失）', () => {
    const locations = collectReferenceLocations(
      [
        contributionOf('bad', [], true),
        contributionOf('good', [{ filePath: '/t/A.ERB', line: 1 }]),
      ],
      { kind: 'references', path: '/t/A.ERB', text: '', line: 1, column: 1, project: null },
    );
    expect(locations).toEqual([{ filePath: '/t/A.ERB', line: 1 }]);
  });
});

/* ============================== Monaco 绑定腿（桩） ============================== */

interface Stub {
  providers: { languageId: string; provider: Monaco.languages.ReferenceProvider }[];
  monaco: typeof Monaco;
  readonly opener: Monaco.editor.ICodeEditorOpener | undefined;
  /** 本桩收到过的 `registerEditorOpener`（LAU-DUALLEG 车 3 的"只许一枚"判据要能数出来） */
  openers: Array<{ opener: Monaco.editor.ICodeEditorOpener; disposed: () => boolean }>;
}

function stubMonaco(): Stub {
  const providers: Stub['providers'] = [];
  const openers: Stub['openers'] = [];
  let openerRef: Monaco.editor.ICodeEditorOpener | undefined;
  const monaco = {
    languages: {
      registerReferenceProvider: (languageId: string, provider: Monaco.languages.ReferenceProvider) => {
        providers.push({ languageId, provider });
        return { dispose: () => undefined };
      },
    },
    editor: {
      registerEditorOpener: (o: Monaco.editor.ICodeEditorOpener) => {
        openerRef = o;
        let disposed = false;
        openers.push({ opener: o, disposed: () => disposed });
        return { dispose: () => { disposed = true; } };
      },
    },
    Uri: {
      file: (p: string) => ({ fsPath: p, toString: () => `file:///${p.replace(/\\/g, '/')}` }),
    },
  } as unknown as typeof Monaco;
  return { providers, monaco, get opener() { return openerRef; }, openers };
}

function modelOf(path: string, lines: readonly string[]): Monaco.editor.ITextModel {
  return {
    uri: { fsPath: path, toString: () => `file:///${path.replace(/\\/g, '/')}` } as Monaco.Uri,
    getLineCount: () => lines.length,
    getLineContent: (n: number) => lines[n - 1] ?? '',
    // W9：引用腿的夹取经 `clampRevealPosition`（与定义腿同一个函数），它按 Monaco
    // 口径问 `getLineMaxColumn`（行长 + 1，UTF-16 码元）——桩必须给真口径，不许糊
    getLineMaxColumn: (n: number) => (lines[n - 1]?.length ?? 0) + 1,
  } as unknown as Monaco.editor.ITextModel;
}

const AT = (lineNumber: number, column: number): Monaco.Position => ({ lineNumber, column }) as Monaco.Position;

const LOCATIONS: readonly EditorSymbolLocation[] = [
  { filePath: '/t/A.ERB', line: 1, column: 6 },
  { filePath: '/t/B.ERB', line: 4, column: 8 },
];

/**
 * 把一份 model 挂成"某实例正显示的那一面"（归属判据的唯一真源是登记簿 `livePanes`，
 * 落点通道的台账读数归属就现算自它 ⇒ 测读数必须测登记簿，不能测一条私有变量）。
 * `sugar` 非空 = 屏幕上挂着的是那份糖投影（投影不是文件，读数必须钉在主人路径上）。
 */
function mountPane(shown: Monaco.editor.ITextModel, path: string, sugar: Monaco.editor.ITextModel | null): void {
  const pane = {
    paneId: `refs-${path}`,
    filePathRef: { current: path },
    editorRef: { current: { getModel: () => shown } as unknown as Monaco.editor.IStandaloneCodeEditor },
    sugarModelRef: { current: sugar },
    sugarLineMapRef: { current: [] as readonly number[] },
    entriesRef: { current: new Map<string, never>() },
    pendingActionsRef: { current: new Map<string, never>() },
    actionSeqRef: { current: 0 },
    crumbTreeCacheRef: { current: null },
  } as unknown as PaneCtx;
  livePanes.set(pane.paneId, pane);
}

beforeEach(() => {
  registerCalls.length = 0;
});

afterEach(() => {
  livePanes.clear();
});

describe('installReferenceProvider', () => {
  it('宿主腿经注册收口让位：第三参 undefined、options.excludeNamed=references（ERB 点名 ⇒ 不挂宿主腿）', () => {
    const stub = stubMonaco();
    installReferenceProvider(stub.monaco, { resolve: () => [], navigate: () => undefined });
    // kojo1 的 `kojo-legacy` 描述符已随退场删除；宿主腿现在只经收口注册给"没点名 references"
    // 的旧桥语言。让位口径钉在注册缝的调用形状上（第三参必须 undefined、options.excludeNamed
    // 必须是 'references'），而不是某个已删语言 id；桩模拟一门未点名旧桥语言被挂上以驱动行为用例。
    const call = registerCalls[registerCalls.length - 1]!;
    expect(call.kind).toBeUndefined();
    expect(call.options).toEqual({ excludeNamed: 'references' });
    expect(stub.providers).toHaveLength(1);
    expect(stub.providers[0]!.languageId).toBe('test-bridge');
  });

  it('已打开文件用真 model 的 uri；未打开文件发 file URI 且不进 opener 反查表', () => {
    const stub = stubMonaco();
    const openB = modelOf('/t/B.ERB', ['x', 'y', 'z']);
    installReferenceProvider(stub.monaco, {
      resolve: () => LOCATIONS,
      navigate: () => undefined,
      openModelFor: (p) => (p === '/t/B.ERB' ? openB : undefined),
    });
    const provider = stub.providers[0]!.provider;
    const out = provider.provideReferences!(modelOf('/t/A.ERB', ['CALL ALPHA']), AT(1, 6), {} as Monaco.languages.ReferenceContext, {} as Monaco.CancellationToken) as Monaco.languages.Location[];
    expect(out).toHaveLength(2);
    expect(out[0]!.uri.toString()).toBe('file:////t/A.ERB'); // 未打开 → file URI（Peek 物化逐条 catch，树项保留）
    expect(out[1]!.uri.toString()).toBe('file:////t/B.ERB');
  });

  it('未打开文件的引用点击 → opener 反查路径 → navigate（跨文件跳转可达）', () => {
    const stub = stubMonaco();
    const navigated: EditorSymbolLocation[] = [];
    installReferenceProvider(stub.monaco, {
      resolve: () => LOCATIONS,
      navigate: (l) => navigated.push(l),
      openModelFor: () => undefined,
    });
    const provider = stub.providers[0]!.provider;
    provider.provideReferences!(modelOf('/t/A.ERB', ['CALL ALPHA']), AT(1, 6), {} as Monaco.languages.ReferenceContext, {} as Monaco.CancellationToken);
    const landed = stub.opener!.openCodeEditor(
      modelOf('/t/A.ERB', ['CALL ALPHA']) as unknown as Monaco.editor.ICodeEditor,
      { toString: () => 'file:////t/B.ERB' } as Monaco.Uri,
      { lineNumber: 4, column: 8 },
    );
    expect(landed).toBe(true);
    expect(navigated).toEqual([{ filePath: '/t/B.ERB', line: 4, column: 8 }]);
  });

  it('不是本 provider 发过的 URI → opener 返回 false（不抢别人的请求）', () => {
    const stub = stubMonaco();
    installReferenceProvider(stub.monaco, { resolve: () => [], navigate: () => undefined });
    const landed = stub.opener!.openCodeEditor(
      modelOf('/t/A.ERB', ['x']) as unknown as Monaco.editor.ICodeEditor,
      { toString: () => 'file:////other.ERB' } as Monaco.Uri,
      { lineNumber: 1, column: 1 },
    );
    expect(landed).toBe(false);
  });

  it('resolve 抛错 ⇒ undefined（不让 Shift+F12 崩编辑器）', () => {
    const stub = stubMonaco();
    installReferenceProvider(stub.monaco, {
      resolve: () => {
        throw new Error('宿主炸了');
      },
      navigate: () => undefined,
    });
    const provider = stub.providers[0]!.provider;
    const out = provider.provideReferences!(modelOf('/t/A.ERB', ['x']), AT(1, 1), {} as Monaco.languages.ReferenceContext, {} as Monaco.CancellationToken);
    expect(out).toBeUndefined();
  });

  it('opener 反查表有 LRU 上限：整会话只增不减 = 无界表 + 换项目后的陈旧路由', () => {
    const stub = stubMonaco();
    const navigated: EditorSymbolLocation[] = [];
    installReferenceProvider(stub.monaco, {
      resolve: () => Array.from({ length: KNOWN_PATHS_LIMIT + 10 }, (_, i) => ({
        filePath: `/t/f${String(i).padStart(4, '0')}.ERB`,
        line: 1,
      })),
      navigate: (l) => navigated.push(l),
      openModelFor: () => undefined, // 全部未打开 ⇒ 全部进反查表
    });
    const provider = stub.providers[0]!.provider;
    const locations = provider.provideReferences!(
      modelOf('/t/A.ERB', ['CALL ALPHA']),
      AT(1, 6),
      {} as Monaco.languages.ReferenceContext,
      {} as Monaco.CancellationToken,
    ) as Monaco.languages.Location[];
    expect(locations).toHaveLength(KNOWN_PATHS_LIMIT + 10);
    const editor = modelOf('/t/A.ERB', ['x']) as unknown as Monaco.editor.ICodeEditor;
    const at = { lineNumber: 1, column: 1 };
    // 最旧的 10 条被淘汰：点击不再被接到（可能属于已切换走的）旧项目的落点
    expect(stub.opener!.openCodeEditor(editor, locations[0]!.uri, at)).toBe(false);
    // 队尾的仍在表里：正常路由
    const last = locations[locations.length - 1]!;
    expect(stub.opener!.openCodeEditor(editor, last.uri, at)).toBe(true);
    expect(navigated).toEqual([{ filePath: `/t/f${String(KNOWN_PATHS_LIMIT + 9).padStart(4, '0')}.ERB`, line: 1, column: 1 }]);
  });
});

/* ============================== LAU-DUALLEG 车 3：判据让位、通道留宿主 ============================== */

/**
 * 「引用判据」（哪些位置算这个符号的引用）已整块在插件里，这一组钉的是**另一侧**：
 * 落点（未开文件怎么点开、行号夹取、台账读数）是一枚独立的宿主对象，
 * 宿主腿与共享槽腿**共用同一枚**——让位之后功能一格不丢，靠的就是这一枚。
 * 反面（为什么只许一枚 opener）：`registerEditorOpener` 是全局单表、先应答的先接，
 * 两枚通道 = 两张 `uri → 路径` 反查表，点击落到没人登记过的那一张上就是"按了没反应"。
 */
describe('落点通道 createReferenceLanding（宿主腿让位后仍然活着的那一半）', () => {
  /** 装配点形状：一枚通道 + 一枚只服务未点名语言的宿主腿 provider */
  function assemble(): {
    stub: Stub;
    landing: ReferenceLanding;
    navigated: EditorSymbolLocation[];
    hostProvider: Monaco.languages.ReferenceProvider;
  } {
    const stub = stubMonaco();
    const navigated: EditorSymbolLocation[] = [];
    const landing = createReferenceLanding(stub.monaco, {
      navigate: (location) => navigated.push(location),
      openModelFor: () => undefined,
    });
    // 落点三格全交通道（类型上不许宿主腿再带一份 `navigate`/`openModelFor`——那是第二枚 opener）
    installReferenceProvider(stub.monaco, {
      resolve: () => LOCATIONS,
      landing,
    });
    const hostProvider = stub.providers[0]!.provider;
    return { stub, landing, navigated, hostProvider };
  }

  it('交来共用通道 ⇒ 全进程只注册一枚 opener（本安装器不再自建第二枚）', () => {
    const { stub } = assemble();
    expect(stub.openers).toHaveLength(1);
  });

  it('不给通道才自建一枚（单测与没有装配点的宿主那条路，与分离前逐字相同）', () => {
    const stub = stubMonaco();
    installReferenceProvider(stub.monaco, { resolve: () => [], navigate: () => undefined });
    expect(stub.openers).toHaveLength(1);
  });

  it('撤宿主腿不许带走借来的通道（槽腿还在用它）；通道自己撤才撤 opener', () => {
    const { stub, landing } = assemble();
    installReferenceProvider(stub.monaco, { resolve: () => [], landing }).dispose();
    expect(stub.openers[0]!.disposed()).toBe(false);
    landing.dispose();
    expect(stub.openers[0]!.disposed()).toBe(true);
  });

  it('自建那条路：dispose 连自己的通道一起撤（不留一枚没人撤的 opener）', () => {
    const stub = stubMonaco();
    const sub = installReferenceProvider(stub.monaco, { resolve: () => [], navigate: () => undefined });
    expect(stub.openers).toHaveLength(1);
    sub.dispose();
    expect(stub.openers[0]!.disposed()).toBe(true);
  });

  it('未打开文件那条腿走共用通道：宿主腿问出的 URI 由**同一枚** opener 接回 navigate', () => {
    const { stub, hostProvider, navigated } = assemble();
    const out = hostProvider.provideReferences!(
      modelOf('/t/A.ERB', ['CALL ALPHA']),
      AT(1, 6),
      {} as Monaco.languages.ReferenceContext,
      {} as Monaco.CancellationToken,
    ) as Monaco.languages.Location[];
    expect(out).toHaveLength(LOCATIONS.length);
    const closed = out[1]!; // `/t/B.ERB` 没开 ⇒ file URI + 反查表
    expect(closed.uri.toString()).toBe('file:////t/B.ERB');
    expect(stub.openers[0]!.opener.openCodeEditor(
      modelOf('/t/A.ERB', ['x']) as unknown as Monaco.editor.ICodeEditor,
      closed.uri,
      { lineNumber: 4, column: 8 },
    )).toBe(true);
    expect(navigated).toEqual([{ filePath: '/t/B.ERB', line: 4, column: 8 }]);
  });

  it('槽腿那一趟也翻同一枚通道：两侧发过的未开文件 URI 在同一张反查表里', () => {
    const stub = stubMonaco();
    const navigated: EditorSymbolLocation[] = [];
    const landing = createReferenceLanding(stub.monaco, {
      navigate: (location) => navigated.push(location),
      openModelFor: () => undefined,
    });
    // 槽腿的注入面形状（生产装配点把它接到 `SlotServiceHost.landReferences`）
    const fromSlotLeg = landing.land(modelOf('/t/A.ERB', ['CALL ALPHA']), [
      { filePath: '/t/C.ERB', line: 7, column: 3 },
    ]);
    // 宿主腿再问一次另一份未开文件（落点与点击通道都还是同一枚 `landing`）
    installReferenceProvider(stub.monaco, {
      resolve: () => [{ filePath: '/t/D.ERB', line: 9, column: 4 }],
      landing,
    });
    const fromHostLeg = stub.providers[0]!.provider.provideReferences!(
      modelOf('/t/A.ERB', ['CALL ALPHA']),
      AT(1, 6),
      {} as Monaco.languages.ReferenceContext,
      {} as Monaco.CancellationToken,
    ) as Monaco.languages.Location[];
    expect(stub.openers).toHaveLength(1);
    const editor = modelOf('/t/A.ERB', ['x']) as unknown as Monaco.editor.ICodeEditor;
    expect(stub.openers[0]!.opener.openCodeEditor(editor, fromSlotLeg[0]!.uri, { lineNumber: 7, column: 3 })).toBe(true);
    expect(stub.openers[0]!.opener.openCodeEditor(editor, fromHostLeg[0]!.uri, { lineNumber: 9, column: 4 })).toBe(true);
    expect(navigated).toEqual([
      { filePath: '/t/C.ERB', line: 7, column: 3 },
      { filePath: '/t/D.ERB', line: 9, column: 4 },
    ]);
  });

  it('台账读数的归属路径**现算**（两侧共用一枚通道后，"上一次问的是谁"必报错文件）', () => {
    const stub = stubMonaco();
    const seen: Array<[string, number]> = [];
    const landing = createReferenceLanding(stub.monaco, {
      navigate: () => undefined,
      openModelFor: () => undefined,
      onTally: (tally, _explanation, path) => seen.push([path, tally.f12Count]),
    });
    // ① 原文面：读数钉在归属实例的存档路径上
    const archive = modelOf('/t/A.ERB', ['CALL ALPHA']);
    mountPane(archive, '/t/A.ERB', null);
    landing.land(archive, [{ filePath: '/t/B.ERB', line: 4, column: 8 }]);
    expect(seen).toEqual([['/t/A.ERB', 1]]);
    // ② 投影面：投影不是文件，读数仍钉在**主人**那份存档路径上
    const preview = modelOf('/t/sugar.erb', ['声明数组 好感度']);
    mountPane(preview, '/t/A.ERB', preview);
    seen.length = 0;
    landing.land(preview, [{ filePath: '/t/B.ERB', line: 4, column: 8 }]);
    expect(seen).toEqual([['/t/A.ERB', 1]]);
    // ③ 登记簿里没有这一面（游离 model / 单测桩）⇒ 空串，**不许**留着上一趟的路径
    seen.length = 0;
    landing.land(modelOf('/t/orphan.ERB', ['x']), [{ filePath: '/t/B.ERB', line: 4, column: 8 }]);
    expect(seen).toEqual([['', 1]]);
  });
});

/* ============================== W8：分类随位置穿槽，计数与列表同源 ============================== */

/** 带分类的贡献方（真源是 `erb-parser/references.ts` 的 `erbReferenceLocationsAt`） */
const kindedContribution = (
  id: string,
  locations: readonly EditorSymbolLocation[],
): EditorLanguageServiceContribution => ({
  id,
  order: 20,
  provide: (request) => (request.kind === 'references' ? { kind: 'references', locations } : undefined),
});

const REQ = { kind: 'references', path: '/t/A.ERB', text: '', line: 1, column: 6, project: null } as const;

describe('collectReferenceReport（计数与列表同源）', () => {
  it('F12 的 N 与「被调用」的 M 出自同一份 tally，差值一句话可解释', () => {
    const report = collectReferenceReport(
      [
        kindedContribution('erb-references', [
          { filePath: '/t/A.ERB', line: 1, column: 2, kind: 'definition' },
          { filePath: '/t/B.ERB', line: 4, column: 8, kind: 'call' },
          { filePath: '/t/B.ERB', line: 9, column: 5, kind: 'call' },
          { filePath: '/t/C.ERB', line: 2, column: 7, kind: 'mention' },
        ]),
      ],
      { ...REQ },
    );
    expect(report.locations).toHaveLength(4);
    expect(report.tally.f12Count).toBe(4);
    expect(report.tally.callSiteCount).toBe(2);
    expect(report.tally.gap).toBe(2); // = 定义 1 + 提及 1，不是"丢了 2 处"
    expect(report.explanation).toContain('共 4 处出现');
    expect(report.explanation).toContain('少 2 处');
    expect(report.answeredBy).toEqual(['erb-references']);
  });

  it('同位多方上报：分类取最具体的一侧，位置形状不变（旧消费方零改动）', () => {
    const report = collectReferenceReport(
      [
        kindedContribution('a', [{ filePath: '/t/A.ERB', line: 7, column: 3 }]),
        kindedContribution('b', [{ filePath: '/t/A.ERB', line: 7, column: 3, kind: 'call' }]),
      ],
      { ...REQ },
    );
    expect(report.locations).toEqual([{ filePath: '/t/A.ERB', line: 7, column: 3, kind: 'call' }]);
    expect(report.tally.total).toBe(1);
    expect(report.tally.callSiteCount).toBe(1);
  });

  it('供方没给分类 ⇒ unclassified（不猜成 call，面板读数不虚高）', () => {
    const report = collectReferenceReport(
      [kindedContribution('sugar', [{ filePath: '/t/A.kojo', line: 3, column: 4 }])],
      { ...REQ },
    );
    expect(report.tally.unclassified).toBe(1);
    expect(report.tally.callSiteCount).toBe(0);
    expect(report.tally.kojoCount).toBe(1);
  });

  it('collectReferenceLocations 仍是同一份读数的位置投影（两条腿不可能分叉）', () => {
    const contributions = [
      kindedContribution('a', [
        { filePath: '/t/A.ERB', line: 1, column: 2, kind: 'definition' },
        { filePath: '/t/B.ERB', line: 4, column: 8, kind: 'call' },
      ]),
    ];
    const locations = collectReferenceLocations(contributions, { ...REQ });
    expect(locations).toEqual(collectReferenceReport(contributions, { ...REQ }).locations);
  });

  it('没有任何贡献方应答 ⇒ answeredBy 空（"没人答"与"答了但无引用"分得开）', () => {
    const report = collectReferenceReport([{ id: 'na', order: 20, provide: () => undefined }], { ...REQ });
    expect(report.answeredBy).toEqual([]);
    expect(report.tally.total).toBe(0);
  });
});

describe('installReferenceProvider 的读数出口（onTally）', () => {
  it('列表与读数一次算出：宿主拿到的是同一份 tally 与解释', () => {
    const stub = stubMonaco();
    const seen: Array<[number, number]> = [];
    installReferenceProvider(stub.monaco, {
      resolve: () => [
        { filePath: '/t/A.ERB', line: 1, column: 2, kind: 'definition' },
        { filePath: '/t/B.ERB', line: 4, column: 8, kind: 'call' },
      ],
      navigate: () => undefined,
      onTally: (tally) => seen.push([tally.f12Count, tally.callSiteCount]),
    });
    const provider = stub.providers[0]!.provider;
    const out = provider.provideReferences!(
      modelOf('/t/A.ERB', ['x']),
      AT(1, 1),
      {} as Monaco.languages.ReferenceContext,
      {} as Monaco.CancellationToken,
    ) as Monaco.languages.Location[];
    expect(out).toHaveLength(2);
    expect(seen).toEqual([[2, 1]]); // 与列表同一次计算，不是第二份计数
  });

  it('onTally 抛错不影响列表交付（读数是附加面，不是主链路）', () => {
    const stub = stubMonaco();
    installReferenceProvider(stub.monaco, {
      resolve: () => LOCATIONS,
      navigate: () => undefined,
      onTally: () => {
        throw new Error('面板炸了');
      },
    });
    const provider = stub.providers[0]!.provider;
    const out = provider.provideReferences!(
      modelOf('/t/A.ERB', ['x']),
      AT(1, 1),
      {} as Monaco.languages.ReferenceContext,
      {} as Monaco.CancellationToken,
    );
    expect(out).toHaveLength(LOCATIONS.length);
  });
});

/* ============================== 判据②：出现点口径只剩一份（F12 读数 vs 调用层级读数对拍） ============================== */

/**
 * 「这个名字出现在哪」的计数**必须**是一个数据结构的两枚投影：
 * F12/Peek 走 `collectReferenceReport` 的台账，调用层级面板走 `@kojo/plugin-erb-parser`
 * 的入边/出边集——两者读的必须是同一份 `ErbReference.kind`（判据真源在
 * `erb-parser/references.ts`），数字必须相等，差值必须叫得出名字。
 * 这条对拍钉的就是"面板各数一遍"永远回不来。
 */
describe('F12 台账读数与调用层级读数同源对拍', () => {
  const A = '/t/A.ERB';
  const B = '/t/B.ERB';
  const REFS: ErbReference[] = [
    { filePath: A, line: 1, column: 2, endColumn: 5, kind: 'definition' },
    { filePath: A, line: 30, column: 6, endColumn: 9, kind: 'call' },
    { filePath: B, line: 5, column: 1, endColumn: 4, kind: 'call' },
    { filePath: B, line: 9, column: 5, endColumn: 8, kind: 'mention' },
  ];
  const CALLER = { normalizedName: 'CALLER_X', name: 'CALLER_X', filePath: A, startLine: 20, endLine: 60 } as unknown as ErbFunction;
  const index = {
    byName: functionLookupOf(new Map([['FOO', [CALLER]]])),
    files: new Map<string, unknown>(),
    references: { bySymbol: new Map([['FOO', REFS]]) },
  } as unknown as ErbIndex;

  it('面板的「被调用 N 处」= tally 的非定义位投影（不是第三次计数）', () => {
    const tally = tallyReferenceOccurrences(erbOccurrences(REFS));
    const incoming = incomingCalls(index, () => CALLER, 'FOO');
    const panelCount = incoming.reduce((n, g) => n + g.sites.length, 0);
    expect(panelCount).toBe(tally.nonDefinitionCount); // 3 = 定义以外的一切出现点
    expect(tally.nonDefinitionCount).toBe(3);
    expect(tally.callSiteCount).toBe(2); // 其中 CALL 直系族
    expect(tally.f12Count).toBe(4); // F12 看到的总数
    // 差值一句话必须把这三个数都点名，作者不必自己减
    const text = explainReferenceCounts(tally);
    expect(text).toContain('非定义位 3 处');
    expect(text).toContain('CALL 直系族 2 处');
    expect(text).toContain('少 2 处');
  });

  it('出边只数 CALL 直系族（与 callSiteCount 同一判据，不另起一份正则）', () => {
    const tally = tallyReferenceOccurrences(erbOccurrences(REFS));
    const outgoing = outgoingCalls(index, { filePath: A, startLine: 1, endLine: 40 });
    const sites = outgoing.reduce((n, g) => n + g.sites.length, 0);
    expect(sites).toBe(1); // A 文件区间内的 CALL 槽只有一处（B 的两处不归本函数）
    // 契约的调用点（`EditorCallHierarchySite`）不带 `kind`：出边已由供方按 `call` 过滤
    // （判据在 `@kojo/plugin-erb-parser` 的 `outgoingCalls`），宿主再证一遍就是第二份分类。
    // 这里改钉**可读事实**：交回的点位就是那条 CALL 槽本身。
    const positions = outgoing.flatMap((g) => g.sites.map((s) => `${s.filePath}:${s.line}:${s.column}`));
    expect(positions).toEqual([`${A}:30:6`]);
    expect(tally.callSiteCount).toBe(2); // 直系族全集（跨文件）
  });
});
