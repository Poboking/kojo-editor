/**
 * 诊断码的**中文显示名**（ZH-D2：契约层单一真源）。
 *
 * 为什么要这张表：诊断码是给机器看的稳定标识（`section-mixed`、`timing-counter-unknown`），
 * 作者既读不懂也搜不到帮助。此前两个上屏点（壳层「问题」面板、`.kojo 校验`面板的码芯片）
 * 都把原码当第一眼直接甩出去。本表把「码 → 中文短名（+ 可选一句话说明）」收在**码声明的
 * 同一层**（契约层），两个消费方读同一张表——不在 UI 里各抄一份映射：两处口径迟早分叉，
 * 是本项目反复栽过的坑。
 *
 * 显示形态（照 `ui-condition-matrix` / `ui-kojo-navigator` 已交付的范式）：
 * **第一眼给中文短名，原码逐字留在悬停 `title`**——技术信息零丢失，作者报障时还能贴码。
 *
 * 架构铁律：本文件零游戏名词（只有标识符与中文短名，游戏侧语义一律留在适配器）。
 */


/** 一条诊断码的显示信息（`detail` 可选：作者想知道"这是什么事"时给一句话） */
export interface DiagnosticLabel {
  /** 中文短名（上屏第一眼；控制在 12 字内，面板列宽有限） */
  readonly name: string;
  /** 可选一句话说明（进悬停 title，不占第一眼） */
  readonly detail?: string;
}



/**
 * 原生层（结构 / 表达式）上屏的诊断码。
 *
 * 字符串形态由生产方唯一决定：`erb-parser` 的 `structureIssueCode`（`erb.${kind}`）与
 * `condition-extractor` 的 `erb.expr-${kind}`。这里按同一拼法列闭集，与各自的 kind 联合
 * 逐一对账（同样钉在双向检查里），不许消费方自己拼字符串。
 *
 * 2026-11-07（D04b）起多**一枚不是 kind 的**结构码：`erb.structure-truncated`。它是
 * `erb-parser/src/structure.ts` 的独立常量（不是 `structureIssueCode` 拼出来的，也不是
 * `ErbStructureIssue['kind']`），说的是"这张问题列表被显示预算截断了"这件事本身——
 * 它由同一条链（`erb-structure` 装饰贡献）产出，所以仍归本表；但它**没有**对应的
 * 结构发现与快修动作，故不参与 kind 双向对账（对账那一侧逐条写明这条例外）。
 */
export const NATIVE_STRUCTURE_CODES = [
  'erb.orphan-close',
  'erb.unclosed-open',
  'erb.orphan-branch',
  'erb.dim-invalid',
  'erb.return-form',
  'erb.erh-invalid',
  'erb.duplicate-label',
  'erb.structure-truncated',
] as const;

/** 表达式诊断码闭集（词法错 / 语法错两类） */
export const NATIVE_EXPR_CODES = ['erb.expr-lexical', 'erb.expr-syntax'] as const;

/**
 * 调用目标线（erb-parser `references.ts`）上屏的诊断码闭集。
 *
 * 键 = 生产方 `export const UNDEFINED_CALL_CODE` / `UNDEFINED_TRY_CALL_CODE` 的**逐字字面量**
 * （那边是单一真源，这里只抄值不抄名）；对账钉在
 * `packages/app/tests/diagnostic-code-closure.test.ts`——那边改了值、这里忘了改 ⇒ 当场红。
 * 2026-11-07 普查缺口①补齐的第一组：这两枚一直在产出，却没进过码表，作者看到的裸 ASCII 码。
 */
export const NATIVE_CALL_CODES = ['erb.call-undefined', 'erb.call-try-missing'] as const;

/**
 * 语义诊断线（erb-parser `arity.ts` / `undefined-name.ts` / `builtins.ts` / 规则失败账）
 * 上屏的诊断码闭集。
 *
 * 命名形态与前两组不同（`SCREAMING_SNAKE`）是**生产方的既有事实**：那几枚常量早于
 * `erb.*` 拼法约定就进了引擎侧口径，改名即断链（作者报障贴的就是它），故此处照抄不改。
 * 同样与各自导出的常量逐一对账，判据在那道闭集完整性闸里。
 *
 * **三车道登记区（ERBDIAG 三路池 2026-11-29）**：数组末尾的三段 `LANE: fmt` / `LANE: flow` /
 * `LANE: type` 是固定接缝——每条新码只加在自己那一段里，**同批**在生产方导出同名常量
 * （闭集闸当场红），并在下方 `DIAGNOSTIC_LABELS` 的同一段加中文短名。三段互不相邻是为了
 * 三路并发时 git 自动合并；重排或挪动别人段内的行即视为越界。 */
