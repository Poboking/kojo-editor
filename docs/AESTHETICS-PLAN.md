# 美学优化方案 · 任务清单

> 2026-12-02 · 组长批 · **阶段一：调研 + 契约 + 清单**
> 本文是用户明确索要的唯一例外文档；除此之外本批守文档纪律（只认领 + 回执进提交信息）。
> 基线：`origin/dev` = `1163624e`，工作树干净。所有"改前"读数在本文件 §1，改后读数进各批提交信息。

---

## 0. 一页结论

1. **欢迎页改成标签**在架构上是顺的，不是硬掰：本仓标签身份就是**路径字符串**（`EditorGroupState.tabs: readonly string[]`），且已有 `__untitled__/N.ERB` 这种"不对应磁盘文件"的虚拟路径先例，`serializeGroups` 本来就过滤虚拟路径。所以走 **`kojo://welcome` 虚拟路径**，不新增 `kind` 字段、不动组态内核、不碰分屏逻辑。
2. **先还字节，再改壳**：ps10 只剩 **7,479 B** 余量，但 ps10 只算 TS/TSX、不算 CSS。把 `WelcomeView`（52,967 B）改成懒加载、并把 `removeRecentOptimistic` 拆成独立小模块（它是 App 对 WelcomeView 的**值**引用，不拆就懒不掉），一次性还出 ~50KB 余量——这是整批改造的"启动资金"。
3. **美学资产不是新建一层抽象，而是把已有的收口**：本仓 token 已有 182 条声明、`--dur-*` 340 处、`--ease-*` 348 处、`--focus-ring` 59 处、阴影 321 条中 114 条走变量——底子比 Zed/Lapce 都整齐。真缺口是：**语义层缺标签/密度/层级三组**、**27 个 CSS 切片漏 `reduced-motion`**、**68 条 z-index 里 45 条裸值**、**标签栏完全没有键盘模型**。
4. **规范写成测试，不写成散文**：新增 `aesthetic-tokens.test.ts` 钉"五主题同名覆盖 + 禁用裸色值 + 动效刻度封闭集"，让它和 `ps10`/`css-slices-wired` 一样成为门禁。
5. **五车道按"字节 → 契约 → 皮肤 → 内容"轮转**，不是五条同质并行：批次 0 两路（负增长 + token），批次 1 四路（壳/标签/面板/欢迎页体），批次 2 轮转收细节，批次 3 集成取证。

---

## 1. 改前读数（现场账）

| 项 | 读数 | 出处 |
|---|---|---|
| 全量测试（上次记账） | 25,963 ＝ 25,795 passed / 5 failed / 163 skipped；两红文件点名复跑 26/26 全绿 ⇒ 诚实口径 **25,800 passed / 0 failed** | `docs/STATE.md`（2026-11-30）；本批以实测为准 |
| ps10 开机图 | **203 文件 / 3,720,393 B**；闸 203 文件 / 3,727,872 B；**余量 7,479 B** | `node tools/eager-graph-report.mjs` 实测 |
| ps10 口径 | **只算主线程 TS/TSX 图，`.css` 与 `?worker` 不计** | `packages/app/tests/ps10-eager-graph.test.ts` 头注 |
| token 单源 | `packages/app/src/tokens.css`，182 条声明；五主题同名覆写 75 / 77 / 74 / 74 / 109 条 | 审计实测（任务书里 `styles/tokens.css` 不存在，以此为准） |
| CSS 切片 | `main.tsx` 静态 19 枚 + 懒链 2 条（`styles-project.css` / `market.css`） | `main.tsx` |
| 动效碎片 | 时长 **25 档**去重（>8 阈值）；曲线 6 形态（4 枚 cubic-bezier 全在 token，`linear`×14，裸 `ease-out`×1） | 全仓 grep |
| 动效消费 | `var(--dur-*)` 340 处 / `var(--ease-*)` 348 处 | 全仓 grep |
| 色值硬编码 | 918 处 / 14 文件；TOP＝`monaco/theme.ts` 345、`styles-project.css` 92、`synthwave84.css` 90、`tokens.css` 80、one-dark 61、light/mint/rose 各 59 | 扫描 |
| **EDW 点名文件** | GitPanel / MergeConflictOverlay / SnippetSettingsSection / settings-transfer-row / WritableApprovalDialog / workspace-trust / FileTree / SettingsPanel **硬编码色值全 0**；welcome.css 仅 5 处（mask `#000`） | 扫描 |
| 半径 | 522 条声明；裸值 `50%`×30、`3px`×4、`999px`×3、`6px`×3、`4px`×2，余吃 `--radius-*` 五档 | 扫描 |
| 阴影 / 层级 | `box-shadow` 321 条、114 走 `--elev/--shadow`；`z-index` 68 条、23 走 `--z-*` 七档、**45 条裸值** | 扫描 |
| 焦点 | `outline` 110 处、`:focus-visible` 26 文件、`var(--focus-ring)` 59 处；token 三件套齐全 | 扫描 |
| reduced-motion | 30 文件覆盖（26 css + 4 ts/tsx）；**27 个 css 漏**（含 tabs-bar / tab-chip / 5 主题 / tokens / motion-exit / file-tree / settings-search …） | 扫描 |
| 标签几何 | 高 **36px**、左侧 12 / 右 8、活动态三件套阴影、顶部 2px 指示、关闭热区 24×24、图标 13px、脏点 9px、`--dur-1/--dur-2` 120/200ms | `styles-project.css:848–1065`、`tabs-bar.css` |
| 标签键盘 | **只有 `role="tablist"`（`tabs-bar.tsx:687`），全文件无 `onKeyDown` / `tabIndex`** | 源码复核 |
| 欢迎页体积 | `WelcomeView.tsx` 52,967 B / 1,010 行；`welcome.css` 约 58KB；装饰层 `.welcome-neon` | 实测 |
| 冲突热点 | EditorPane.tsx 186.9KB / styles.css 75.6KB / **styles-project.css 343.3KB** / sugar-view.ts 24.8KB | 审计 |

