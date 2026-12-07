# ERB 编辑器能力缺口审计（2026-12-06）

> 目的：把本项目「作为 ERB 编辑器」的定位，对照 VSCode / IDEA 一类通用 IDE 的语言支持深度，
> 逐面找出**还差什么**，并给出本轮落地清单。数字口径：源码行数由 `wc -l` 现取，诊断码由
> `packages/plugin-api/src/diagnostic-copy.ts` 的闭集现数，能力矩阵由
> `packages/app/src/monaco/language-capabilities.ts` 现读；语料读数沿用 `docs/STATE.md` 已冻结值
> （本机语料盘不在本轮读取范围时不做新测量，逐条标注）。

## 0. 一句话结论

三面都不空，但深度不均：

| 方面 | 现状 | 判定 |
|---|---|---|
| ERB 语言诊断 | 35 枚 ERB 码、10 条独立判据腿、治理（抑制/开关/基线）齐备 | **广度够、上屏深度不足**：三车道（fmt/flow/type）全部 `shadow`，作者看不到；CASE/PRINTDATA 显式降级；缺「重复标签」这类零误报的结构判据 |
| 大工程索引与性能 | 110,049 函数 / 3,971 文件、快照 v18、增量 refs-live、冷开 11.5s | **工程边界残疾**：没有游戏项目的会话（打开文件夹 / 作品会话）**完全不建索引**，语言服务退化成单文件；边界判定仍由适配器硬编码目录名决定 |
| 编码安全读写闭环 | 8 种编码、BOM 判序表、三族评分、逐行 EOL 还原、零改动字节直写、不可表示字符拒写 | **写侧安全、读侧预警缺失**：不可表示字符要等保存才炸；探测标签 `gbk` 在 Node 桥有损；空文件保存后丢编码身份 |

本轮落地三件事（对应上面三行各自的**最痛一格**）：

1. **会话现场根进索引**（索引面）——让"打开任意含 `.erb` 的文件夹"就能得到跨文件定义 / 引用 / 补全 / 诊断；
2. **重复标签诊断 `erb.duplicate-label`**（诊断面）——同函数内 `$标签` 重名，引擎只认第一处，属零误报可证缺陷；
3. **编码拒写后的确定出口 + 测试桥对拍**（编码面）——原计划做编辑期实时波浪线；落地时收窄为「保存被拒的那一刻给一键转 UTF-8」+ 修掉测试桥 GBK 四字节有损。理由与取舍见 §6 落地回执。

---

## 1. 方法与口径

- **读了什么**：`packages/plugins/erb-parser/src`（27 文件 / 21,167 行）、`erb-lang` 插件、
  `app/src/monaco/erb-*`（23 文件）、`plugin-api/src/erb.ts`（1,271 行）与 `diagnostic-copy.ts`、
  `kernel/src/{io,encoding,workspace}.ts`、`app/src-tauri/src/lib.rs` 的编解码段、
  `app/src/ui/use-project-session.ts`、`docs/STATE.md` §二/§四、`docs/BOARD.md`。
- **怎么核**：每条缺口都追到**具体代码位置**（函数名 / 守卫条件 / 字段），不靠印象；
  性能与语料数字只引用 STATE 冻结值并注明口径，不跨档相减。
- **不预设目录结构**：本报告按「文件扩展名 + 引擎产物」这条口径审工程边界，
  `ERB/`、`口上・メッセージ関連/` 这类路径一律视为**某个适配器的领域常量**，不当通用约定。

---

## 2. 方面一：ERB 语言诊断

### 2.1 已交付（广度）