export const NATIVE_SEMANTIC_CODES = [
  /* --- GOV: gov（治理码；不属 fmt/flow/type 任一车道。落点刻意放在数组顶端，
         与下方三段 LANE 标记不相邻——那三段是并发车道的插入点，挨着落会撞） --- */
  'ERB_INVALID_SUPPRESS_DIRECTIVE',
  'ERB_GOVERNANCE_SWITCH_ACTIVE',
  'ERB_UNDEFINED_NAME',
  'ERB_ARITY_MISMATCH',
  'ERB_BUILTIN_ARGS',
  'ERB_BUILTIN_ARG_TYPE',
  'ERB_BUILTIN_ARG_RANGE',
  'ERB_DIAGNOSTICS_RULE_FAILED',
  /* --- LANE: fmt --- */
  'ERB_FORM_PLACEHOLDER_MISSING',
  'ERB_FORM_PLACEHOLDER_EXTRA',
  'ERB_FORM_PLACEHOLDER_GAP',
  'ERB_FORM_PLACEHOLDER_INDEX',
  'ERB_LABEL_TARGET_MISSING',
  /* --- LANE: flow --- */
  'ERB_UNUSED_LOCAL_DIM',
  'ERB_UNREACHABLE_CODE',
  /* --- LANE: type --- */
  'ERB_ASSIGN_STR_FROM_NUMBER',
  'ERB_ASSIGN_NUM_FROM_STRING',
  'ERB_ARITHMETIC_WITH_STRING',
  'ERB_COMPARE_CROSS_TYPE',
] as const;

/**
 * `.kojo` **结构层**（CST 错误恢复）上屏的诊断码闭集（TSIT2-D）。
 *
 * 为什么不并进转译器诊断码：那类码每条都对应"转译器对这份
 * 源的判定"；结构层那一层说的是"这一行的写法没成句"，两者同源不同事。并进去会有两个坏处——
 * ① 「.kojo 校验」面板（只报转译器判定）会出现它没算过的码，② 去重判据（同一行转译器已经
 * 说过 ⇒ 结构层不叠第二条，见 `app/src/monaco/tree-sitter/syntax-decorations.ts`）就没有
 * 办法按来源区分两边。形态照上面 `NATIVE_STRUCTURE_CODES`：**前缀 + 生产方的 kind 逐字**，
 * 拼法由生产方（`syntax-decorations.ts` 的 `syntaxErrorCode`）唯一决定，两侧对账钉在
 * `app/tests/diagnostic-copy.test.ts`。
 */
export const KOJO_STRUCTURE_SYNTAX_CODES = [
  'kojo.unclosed-block',
  'kojo.unterminated-string',
  'kojo.unterminated-interp',
  'kojo.unexpected-token',
] as const;

/**
 * ERB **结构层**（CST 错误恢复 + `[SKIPSTART]` 配对）上屏的诊断码闭集。
 *
 * 生产方唯一：`app/src/monaco/tree-sitter/erb-diagnostics.ts` 的 `erbCstDiagnostic`
 * （`${ERB_DIAGNOSTIC_CODE_PREFIX}${fault.kind}`，kind 集 = `KojoStructureSyntaxKind`）与
 * `erbSkipTagDiagnostics`（`erb.unpaired-skip`），经 `erb-runtime.ts` 发布成波浪线，
 * 码逐字挂在 marker 的 `code` 上（悬浮里给作者看）。
 * 与 `erb-parser` 的 `erb.${issue.kind}` 同前缀不同事：那边是**结构配对**（缺 ENDIF 一类），
 * 这边是**读不成句**（引号 / 花括号 / 收束词缺失），所以两组码表各自独立、不许互相顶替。
 * 对账钉在 `packages/app/tests/diagnostic-code-closure.test.ts`（kind 集从类型别名派生）。
 */
export const ERB_STRUCTURE_DIAGNOSTIC_CODES = [
  'erb.unclosed-block',
  'erb.unterminated-string',
  'erb.unterminated-interp',
  'erb.unexpected-token',
  'erb.unpaired-skip',
] as const;

/**
 * **工具链自身**失败的稳定码（不是稿子写错了，是这一轮没算成）。
 *
 * 生产方：`app/src/ui/kojo2-problem-wiring.ts` 的 `KOJO2_DIAGNOSTICS_FAILURE_CODE`
 * （`:119` 声明 / `:597` 上账）与 `app/src/ui/kojo2-project-analysis.ts` 的
 * `KOJO2_PROJECT_FAILURE_CODE`（`:121` 声明 / `:867` 上账）——两条都落进问题面板的
 * `EditorProblem.code`，面板按 `diagnosticDisplay` 取中文短名。
 * 对账钉在 `packages/app/tests/diagnostic-code-closure.test.ts`（值逐字对照那两枚常量）。
 */
