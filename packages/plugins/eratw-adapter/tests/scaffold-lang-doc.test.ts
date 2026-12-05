/**
 * 脚手架的**语言档**回归（kojo1 退场后的两档版）。
 *
 * 原先这里钉三档（原生 / 2.0 / 糖），并用 `tests/fixtures/default-sugar/` 的逐字节金样
 * 把糖档钉死。2026-12-05 kojo1 整体删除后，糖档连同它的金样、它的"糖记号判据"
 * （借 `kojo-sugar` 的真实词表）一起消失。现在钉四件事：
 *
 * ① 扩展名只有一个真源：`FACE_STUB_EXT` / `scaffoldStubExt` 都从契约层的
 *    `KOJO_SOURCE_EXTENSION` 派生，本包不抄第二份；
 * ② 不传语言时脚手架缺省 Kojo 2.0（向导缺省档是原生，两者口径不同）；
 * ③ 原生档每面一枚 `.ERB`，正文全是注释（起手骨架不生成活函数）；
 * ④ 两档进制品计划都是**零编译**的字节原样携带。
 */

import { describe, expect, it } from 'vitest';
import { ERB_BODY_EXTENSIONS, KOJO_SOURCE_EXTENSION } from '@kojo/plugin-api';
import { DEFAULT_KOJO_LANG_DOC, kojoLangDocExtension, readScaffoldLangDocs } from '@kojo/kojo-project-kit';
import { planArtifacts } from '../../../kojo-project-kit/src/artifact';
import { ERATW_SCAFFOLD_DEPS } from '../src/new-project-wizard';
import {
  CORE_FACES,
  FACE_STUB_EXT,
  scaffoldKojoProject,
  scaffoldStubExt,
  type KojoScaffoldOptions,
} from '../src/scaffold';

const BASE: Omit<KojoScaffoldOptions, 'langDoc'> = {
  workName: '取证作品',
  authorName: '取证作者',
  version: '1.0',
  charaNo: 63,
  charaName: '影狼',
  scriptNo: 3,
  license: 'none' as const,
};

const NATIVE_EXT = ERB_BODY_EXTENSIONS[0]!.toUpperCase();

const bytesOf = (text: string): Uint8Array => new TextEncoder().encode(text);

describe('eratw 脚手架的语言档（原生 / Kojo 2.0 两档）', () => {
  it('扩展名只有一个真源：都从契约层的 KOJO_SOURCE_EXTENSION 派生', () => {
    expect(FACE_STUB_EXT).toBe(KOJO_SOURCE_EXTENSION);
    expect(KOJO_SOURCE_EXTENSION).toBe('.kojo');
    expect(scaffoldStubExt(undefined)).toBe(KOJO_SOURCE_EXTENSION);
    expect(scaffoldStubExt('kojo2')).toBe(KOJO_SOURCE_EXTENSION);
    expect(scaffoldStubExt('native')).toBe(NATIVE_EXT);
    expect(kojoLangDocExtension('kojo2')).toBe(KOJO_SOURCE_EXTENSION);
  });

  it('不传语言时缺省 Kojo 2.0：每面一枚 .kojo；向导缺省档仍是原生', () => {
    const out = scaffoldKojoProject(BASE);

    expect(DEFAULT_KOJO_LANG_DOC).toBe('native');
    expect(scaffoldStubExt(undefined)).toBe(KOJO_SOURCE_EXTENSION);
    expect(out.files['README.md']).toBeTruthy();
    const faces = Object.keys(out.files).filter((rel) => rel.endsWith(KOJO_SOURCE_EXTENSION));
    expect(faces).toHaveLength(CORE_FACES.length);
    expect(out.dirName).toBe('取证作品-影狼 v1.0');
  });

  it('原生档：每面一枚 .ERB，正文只有注释（起手不生成活函数）', () => {
    const out = scaffoldKojoProject({ ...BASE, langDoc: 'native' });

    const faces = Object.keys(out.files).filter((rel) => rel.endsWith(NATIVE_EXT));
    expect(faces).toHaveLength(CORE_FACES.length);
    expect(Object.keys(out.files).some((rel) => rel.endsWith(KOJO_SOURCE_EXTENSION))).toBe(false);
    for (const rel of faces) {
      const text = out.files[rel]!;
      expect(
        text.split(/\r?\n/).every((line) => line.trim() === '' || line.startsWith(';')),
        `${rel} 应全是注释`,
      ).toBe(true);
    }
  });

  it('两档目录名一致（档位只换扩展名与正文，不换落点）', () => {
    expect(scaffoldKojoProject({ ...BASE, langDoc: 'native' }).dirName).toBe(
      scaffoldKojoProject({ ...BASE, langDoc: 'kojo2' }).dirName,
    );
  });

  it('向导声明的档位只有 native / kojo2 两档', () => {
    const declared = readScaffoldLangDocs(ERATW_SCAFFOLD_DEPS.scaffold);
    expect(declared.map((c) => c.value)).toEqual(['native', 'kojo2']);
    expect(declared[0]!.value).toBe(DEFAULT_KOJO_LANG_DOC);
    expect(ERATW_SCAFFOLD_DEPS.coreFaceCount).toBe(CORE_FACES.length);
  });

  it('制品计划对两档都是零编译：字节原样携带，只有 2.0 源被点名', () => {
    for (const langDoc of ['native', 'kojo2'] as const) {
      const out = scaffoldKojoProject({ ...BASE, langDoc });
      const sources = Object.entries(out.files).map(([relPath, text]) => ({
        relPath,
        bytes: bytesOf(text),
      }));
      const plan = planArtifacts(sources);

      expect(plan.entries).toHaveLength(sources.length);
      expect(plan.transpiled).toBe(0);
      expect(plan.passthrough).toBe(sources.length);
      for (const entry of plan.entries) {
        expect(entry.bytes).toBe(sources.find((s) => s.relPath === entry.relPath)!.bytes);
      }
      // `.kojo` 是 2.0 源：不转译，但计划层必须点名（不许静默）
      const kojoCount = sources.filter((s) => s.relPath.endsWith(KOJO_SOURCE_EXTENSION)).length;
      expect(plan.untranspiledKojo2).toHaveLength(kojoCount);
    }
  });
});