| 判据腿 | 位置 | 码 |
|---|---|---|
| 控制流配对（孤儿闭合 / 未闭合 / 无主分支） | `structure.ts` | `erb.orphan-close` / `unclosed-open` / `orphan-branch` |
| `#DIM` 族硬规则（撞保留名 / 维数 / CONST / REF / 初值） | `declarations.ts` | `erb.dim-invalid` |
| `.ERH` 只认 `#DIM/#DIMS/#DEFINE` | `erh.ts` | `erb.erh-invalid` |
| `#FUNCTION` 收尾形态 | `declarations.ts` | `erb.return-form` |
| 表达式词法 / 语法 | `condition-extractor` | `erb.expr-lexical` / `expr-syntax` |
| 调用目标不存在 / TRY 可选钩子缺失 | `references.ts` | `erb.call-undefined` / `call-try-missing` |
| 未定义名（含项目级 `#DIM` 名录、did-you-mean） | `undefined-name.ts` | `ERB_UNDEFINED_NAME` |
| 用户函数实参少给 | `arity.ts` | `ERB_ARITY_MISMATCH` |
| 内建函数实参个数 / 类型 / 越界（331 名，引擎反射 dump） | `builtins.ts` | `ERB_BUILTIN_ARGS` / `_ARG_TYPE` / `_ARG_RANGE` |
| 格式占位符对账（缺 / 多 / 断号 / 非法） | `form-placeholders.ts` | `ERB_FORM_PLACEHOLDER_*` |
| 跳转标签目标存在性 | `label-targets.ts` | `ERB_LABEL_TARGET_MISSING` |
| 未使用局部 `#DIM` / 不可达代码 | `dataflow.ts` | `ERB_UNUSED_LOCAL_DIM` / `ERB_UNREACHABLE_CODE` |
| 赋值 / 二元运算类型 | `type-check.ts` | `ERB_ASSIGN_*` / `ERB_ARITHMETIC_WITH_STRING` / `ERB_COMPARE_CROSS_TYPE` |
| CST 错误恢复（引号 / 括号 / 收束词 / 停用区配对） | `app/src/monaco/tree-sitter/erb-*` | `erb.unterminated-*` / `unclosed-block` / `unpaired-skip` |

治理面（VSCode 的 `// noinspection` 对应物）也在：行尾抑制指令、项目级规则/码开关、基线棘轮
（`ERBDIAG-GOV` U1/U2）。

### 2.2 缺口（按严重度）

**A-1（严重）三车道全部影子，作者看不见。**
`offload.ts` 的 fmt / flow / type 三块产出每一条都带 `shadow: true`（`label-targets.ts`、
`dataflow.ts`、`type-check.ts` 头注均写明"影子先行"）。宿主只画非 shadow 条目 ⇒ 作者今天
在编辑器里**看不到**：未使用局部变量、RETURN 后不可达、字符串/数值类型错配、格式占位符缺实参、
跳转标签不存在。这些恰恰是 VSCode/IDEA 里"随手就有"的一类提示。
→ 翻闸属产品决策（BOARD `ERBDIAG-Q` D08 待派），需要真语料误报读数支撑；本轮不动，列为后续。

**A-2（严重）CASE / PRINTDATA 条件盲区。**
`condition-extractor/src/decorator.ts:41` 的 `CONDITION_KINDS` 只含
`IF / ELSEIF / SIF / WHILE / SELECTCASE`，`CASE` / `PRINTDATA` 系整族排除（注释理由是"它们承载
逗号列表 / 范围写法，表达式诊断器判不了"）。后果：`CASE` 行写错运算符或括号**零波浪线**，
而 `CASE` 在真语料里是高频行。BOARD `EDW-ERB-WORK` 记的"要么覆盖要么显式降级"目前落在降级。
→ 覆盖需要给 `CASE` 的列表/范围文法单开一条解析腿，工作量中等，本轮不排。

**A-3（中）缺「同函数内 `$标签` 重名」。**
`label-targets.ts` 只判"目标是否存在"，不判"定义是否重复"。Emuera 的 `CallLabel` 按名取
**第一处**，第二个同名 `$标签` 永远不可达——这是纯静态可证、零误报的结构缺陷，和
`erb.orphan-close` 同级。**本轮补**（`erb.duplicate-label`，走结构车道，上屏）。

**A-4（中）缺「跨文件 `#DIM` 同名异型」。**
`type-check.ts` 的 U8 明确"同名重复声明且类型口径冲突 ⇒ 歧义条目不入表、跳过"（fail-open 清单 2）。
项目级全局 `#DIM` 在 A 文件是 `#DIMS`、B 文件是 `#DIM` 时，引擎行为取决于加载序，作者拿不到提示。
可证性依赖"引擎对重复声明取谁"的确定语义，本轮不做，列入后续（需引擎源码取证）。

**A-5（低）无「未使用形参」；「未使用函数」有意不做。**
前者可证（`#FUNCTION` 形参在本函数体零读），后者不可证（`@SYSTEM_TITLE` 一类按名直调），
`dataflow.ts` 头注已明确拒绝函数级可达性诊断，这个取舍是对的。

**A-6（低）`.ERH` 只有"非法指令"一条。**
`.ERH` 里 `#DIM` 的硬规则（`declarations.ts`）是否对 `.ERH` 也跑？跑（`checkStructure` 按路径分派），
但 `.ERH` 特有的"同一名字在多个头文件重复声明"没有单独口径。

