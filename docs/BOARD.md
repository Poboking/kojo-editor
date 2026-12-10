# BOARD.md — 在办看板

> **协议**：认领 = 写「认领：<主机> <日期>」；交付 = **删行**，回执（读数 + 取舍）写进提交信息。
> 报红格式：现象 + 复现 + 期望 vs 实际 + **屏上原样文案**；跨主机靠此表。
> **认领前先核实**（2026-10-31 立）：先 `node tools/board-audit.mjs` 过结构与引用，再**手动核两件机器核不了的事**——
> ① 判据现在还跑得出吗？（僵尸卡：判据早已全绿、行还挂着，CMD-NUL-BYTE 即如此）
> ② 判据依赖的架构事实还在吗？（过期判据：TUT-UGUIDE 写"默认档只认 v1"，而 LAU-3b-FLIP 已把 `.kojo` 让给 2.0）
> 不符就**先改卡再开工**，别照着过期判据做。
> **分支模型**：`dev`＝日常落地窄门，`main`＝发行版（发版才并入并打 tag）；批次分支从 `origin/dev` 起，落地 `git push origin HEAD:dev`；**永不** force 到 `dev`/`main`。

## 在办

- 认领：HOMEJIA-MAYBE 2026-12-05（b/doubao/1205-drop-kojo1，彻底删除 kojo1 收尾批次：测试层 / 守门测试 / 文档 / 全量验收；提交回执由父代理写入提交信息，本轮不 commit）

