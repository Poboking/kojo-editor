/**
 * ERB **类型**诊断（ERBDIAG-TYPE 车道；U8 赋值 + U9 二元运算 + U10 实参↔形参）。
 *
 * 现状：**U8**（赋值类型不符，BOARD ①）与 **U9**（二元运算两侧，BOARD ②）已落；
 * **U10**（实参↔形参对位）两轮事实勘察后 parked：族前缀类型可由槽名前缀归类（无需新字段），
 * 裸名 / 局部 dim 槽类型缺作用域事实，收集器恒空、不产诊断码（见下 U10 段）。
 * 各步在本文件以**独立导出函数**组织，入口契约不动，各腿在 `offload.ts` 的
 * `LANE-SLOT: type` 块里各自独立调用、可独立回退。
 *
 * ## U8 判定口径（赋值）
 *
 * - **左值类型真源** = 本文件 `parseErbText` 收集的 `#DIM` 族声明指令（引擎侧既有事实，
 *   不在本层另起第二份类型推断）：`DIM` / `DIMF` ⇒ 数值；`DIMS` / `DIMSTR` / `DIMCHAR`
 *   ⇒ 文字列；`DEFINE` 及其余指令 ⇒ 不可证。
 * - **右值只认可证常量形态**：整数字面量、浮点字面量、闭合 `"…"` 字符串字面量、
 *   以及「类型已知的变量」。
 * - 只报两类：文字列变量 ← 数值；数值变量 ← 文字列。**整数 ↔ 浮点同属数值口径，互赋不报**；
 *   两侧同类型不报。
 *
 * ### U8 fail-open 清单（不可证即放行，逐条对应下面分支）
 * 1. **左值未在本文件声明**（形参 / 跨文件全局 / 未定义名）⇒ 类型表查不到，跳过；
 * 2. **同名重复声明且类型口径冲突**（如一处 `#DIMS`、一处 `#DIM`）⇒ 歧义条目不入表，跳过；
 * 3. **声明带修饰词**：`REF` / `DYNAMIC` / `OUT` / `CHARA` / `CHARADATA` / `GLOBAL` /
 *    `STATIC` / `LOCAL` / `CONST` / `NOINIT` / `SAVEDATA`——别名 / 持久化 / 动态形态
 *    本层不可证，声明形态闸跳过；
 * 4. **数组 / 下标 / 多维尺寸槽**：`ARR[10]` / `MAP:10:20` / `名, 尺寸`——元素级类型不判；
 * 5. **`#DEFINE` 宏名 / 指令不在类型表** ⇒ 不可证，跳过；
 * 6. **复合赋值**（`+=` / `-=` / `*=` …）⇒ 运算后类型不可证，赋值解析闸跳过；
 * 7. **右值是复合表达式**：算术 / 位运算符、函数调用 `NAME(…)`、下标 `[…]`、成员 `:…`、
 *    逗号槽 ⇒ 右值分类拒认；
 * 8. **右值是格式化串 `@"…"`、`%NAME%` 成对展开 / 插值段** ⇒ 拒认；
 * 9. **右值引号未闭合、串后还带内容（拼接）** ⇒ 拒认；
 * 10. **右值是类型未知的变量**（未声明 / 歧义 / 修饰词形态）⇒ 查表不到，拒认；
 * 11. **整数 ↔ 浮点互赋** ⇒ 同类，不报；
 * 12. **非方言路径 / 空文本** ⇒ 空数组；
 * 13. **解析不成确定赋值句**（行首不是名字、没有裸 `=`）⇒ 跳过；
 * 14. **控制流块头 / 条件行**（`IF` / `ELSEIF` / `SELECTCASE` / `FOR` / `WHILE` / `UNTIL` 等）
 *     ⇒ 比较号与循环头不按赋值句判，跳过。
 *
 * ### U8 明记不做
 * 跨文件 / 跨函数同名变量的类型合并；数组元素级类型；`REF` / `DYNAMIC` 别名形态；
 * 运行期类型收敛；U10 实参↔形参对位（parked，见下 U10 段）。
 *
 * ## U9 判定口径（二元运算两侧）
 *
 * - 只判**一枚顶层二元运算**、两侧都可证（整 / 浮点字面量、闭合 `"…"` 字面量、类型已知变量）；
 *   任一侧不可证整条放行。类型真源复用 U8 同一本文件声明归集表，不另起第二份。
 * - 算术 `- / %` 与位运算 `& | ^ << >>` 只收数值；文字列操作数 ⇒ 报
 *   （`ERB_ARITHMETIC_WITH_STRING`）。
 * - **`*` 跨类是合法的文字列重复**：引擎 `ReduceBinaryTerm` 跨类分支只把
 *   `OperatorCode.Mult` 派给 `MultStrInt`——文字列 × 数值 / 数值 × 文字列按次数
 *   拼接（负值 / ≥10000 才抛错，运行期事实本层不判）；两侧同类文字列的 `*` 引擎无算子，
 *   仍按错报。
 * - 比较 `== != < > <= >=` 同类放行；两侧跨类（数值 ↔ 文字列）⇒ 报
 *   （`ERB_COMPARE_CROSS_TYPE`）。
 * - `+` 同类可加可拼；**跨类**（数值 ↔ 文字列）引擎口径不可证 ⇒ 放行。
 *
 * ### U9 fail-open 清单（不可证即放行，逐条对应下面分支）
 * 1. **任一侧类型不可证**：未声明 / 歧义 / 修饰词形态变量、字面量之外的复合子表达式 ⇒ 放行；
 * 2. **复合表达式**：一枚以上顶层运算符、`&&` / `||` 逻辑复合、括号 / 下标嵌套、逗号槽 ⇒ 放行；
 * 3. **格式化串 `@"…"`、`%NAME%` 成对展开 / 插值段、宏展开** ⇒ 放行；
 * 4. **函数调用 `NAME(…)`、成员 `:…`、下标 `[…]`** ⇒ 放行；
 * 5. **`+` 跨类**：数值 ↔ 文字列的拼接 / 转换口径本层不可证 ⇒ 放行；同类 `+` 不报；
 * 6. **`*` 跨类 = 文字列重复**：文字列 ↔ 数值的 `*` 是引擎合法重复算子（`MultStrInt`，
 *     两侧顺序都收）⇒ 放行；`*` 两侧同类文字列仍报（引擎无 str×str 算子）；
 * 7. **控制流块头 / 条件行**（沿用 U8 清单 14）⇒ 不判；
 * 8. **非方言路径 / 空文本** ⇒ 空数组；解析不成确定表达式的行 ⇒ 跳过；
 * 9. **跨文件同名不猜；`REF` / `DYNAMIC` / 数组不入表**（沿用 U8 声明闸）。
 *
 * ### U9 明记不做
 * 运算符优先级 / 结合律建模；嵌套表达式逐腿推导；`? :` 三元；逻辑运算真值类型；
 * 跨文件、跨函数同名类型合并（同 U8）。
 *
 * ## U10 判定口径（自定义函数实参↔形参类型对位）—— **parked：契约缺作用域化形参类型事实，不产诊断码**
 *
 * ### 两轮勘察结论（2026-11-29 第一轮负结果；2026-11-30 第二轮「先扩契约再实现」复核，
 * 引擎反编译树 `_emuera_src/emuera.em` 与官方文档 `function.zh.md` 出处逐条核过）
 *
 * **引擎侧：形参槽在运行期有固定 operand 类型，调用边界按类型比对。**
 *
 * - `Process.CalledFunction.ConvertArg`（`Runtime/Script/Process.CalledFunction.cs:172-229`）
 *   逐槽取 `destArg = func.Arg[i]`，按 `GetOperandType()` 比对实参：
 *   - 文字列 → 数值：硬错（`:211-215` `CanNotConvertStrToInt`，无开关可绕）；
 *   - 数值 → 文字列：受兼容开关 `CompatiFuncArgAutoConvert` 门控（`:218-226`；
 *     默认 `false`，`Runtime/Config/ConfigData.cs:114`；开则包 `TOSTR`，
 *     关则 `CanNotConvertIntToStr` 报错）。
 * - 族前缀固定类型：`Runtime/Script/Statements/Variable/VariableCode.cs:92`
 *   `ARG = 0x3E | __INTEGER__`；`:106` `ARGS = 0x04 | __STRING__`。
 *   官方文档 `docs/Emuera/function.zh.md:36`「参数为数值时使用 ARG，为字符串时使用
 *   ARGS」；`:48` ver1.808 起两侧类型不同直接出错不转换；`:49` 数值传文字列参数需
 *   改配置或用 `TOSTR`；`:37` / `:53` 函数中 `#DIM` / `#DIMS` 定义的私有变量也可作形参。
 * - 裸私有名槽类型由函数体局部 `#DIM` / `#DIMS` 声明决定：`Runtime/Script/Data/
 *   UserDefinedVariable.cs:32-38` `TypeIsStr`；私有变量 per-function 注册
 *   `Runtime/Script/Statements/LogicalLine.cs:287-303`；`Runtime/Script/Data/
 *   IdentifierDictionary.cs:367-388` 私有名登记只记名、不记类型。
 * - 加载期：未写 `= 值` 时默认容器跟随标识符类型合成（`Runtime/Script/Loader/
 *   ErbLoader.cs:636-644`，long → `SingleLongTerm(0)` / string → `SingleStrTerm("")`）；
 *   显式默认值类型不匹配抛 `NotMatchTypeArgAndInitialValue`（`:655-656`）。
 *
 * ### 本层可得性分层（决定扩不扩契约）
 *
 * **可得，但不需要新契约字段**：`ARG:X` / 裸 `ARG` ⇒ 数值；`ARGS:X` / 裸 `ARGS`
 * ⇒ 文字列。族前缀本身就是真源事实，已留在 `ErbParam.name` 整串里；消费方按前缀
 * 归类即可，再存一枚 `type?` 只是同一份事实的派生投影重复存放——不为凑功能造字段。
 *
 * **本层不可得（沿用既有缺口，严禁猜）**：
 *
 * 1. **裸私有名 / 私有数组槽**：类型在函数体局部 `#DIM` / `#DIMS`；`ErbDim` 无作用域
 *    字段、`ErbFunction` 不挂局部 dim（`erb-types.ts:89-91` 自陈），跨函数同名局部
 *    变量会互串。真语料实证：`M_KOJO_K69_1_拡張.ERB` 同文件两个函数——行 23 函数内
 *    `#DIM TRANSBEFORE`（数值，行 24）；行 463 `@K69_TRANSFORM(TRANSBEFORE,TRANSAFTER)`
 *    体内 `#DIMS TRANSBEFORE`（文字列，行 464）。文件级合并表会把行 91 调用点的数值
 *    实参误判成文字列（已人工复核为误报形态）。
 * 2. **全局数组元素槽**（`STR:0` / `A:1`）：全局 / 私有区分与数组声明位置事实缺。
 * 3. **`ref` 引用槽**：类型随目标变量，需引用目标匹配（引擎 `MatchType`，
 *    `CalledFunction.cs:192`）。
 * 4. **数值 → 文字列方向的裁决**：依赖运行期兼容开关 `CompatiFuncArgAutoConvert`，
 *    编辑器侧没有项目配置面读这枚开关；静态层不可证。
 *
 * ### 真语料粗扫读数（2026-11-30，4,258 文件 / 261,743 调用点；临时尺子，非生产判据）
 *
 * - 目录命中形参槽 460,456：ARG 129,338 / ARGS 85,961 / 裸名等 245,157；可证实参
 *   （字面量 + 本文件 dim 名）52,162。
 * - 文字列 → 数值（引擎硬错方向）：字面量 0；变量 1 例，人工复核为作用域缺口造成的
 *   误报（见上 1）。
 * - 数值 → 文字列（开关门方向）：206 例，集中在 mod 自有 helper（`FIRSTTIME` /
 *   `SET_UPDATECHECK`），静态不可裁决。
 *
 * ### 为什么不扩（fail-open 硬线）
 *
 * - 唯一静态可证的族前缀类型，真源已在 `name` 里；加 `type?` 是派生投影，不是新事实；
 * - 真正需要新字段的裸名槽类型，缺的是作用域化局部 dim 事实；在那之前接对位判据，
 *   变量侧必出跨函数串类型误报（已有实证一例）；
 * - 数值 → 文字列受运行期开关门控，不可证即不报；
 * - 严禁自造「名字 → 类型」推断；严禁从默认值字面量猜类型；两侧都必须可证才判；
 * - 名 / 位次对位已由 `arity.ts` 的 `ERB_ARITY_MISMATCH` 腿 owning，type 车道不重复判。
 *
 * ### U10 放行清单（未来启用时逐条对应分支；当前 parked 收集器恒空）
 *
 * 1. **形参类型不可证**（裸名 / 局部 dim / 全局数组槽 / `ref`；族前缀槽本腿也暂不判）⇒ 整腿不判；
 * 2. **实参是表达式 / 函数调用 / 拼接 / `%变量%` / 下标 / 宏展开** ⇒ 该位放行；
 * 3. **目录不认识被调名 / 索引缺席 / 定义体裁剪** ⇒ 不猜；
 * 4. **多处定义形参表不一致** ⇒ 不猜（沿用 `agreedParamsOf` 一致性口径）；
 * 5. **可变下标形参** `ARG:X` / `ARGS:(…)` ⇒ 整个函数不判（沿用 arity）；
 * 6. **`TRYCALLLIST` 族 / `CALLFORM` / `FORM` 动态拼接 / 成员访问占槽** ⇒ 不判；
 * 7. **控制流块头 / 条件行**不判（沿用 U8 清单 14）。
 *
 * ### 启用前置（回本单再做时，缺哪格、归谁）
 *
 * 1. **作用域化局部 dim**（scanner / snapshot 车道）：`ErbDim` 加所属函数行号 / 作用域
 *    标记（或 `ErbFunction` 挂局部 dim 表），解析时按函数边界归位；裸名 / 私有数组槽
 *    类型由此可绑。
 * 2. **全局 / 私有区分与数组槽类型**：随上一条作用域事实一起补。
 * 3. **`ref` 槽类型**：引用目标类型匹配，归变量类型解析（dataflow 既有缺口）。
 * 4. **数值 → 文字列裁决**：需项目配置面暴露 `CompatiFuncArgAutoConvert`（宿主 /
 *    设置层）；即使暴露也只作影子档。
 * 5. **目录通道**：本腿输入今天不带索引；启用时按 arity 腿既有 `catalog(normalizedName)`
 *    口径 additive 传入（`arityParamsOf` / `agreedParamsOf` 一致性口径复用）。
 *
 * 届时复用 U8/U9 的 `buildDeclMap` / `provenOperandType`，按槽位逐位判，任一侧不可证
 * 即该位放行。
 *
 * ## 纪律（写实现前必读，判据在 `docs/BOARD.md` ERBDIAG-TYPE）
 *
 * 1. **影子先行**：每条产出都带 `shadow: true`，治理（U1 / U2）落地后才翻闸；
 * 2. **只报可证常量形态**（字面量 / 类型已知的变量）；三步各自独立可回退、互不依赖；
 * 3. 变量类型表以 `#DIM` 族尺寸/类型真源为准，内建形参位只读 `builtins.ts`（禁改）；
 * 4. 新诊断走**新 code**，绝不复用既有码（`ERB_BUILTIN_ARG_TYPE` 的语义不扩）；
 * 5. 只报可证、不可证即不报；fail-open 面逐条写进本头注；
 * 6. 新码只加在 `diagnostic-copy.ts` 的 `LANE: type` 段，并**同批**在本模块导出同名常量。
 */