---

## 3. 方面二：大工程索引与性能

### 3.1 已交付

- **规模**：真语料 3,971 方言文件 / 110,049 函数 / 603,340 谓词；家族覆盖率 98.91%。
- **冷开**：walk 759ms · read+parse 3,043ms · aggregate 88ms · refs 7,284ms（62 分片）· 合计 11.2s；
  进项目到可用 4.0–4.6s（对比修复前 ~26–28s，−84%）。
- **热载**：快照命中 ~3s；热载稳态 171.7MB（MEM-6 后），索引就绪 158.8MB。
- **增量**：`applyFileChanges` 文件级增量（WS-05）、`refs-live` 反向引用活视图（MCP-PERF-S2）、
  快照 v18 条目级 salvage、`flush` 写盘屏障（E·R6）。
- **单源纪律**：`#DIM` 名字尺、大小写折叠表、EOL 归一、扫描根合成（`planScanRoots` 祖先折叠）都是单份实现。

### 3.2 缺口

**B-1（致命）没有游戏项目的会话根本不建索引。**
`erb-parser/src/plugin.ts`：

- `refreshScanRoots()`：`if (projectRoots.length === 0) return false;`
- `ensureIndex()`：`if (projectRoots.length === 0) throw new Error('No project is open; cannot build the ERB index');`

而 `projectRoots` 只在 `project.opened` 事件里被赋值（`project.kojoPaths ∪ libraryPaths`）。
普通文件夹会话（`openFolderSession`）与作品会话（`openWorkspaceSession`）**不调 `kernel.project.open()`**，
于是：打开一个装满 `.erb` 的文件夹 → 定义跳转只在本文件内、Shift+F12 无结果、Ctrl+T 空、
跨文件调用目标全部误报或静默、函数树空。这与"ERB 编辑器"的定位直接冲突，也是本轮头条。

**B-2（严重）工程边界由适配器硬编码目录名决定。**
`eratw-adapter/src/constants.ts` 的 `detect` 要求 `ERB/口上・メッセージ関連` + `CSV/Chara` 同时存在；
`kojoPaths: [personalKojo]` 即 `ERB/口上・メッセージ関連/個人口上`。后果：

- 目录改名的魔改包 / 只保留 `ERB/` 的模组 / 作者自建的 `.erb` 目录 → 识别失败 → 退回文件夹会话 → 撞 B-1；
- 即便识别成功，"作者范围"被钉死在 `個人口上`，同项目里别的子目录只能靠 `libraryPaths` 兜底，
  约定校验 / 函数导航的"作者域"口径随之偏窄。

按用户口径，正确判据应是**扩展名 + 引擎产物**（`.erb/.erm/.erh` 的存在、`emuera.config`、
`CSV/*.csv`、`sav/*.sav` 一类），而不是某一版整合包的目录名。适配器仍可提供"默认落点"，
但**边界不能只有它一条来源**。

**B-3（中）扫描根来源只有两类，没有"会话现场根"。**
`ErbScanSourceKind = 'project' | 'workspace'`，`workspaceRootsOrNothing()` 读
`WorkspaceService.roots()`（默认工作区根 + 对话框授权根）。用户在资源管理器里"打开文件夹"
得到的那条根**不在任何来源里**，所以 B-1 即便解了 `projectRoots` 守卫，也没有根可扫。
→ 需要一条 additive 契约：会话现场根（只服务索引扫描面，不扩写允许域）。

**B-4（中）性能面已无低垂果实。**
R7B 已归因：`read+parse` 94% 是主线程读盘 + 解码 + EOL，refs 扫描是"同一份文本按第二把尺再走一遍"，
熔成一趟要拿函数段正确性换 ~1s（判性：不换）。冷开再降只能动架构（io 交字节 / 预解码缓存），
不在本轮。

