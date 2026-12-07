/**
 * 语言档（起手写法）的共享层判据（NEW-ERB 2026-10-20；P0-5 2026-11-02；kojo1 退场 2026-12-05）。
 *
 * 两件事分开守：
 * ① **行为面**——默认档 = 原生，Kojo 2.0 显式可选且保留拦路警示；草稿里的键
 *    "没声明就不出现"、落点预览那句随档位现算；
 * ② **边界本身**——扩展名不许在任何向导/供数文件里手抄（手法照
 *    `app/tests/kojo-extension-single-source.test.ts`：连注释行一起查、按行 + 处数钉死）。
 *
 * kojo1 退场后糖档（`sugar` / `.kojo1`）整体消失：档位只剩 native / kojo2，
 * 原先钉糖档的那几条测试随语言一起删除，不再保留"改动前后都能过"的空判据。
 */
import { readFileSync } from 'node:fs';
import * as path from 'node:path';
import { describe, expect, it } from 'vitest';
import { ERB_BODY_EXTENSIONS, KOJO_SOURCE_EXTENSION } from '@kojo/plugin-api';
import {
  DEFAULT_KOJO_LANG_DOC,
  KOJO_LANG_DOC_CHOICES,
  KOJO_LANG_DOC_VALUES,
  composeScaffoldDraft,
  kojo2SwitchChoices,
  kojo2TierWarning,
  kojoLangDocChoice,
  kojoLangDocExtension,
  kojoLangDocPreviewParenthesis,
  normalizeKojoLangDoc,
  readScaffoldLangDocs,
  scaffoldPreviewLine,
  withKojoLangDocs,
} from '../src/index';

const ROOT = path.resolve(import.meta.dirname, '..', '..', '..');
const read = (rel: string): string[] => readFileSync(path.join(ROOT, rel), 'utf8').split(/\r?\n/);

const form = {
  workName: '取证作品',
  authorName: '取证作者',
  version: '1.0',
  charaNo: 63,
  charaName: '影狼',
  license: 'none' as const,
  extra: { scriptNo: 3 },
};

const NATIVE_EXT = ERB_BODY_EXTENSIONS[0]!.toUpperCase();

describe('① 档位与扩展名：只由契约单源派生', () => {
  it('两档、默认原生、取值清单顺序与默认一致（Kojo 2.0 显式可选）', () => {
    expect(KOJO_LANG_DOC_VALUES).toEqual(['native', 'kojo2']);
    expect(DEFAULT_KOJO_LANG_DOC).toBe('native');
    expect(KOJO_LANG_DOC_CHOICES.map((c) => c.value)).toEqual([...KOJO_LANG_DOC_VALUES]);
    expect(KOJO_LANG_DOC_CHOICES[0]!.value).toBe(DEFAULT_KOJO_LANG_DOC);
    expect(kojoLangDocChoice('native').label).toContain('默认');
    expect(kojoLangDocChoice('kojo2').label).toContain('可选');
  });

  it('扩展名取自契约清单（2.0 = 主场单源；原生 = 正文方言第一项的大写形态）', () => {
    expect(kojoLangDocExtension('kojo2')).toBe(KOJO_SOURCE_EXTENSION);
    expect(kojoLangDocExtension('native')).toBe(NATIVE_EXT);
    // 大小写形态是现算派生物，不是第二处清单（与 erbMonacoExtensions 同一口径）
    expect(kojoLangDocExtension('native')).toBe(kojoLangDocExtension('native').toUpperCase());
  });

  it('文案里出现的扩展名 == 单源派生物（作者看到的与盘上落的一致）', () => {
    for (const c of KOJO_LANG_DOC_CHOICES) {
      expect(c.label).toContain(kojoLangDocExtension(c.value));
      expect(c.hint.length).toBeGreaterThan(20);
    }
    expect(kojoLangDocChoice('native').label).toContain(NATIVE_EXT);
    expect(kojoLangDocChoice('kojo2').hint).toContain(kojoLangDocExtension('kojo2'));
  });

  it('原生档如实说自己这一档不经转译', () => {
    expect(kojoLangDocChoice('native').hint).toMatch(/不经转译|原样带走/);
  });

  it('取值不认识一律回落缺省档（不猜、不静默造新档）', () => {
    expect(normalizeKojoLangDoc(undefined)).toBe(DEFAULT_KOJO_LANG_DOC);
    expect(normalizeKojoLangDoc(null)).toBe(DEFAULT_KOJO_LANG_DOC);
    expect(normalizeKojoLangDoc('sao' as never)).toBe(DEFAULT_KOJO_LANG_DOC);
    expect(normalizeKojoLangDoc('sugar' as never)).toBe(DEFAULT_KOJO_LANG_DOC); // 已删除的档位也归缺省
    expect(kojoLangDocChoice('bogus' as never).value).toBe(DEFAULT_KOJO_LANG_DOC);
    expect(kojoLangDocPreviewParenthesis(undefined)).toBe(kojoLangDocPreviewParenthesis('native'));
  });
});