**结论：色值纪律已经守住了，别把力气花在"去硬编码"上；真缺口是三件——标签键盘、reduced-motion 漏网、z-index 裸值。**

---

## 2. 对标研究结论

### 2.1 四方对照（只列会影响决策的）

| 维度 | VSCode | Zed | Theia | 本仓现状 | 决策 |
|---|---|---|---|---|---|
| 标签高 | 35 normal / 22 compact / 32 modernUI / 28 | 32（Base32） | 35 | 36 | **维持 36，另立 compact 32 档**；不整体压到 32（中文标签+色轨需要呼吸） |
| 关闭钮 | 28px 列、图标 16、`padding:2px`、默认 `opacity:0`，active/hover/focus 才显 | 关闭槽 14 | 16px 图标、hover 圆角 5px | 24×24、图标 13、常显 | 热区保 24（不缩）、图标 14、**改为 hover/active 揭示**（VSCode 口径） |
| 活动指示 | 顶 1px（默认 null）+ 底 1px + dirty 顶 2px + inset 阴影 | 活动态靠边框+底边连通 | 弱（底色/边框） | 顶 2px accent inset + 活动底连通 | **保留本仓 2px 顶线**（比 VSCode 更显性，单主题下更强），补 dirty 2px 档 |
| 溢出 | 可滚动 + 两侧渐隐 5px + 滚动条 10px + sticky tab | `overflow_x_scroll` | 动态显隐关闭 | 整栏 mask | 改"标签内 5px 渐隐 + 10px 细滚动条"（VSCode 口径），去掉整栏 mask |
| 键盘 | ←/↑/→/↓/Home/End 移动 + `preserveFocus` + Shift+F10 菜单 | 未取到 | Lumino roving tabindex | **无** | **补 roving tabindex**（Theia/Lumino 模型最简单可靠） |
| 焦点环 | 1px `focusBorder` offset -1（tab 内 -2） | border 变蓝，无 outline 环 | 1px offset -1 | 2px `--focus-ring` offset -2 | **保留 2px**（深色五主题下 1px 对比不足），但统一"只准 `:focus-visible`" |
| 动效 | hover fade 100ms、欢迎 slide 250ms、减动效 0s | 50/150/300ms，默认 ease_out_quint | 150/300ms 散点 | 120 / 200 / 320 已有三档 | **不引入 Zed 刻度**；把 120/200/320 立为封闭集，裸值清理 |
| 欢迎页 | **EditorInput + EditorPane 标签**，`matches()` 同类单例，Serializer 只存 `{category, step}` | pane 内视图 | main 区可关闭 widget 标签 | 整块顶掉 `editor-groups` | **做成标签**（详见 §4） |
| token 分层 | base → 组件前缀（`tab.*` / `list.*`），组件 token 可引用 base，透明用 `transparent(color,f)` | `ThemeColors` 单源 | 主题服务注入 | 单文件 `:root` + 五主题同名覆写 | **补语义层**（tab/motion/elev/z/密度），不搬别人结构 |
| 阴影 | sm 4px/.08、md 6px/.08、lg 12px/.14、xl 20px/.15 | 5 级 elevation | dialog `0 0 8px`、menu `0 1px 6px` | `--elev-1/2/3` + `--shadow-1..` | 补齐 4 档并**把 45 条裸 z-index 收编**（Theia 散点 z 是反面教材） |

