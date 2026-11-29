import { describe, expect, it } from 'vitest';
import {
  CORE_FACES,
  FACE_STUB_EXT,
  buildFaceStub,
  buildReadme,
  scaffoldDirName,
  scaffoldKojoProject,
  scaffoldStubExt,
  sanitizeSegment,
  type KojoScaffoldOptions,
} from '../src/scaffold';
import { createEratwFaceTable } from '../src/face-templates';

const base: KojoScaffoldOptions = {
  workName: '东方口上合集',
  authorName: '某作者',
  version: '1.0',
  charaNo: 1,
  charaName: '博丽 灵梦',
  scriptNo: 1,
  license: 'none',
};

describe('文件系统非法字符消毒', () => {
  it('剔除 Windows 非法字符与控制字符', () => {
    expect(sanitizeSegment('a\\b/c:d*e?f"g<h>i|j\u0000k')).toBe('abcdefghijk');
  });

  it('压缩连续空白、去首尾空白与尾随点号', () => {
    expect(sanitizeSegment('  东方  口上  ...  ')).toBe('东方 口上');
  });

  it('合法字符保留（中日文、空格、连字符）', () => {
    expect(sanitizeSegment('博丽 灵梦-改 v2')).toBe('博丽 灵梦-改 v2');
  });

  it('只剩非法字符 → 空串（向导据此禁用创建）', () => {
    expect(sanitizeSegment('***')).toBe('');
  });
});

describe('包目录名（中文命名约定）', () => {
  it('{作品名}-{角色名} v{版本}', () => {
    expect(scaffoldDirName(base)).toBe('东方口上合集-博丽 灵梦 v1.0');
  });

  it('逐段消毒（非法字符不进入目录名）', () => {
    expect(
      scaffoldDirName({ workName: '作/品', charaName: '角*色', version: '1.0|beta' }),
    ).toBe('作品-角色 v1.0beta');
  });
});