describe('② 声明通道：没有声明就没有这一格', () => {
  const two = KOJO_LANG_DOC_CHOICES;

  it('withKojoLangDocs 随供数函数带出声明，函数本身照旧可调用', () => {
    const calls: string[] = [];
    const fn = withKojoLangDocs((draft) => {
      calls.push(draft.langDoc ?? '<无键>');
      return { dirName: 'd', files: {} };
    });
    expect(fn.langDocs).toBe(two);
    expect(readScaffoldLangDocs(fn)).toEqual(two);
    expect(readScaffoldLangDocs(fn)).toBe(fn.langDocs);
  });

  it('readScaffoldLangDocs 的容错归空（认不出 ⇒ 控件不出现，绝不渲半个假下拉）', () => {
    expect(readScaffoldLangDocs(undefined)).toEqual([]);
    expect(readScaffoldLangDocs(null)).toEqual([]);
    expect(readScaffoldLangDocs(() => ({ dirName: 'd', files: {} }))).toEqual([]);
    expect(readScaffoldLangDocs({ langDocs: '糖 / 原生' })).toEqual([]);
    expect(readScaffoldLangDocs({ langDocs: [two[0]] })).toEqual([]); // 只有一档 = 没有选择可言
    expect(readScaffoldLangDocs({ langDocs: [{ value: 'turbo', label: 'X', hint: 'Y' }, two[1]] })).toEqual([]);
    expect(readScaffoldLangDocs({ langDocs: [{ value: 'native', label: '', hint: 'Y' }, two[0]] })).toEqual([]);
  });

  it('草稿里的键：声明了才带 langDoc；没声明 ⇒ 连这个键都不出现', () => {
    const declared = composeScaffoldDraft(form, two, DEFAULT_KOJO_LANG_DOC);
    expect(declared.langDoc).toBe(DEFAULT_KOJO_LANG_DOC);
    const bare = composeScaffoldDraft(form, [], DEFAULT_KOJO_LANG_DOC);
    expect('langDoc' in bare).toBe(false);
  });
});

describe('③ 落点预览那句：随档位现算（缺省 = 原生）', () => {
  const NATIVE_PAREN = `（${NATIVE_EXT}，只写原生语法、不经转译）`;
  const KOJO2_PAREN = `（${kojoLangDocExtension('kojo2')}，Kojo 2.0 写法，带一份能解析的起手正文）`;

  it('缺省 = 原生档那句；完整模板才额外列出 README / 核心面 / LICENSE', () => {
    const args = { fileCount: 9, coreFaceCount: 8, licenseProduces: true, previewNote: '不含四件套，也不含活函数' };
    expect(scaffoldPreviewLine(args)).toBe(
      `将生成 9 个文件：1 个起手文件${NATIVE_PAREN} + LICENSE；不含四件套，也不含活函数`,
    );
    expect(scaffoldPreviewLine({
      ...args,
      langDoc: 'kojo2',
      includeReadme: true,
      includeCoreFaces: true,
    })).toBe(
      `将生成 9 个文件：中文 README + 8 个核心面空壳${KOJO2_PAREN} + LICENSE；不含四件套，也不含活函数`,
    );
  });

  it('无 LICENSE / 无补充说明那两段拼接形态照旧', () => {
    expect(scaffoldPreviewLine({ fileCount: 1, coreFaceCount: 8, licenseProduces: false })).toBe(
      `将生成 1 个文件：1 个起手文件${NATIVE_PAREN}`,
    );
  });

  it('原生档：括注由单源插入，且不出现 2.0 扩展名', () => {
    const line = scaffoldPreviewLine({ fileCount: 9, coreFaceCount: 8, licenseProduces: false, langDoc: 'native' });
    expect(line).toContain(NATIVE_PAREN);
    expect(line).not.toContain(KOJO_SOURCE_EXTENSION);
    expect(kojoLangDocPreviewParenthesis('native')).toBe(NATIVE_PAREN);
    expect(kojoLangDocPreviewParenthesis('kojo2')).toBe(KOJO2_PAREN);
  });
});

