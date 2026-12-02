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
|AESTHETICS-1|美学优化批（用户任命组长）：①欢迎页改编辑器内虚拟标签 `kojo://welcome` ②EDW 面板族视觉统一 ③可复用美学资产层（token/动效/焦点/层级/密度）④五路轮转池|阶段一判据＝`docs/AESTHETICS-PLAN.md` 的契约 ADR-AESTH-001 与五车道清单；阶段二判据＝§4.9 全绿 + 五主题截图矩阵 + ps10 不回退（改前 203 文件 / 3,720,393 B / 余 7,479 B）+ 双 typecheck + audit|阶段一已交（方案 + 契约 + 清单）· 阶段二批次 0 已交 2026-12-02（L1/L4 两路，落 `dev`）：ps10 **203 文件 / 3,672,133 B**（改前 3,720,393 B，**−48,260 B**，余量 7,479 B → **55,227 B**）；虚拟标签契约 `kojo://welcome`（`virtual-tabs.ts` 冻结表 + `welcome-tab.ts` 两枚纯函数，17 例，**本批只落契约不接线**）；语义 token 三族 `--surface-panel` / `--row-*` / `--badge-*`（tokens +35 行、五主题各 +32 行，`aesthetic-tokens.test.ts` 14 例）；定向 7 文件 **143 例全绿** · 双 typecheck rc=0 · audit A–D ✅32 插件。**批次 1 已交（2026-12-02，欢迎页真进标签栏）**：`kojo://welcome` 当普通标签渲染（TabBar 显示「欢迎」、可关、不持久化），关掉即落 VSCode 式空态水印（`kojo` 居中 + 快步行 + 键位列），命令面板 `workbench.welcome` 可重开；形态 2 视觉＝去底纹 / 去卡片 / 左贴齐 / 动作摊成行；定向 **190 例全绿**；ps10 **205 文件 / ≈3,589 KB**（文件闸 203→205，两枚纯模块归因写进测试注释，KB 闸不动）。**批次 2 已交（2026-12-02，遗留清扫）**：标签栏键盘面（roving tabindex + ←/→/Home/End 切激活且焦点跟随，真壳实测）、虚拟标签右键菜单只留关闭族、`ps5-editor-tiers` 既存红按 EDW-P7 改名跟随（判据跟改名非放水）、两处 `:focus-visible` 收回 `--focus-ring`、`tree-root-tag` 去 `#7ec699` 死回退；定向 16 文件 **324 例全绿** · app typecheck rc=0 · audit A–D ✅32 插件。**余**：L3 面板族（审计结论：5 个 EDW 面板 TSX 零硬编码色，唯一越界已清）/ L5 最近项目「行化」未做 / L2 拖拽细分档未做（虚拟标签本身冻结为不可拖、不可钉）（认领：HOMEJIA-MAYBE 2026-12-02，分支 `b/aesthetics/1202-land`）|
|EDW-P0-AUTH|P0 普通文件/文件夹显式授权闭环：打开文件即进编辑器，只读态提供「允许编辑此文件夹」，授权只落用户所选非游戏目录；统一欢迎页 / 状态栏 / 保存提示文案|独立文件父目录会话与 `requestReauth` 两条现有死胡同改到可授权；打开→编辑器→授权→Ctrl+S 保存全链路真机走通；游戏根 / 存档 / 附加根越权用红测钉死；欢迎页不再出现「任意文件夹都能直接编辑」与「不会自动授予写权限」并存|在办：HOMEJIA-MAYBE 2026-12-01（EDW 系列 P0 先行，分支 `b/homejia/1201-edw-p0`）|
|EDW-P0-ONBOARD|P0 首启非阻塞：移除 welcome 相位强制「开发者的碎碎念」模态，改 Help/About 或可关闭横幅；首次启动直接 Start Page|无 seen 标记的首次启动可立即点打开文件 / 文件夹；DevNote 仍可从 About/帮助访问；welcome 冒烟与截图判据更新|已认领：HOMEJIA-MAYBE 2026-12-01（EDW 系列，P0 交付后接；分支 `b/homejia/1201-edw-p0`）|
|EDW-ERB-WORK|P1 ERB 工作流收口：提取到新函数展示 preview diff 与拒绝原因；CASE/PRINTDATA 条件盲区；U10 前置作用域化类型事实；ERBDIAG-Q 余项沿用现有卡|重构动作先出 diff 再落地且单撤销；拒绝原因可见；CASE/PRINTDATA 要么覆盖要么显式降级；局部 dim / 形参 / 全局 / REF / 数组槽事实可测；ERBDIAG-Q 的 D04b/D08/TRY 注释按现有卡交付|在办：HOMEJIA-MAYBE 2026-12-01（核实结论：D04b 截断出声 / 提取函数预览（2026-11-29 refac 批）/ CASE-PRINTDATA 显式降级**均已在册且有测试**（读数见提交回执）；余：U10 作用域化事实（需引擎真源与语料）；TRY 名单口径已按引擎真源改正（11 开块 + 8 单行，含 sugar 动词表补齐与注释纠正，2026-12-01 P6）；分支 `b/homejia/1201-edw-p6`）|
|EDW-POLISH|P1/P2 编辑器生产力补齐：用户片段设置页、同区冲突 Merge Editor、自动保存失焦/窗口切换、设置导入导出与工作区覆盖、命令模糊匹配；二维分屏与完整键位模型后置|片段可增删改且热刷新；冲突逐块接受 incoming/current/both；autosave 新档不覆盖未决冲突；设置可导入导出且同项目偏好可复现；命令缩写可命中；二维分屏 / when 键位另卡不混做|在办：HOMEJIA-MAYBE 2026-12-01（已落：自动保存「切窗口」档（两枚开关四档）/ 设置导入导出（严格校验+逐条跳过+回执）；核实：命令模糊匹配早已在册（30 例）；已落（2026-12-01 P6）：片段设置页（增删改 + 保存即热刷新，走 SettingsSectionId 新增 `snippets` 节、懒边加载）/ Merge Editor（冲突逐块接受 current/incoming/both，命令「解决合并冲突」+ 纯模型 `merge-conflict.ts`）；已落（2026-12-01 P7，owner 拍板口径）：工作区覆盖——per-project **稀疏覆盖**（首批 5 键 / 6 项：缩进、空白符、折行、缩略图、行高），本机存储按**规范化项目根**隔离、不写项目目录，设置页「跟随全局 / 仅本项目」，取消覆盖＝删记录；分支 `b/homejia/1201-edw-p7`）|
|KW-35|表达式字符串槽加撇：`LOCAL'`/`LOCALS'`/`ARG'` 被 `ASSIGN_RE` 整族拒收 ⇒ 台词链上的字符串写读不进赋值表，可见性只能落 `unknown`|先用真语料量清带撇写法的条数与分布（对拍 `'=` 923 条）再定扩契约还是另开一族；硬红线＝逐码改前必须＝改后|WIP 封存（额度中断，未自证）· qoder 2026-11-03 · 快照 `a3110d72` · 分支 `b/qoder/1103-kw35-strslot`（已推远端）|
|KW-38|变量表悬停/复制：状态面板变量名一键复制 + 悬停显示取值来源|硬红线＝复制出去的内容与表里字面逐字相等（不许多空格 / 换行 / 引号）；判据先钉成会红的对拍再动实现|WIP 封存（未自证）· qoder 2026-11-03 · 快照 `1e2fe54d` · 分支 `b/qoder/1103-kw38-varcopy`（已推远端；车上临时探针已删，勿把探针读数当交付）|
|EDW-P7-RED|EDW-P7 合并后 `app/tests/ps5-editor-tiers.test.ts` 的源形状判据红：它读 `ui/editor-pane/use-editor-preferences.ts`，而该文件在 `4e013492` 里已无 `subscribeLayoutPref(` / `installPreferences`（偏好面被搬走）|复现：`node node_modules/vitest/vitest.mjs run packages/app/tests/ps5-editor-tiers.test.ts` → **1 failed / 23 passed**；期望判据指向搬后的真实落点；实际 `expect(src).toContain('subscribeLayoutPref(')` 失败（文件内零命中）|已复现 2026-12-02（美学收尾批发现，**非本批引入**：`git log -1 -- packages/app/src/ui/editor-pane/use-editor-preferences.ts` = `4e013492`）· 待 EDW 车主改判据|
|K2-RELEASE|R9 发布闸：core / eraTW / program / UI gate + STATE/BOARD 落账 + 双 typecheck / audit + 真机验收|eraTW 完整体验；反向回滚可用|待认领|
|K2-CORPUS-SOURCE|语料机无真实作者源：eraTW 4.980 基线盘 `.kojo` 0 份|发现 ≥1 份 `.kojo` 且状态 / 原因分类可读|可控夹具已接通（`fixtures/corpus-v1`：4 份 `.kojo1`，1 normalized-equal + 3 migration-unsupported）· 余真实作者语料 · qoder 2026-11-01|
|LAUNCH-P0-RESIDUE|P0 真壳验收余项：~10 MB fixture 复制进度 / 二次 `start` 报 `LAUNCHER_INSTANCE_BUSY` / 信任框后启动与篡改报 `TRUST_CHANGED` / 退出杀树 + 下次 `app-exit` / shared 实例夹具播种|全部在真壳（`debug-cli shell`）取证；⑤ 无人值守 ⇒ 宿主侧命令取证|待派|
|PERF-R6|快照链：关窗 / 关项目等 `storage.set` 落地|两条退出路径共用屏障；等不完也放行且明说；常态关闭不多等|余项：**真壳关窗取证**未跑 · 2026-10-31（强杀仍丢整轮）|
|ERBDIAG-Q|队列（滚动池）：已落 D01 名字尺统一 / D02 实参判据翻转 / D03 TRY 系语义 / D04 码注册+`source` / **D04a 诊断码闭环闸** / **D04b TRY 信息档** / D05 规则语料闸指纹化 / D06 文案规范与 M4 / D10 扫描覆盖轮转 / **D18 表达式腿只在真表达式位判**；**待派**：D04b 截断出声（`MAX_STRUCTURE_ISSUES=50` 的消费方补一句「还有 N 条没列出来」）· D08 严重度分档 · ~~TRY 单行名单 5→8~~（**已交付 2026-12-01 P6**：11 开块 + 8 单行，sugar 动词表补齐、注释口径纠正为「开块十一枚」）|取单纪律＝与在飞各路**文件所有权不相交**才派；每单交付必须带「改前→改后」读数 + 回退即红证据 + 「故意没做的口子」清单|2026-11-29 复核：旧三路 closure（D04a）/ exprpos（D18）/ tryinfo（D04b 前半）均已交付，状态不再挂「在跑」；余项待派。app 侧真 wasm 测试在 fork 复用下会撞 V8 Zone OOM（PITFALLS §249），拆文件治不了根，根治要 engine 层复用文法装载|

> 已交付 / 已裁决行的删行前快照见 `docs/expired/BOARD-DELIVERED-2026-11-29.md`、`docs/expired/BOARD-DELIVERED-2026-11-30.md`；新回执只写 git 提交信息。