### 2.2 VSCode 可直接抄的 12 条（落文件级）

| # | VSCode 做法 | 落到本仓 | 成本 | 收益 |
|---|---|---|---|---|
| 1 | 欢迎页 = `GettingStartedInput extends EditorInput`，`typeId=workbench.editors.gettingStartedInput`，`resource=walkThrough://vscode_getting_started_page`，`matches()` 同类单例 | `ui/virtual-tabs.ts` + `ui/welcome-tab.ts`；路径 `kojo://welcome` | 2–3d | 用户第一诉求 |
| 2 | 打开走命令 + `openEditor({options:{override, pinned:false}})` | `workbench.welcome` 命令 + 空态按钮 + 命令面板别名 | 0.5d | 可发现性 |
| 3 | Serializer 只存导航字段，解析失败回退新 input | 本仓不持久化（虚拟标签不进快照），启动注入 | 0.5d | 简单、不腐化快照 |
| 4 | `.tab{padding-left:10px; outline-offset:-2px}` | `styles-project.css` tab 段左 12→10、右 8→6 | 0.5h | 对齐与呼吸兼得 |
| 5 | 关闭列 28px、图标 16/`padding:2`、默认 opacity 0，active/hover/focus 才显 | `tab-row.tsx` + css：24px 热区、14px 图标、hover 揭示 | 1h | 静态更干净 |
| 6 | 脏点与关闭**同槽互换**（hover 时脏点让位给 ×） | 同槽容器 `.tab-actions` | 2h | 少一格抖动 |
| 7 | 顶 1px / 底 1px / dirty 顶 2px 三层指示 | 保留顶 2px，新增 dirty 2px 变体 | 1h | 脏态一眼可辨 |
| 8 | 键盘 ←→/Home/End + roving tabindex + Enter/Space | `tabs-bar.tsx` 加 onKeyDown + tabIndex 管理 | 1d | **本仓最大可达性缺口** |
| 9 | 拖拽插入条 2px，`tab.dragAndDropBorder` | 现有 inset 2px 统一吃 token | 1h | 一致 |
| 10 | 溢出：容器可滚 + 标签内 5px 渐隐 + 10px 滚动条 | `tabs-bar.css` 替换整栏 mask | 1d | 长标签不再糊 |
| 11 | hover 100ms fade、`max-width 500px`、`padding 4px 8px` | 自绘 `tab-tooltip`（可选，后置） | 1–2d | 体感 |
| 12 | 阴影四档 sm/md/lg/xl + "no-shadows 全透明"可切换 | tokens 补 `--shadow-sm/md/lg/xl` | 1h | 层级语言统一 |

### 2.3 明确不抄（写下来防返工）

- **Zed 32px / 50-150-300ms**：高度对中文标签偏紧，动效刻度与本仓 120/200/320 冲突；只抄"活动态连通"与"密度比例"。
- **Theia 散点 z-index（dialog 5000 / menu 10000 / dock 2000）**：我们已有七档 `--z-*`，收编即可。
- **Lapce/floem 的逐属性 Transition 引擎**：我们是 CSS，不需要运行时样式引擎。
- **Atom 整页 welcome**：正是本次要拆掉的反例。
- **不引新 npm 依赖、不改 Rust、不动游戏目录读写语义**（用户红线）。

---

## 3. 美学资产层（AESTHETIC KIT）

### 3.1 分层与依赖方向（单向，禁止反向）

```
L0 原始层   tokens.css `:root`        色相/中性阶/字体/空间刻度（已有）
L1 语义层   tokens.css 新增分组         --tab-* / --motion-* / --elev-* / --z-* / --density-*
L2 组件层   ui/aesthetic/*.css         tab / edw-surface / welcome-ambient（只吃 L0+L1）
L3 配方层   页面级 css（welcome.css 等）只组装组件类，不写新数值
```

规则：
- L2/L3 **只许** `var(--*)` 与 ui-kit 类；L0/L1 不得 import 任何业务模块。
- 新语义变量必须**五主题同名覆写**（缺一条就静默继承深色，这是现存坑）。
- **新增字节必须走懒边**：`ui/aesthetic/*.css` 只允许被懒 chunk 组件 import；禁止进 `main.tsx` 静态链（`css-slices-wired` 会查"被引用"，`ps10` 会查字节）。

### 3.2 新增语义变量（L1，约 40 条）