describe('④ 单源守卫：向导与档位文件里一个扩展名字面量都不许出现', () => {
  /** 引号或反引号包住的扩展名，**以及散文里裸写的**（连注释一起查，同 app 侧手法） */
  const EXT_TOKEN = /\.(kojo|ERB|erb|erm|erh)\b/;

  const SCOPED: ReadonlyArray<{ readonly rel: string; readonly count: number }> = [
    { rel: 'packages/kojo-project-kit/src/lang-doc.ts', count: 0 },
    { rel: 'packages/kojo-project-kit/src/new-project-wizard.ts', count: 0 },
    { rel: 'packages/plugins/eratw-adapter/src/new-project-wizard.ts', count: 0 },
    { rel: 'packages/kojo-project-kit/src/deploy-wizard.ts', count: 0 },
  ];

  it('四处文件的扩展名 token 命中数钉死为 0（多一处即红）', () => {
    for (const s of SCOPED) {
      const hits = read(s.rel)
        .map((line, i) => ({ at: `${s.rel}:${i + 1}`, line }))
        .filter(({ line }) => EXT_TOKEN.test(line))
        .map(({ at, line }) => `${at} ${line.trim().slice(0, 100)}`);
      expect(hits, `${s.rel} 的扩展名手抄处数（要求 ${s.count}）`).toHaveLength(s.count);
    }
  });

  it('档位文件里的扩展名只有"取契约常量"这一种写法（不许退回字面量）', () => {
    const lang = read('packages/kojo-project-kit/src/lang-doc.ts').join('\n');
    expect(lang).toMatch(/export const DEFAULT_KOJO_LANG_DOC: KojoLangDoc = 'native';/);
    expect(lang).toMatch(/if \(doc === 'kojo2'\) return KOJO_SOURCE_EXTENSION;/);
    expect(lang).toMatch(/const body = ERB_BODY_EXTENSIONS\[0\];/);
    expect(lang).toMatch(/return body\.toUpperCase\(\);/);
    expect(lang).not.toContain('KOJO_LEGACY_SOURCE_EXTENSION');
    const apiImport = lang.slice(lang.indexOf('import {'), lang.indexOf("} from '@kojo/plugin-api';"));
    expect(apiImport).toContain('KOJO_SOURCE_EXTENSION');
    expect(apiImport).toContain('ERB_BODY_EXTENSIONS');
  });

  it('adapter 侧那枚扩展名常量也指回契约（FACE_STUB_EXT 不再是自家的字符串字面量）', () => {
    const sc = read('packages/plugins/eratw-adapter/src/scaffold.ts');
    const line = sc.find((l) => /^export const FACE_STUB_EXT = /.test(l));
    expect(line, 'FACE_STUB_EXT 的定义行').toBeDefined();
    expect(line).not.toMatch(/['"`]\.kojo['"`]/);
    expect(sc.join('\n')).toMatch(
      /import \{[\s\S]*?kojoLangDocExtension[\s\S]*?type KojoLangDoc[\s\S]*?\} from '@kojo\/kojo-project-kit';/,
    );
  });

  it('反向对照：判据确实住在契约层（不是"哪里都不许有"）', () => {
    const ext = read('packages/plugin-api/src/kojo-ext.ts').join('\n');
    expect(ext).toMatch(/export const KOJO_SOURCE_EXTENSION = '\.kojo'/);
    const erb = read('packages/plugin-api/src/erb-ext.ts').join('\n');
    expect(erb).toContain("'.erb'");
  });
});

/* ---------------- ⑤ 2.0 档的拦路警示（KW-1 发布诚实闸，2026-11-02） ---------------- */

describe('⑤ 2.0 档拦路警示：说清后果，并给出一键切换的去处', () => {
  it('2.0 档 ⇒ 警示到位：不会被转译 / 不报错也读不到 / 出路点名原生档', () => {
    const warn = kojo2TierWarning('kojo2');
    expect(warn).not.toBeNull();
    const text = warn!;
    expect(text).toContain('不会被转译');
    expect(text).toContain('导出与部署');
    expect(text).toContain('不报错');
    expect(text).toContain('读不到');
    expect(text).toContain(kojoLangDocChoice('native').label);
    // 屏上的扩展名 == 盘上会落的那一枚（现算自契约，不是第二处手抄）
    expect(text).toContain(kojoLangDocExtension('kojo2'));
    // 去黑话：不许把 fail-closed / 制品计划 / untranspiled 这类开发者词甩给作者
    expect(text).not.toMatch(/fail-closed|untranspiled|制品计划|DSL/i);
  });

  it('原生档 ⇒ null（这条腿今天真能进游戏，不制造噪音）', () => {
    expect(kojo2TierWarning('native')).toBeNull();
    expect(kojo2TierWarning('sugar' as never)).toBeNull();
  });

  it('认不出的取值回落缺省档 = 原生 ⇒ 不误报 2.0 风险', () => {
    expect(kojo2TierWarning(undefined)).toBeNull();
    expect(kojo2TierWarning('bogus' as never)).toBe(kojo2TierWarning(DEFAULT_KOJO_LANG_DOC));
  });

  it('同一件事只说一处：档位说明行不再重复那句（灰字说明 + 拦路警示 ≠ 两份文案）', () => {
    expect(kojoLangDocChoice('kojo2').hint).not.toMatch(/还没接到|不会被转译|读不到/);
  });

  it('一键切换只列**本游戏真声明了的**档，且不含当前档本身', () => {
    const two = KOJO_LANG_DOC_CHOICES;
    expect(kojo2SwitchChoices(two, 'kojo2').map((c) => c.value)).toEqual(['native']);
    expect(kojo2SwitchChoices(two, 'native')).toEqual([]);
    expect(kojo2SwitchChoices([], 'kojo2')).toEqual([]);
  });
});