import type { LineDecoration } from '@kojo/plugin-api';
import { isErbDialectPath } from '@kojo/plugin-api';
import {
  splitErbLines,
  visibleCodeLineList,
  normalizedUpper,
  type VisibleCodeLine,
} from './references';
import {
  parseErbText,
  parseDimDeclaration,
  forEachDimNameRun,
  erbCodePrefixLength,
} from './scanner';
import { DIM_MODIFIERS, DIM_RE, classifyControlFlow } from '@kojo/erb-vocab/control-flow';

/** U8：文字列变量被赋了数值（整 / 浮点字面量或数值变量） */
export const ERB_ASSIGN_STR_FROM_NUMBER = 'ERB_ASSIGN_STR_FROM_NUMBER' as const;

/** U8：数值变量被赋了文字列（闭合字符串字面量或文字列变量） */
export const ERB_ASSIGN_NUM_FROM_STRING = 'ERB_ASSIGN_NUM_FROM_STRING' as const;

/** U9：文字列操作数用在了数值算术 / 位运算里 */
export const ERB_ARITHMETIC_WITH_STRING = 'ERB_ARITHMETIC_WITH_STRING' as const;

/** U9：比较两侧跨类（数值 ↔ 文字列） */
export const ERB_COMPARE_CROSS_TYPE = 'ERB_COMPARE_CROSS_TYPE' as const;

