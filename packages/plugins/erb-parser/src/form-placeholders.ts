/**
 * ERB **文本域**诊断（ERBDIAG-FMT 车道；U3 占位符对账 + U4 跳转目标共用本车道）。
 *
 * 状态：**影子桩**（ERBDIAG 三路池 2026-11-29 铺轨时建立）。
 * 本文件当前只返回空数组——接缝已接好（`offload.ts` 的 `LANE-SLOT: fmt` 逐轮调用它），
 * 车道实现时**只改本文件与那一个 SLOT 块**，不碰其他车道。
 *
 * ## 纪律（写实现前必读，判据在 `docs/BOARD.md` ERBDIAG-FMT）
 *
 * 1. **影子先行**：每条产出都带 `shadow: true`（宿主不画波浪线，MCP / 测试可读），
 *    治理能力（U1 抑制 / U2 规则开关 + baseline）落地后才允许翻闸；
 * 2. **只报全静态形态**：文本段与实参表都无变量拼接才判；真语料误报必须压到个位数
 *    （FORM 三连首版 239 条误报的教训），量不出来就如实写「未实测」；
 * 3. **只报可证**：标签集不存在 ≠ 目标不存在（缺数据不报）；不可证即不报，
 *    fail-open 面逐条写进本头注（体例照 `undefined-name.ts` / `arity.ts`）；
 * 4. 新码只加在 `diagnostic-copy.ts` 的 `LANE: fmt` 段，并**同批**在本模块导出同名常量。
 */
import type { LineDecoration } from '@kojo/plugin-api';
import type { VisibleCodeLine } from './references';

/** 本车道吃的东西：与 `offload.ts` 已算好的扫描产物同一份（不重复切行）。 */
export interface FormPlaceholderDiagnosticsInput {
  readonly path: string;
  readonly text: string;
  /** 全文按 EOL 切好的行（0 基数组，`lines[i]` = 第 i+1 行原文） */
  readonly lines: readonly string[];
  /** 可判行（字符串内容与行内注释等长刷白后的代码视野） */
  readonly visible: readonly VisibleCodeLine[];
}

/**
 * 占位符 / 跳转目标诊断的占位实现。
 *
 * 现在恒返回空数组：铺轨阶段的行为零变化闸要求"新码一条不产出"。
 */
export function collectFormPlaceholderDiagnostics(
  input: FormPlaceholderDiagnosticsInput,
): LineDecoration[] {
  void input;
  return [];
}
