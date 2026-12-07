# ADR 0014：kojo1（`.kojo1` 封存语法糖语言）整体退场

- 状态：已采纳（2026-12-05）
- 决策人：项目负责人
- 影响面：语言层、四个糖插件、制品计划、脚手架语言档、教程体系、app 编辑器面

## 背景

`kojo1` 是 `.kojo1` 扩展名下的封存语法糖语言：作者写「时机 / 如果 / 否则 / 随机」，
保存时由转译器生成同名 `.ERB`。它带来四条长期成本：

1. **两套语言面并行**：同一份工作区里 `.kojo1`（糖）、`.kojo`（2.0）、`.ERB`（原生）
   三门并存，编辑器每条腿（补全 / 悬停 / 引用 / 折叠 / 语义着色）都要答"这是哪一门"。
2. **"保存即出产物"的旧链路**：产物与源同目录同名，导出 / 部署 / 冲突检测都要处理派生物，
   而这条链只服务 kojo1，2.0 不接。
3. **插件族与 UI 分支**：`kojo-sugar`、`ui-sugar-preview`、`ui-sugar-lift`、
   `ui-sugar-editor` 四个包，加上语法糖预览、升糖、档位切流（双轨 / 只认 v1）、
   迁移向导、条件矩阵"填格子"等一整族 UI。
4. **教程与规格双份**：`.kojo1 语言教程`、语法全表前十三节、脚手架第三档、
   与 2.0 教程互相指路，任何一处改动都要同时改两套口径。

项目负责人判定：kojo1 属错误方向，要求**彻底删除、不留后路**，只保留可复用美学资产。

## 决策

删除 kojo1 及其全部派生物，工具只保留两种可写文件：

- **原生 `.ERB`**：新建向导的缺省档，不经转译，导出 / 部署字节原样带走；
- **Kojo 2.0 `.kojo`**：显式可选的现行写法；编译结果只在「编译预览」看，
  今天不落盘产物，导出 / 部署链不转译它（README 与教程如实说明）。

具体拆除：

| 面 | 处置 |
|---|---|
| `plugin-api` | 删 `sugar.ts` / `sugar-types.ts`；新建 `kojo-ext.ts`（只留 `KOJO_SOURCE_EXTENSION='.kojo'`）、`blank-text.ts`；`sugar-panels.ts` → `panel-rows.ts`；服务键删四枚 Sugar* |
| `kojo-core` | 删整个 `src/migrate/`；`transpile-service.ts` 迁入；新增 `event-args.ts` |
| 四个糖插件 + `kojo-lang` | 五个包整包删除（kojo-lang 的 2.0 语言面已由 `@kojo/kojo-lang` 承担） |
| 新建入口 | 新建 `ui-kojo-new-file`，只产 `.kojo` |
| 制品计划 | 删 `IgnoredDerivedArtifact` / `ignoredDerived`；`planArtifacts` 只剩 `{entries, transpiled:0, passthrough, untranspiledKojo2}` |
| 脚手架 | 语言档收两档（`native` / `kojo2`）；2.0 空壳补「函数形态」注释段，原生档不带案例块 |
| 条件矩阵 | 删填格子（`fill-overlay` / `fill-target` / `matrix-fill`、fillMode 全家、`.cmfill-*` 样式） |
| app 编辑器 | 删 `kojo-language`（Monarch）、糖预览派生 model、升糖折回、档位切流；重建只服务 ERB / 2.0 的 `monaco/kojo-*` 模块 |
| 教程 | 删 `.kojo1 语言教程`；口上教程与 2.0 教程改两档口径；语法全表收成 2.0 六节；删 v1 三份分件 |
| 迁移向导 | 组件、`.kojo2-wizard*` 样式、`--kojo2-progress` 注入一并删除 |

## 后果

- **正面**：语言面唯一化（`.kojo` = 2.0，`.ERB` = 原生）；制品计划零转译；UI 不再有
  "档位 / 双轨 / 迁移"这些已不存在的入口；教程从四本收成三本、口径单一。
- **负面 / 已接受的边界**：`.kojo1` 旧稿不再被识别为源文件（当纯文本读），没有自动迁移通道；
  2.0 仍不落盘 ERB，要把内容送进游戏须用原生 `.ERB` 写。这两点在教程与 README 中明说。
- **守门测试**：不放松。删除导致的账目变化（示例数量、教程本数、CSS 欠账）按"消费方消失"
  划账，而不是放宽判据；新增 2.0 空壳的函数形态段由脚手架测试钉住。