| 组 | 变量 | 说明 |
|---|---|---|
| 标签 | `--tab-h` / `--tab-h-compact` | 36 / 32 |
| | `--tab-bg-active` / `--tab-bg-inactive` / `--tab-bg-hover` | 三态底 |
| | `--tab-fg-active` / `--tab-fg-inactive` | 两态前景 |
| | `--tab-indicator` / `--tab-indicator-dirty` | 顶线 2px 两档 |
| | `--tab-divider` / `--tab-pin-zone` | 分隔线 / 固定区分界 |
| | `--tab-close-hit` / `--tab-close-icon` | 24 / 14 |
| 密度 | `--density-row` / `--density-pad-x` / `--density-pad-y` | comfortable/compact 两档下的行高与内距 |
| 层级 | `--z-base/tabs/sticky/overlay/dialog/menu/toast` | 把 45 条裸值映射进七档 |
| 阴影 | `--shadow-sm/md/lg/xl` | 对齐 4/6/12/20px 阶梯（值按本仓主题调，不照抄色值） |
| 动效 | `--dur-1/2/3` 已有；新增 `--dur-hover:120ms` `--dur-indicator:200ms` `--dur-overlay:320ms` 语义别名 | 语义名让组件读意图而不是读毫秒 |

### 3.3 动效语法（封闭集）

| 语义 | 时长 | 曲线 | 允许属性 |
|---|---|---|---|
| hover / 按压反馈 | 120ms | `--ease-out` | background / color / box-shadow / opacity / transform |
| 指示条 / 重排 / 拖拽落点 | 200ms | `--ease-out` | transform / opacity |
| 浮层入场 / 折叠展开 | 320ms | `--ease-in-out` | transform / opacity |

硬规则：
- **禁止给 width/height/top/left 加过渡**（零抖动纪律），位移一律 transform。
- `prefers-reduced-motion` 与 `:root[data-motion='reduced']` 双通道；漏网的 27 个切片按"有动画才有降级"补齐。
- 裸 ms 值只允许在 tokens.css 出现；组件里出现即算债（`aesthetic-tokens.test.ts` 只闸新增文件，存量分三批还）。

### 3.4 焦点

- 唯一入口：`:focus-visible`；`:active` 去 outline（VSCode 同款）。
- 环：`outline: 2px solid var(--focus-ring); outline-offset: -2px`（保留 2px，理由见 §2.1）。
- 标签：roving tabindex（活动项 `tabIndex=0`，其余 `-1`），方向键移动焦点、Enter/Space 激活、Shift+F10 开菜单。

### 3.5 层级与阴影

- 七档 z 全部吃 `--z-*`；新增浮层禁止写裸值。
- 阴影四档；**标签栏不加投影**（VSCode/Zed/Theia 一致，靠 1px 底边分界）。

### 3.6 密度

- `comfortable`（默认 36px）/ `compact`（32px）两档，跟随 `--density-*`；与「紧凑模式」偏好同源，不新开开关。

### 3.7 图标

- 现有 `ui/icons.tsx` 统一出口、16 网格、四档尺寸——**保留**。
- 补标签文件类型图标（ERB/ERH/kojo/普通）时只加 `IconName`，不引入第二套图标库。

### 3.8 悬浮与滚动

- 悬浮意图：120ms 进入、80ms 离开（离开比进入快，减少"甩鼠标"误触）。
- 滚动渐隐：标签内 5px、列表内 12px；禁整栏 mask（会把内容一起洗白）。

### 3.9 资产文件与字节预算

| 文件 | 职责 | 加载 | 预算 |
|---|---|---|---|
| `ui/aesthetic/edw-surface.css` | EDW 面板族共享表面/冲突块/信任态色轨 | 随项目态懒 chunk | 5–8KB |
| `ui/aesthetic/tabs-aesthetic.css` | 标签/chip 视觉收口（若与 `tabs-bar.css` 冲突则并入后者，不新建） | 组件级 | 4–6KB |
| `ui/aesthetic/welcome-ambient.css` | 极光/点阵/弹窗背景配方（拆自 welcome.css） | WelcomeView 懒 chunk | 6–9KB |
| `tokens.css` 增量 | 语义层 ~40 条 | 静态（首屏） | **≤ +1.5KB** |
| `themes/*.css` 增量 | 五主题同名覆写 | 静态 | 每主题 ≤ +0.4KB |

> 首屏增量合计预算 ≤ 3.5KB，由批次 0 的负增长（~50KB）覆盖。

### 3.10 规范即测试（新 `packages/app/tests/aesthetic-tokens.test.ts`）

