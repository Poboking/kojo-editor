/**
 * adapter 事件目录 → 语言面「`# 机` 参数形状投影」的**唯一投影**。
 *
 * 2026-12-05：这枚函数原先住 `migrate/index.ts`（kojo1 → 2.0 迁移器）。迁移器随 kojo1
 * 整体删除，但它本身与迁移无关——补全层（`@kojo/kojo-lang/completion`）要靠它把
 * `adapter.eventCatalog` 摊成 `# 机 <事件>` 的参数名单。于是原地搬进 core 的独立模块，
 * 口径逐字不变：`required` 取反成 `optional`、`kind` 原样带过去，事件名与参数名全部
 * 来自 adapter（core 零游戏知识）。
 */

import type { EventCatalog } from './adapter.js';

/** 一条事件参数的**形状投影**（`EventArgumentSpec` 的子集；core 不内置事件事实） */
export interface KojoEventArgShape {
  /** 参数名（补全文案用；例如「编号」） */
  readonly name: string;
  /** 可选（缺省 = 必填；adapter 的 `required` 取反后传入） */
  readonly optional?: boolean;
  /** `optional` 的反面写法（adapter 原样投影时直接可用；两者都给时以 `optional` 为准） */
  readonly required?: boolean;
  /** 值形状（adapter `kind` 的投影；缺省 = 不判值形状） */
  readonly kind?: 'int' | 'string' | 'any';
}

/** 事件名 → 参数形状 */
export type KojoEventArgs = Readonly<Record<string, readonly KojoEventArgShape[]>>;

/**
 * adapter `eventCatalog` → 参数形状投影（宿主 / conformance / 测试共用）。
 *
 * 无原型对象：事件名来自 adapter 数据，但仍是外部输入（`__proto__` 之类的键不写进原型链）。
 */
export function projectEventArgs(catalog: EventCatalog): KojoEventArgs {
  const out: Record<string, readonly KojoEventArgShape[]> = Object.create(null) as Record<
    string,
    readonly KojoEventArgShape[]
  >;
  for (const spec of catalog.events) {
    out[spec.event] = Object.freeze(
      spec.args.map((arg) =>
        Object.freeze({ name: arg.name, optional: !arg.required, kind: arg.kind }),
      ),
    );
  }
  return Object.freeze(out);
}