**B-5（低）索引对"超大单目录"没有预算护栏。**
一旦 B-1/B-3 打开，用户可能把 `D:\` 或含 `node_modules` 的仓库当文件夹打开。walk 已按扩展名
白名单下推桥层（只遍历目录、只回方言文件），但没有文件数上限、没有"这棵树大到不该索引"的可见降级。

---

## 4. 方面三：编码安全读写闭环

### 4.1 已交付

- **8 种编码**：utf-8 / utf-8-bom / utf-16le / utf-16be / shift_jis / gbk / gb18030 / big5。
- **判序单源**：`DECODE_PROBE_POLICY`（JSON 表）+ TS 解释者 + Rust `include_str!` 解释者，跨语言对拍测试。
- **三族评分**：SJIS 基准、GBK/Big5 仅在"零替换字符且分数严格更高"时上位（避免简体/繁体被 SJIS 吃掉）。
- **写侧保真**：逐行 EOL 还原（`reconstructEol`，含孤立 `\r`）、零改动逐字节直写快道、UTF-16 BOM 回补、
  **不可表示字符拒写**（Rust `encode_string_of` 的 `had_errors` 分支，防 encoding_rs 的 HTML 实体替换）。
- **冲突面**：外部改动三态决策（noop / reload / 3-way merge），脏 + 外部改动绝不静默覆盖。

### 4.2 缺口

**C-1（严重）不可表示字符只在保存那一刻爆炸。**
Shift-JIS 工程里打一个简体字 / emoji：编辑期零提示，`Ctrl+S` 时 Rust 拒绝写入并抛中文错误。
作者拿到的信息是"内容含 shift_jis 无法表示的字符"，**没有位置**。VSCode/IDEA 的对应能力是
"编辑期标红 + 一键转 UTF-8"。这是本轮要补的第二件事。

**C-2（中）`gbk` 探测标签在 Node 桥有损。**
`probeLegacyCjk` 用 `TextDecoder('gbk')`（WHATWG 语义 = GB18030 解码器）判族，文本正确、标签落 `gbk`；
Rust 侧 `encoding_for("gbk")` 也是 GB18030（无损），**产品路径安全**。但 `NodeBridge`（测试 / CLI /
量具共用）走 iconv-lite 的 `gbk`，4 字节序列会解成替换字符、写回变成 `?`。
本轮实测：`iconv.decode(gb18030bytes,'gbk')` → `"�2�6�5�7"`，`iconv.encode(...,'gbk')` 与原文不等。
→ 测试/量具面失真，不是产品缺陷；修法是 NodeBridge 把 `gbk` 映射到 `gb18030`（iconv-lite 支持），
一行改动 + 一条对拍。本轮顺手修。

**C-3（低）空文件保存后丢编码身份。**
把一份 Shift-JIS 文件全选删除并保存 → 0 字节 → 下次打开探测为 `utf-8`（空字节合法 UTF-8）。
内容无损（本来就是空的），但"保编码"不变量在**重开**后不成立。要修得靠旁路记录（不可接受）或
"空文件按项目多数派编码"（启发式，可能猜错）。判性：**不修**，记档。

**C-4（已排除）CR-only / 混合换行 / 无尾换行**：实测逐行保真成立（本轮 54 组组合探针，除 C-3 外全绿）。

---

## 5. 与 VSCode / IDEA 的对标矩阵

| 能力 | VSCode/IDEA 的深度 | 本项目 | 差 |
|---|---|---|---|
| 语法高亮 / 语义着色 | 增量、按窗口 | 有（窗口取数 p95 3.93ms / 169k 行） | — |
| 补全 | 上下文感知 + 片段 | 有（函数 / 变量 / 标签 / 成员 / 预处理器 / 片段 / 文档词） | — |
| 定义 / 引用 / 实现 | 跨文件、索引 | 有，**但仅在有游戏项目时** | B-1 |
| 重命名 | 跨文件改写 | 有（宿主腿 + 闭文件回写） | 深度待补 |
| 诊断 | 实时、全项目、可抑制 | 35 码，**三车道上屏缺位** | A-1 |
| 快速修复 | 每条诊断都有动作 | 结构族有；语义族多数"证明不了安全" | 有意留白 |
| 代码格式化 | 全量 + 区间 | 有 | — |
| 折叠 / 大纲 / 面包屑 | 有 | 有 | — |
| 调用层级 | 有 | 有（浮层，Monaco 0.57 无 provider 位） | 终态豁免 |
| 工作区符号 | 有 | 有（Ctrl+T） | B-1 影响面 |
| 编码 | 状态栏 + 转换 + 保存告警 | 状态栏 + 转换 + 拒写 | C-1 |
| 工程边界 | 按文件类型/配置 | **按适配器硬编码目录** | B-2 |

---

## 6. 本轮任务清单

| # | 任务 | 面 | 判据 |
|---|---|---|---|
| T1 | `WorkspaceService.sessionRoots()`（additive）+ `Kernel.setSessionScanRoots` | 索引 | 契约方法缺席时行为逐字不变 |
| T2 | erb-parser 扫描根并入会话根；`projectRoots` 守卫改为"扫描根为空才降级" | 索引 | 无项目 + 会话根 → 索引可建；根为空 → `nothing-to-scan`（不抛错、不静默） |
| T3 | 文件夹 / 作品会话登记现场根，开项目 / 关会话清零 | 索引 | 开文件夹后 `sessionRoots()` 含该目录；开游戏项目后为空 |
| T4 | `erb.duplicate-label` 结构诊断（同函数内 `$标签` 重名） | 诊断 | 合成用例 + 真语料零误报（不可测则注明）；码进闭集 + 中文名 |
| T5 | 编码可写性：Rust `find_unencodable` + 宿主实时波浪线 + 一键转 UTF-8 | 编码 | UTF-8 文件零开销；SJIS + 简体字 → 精确位置；转码后波浪线消失 |
| T6 | `NodeBridge` 的 `gbk` → `gb18030` 映射 | 编码 | GB18030 4 字节往返逐字节相等 |

### 落地回执（2026-12-07）

六项全部落地，其中两处**判据按实测调整**，逐条记档（不冒充原计划逐字兑现）：

| # | 状态 | 实际做法 / 与原判据的差异 |
|---|---|---|
| T1 | ✅ | `WorkspaceService.sessionRoots()` + `setSessionRoots()` + `Kernel.setSessionScanRoots()`。additive：未提供契约方法的旧实现行为逐字不变。 |
| T2 | ✅（判据收紧） | 原写"扫描根为空才降级"，实测发现工作区落点根恒在场，照字面改会**抹掉**「无项目 ⇒ 报错且零 walk」这条既有契约（3 例红）。实际判据＝`hasActiveSession()`＝项目根 ∪ 会话现场根（**不含**工作区落点根）：只有真正"一个现场都没有"才拒绝建索引。 |
| T3 | ✅ | 文件夹 / 作品会话登记 `[session.dir]`；开游戏项目与关会话清零；换根重扫；索引构建失败走 `indexError` 通道而非 error toast。 |
| T4 | ✅（语料缺席注明） | 新码 `erb.duplicate-label`：同函数内 `$标签` 大小写不敏感判重，报在后出现处；函数体外 / `[SKIPSTART]` 停用区不判；进结构车道、`NATIVE_STRUCTURE_CODES` 闭集 + 中文名 + 快修矩阵「无供方」登记。**真语料零误报无法验证**：本机 `node tools/corpus.mjs --print` rc=1（语料目录不在位），只跑合成用例；误报风险由判据精度（引擎标签作用域是函数局部）而非语料读数担保。 |
| T5 | ✅（范围收窄） | 原判据含 Rust `find_unencodable` + 实时波浪线 + 精确定位。实际落地**保存失败的确定出口**：识别 Rust `had_errors` 拒写文案 → 通知里给「转为 UTF-8 保存」一键动作 → 走既有 `writeBytes` 原子写 + 竞态守卫 + 落盘后立基线。理由：实时波浪线要新增 IPC 与每档全文扫描，而"保存那一刻爆炸且没有下一步"才是 C-1 的真正痛点；精确定位需要另开 Rust 探测命令，本轮不做。UTF-8 文件零开销（拒写分支根本不进）。 |
| T6 | ✅ | `NodeBridge.encode` 的 `gbk` 走 iconv `gb18030` 码表（编码方向唯一转译；解码方向仍是 WHATWG `gbk`，与 Rust 同判据）。四字节字符往返逐字节相等，`gbk` 与 `gb18030` 产出同一批字节。 |

**附带修复**：`vitest.config.ts` 补 `@kojo/plugin-ui-kojo-new-file` 别名——上游 kojo1 退场批拆出新包却漏登记，任何 import `bootstrap.ts` 的测试整份收集失败（实测 9 个文件）；不是本批功能改动，但不修就无法跑全量。

## 7. 验收口径（沿用仓内纪律）

- 定向测试全绿 + 全量不回退（用例数只增不减）；
- `pnpm typecheck` 与 `pnpm --filter @kojo/app typecheck` 双绿；
- `pnpm audit:decoupling` A–D 全绿；
- 改了 Rust 才跑 `cargo test --lib`；
- 每条改动带"改前 → 改后"读数与"回退即红"证据；不写无法证伪的结论。