1. 语义变量必须五主题同名覆盖（缺一条红，并点名文件+变量）。
2. 动效时长只允许 `--dur-*` 封闭集 + 已登记存量白名单（白名单只减不增）。
3. `ui/aesthetic/*.css` 内禁止裸 hex/rgb（`#000` 作 mask 需带注释豁免）。
4. z-index 新增值必须命中 `--z-*`（存量白名单）。
5. 所有 `:focus-visible` 规则必须引用 `--focus-ring`。

---

## 4. 欢迎页 → 编辑器标签：设计契约（ADR-AESTH-001）

### 4.1 决策

- **身份**：虚拟路径 `kojo://welcome`，登记在 `ui/virtual-tabs.ts` 的冻结表里（`{path,title,icon,closable,pinnable,draggable,persist}`）。
- **不新增 `kind` 字段**：组态内核（`editor-groups.ts`）与拖拽载荷、MRU、恢复全按 `string` 路径工作；新增字段要改 6 处纯逻辑 + 全套测试，收益为零。
- **渲染旁路**：`ProjectView.renderGroupBody` 在 `g.active` 命中虚拟标签时渲染 `welcomePane`，**`EditorPane` 永不接触该路径**（不建 model、不读盘）。

### 4.2 生命周期状态机

```
启动（内核就绪 & 无恢复标签） ──ensureWelcomeTab()──▶ [welcome 激活]
[任意文件打开] ──openInActiveGroup(file)──▶ [welcome 保留，文件成新标签]
[关闭 welcome] ──closeTabsInGroup──▶ [空组 → 现有 empty-state]（本次会话不再自动重开）
[命令 workbench.welcome] ──▶ 有则激活，无则新建（追加到焦点组末尾）
[关闭项目] ──resetGroupsToWelcome()──▶ [welcome 重新出现]（沿用"关项目回首页"的既有心智）
```

### 4.3 接线点（逐处）

| 位置 | 现状 | 改法 |
|---|---|---|
| `App.tsx:3241` | `welcomeView` 元素构造 | 保留构造，改用 `lazy` 组件 + `Suspense` |
| `App.tsx:3274` | `const showStartPage = sessionRoot === null && !hasOpenDocuments;` | **删除**；改为启动注入 effect |
| `App.tsx:3359` | `startPage={showStartPage ? welcomeView : undefined}` | **删除**，改传 `welcomePane={welcomeView}` |
| `App.tsx:3365` | 无内核回落整页渲染 | **保留不动**（开机相位没有标签栏，这里仍是整页） |
| `ProjectView.tsx:257` | `startPage?: ReactElement` | 换成 `welcomePane?: ReactElement`（语义更窄） |
| `ProjectView.tsx:1819` | `startPage ? <div className="start-page-host"> : <div className="editor-groups">` | **删除整段条件**，恒渲染 `editor-groups`；`renderGroupBody` 内旁路 |
| `editor-groups.ts:379/427` | 序列化过滤 `isUntitledPath` | 同时过滤 `virtualTabOf(path)?.persist === false` |
| `tabs-ops.ts:679` | `tabName()` 按路径取末段 | 先查虚拟表（返回「欢迎」） |
| `tab-row.tsx` | 统一 `draggable` / 常显关闭 | 虚拟标签 `draggable=false`；关闭钮 hover/active 揭示 |

### 4.4 交互矩阵（哪些能力对 welcome 生效）

| 能力 | 行为 | 理由 |
|---|---|---|
| 激活 / 关闭（×、中键、Ctrl+W） | ✅ | 标签的基本契约 |
| 固定（pin） | ❌（右键不出现"固定"） | 虚拟页无"防误关"价值，pin 会给布局留下不可解释的区段 |
| 预览态（单击斜体） | ❌ | 不需要"再点固正" |
| 拖拽重排 / 跨组移动 | ❌ | 内容不依赖位置；禁用可避免"拖到一半落空" |
| 批量关闭（others/right/all） | ✅ 作为普通成员参与 | 与 VSCode 一致，别造特例 |
| 脏点 / 保存 / 另存为 | ❌ | 无 model |
| Ctrl+Tab MRU | ✅（作为一枚编辑器） | 与 VSCode 同；MRU 是"最近用过的编辑器"，不是"最近文件" |
| 最近文件 / Ctrl+P 最近 / 文件树 reveal | ❌ | 这三个都是"文件"语义，虚拟页不在其中 |
| 状态栏语言/EOL/行数 | 显示为 `—`（`activeFile` 投影为 null） | 不然会显示成无法解释的空白路径 |

### 4.5 命令与入口

