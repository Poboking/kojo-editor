<div align="center">
  <img src="docs/assets/logo.png" alt="kojo-editor" width="120">

# kojo-editor

**简体中文** | [English](README_EN.md) | [日本語](README_JA.md)

![License](https://img.shields.io/badge/license-GPL--3.0--or--later-263146?style=flat-square)
![Platform](https://img.shields.io/badge/platform-Windows-0078d6?style=flat-square)
![Built with](https://img.shields.io/badge/Tauri_2_·_React_19_·_Monaco-24C8DB?style=flat-square)
![Latest Release](https://img.shields.io/github/v/release/Poboking/kojo-editor?style=flat-square)
![Downloads](https://img.shields.io/github/downloads/Poboking/kojo-editor/total?style=flat-square)
![CI](https://github.com/Poboking/kojo-editor/actions/workflows/ci.yml/badge.svg?branch=main)

**面向 era 系游戏的 ERB 编辑器，并提供口上创作、诊断与部署能力。**<br>
打开文件或文件夹即可开始；从 Untitled ERB 到游戏项目，按需使用。Windows 10 / 11。

</div>

<div align="center">
  <img src="docs/assets/erb-definition.gif" width="760" alt="跳转定义">
  <br><sub>光标停在调用处按 <code>F12</code>，跳进<b>另一份文件</b>里的定义</sub>
</div>

## 亮点

- **打开就写，不先绑定游戏项目**。`Ctrl+N` 新建 Untitled ERB，`Ctrl+O` 打开文件，`Ctrl+K Ctrl+O` 打开文件夹；普通文件夹就是通用 ERB 工作区，不是识别失败。编辑后按 `Ctrl+S` 保存，`Ctrl+Shift+S` 全部保存。
- **IDE 该有的动作都有，而且是跨文件的**。跳转定义 `F12`、速览 `Alt+F12`、跳到实现 `Ctrl+F12`、查找引用 `Shift+F12`（peek 浮窗按文件分组给命中数）、改名 `F2`（调用点一起改）、悬停看注释与形参表、参数提示、`Ctrl+Shift+O` 按符号跳转、同符号高亮与智能扩选。
- **编码与换行逐字节保持**。按声明编码读取（Shift-JIS / GBK / UTF-8 / UTF-16），写回保持原文件的换行风格与 BOM 形态——改一行不会把整份文件重排，也不会把 Shift-JIS 变成 UTF-8。
- **游戏目录默认只读**。普通写入只落在你显式批准的 `writablePaths` 或常驻作者工作区可写根内；需要写到允许域外时，走系统保存对话框授权的 `exportFile` 独立通道。
- **可选口上浏览与预览**。识别为游戏项目后，按 角色 → 家族 → 面 → 函数 找口上；`.ERB` 可就地显示成中文表层写法，**只改显示，文件一个字节都不动**，随时 `Ctrl+Alt+T` 切回原样。
- **可选口上诊断与验证**。函数名拼错、家族不完整、条件写法可疑等问题可直接定位；状态回放与条件矩阵帮你看「这句什么时候会说」。
- **可选口上项目与发布**。新建项目可选起手模板与许可协议，再显式**导出** ZIP 或**部署**进游戏。部署先把落点亮给你确认；目标已存在直接报错不覆盖，`.kojo1` 转译失败整批拒绝。导出与部署不是普通保存，`.kojo`（Kojo 2.0）目前也不会转译为 `.ERB`。
- **能查、能改键、能扩展**。命令面板 100+ 条命令，界面能做的事这里都搜得到，键位也能改；内置 `.kojo` 语言教程与语法全表；口上市场可拉取注册表安装别人发布的包，逐文件校验 sha256。

## 下载与安装

到 [Releases](https://github.com/Poboking/kojo-editor/releases/latest) 下载：

- **安装版** `kojo-editor_<版本>_x64-setup.exe`：双击按向导装，后续版本在「设置 → 更新」里一键升级。
- **绿色版** `kojo-editor_<版本>_x64-portable.zip`：解压后运行 `kojo-editor.exe`，不写注册表。需要系统装有 WebView2（Windows 11 自带，Windows 10 可能要[先装运行时](https://developer.microsoft.com/microsoft-edge/webview2/)）。

每个 Release 都附 `SHA256SUMS.txt` 可核对。安装包**没有代码签名**，首次运行 Windows 可能弹「已保护你的电脑」，点「更多信息 → 仍要运行」即可。

## 第一次打开

1. 首次启动直接进入工作台的内嵌开始页；按 `Ctrl+N` 新建 Untitled ERB，或用 `Ctrl+O` 打开文件、`Ctrl+K Ctrl+O` 打开文件夹；
2. 编辑后按 `Ctrl+S` 保存当前文件，按 `Ctrl+Shift+S` 全部保存；
3. 需要游戏项目能力时，再打开受支持的 era 游戏目录；工具会识别并建立口上索引。**普通文件夹不是错误**，无需先选游戏项目；
4. 游戏目录默认只读；浏览、诊断与预览不需要写权限。写入只走显式批准的路径或常驻作者工作区；域外导出另由系统保存对话框授权；
5. 口上模板、项目、导出、部署与验证都是可选的显式高级工作流，不是打开 ERB 的前提。

完整操作手册（新建项目、导出与部署、许可协议怎么选、状态注入的安全说明）在
[docs/USER-GUIDE.md](docs/USER-GUIDE.md)。

## 从源码运行

```bash
corepack enable
pnpm install
pnpm --filter @kojo/app tauri dev      # 开发运行（首次 cargo 编译约 20–30 分钟）
pnpm --filter @kojo/app tauri build    # 产出安装包
```

需要 Node.js 22、pnpm 11.22.0、Rust stable（MSVC 工具链）。环境矩阵、验证命令、插件与游戏适配器开发、发版流程见 [docs/DEVELOPER-GUIDE.md](docs/DEVELOPER-GUIDE.md)。

## 常见问题

| 问题 | 回答 |
|---|---|
| 会不会改坏我的游戏目录？ | 游戏目录默认只读，普通写入只允许你批准的路径；写前自动备份，并保持原编码与换行。`exportFile` 是独立的域外导出通道：系统保存对话框选择落点即授权，JavaScript 不决定目标路径，也不继承普通写权限。 |
| 支持哪些游戏？ | 已接 8 款 era 系游戏。eraTW 打磨得最细，eraFL 的口上是 XML 数据文件，其余几款的覆盖度不一。 |
| 和我直接编辑 `.ERB` 冲突吗？ | 不冲突。原生写法照常编辑，中文表层只是可选的读法。 |
| 有 macOS / Linux 版吗？ | 暂时没有，只有 Windows 10 / 11 x64。 |
| 装进游戏没反应？ | 引擎只读 `.ERB` / `.ERH`。原生 `.ERB` 可直接放置；封存层 `.kojo1` 需先转译；`.kojo`（Kojo 2.0）目前不转译，导出或部署只会原样带包。 |

## 文档

| 文档 | 给谁看 |
|---|---|
| [docs/USER-GUIDE.md](docs/USER-GUIDE.md) | ERB 用户及口上作者：打开、编辑、保存与可选口上工作流（不讲实现，目前中文） |
| [docs/DEVELOPER-GUIDE.md](docs/DEVELOPER-GUIDE.md) | 开发者：环境、验证、插件与适配器、发版 |
| [docs/KOJO-2.0-LANGUAGE-SPEC.md](docs/KOJO-2.0-LANGUAGE-SPEC.md) | `.kojo` 语言规格 |
| [docs/STATE.md](docs/STATE.md) | 测试与性能读数、已知欠账 |
| [AGENTS.md](AGENTS.md) | 给 AI 协作者的规矩与命令 |

## 贡献

欢迎。动手前请先读 [AGENTS.md](AGENTS.md)（铁律与协作纪律），改动前扫一眼
[docs/PITFALLS.md](docs/PITFALLS.md)。想加一款新游戏，看 [docs/DIALECT-AUTHORING.md](docs/DIALECT-AUTHORING.md)。
提 PR 之前先开一个 Issue 说一声，避免白做。

## 截图与演示

动图都从真界面录制，一条命令可重录（方法见 [docs/DEVELOPER-GUIDE.md](docs/DEVELOPER-GUIDE.md) §8）；
演示数据全为合成样本。静止截图摄于 2026-10-20 的界面，面板归位随批次会调整，以应用内实际为准。

<table>
  <tr>
    <td width="50%" align="center"><img src="docs/assets/erb-references.gif" width="420" alt="查找引用"><br><sub><b>查找引用</b> <code>Shift+F12</code> —— 改之前先看调用点散在哪几份文件</sub></td>
    <td width="50%" align="center"><img src="docs/assets/erb-completion.gif" width="420" alt="补全"><br><sub><b>补全</b> —— 台词、注释、字符串里不弹</sub></td>
  </tr>
  <tr>
    <td width="50%" align="center"><img src="docs/assets/editor-folding.gif" width="420" alt="折叠"><br><sub><b>折叠</b> —— 按函数体与区块收起来</sub></td>
    <td width="50%" align="center"><img src="docs/assets/editor-palette.gif" width="420" alt="命令面板"><br><sub><b>命令面板</b> <code>Ctrl+Shift+P</code> —— 搜命令、改键位</sub></td>
  </tr>
  <tr>
    <td width="50%" align="center"><img src="docs/assets/editor-search.gif" width="420" alt="全工程检索"><br><sub><b>全工程检索</b> —— 只记得一句台词时用它</sub></td>
    <td width="50%" align="center"><img src="docs/assets/app-editor.jpg" width="420" alt="主界面"><br><sub><b>主界面</b></sub></td>
  </tr>
  <tr>
    <td width="50%" align="center"><img src="docs/assets/app-condition-matrix.jpg" width="420" alt="条件矩阵"><br><sub><b>条件矩阵</b> —— 点已填色的格子跳到对应口上</sub></td>
    <td width="50%" align="center"><img src="docs/assets/app-syntax-reference.jpg" width="420" alt="语法全表"><br><sub><b>语法全表</b> —— 怎么写、编译成什么、写错提示什么</sub></td>
  </tr>
  <tr>
    <td width="50%" align="center"><img src="docs/assets/app-market.jpg" width="420" alt="口上市场"><br><sub><b>口上市场</b> —— 安装别人发布的口上包（图示为合成演示包）</sub></td>
    <td></td>
  </tr>
</table>

## 许可证

[GPL-3.0-or-later](LICENSE)。仓库不含任何游戏内容：README 里的动图与截图都来自合成样本，
测试用的真实语料只在本机已安装、由使用者自行授权的目录里被只读访问。

感谢 eraTW 与整个 era 社区这些年的创作积累。

作者：[**Poboking**](https://github.com/Poboking) · 问题与建议欢迎开 [Issue](https://github.com/Poboking/kojo-editor/issues)
