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
|EDW-P0-AUTH|P0 普通文件/文件夹显式授权闭环：打开文件即进编辑器，只读态提供「允许编辑此文件夹」，授权只落用户所选非游戏目录；统一欢迎页 / 状态栏 / 保存提示文案|独立文件父目录会话与 `requestReauth` 两条现有死胡同改到可授权；打开→编辑器→授权→Ctrl+S 保存全链路真机走通；游戏根 / 存档 / 附加根越权用红测钉死；欢迎页不再出现「任意文件夹都能直接编辑」与「不会自动授予写权限」并存|在办：HOMEJIA-MAYBE 2026-12-01（EDW 系列 P0 先行，分支 `b/homejia/1201-edw-p0`）|
|EDW-P0-ONBOARD|P0 首启非阻塞：移除 welcome 相位强制「开发者的碎碎念」模态，改 Help/About 或可关闭横幅；首次启动直接 Start Page|无 seen 标记的首次启动可立即点打开文件 / 文件夹；DevNote 仍可从 About/帮助访问；welcome 冒烟与截图判据更新|已认领：HOMEJIA-MAYBE 2026-12-01（EDW 系列，P0 交付后接；分支 `b/homejia/1201-edw-p0`）|
|EDW-WS-MODEL|P1 统一工作区模型：松散多文件工作区、普通文件夹进入最近、多根工作区按根声明能力、Workspace Trust 前置闸、启动恢复上次现场|欢迎态拖入多文件全部开标签；普通文件夹重启后仍在最近；附加根可逐根授权为可写/只读；未信任目录不加载项目插件、不自动写入；自动恢复可关闭；文件树展开/滚动位置至少随会话恢复|在办：HOMEJIA-MAYBE 2026-12-01（组长接管后第三批：附加根逐根授权已落——`confirm_extra_root` 确认框+登记同命令 / `revoke_extra_root` 幂等收窄 / 根头「只读·可写」标签变按钮；前两批＝启动恢复开关、普通文件夹进最近、文件树展开位置随根恢复）；**余两格**＝Workspace Trust 前置闸（要改所有项目的启动语义，需 owner 拍板）、松散多文件工作区（欢迎态拖多文件全开标签）；PS-10 3,620 KB 余 5,618 B；分支 `b/homejia/1201-edw-p3`）|
|EDW-OS-GIT|P1 系统集成：`.erb`/`.kojo` 文件关联、CLI / 第二实例参数转发、最小 Git（clone / status / diff）|双击支持后缀直接进编辑器；`kojo-editor <path>` 与第二实例把路径转给主窗口；clone 后能打开仓库并看到只读 status/diff；所有打开路径不绕过写允许域|在办：HOMEJIA-MAYBE 2026-12-01（已落：三后缀文件关联 / argv+第二实例转发（Rust 解析+清单+广播、前端动态边落地）/ git 只读 status·diff 命令；余：git 面板 UI、clone（要走写域法定通道）；分支 `b/homejia/1201-edw-p1`）|
|EDW-ERB-WORK|P1 ERB 工作流收口：提取到新函数展示 preview diff 与拒绝原因；CASE/PRINTDATA 条件盲区；U10 前置作用域化类型事实；ERBDIAG-Q 余项沿用现有卡|重构动作先出 diff 再落地且单撤销；拒绝原因可见；CASE/PRINTDATA 要么覆盖要么显式降级；局部 dim / 形参 / 全局 / REF / 数组槽事实可测；ERBDIAG-Q 的 D04b/D08/TRY 注释按现有卡交付|在办：HOMEJIA-MAYBE 2026-12-01（核实结论：D04b 截断出声 / 提取函数预览（2026-11-29 refac 批）/ CASE-PRINTDATA 显式降级**均已在册且有测试**（读数见提交回执）；余：U10 作用域化事实、TRY 名单注释口径（需引擎真源）；分支 `b/homejia/1201-edw-p1`）|
|EDW-POLISH|P1/P2 编辑器生产力补齐：用户片段设置页、同区冲突 Merge Editor、自动保存失焦/窗口切换、设置导入导出与工作区覆盖、命令模糊匹配；二维分屏与完整键位模型后置|片段可增删改且热刷新；冲突逐块接受 incoming/current/both；autosave 新档不覆盖未决冲突；设置可导入导出且同项目偏好可复现；命令缩写可命中；二维分屏 / when 键位另卡不混做|在办：HOMEJIA-MAYBE 2026-12-01（已落：自动保存「切窗口」档（两枚开关四档）/ 设置导入导出（严格校验+逐条跳过+回执）；核实：命令模糊匹配早已在册（30 例）；余：片段设置页、Merge Editor、工作区覆盖；分支 `b/homejia/1201-edw-p1`）|
|KW-35|表达式字符串槽加撇：`LOCAL'`/`LOCALS'`/`ARG'` 被 `ASSIGN_RE` 整族拒收 ⇒ 台词链上的字符串写读不进赋值表，可见性只能落 `unknown`|先用真语料量清带撇写法的条数与分布（对拍 `'=` 923 条）再定扩契约还是另开一族；硬红线＝逐码改前必须＝改后|WIP 封存（额度中断，未自证）· qoder 2026-11-03 · 快照 `a3110d72` · 分支 `b/qoder/1103-kw35-strslot`（已推远端）|
|KW-38|变量表悬停/复制：状态面板变量名一键复制 + 悬停显示取值来源|硬红线＝复制出去的内容与表里字面逐字相等（不许多空格 / 换行 / 引号）；判据先钉成会红的对拍再动实现|WIP 封存（未自证）· qoder 2026-11-03 · 快照 `1e2fe54d` · 分支 `b/qoder/1103-kw38-varcopy`（已推远端；车上临时探针已删，勿把探针读数当交付）|
|K2-RELEASE|R9 发布闸：core / eraTW / program / UI gate + STATE/BOARD 落账 + 双 typecheck / audit + 真机验收|eraTW 完整体验；反向回滚可用|待认领|
|K2-CORPUS-SOURCE|语料机无真实作者源：eraTW 4.980 基线盘 `.kojo` 0 份|发现 ≥1 份 `.kojo` 且状态 / 原因分类可读|可控夹具已接通（`fixtures/corpus-v1`：4 份 `.kojo1`，1 normalized-equal + 3 migration-unsupported）· 余真实作者语料 · qoder 2026-11-01|
|LAUNCH-P0-RESIDUE|P0 真壳验收余项：~10 MB fixture 复制进度 / 二次 `start` 报 `LAUNCHER_INSTANCE_BUSY` / 信任框后启动与篡改报 `TRUST_CHANGED` / 退出杀树 + 下次 `app-exit` / shared 实例夹具播种|全部在真壳（`debug-cli shell`）取证；⑤ 无人值守 ⇒ 宿主侧命令取证|待派|
|PERF-R6|快照链：关窗 / 关项目等 `storage.set` 落地|两条退出路径共用屏障；等不完也放行且明说；常态关闭不多等|余项：**真壳关窗取证**未跑 · 2026-10-31（强杀仍丢整轮）|
|ERBDIAG-Q|队列（滚动池）：已落 D01 名字尺统一 / D02 实参判据翻转 / D03 TRY 系语义 / D04 码注册+`source` / **D04a 诊断码闭环闸** / **D04b TRY 信息档** / D05 规则语料闸指纹化 / D06 文案规范与 M4 / D10 扫描覆盖轮转 / **D18 表达式腿只在真表达式位判**；**待派**：D04b 截断出声（`MAX_STRUCTURE_ISSUES=50` 的消费方补一句「还有 N 条没列出来」）· D08 严重度分档 · TRY 单行名单 5→8（引擎真源已是 8 单行 + 11 开块，注释仍写「九枚」）|取单纪律＝与在飞各路**文件所有权不相交**才派；每单交付必须带「改前→改后」读数 + 回退即红证据 + 「故意没做的口子」清单|2026-11-29 复核：旧三路 closure（D04a）/ exprpos（D18）/ tryinfo（D04b 前半）均已交付，状态不再挂「在跑」；余项待派。app 侧真 wasm 测试在 fork 复用下会撞 V8 Zone OOM（PITFALLS §249），拆文件治不了根，根治要 engine 层复用文法装载|

> 已交付 / 已裁决行的删行前快照见 `docs/expired/BOARD-DELIVERED-2026-11-29.md`、`docs/expired/BOARD-DELIVERED-2026-11-30.md`；新回执只写 git 提交信息。

