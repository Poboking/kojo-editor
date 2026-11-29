/**
 * ERB **数据流**诊断（ERBDIAG-FLOW 车道；U5 未使用局部 + U6 未赋值先读 + U7 不可达代码）。
 *
 * 状态：**影子桩**（ERBDIAG 三路池 2026-11-29 铺轨时建立）。
 * 本文件当前只返回空数组——接缝已接好（`offload.ts` 的 `LANE-SLOT: flow` 逐轮调用它），
 * 车道实现时**只改本文件与那一个 SLOT 块**，不碰其他车道。
 *
 * ## 纪律（写实现前必读，判据在 `docs/BOARD.md` ERBDIAG-FLOW）
 *
 * 1. **影子先行**：每条产出都带 `shadow: true`，治理（U1 / U2）落地后才翻闸；
 * 2. **路径可证**：`#DIM` 全函数零读才报未使用；definite assignment 只判可证路径；
 *    `RETURN` 后同层语句才算不可达，`TRYGOTO` 一族**不建边**（沿用既有保守口径）；
 * 3. **明记不做**：「未使用函数」不可证（引擎按名直调 `@SYSTEM_TITLE` 一类），不许报；
 * 4. 只报可证、不可证即不报；fail-open 面逐条写进本头注（体例照 `arity.ts`）；
 * 5. 真语料误报读数必须过（本机无盘时在回执里写「未实测」，不许拿合成夹具冒充）；
 * 6. 新码只加在 `diagnostic-copy.ts` 的 `LANE: flow` 段，并**同批**在本模块导出同名常量。
 */
import type { LineDecoration } from '@kojo/plugin-api';
import type { VisibleCodeLine } from './references';

/** 本车道吃的东西：与 `offload.ts` 已算好的扫描产物同一份（不重复切行）。 */
export interface DataflowDiagnosticsInput {
  readonly path: string;
  readonly text: string;
  /** 全文按 EOL 切好的行（0 基数组，`lines[i]` = 第 i+1 行原文） */
  readonly lines: readonly string[];
  /** 可判行（字符串内容与行内注释等长刷白后的代码视野） */
  readonly visible: readonly VisibleCodeLine[];
}

/**
 * 数据流三件套的占位实现。
 *
 * 现在恒返回空数组：铺轨阶段的行为零变化闸要求"新码一条不产出"。
 */
export function collectDataflowDiagnostics(input: DataflowDiagnosticsInput): LineDecoration[] {
  void input;
  return [];
}
