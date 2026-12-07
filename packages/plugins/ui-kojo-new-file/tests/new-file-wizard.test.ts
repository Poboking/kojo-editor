import { describe, expect, it } from 'vitest';
import { previewFileName } from '../src/new-file-wizard';

/**
 * 新建口上文件向导的纯函数单测（2026-10-12 审阅补测批）。
 *
 * 这两个函数决定**落盘文件内容与文件名**——写坏 = 作者拿到一个游戏读不到的
 * 口上文件（且合库里"静默失效"极难自查）。契约要点：
 * - 命名知识**不来自本插件**：`declare` 模板由 adapter 提供（如 `M_KOJO_K{n}`），
 *   本插件只做 `{n}` 代入与家族段拼接（§1.4「漏下划线满屏全哑」的根治点）；
 * - 家族名去非法字符（路径分隔符 / 通配符），非法字符整体剔除而非报错；
 * - 模板首行是 `;` 注释（与 ERB 一致），随后是 `角色:` 与选填 `口上:`。
 */

describe('文件名推导（declare 模板代入）', () => {
  it('角色号代入 `{n}`，无家族段时用裸模板 + .kojo1（1.x 档 = 封存层）', () => {
    expect(previewFileName('M_KOJO_K{n}', 12, '')).toBe('M_KOJO_K12.kojo');
  });

  it('家族段以 `_` 拼在模板之后（工具补前导下划线，作者不手写）', () => {
    expect(previewFileName('M_KOJO_K{n}', 12, '破空自制')).toBe('M_KOJO_K12_破空自制.kojo');
  });

  it('家族名两端空白剔除；只留空白视同无家族段', () => {
    expect(previewFileName('M_KOJO_K{n}', 3, '  露米娅  ')).toBe('M_KOJO_K3_露米娅.kojo');
    expect(previewFileName('M_KOJO_K{n}', 3, '   ')).toBe('M_KOJO_K3.kojo');
  });

  it('家族名中的路径分隔符与通配符被剔除（不会写出越层文件）', () => {
    expect(previewFileName('M_KOJO_K{n}', 1, 'a/b\\c:d*e?f"g<h>i|j')).toBe(
      'M_KOJO_K1_abcdefghij.kojo',
    );
  });

  it('模板含多处以角色号占位的形态也全部代入（不假设只出现一次）', () => {
    expect(previewFileName('K{n}_KOJO_{n}', 7, '')).toBe('K7_KOJO_7.kojo');
  });
});
