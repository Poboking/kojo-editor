# BOARD.md — 在办看板

> **协议**：认领 = 写「认领：<主机> <日期>」；交付 = **删行**，回执（读数 + 取舍）写进提交信息。
> 报红格式：现象 + 复现 + 期望 vs 实际 + **屏上原样文案**；跨主机靠此表。
> **认领前先核实**（2026-10-31 立）：先 `node tools/board-audit.mjs` 过结构与引用，再**手动核两件机器核不了的事**——
> ① 判据现在还跑得出吗？（僵尸卡：判据早已全绿、行还挂着，CMD-NUL-BYTE 即如此）
> ② 判据依赖的架构事实还在吗？（过期判据：TUT-UGUIDE 写"默认档只认 v1"，而 LAU-3b-FLIP 已把 `.kojo` 让给 2.0）
> 不符就**先改卡再开工**，别照着过期判据做。
> **分支模型**：`dev`＝日常落地窄门，`main`＝发行版（发版才并入并打 tag）；批次分支从 `origin/dev` 起，落地 `git push origin HEAD:dev`；**永不** force 到 `dev`/`main`。

## 在办

|ID|任务|关键判据|状态|
|---|---|---|---|
|KW-35|表达式字符串槽加撇：`LOCAL'`/`LOCALS'`/`ARG'` 被 `ASSIGN_RE` 整族拒收 ⇒ 台词链上的字符串写读不进赋值表，可见性只能落 `unknown`|先用真语料量清带撇写法的条数与分布（对拍 `'=` 923 条）再定扩契约还是另开一族；硬红线＝逐码改前必须＝改后|WIP 封存（额度中断，未自证）· qoder 2026-11-03 · 快照 `a3110d72` · 分支 `b/qoder/1103-kw35-strslot`（已推远端）|
|KW-38|变量表悬停/复制：状态面板变量名一键复制 + 悬停显示取值来源|硬红线＝复制出去的内容与表里字面逐字相等（不许多空格 / 换行 / 引号）；判据先钉成会红的对拍再动实现|WIP 封存（未自证）· qoder 2026-11-03 · 快照 `1e2fe54d` · 分支 `b/qoder/1103-kw38-varcopy`（已推远端；车上临时探针已删，勿把探针读数当交付）|
|K2-RELEASE|R9 发布闸：core / eraTW / program / UI gate + STATE/BOARD 落账 + 双 typecheck / audit + 真机验收|eraTW 完整体验；反向回滚可用|待认领|
|K2-CORPUS-SOURCE|语料机无真实作者源：eraTW 4.980 基线盘 `.kojo` 0 份|发现 ≥1 份 `.kojo` 且状态 / 原因分类可读|可控夹具已接通（`fixtures/corpus-v1`：4 份 `.kojo1`，1 normalized-equal + 3 migration-unsupported）· 余真实作者语料 · qoder 2026-11-01|
|LAUNCH-P0-RESIDUE|P0 真壳验收余项：~10 MB fixture 复制进度 / 二次 `start` 报 `LAUNCHER_INSTANCE_BUSY` / 信任框后启动与篡改报 `TRUST_CHANGED` / 退出杀树 + 下次 `app-exit` / shared 实例夹具播种|全部在真壳（`debug-cli shell`）取证；⑤ 无人值守 ⇒ 宿主侧命令取证|待派|
|PERF-R6|快照链：关窗 / 关项目等 `storage.set` 落地|两条退出路径共用屏障；等不完也放行且明说；常态关闭不多等|余项：**真壳关窗取证**未跑 · 2026-10-31（强杀仍丢整轮）|
|ERBDIAG-GOV|**诊断治理**（2026-11-29 对标 IDEA 的 inspection 治理，新增）：① 单条抑制——行尾指令 + `Ctrl+.` 忽略，抑制清单随文件走；② 规则开关 + baseline——按码/按规则关闭，存量冻结成 baseline（形态照 `tools/audit-language.mjs` 的 baseline），新增即红；③ 严重度分档**沿用既有 D08**（在 `ERBDIAG-Q` 卡），本卡只做前两件|硬红线＝抑制/关闭**只影响被点名的那条码**，同文件 A/B 逐码对拍、其余码一字不变；每条码在开/关两态各有一条闸证明它真的会红（不许"关了也红"或"开了不红"）；抑制指令写错必须报「无法解析的抑制指令」，不许静默吞；baseline 内零红、baseline 外新增即红。理由：误报是这条线的历史主因（FORM 三连首版 239 条误报才收窄到 8 条），没有治理，任何新检查都只能被做成极端 fail-open ⇒ **本卡是 TYPE/FMT/FLOW 三卡「敢报」的前置**|认领：poboking 2026-11-29 · 三路池 · 车道 gov/fmt/flow/type/refac|
|ERBDIAG-FMT|**ERB 文本域两条硬缺口**（新增，投入产出最高）：① `PRINTFORM` 族 `%N%` 占位符与实参对账——`%N%` 集合 vs 实参个数/序号，含 `%N:M%` 宽度形与两种混用；② `GOTO`/`JUMP`/`TRYJUMP` 的 `$标签` 目标存在性——标签集索引里已有（与 `packages/plugins/erb-parser/src/completion.ts` 的 label 槽同源），只欠一条波浪线|①只报**全静态**形态（文本段与实参表都无变量拼接），真语料 A/B 把误报压到**个位数**才允许上屏（FORM 三连首版 239 条误报的教训）；②索引里没有标签集时**不报**（缺数据 ≠ 目标不存在），有集时零误报；两件都带「改前→改后」读数 + 回退即红证据|认领：poboking 2026-11-29 · 三路池 · 车道 gov/fmt/flow/type/refac · 可与 GOV 并行（②几乎零风险，可当治理链的验证样本）|
|ERBDIAG-TYPE|**类型检查推广**（新增，三步走；零件已在位、只是没组装）：① 赋值（`STRVAR = 数字` / `INTVAR = "字串"`）② 二元运算两侧 ③ 自定义函数实参与形参类型对位；另加实参档位解锁——`packages/plugins/erb-parser/src/arity.ts` 的 `missing-required` 从「只分类」改为可上屏。已有零件：`packages/plugins/erb-parser/src/builtins.ts` 的 `int/str/var/any` 参数位 + `ERB_BUILTIN_ARG_TYPE` 已在跑，变量类型表在 `#DIM` 族尺寸/类型真源，形参类型在声明侧|每步**只报可证常量形态**（字面量 / 类型已知的变量），fail-open 面逐条写进头注；三步各自独立可回退、互不依赖；新诊断走**新 code**，不复用既有码；每步带真语料误报读数（eraTW 4.980 基线盘）；回退即红。前置＝GOV 落地|认领：poboking 2026-11-29 · 三路池 · 车道 gov/fmt/flow/type/refac · 三步严禁同批落地|
|ERBDIAG-FLOW|**数据流三件套**（新增，IDEA Inspection 主力面、本仓为零）：① 未使用局部 `#DIM`（全函数零读才报，跨文件同名不猜）② 未赋值先读（函数内 definite assignment，只判可证路径）③ 不可达代码（`RETURN` 后同层语句；`TRYGOTO` 一族不建边，沿用既有保守口径）。**明记不做**：「未使用函数」不可证——引擎按名直调 `@SYSTEM_TITLE` 一类，删了就断流程|三条都必须「路径可证」，不可证即不报；真语料误报读数必须过（eraTW 4.980 基线盘）；回退即红；每条各配一条快修（并入 REFAC 卡）|认领：poboking 2026-11-29 · 三路池 · 车道 gov/fmt/flow/type/refac · 前置＝GOV|
|ERBDIAG-REFAC|**重构与呈现**（新增）：① 提取到新函数——选中行 → 生成 `@NEW_FUNC` + 改调用点（只读预览先行）；ERB 函数是最小复用单元，比「提取变量」值钱 ② 新诊断配快修——给 FMT/FLOW 的码各配一条 `Ctrl+.`（删多余实参 / 改标签名 / 删未使用声明），口径同 `packages/plugins/erb-parser/src/structure-fix.ts` ③ 调用层级（call hierarchy）——基于既有反向索引看「谁调我 / 我调谁」|①必须可逆（一次撤销回原状）且预览与落地逐字相等；②快修「改完复检为零」钉在测试里（与 structure-fix 同口径），不许「修完还红」；③只读、不建写、不产生诊断|认领：poboking 2026-11-29 · 三路池 · 车道 gov/fmt/flow/type/refac · 前置＝FMT / FLOW|
|ERBDIAG-Q|队列（滚动池）：已落 D01 名字尺统一 / D02 实参判据翻转 / D03 TRY 系语义 / D04 码注册+`source` / **D04a 诊断码闭环闸** / **D04b TRY 信息档** / D05 规则语料闸指纹化 / D06 文案规范与 M4 / D10 扫描覆盖轮转 / **D18 表达式腿只在真表达式位判**；**待派**：D04b 截断出声（`MAX_STRUCTURE_ISSUES=50` 的消费方补一句「还有 N 条没列出来」）· D08 严重度分档 · TRY 单行名单 5→8（引擎真源已是 8 单行 + 11 开块，注释仍写「九枚」）|取单纪律＝与在飞各路**文件所有权不相交**才派；每单交付必须带「改前→改后」读数 + 回退即红证据 + 「故意没做的口子」清单|2026-11-29 复核：旧三路 closure（D04a）/ exprpos（D18）/ tryinfo（D04b 前半）均已交付，状态不再挂「在跑」；余项待派。app 侧真 wasm 测试在 fork 复用下会撞 V8 Zone OOM（PITFALLS §249），拆文件治不了根，根治要 engine 层复用文法装载|

> 已交付 / 已裁决行的删行前快照见 `docs/expired/BOARD-DELIVERED-2026-11-29.md`；新回执只写 git 提交信息。