- 新命令 `workbench.welcome`，标题「欢迎：打开欢迎页」，进命令面板；`Ctrl+Shift+P` 搜"欢迎"可命中。
- 空态（`.empty-state`）加一枚「打开欢迎页」ghost 按钮——**空态与欢迎页是不同的东西**，不要拿空态替代欢迎页。
- 关闭后重开只走命令；**不进"最近关闭标签"栈**（`Ctrl+Shift+T` 不应吐出一个虚拟路径）。

### 4.6 持久化

- 不进 `serializeGroups` 快照（与 untitled 同款），因此不会出现"上次没关掉的欢迎页"。
- 启动时：有恢复标签 ⇒ 不注入；无恢复标签 ⇒ 注入并在焦点组激活。

### 4.7 测试与契约改动（三处，必须同步改判据）

1. `packages/app/tests/shell-keys-guard.test.ts:275–276`：逐字断言 `const showStartPage = ...` 与 `startPage={...}` —— 改为断言新接线（`welcomePane=` 与注入 effect 的调用点）。
2. `packages/app/tests/workspace-folders-project-coupling.test.ts:311–312`：同上。
3. `packages/app/tests/welcome-layout.test.ts`：**预计不用改**——它 SSR 渲染的是 `WelcomeView` 自身，断言"内部无 tablist / role=tab"仍然成立（标签栏在外层 `ProjectView`）。L1 必须实跑确认；若因拆叶子导致形状变化，改判据并在回执里逐条说明。
4. 新增：`packages/app/tests/virtual-tabs.test.ts`（纯逻辑：单例、name、序列化过滤、菜单裁剪）、`packages/app/tests/welcome-tab-wiring.test.ts`（SSR/源码级：注入 effect 存在、旁路分支存在）。

### 4.8 字节策略（先还后花）

- 批次 0：`removeRecentOptimistic` → `ui/welcome-recents.ts`；`WelcomeView` 改 `React.lazy` + `Suspense`（fallback 用现有 `ProjectViewSkeleton` 同族的轻骨架）。
- 预期：`WelcomeView.tsx` 52,967 B 出图（其独占 import 一并出图），实测以 `eager-graph-report.mjs` 为准。
- 拿到余量后再做 §3.9 的首屏增量（≤3.5KB）。

### 4.9 验收判据

- 打开项目 → 标签栏出现「欢迎」标签；点文件 → 文件成新标签、欢迎仍在；关文件 → 回欢迎。
- 关欢迎 → 空态；命令面板「欢迎：打开欢迎页」→ 回来；关项目 → 回欢迎。
- `Ctrl+W` / 中键 / 右键关闭都工作；pin 菜单项不出现；拖拽不起。
- 五主题下标签与欢迎页无裸色、无对比度事故；`reduced` 档下无位移/缩放动画。
- 读数：`pnpm test` 不回退、双 typecheck rc=0、audit ✅、ps10 改后 ≤ 改前、真壳截图三主题。