describe('脚手架产物', () => {
  it('README + 8 核心面空壳；默认不含 LICENSE', () => {
    const r = scaffoldKojoProject(base);
    expect(r.dirName).toBe('东方口上合集-博丽 灵梦 v1.0');
    // P0-5：缺省档 = Kojo 2.0（老档必须显式选），扩展名取本档单源
    expect(Object.keys(r.files).sort()).toEqual(
      ['README.md', ...CORE_FACES.map((f) => `${f.stem}${scaffoldStubExt(undefined)}`)].sort(),
    );
    expect(scaffoldStubExt(undefined)).toBe(scaffoldStubExt('kojo2'));
  });

  /**
   * 封存糖档 `.kojo1` 是超集（语法糖与原始 ERB 可混排），`.ERB` 只能写原生。
   * 这条断言同时守住另一半：**糖档工作区里不该出现 .ERB**，否则同一份内容两个权威源。
   */
  it('显式糖档：核心面空壳一律封存 .kojo1，产物里没有任何 .ERB（工作区唯一源）', () => {
    const r = scaffoldKojoProject({ ...base, license: 'template', langDoc: 'sugar' });
    const names = Object.keys(r.files);
    for (const face of CORE_FACES) expect(names).toContain(`${face.stem}.kojo1`);
    expect(names.filter((n) => /\.ERB$/i.test(n))).toEqual([]);
  });

  it('选占位模板 → 多一个 LICENSE 文件；选 none → 不多文件', () => {
    expect(scaffoldKojoProject({ ...base, license: 'template' }).files['LICENSE']).toContain('某作者');
    expect(scaffoldKojoProject({ ...base, license: 'none' }).files['LICENSE']).toBeUndefined();
  });

  it('8 核心面清单即讨论纪要定稿（顺序与命名）', () => {
    expect(CORE_FACES.map((f) => f.stem)).toEqual([
      '事件',
      '日常指令',
      '性交指令',
      '奉仕指令',
      '爱抚指令',
      '绝顶',
      '刻印取得',
      '性骚扰指令',
    ]);
  });

  it('糖档空壳内容纯注释：无活函数（@ 开头行）、无空行以外的非注释行', () => {
    const r = scaffoldKojoProject({ ...base, langDoc: 'sugar' });
    const ext = scaffoldStubExt('sugar');
    for (const face of CORE_FACES) {
      const text = r.files[`${face.stem}${ext}`]!;
      const lines = text.split('\n');
      for (const line of lines) {
        if (line.trim() === '') continue;
        expect(line.startsWith(';'), `${face.stem}${ext} 出现非注释行：${line}`).toBe(true);
      }
      expect(text).not.toContain('\n@');
    }
  });

  it('Kojo 2.0 档：只有首面带真实起手正文，其余 7 面是 // 注释', () => {
    const r = scaffoldKojoProject(base);
    const ext = scaffoldStubExt(undefined);
    const starter = r.files[`${CORE_FACES[0]!.stem}${ext}`]!;
    expect(starter).toContain('# 机 初见');
    expect(starter).toContain('> 在这里写下这个事件的第一句旁白。');
    for (const face of CORE_FACES.slice(1)) {
      const text = r.files[`${face.stem}${ext}`]!;
      expect(text).not.toMatch(/^# 机/m);
      for (const line of text.split('\n')) {
        if (line.trim() === '') continue;
        expect(line.startsWith('//'), `${face.stem}${ext} 出现非注释行：${line}`).toBe(true);
      }
    }
  });

  it('空壳注释引用分野表函数形态（角色号代入；游戏知识来自 face-templates）', () => {
    const r = scaffoldKojoProject({ ...base, langDoc: 'sugar' });
    expect(r.files['事件.kojo1']).toContain('M_KOJO_EVENT_K1_{i}');
    expect(r.files['绝顶.kojo1']).toContain('M_KOJO_MESSAGE_PALAMCNG_B_K1');
    expect(r.files['刻印取得.kojo1']).toContain('M_KOJO_MESSAGE_MARKCNG_K1');
    expect(r.files['性交指令.kojo1']).toContain('M_KOJO_MESSAGE_${com}_K1_{i}');
  });

  it('README 含作品信息、面清单与部署说明', () => {
    const readme = buildReadme(base);
    expect(readme).toContain('《东方口上合集》');
    expect(readme).toContain('某作者');
    expect(readme).toContain('博丽 灵梦（编号 1）');
    expect(readme).toContain('剧本1');
    expect(readme).toContain('個人口上');
    for (const face of CORE_FACES) expect(readme).toContain(`${face.stem}${scaffoldStubExt(undefined)}`);
  });

  it('不生成四件套文件（登记/配色/开关是函数级产物）', () => {
    const r = scaffoldKojoProject(base);
    const names = Object.keys(r.files);
    expect(names.some((n) => /登记|配色|开关|FLAGSETTING|COLOR/i.test(n))).toBe(false);
  });
});

describe('面空壳生成（单面）', () => {
  it('含作品/角色/剧本元信息行', () => {
    const stub = buildFaceStub(CORE_FACES[0]!, base, createEratwFaceTable());
    expect(stub).toContain('《东方口上合集》');
    expect(stub).toContain('K1');
    expect(stub).toContain('剧本1');
  });
});

describe('普通口上项目的最小脚手架', () => {
  const minimal = {
    ...base,
    workName: '',
    authorName: '',
    version: '',
    langDoc: 'native' as const,
    includeReadme: false,
    includeCoreFaces: false,
  };

  it('默认只生成一枚原生 ERB 起手文件，不强制完整作品元数据', () => {
    const r = scaffoldKojoProject(minimal);
    expect(Object.keys(r.files)).toEqual([`${CORE_FACES[0]!.stem}.ERB`]);
    expect(r.dirName).toBe('未命名作品-博丽 灵梦');
  });

  it('显式 README 与完整核心面仍按开关生成', () => {
    const r = scaffoldKojoProject({
      ...minimal,
      workName: 'CON',
      authorName: '甲',
      version: '1.0',
      includeReadme: true,
      includeCoreFaces: true,
    });
    expect(r.files['README.md']).toContain('未命名作品');
    expect(Object.keys(r.files)).toHaveLength(CORE_FACES.length + 1);
  });

  it('最小模式仍拒绝空角色名与非法角色编号', () => {
    expect(() => scaffoldKojoProject({ ...minimal, charaName: '' })).toThrow(/角色名/);
    expect(() => scaffoldKojoProject({ ...minimal, charaNo: -1 })).toThrow(/角色编号/);
  });
});

describe('输入兜底校验', () => {
  it('剧本号越界拒绝', () => {
    expect(() => scaffoldKojoProject({ ...base, scriptNo: 0 })).toThrow(/1-10/);
    expect(() => scaffoldKojoProject({ ...base, scriptNo: 11 })).toThrow(/1-10/);
  });

  it('空作品名 / 空作者名拒绝', () => {
    expect(() => scaffoldKojoProject({ ...base, workName: '  ' })).toThrow(/作品名/);
    expect(() => scaffoldKojoProject({ ...base, authorName: '' })).toThrow(/作者名/);
  });
});
