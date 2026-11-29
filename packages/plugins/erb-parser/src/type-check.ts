/**
 * ERB **类型**诊断（ERBDIAG-TYPE 车道；U8 赋值 + U9 二元运算 + U10 实参↔形参 + U11 实参档解锁）。
 *
 * 状态：**影子桩**（ERBDIAG 三路池 2026-11-29 铺轨时建立）。
 * 本文件当前只返回空数组——接缝已接好（`offload.ts` 的 `LANE-SLOT: type` 逐轮调用它），
 * 车道实现时**只改本文件与那一个 SLOT 块**，不碰其他车道。
 *
 * ## 纪律（写实现前必读，判据在 `docs/BOARD.md` ERBDIAG-TYPE）
 *
 * 1. **影子先行**：每条产出都带 `shadow: true`，治理（U1 / U2）落地后才翻闸；
 * 2. **只报可证常量形态**（字面量 / 类型已知的变量）；三步各自独立可回退、互不依赖；
 * 3. 变量类型表以 `#DIM` 族尺寸/类型真源为准，内建形参位只读 `builtins.ts`（禁改）；
 * 4. 新诊断走**新 code**，绝不复用既有码（`ERB_BUILTIN_ARG_TYPE` 的语义不扩）；
 * 5. 只报可证、不可证即不报；fail-open 面逐条写进本头注（体例照 `arity.ts`）；
 * 6. 新码只加在 `diagnostic-copy.ts` 的 `LANE: type` 段，并**同批**在本模块导出同名常量。
 */
import type { LineDecoration } from '@kojo/plugin-api';
import type { VisibleCodeLine } from './references';

/** 本车道吃的东西：与 `offload.ts` 已算好的扫描产物同一份（不重复切行）。 */
export interface TypeCheckDiagnosticsInput {
  readonly path: string;
  readonly text: string;
  /** 全文按 EOL 切好的行（0 基数组，`lines[i]` = 第 i+1 行原文） */
  readonly lines: readonly string[];
  /** 可判行（字符串内容与行内注释等长刷白后的代码视野） */
  readonly visible: readonly VisibleCodeLine[];
}

/**
 * 类型三件套的占位实现。
 *
 * 现在恒返回空数组：铺轨阶段的行为零变化闸要求"新码一条不产出"。
 */
export function collectTypeCheckDiagnostics(input: TypeCheckDiagnosticsInput): LineDecoration[] {
  void input;
  return [];
}
