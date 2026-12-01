/**
 * 桌面集成面（EDW-OS-GIT）：文件关联与单实例转发的**声明**闸。
 *
 * 这两件事的判据不在 TS 里能跑通（NSIS 关联由安装器落注册表、第二实例由 Rust 回调），
 * 但"声明在不在"是纯文本事实——配置文件被谁改回去，这条立刻红。
 */

import { readFileSync } from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';

const repoRoot = path.resolve(__dirname, '../../..');
const conf = JSON.parse(
  readFileSync(path.join(repoRoot, 'packages/app/src-tauri/tauri.conf.json'), 'utf8'),
) as {
  bundle?: { fileAssociations?: Array<{ ext?: string[]; name?: string }> };
};

const exts = (conf.bundle?.fileAssociations ?? []).flatMap((a) => a.ext ?? []).map((e) => e.toLowerCase());

describe('bundle.fileAssociations', () => {
  it('三类口上文件都登记了（双击进编辑器靠这一条）', () => {
    for (const ext of ['erb', 'kojo', 'kojo1']) {
      expect(exts, ext).toContain(ext);
    }
  });

  it('每条关联都有名字（NSIS 的 ProgID 用它，缺了会在安装期报错）', () => {
    for (const assoc of conf.bundle?.fileAssociations ?? []) {
      expect(typeof assoc.name).toBe('string');
      expect((assoc.name ?? '').length).toBeGreaterThan(0);
    }
  });
});