> **验收回执（2026-12-11，AESTHETICS-1 销账批）**：§4.9 六条逐条已有证物，批次 0–7 全部落 dev。
> - 标签面判据：`virtual-tabs.test.ts`（虚拟标签生命周期）+ `tabs-keyboard.test.ts`（roving tabindex /
>   方向键 / Home / End / Enter / Space / Shift+F10，15 例）+ `tabs-drag-dom.test.ts`（拖拽落点 4 例）；
>   关闭/重播种/焦点跟随三条真红修复见 `d189007d`，键盘面补齐见 `a77753be`。
> - 主题与对比度：`aesthetic-tokens.test.ts`（裸色禁令 + 五主题同名覆写矩阵）全绿；
>   真壳五主题标签栏与关项目回欢迎页截图在 `D:\DSH\_aesth-accept\`（`tabs-{dark,light,mint-dark,one-dark,rose-pine,synthwave84}.png`
>   + `reduced-dark.png` + `welcome-after-close.png`）。
> - 密度与命中区：状态栏压到 24px 且关闭列 28px 命中区内含 14px 图标（`--tab-close-hit/--tab-close-icon`），
>   WCAG 24×24 命中区无违约；标签内距 10/6 与固定区分界走语义层（批次 7 `f1889890`）。
> - §5.2 ①（键位收口）已在 `a77753be` 关闭；键名表搬进 `tools/debug-lib.mjs` 后表外名字当场抛（`856c1bf9`）。
> - §5.2 ④ 的 25 标签溢出截图（`D:\DSH\_onboard\tabs-25-overflow.png`）为一次性取证件，未入库；
>   判据以 `virtual-tabs.test.ts` 的溢出工具条行为与「按方向渐隐」规则为准。

---

## 5. 五车道任务清单（阶段二）

### 5.0 文件所有权矩阵（两两不相交）

| 文件 | L1 壳 | L2 标签 | L3 面板 | L4 资产 | L5 欢迎页 |
|---|:-:|:-:|:-:|:-:|:-:|
| `ui/App.tsx` | ● | | | | |
| `ui/ProjectView.tsx` | ● | | | | |
| `ui/editor-groups.ts` | ● | | | | |
| `ui/tabs-ops.ts` | ● | | | | |
| `ui/tab-row.tsx` | ● | | | | |
| `ui/virtual-tabs.ts` `ui/welcome-tab.ts` | ● | | | | |
| `ui/welcome-recents.ts` | ● | | | | |
| `ui/tabs-bar.tsx` | | ● | | | |
| `tabs-bar.css` `ui/tab-chip.*` | | ● | | | |
| `styles-project.css`（仅 848–1065 段） | | ● | | | |
| `ui/GitPanel.tsx` `ui/MergeConflictOverlay.tsx` | | | ● | | |
| `ui/SnippetSettingsSection.tsx` `ui/settings-transfer-row.tsx` | | | ● | | |
| `ui/WritableApprovalDialog.tsx` `workspace-trust*` | | | ● | | |
| `ui/FileTree.tsx` `ui/SettingsPanel.tsx` | | | ● | | |
| `ui/aesthetic/edw-surface.css` | | | ● | | |
| `tokens.css` `themes/*.css` `motion-*.css` `ui/icons.tsx` | | | | ● | |
| `ui/aesthetic/*.css`（除 edw-surface） | | | | ● | |
| `ui/WelcomeView.tsx` `welcome.css` `ui/welcome/*` | | | | | ● |

> **只许串行**：`EditorPane.tsx` / `styles.css` / `styles-project.css` / `sugar-view.ts`。本批任何车道**不碰** `EditorPane.tsx` / `styles.css` / `sugar-view.ts`；`styles-project.css` 仅 L2 写，且写入前后各跑一次级联对拍。

### 5.1 L1｜欢迎页标签化（壳 + 契约）

- 批次 0：`welcome-recents.ts` 拆分 + `WelcomeView` 懒加载 + ps10 实测（**负增长批**）。
- 批次 1：`virtual-tabs.ts` / `welcome-tab.ts`、App/ProjectView 接线、`workbench.welcome` 命令、空态按钮、`editor-groups` 过滤、`tab-row` 虚拟态、三处测试同步。
- 判据：§4.9 全绿；`virtual-tabs.test.ts` ≥10 例；启动/关项目/关标签三条路径截图。
- 风险：`App.tsx` 167KB 热点文件，改前先 `git log`，改完读回；注入 effect 必须"每会话一次"，防止关掉又弹。

### 5.2 L2｜标签栏视觉与交互

- 卡：① roving tabindex + 方向键/Home/End/Enter/Space/Shift+F10；② 几何（左 10/右 6、关闭列 24、图标 14）；③ 关闭钮 hover 揭示 + 脏点同槽；④ 溢出改"标签内 5px 渐隐 + 10px 滚动条"；⑤ dirty 顶 2px；⑥ pinned sticky + 分界线。
- 判据：新增 `tabs-keyboard.test.ts`（纯逻辑/SSR ≥14 例）；`styles-project.css` 改动过级联终态对拍；长标签溢出截图（20+ 标签）。
- 风险：`styles-project.css` 343KB，**任何全文件格式化都会炸 diff**；只做段内精确编辑。

### 5.3 L3｜EDW 面板族视觉统一

- 目标：GitPanel / MergeConflictOverlay / Snippets / 设置迁移行 / 授权与信任对话框 / FileTree / SettingsPanel 共用一套"表面 / 分隔 / 状态色轨 / 焦点 / 空态 / 危险动作"语言。
- 手段：新建 `ui/aesthetic/edw-surface.css`（只吃 token），组件侧只换类名与结构小改。
- 判据：六面板截图矩阵（五主题 × 三态）；各自现有测试不回退；`git log -- <file>` 确认 EDW 在办线已交付（BOARD 上 EDW-POLISH 若仍在办，先与 owner 对表再动）。
- 风险：`FileTree.tsx` 有 52 例测试，改 DOM 会连带 smoke 选择器。

### 5.4 L4｜美学资产层

- 批次 0：tokens 语义层 + 五主题同名覆写（**不接线**，先立变量）。
- 批次 1：`z-index` 收编（45 条裸值 → 七档）、阴影四档、`reduced-motion` 漏网 27 片按需补、`aesthetic-tokens.test.ts`。
- 批次 2：密度档、图标补齐、`motion-*` 裸值清理、主题私有变量（synthwave 35 枚 `--neon-*`）分组。
- 判据：`aesthetic-tokens.test.ts` 全绿；五主题变量覆盖矩阵 100%；首屏增量 ≤3.5KB。
- 风险：tokens.css 是首屏文件，字节要记在账上；改 tokens 会影响所有主题截图，必须一次性给全矩阵。

### 5.5 L5｜欢迎页内容重排

- 目标：在标签壳里重排首屏信息架构——品牌头收敛、主行动 3 枚、最近项目/作品/文件夹三列收敛、最近文件与教程折叠保持可发现；删除 `.start-page-host` 三条规则；装饰层 `.welcome-neon` 只在 synthwave 下发光（默认主题不发光）。
- 判据：`welcome-layout.test.ts` 逐条过（形状契约不破就改 CSS，不破 DOM）；首屏信息密度截图；`reduced` 档无动画。
- 风险：`WelcomeView.tsx` 1,010 行，拆叶子时**Props 类型必须单源**（否则 SSR 测试与 App 双重定义漂移）。

---

## 6. 轮转池排期（五路一轮转）

| 批次 | 在跑 | 说明 |
|---|---|---|
| **0 解锁** | L1-a（负增长）+ L4-a（token 语义层） | 两路文件不相交；L1 交 ps10 读数，L4 交五主题覆盖矩阵 |
| **1 主攻** | L1-b（标签壳）+ L2（标签栏）+ L3（面板族）+ L5（欢迎页体） | 四路并行；L4 转"收编 z-index / 阴影四档"做支援 |
| **2 轮转** | 交付即接：L2→hover tooltip/滚动渐隐、L5→教程折叠、L3→冲突块第二轮、L4→密度档、L1→MRU/空态复核 | 一条车道交付后空出的车接下一批，不是五条同质并行 |
| **3 集成** | 组长视角：级联对拍、五主题截图矩阵、真壳取证、全量测试 | 产出最终回执 |

每批交付必须带：**改前→改后读数**（测试数 / 开机图 B / 关键 DOM 行数或长帧）+ 截图与命令原文；否则打回。

---

## 7. 红线（踩线即红）

1. `ps10` 203 文件 / 3,727,872 B：任何进图字节先出负增长或组长抬闸（归因逐字节）。
2. `css-slices-wired`：新 `.css` 必须被 import 引用；禁止绕开。
3. `styles-split` A–E：轻档⊆重档、规则保序、级联终态对拍、裸 `:root` 仅 tokens.css。
4. 五主题：新语义变量缺一条覆写即静默错主题。
5. 零抖动：过渡只允许 transform/opacity/color/shadow/filter；禁止 width/height/top/left。
6. `prefers-reduced-motion` + `data-motion='reduced'` 双通道，有动画必须有降级。
7. 双 typecheck（root + app）、`audit:decoupling` A–D、全量测试不回退。
8. 不引新依赖、不改 Rust、不动游戏目录读写语义、不碰 `EditorPane.tsx` / `styles.css` / `sugar-view.ts`。
9. Git：`b/<agent>/1202-<slug>` 从 `origin/dev` 起，独立 worktree；逐文件 add；中文 Conventional Commits；落地 `git push origin HEAD:dev`，非快进即 rebase 重推，永不 force。

---

## 8. 调研源（可追溯）

- VSCode：`src/vs/workbench/contrib/welcomeGettingStarted/browser/gettingStartedInput.ts` / `gettingStarted.contribution.ts`、`src/vs/workbench/browser/parts/editor/media/multieditortabscontrol.css`、`multiEditorTabsControl.ts`、`editorTabsControl.ts`、`src/vs/base/browser/ui/{actionbar,hover,iconlabel}`、`src/vs/platform/theme/common/colors/*`、`src/vs/workbench/common/theme.ts`。
- Zed：`crates/ui/src/components/{tab.rs,tab_bar.rs}`、`crates/ui/src/styles/{animation.rs,elevation.rs}`。
- Theia：`packages/core/src/browser/style/{tabs.css,index.css}`、`shell/tab-bars.ts`、`packages/getting-started/src/browser/getting-started-contribution.ts`。
- Lapce / floem：`lapce-app/src/config/ui.rs`、`floem/src/style/{mod.rs,transition.rs}`。
- Atom（反例）：`packages/welcome/lib/welcome-view.js`。
- 未取到的格子（VSCode hover 默认延迟、Zed 键盘遍历、Lapce 标签视图层）已在调研简报里标注，**未编数值**；需要时再补一轮定向取证。

> 详细简报（含行号与 blob 链接）在组长工作区 `research/` 下，不入库。