|ID|任务|关键判据|状态|
|---|---|---|---|
|EDW-ERB-WORK|P1 ERB 工作流收口：提取到新函数展示 preview diff 与拒绝原因；CASE/PRINTDATA 条件盲区；U10 前置作用域化类型事实；ERBDIAG-Q 余项沿用现有卡|重构动作先出 diff 再落地且单撤销；拒绝原因可见；CASE/PRINTDATA 要么覆盖要么显式降级；局部 dim / 形参 / 全局 / REF / 数组槽事实可测；ERBDIAG-Q 的 D04b/D08/TRY 注释按现有卡交付|在办：HOMEJIA-MAYBE 2026-12-01（核实结论：D04b 截断出声 / 提取函数预览（2026-11-29 refac 批）/ CASE-PRINTDATA 显式降级**均已在册且有测试**（读数见提交回执）；余：U10 作用域化事实（需引擎真源与语料）；TRY 名单口径已按引擎真源改正（11 开块 + 8 单行，含 sugar 动词表补齐与注释纠正，2026-12-01 P6）；分支 `b/homejia/1201-edw-p6`）|
|EDW-POLISH|P1/P2 编辑器生产力补齐：用户片段设置页、同区冲突 Merge Editor、自动保存失焦/窗口切换、设置导入导出与工作区覆盖、命令模糊匹配；二维分屏与完整键位模型后置|片段可增删改且热刷新；冲突逐块接受 incoming/current/both；autosave 新档不覆盖未决冲突；设置可导入导出且同项目偏好可复现；命令缩写可命中；二维分屏 / when 键位另卡不混做|在办：HOMEJIA-MAYBE 2026-12-01（已落：自动保存「切窗口」档（两枚开关四档）/ 设置导入导出（严格校验+逐条跳过+回执）；核实：命令模糊匹配早已在册（30 例）；已落（2026-12-01 P6）：片段设置页（增删改 + 保存即热刷新，走 SettingsSectionId 新增 `snippets` 节、懒边加载）/ Merge Editor（冲突逐块接受 current/incoming/both，命令「解决合并冲突」+ 纯模型 `merge-conflict.ts`）；已落（2026-12-01 P7，owner 拍板口径）：工作区覆盖——per-project **稀疏覆盖**（首批 5 键 / 6 项：缩进、空白符、折行、缩略图、行高），本机存储按**规范化项目根**隔离、不写项目目录，设置页「跟随全局 / 仅本项目」，取消覆盖＝删记录；分支 `b/homejia/1201-edw-p7`）|
|KW-35|表达式字符串槽加撇：`LOCAL'`/`LOCALS'`/`ARG'` 被 `ASSIGN_RE` 整族拒收 ⇒ 台词链上的字符串写读不进赋值表，可见性只能落 `unknown`|先用真语料量清带撇写法的条数与分布（对拍 `'=` 923 条）再定扩契约还是另开一族；硬红线＝逐码改前必须＝改后|WIP 封存（额度中断，未自证）· qoder 2026-11-03 · 快照 `a3110d72` · 分支 `b/qoder/1103-kw35-strslot`（已推远端）|
|KW-38|变量表悬停/复制：状态面板变量名一键复制 + 悬停显示取值来源|硬红线＝复制出去的内容与表里字面逐字相等（不许多空格 / 换行 / 引号）；判据先钉成会红的对拍再动实现|WIP 封存（未自证）· qoder 2026-11-03 · 快照 `1e2fe54d` · 分支 `b/qoder/1103-kw38-varcopy`（已推远端；车上临时探针已删，勿把探针读数当交付）|
|K2-RELEASE|R9 发布闸：core / eraTW / program / UI gate + STATE/BOARD 落账 + 双 typecheck / audit + 真机验收|eraTW 完整体验；反向回滚可用|待认领|
|K2-CORPUS-SOURCE|语料机无真实作者源：eraTW 4.980 基线盘 `.kojo` 0 份|发现 ≥1 份 `.kojo` 且状态 / 原因分类可读|可控夹具已接通（`fixtures/corpus-v1`：4 份 `.kojo1`，1 normalized-equal + 3 migration-unsupported）· 余真实作者语料 · qoder 2026-11-01|
|LAUNCH-P0-RESIDUE|P0 真壳验收余项：~10 MB fixture 复制进度 / 二次 `start` 报 `LAUNCHER_INSTANCE_BUSY` / 信任框后启动与篡改报 `TRUST_CHANGED` / 退出杀树 + 下次 `app-exit` / shared 实例夹具播种|全部在真壳（`debug-cli shell`）取证；⑤ 无人值守 ⇒ 宿主侧命令取证|待派|
|PERF-SNAPSHOT-BIN|热快照二进制化 + 消除 walk：JSON 快照改紧凑二进制/结构化克隆形态，持久化文件 stat 清单并用 watcher 增量失效，热轮不再遍历 4258 份文件|同一真语料热轮：命中快照后 `walkDir` 计时为 0（或被 watcher 增量替代且计时量级归零）；热开目标 <1s。**浏览器端新基线（PERF-SNAPSHOT-HIT 交付后）**：全链 4.7s = 索引 2.9s（walk 1917ms + 快照 get 469ms / coerce 295ms）+ 校验 3.8s（装载 909ms）+ 条件 4.7s（装载 1759ms）；诊断结论与 JSON 版逐项对拍相等，改前→改后读数写提交信息|认领：WORKBUDDY 2026-12-08（分支 `b/workbuddy/1208-perf`；前置三套命中已核验：index 4258/4258、lint 9/9、condition 4258/4258）。**阶段一已交**：固定键双快照一趟预取，全链 4.7s→3.3s（lint+condition 两趟 IPC 802+921ms 并成一趟 914ms），存储域 23 例 + 调试宿 63 例 + 双 typecheck + 全量 19048 passed / 1 判据过期已改；**阶段二已交**：index 快照读与 walk 并行，全链 3.3s→2.64s（index 1.52s / 快照 get 0ms / coerce 258ms / reused 4258/4258），typecheck + 全量 19050 passed / 150 skipped；**阶段三已交**：预取阶段完成逐键 `yield + JSON.parse`，消费方只拿三态；两轮热开 2.02s / 2.28s，lint get 1225→144–156ms、condition get 309→6–7ms，index 仍 4258/4258；**阶段四已交（真壳取证批）**：① `debug-cli shell` 通道修复——沙箱化宿主里 WebView2 渲染器进程被进程准入拦死（CDP 页面 URL 恒空、Page.navigate 超时），shell 起壳注入 `--no-sandbox` 后真壳 CDP 首次全通；② 真壳双重索引废除——目录对话框应答触发的无项目根响应式整扫（真语料 4835 文件全量解析 24.2s + refs 4.4s，收尾守卫必丢结果=纯浪费）加**协作式取消**：被取代构建在解析段入口停手（实测 4835 walked / 320 parsed / 6.8s，refs 1ms），workspace-index-roots 新增零读盘判据用例；真壳热开 cascade = index 1610ms / 校验 1821ms / 条件 1814ms，reused 4262/4258 口径不变；真壳冷开 index 16.5s（web 宿同语料 40.65s）；余 `walk 1.1–1.6s` 未达 <1s 判据，继续|
|PERF-R6|快照链：关窗 / 关项目等 `storage.set` 落地|两条退出路径共用屏障；等不完也放行且明说；常态关闭不多等|余项：**真壳关窗取证**未跑 · 2026-10-31（强杀仍丢整轮）|
|ERBDIAG-Q|队列（滚动池）：已落 D01 名字尺统一 / D02 实参判据翻转 / D03 TRY 系语义 / D04 码注册+`source` / **D04a 诊断码闭环闸** / **D04b TRY 信息档** / D05 规则语料闸指纹化 / D06 文案规范与 M4 / D10 扫描覆盖轮转 / **D18 表达式腿只在真表达式位判**；**待派**：D04b 截断出声（`MAX_STRUCTURE_ISSUES=50` 的消费方补一句「还有 N 条没列出来」）· D08 严重度分档 · ~~TRY 单行名单 5→8~~（**已交付 2026-12-01 P6**：11 开块 + 8 单行，sugar 动词表补齐、注释口径纠正为「开块十一枚」）|取单纪律＝与在飞各路**文件所有权不相交**才派；每单交付必须带「改前→改后」读数 + 回退即红证据 + 「故意没做的口子」清单|2026-11-29 复核：旧三路 closure（D04a）/ exprpos（D18）/ tryinfo（D04b 前半）均已交付，状态不再挂「在跑」；余项待派。app 侧真 wasm 测试在 fork 复用下会撞 V8 Zone OOM（PITFALLS §249），拆文件治不了根，根治要 engine 层复用文法装载|

> 已交付 / 已裁决行的删行前快照见 `docs/expired/BOARD-DELIVERED-2026-11-29.md`、`docs/expired/BOARD-DELIVERED-2026-11-30.md`；新回执只写 git 提交信息。