export const APP_FAILURE_CODES = [
  'kojo2/diagnostics-unavailable',
  'kojo2/project-analysis-failed',
] as const;

/** 本表全部键的闭集（全覆盖闸用它与"码的并集"对账：既不许漏名，也不许留孤儿条目） */
export type DiagnosticCodeKey =
  | (typeof NATIVE_STRUCTURE_CODES)[number]
  | (typeof NATIVE_EXPR_CODES)[number]
  | (typeof NATIVE_CALL_CODES)[number]
  | (typeof NATIVE_SEMANTIC_CODES)[number]
  | (typeof KOJO_STRUCTURE_SYNTAX_CODES)[number]
  | (typeof ERB_STRUCTURE_DIAGNOSTIC_CODES)[number]
  | (typeof APP_FAILURE_CODES)[number];

/**
 * 码 → 中文显示名（＋可选说明）。
 *
 * 用 `aliasTable` 风格的**无原型**对象：查表键来自作者字节（原码可以来自任意插件贡献），
 * 普通对象字面量会让 `constructor` / `toString` 这类未登记输入命中 `Object.prototype` 成员
 * ——正是"未登记 ⇒ 不猜"要根除的 fail-open。
 */
const table = <T>(entries: Record<string, T>): Readonly<Record<string, T>> =>
  Object.assign(Object.create(null) as Record<string, T>, entries);