/** 本车道吃的东西：与 `offload.ts` 已算好的扫描产物同一份（不重复切行）。 */
export interface TypeCheckDiagnosticsInput {
  readonly path: string;
  readonly text: string;
  /** 全文按 EOL 切好的行（0 基数组，`lines[i]` = 第 i+1 行原文）；缺省由文本切出 */
  readonly lines?: readonly string[];
  /** 可判行（字符串内容与行内注释等长刷白后的代码视野）；缺省由行数组摊平 */
  readonly visible?: readonly VisibleCodeLine[];
}

/** 可证的值类型：数值族（`#DIM` / `#DIMF`）与文字列族（`#DIMS` / `#DIMSTR` / `#DIMCHAR`） */
type ValueType = 'num' | 'str';

/** 声明指令 → 值类型（真源 = 扫描器 `directive` 事实；不在此做表达式类型推断） */
const DIRECTIVE_TYPE: ReadonlyMap<string, ValueType> = new Map([
  ['DIM', 'num'],
  ['DIMF', 'num'],
  ['DIMS', 'str'],
  ['DIMSTR', 'str'],
  ['DIMCHAR', 'str'],
]);

/** 一枚可入类型表的本文件声明 */
interface ProvenDecl {
  /** 归一化大写名（查表键） */
  readonly upper: string;
  /** 原文写法（消息里展示） */
  readonly display: string;
  readonly type: ValueType;
}