/** 已知码的中文显示名（键 = 上屏原码，逐字） */
export const DIAGNOSTIC_LABELS: Readonly<Record<string, DiagnosticLabel>> = table({
  internal: { name: '内部异常', detail: '转译器自身出错，请带上原始码反馈。' },

  /* --- 原生结构 / 表达式诊断（问题面板） --- */
  'erb.orphan-close': { name: '多余的闭合语句', detail: '这个闭合语句找不到对应的开块。' },
  'erb.unclosed-open': { name: '开块未闭合', detail: '走到函数边界或文件结尾，这个块还没闭合。' },
  'erb.orphan-branch': { name: '分支无人归属', detail: '这条分支语句前面没有它要归属的开块。' },
  'erb.dim-invalid': { name: '变量声明不合规', detail: '这条 #DIM 声明违反引擎规则，加载时会让整个文件失败。' },
  'erb.return-form': { name: '函数收尾形态不对', detail: '#FUNCTION 函数要用 RETURNF 收尾，裸 RETURN 带不出返回值。' },
  'erb.erh-invalid': {
    name: '头文件里写了引擎不认的行',
    detail: '.ERH 只允许 #DIM / #DIMS / #DEFINE；这一行会让 Emuera 中止整轮头文件加载。',
  },
  'erb.duplicate-label': {
    name: '标签名重了',
    detail: '同一个函数里两处写了同名的 $标签；跳转按名字找目标，其中一处再也跳不到。',
  },
  'erb.structure-truncated': {
    name: '问题列表没列全',
    detail: '这个文件的结构问题多到超过列表上限，屏幕上只列出前面一部分，其余同类问题没有再逐条列出。',
  },
  'erb.expr-lexical': { name: '表达式有无法识别的字符', detail: '条件表达式里存在词法层面读不懂的内容。' },
  'erb.expr-syntax': { name: '表达式结构不对', detail: '条件表达式的括号、操作数或冒号写法不成立。' },

  /* --- 调用目标线（erb-parser `references.ts`；普查缺口①补齐，2026-11-07） --- */
  'erb.call-undefined': {
    name: '调用目标不存在',
    detail: '当前项目里没有这个函数名：把函数补上，或改成已有的名字。',
  },
  'erb.call-try-missing': {
    name: '可选钩子没定义',
    detail: 'TRY 系调用找不到这个函数时引擎照常运行，这一条不算缺陷；要用这段逻辑就把它写出来。',
  },

  /* --- 语义诊断线（erb-parser 实参 / 未定义名 / 内建实参 / 检查失败账） --- */
  'ERB_UNDEFINED_NAME': {
    name: '用了没定义的名字',
    detail: '这个名字既没有声明（全局与局部都不含它），也不是引擎认得的保留名。',
  },
  'ERB_ARITY_MISMATCH': {
    name: '实参少给了',
    detail: '这一处调用缺了没有默认值的必需实参，补上那一位才能取到值。',
  },
  'ERB_BUILTIN_ARGS': {
    name: '内建函数实参过多',
    detail: '这个内建函数不收这么多实参，多出的那几位不会传给函数。',
  },
  'ERB_BUILTIN_ARG_TYPE': {
    name: '内建函数实参类型不符',
    detail: '这一位的实参形态与该函数要求的不一致，新版引擎不再静默转换。',
  },
  'ERB_BUILTIN_ARG_RANGE': {
    name: '内建函数实参越界',
    detail: '这一位的字面量超出引擎硬限（如 GETBIT 位号 0..63），运行到这一行会直接报错。',
  },
  'ERB_DIAGNOSTICS_RULE_FAILED': {
    name: '这一类检查没跑成',
    detail: '检查本身出错，这一类结果本轮被跳过；请带上原码与文件反馈。',
  },

  /* --- LANE: fmt --- */
  'ERB_FORM_PLACEHOLDER_MISSING': {
    name: '格式占位符缺实参',
    detail: '格式串里的第 N 个占位符没有对应的实参，这一位运行时补默认空值；在格式串后面按序号补上实参。',
  },
  'ERB_FORM_PLACEHOLDER_EXTRA': {
    name: '实参没有被占位符引用',
    detail: '格式串用到的最大序号比实参个数少，多出的实参不会被任何 `%N%` 读到；核对占位符序号或删掉多余实参。',
  },
  'ERB_FORM_PLACEHOLDER_GAP': {
    name: '占位符序号断号',
    detail: '格式串引用了第 1 位和第 N 位，中间某一位没有被任何占位符引用；核对是不是漏写了占位符或实参错位。',
  },
  'ERB_FORM_PLACEHOLDER_INDEX': {
    name: '占位符序号非法',
    detail: '占位符序号从 1 开始（如 `%1%`）；写 0 或非数字序号引擎读不到对应实参。',
  },
  'ERB_LABEL_TARGET_MISSING': {
    name: '跳转标签未定义',
    detail: 'JUMP / GOTO / TRYJUMP / TRYGOTO 的目标标签在当前函数内找不到同名 `$标签`；核对标签名拼写，或标签定义在别的函数里。',
  },

  /* --- LANE: flow --- */
  'ERB_UNUSED_LOCAL_DIM': {
    name: '局部变量没被读取',
    detail: '这个函数内声明的局部 #DIM 变量一直没有被读取；别名、动态数组等间接写入形态本检查不判。',
  },
  'ERB_UNREACHABLE_CODE': {
    name: 'RETURN 后不可达',
    detail: '这条语句位于同层 RETURN 之后，直线执行到不了这里；跳转、异常、分支等汇合点本检查不判。',
  },

  /* --- LANE: type --- */
  'ERB_ASSIGN_STR_FROM_NUMBER': {
    name: '文字列变量赋了数值',
    detail: '声明为文字列的变量右边是整 / 浮点数值或数值变量；类型对不上，运行期不会再自动转换。',
  },
  'ERB_ASSIGN_NUM_FROM_STRING': {
    name: '数值变量赋了文字列',
    detail: '声明为数值的变量右边是闭合字符串字面量或文字列变量；类型对不上，运行期不会再自动转换。',
  },
  'ERB_ARITHMETIC_WITH_STRING': {
    name: '文字列参与数值运算',
    detail: '算术（- * / %）或位运算（& | ^ << >>）的操作数是文字列；这类运算只收数值，运行期类型不符。',
  },
  'ERB_COMPARE_CROSS_TYPE': {
    name: '数值与文字列跨类比较',
    detail: '比较两侧一侧数值、一侧文字列；同类比较才成立，跨类比较的结果不可靠。',
  },

  /* --- `.kojo` 结构层（CST 错误恢复）诊断（TSIT2-D；波浪线，不进问题面板） --- */
  'kojo.unclosed-block': { name: '块没有收盘', detail: '这一行开的块一直开到后面，没等到它该有的收束语句。' },
  'kojo.unterminated-string': { name: '台词引号没合上', detail: '这一句开了「却没等到」——右引号或行尾的续行写法缺一个。' },
  'kojo.unterminated-interp': { name: '插值花括号没合上', detail: '插值要写在同一行内，左右花括号都得有。' },
  'kojo.unexpected-token': { name: '这一行读不通', detail: '结构解析在这一行读不出成句的写法，通常是上一行缺了收束词、右引号或右花括号。' },

  /* --- ERB 结构层（CST 错误恢复 + 停用区配对；波浪线，悬浮里给码） --- */
  'erb.unclosed-block': { name: '块没有等到收束', detail: '这一行开的块一直开到文件结尾或函数边界，没等到它的收束语句（如 ENDIF）；请在收回缩进的那一行补上。' },
  'erb.unterminated-string': { name: '引号开了没合上', detail: '这一行的引号到行尾还没等到闭合；补上它，或改用 @" 续行把这一句接到下一行。' },
  'erb.unterminated-interp': { name: '插值花括号没合上', detail: '这一行的 { 到行尾还没等到 }；插值要写在同一行内，左右花括号都得有。' },
  'erb.unexpected-token': { name: '这一行读不通', detail: '结构解析在这一行读不出成句的写法，通常是上一行缺了收束词、引号或括号。' },
  'erb.unpaired-skip': { name: '停用区标记落单', detail: '[SKIPSTART] 没等到 [SKIPEND]，或出现了落单的 [SKIPEND]；停用区标记要成对写。' },

  /**
   * 工具链自身失败（`kojo2-problem-wiring.ts:119` / `kojo2-project-analysis.ts:121`
   * 两枚常量，上账在 `:597` / `:867`）——面板据此区分"稿子写错了"与"这一轮没算成"。
   */
  'kojo2/diagnostics-unavailable': {
    name: '诊断这次没跑成',
    detail: '工具链这一轮失败了（供方缺席或编译入口抛错）；本文件旧波浪线已清空，修好前不会自动恢复。',
  },
  'kojo2/project-analysis-failed': {
    name: '工程分析没跑成',
    detail: '这一轮工程级分析失败，结果可能缺项；请带上原码与出问题的文件反馈。',
  },

  /* --- 约定校验规则 id（同一张表供约定面板复用，避免第二份口径） --- */
  'erb.duplicate-function': { name: '函数重名' },
  'erb.variable-bounds': { name: '变量下标越界' },
  'erb.engine-line-checks': { name: '引擎词法与字面实参检查' },

  /* --- GOV: gov（治理码；标签落点刻意与上方三段 LANE 标记隔开，避免并发车道撞行） --- */
  'ERB_INVALID_SUPPRESS_DIRECTIVE': {
    name: '抑制指令写不出',
    detail: '行尾注释里的 kojo:ignore 指令有码名不认识或写法残缺；合法部分仍生效，按提示改对即可。',
  },
  'ERB_GOVERNANCE_SWITCH_ACTIVE': {
    name: '项目级关闭了部分检查',
    detail: '本项目在诊断治理里关闭了指定的码或规则；被关闭的检查不出现在此文件，改动清单见问题面板的治理读数。',
  },
});