const BLANK_CHARS = new Set([' ', '\t', '　']);

/** 整数字面量（含正负号） */
const INT_RE = /^[+-]?\d+$/;
/** 浮点字面量（含正负号、小数尾数、科学计数） */
const FLOAT_RE = /^[+-]?(\d+\.\d*|\.\d+)([Ee][+-]?\d+)?$/;
/** 复合形态拒认：运算符 / 调用括号 / 下标 / 成员 / 逗号槽（串外出现即不可证） */
const COMPOUND_RE = /[+\-*/%&|^(),:\[]/;

/**
 * 声明形态闸（U8 左值 / 右值变量共用一份判据）。
 *
 * 返回 `null` = 这条声明落入 fail-open 形态（修饰词 / 数组尺寸 / 类型表外指令），
 * 整条不入类型表。判据与头注清单 3 / 4 / 5 逐条对应；放宽一条都要先回头改那份清单。
 */
function inspectProvenDecl(rawLine: string): ProvenDecl | null {
  const outer = rawLine.trim();
  const prefixLen = erbCodePrefixLength(outer);
  const trimmed = prefixLen === 0 ? outer : outer.slice(prefixLen);
  const matched = DIM_RE.exec(trimmed);
  if (matched === null) return null;
  const directive = matched[1]!.toUpperCase();
  const type = DIRECTIVE_TYPE.get(directive);
  // 清单 5：`#DEFINE` 及其余不在类型表的指令 ⇒ 不可证
  if (type === undefined) return null;

  const rest = matched[2]!.trim();
  // 清单 3：带修饰词（REF / DYNAMIC / OUT / CHARA / …）即 fail-open
  if (DIM_MODIFIERS.test(rest)) return null;

  const parsed = parseDimDeclaration(trimmed);
  if (parsed === null) return null;
  const name = parsed.name;
  const nameIdx = rest.indexOf(name);
  if (nameIdx < 0) return null;
  // 清单 4：名字头之后紧跟 `[` / `:` / `,`（下标 / 多维尺寸 / 逗号尺寸槽）
  const after = rest.slice(nameIdx + name.length);
  if (/^\s*[\[:，,]/.test(after)) return null;

  return { upper: normalizedUpper(name), display: name, type };
}

/** 行尾 `;` 注释剥除（引号感知；未闭合引号按"到行尾都是串"处理，安全方向） */
function stripTrailingComment(body: string): string {
  let inStr = false;
  for (let i = 0; i < body.length; i++) {
    const c = body[i]!;
    if (c === '\\') {
      i++;
      continue;
    }
    if (c === '"') {
      inStr = !inStr;
      continue;
    }
    if (!inStr && c === ';') return body.slice(0, i);
  }
  return body;
}

/** 行首语句关键字（大写归一；取不到 = 解析不成确定语句的行） */
function leadingKeyword(body: string): string {
  const m = /^[A-Za-z_][A-Za-z0-9_]*/.exec(body);
  return m === null ? '' : m[0]!.toUpperCase();
}

/** 一枚赋值句的左值 / 右值区间（0 基半开，相对剥过前缀的代码体）；不成句返回 `null` */
interface AssignSite {
  readonly lhsStart: number;
  readonly lhsEnd: number;
  readonly rhsStart: number;
  readonly rhsEnd: number;
  readonly lhsUpper: string;
}

/**
 * 解析行首赋值句：左值基名 → 裸 `=` → 右值。
 * 复合赋值、数组 / 成员写位、行首不是名字、没有裸 `=` 一律返回 `null`（清单 4 / 6 / 13）。
 */
function parseAssignSite(body: string): AssignSite | null {
  const holder: { base: { start: number; end: number } | null } = { base: null };
  forEachDimNameRun(body, (s, e) => {
    // `forEachDimNameRun` 不支持回调中止：只记第一枚记号，后续轮次不许覆盖
    if (holder.base === null) holder.base = { start: s, end: e };
  });
  const base = holder.base;
  if (base === null) return null;

  let i = base.end;
  const n = body.length;
  while (i < n && BLANK_CHARS.has(body[i]!)) i++;
  // 清单 4：名字头之后紧跟 `[` / `:` ⇒ 数组元素或成员写位，不判
  if (body[i] === '[' || body[i] === ':') return null;
  while (i < n && BLANK_CHARS.has(body[i]!)) i++;

  const op = body[i];
  const isPlainAssign = op === '=' && body[i + 1] !== '=';
  const isCompoundAssign = op !== undefined && '+-*/%&|^'.includes(op) && body[i + 1] === '=';
  if (!isPlainAssign) return null;
  // 清单 6：复合赋值（`+=` / `-=` …）运算后类型不可证，放行
  if (isCompoundAssign) return null;

  return {
    lhsStart: base.start,
    lhsEnd: base.end,
    rhsStart: i + 1,
    rhsEnd: n,
    lhsUpper: normalizedUpper(body.slice(base.start, base.end)),
  };
}

/** 整段是否一枚闭合 `"…"` 字面量（转义感知；串后不许再有内容） */
function closedStringLiteral(text: string): boolean {
  if (text[0] !== '"') return false;
  for (let i = 1; i < text.length; i++) {
    const c = text[i]!;
    if (c === '\\') {
      i++;
      continue;
    }
    if (c === '"') return i === text.length - 1;
  }
  return false;
}

/** 可证操作数类型；判不出 ⇒ `null`（fail-open，不替作者猜）。`display` 仅变量操作数带 */
interface RhsType {
  readonly type: ValueType;
  readonly start: number;
  readonly end: number;
  readonly display?: string;
}

/**
 * 可证操作数分类（U8 右值 / U9 两侧共用同一条口径）。只认：整 / 浮点字面量、
 * 闭合字符串字面量、类型已知的变量；表达式 / 调用 / 拼接 / 下标 / 成员 / 格式化串 /
 * `%…%` 展开 / 未知变量一律 `null`。
 */
function provenOperandType(
  code: string,
  start: number,
  end: number,
  declMap: ReadonlyMap<string, ProvenDecl>,
): RhsType | null {
  let s = start;
  let e = end;
  while (s < e && BLANK_CHARS.has(code[s]!)) s++;
  while (e > s && BLANK_CHARS.has(code[e - 1]!)) e--;
  if (s >= e) return null;
  const text = code.slice(s, e);

  // 清单 8：`@"…"` 格式化串、`%NAME%` 成对展开 / 插值段
  if (text.startsWith('@') || text.includes('%')) return null;
  if (closedStringLiteral(text)) return { type: 'str', start: s, end: e };
  if (INT_RE.test(text) || FLOAT_RE.test(text)) return { type: 'num', start: s, end: e };
  const up = text.toUpperCase();
  if (up === 'TRUE' || up === 'FALSE') return { type: 'num', start: s, end: e };
  // 清单 7：运算符 / 调用 / 下标 / 成员 / 逗号槽
  if (COMPOUND_RE.test(text)) return null;

  // 清单 10：整段是一枚名字且类型已知，才认作变量右值
  const runs: Array<{ start: number; end: number; needsFold: boolean }> = [];
  forEachDimNameRun(text, (rs, re, _exact, needsFold) => {
    runs.push({ start: rs, end: re, needsFold });
  });
  if (runs.length !== 1 || runs[0]!.start !== 0 || runs[0]!.end !== text.length) return null;
  const upper = normalizedUpper(text, runs[0]!.needsFold);
  const decl = declMap.get(upper);
  if (decl === undefined) return null;
  return { type: decl.type, start: s, end: e, display: decl.display };
}

/** U8 右值分类：口径与 U9 操作数分类同一份（保留旧名供赋值腿调用） */
function classifyRhs(
  code: string,
  start: number,
  end: number,
  declMap: ReadonlyMap<string, ProvenDecl>,
): RhsType | null {
  return provenOperandType(code, start, end, declMap);
}

/**
 * 类型真源归集（U8 / U9 共用一份）：本文件 `#DIM` 族声明 → 类型表；
 * 同名重复声明先记类型集，口径冲突（U8 清单 2）的条目不入表。
 */
function buildDeclMap(
  parsed: ReturnType<typeof parseErbText>,
  lines: readonly string[],
): Map<string, ProvenDecl> {
  const byName = new Map<string, { types: Set<ValueType>; display: string }>();
  for (const dim of parsed.dims) {
    const raw = lines[dim.line - 1] ?? '';
    const decl = inspectProvenDecl(raw);
    if (decl === null) continue;
    const hit = byName.get(decl.upper);
    if (hit === undefined) {
      byName.set(decl.upper, { types: new Set([decl.type]), display: decl.display });
    } else {
      hit.types.add(decl.type);
      hit.display = decl.display;
    }
  }
  const declMap = new Map<string, ProvenDecl>();
  for (const [upper, hit] of byName) {
    if (hit.types.size === 1) {
      declMap.set(upper, { upper, display: hit.display, type: [...hit.types][0]! });
    }
  }
  return declMap;
}

/**
 * U8 收集器：赋值类型不符（**纯函数**：文本 + 已算好的行 / 可见行进、波浪线数据出）。
 *
 * 与后续 U10 腿同文件、独立导出；本入口只产 U8 语义，不复用既有码。
 */
export function collectAssignmentTypeDiagnostics(input: TypeCheckDiagnosticsInput): LineDecoration[] {
  const { path, text } = input;
  if (text.length === 0) return [];
  if (path !== undefined && !isErbDialectPath(path)) return [];

  const lines = input.lines ?? splitErbLines(text);
  const visible = input.visible ?? visibleCodeLineList(lines);
  const parsed = parseErbText(text, path ?? '<memory>', lines);
  const declMap = buildDeclMap(parsed, lines);

  const out: LineDecoration[] = [];

  for (const lineInfo of visible) {
    if (lineInfo.isDefinition) continue;

    const outer = lineInfo.raw.trim();
    const prefixLen = erbCodePrefixLength(outer);
    const body = prefixLen === 0 ? outer : outer.slice(prefixLen);
    const code = stripTrailingComment(body);
    // 清单 14：控制流块头 / 条件行不按赋值句判
    const kind = leadingKeyword(body);
    if (kind !== '' && classifyControlFlow(kind) !== null) continue;
    const site = parseAssignSite(code);
    if (site === null) continue;

    const lhs = declMap.get(site.lhsUpper);
    // 清单 1 / 2：左值类型不可证 ⇒ 跳过
    if (lhs === undefined) continue;
    const rhs = classifyRhs(code, site.rhsStart, site.rhsEnd, declMap);
    if (rhs === null) continue;
    // 清单 11：同类（含整数 ↔ 浮点）不报
    if (lhs.type === rhs.type) continue;

    const wsLen = lineInfo.raw.length - outer.length;
    const columnOf = (index: number): number => wsLen + prefixLen + index + 1;
    const strFromNum = lhs.type === 'str' && rhs.type === 'num';
    const decoration = {
      line: lineInfo.line,
      severity: 'warning' as const,
      message: strFromNum
        ? `文字列变量「${lhs.display}」被赋了数值：声明口径它是 #DIMS 文字列，右边是整 / 浮点数值或数值变量；新版引擎不再静默把数值转成文字列，请核对类型。`
        : `数值变量「${lhs.display}」被赋了文字列：声明口径它是 #DIM / #DIMF 数值，右边是闭合字符串字面量或文字列变量；新版引擎不再静默把文字列转成数值，请核对类型。`,
      startColumn: columnOf(rhs.start),
      endColumn: columnOf(rhs.end),
      shadow: true,
    };
    if (strFromNum) {
      out.push({ ...decoration, code: ERB_ASSIGN_STR_FROM_NUMBER });
    } else {
      out.push({ ...decoration, code: ERB_ASSIGN_NUM_FROM_STRING });
    }
  }

  out.sort((a, b) => a.line - b.line || (a.startColumn ?? 0) - (b.startColumn ?? 0));
  return out;
}

/* ============================== U9：二元运算两侧类型 ============================== */

/** 两枚字符运算符（先于单枚匹配） */
const TWO_CHAR_OPS = new Set(['==', '!=', '<=', '>=', '<<', '>>', '&&', '||']);
/** 单枚字符运算符 */
const ONE_CHAR_OPS = new Set(['+', '-', '*', '/', '%', '<', '>', '&', '|', '^']);
/** 算术 / 位运算：只收数值操作数 */
const NUMERIC_OP = new Set(['-', '*', '/', '%', '&', '|', '^', '<<', '>>']);
/** 比较运算：同类放行，跨类才报 */
const COMPARE_OP = new Set(['==', '!=', '<', '>', '<=', '>=']);
/** 逻辑复合：整条不可证，放行 */
const LOGIC_OP = new Set(['&&', '||']);

/** 一枚顶层二元运算的站点（0 基半开，相对表达式串）；不成句 / 复合 ⇒ `null` */
interface BinaryOpSite {
  readonly op: string;
  readonly opStart: number;
  readonly opEnd: number;
  readonly leftStart: number;
  readonly leftEnd: number;
  readonly rightStart: number;
  readonly rightEnd: number;
}

/**
 * 表达式扫描：定位**唯一**一枚顶层二元运算符。引号 / 括号感知；
 * 括号 / 下标嵌套、多运算符、逻辑复合、逗号槽、成员、`%…%` 展开一律 `null`（清单 2 / 3 / 4）。
 */
function parseBinaryOp(expr: string): BinaryOpSite | null {
  const n = expr.length;
  let inStr = false;
  let depth = 0;
  let pctCount = 0;
  const ops: Array<{ op: string; start: number; end: number }> = [];
  let i = 0;
  while (i < n) {
    const c = expr[i]!;
    if (c === '\\') {
      i += 2;
      continue;
    }
    if (inStr) {
      if (c === '"') inStr = false;
      i++;
      continue;
    }
    if (c === '"') {
      inStr = true;
      i++;
      continue;
    }
    if (c === '(' || c === '[') {
      depth++;
      i++;
      continue;
    }
    if (c === ')' || c === ']') {
      depth--;
      i++;
      continue;
    }
    if (depth < 0) return null;

    // 两枚字符运算符优先于单枚（`==` / `<=` / `<<` …）
    const two = expr.slice(i, i + 2);
    if (TWO_CHAR_OPS.has(two)) {
      ops.push({ op: two, start: i, end: i + 2 });
      i += 2;
      continue;
    }
    if (ONE_CHAR_OPS.has(c)) {
      ops.push({ op: c, start: i, end: i + 1 });
      i++;
      continue;
    }
    if (c === '%') {
      // 单个 `%` = 取模运算符；成对 `%NAME%` = 插值展开（清单 3）⇒ 第二条 `%` 起拒认
      pctCount++;
      if (pctCount > 1) return null;
      ops.push({ op: '%', start: i, end: i + 1 });
      i++;
      continue;
    }
    // 清单 2 / 4：逗号槽、成员、函数引用记号、裸 `=` ⇒ 拒认
    if (c === ',' || c === ':' || c === '@' || c === '=') return null;
    i++;
  }
  if (inStr || depth !== 0) return null;
  // 清单 2：一枚以上顶层运算符 ⇒ 复合表达式，放行
  if (ops.length !== 1) return null;
  const site = ops[0]!;
  // 清单 2：逻辑复合整条放行
  if (LOGIC_OP.has(site.op)) return null;
  return {
    op: site.op,
    opStart: site.start,
    opEnd: site.end,
    leftStart: 0,
    leftEnd: site.start,
    rightStart: site.end,
    rightEnd: n,
  };
}

/**
 * U9 收集器：二元运算两侧类型（**纯函数**）。复用 U8 同一份声明归集表与可证操作数口径；
 * 只判一枚顶层二元运算、两侧都可证的跨类错；与 U8 赋值码语义不重叠。
 */
export function collectBinaryOpDiagnostics(input: TypeCheckDiagnosticsInput): LineDecoration[] {
  const { path, text } = input;
  if (text.length === 0) return [];
  if (path !== undefined && !isErbDialectPath(path)) return [];

  const lines = input.lines ?? splitErbLines(text);
  const visible = input.visible ?? visibleCodeLineList(lines);
  const parsed = parseErbText(text, path ?? '<memory>', lines);
  const declMap = buildDeclMap(parsed, lines);

  const out: LineDecoration[] = [];

  for (const lineInfo of visible) {
    if (lineInfo.isDefinition) continue;

    const outer = lineInfo.raw.trim();
    const prefixLen = erbCodePrefixLength(outer);
    const body = prefixLen === 0 ? outer : outer.slice(prefixLen);
    const code = stripTrailingComment(body);
    // 清单 6：控制流块头 / 条件行不判
    const kind = leadingKeyword(body);
    if (kind !== '' && classifyControlFlow(kind) !== null) continue;

    // 表达式取赋值句右值；整行不成赋值句时按整行表达式判
    const assign = parseAssignSite(code);
    const exprStart = assign === null ? 0 : assign.rhsStart;
    const site = parseBinaryOp(code.slice(exprStart));
    if (site === null) continue;

    const left = provenOperandType(
      code,
      exprStart + site.leftStart,
      exprStart + site.leftEnd,
      declMap,
    );
    const right = provenOperandType(
      code,
      exprStart + site.rightStart,
      exprStart + site.rightEnd,
      declMap,
    );
    // 清单 1：任一侧不可证 ⇒ 放行
    if (left === null || right === null) continue;

    let arithmetic = false;
    let mark: RhsType | null = null;
    // 清单 6：`*` 跨类（文字列 ↔ 数值）是引擎文字列重复（MultStrInt）⇒ 放行；
    // 两侧同类文字列的 `*` 引擎无算子，仍按错报。
    const repetitionMult = site.op === '*' && left.type !== right.type;
    if (NUMERIC_OP.has(site.op) && (left.type === 'str' || right.type === 'str') && !repetitionMult) {
      arithmetic = true;
      mark = left.type === 'str' ? left : right;
    } else if (COMPARE_OP.has(site.op) && left.type !== right.type) {
      arithmetic = false;
      mark = left;
    }
    // 清单 5：`+` 跨类 / 同类不报；其余同类不报
    if (mark === null) continue;

    const wsLen = lineInfo.raw.length - outer.length;
    const columnOf = (index: number): number => wsLen + prefixLen + index + 1;
    const base = {
      line: lineInfo.line,
      severity: 'warning' as const,
      startColumn: columnOf(mark.start),
      endColumn: columnOf(mark.end),
      shadow: true,
    };
    if (arithmetic) {
      const who = mark.display === undefined ? '文字列操作数' : `文字列变量「${mark.display}」`;
      out.push({
        ...base,
        message: `${who}用在了数值运算「${site.op}」里：算术 / 位运算只收数值操作数；请核对这一侧的变量类型或运算写法。`,
        code: ERB_ARITHMETIC_WITH_STRING,
      });
    } else {
      out.push({
        ...base,
        message: `两侧跨类比较「${site.op}」：一侧数值、一侧文字列；同类比较结果才可靠，请核对类型。`,
        code: ERB_COMPARE_CROSS_TYPE,
      });
    }
  }

  out.sort((a, b) => a.line - b.line || (a.startColumn ?? 0) - (b.startColumn ?? 0));
  return out;
}

/* ============================== U10：实参↔形参类型对位（parked） ============================== */

/**
 * U10 收集器：自定义函数调用点实参↔形参类型对位。
 *
 * **parked（2026-11-30 二轮复核）**：族前缀类型可由槽名前缀归类（无需新字段），
 * 裸名 / 局部 dim 槽类型缺作用域事实；数值→文字列方向受运行期开关门控（缺哪格事实、
 * 为什么不扩，见模块头 U10 段）。两侧可证硬线下形参侧恒不可证 ⇒ 本收集器恒返回
 * 空数组，不登记诊断码；名 / 位次对位归 `arity.ts` 腿。契约补齐形参类型事实后再填
 * 判据支路，届时复用 `buildDeclMap` / `provenOperandType`，输入契约不变。
 */
export function collectParamTypeDiagnostics(input: TypeCheckDiagnosticsInput): LineDecoration[] {
  const { path, text } = input;
  if (text.length === 0) return [];
  if (path !== undefined && !isErbDialectPath(path)) return [];
  // parked：形参类型契约事实不可得（模块头 U10 段）⇒ 整条对位放行。
  return [];
}

/**
 * 类型诊断总入口（`offload.ts` 的 `LANE-SLOT: type` 块调用它）。
 *
 * 已挂 U8 赋值腿 + U9 二元运算腿 + U10 parked 腿；后续新腿在本文件加独立导出函数，
 * 在此追加 `...collectXxxDiagnostics(input)`，不改输入契约。
 */
export function collectTypeCheckDiagnostics(input: TypeCheckDiagnosticsInput): LineDecoration[] {
  return [
    ...collectAssignmentTypeDiagnostics(input),
    ...collectBinaryOpDiagnostics(input),
    ...collectParamTypeDiagnostics(input),
  ].sort((a, b) => a.line - b.line || (a.startColumn ?? 0) - (b.startColumn ?? 0));
}