/**
 * **排除台账**（码 → 一条一行理由）：确实该继续原样显示的码在此留名，不留白。
 *
 * 判据与 `eratw-adapter` 的族别名台账同一形态：全覆盖闸要求每条码**要么有中文名、要么
 * 在这张台账里且写明理由**，防"悄悄没登记"。当前**空集**——本仓所有上屏码都是机器标识符，
 * 没有任何一条是"作者要抄进 `.kojo` 的语法关键字"；将来若真出现，必须逐条答"为何必须给
 * 作者看原码"再加条目，不许整片豁免。
 */
export const DIAGNOSTIC_CODE_EXCLUSIONS: Readonly<Record<string, string>> = table<string>({});

/** 一条码的屏幕呈现：第一眼中文短名，原码逐字留在悬停 title。 */
export interface DiagnosticDisplay {
  /** 上屏文本（未登记的码回落原码——可见但不编造中文名） */
  readonly name: string;
  /** 原码（逐字；报障时贴的就是它） */
  readonly code: string;
  /** 悬停 title：原码（＋有说明时附说明）；已知码额外保留原码本身 */
  readonly title: string;
}

/**
 * 取一条码的呈现（纯函数，零 React / 零内核依赖，可单测）。
 *
 * 台账内的码 ⇒ 原样显示（`name` 就是 `code`）；表内没有的码 ⇒ 回落原码，
 * **绝不编造中文**——未登记的码是上游漏了表，该由全覆盖闸报错，而不是在这儿猜。
 */
export function diagnosticDisplay(code: string): DiagnosticDisplay {
  if (Object.prototype.hasOwnProperty.call(DIAGNOSTIC_CODE_EXCLUSIONS, code)) {
    return { name: code, code, title: code };
  }
  const label = DIAGNOSTIC_LABELS[code];
  if (!label) return { name: code, code, title: code };
  return {
    name: label.name,
    code,
    title: label.detail ? `${code}｜${label.detail}` : code,
  };
}
