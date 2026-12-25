# kojo-editor · MCP 外部客户端接入指南

> 面向：**任意支持 MCP 的 Agent Harness**（见 §4 适配表；客户端名不写死在产品里）。
> 协议：MCP 2026-07-28。设计决策真源：`docs/adr/0013-mcp-transport-and-session-scope.md`。
> 能力注册表唯一真源：`packages/mcp-host/src/index.ts`（冻结契约 v1）。

kojo-editor 把编辑器能力以 MCP 暴露给本机 AI 客户端。客户端**不直接连编辑器**：
编辑器进程内跑一个仅回环的 HTTP 端点（`POST /mcp`），外部客户端由一个**零依赖 stdio shim**
（`tools/kojo-mcp.mjs`）转发换行分隔的 JSON-RPC 帧。shim 只转发帧、不跑内核、不读写项目文件、
不自动拉起编辑器（ADR-0003）。

```
外部 AI 客户端 ──stdio(JSON-RPC 换行帧)──▶ tools/kojo-mcp.mjs ──HTTP POST /mcp──▶ 编辑器内 Rust 端点
                                           (仅转发，不落盘)              (127.0.0.1 动态端口 + Bearer + Origin 白名单)
```

## 1. 启用（编辑器侧：「设置 › AI 接入」）

1. 打开编辑器「**设置 › AI 接入**」。主面板一屏只讲三件事：**① 一句承诺 + 状态灯**（这台编辑器是 Agent 的工作台，不是授权台）、**② 启用开关**（开一次，之后不用再管）、**③ 接入状态条**（本机检测到哪些 Agent 客户端、一键接入、是否已连上）。客户端名与数量来自宿主发现结果，界面不写死任何产品名。
   - **状态灯**三态：未启用 / 等待首次连接 / 已接入；已接入时显示回传的客户端名或「N 个客户端」。
   - **接入状态条**是全页唯一的状态陈述；操作回执（「token 已轮换」「启动失败：…」）优先显示，且保留到下一次操作，不会被周期刷新冲掉。
   - **详细设置默认全部折叠**在底部一行「更多设置」里，内部再收一层。展开一层是**能力档位**三选（选项标签带当前注册表实时工具数，如「完整（推荐）· 86 个工具」「只读 · 41 个工具」；读不到则省略数字不编造）与**可写工作区**路径 +「更改…」（系统目录对话框与登记同一命令）及承诺条；展开二层先给 8 项速览网格（逐项对应真实面板），再按「运行读数 / 接入确认 / 凭据与端点 / 会话与撤销」分区，并收进逐工具审批与调用审计。功能一个不删，只是不占首屏。容器断点按内容区实测校准（< 620px 才塌单列），默认设置宽度保持横排。
   - **默认档位与自动签发（Issue #4，2026-11-07 拍板）**：首次开启默认是「完整档」——端点在客户端**首条请求前**把 `tier='edit'` + 30 枚具名特权精确清单 + 当前常驻工作区 `rootId` 作为标准 `SessionGrant` 落进第四张表，新客户端连入即可用，无需在编辑器里逐项勾批。切到「只读档」只放行只读工具并同步未撤销活跃会话；切到「自定义档」停止自动签发（`policy:null`）、保留已有授权并展开两层供逐项审批。**人工撤销过的客户端永不被自动重批**（跨重启也不复活），已有人工精细授权不被覆盖。开启服务成功后编辑器会记住自启偏好（下次启动自动恢复服务与档位策略），显式关闭即取消自启；首次安装默认不自启。详见 ADR-0013「默认能力档与默认签发」增补段与 §6。
2. 打开「**启用 MCP 服务**」开关（Rust `mcp_start(enabled=true)`）。开启后，编辑器在 `app_data_dir` 写入**发现文件** `mcp-endpoint.json`，形如：

   ```json
   { "port": 54321, "token": "<运行时生成，勿复制进任何配置>", "endpoint": "http://127.0.0.1:54321/mcp" }
   ```

3. 同一页面可以**重新签发访问凭据**、查看已授权会话并逐行撤销客户端授权（授权记录落 `mcp_approvals.json`）。
   刷新页面后状态命令不回传明文、界面拿不到 token，但服务确实还在跑——「重新签发」按钮只认服务状态，
   不会跟着凭据一起消失；两步确认后仍是先收监听再首次签发，旧凭据立即失效。
   token 行只说明一件事：**凭据由发现文件托管，无需手动复制**——明文不在界面上显示，也不需要任何源码注释级的补充解释。

服务监听 **127.0.0.1 动态端口**，绝不 `0.0.0.0`；端口与 token 每次启动/轮换都会变，
**不要在任何客户端配置里写死端口或 token**。

### 1.1 如何确认「已经接上了」（两态互斥的接入界面，2026-11-06 改版）

「接入确认」区按连接状态**二选一**显示，不再同时出现引导与回执：

**未接入：一键接入。** 主面板列出宿主发现的本机 Agent 客户端，点「一键接入」即按 §4 的
adapter 逐个写入用户级配置（绝对路径 shim），重启客户端后首次调用自动连上；
不希望编辑器写配置时可用「复制配置」手工粘贴。
配置只指向 `node tools/kojo-mcp.mjs`，**不含 token / 端口 / 主机地址**
（token 由 shim 运行时从发现文件读），可安全粘进任何客户端配置。

**已接入：只剩正面回执。** 一行「**已接入 `<客户端名>` · N 分钟前**」（原始 ISO 时间与带 hash 的
id 收进悬浮提示），加一条**发现文件路径胶囊**（中间省略，如 `C:\Users\…\mcp-endpoint.json`），
胶囊上四个动作：`复制路径` / `打开所在目录` / `复制客户端配置` / `复制端点`。
端点取自状态响应真源，刷新页面后仍在、可复制。所有复制类按钮点击后短暂变「**已复制 ✓**」，
失败走通知——不再是无反馈的哑按钮。

握手是怎么被看到的（协议事实，两态共用）：

1. 客户端发起**首条已鉴权请求**（`initialize` 也算，哪怕它在 Rust 本地作答、不进审计），
   Rust 端点即在**有界内存接入台账**里按 `clientId` 记一条 `{clientId, ts, method}`，
   并推 `mcp://client-connected` 事件给设置页。
2. 设置页收到事件即翻到「已接入」回执；事件之外还有 4s 轮询兜底，事件丢帧也不会漏读数。
3. 宿主侧可用 `mcp_connections_query` 查同一份台账（服务未启动时**显式报错**，不回空表冒充「零接入」）。

**三个读数不是一回事**，界面已拆开显示（一主两辅：已握手客户端做大数，另两枚收成 chip），排障时别再混用：

| 读数 | 真源 | 含义 / 陷阱 |
| --- | --- | --- |
| 瞬时并发连接 | `mcp_status().clients` | 当前打开的 TCP 连接数；`Connection: close` 后立刻减，**不能**回答「客户端接上没」 |
| 已授权会话 | `mcp_status().authorizedSessions` / 授权记录（`mcp_approvals.json`） | 人批准过的未撤销会话；**授权 ≠ 连接**，批完没握手也会是 1 |
| 已握手客户端 | `mcp_status().connections` / `mcp_connections_query` | 本次运行时真实触达端点、按 `clientId` 去重的客户端；这才是「接上了」 |

状态机相应分四相：`未启动` → `未授权` → `待握手` → `运行中（已握手）`；
`失败` / `处理中` 仍以独立徽标可见。台账**纯内存、上限 64 条**，不写盘、不复用
`mcp_audit.jsonl`；`mcp_stop` / token 轮换即清空，旧读数不会冒充「还连着」。
接入事件是宿主 → WebView 的 UI 通知，**不是** MCP server→client 协议通知，线协议一字未改。

页面上其余详细面板**全部收在底部「更多设置」折叠里，默认不占首屏**（内部再收一层高级项）。
游戏目录只读、写域限常驻可写根、`exportFile` 唯一域外通道这些边界由编辑器内核保证，
**不是需要用户在界面上逐项批准的开关**；权限决策交给 Agent 客户端自己。展开后各面板仍按同一目标态呈现：

- **已授权会话是一张表**：客户端 / 档位 / 连接态（已接入 / 未接入）/ 最近握手 / 行内撤销，
  全页只出现这一次客户端列表；撤销动作走宿主命令 `mcp_revoke`，语义不变。
- **审批区**：没有已授权会话时整块锁定并引导先完成接入；有会话时按族分组
  （文件树 / 启动器·只读 / 启动器·生命周期与写），每条工具一句**真实功能描述**，
  底部粘性操作条常显「批准所选（N）」。审批的机器契约一字未变：仍是 `mcp_approve`、
  fail-closed、`approvedTools` 逐工具**精确列名**——分组与描述只是呈现方式，授权语义零放宽。
- **审计面板**（T3 改版，2026-11-28）：按 `sessionId` **分组**，组头给 sessionId / clientId /
  条目数 / 时间范围，组内按 `ts` 升序＝时间线；无 `sessionId` 的旧条目落「未标注会话」组，
  **绝不静默丢弃**。行内仍是五列，但**耗时让位给「原因」列**：时间 / 工具 / 结果 / 原因 / 落点
  ——`note`（`tier_filtered` / `privileged_not_approved` / `market_fail_closed`）从悬浮提示
  提到屏上，渲染人话文案，`hint`（下一步怎么办）进 `title`；未知原因码**原样显示原文**
  （新码上线不会变成一片空白）。`argsDigest` / `clientId` / `sessionId` / 完整 ISO 时间 /
  `elapsedMs` 仍全在 `title`。空态分「还没有审计条目」与「没有匹配当前筛选」两种，过滤能力不变。
  机器码文案真源＝`app/src/mcp/mcp-error-copy.ts`（42 枚 `E_*` + 3 枚原因码），
  覆盖闸在 `mcp-audit-panel-groups.test.ts` A5——源码里多出一枚没文案的码就红。
  `formatAuditEntry` 是**文本导出面**，输出逐字不变（文案表只作用于视觉行）。

整节视觉与全站设置页同一语言：平铺分组 + 组间发丝线分隔，无卡片套卡片；按钮分主（实底）/ 次（描边）/ 危险（红描边）三档并配图标；按族分组的工具清单是发丝线表格，不是 29 张卡；明 / 暗 / 薄荷三主题自适应，窄屏按容器宽度塌成单列且主读数仍排第一。

> 还没看到「已接入」？按 §7 / §9 排障：先确认发现文件在不在、token 是不是刚轮换过、
> 客户端配置里的 shim 路径是否为绝对路径，再确认授权记录里是否已逐项批准要用的工具。

## 2. 发现文件位置与 token 轮换

### 2.1 各平台的默认发现文件位置

shim 按**当前平台**自动定位 Tauri `app_data_dir()`（应用标识 `dev.kojo.editor`）下的
`mcp-endpoint.json`，与 Rust `mcp_start` 写入的位置一致，**无需手动指定**：

| 操作系统 | 判定依据 | 发现文件完整路径 |
| --- | --- | --- |
| Windows | `process.env.APPDATA` | `%APPDATA%\dev.kojo.editor\mcp-endpoint.json` |
| macOS | `~/Library/Application Support` | `~/Library/Application Support/dev.kojo.editor/mcp-endpoint.json` |
| Linux | `$XDG_DATA_HOME`（须为绝对路径，相对值按 XDG 规范忽略），缺省 `~/.local/share` | `~/.local/share/dev.kojo.editor/mcp-endpoint.json` |

第四张授权表 `mcp_approvals.json` 与审计日志同样落在上述目录。

> **定制 / 兜底**：只有改过 `app_data_dir()` 落点、跑在未知平台、或 CI / 端口转发时，
> 才需要显式指定：
>
> - `KOJO_MCP_ENDPOINT_FILE=/abs/path/to/mcp-endpoint.json`（指向上表对应路径）；
> - 或 `KOJO_MCP_ENDPOINT` + `KOJO_MCP_TOKEN` 成对覆盖（见 §3.2，此时完全跳过发现文件）。
>
> 未知平台、Windows 缺 `%APPDATA%`、主目录无法确定时 shim 一律 **stderr 给可执行提示 + exit 2**，
> 绝不猜路径、不回落空 token。

### 2.2 token 轮换

- 设置页「轮换 token」→ 编辑器重写 `mcp-endpoint.json` 与 Bearer 校验用 token → 旧 token 立即失效（HTTP 401）。
- shim **每次启动**都重新读发现文件，因此轮换后**重启客户端 / shim 即可**，无需改配置。
- **绝不**把 token 写进任何客户端配置（TOML / JSON / JSONC / YAML，含 §4 自动写入的产物）、
  示例文件、环境变量提交物、日志或 stdout：
  - 示例配置里没有 token 字段；token 一律运行时从发现文件读；
  - shim 的所有失败提示只描述失败类型与处置，从不回显 token 值；
  - 仅 CI / 端口转发场景才用 `KOJO_MCP_TOKEN` 覆盖，且只经进程环境注入，不落盘。

## 3. stdio shim 用法

客户端把 shim 当作 stdio MCP server 拉起：

```
node tools/kojo-mcp.mjs
```

- `stdin`：每行一条 JSON-RPC 请求 / notification。
- `stdout`：每行一条 JSON-RPC 响应帧（普通请求一一对应）。
- `stderr`：仅失败时的可执行提示。
- 退出码：`0` 正常（stdin 关闭）；`2` 发现文件/参数/端点解析失败；`3` 连接失败（编辑器未启用）；`4` HTTP 非 2xx / 鉴权失败。

### 3.1 默认行为（推荐）

不带任何 `KOJO_MCP_*` 环境变量时，shim **只读发现文件**：
不猜默认端口、不回落空 token、不吞错、不自动拉起编辑器。

### 3.2 环境变量覆盖（CI / 本地端口转发）

| 变量 | 作用 |
| --- | --- |
| `KOJO_MCP_ENDPOINT` | 覆盖地址：`host:port` / `host:port/path` / `http(s)://host:port[/path]`；端口须 1..65535，默认 path `/mcp` |
| `KOJO_MCP_TOKEN` | 覆盖 token（运行时密钥，勿提交、勿写进配置示例） |
| `KOJO_MCP_ENDPOINT_FILE` | 覆盖发现文件绝对路径（夹具 / 定制 `app_data_dir` 落点 / 未知平台用） |

- `KOJO_MCP_ENDPOINT` + `KOJO_MCP_TOKEN` **齐备** ⇒ 完全跳过发现文件。
- 只给其一 ⇒ 在发现文件基线上覆盖对应字段。
- 地址中的 query / userinfo 一律丢弃且**不回显输入值**（防误把嵌在地址里的密钥打进日志）。

### 3.3 JSON-RPC notification

无 `id`（或 `id: null`）/ `notifications/*` 的帧是 notification。shim **转发后即继续主循环**：
不等待其响应、不往 stdout 写合成响应帧、不挂住后续请求；其连接失败只在 stderr 提示且不终止后续帧。
客户端不要在 notification 后等待响应帧。

### 3.4 shim 不做什么

不装载 kernel、不读写项目文件、不新增外部 npm 依赖、不打包 Node sidecar、不自动拉起编辑器、
不缓存 token。真正的会话、能力注册表与授权都在已运行的编辑器进程内。

## 4. 常见 Agent Harness 的 MCP 接入适配

### 4.1 为什么要适配

MCP 的传输是一致的（stdio 换行帧），但**各家配置文件落点、文件格式与字段形状互不相同**：
顶层键有 `mcpServers` / `servers` / `context_servers` / `mcp` / `mcp_servers` / `extensions`；
格式有 JSON、JSONC、TOML、YAML；stdio entry 有 `command+args`、`command:[...]`、`cmd+args`，
环境变量名有 `env` / `environment` / `envs` 三种；部分客户端还要求显式 `type` 或 `source`。
照抄一份「通用 JSON」到所有客户端会静默写坏配置——所以适配必须是**逐项的**。

本项目的做法是：**一个 adapter 注册表 = 一条真源**。

- `tools/mcp-harness.mjs`：26 个 adapter 的路径解析、发现、配置生成、合并写入、卸载、`doctor` 自检；
  同时是 CLI（`detect` / `connect` / `disconnect` / `doctor`，`--json` 输出机器可读结果）。
- Tauri 宿主侧 `mcp_harness_query` / `mcp_harness_configure`：把 CLI 桥给 WebView，**只读 JSON、透传结果**，
  不自己解析任何客户端配置，也不硬编码任何 Harness 名。
- 设置页「AI 接入」只消费宿主回传的 `harnesses[]`，客户端名、检测数量、已连数量全部由数据驱动，
  **界面里没有任何具体 Harness 名字面量**。换一个 Harness 生态，不需要改 UI 文案。

### 4.2 一键接入（默认路径）

主面板「一键接入」→ `mcp_harness_configure` → 对所有 `detected` 的 adapter 逐个写入**用户级**配置：

1. 只 upsert 名为 `kojo` 的那一项，完整保留用户已有的其它 server、注释与键顺序；
2. 写盘走「临时文件 → rename」原子替换，写前留一份 `<file>.kojo-bak`；任一项失败写进 `errors` 并上屏，
   **不静默跳过、不伪造成功、不拖累其它客户端**；
3. 重复接入幂等；断开接入只删自己那一项，可撤销；
4. 重启对应客户端（或在 MCP 面板刷新）后首次调用即自动连上。

未检测到任何客户端、或不想让编辑器写配置文件时，仍可用「复制配置」手工粘贴，或直接用 §4.5 的样例。

**当前边界（如实）**：宿主按 `KOJO_TOOLS_DIR` → 从可执行文件路径逐级向上找 `tools/mcp-harness.mjs`
→ 编译期仓库根 的顺序定位 CLI，因此一键接入面向**从源码运行的编辑器**；
`node` 是外部运行时，不打包 sidecar。将来做安装包分发时，需要把 `tools/kojo-mcp.mjs` 与
`tools/mcp-harness.mjs` 注册为 Tauri resource 并让宿主从 `resource_dir()` 解析——届时才算覆盖打包形态。
定位失败会显式报错并列出尝试过的路径，不静默降级、不写假配置。

### 4.3 适配规范总表（26 项）

路径中 `~` = 用户主目录；Windows 的 `<APPDATA>` = `%APPDATA%`，`<VSCODE_USER>` = `<APPDATA>/Code/User`（macOS
为 `~/Library/Application Support/Code/User`，Linux 为 `$XDG_CONFIG_HOME/Code/User`）。默认只写**用户级**路径，
项目级路径仅作元数据保留，避免污染用户仓库。

| id | 显示名 | 用户级配置路径 | 格式 | 顶层键 | stdio entry 形状 |
| --- | --- | --- | --- | --- | --- |
| `claude-code` | Claude Code | `~/.claude.json` | JSON | `mcpServers` | `{command,args}` |
| `claude-desktop` | Claude Desktop | `<APPDATA>/Claude/claude_desktop_config.json` | JSON | `mcpServers` | `{command,args}` |
| `cursor` | Cursor | `~/.cursor/mcp.json` | JSON | `mcpServers` | `{command,args}` |
| `windsurf` | Windsurf | `~/.codeium/windsurf/mcp_config.json` | JSON | `mcpServers` | `{command,args}` |
| `vscode` | VS Code | `<VSCODE_USER>/mcp.json` | JSON | **`servers`** | `{type:"stdio",command,args}` |
| `cline` | Cline | `<VSCODE_USER>/globalStorage/saoudrizwan.claude-dev/settings/cline_mcp_settings.json` | JSON | `mcpServers` | `{command,args,disabled:false}` |
| `cline-cli` | Cline CLI | `$CLINE_DIR` 或 `~/.cline` → `data/settings/cline_mcp_settings.json` | JSON | `mcpServers` | `{command,args,disabled:false}` |
| `codex` | Codex | `$CODEX_HOME` 或 `~/.codex/config.toml` | **TOML** | `[mcp_servers.kojo]` | `command` / `args` |
| `gemini-cli` | Gemini CLI | `~/.gemini/settings.json` | JSON | `mcpServers` | `{command,args}` |
| `zed` | Zed | `<APPDATA>/Zed/settings.json`；Linux `$XDG_CONFIG_HOME/zed/settings.json` | JSON | **`context_servers`** | `{source:"custom",command,args,env:{}}` |
| `opencode` | OpenCode | `~/.config/opencode/opencode.jsonc`（或 `.json`） | JSONC | **`mcp`** | `{type:"local",command:[…],environment:{},enabled:true}` |
| `continue` | Continue | `~/.continue/config.yaml` | **YAML** | `mcpServers`（列表） | `{name,type:"stdio",command,args}` |
| `goose` | Goose | `<APPDATA>/Block/goose/config/config.yaml`；其它 `~/.config/goose/config.yaml` | YAML | **`extensions`**（列表） | `{name,cmd,args,envs:{},type:"stdio",timeout:300}` |
| `antigravity` | Antigravity | `~/.gemini/config/mcp_config.json` | JSON | `mcpServers` | `{command,args}` |
| `kiro-cli` | Kiro CLI | `~/.kiro/settings/mcp.json` | JSON | `mcpServers` | `{command,args}` |
| `kilo-code` | Kilo Code | `$XDG_CONFIG_HOME/kilo` 或 `~/.config/kilo/kilo.jsonc`（Windows 同） | JSONC | **`mcp`** | `{type:"local",command:[…],environment:{},enabled:true}` |
| `kimi-code` | Kimi Code | `$KIMI_CODE_HOME` 或 `~/.kimi-code/mcp.json` | JSON | `mcpServers` | `{transport:"stdio",command,args}` |
| `hermes` | Hermes Agent | `$HERMES_HOME` 或 `~/.hermes`；Windows 默认 `%LOCALAPPDATA%/hermes` → `config.yaml` | YAML | **`mcp_servers`** | 具名映射 |
| `github-copilot-cli` | GitHub Copilot CLI | `$COPILOT_HOME` 或 `~/.copilot/mcp-config.json` | JSON | `mcpServers` | `{type:"stdio",command,args,tools:["*"]}` |
| `grok-build` | Grok Build | `$GROK_HOME` 或 `~/.grok/config.toml` | TOML | `[mcp_servers.kojo]` | `command` / `args` |
| `junie` | Junie | `$JUNIE_HOME` 或 `~/.junie/mcp/mcp.json` | JSON | `mcpServers` | `{command,args}` |
| `mastracode` | Mastra Code | `~/.mastracode/mcp.json` | JSON | `mcpServers` | `{command,args}` |
| `pi` | Pi | `$PI_CODING_AGENT_DIR` 或 `~/.pi/agent/mcp.json` | JSON | `mcpServers` | `{command,args}` |
| `fx` | fx | `~/.fx/mcp.json` | JSON | **`mcp`** | `{type:"local",command:[…],enabled:true}` |
| `mcporter` | MCPorter | `~/.mcporter/mcporter.json` | JSON | `mcpServers` | `{command,args}` |
| `factory-droid` | Factory Droid | `~/.factory/mcp.json` | JSON | `mcpServers` | `{type:"stdio",command,args}` |

「`{command,args}`」= `command: "node"`、`args: ["<shim 绝对路径>"]`（`env` 仅当需要时才写）。
TOML / YAML 走受控文本 upsert，不做全量反序列化，以保留注释与用户其它配置。

### 4.4 适配层铁律

- 配置里**只有** `node` + shim 绝对路径，**不含 token、端口、主机地址、`authorization`**；
  凭据由 shim 运行时从发现文件读（§2 / §3）。
- 发现逻辑只看「应用目录 / 配置文件是否存在」，不扫描进程、不上传任何信息。
- 写入前备份、原子替换、可撤销、幂等；失败逐项显式上报，不静默、不兜底假数据。
- 具体 Harness 名只存在于 adapter 注册表一处；UI、Rust 宿主、测试断言都只消费 `name` 字段。

### 4.5 手动接入样例（兜底）

| 文件 | 适用 |
| --- | --- |
| `examples/mcp/codex.toml` | TOML 形态（`[mcp_servers.*]` 段）的客户端 |
| `examples/mcp/deepseek-harness.json` | 通用 `mcpServers` 配置 |
| `examples/mcp/generic-mcp.json` | 其它通用 MCP 客户端的 `mcpServers` 形态 |

三个示例都：`command = "node"`、`args = ["tools/kojo-mcp.mjs"]`、路径用占位说明（在仓库根目录启动客户端即可解析）、
**不含任何 token**。一键接入写入的是**绝对路径**版本，不依赖启动目录。

### 4.6 规范来源

Codex CLI 官方文档（`developers.openai.com/codex/mcp`）、Claude Code / Claude Desktop / Cursor / Windsurf /
VS Code Copilot / Zed / Gemini CLI / OpenCode / Continue / Goose 各自官方 MCP 文档，
以及开源项目 `neon-solutions/add-mcp`（Apache-2.0）的 `src/agents.ts` 适配器与跨平台路径实现。
检索与核对日期：2026-11-07。

## 5. 暴露的能力概览

能力注册表唯一真源 `packages/mcp-host/src/index.ts`（冻结契约 v1）。按 `node tools/mcp-inventory.mjs --print`
盘点：`tools` 共 **86** 个，按 tier 分组 `read 41 / edit 15 / privileged 30`（详见 §6 授权模型；2026-11-06 第四/五波只读补齐、余项① / ⑤、B3 编辑器写腿、B2 结构化批读、B4 启动器族、B10 打开文档面落地后按同一命令复核；2026-11-27 v0.4.3 发版按 `node tools/mcp-inventory.mjs --json` 重钉）。
这些是**规范定义**的计数；`tools/list` 还会按会话 `tier` 与第四张表进一步过滤，危险工具默认缺席。
另外，生产真源会把命令面板命令投影成同名工具（`commands.list` 读数与工具 `tier` 同源），但它们
**一律按 `privileged` fail-closed**，默认不出现在 `tools/list`、也不接受 `edit` 会话调用（§6）；
上面的 86 个具名工具计数不含这部分（命令面板投影的条数即 `commands` 读数，见 §10.5）。

### 5.1 tools（按 tier，面向模型）

| tier | 代表工具 | 说明 |
| --- | --- | --- |
| `read` | `project.info` `fs.tree` `fs.readFile` `fs.readMany` `fs.stat` `search.all` `workspace.searchAll` `problems.diagnostics` `document.active` `commands.list` `editor.info` `editor.selfCheck` `io.listDir` `io.workspaceRoots` `semantic.definitionAt` `semantic.referencesAt` `semantic.hoverAt` `semantic.suggestAt` `semantic.documentSymbols` `semantic.tokens` `semantic.codeActionsAt` `semantic.diagnostics` `lang.foldingRanges` `lang.highlightsAt` `lang.signatureAt` `lang.markers` `diff.compare` `state.replay` `preview.document` `app.dataDir` `codec.encodeString` `fs.pathExists` `fs.statFiles` `lang.lensesAt` `lang.selectionRangesAt` `editor.cursor` `tasks.status` | 只读；`readOnlyHint: true` |
| `edit` | `fileTree.create` `fileTree.update` `problems.quickFix` `tasks.start` `tasks.cancel` `editor.setValue` `editor.type` `editor.setCursor` `editor.setSelection` `editor.revealLine` `editor.openDocument` | 需会话 `tier >= edit`；只有 `fileTree.*` 触盘写双闸，其余三种形态见 §5.4，`editor.openDocument` 的可观测回执见 §5.9 |
| `privileged` | `fileTree.remove` `fileTree.rename` + 启动器族 27 枚（`launcher_instance_{list,get,update,remove,duplicate}` · `launcher_content_{list,diagnose,apply,uninstall,set_enabled,set_order}` · `launcher_process_{list,status}` · `launcher_task_{list,cancel}` · `launcher_save_{list,backups,backup,restore,delete_backup,apply_import}` · `launcher_log_{sessions,tail,read}` · `launcher_project_hash` · `launcher_start` · `launcher_stop`） | 默认**不进 `tools/list`**；须宿主经第四张表**逐工具名精确批准**（面板那张三张表同源，见 §5.4 与 §6） |

每个工具都有面向模型的 `description`、严格 `inputSchema`、正确 `tier` + `annotations`；
执行统一走 `runSupplemental` / `runSemantic` 等宿主钩子，未接线时显式 `NOT_WIRED`，
**绝不返回空串假实现**。写类只收项目根内**相对路径**：`RELATIVE_PATH_SCHEMA` 拒绝绝对路径、
盘符、`..` 逃逸，执行层再用 `approvedRoots` 复核。

### 5.2 resources（`kojo://project/*`、`kojo://tasks`、`kojo://server/*`）

`snapshot` / `file-tree` / `diagnostics` / `validation-failures` / `commands` / `plugins` / `events` / `active-document` / `fs-freshness` / `tasks` / `reloads` / `capability-face`。
所有资源文本都有**截断上限**并带显式 `truncated` 标记；插件状态 `inactive` 与 `missing[]` 必须可见，不静默。
**枚数有两个数，别混说**：`MCP_RESOURCE_SPECS` 规格清单 **11** 条，运行期 **12** 条——生产 `real-sources.ts`
另注入一枚 `fs-freshness`（走 `deps.resources`，同 URI 可覆盖内置项）。判据 `mcp-capability-face.test.ts` ⑦
把这两个数分开钉住，免得「文档 11 / 代码 10」互相冤枉。

`fs-freshness`（2026-11-06 余项③＝`b90d79bb`）自述监视覆盖与两张有界账本读数；同一批把判定结果附在**只读应答**
的 `fsFreshness` 字段上（不可用 / 未覆盖 / 无基线 / 账溢出 ⇒ `stale:null` + `staleReason`，绝不乐观 `false`）。
**窗内的自写回声那一格已从「乐观 false」改成「读时真 stat 复核」**（B8 发起＝`283c35d8`，B13 把只读腿改用异步入口
＝`843f420a`）：判据 `mtimeMs` + `size` 双等、核出的外部写如实进改动账并归因 `unattributed`、判不了仍 `null` + 理由，
逐格形态与成本见 §5.10。

`reloads`（WP-3b＝`b12d3b2b`）是多项目驻留换代的有界账本：`project.evicted` / `project.reload` 原始事件 +
`reload.result` 回执，`claim=reloaded` 只在同源证明齐全时给，溢出走 `dropped` 计数。

`capability-face`（WP-6a＝本批）是**派生**资源——不接任何外部真源，读时按本会话 `scope` 现算 registry 自己：
`visible` / `hidden` 逐档计数、`tools/list` 一帧字节、传输闸余量。三条口径写在面上：
①`hidden` **只给计数不给名字**（不可见面的名字本身就是未授权信息）；②「全量面」取 `allTools` 而不是
`listTools(privileged)`（未逐项批准时后者照样看不到 privileged 面，拿它当分母会把账算成负数）；
③只覆盖 tier 判定，`market_*` 的 fail-closed 在 Rust 端，不在本账里冒充。
选 resource 而不是新工具：`tools/list` 的 desc 余量只剩 874 B，按「增面前先瘦」的纪律，**零 tools/list 增量**是唯一说得过去的形态。

### 5.3 prompts（骨架，零游戏名词）

`workflow.triage-diagnostics` / `workflow.author-review` / `workflow.safe-refactor`。
骨架**零游戏名词**，领域知识只能经 `mcp.prompt` 槽注入（`collectPromptSlotFragments`）；
缺槽时显式标注「领域槽未注入」，绝不编造领域事实。

### 5.4 写腿状态段（真值自 `node tools/mcp-inventory.mjs --json` 的 `writeLegs`）

2026-11-06 第四波收口时 **wired 4 / NOT_WIRED 1**；余项① 收口（`b8ff59d4`）后 **wired 5 / NOT_WIRED 0**；
余项⑤ 收口（`784cc077`）后 **wired 7 / NOT_WIRED 0**；B3 编辑器写腿批（`f3dad97c`）后 **wired 12 / NOT_WIRED 0**；
B4 启动器族（`e1e9de71`）后 **wired 39 / NOT_WIRED 0**；B10 打开文档面（`3b13f7ad`）后 **wired 40 / NOT_WIRED 0**；
此后 B24 / B25 与 MCP-PERF S 系继续推进，2026-11-28 复核 **wired 45 / NOT_WIRED 0**（真值以 `mcp-inventory --json` 的 `writeLegs` 为准）。
下表逐条点名那 12 枚编辑器/文件/任务面写腿（`editor.openDocument` 见 §5.9）；
启动器 27 枚（13 只读 + 14 生命周期/写）的接线与授权口径见 §5.6——**它们同样一枚都不许挂空串**。

| 工具 | tier | 状态 | 真源 |
| --- | --- | --- | --- |
| `fileTree.create` | `edit` | wired | `createFileExclusive` / `createDirExclusive` |
| `fileTree.update` | `edit` | wired | `kernel.io.writeText`（`write_file_bytes`） |
| `fileTree.remove` | `privileged` | wired | `kernel.io.removeFile` / `removeDir` |
| `fileTree.rename` | `privileged` | wired | `kernel.io.rename`（`from`/`to` 双端过闸） |
| `problems.quickFix` | `edit` | wired | 宿主 `provideCodeActionsFor` 既有签发 id（`pane-N:贡献id#seq`）+ 有界台账（≤300 条 / 10min TTL）；apply＝Monaco 模型内单次 `executeEdits`（一个撤销步、可见脏、**不落盘**，零 io/invoke/bus）；文档版本前进或换页 ⇒ 旧 id 显式 `E_QUICKFIX_DOC_CHANGED` |
| `tasks.start` | `edit` | wired | 缺口 `search_text` / `convention.linter.run(opts)`——起一条真长操作，改的是**运行态**（任务表 + 在途请求），两种 kind 都不落项目盘 |
| `tasks.cancel` | `edit` | wired | 缺口 `cancel_search`（按行内持有的 `searchId` 认领，**不接受调用方传 id**）/ 本轮 `AbortSignal`；取消是**请求**语义，终态才是事实 |
| `editor.setValue` | `edit` | wired | 缺口 `setValue`（`install-debug.ts` 同一实现腿）：整篇替换 Monaco 模型，**必回读核对**，不过 ⇒ `E_EDITOR_APPLY_UNVERIFIED`；只读实例显式 `PERMISSION_DENIED` + `E_EDITOR_READ_ONLY` |
| `editor.type` | `edit` | wired | 缺口 `type`：光标处插入，走 `executeEdits` ⇒ **一个撤销步**且移动光标；同上回读核对与只读拒绝 |
| `editor.setCursor` | `edit` | wired | 缺口 `setCursor`：1-based 行列由调试面同一 `normalizeCursorTarget` 严格校验，脏值（0-based / 小数 / 缺 line）`INVALID_ARGS` 且**零调用**真源 API；夹取如实标 `clamped` |
| `editor.setSelection` | `edit` | wired | 缺口 `setSelection`：1-based 四点，越界行拒绝、超线尾列夹取并如实回报；正文不动（`contentChanged:false`） |
| `editor.revealLine` | `edit` | wired | 缺口 `revealLine`：`center` / `top` / `nearest` 三档（不发明 `bottom`），超文末行夹到末行并回报 `requestedLine` vs `revealedLine`；视口方法抛错就报错误，不静默成功 |

三种形态要分清：**四枚盘写腿**（`fileTree.*`）一律叠**双闸**——写闸一第四张表 `approvedRoots` 复核，写闸二内核 `writablePaths` 写原语；成功后广播 `file.changed`（remove 发 `unlink`、rename 发源 `unlink` + 目标 `add`）。
**六枚模型侧写**（`problems.quickFix` + `editor.*` 五枚）**不落盘**：只改 Monaco 模型（可撤销、留脏，回执恒带 `saved:false` 与真实 `dirty` 读数——脏值取自 `EditorPane.computeDirty` 同一条表达式 `getAlternativeVersionId() !== editorModelPool.baseline(path)`，monaco 0.57 的 `ITextModel` **没有** `isDirty`，拿不到就 `dirty:null` + 理由，不另立第二份脏账），落盘仍只经上面两闸；`editor.*` 五枚按 `paneId` 显式反查实例，**这一面没有「当前聚焦」语义**（禁用 `focusedCtx()`），pane 不在 ⇒ `NOT_WIRED` + `E_EDITOR_PANE_GONE`，绝不 `applied:true` 冒充。
**两枚运行态写**（`tasks.*`）不占盘、不触双闸。三类一律判 `edit` ⇒ read 会话直调被端点 `E_TIER_DENIED` 拒（`editor.*` 五枚与 `tasks.*` 两枚同批点名进 Rust `EDIT_TOOLS_EXACT`，端点级回归钉「拒在 emit 之前 ⇒ 桥零调用」+ 逐条 Denied 审计）。
`privileged` 具名工具（现 **30** 枚：`fileTree.remove` / `fileTree.rename` + 启动器族 27 枚 + `commands.run`，见 §5.6 / §5.7）默认不进 `tools/list`、按工具名精确批准；`exportFile` 对话框仍是唯一域外写法定通道。
`NOT_WIRED` 一律显式抛错可见，**绝不挂空串假实现**。

### 5.5 分页与游标（B1 批＝`5f8c8df5`）

- **为什么需要**：旧面一旦超界就切一半返回，AI 客户端**无从知道自己少读了什么**。现在超界面改可续读：
  **25 面**声明 `cursor`（真源＝`packages/mcp-host/src/index.ts` 里展开 `...PAGE_PROPS` 的 25 枚规格：
  B1 的 13 枚 `semantic.diagnostics` / `semantic.documentSymbols` / `fs.tree` / `search.all` /
  `workspace.searchAll` / `problems.diagnostics` / `commands.list` / `document.active` / `fs.readFile` /
  `io.listDir` / `io.workspaceRoots` / `editor.selfCheck` / `lang.markers`，B2 加 `fs.readMany`，
  B4 的启动器只读面 11 枚 `launcher_instance_list` / `launcher_content_list` / `launcher_content_diagnose` /
  `launcher_process_list` / `launcher_task_list` / `launcher_save_list` / `launcher_save_backups` /
  `launcher_log_sessions` / `launcher_log_tail` / `launcher_log_read` / `launcher_project_hash`）。
- **游标里装的是什么**：全量快照的 FNV-1a 指纹（列举面按稳定 key、文本面按正文），检索面按**已消费前缀指纹**
  （拿不到全量就不假称拿得到）。编解码真源 `packages/mcp-host/src/index.ts` 的
  `pageFingerprint` / `encodePageCursor` / `decodePageCursor`，两面共用 `paginateByCursor` / `paginateText`。
- **页间被改怎么办**：指纹对不上 ⇒ `changedDuringPaging:true` + offset 归 0（旧行为是盲切旧偏移＝静默错位）。
- **越界 / 脏游标**：显式 `INVALID_ARGS`，**不回空页冒充到底**；`decodePageCursor` 对 17 类脏值返 `null`，
  schema 的 `pattern` 与解码器逐字对拍。
- **完整性自证**：真语料大文件（>200K 字符）走 `fs.readFile` 游标腿逐页取满，**拼接与一次性读逐字符等值**；
  语料不在盘的兜底＝30 万字符确定性夹具跑同一条断言（两条都不静默缺席）。
- **引擎墙**：检索单次封顶 `SEARCH_ENGINE_HARD_CAP = 5000` 条命中，触墙时 `hasMore:false` +
  `engineWallReached` + `knownTotal:false` + note（请缩 query 或改逐文件 `fs.readFile` 分页），
  绝不把「页并集」谎称成「真命中总数」。
- **上限真值未放宽**：`RESOURCE_TEXT_LIMIT 24_000` / `RESOURCE_ITEM_LIMIT 200` / 文档 `8_000`（经
  `slimActiveDocument` 实测）/ 列举面 `64Ki` / 检索 `5000`，用例逐字断言；`limit` 超上限按面 clamp
  （`fs.readFile` 65000、`commands.list` 500、`io.listDir` 与 `fs.tree` 5000、`searchAll` 200）。
- **刻意 deferred（逐面要建模旧别名，不硬套游标）**：`lang.foldingRanges`（≤2000 仍 slice）、`lang.lensesAt`、
  `lang.selectionRangesAt`、`fs.statFiles`；位置型单点面（`semantic.definitionAt` 等）一页即窗口。
- **严格化收口（B27，2026-11-06）**：带参分页面的 `additionalProperties: false` 已全套落地——B11
  `fc516b0a` 把 74 处顶层入参严格化，B16 `586eafc7` 补齐 `search.all` / `workspace.searchAll` 两枚检索面（`resumeBySlice`
  同批进 `properties`），B22/B25 起新面出厂即严格；B27 再补一层**嵌套对象闸**（`mcp-arg-strictness.test.ts`
  结尾一节：注册表里任何 `type:'object'` 节点漏 `additionalProperties:false` 当场红，唯一豁免＝`commands.run`
  的 `args`——它必须放行任意键，合法键集在腿里按所选命令逐枚 `argsSchema` 校验）。旧别名（`length`/`maxChars`/
  `maxResults`/`maxEntries`）全部在 `properties` 里显式声明，严格化不再误拒合法旧用法。

### 5.6 批读面与启动器族（B2＝`e5406978` · B4＝`e1e9de71`）

- **`fs.readMany`（read 档，结构化批读）**：真源＝`kernel.io.readTexts`（契约 `packages/plugin-api/src/io.ts:102`
  ——与 `readText` 同一条编码探测 / BOM / EOL 管线、**每批一次 IPC**、**逐文件失败不抛整批**、可命中会话文本缓存）。
  入参 `relPaths`（与 `fs.statFiles.relPaths` / `fs.readFile.relPath` 同族口径，**不叫 `paths`**）、
  `offset` / `limit` / `cursor` 复用 §5.5 的 `PAGE_PROPS`；**硬上限 64 条/次**，超限整批 `INVALID_ARGS` + 分批指引，
  零静默截断；页闸沿用 24000 / 65000 一字未动。返回逐条对应入参：失败位是
  `{path, ok:false, error:{code:'NOT_FOUND'|'READ_FAILED', message}, fsFreshness}`（失败另付**一次**批量
  `stat_files` 分诊，分诊判不出时如实标注，不硬归因），总账
  `requested / succeeded / failed / charsReturned / truncated / hasMore / maxPathsPerCall / overLimit /
  fingerprint / nextCursor` 外加可见的 `accountMismatch` / `changedDuringPaging` / `via`。
  缺口账随之变动：`read_files_raw` **deferred→wired**（两条旧理由逐条被拆——输出是 `TextFile` 投影而非裸帧，
  且逐条 `resolveWithinRoot` 只收根内相对路径）；`read_file_bytes_raw` **继续 deferred**
  （path 即任意绝对目标路径 + 无结构化面）。
  实测（假桥 IPC 计数＝真数；Node 调试宿镜像真 HTTP、合成 2000×30 KB）：N=20 ⇒ 8.7 ms（1 趟）vs 40.8 ms（20 趟）
  ＝ **4.7×**；N=64 ⇒ 16.3 vs 119.3 ＝ **7.3×**；N=1 ⇒ 3.7 vs 2.5，**单文件仍该用 `fs.readFile`**。
  ⚠ **Tauri 真壳端到端墙钟未取到**（无已构建壳二进制、真语料不在盘 `tools/corpus.mjs --print` rc=1）——
  这一格显式留空，不拿镜像数冒充壳数。
- **启动器族 27 枚具名 `privileged` 工具**（13 只读 + 14 生命周期/写）：一工具＝一条 `launcher_*` Rust 命令，
  真源腿表 `packages/app/src/mcp/real-sources-launcher.ts`（腿表键类型收窄成那 27 枚的字面量联合 ⇒
  **名单外的名字在类型层就进不了腿表**，「刻意不登记」有类型闸兜着）。
- **为什么名字必须保持 `launcher_*` 下划线形态**：端点按**名字形状**判档（`protocol.rs`
  `is_launcher_tool()` / `is_market_tool()` 前缀 ⇒ `is_privileged_tool()` fail-closed），
  点号形态（`launcher.instance.list`）既不命中前缀表也不在具名表 ⇒ 掉进「未知名按 read 放行」＝后门。
- **批准面**：27 枚同批进 `APPROVABLE_PRIVILEGED_TOOLS`（现共 **29** 枚，含 `fileTree.remove` / `rename`）。
  这一步不是可选项——审批面板历史上列过 Rust **命令名**而端点按**工具名**批准，结果那两枚特权写腿永远批不动。
  端点级回归 `e2e_launcher_tools_require_exact_approval_with_zero_bridge_calls`（cargo `mcp::tests` **94**）
  钉「未精确批准 ⇒ 拒在 emit 之前、桥零调用」。
- **写侧形态＝一次性句柄，不是路径**：`launcher_content_apply` / `launcher_save_apply_import` 只吃界面导入向导
  产出的 `planId`（过期/未知名 ⇒ 宿主结构化错误，绝不后台重新规划），落点仍由**第三张表**
  （实例 × `rootId` 的 `launcher/approvals.json`，`launcher/paths.rs:23`）逐根复验；
  确认闸 / 信任闸不因本表存在而放松（铁律 7：三张表互不继承）。
- **刻意不登记（逐条理由在 `MCP_DEFERRED_GAP_NOTES` 的 B4 条目里）**：
  `launcher_pick_*` 三枚＝原生对话框即授权本身（铁律 6/7）；`launcher_trust_executable`＝信任授予必须是人的动作；
  `launcher_instance_open_folder`＝OS shell 面向人；`launcher_log_export` / `launcher_save_export`＝落点由对话框选定；
  `launcher_content_plan` / `launcher_save_import` / `launcher_project_extract`＝入参是原生对话框产出的**本机绝对路径**，
  宿主只做形态闸、没有「这台机器上哪些包已被人选过」的可复验登记表 ⇒ 登记等于新造一条读侧任意路径通道，
  与铁律 6 相反；`launcher_instance_create`＝载荷里的 `profile` 由 adapter 的 probe + buildProfile 编译
  （游戏知识只能进 `*-adapter`，MCP 腿零游戏知识），`request.sourceRoot` 又是对话框产物 ⇒ 造不出诚实输入，
  实例新建走界面或用 `launcher_instance_duplicate` 复制既有实例；`launcher_runtime_*`＝宿主尚未落地；
  `market_*` 全族＝铸凭据 / 不可逆外发 / 网络 + 安装副作用。

### 5.7 Agent 可达性与写域多根（2026-11-06；原 §5.6，2026-11-06 编号让位）

- **批准面可达**：静态可批准名单 `APPROVABLE_PRIVILEGED_TOOLS`（B4 起 29 枚：两枚
  `fileTree.*` + 启动器族 27 枚）**不是全部**——命令面板动作是运行时投影成同名工具的，
  静态规格里没有，旧设置页列不出即批不了。现由 `SettingsPanel` 把统一命令注册表 ID
  注入 `AiAccessSection`，`scopeStateToApproval` 合并两路真源（形状闸与
  `buildApprovalBatch` / Rust `validate_tool_pattern` 同尺，`market_*` 不进批准面），
  `ApprovalUi` 增「全选 / 清空」。全选**只**是一次勾选：`approvedTools` 逐项精确列名，
  会话 tier 固定 `edit`，不抬档、不新增隐式授权、不放宽默认拒绝。
- **UI 动作不假成功**：`CommandEntry.run` 返回 `void` ⇒ 没有 ack、没有落地确认。过去
  `commandToTool` 原样回 `undefined`，fire-and-forget 被当成执行成功。现回
  `{dispatched:true, confirmed:false, notice}`；有真实返回值的命令原样透出（旧契约零改动）。
  Agent 不得据此判定落地，须用 `project.info` / `document.active` / `problems.diagnostics`
  等只读真源复核。
- **写域多根已落地（additive，默认行为零变化）**：落盘写腿的域基准根不再只能是
  `project.current().rootDir`。四枚写腿 `fileTree.create` / `update` / `remove` / `rename`
  新增**可选** `rootId`（形状 `ws:` + 8 位小写十六进制，`workspace-root-id.ts` 对归一化
  绝对路径取 FNV-1a 32 位哈希；不用顺序索引，避免授权漂移），**只收枚举标识、绝不收任意目标路径**。
  - **发现**：`io.workspaceRoots` 回包新增 `rootIds`，与分页后的 `roots` 逐项对齐；候选根来自
    人类经系统目录对话框选定的 `workspace_roots.txt`，不是客户端可编造的路径。
  - **批准**：第四张表新增可选 `approvedRootIds`，默认空 ⇒ 任何 `rootId` 都不可用；「AI 接入」
    面板从只读 `workspace_roots` 列候选根（枚举失败单独上屏，不拖累既有 scope / audit），逐项
    勾选后 `approveArgs` 才 additive 带第五键。`approvedRoots` 仍是「根内哪些相对前缀可写」的
    独立账，**两张账不合并、不互相派生**。
  - **三道复核**：WebView 真源腿 `resolveWriteRoot()` 过形状闸 → 查 `approvedRootIds` 精确批准
    → 反查只读 `workspace_roots` 得到绝对路径；找不到 / 反查失败都显式拒绝，绝不退回项目根。
    Rust 端点 `check_root_id_param()` 在 `validate_params` 之后、tier 闸之前再做一次
    （形状 / 四写腿 / 精确批准，路径形态单独 `E_PATH_TARGET_FORBIDDEN`），命中写 `Denied`
    审计且桥零调用。落盘最后仍走 `resolveWithinRoot` 相对路径闸 + `approvedRoots` 写闸一 +
    内核 `assertWritable` / Rust `ensure_write_allowed` 写闸二，**双闸一字未动**。
  - **可达**：era 类游戏口上创作（项目根内 `ERB/Lines` 一类目录），以及人类显式批准的常驻
    工作区根 / 插件源码根 —— 前提是这些根同时也在内核写允许域内、且第四张表 `approvedRoots`
    批了对应相对前缀。**批准不等于放行**：默认权限、危险工具 fail-closed、`market_*` 恒拒、
    无任意落点路径入口，均不变。
  - **向后兼容**：不传 `rootId` 零额外 IPC；旧五参 `scope::approve` 委托空列表；旧
    `mcp_approvals.json` 无 `approvedRootIds` 键经 `#[serde(default)]` 读成空。这属 ADR-0013
    第四张表的**写域信任模型 additive 扩展**，由人工拍板（2026-11-06）后按「判据先红」落地。

### 5.8 端点吞吐与延迟契约（B5＝`d1a43790`）

写给**客户端作者**的四条事实，都是实测钉过的，不是愿望：

- **batch 数组帧是真并发**：一次 HTTP 里放 N 条 `tools/call`，端点**并发派发、按请求顺序回帧**，
  逐条仍各自过 tier / 第四张表 / 参数闸，某条被拒不影响其余条目（`docs/mcp/README.md` §6 的判定同源）。
  对 chatty 客户端来说这是最省的一招：实测真桌面壳里 batch 20 墙钟 58.3-61.2 ms vs 20 条串行
  178.6-194.1 ms（**≈3×**）；端点自身（假 bridge）batch 20 并发 vs 串行＝**5.9-6.7×**。
- **全局在途预算＝8**（`max_inflight_calls`，与 `max_concurrent` 同数）：batch 不是无限并。
  超预算 ⇒ **显式 `E_CALL_BUDGET_EXCEEDED`**（`codes::CALL_BUDGET_EXCEEDED`）+ 一条 denied 审计 +
  **零额外桥调用**——不静默排队、不丢帧、不塞爆 WebView。客户端要更大并发就自己分批。
- **配额按 envelope 计**（`max_calls_per_minute = 120` 一字未动）：这一条从 B5 起是**收紧**——
  以前 batch 的 N 条只算 1 次，现在第 2 条起逐条另计。别把 batch 当绕过速率闸的口子。
- **应答带耗时、台账只经宿主读口**：`tools/call` 结果帧 additive 地带 `_meta.elapsedMs`，审计行也记
  `elapsedMs`（单行体积闸照旧生效，超限显式报错）。分位数/窗口台账（每方法 512 样本窗、1024 键，
  溢出并入 `overflowKeys` 可见计数）**不在 MCP 协议面**——只有宿主侧命令 `mcp_latency_query` 能读，
  服务未启动时显式报错。理由与用例见 §6/§10.3。
- **每帧恒 `Connection: close`**（有用例钉住）：有界 keep-alive 经实测**放弃**——连接那一格只值
  ≈1.4 ms/条，真正的 50 ms 税在 accept 轮询，已改阻塞式 accept + `wake_accept` 唤醒修掉。
  改这条必须带新的实测依据。
- 数字口径：端点自身单条 p50 **3.19 ms**（改前 50.4 ms）、并发 8×12 **1411-1618 次/秒**（改前 154.5）；
  真桌面壳单条 `tools/call` p50 6.97 / p95 16.12 ms。
- **B5 当时留的两格已由 B12 取证填上**（量具＝`tools/mcp-shell-latency-evidence.mjs`，同机同语料同脚本，
  改后 dev `35dec2f0` vs 改前 `fe706db3`＝`d1a43790^` 用 `git worktree add --detach` + 独立
  `CARGO_TARGET_DIR` 冷构建，`mode=shell` 会话自证）：真壳**单条成功帧** p50 50.12/p95 62.19 ms ⇒
  p50 **11.50**/p95 **20.54** ms（40/40 成功帧，**4.36×**）；经 stdio shim 那一层 p50 13.08（3.84×）；
  真壳**20 条单发串行** round 墙钟 ~1013 ms ⇒ **271-318 ms**（3.66×）；真壳 **batch 20** 261.3 ⇒ **128.3 ms**
  （2.04×，100/100 与 60/60 成帧）；真壳**并发 8×12** 150.8 ⇒ **307.9 次/秒**（2.04×）；壳内台账
  `mcp_latency_query` 自报 `tools/call#fs.readFile` seen 398 p50 14/p95 55、`dropped` 0 / `overflowKeys` 0、
  在途预算 peak 8 / waits 87→37 / **rejections 0**、limits 120/8/8/30000。
  ⇒ **accept 那一堵 50 ms 税在真壳里逐条复现，修掉后壳内净收益 ≈4.4×**；而 batch 的并发收益在真壳里
  只有 **2.04×**（改前那 3.9× 几乎全是「一条连接只交一次 accept 税」，不是真并发）。
- **仍空的一格**：假桥（端点自身）那一组数 B12 **未重跑**，表里只能引用 `d1a43790` 自己的读数——
  重跑法＝静默树上 `cargo test --lib mcp::tests::b5_endpoint_self_cost_probe_reports_p50_p95_and_batch_vs_serial -- --nocapture`。
- 取证时实拍到一条**与 B5 无关但会误导取证者**的现象：干净会话里只读腿先整批回 `NOT_WIRED「宿主未提供数据源」`，
  等 91.7 s／31 趟仍不出帧（改前改后都复现），调用 app 自己的 `registerMcpHostBridge()` 后立刻出帧 ⇒
  这是注册表 memoize 竞态，不是端点慢；**该批已交付并落地**（B20＝`a714f51d` 换代即失效重取，B23＝`96ec7b20`
  把判据换成装配期逐字段浅快照，判据、真壳自证与仍看不到的两格见 §5.15）。

### 5.9 「打开文档」面的诚实收口（B10＝`3b13f7ad`）

Wave4 #4 当年把 `editor.openDocument` / `editor.revealPosition` 判成**刻意不登记**，理由是宿主只有一条
fire-and-forget 的 `editor.revealLocation` 事件：无 ack、无落地确认、落地走 React 异步重渲染、
订阅者只在 GUI 挂载时存在（原判性全文见 `MCP_DEFERRED_GAP_NOTES` 的 Wave4 #4 / B10 两条）。
B3 批之后**观察件第一次真的存在**，于是这一面从「只能承认做不到」变成「可观测回执」：

- **执行体没换**：仍只发射宿主既有的 `editor.revealLocation`（与转到定义 / 问题面板 / 大纲同一条导航通路），
  **零新事件、零新宿主能力、没给事件加 ack**——观察是加在 MCP 腿上的，不是加在宿主契约上的。
- **观察真源**：`packages/app/src/mcp/editor-open-legs.ts` 的 `productionObserveEditorPanes(targetAbs)`
  按 `paneId` 反查 `livePanes` 登记簿（与 B3 同一接缝，**执行时才动态 import**，开机图零新增字节）。
  判据是两条同时成立：某实例的 `filePathRef` 命中目标 **且** 其上屏 model 就是那一份标签 model。
- **有界轮询**：窗缺省 `3000 ms`、上限 `10000 ms`（入参 `deadlineMs` 可加，越界**不夹取**、脏值不静默回落缺省窗）、
  每 `25 ms` 复核一次。成功回包把读回来的事实全部带上：
  `paneId / lineCount / language / modelUri / readOnly / derivedView / waitedMs / polls / pollIntervalMs / deadlineMs / intent`。
- **读不到就显式失败并交代账目**：失败理由包含「等了多久 / 窗多大 / 每多久复核」「登记簿里看到几个实例、
  各实例正显示什么」「为什么判没打开」；登记簿整张读不到、或**发射前**就查到该事件零订阅者 ⇒ **不发射**，
  直接 `NOT_WIRED`（绝不发射后再假称成功）。
- **域界由 MCP 侧补上**：入参只收**项目根内相对路径**，走与 `fs.readFile` 同一条 `resolveWithinRoot`，
  绝对路径 / 盘符 / `..` 当场 `INVALID_ARGS` ⇒ 宿主事件永远拿不到域外落点（附带红利：目标锚在当前根内，
  换项目分支构造上不可达）。打开文档不写盘、不改模型、不改光标：`contentChanged:false` 与
  `saved:false` / `persisted:false` 恒定如实回报。
- **档位与回归同批**：`editor.openDocument` 进 Rust `EDIT_TOOLS_EXACT`（现 11 枚），端点级回归钉
  「read 会话直调 ⇒ `E_TIER_DENIED` 带工具名 + Denied 审计 + 桥零调用」（cargo `mcp::tests` 107→**109**）。
- **`editor.revealPosition` 继续不登记**：观察件救不了「一步同时打开并定位」这条组合面——把它登记成工具
  ＝造第二条没有核对通道的跳转。定位已由两枚各带读回核对的工具覆盖：`editor.revealLine`（视口，回读
  `revealedLine` 与 `clamped`）与 `editor.setCursor`（光标，回读 `cursor` 与 `clamped`），
  要操作哪个实例由 `editor.openDocument` / `document.active` / `editor.info` 交回 `paneId`。

### 5.10 只读应答的失效标注：读时复核（B8＝`283c35d8` · B13＝`843f420a`）

余项③ 把监视器回声并条（同一事实不重复计数），代价是**窗内的真实外部写也不推序号** ⇒ 下一次读
谎报 `stale:false`。这两批把那一格换成一趟真 stat 的结论，形状对客户端是四条事实：

- **窗＝`SELF_WRITE_ECHO_WINDOW_MS = 5_000`**（`fs-freshness.ts:77`）。只在「事件流判出 `false`
  **且**窗内命中同路径」这一格付 syscall；窗外 / 非同路径 / 已判 `true` 或已 `null` ⇒ 零额外探针
  （用例逐条计数钉住）。
- **复核只走既有只读契约**：`kernel.io.stat` / `statFiles`（`plugin-api/src/io.ts:185/199`，不受写允许域
  约束，也不新建任何写通道）；判据与内核文本缓存同尺＝`mtimeMs` + `size` **双等**。核出的外部写如实进
  改动账：推序号 + 归因 `unattributed`（证明不了是谁写的）并收掉那笔回声记忆，同一笔外部写不重复记
  （复核指纹账去重）。
- **两条入口，别混**：同步 `verdictOf` / `listingOf` 在窗内改为「发起复核 + 本档 `stale:null`」，
  **窗内自动 `false` 这条路已经没了**；要在同一次读数里定档用异步入口 `verdictOfRechecked` /
  `listingOfRechecked` / `verdictsOfRechecked`（`fs-freshness.ts:340/342/352`），`settlePendingRechecks`
  供在途结论落账。B13 把生产只读腿（`fs.readFile` / `fs.stat` / `fs.statFiles` / `fs.readMany` /
  `io.listDir` / `fs.tree` / `search.all` / `snapshot`）全部改用异步入口 ⇒ 窗内命中即在本次回包里给结论。
- **批量面只付一趟**：多目标并进同一趟 `statFiles`（`recheck.trips = 1`、`batched:true`），
  `fs.readMany` ≤64 条与 `fs.statFiles` ≤200 条各钉**恰 1 次 `statFiles`、0 次 `stat`**；注入面只有
  单路径 stat 时如实退化为逐条趟并由 `recheck.trips` 出声，不假称一趟。

判不了就 `null` + `staleReason`，逐条分档不合并：seam 缺席 / `stat` 抛错 / `mtimeMs:null` /
「取不到与不存在合一」（Rust `metadata(...).ok()` 两态不分离 ⇒ 不乱报外部删除 `true`）/ 复核在途 /
队列满。回包读法：`recheck.basis:"mtime-recheck"` 的 `stale:false` 才是"核过盘态证明没变"，
`recheck:null` 的 `false` 是"窗外，监视事件流没报到改动"。复核侧第三张账容量沿用
`CHANGE_LEDGER_CAPACITY`，溢出 `dropped` / `truncated` 可见。

### 5.11 检索引擎墙的分片续取（B16＝dev `586eafc7`）

`search.all` / `workspace.searchAll` 过去只有一句话：「触墙了，前 5,000 条给你，`knownTotal:false`」。
B16 把这堵墙变成**可续取**——但开关是显式的，旧行为逐字保留：

- **入参**＝`resumeBySlice:true`（不给 ⇒ 仍是旧的触墙三件套，且没有分片账）。本批**零新增工具名**，
  分片续取只是既有检索面的入参形态。该入参现已进两枚面的 schema 与 B11 取用对照表（`fc516b0a` / `6637a93e`），
  但它一度只活在腿里——那段事故与教训见 §5.12 末段。
- **计划怎么切**：一趟整棵树枚举拿到清单，按**深度 1 目录**分组，小目录整片走、大目录组内再按
  ≤64 枚文件根切片的（散文件同样按硬上限切多条，绝不静默并片）；片与片**两两不相交**（嵌套根逐条排除、
  隐藏条目不进计划、按 `label` 自定序，不赌 `walkDir` 的返回序）。分片数超硬上限（65 片）⇒
  显式 `INVALID_ARGS` + 分批指引，绝不静默少一片。
- **游标仍是 B1 那一份**：快照指纹失配（翻页途中新增文件）⇒ 从第 0 片第 0 条重发，**绝不与旧页拼接**；
  只改正文不改清单那种改动，本腿在别片察觉不到，`prefixReverified` 如实标注重扫范围。
- **账目字段**逐页可见：`planSlices` / `sliceIndex` / `sliceTotal` / `slicesRun` / `perSliceTruncated` /
  `prefixReverified` / `walkComplete` / `knownTotal` / `totalScope`。任何空页必须当场按墙出声，
  不出现「空页 + `hasMore:true`」。
- **`knownTotal` 只有单片计划才许转 `true`**（`totalScope:"project"`）。多片即使走完也只交代
  「片走完了、每片都没触墙 ⇒ 命中集可自证无重无漏」，**不交代总量**：本腿游标里没有跨片累加器，
  各片 total 相加不等于引擎会给出的真值（实测闸下集合是调度产物）。多片末态继续
  `knownTotal:false` + 理由点名「累加器」，`walkComplete:true` 是「客户端逐页 `sliceTotal` 相加即真值」
  这句话的凭证（`totalScope:"slice"`）。
- **判据侧的一条硬教训**（红过一整批）：解析式真值的 `path` 半边必须与实现走**同一枚投影腿**
  `toRelativePath`——旧面 hits.path 就是它（反斜杠投影时归成正斜杠），判据里自己抄一份
  `path.slice(ROOT.length+1)` 会得到「两边各 6,000 条但成员全错位」这种最难看的红。
- **单文件 `SEARCH_PER_FILE_CAP`(500) 那堵墙**：分片切不到文件内部，B16 只能把它写成「指路 `fs.readFile`」
  （`search_tests.rs` 的「结论六」）。**B18（dev `b7a6bc55` + `dec22ca1`）用续取凭据越过了它，而不是放宽闸**：
  引擎新增 `options.resumeAfterMatches`（对**每个文件**丢弃前 N 条命中，每次调用每文件返回仍 ≤500）与回显
  `resumeAppliedMatches`；腿只在「一片只剩一个文件根」时把片内偏移当作该文件的命中序号，
  写进既有 B1 游标的下标（`片序号 × 进制 + 片内偏移`）⇒ **零新增 MCP 入参名**，旧调用方请求体逐字不变。
  三条边界都出声、不静默：① 回显不等于请求值（老宿主不认这个键 / 该文件命中已少于续取起点）⇒ **丢弃该响应**
  并按墙收口，绝不把重复页端上桌；② 目录片（多文件片）的偏移是若干文件拼接，不许当单文件序号 ⇒ 仍指路
  `fs.readFile`；③ 游标进制 8192 是硬上界 ⇒ 单文件片至多续到 `16 × 500 = 8,000` 条
  （`MCP_SEARCH_FILE_RESUME_MAX_SEGMENTS`），越界显式停住并给 reason；另有资源闸 `SEARCH_RESUME_SKIP_MAX=50000`
  夹住「丢弃前 N 条」的扫描代价。跨段一律 `knownTotal:false` + 理由点名「段间也没有累加器」。
  判据：腿侧 12 例（含段数上限与旧宿主退回）＋ Rust 侧把**腿的取页算术拿去和真引擎再对一遍**
  （`resume_pages_under_the_leg_page_math_enumerate_one_dense_file_exactly`：单文件 2,600 条、`limit=200`
  让段界恰好落在 500 的整倍数上——最容易串位的那一格；断言每文件仍 ≤500、空页绝不带 `truncated`、
  逐条同序无重无漏、调用次数 ≤64）。**Node 镜像（`tools/debug-server.mjs`，`maxPerFile=200`）没实现这枚凭据**
  ⇒ 腿判「旧宿主」退回旧墙并标 `honored:false`，这是如实边界不是缺陷。

读数：合并树 MCP 定向 **23 文件 632 passed / 1 skipped**、全量 `cargo test --lib` **432 / 0 / 8**、
`mcp::tests` 109、conformance 54/0、ps10 197 文件 / 3395 KB、inventory 能力面读数零变化（tools 77）。

### 5.12 入参严格化：未知键当场拒收（B11＝dev `fc516b0a` + `6637a93e`）

以前 MCP 面对未知入参的态度是「照收并静默忽略」——`problems.diagnostics` 挂了四枚在册却不生效的别名，
模型以为自己在改页大小，其实按默认页跑。B11 把三张契约表（命令投影 / 具名工具 / 补齐面）**逐面**
`additionalProperties:false`（现 74 处），未知键 ⇒ `INVALID_ARGS`，且回执必须：

- **点名未知键** + 摊开该面的合法清单；
- **指回最接近的合法名**：名字那条腿是归一化 Damerau-Levenshtein，阈值 `SCHEMA_SUGGEST_MAX_DISTANCE = 0.34`
  **一个字没抬**（抬到 0.50 实测让「最接近合法名」从 188 组涨到 639 组，等于把无关名字推到模型眼前）；
- 名字够不着时走**值形状证据**第二通道：未知键的**值**原样满足本面一枚「窄形状」`pattern`、且本面**唯一**命中才指回。
  「窄」用 12 个普通参数词探子鉴别力度量（≥0.75 拒收才算证据）——`relPath` / `instanceId` 这类兜底形状
  拒 0/12 不作证据，只有游标 `^[0-9a-f]{8}:\d{1,10}$` 拒 12/12；两枚同样窄的形状并列 ⇒ **沉默**；
- 违规项有界如实报数（单次 ≤12 条），少报几条必须写在文案里。

**等价性是硬要求**，严格化只能靠「旧别名同批建模」做到：`fs.readFile` 八枚旧别名与 `limit` 逐字同尺、
`io.listDir` 零参＝改前默认页 500、`commands.list` 零参＝200（上限 500）、`fs.tree` 的 `maxEntries` 与
`limit` 同尺、`workspace.searchAll` / `search.all` 的 `maxResults` 别名与裸 `offset` 照旧取用。
在册却不生效的别名（那四枚）现在**显式拒收**，不再静默按默认页。
启动器 9 枚 privileged 面只改形状：第三张表复验、确认闸、信任闸、下划线命名、嵌套 `items` 严格形态零改动。

⚠ 这一批揭出一个**结构性洞**（已补声明，闸另批在跑）：B16 的分片开关 `resumeBySlice` 当时只写在腿里
（`real-sources-io.ts` 读 `args?.['resumeBySlice']`），**没进 schema** ⇒ B11 的
`additionalProperties:false` 一落地，真客户端发它就会当场被拒，而**两边的测试全绿**（B16 的 22 例走注入
harness 直接叫腿，B11 的取用对照表是手抄的）。现 `fc516b0a` 已把这枚入参声明进两枚检索面、
`6637a93e` 补进取用对照表，判据 2 从此盯得住它；**机械化的双向漂移闸**（从腿源码扫取用名 ↔ 对账 properties，
两个方向漏了都红，外加一条真走注册表校验层的通路用例）＝B19 在跑。写进这里是因为这形态会复发：
凡「能力做在腿里、schema 里看不见」，严格化落地那天就是功能对客户端不可达那天。

### 5.13 `tools/list` 载荷：实测读数与「不做分页」的裁决（B21＝dev `bccd98d9`）

B1 只给**数据面**做了分页，`tools/list` 自身体积从没量过——而它每一轮对话都要付。
量具＝`node tools/mcp-list-payload-evidence.mjs <static|shell|compare>`（静态面从注册表真源
`createMcpCapabilityRegistry({}).listTools(scope)` 现场算，与线协议一一对应；零假注入、零估算），
读数由 `packages/app/tests/mcp-tools-list-payload.test.ts` 四条判据钉住（可见面形状 / 体积带 /
线协议键集只许 `{name, description, inputSchema, tier, annotations?}` / 距 1 MiB 的余量）。

- 全量面（77 枚全批准）一帧 **218,897 B**：`inputSchema` **143,762 B＝65.7%**、`description`
  64,851 B＝29.6%、其余 10,153 B；均枚 2,842 B。
- **缺省会话（未批准）只出 37 枚 read ⇒ 98,412 B**；`edit` 会话 48 枚 115,048 B。
  ⇒ 客户端默认付的是那 96 KiB，不是全量帧。
- **族分布极度不均**：`launcher_*` 27 枚吃掉 **100,323 B＝45.8%**；`fs` 8.7%、`editor` 7.6%、
  `semantic` 6.3%、`io` 5.7%。B11 严格化（80 处 `additionalProperties:false`）的代价实测只有
  **2,400 B＝1.1%**——它不是靶子。
- 真正的浪费是**逐字重复**：`PAGE_ACCOUNT_NOTE`（721 字符）被 **23 枚面**各抄一份＝**16,583 B＝描述字节的
  25.6%**；另一条最长共享描述后缀 969 字符 × 11 枚＝10,659 B＝16.4%。合计约 **27 KB / 218 KB**。
- **分页被实测否决**：投影 `limit=10` ⇒ 8 帧、总量 220,154 B（比一帧**多 1,257 B**）；`limit=20/25` ⇒
  4 帧 +597 B；`limit=40` ⇒ 2 帧 +267 B。分页只多付往返与总量，**不减体积**；而体积闸
  `maxResponseBytes＝1,048,576` 现余量 **829,679 B**，离撑爆还远 ⇒ 正确杠杆是去重复（B22 在跑），
  不是给 `tools/list` 加游标。
- 一格待查（不写成结论）：Rust 侧那条 `maxDescriptionChars＝2048` 对两枚超限面（`launcher_log_tail`
  2,049 字符、`editor.openDocument`）**真实行为是什么**（截断 / 报错 / 照发）尚未定，B22 负责查清并如实
  记录；本批只报「有 2 枚在册超限，若逐条压到闸内只省 176 B」，**不许为此放宽闸值**。
  —— **已由 B22 定案**（见 §5.14）：行为＝**不报错、照发、截到 2,048 字符并补 `…[truncated]`（静默丢尾）**，
  且同一把刀**也打在 `inputSchema` 任意一层的 `description`** 上（`protocol.rs:1349-1363`）——本行原本只当它是
  顶层描述的闸，那是错的；两枚超标面已降进闸内（2,049→1,778 / 2,079→1,989），**闸值一字未动**。

### 5.14 `tools/list` 去重复：口径一枚面只写一份（B22＝dev `2df977e2` + 闸补钉 `2e910186`）

B21 量出的靶子在 schema 侧，不在描述侧——本批照它收口，**只动文字，不动形状**。

- **改前逐字重复账**（现场算，`node tools/mcp-list-payload-evidence.mjs dedup`）：schema 侧 8 组
  **dup 100,724 B**，其中页大小别名说明 539 字符 × **152 处**（24 枚面）＝81,389 B；描述侧 6 组 dup 22,555 B
  （严格度尾句 375 × 23、启动器档位注 245 × 27、完整性账句 201 × 23、`changedDuringPaging` 143 × 23）。
  合计 123,279 B＝全量帧的 **56.3%**。
- **形态 (c)＋(a) 指针＋(b) 压短**：页大小/严格度的**完整口径每枚面只保一份**，落点＝本面
  `properties.limit` 的 description（`PAGE_SIZE_CANON_NOTE`，639 字符 × 25 枚）；152 枚别名属性只带 176 字符
  指针，且**写明落点就在同一个对象里** ⇒ 客户端跳转次数＝0。`PAGE_ACCOUNT_NOTE` 721→480（把复述换成指向本面
  `limit` 的一句话，完整性账字段一个没删）、`LAUNCHER_TIER_NOTE` 245→215（privileged / 缺省不上帧 / 只认精确名 /
  宿主自身闸照旧，四个要点齐）。不选 prompts 或 `_meta` 全局一份：那会把必读信息挪出这条记录，换一次跳转。
- **实测前后**（静态注册表真源，非估）：全量帧 **218,897 → 168,894 B（−22.8%）**、read 会话 **98,412 → 75,412**、
  edit 会话 115,048 → 91,777、`launcher_*` 族 100,323 → 73,706（45.8% → 43.7%）、`description` 字节 64,851 → 58,342、
  `inputSchema` 字节 143,762 → 100,268（−30.3%）、距 1 MiB 余量 829,679 → 879,682。
- **形状零变化的证法**（不是注释声称）：一次性脚本对改前 HEAD 与改后做逐枚 schema 结构指纹对账（只比
  `type`/`pattern`/`enum`/`minimum`/`maximum`/`minLength`/`maxLength`/`required`/`additionalProperties`，不比文案）
  ＝77 枚名单不变、`tier`/`annotations` 不变、**0 处形状差异**、`additionalProperties:false` 80 → 80；
  同批 B19 双向漂移闸与 B11 的 100 例必须一起绿（闸的是「改文字时把入参名或校验顺手改了」这类夹带）。
- **重钉的体积带**：`168,894 ±10%`（152,005–185,783）**＋记账下界 163,000**（约 −3.5%；再瘦必须先改那格并说明
  削掉什么），另加分档上界 `description` 60,000 / `inputSchema` 105,000 / `launcher` 75,000，以及「schema 仍是
  更大头」的口径不倒置闸。
- **2048 那把刀的两面**：`protocol.rs:32 MAX_DESCRIPTION_CHARS＝2048`，`server.rs:1737 → filter_tools_list →
  sanitize_tool_descriptor → truncate_chars`＝不报错、照发、截到 2,048 并补 `…[truncated]`；**同一把刀也打在
  `inputSchema` 任意层 `description`**（`protocol.rs:1349-1363`）——本批落点正在 schema 侧，故补独立闸：
  352 条 schema 描述最长一枚 ≤1024；两枚超标面降进闸内且闸值未放宽，现 `toolsOverCap＝0`。
- **诚实剩余**：dedup 后仍读得出 73,353 B 重复（帧的 43.4%），但那些是「每枚面本地必读」的必要副本
  （limit 完整口径 × 25、别名指针 × 152、完整性尾注 × 23、启动器档位注 × 27），再削只能引入跨面跳转或分帧，
  而分帧已被 §5.13 的实测否决；4 枚面的中文前缀仍各自复述一遍页大小严格度（约 60–120 字符/枚，≈400 B）；
  `fs.readMany` 描述 2,005 字符距 2048 只剩 43 字符——**下一批动它必须先瘦身**。真壳一帧实测仍空＝B26 在跑。
- **WP-4 再瘦（2026-11-28）**：B22 判断「别名指针 / 完整性尾注 / 档位注是必要副本，再削只能跨面跳转」——
  副本确实必要，但**措辞长度不是**。三处共享文案按「保留全部语义 token、只去冗余词」压缩：
  `PAGE_SIZE_ALIAS_POINTER` 180→101、`PAGE_ACCOUNT_NOTE` 480→423、`LAUNCHER_TIER_NOTE` 222→190；
  现取实测 frame **175,337**（−13,038 B / −6.9%）、schema **96,055**（−10,971）、desc **67,926**（−2,067）。
  信息等价闸（`CANON_TOKENS` / `tierTokens`）逐 token 仍绿，`additionalProperties:false` 92 处一字未动。
  重钉：desc ≤ 68,800、schema ≤ 97,200、帧带底数 168,000（带顶 184,800）；`launcher` 75,000、2048 闸、
  BAND 0.1、记账下界 163,000 不动。
- **T2 再瘦（2026-11-28）**：上面「必要副本」的判断仍成立，但**跨面约定可以搬到握手面**——
  `initialize.instructions` 落地后，特权档位尾注 187 → 102 字符，帧 141,889 → **139,903**、
  重复 12.8% → **11.7%**。详见 §5.17。**增面余量警告**：`schema` 上界只剩 611 B、`desc` 只剩
  2,042 B，下一批加面前必须先瘦（T5 收敛两面正好是瘦身单，故先 T5 后 T6）。
- **T5 腾出的余量（2026-11-28，§5.18）**：帧 139,903 → **137,770**、desc **58,122**、schema **68,294**。
  重钉后余量：帧带 **3,036 B**（底数 128,000 / 带顶 140,800）、desc 上界 60,500 ⇒ **2,378 B**、
  schema 上界 70,000 ⇒ **1,706 B**。**帧带的底数不再按「帧 / 1.1」反解**——那样会把带写成单点上限
  （见 §5.18 末的教训）。

### 5.15 三道机械闸：入参漂移、注册表换代、载荷体积（B19 / B20 / B23）

**B19 入参双向漂移闸（dev `7b30924c`）**——它存在的原因是 B11×B16 真撞过一次（`resumeBySlice` 只在腿里、
没进 schema，严格化一落地合法调用被当场拒收，而两侧测试全绿）。真源＝自研扫描器
`packages/app/tests/helpers/mcp-leg-arg-scan.ts`（1,817 行：词法 + 括号配对表 + 取用形态 1–8；派生腿表由
`new Map([['工具名', 标识符]])` 现场解析，覆盖不到的面 `ENTRY_OVERRIDES` 逐枚点名；解析不出 ⇒ `unresolved` 红）。
判据 12 例分五层：扫描器不许静默（含「面数 ≥ 在册−NOT_WIRED、取用键 > 250」的规模自证，防拿空表跑绿）、
schema ↔ 腿**双向**、B11 手抄 `CONSUMED` ↔ 扫描逐面相等（表旧了也红）、`tier` ↔ Rust `host_required_tiers` 同源、
**通路**判据＝声明属性真走 `registry.callTool`（分发 + `validateAgainstSchema`）而非直调校验器。落地当场抓到
`fileTree.*` 四枚的 `rootId` 手抄漏登（`real-sources-io.ts:1220` 真在读、schema 真已声明、只有表没写）。

**B20 注册表换代（dev `343cec67` 先红 + `a714f51d` 修法）**——B12 取证实拍到只读腿 `NOT_WIRED「宿主未提供数据源」`
的 memoize 竞态（等 91.7 s／31 趟不出帧，走一次 app 自己的 `registerMcpHostBridge()` 立刻出帧）。定性＝
`host-bridge.ts` 旧 `registryPromise` 把「装配当时没有真源」永久 memo 住，而真源由 `ShellLayout` 挂载后经
`bootstrap.ts` 的异步 `void import(...)` 登记、无回执。修法＝**换代即失效重取**：装配那一拍把依据哪一份 wiring
登记记进 `McpRegistryBasis`，分派前做一次**同步**比对，当拍≠装配 ⇒ 作废 memo 重装配（一请求至多两次＝有界）。
**零定时器 / 零轮询 / 零 sleep / 零自动重试**；缺席仍显式 `NOT_WIRED` 原话术一字未改（③④⑤ 逐字钉住），注入 deps
的测试缝不回填 basis ⇒ 行为不变。真壳自证 `arm: attempts=2 · waitedMs=3397`：第一帧仍 `NOT_WIRED`（诚实缺席），
但不再永久固化。

**B23 换代判据换成逐字段浅快照（dev `797811c0` 先红 + `96ec7b20`）**——B20 比的是「登记对象 identity」，于是留了
一个真口子：有人拿着已登记的 `McpWiringSources` **原地改写**字段而不再调 `registerMcpWiringSources`，memo 看不出来。
先红用例全程生产形态、`Object.assign(sources, {kernelIo: …})`、**绝不 register 第二次**（那恰恰是 B20 已能处理的路），
改前红＝读出旧腿。判据现在＝`WIRING_SOURCE_FIELDS` 恰好十枚（＝`createMcpHostDeps` 实际读取的字段全集）的浅快照逐位
`Object.is`；**未被读取的键不参与换代**（防「无关键抖动 ⇒ 每请求重装配」的变相轮询）；缺席快照与在场快照互不等 ⇒
注销/缺席照旧显式。另断两条容易被顺手改掉的：只换 `kernelIo` 时未改写的 `semantic` 腿重装配后**仍持旧闭包印记**
（判据是逐字段，不是整包），以及帧数＝3＝一请求一帧（重取不产生第二帧）。
**WP-2 收口（2026-11-28）**：法定路径已落地——`registerMcpWiringSources` **登记即冻结**（拷贝一份冻结副本：
顶层 `Object.freeze`、数组浅拷贝后冻结、`semantic` / `kernelIo` 纯对象浅拷贝一层后冻结；类实例与函数保持
引用不冻，避免冻住生产共享实例）。此后对原对象的原地改写（含 B23 那两格：深地改数组/嵌套对象、删键再补回）
一律**不生效**，要换代必须重新登记（生产 `buildRealMcpSources` 每次新建 ⇒ 零成本）。红路只剩
`Object.getOwnPropertyDescriptor` 级反射。判据＝`mcp-host-bridge-memo.test.ts` ⑦（原地改写不生效 + 重新登记
才换代）/ ⑧（冻结副本 identity、顶层与数组不可写）。

**T4 三道闸进 `pnpm verify`（2026-11-28）**——上面这些闸此前只能靠人记得手动跑，
跑全量验收的人拿到「全绿」时并不知道 MCP 面是不是红的。`tools/verify.mjs` 注册表新增三步
（`mcp-health` / `mcp-inventory --check` / `mcp-conformance --self-test`），三者透传 argv、全进 `ALL_NAMES`。

- **`mcp-conformance` 必须带 `--self-test`**：裸跑只打用法并 exit 0，接漏了就是**假绿**。
- **`mcp-inventory` 本来是生成器，永远 exit 0**（除参数错 exit 2）⇒ 新增 `--check` 才当得了闸。
  它守的是体检**没守**的那一条：`missingSources`（某条接线指向的真源已不存在）。
  `mcp-health` 的第 ④ 格只覆盖 `orphanedWires` 与 `writeLegs NOT_WIRED`，全文不读 `missingSources`
  ——所以这不是重复劳动。**默认路径逐字不变**（不带 `--check` 仍 rc=0，`missingSources` 照报不判红）。
- **判据证明的是「接线通了」，不是「多了一行注册」**：改坏 README 的夹具根下
  `verify mcp-health --root <夹具> --no-payload` ⇒ **exit 1** + `FAIL  mcp-health`，
  同一夹具直跑 `mcp-health` 也是 exit 1（对照，证明红来自子进程而不是 verify 自己）。
  `tools/tests/verify-mcp-steps.test.ts` 6 例。
- 已知瑕疵（如实记）：`--check` 的结论行走子进程 stdout/stderr，在 `verify --json` 下会与 JSON 混流
  ——这是所有步骤 `stdio: 'inherit'` 的既有行为，本批没借机改 verify 的输出纪律。
- **这道闸第一次跑就抓到了真缺陷**（2026-11-28，T3 期间）：`pnpm --filter @kojo/app typecheck`
  在 dev 上一直是红的——WP-3a（`823511f9`）的两份重建判据把夹具写成
  `{ trigger: 'activate' } as ProjectReloadEvent`，而契约里 `trigger` 只有 `evicted` / `returned`
  两枚、`reason` 还是必填。`as` 断言把这个错遮到 `reason` 进契约那天才炸。
  **根因是当时只跑了根 `pnpm typecheck`（根 tsconfig 不含 `packages/app/tests/**`）**，
  没跑 app 过滤那条——而 `verify typecheck` 两条都跑。修法不是换断言写法，是去掉 `as`
  让 tsc 真正检查夹具（`4b9e5b2f`）。**「双 typecheck」不是形式主义，这两条覆盖的文件集不同。**

### 5.16 驻留换代的 reload 钩子（MCP-RELOAD-HOOK，2026-11-28）


多项目驻留档案在**逐出**（`reason:'lru'`）或**快切回来撞上旧档案**（`reason:'superseded'`）时，
内核发两枚事件：原有 `project.evicted` 与新的 `project.reload`，两枚都带 `rootId`
（契约层 `rootIdOf(rootDir)`，与 `io.workspaceRoots` 的枚举标识同一枚纯函数）。
两者都是 KERNEL_ONLY 事实事件；宿主侧单独订阅让 `kojo://project/events` 看得见，
**不放宽插件 emit 白名单**。

消费方可以**可选**登记 `reload` 钩子（`app/src/mcp/project-reload.ts`）。钩子有两种形态：
**只盖章**（`createS1SnapshotReloadHook`，只读快照算同源 stamp）与**增量重建**
（`createS1IncrementalReloadHook`，见本节末）；回执只有在 `rootId`、根路径反查、
快照 `sourceStamp = rootId:generation` 三者同源时才记 `reloaded`，否则记 `unverified` +
理由，**绝不报「已重载」**。不登记钩子时旧行为逐字不变；账本按通道分开（调试宿 /
真壳 / 生产各记各的），不互借 stamp。400 文件重载实测零重解析、p95 30.3 ms（测试护栏 50 ms）。
取证量具：`node tools/mcp-reload-evidence.mjs debug-host|real-shell`（需先起对应调试会话）。

**只读面（WP-3b，2026-11-28）**：账本不再只写不读——resource `kojo://project/reloads`
原样回 `{ channel, capacity, dropped, entries }`，`entries` 与 `reloadLedger('default')` 同源，
`claim=reloaded` 只在三环同源时出现；未注入读函数时显式 `RESOURCE_UNAVAILABLE`，绝不空表冒充
「从未重载」。取证通道（`debug-host` / `real-shell`）不进生产 resource，读数不互借。
选 resource 而非新工具：tools/list 的 desc 余量只剩 307 B，按「增面前先瘦」纪律不硬塞新面。

**增量重建（WP-3a，2026-11-28）**：上面那枚钩子**只盖章不干活**——它证明「看的是同一份快照」，
证明不了「消费方跟上了」。`app/src/mcp/project-reload-rebuild.ts` 补后半句，且**按 trigger 分两种动作**：

| trigger | 场景 | 动作 | 为什么不能省 |
| --- | --- | --- | --- |
| `returned` | 快切回旧档 ⇒ 该目录**正在成为当前项目** | 增量重建：列该根文件、只喂变过的、移掉不属于该根的残留 | 上一个项目留在索引里的路径没人清，`refsOf` 会跨项目出结果 |
| `evicted` | 驻留上限逐出档案 ⇒ 该目录**已不在驻留集** | **只清残留**，一次盘读都不做 | 给它重建等于把已离开的项目灌回索引，比不做更坏 |

回执带 `rebuilt{ mode, added, updated, removed, unchanged, failed }` 与 `generationBefore`，
判定用**自证等式**：`generation − generationBefore === added + updated + removed`——
并发改动会让它对不上 ⇒ `unverified` + 理由，绝不乐观报完成；`failed > 0` 同样不算完成。
账本每行多一格 `rebuild: 'rebuilt' | 'not-attempted' | 'failed'`，读的人不必猜
「`reloaded` 到底包不包含重建」。内核没给批量读原语（`io.readTexts` 缺席）时退回只盖章的钩子，
账上如实记 `not-attempted`。

**读数性质要说清**：增量省下的是**解析**，不是 IO——S1 索引只存正文、没有 mtime 指纹，
所以仍要把该根的文件读齐再逐份比对；`kojo2DocumentOf` 还有全局解析缓存，全量重建多数命中。
故判据只钉确定性的那一格（喂索引份数 10 vs 200）与一条弱下界（不比重建慢），
**不编一个好看的倍数**；本批读数是纯内存接缝读数，与真壳读数不互借（PITFALLS 236），
生产接线（`walkDir` + `readTexts` + 索引三原语）的真壳取证仍待做。

### 5.17 `initialize.instructions`：跨面约定只说一次（T2，2026-11-28）

`InitializeResult.instructions` 是 MCP 规范里的**可选**取向字段，本项目一直没写——后果是「档位模型 /
分页单旋钮 / 资源 URI 语义 / 只读新鲜度 / 总数未知」这五条**跨面共用**的约定，只能在每枚工具描述里
各抄一遍。T1 把逐字重复从 33.1% 压到 12.8% 之后，剩下最大的一组正是这类抄写。

**落点**：`protocol.rs` 的 `const INSTRUCTIONS: &str`（**1,044 B**，预算 1,600 B），
`initialize_result` 只加一个键，`protocolVersion` / `capabilities` / `serverInfo` / `_meta`
（含 `clientInfo` 回显）**逐字节不变**——由 `initialize_result_instructions_is_additive_only`
用同一条生产原语重建旧形状后逐键深等证明，不是注释声称。

五段原文（每段一句，机器可断言）：

| # | 取向 | 原文（节选） |
| --- | --- | --- |
| ① | 档位与批准 | `Every tool is read, edit, or privileged. Privileged tools are absent from tools/list until this EXACT tool name is approved in the 4th table - a wildcard such as launcher_* approves nothing.` |
| ② | 分页单旋钮 | `One knob, named \`limit\` … Continue with the \`nextCursor\` … \`changedDuringPaging:true\` … must NOT be spliced onto the old page.` |
| ③ | 资源是 URI | ``\`kojo://\` identifiers are URIs, not file paths. resources/read accepts only such a URI.`` |
| ④ | 只读新鲜度 | ``Read-only replies may carry \`fsFreshness\` … A stale mark means re-read.`` |
| ⑤ | 总数未知 | ``\`knownTotal:false\` … the real total is unknown - it is not 0 and must not be used as an exact count.`` |

**同源判据**：TS 侧 `mcp-initialize-instructions.test.ts` 不另抄一份文本，而是从 `protocol.rs`
正则抽 `r#"…"#` 那段字面量做断言，并断言 `protocol.rs` 里 `INSTRUCTIONS` **只有一处定义**
——两份拷贝就是下一轮漂移。Rust 侧 `e2e_initialize_carries_instructions` 走真 TCP 校验
在场 / 非空 / ≤1600 B / 九个语义标记 / 负向（无 32+ 位十六进制 token、无本地端口、无盘符路径、
无 `/Users/`、无 `clientId`、无「请批准我」式话术）。

**第一次真实收益：特权档位尾注 187 → 102 字符**（`PRIVILEGED_TIER_NOTE`）。删掉的是
「absent from tools/list until … (a wildcard … approves nothing)」半句，保留事实标记
`Tier: privileged`、宿主闸门半句、落点指针 `` `initialize` ``。**为什么搬得走**：那句可见性规则
只对「看不见这枚工具」的模型有意义，而它看不见时这枚工具的描述**压根不会被读到**——
它在唯一适用的场景里是不可读的。对已批准会话真正有意义的只有「宿主闸门仍管每次调用」，那半句留在面上。

读数（判据口径 / static 量具）：帧 **141,884 → 139,898**（static **141,889 → 139,903**）、
描述 60,944 → **58,958**、schema 69,589 → 69,589（本批不碰）、逐字重复
18,227 B（12.8%）→ **16,323 B（11.7%）**。对账逐字节相等：`27×85 − 3×103 = 1,986 B`。

**取舍与不装好看的地方**：

- 顺带把同一句尾注补给 3 枚原本没挂的 privileged 面（`fileTree.remove` / `fileTree.rename` /
  `commands.run`），每枚 +103 B，**是净支出**。换来 30/30 特权面口径一致——一枚特权面没有档位
  标记，比多花 309 B 更坏。
- instructions **每个会话都发**，所以面上那半句指针是**导航，不是知识**（客户端不渲染 instructions
  时它指向空处，但也不会误导）。保留它是因为「知道去哪儿读」本身有用，不是因为它承载规则。
- 本批没有达到「重复降到 10% 以下」：要真到那个量级得把尾注连指针一起删掉，那会让 30 枚面
  失去档位标记。**没有为了读数好看去删信息。**
- 载荷闸向下重钉：`B22_FULL_FRAME_BYTES` 140,000 → **130,000**（带顶 143,000，机械余量 3,102 B）、
  `desc` 上界 61,500 → **61,000**（余量 **2,042 B**）、`launcher` 75,000 → 48,500。
  `schema` 上界 70,200 与 `B22_ACCOUNTED_FLOOR` 135,000 **不动**——本批 schema 零变化，
  为「留余量」而抬上界＝反向漂移。
- **下一批增面前必须先瘦**：`schema` 上界只剩 **611 B**、`desc` 只剩 2,042 B。这是硬事实，
  不是建议——T5（两面收敛）正好是瘦身单，而 T6（能力包）才是增面单，故顺序必须是先 T5 后 T6。

### 5.18 `search.all` 与 `workspace.searchAll` 双面收敛（T5，2026-11-28）

这两枚面是**同一个能力的两张脸**——缺口表把它们双双映射到 `gap: 'search_text'` / `source: 'rust'`，
而 `search.all` 自己的描述里就承认了重复（「**不收 `scope`**，要按作品域收窄请用 workspace.searchAll」）。

**两层重复，第二层才是真问题**：
1. 载荷层：`workspace.searchAll` 是全帧**第二肥的面**（4,450 B，仅次于 `fs.readFile` 的 4,748 B），
   描述 1,107 字符、schema 里 `deadlineMs` / `preview` / `resumeBySlice` / `offset` 四段长文案与
   `search.all` 几乎逐字重复。
2. 实现层：`real-sources-io.ts` 里有**两条几乎一样的腿**，逐行比对后唯一的实质差异是
   `workspaceSearchAll` 多一行 `searchRootsOf(project, rootDir, scope === 'sources')`。
   只压文案不改实现，两条腿会各自演化，`scope` 行为迟早分叉。

**做法：先合腿，再合面。** 抽出一枚 `searchAllCore(deps, args, scope)`，两枚面各是一条
`(args, scope) => searchAllCore(deps, args, scope)` 的薄箭头。**为什么不是同一函数引用**：
B19 入参漂移闸的扫描器要求每面执行体第一形参是 `args` 形状，且明确拒绝解析到工厂/seam
（实测改成共享引用会让 3 条 B19 判据红）。所以「一份实现」用**核心直调对拍**证明
（同参 ⇒ 同载荷），而不是身份断言——这是如实的能力边界，不是偷懒。

面上：`search.all` 增 `scope`（`all`＝项目根 / `sources`＝adapter 声明的作品域根），
描述里那句「不收 scope」改掉；`workspace.searchAll` 压成一句别名指针（175 字符）并点名落点，
四段长 schema 文案换成 `See \`search.all\`'s \`xxx\`.` 指针。**`resumeBySlice` 里
`Hidden entries never enter the plan … pages cannot overlap` 这句合并进了 `search.all`，没有删。**

读数：帧 **139,903 → 137,770**（判据口径 137,764）、desc 58,958 → **58,122**、
schema 69,589 → **68,294**。别名面 4,450 → **2,024 B**（desc 1,107 → 175 字符，属性描述最长 101
＝共用的 `cursor` 指针）。逐字重复**绝对值没变**（16,323 B）——量具 `minOccurrence=3`，
检索面重复只有 2 份，**仪器本来就抓不住**；所以本单另立帧级信息等价闸（I1）逐 token 在场，
不拿「仪器显示重复变少了」当证据。

**一条反面教训（本轮唯一的反向修正，`219b1535`）**：T5 原把帧带底数钉到 125,400、带顶 137,940，
现帧 137,764 ⇒ 机械余量只剩 **176 B**。底数取 `帧 / 1.1` 会把 ±10% 的带写成**单点上限**
（下半侧永远是死区，真正的下界是 `ACCOUNTED_FLOOR`），下一批任何合法增长都得先重钉——
历史上「连续三次按例重钉」正是这个取法的产物。改成**按「要留多少余量」反解底数**：
留 ≥3,000 B ⇒ 底数 **128,000**、带顶 **140,800**、余量 **3,036 B**。
同批把 I5 从绝对帧天花板改成**结构性回执**（别名必须比正名瘦 / 描述 ≤300 字符 / 属性描述 ≤120 字符）
——回执数字必然比带顶更紧，留着就是换个文件继续重钉。

- **2026-11-29 收官复验**：当前全帧 **137,777 B**（交付读数 137,770、判据口径 137,764，差为后续上游提交的自然漂移），read 帧 **59,884 B**，仍在 140,800 B 带顶内（余量 3,023 B）。T5 判据 14 例 + 载荷闸 11 例 + B19 漂移闸 12 例 + mcp-host 43 例＝80/80；`mcp-health` / `mcp-inventory --check` / `mcp-conformance --self-test` 54/54 全绿。

## 6. tier 与授权模型

`McpTier = 'read' | 'edit' | 'privileged'`；会话形状（冻结契约 v1）：

```ts
interface McpSessionScope {
  sessionId: string;
  clientId: string;
  tier: McpTier;
  approvedRoots: string[];
  approvedTools: string[];
  approvedRootIds?: string[]; // additive（2026-11-06）：显式批准的常驻可写根枚举标识，见 §5.7
}
```

- `listTools(scope)` 按会话 `tier` 过滤：`read` 会话看不到 `edit` / `privileged` 工具。
- **危险工具默认不可见**：`launcher_*` / `market_*` / `open_url_external` / `export_file` / `remove_*` / `rename_path`
  一律 `privileged`，默认不进 `tools/list`；`annotations` 不可信，须宿主显式授权。
- **命令面板动作不是模型工具**：`workbench.*` / `layout.*` / `bookmarks.*` / `launcher.*` /
  `editor.action.*` / `editor.fontZoom*` 是面向人的 UI 动作，没有独立数据面。生产真源用
  `classifyCommandTier` 把它们一律判 `privileged`，命令自报的 `tier` 只许收紧、不许放宽；
  必须在 `approvedTools` 里**精确列名**才会出现在 `tools/list`，`tools/call` 同样要精确批准。
  Rust 端点（`src-tauri/src/mcp/protocol.rs`）按同名前缀做第二道分级，不采信 WebView 回帧的
  `annotations` / `tier`；`editor.info` / `editor.selfCheck` 等具名只读工具不在前缀内，不受影响。
  这些动作在批准面**列得出来、批得进去**（真源驱动 + 精确列名 +「全选」），且执行回执
  不再 fire-and-forget 冒充成功，口径见 §5.7；**未下发默认策略时**默认全不批准这一点不变。
  产品默认的「完整档」会自动签发的只是 `APPROVABLE_PRIVILEGED_TOOLS` 那 **30 枚具名精确清单**
  （`commands.run` / `fileTree.remove` / `fileTree.rename` + 27 枚 `launcher_*`）——命令面板投影的
  命令 id **不会**被整批塞进 `approvedTools`（`commands.run` 内部仍按效果分类台账与命令自报档位拦截），
  `export_file` / `open_url_external` / `market_*` 同样不在默认清单内（`market_*` 恒 fail-closed）。
- **默认签发不改四张表隔离与写域双闸**：默认策略仍落第四张表 `mcp_approvals.json` 标准 `SessionGrant`，
  与前三张表互不继承；人工撤销（含重启后）与已有人工授权优先于自动签发。常驻根写入要求写腿带 `rootId`
  且 `rootId ∈ approvedRootIds`（反查 `workspace_roots`）：此时 `approvedRoots` 为空＝整颗获批常驻根可写、
  非空＝按相对前缀继续收窄；不传 `rootId`（项目根）时 `approvedRoots` 为空仍拒写。内核写允许域
  （游戏目录只读、`appWritableRoots` 作品目录范围等）与 `exportFile` 系统对话框通道原样兜底。
- **第四张表独立**：MCP 会话授权只用 `mcp_approvals.json`，**不继承**三张既有写授权表
  （内核 `writablePaths` / Rust `ensure_write_allowed` / launcher `approvals.json`）。
- `export_file` 是「系统对话框 + 写盘绑在同一 Rust 命令」的唯一法定绕开通道，
  禁止复用 debug-server 自动落 `sandbox/exports` 的应答。
- 失败一律显式 `{ code, message }`：`NOT_WIRED` / `RESOURCE_UNAVAILABLE` / `INVALID_ARGS` /
  `PERMISSION_DENIED` / `OUT_OF_DOMAIN` / `WRITE_DISABLED` 等，绝不吞错、不静默兜底。
  （这一族是 **WebView 宿主层**的码，经桥原样透传；Rust 端点自己的闸门码另有一套带 `E_` 前缀的
  `codes::*`，如 `E_TIER_DENIED` / `E_TOOL_NOT_APPROVED`，两套别混——见 §10.3。）
  WebView 桥把结构化的 `code` 原样写进 `mcp_respond` 的 error 帧，最终落在 JSON-RPC
  `error.data.code`，**不再降级成 `mcp/internal`**；普通异常或形状不合法的脏码仍回落到 `mcp/internal`。

## 7. 三类失败排障（+ token 失效）

| 现象 | shim 退出码 | stderr 提示要点 | 处置 |
| --- | --- | --- | --- |
| 发现文件缺失 / `%APPDATA%` 找不到 / 主目录或平台落点无法确定 / JSON 坏 / 缺 port·token | `2` | 「端点文件…编辑器可能未启用 MCP 服务」/「找不到 %APPDATA%」/「平台 … 没有已知的落点」 | 「设置 › AI 接入」开启服务；定制落点或未知平台用 `KOJO_MCP_ENDPOINT_FILE` 指定；CI 用 `KOJO_MCP_ENDPOINT`+`KOJO_MCP_TOKEN` |
| 编辑器未启用 / 端点失效（ECONNREFUSED 族） | `3` | 「无法连接 MCP 服务…未启用 MCP 服务」 | 开启服务并确认状态；端口是动态的，确认端点文件是最新一次启动写入的 |
| 连接层其它失败（超时 / 重置） | `3` | 「MCP 请求失败」 | 查服务状态与端点文件 |
| Bearer token 失效 / 被拒（401/403） | `4` | 「拒绝 Bearer token…轮换 token」 | 设置页轮换 token 后重启 shim |
| 非 2xx / 5xx | `4` | 「POST /mcp 返回 HTTP …」 | 查编辑器日志、必要时重启服务 |

共同纪律：**任何失败都不写 stdout 响应帧、不伪造成功、不静默兜底**；stderr 只给可执行提示，
**绝不含 token 值**。

## 8. 安全边界

- **仅回环**：`127.0.0.1` 动态端口，绝不 `0.0.0.0`。
- **三道闸缺一不可**：回环绑定 + `Authorization: Bearer <token>` + `Origin` 白名单（防 DNS rebinding / 浏览器冒用）。
- **单端点** `POST /mcp`；缺 Bearer / Origin 不在白名单 → 拒。
- **第四张表不继承三张表**：`mcp_approvals.json` 独立授权，按会话 `clientId` 管理 `approvedRoots` / `approvedTools`。
- **不给 MCP 暴露任意目标路径参数**：写类只收项目根内相对路径 + `approvedRoots` 复核。
- **危险工具默认缺席**：`privileged` 工具不进 `tools/list`，`annotations` 不可信。
- **宿主二次分级**：Rust 端点不采信 WebView 回帧的 `annotations` / `tier`，按工具名形状独立推断
  所需 tier，在 `tools/list` 与 `tools/call` 各拦一次；即便 WebView 注册表被替换或出错，
  命令面板命名空间仍按 `privileged` 处理（§6）。
- **零游戏名词**：`@kojo/mcp-host` 不 import kernel/app/bridge/其它插件；领域知识只经 `mcp.prompt` 槽注入。
- **shim 零依赖**：只用 Node 内置模块，不新增 npm 依赖、不读写项目文件、不打包 sidecar。

## 9. 排障速查（客户端侧）

- 客户端报 `spawn node ENOENT`：确认 `node` 在 PATH。**一键接入写入的是 shim 绝对路径**，与启动目录无关；
  只有手工复制 §4.5 样例（相对路径 `tools/kojo-mcp.mjs`）时才必须从仓库根目录启动客户端。
- 一键接入没列出某个客户端：宿主只按「应用目录 / 配置文件存在」发现，未安装的客户端不会凭空出现；
  用「复制配置」手工接入，或先安装该客户端。写入逐项失败会在界面显式列出 `errors`，不会静默跳过。
- 客户端一直挂住不返回：检查是否在发 `notifications/*` 后错误地等响应——shim 对 notification 不回帧（§3.3）。
- 「tools/list 里没有写工具」：会话 `tier=read` 或写工具未获第四张表批准（§6），这是预期行为。
- 想看当前能力面与缺口：`node tools/mcp-inventory.mjs --print`（含按 tier 的覆盖率与剩余缺口原因）；
  机器消费用 `--json`（`counts` / `gaps` 带 `wiringCost` 分级 / `writeLegs` 写腿状态段）。
## 10. 协议一致性自检（B3 · `tools/mcp-conformance.mjs`）

### 10.1 怎么跑

```bash
node tools/mcp-conformance.mjs --self-test   # 全量对拍：全过 exit 0，任一失败 exit 1 + stderr 可执行提示
node tools/mcp-conformance.mjs --json        # 同上，另附结果 JSON
node node_modules/vitest/vitest.mjs run tools/tests/mcp-conformance.test.ts   # vitest 通道
pnpm verify mcp-conformance                  # 走统一验收 CLI（§5.15 末，T4）
```

零外部 npm 依赖（只用 `node:http` / `node:crypto` 等内置模块），**无需 GUI / Tauri / 运行中的编辑器**：
harness 起一个回环 mock MCP endpoint（`http.createServer` 只 bind `127.0.0.1` + 动态端口），
`spawn('node', ['tools/kojo-mcp.mjs'])` 驱动**真实 stdio shim** 逐条对拍，stdout 打 PASS/FAIL 表。

### 10.2 PASS/FAIL 表怎么读

| 前缀 | 通道 | 钉什么 |
| --- | --- | --- |
| `H01..H31` | `direct-http`：node:http 直打 mock endpoint | mock 协议面语义（协议形状 / 闸门 / 错误帧 / 协商） |
| `S01..S15` | `stdio-shim`：真 shim 进程逐行喂帧 | 端到端转发语义（透传 / 不挂住 / 坏帧终结） |
| `X01` | 卫生检查 | token 不泄漏（stdout / stderr / 日志 / 请求摘要四个泄漏面全扫） |

- `PASS :: detail` 的 detail 给关键读数（如 `text 1000/2000 字符 + truncated=true`）；
- 任一 `FAIL` → 进程 exit 1，stderr 逐条给「期望 vs 实际」+ 可执行提示；`--self-test` 也把整表打在 stdout；
- token 由运行时随机生成（`mck_<hex>`），**不进 stdout / stderr / 对拍表 / 日志**——mock 的请求记录只记
  `hasAuth/authOk` 布尔，不记 token 值；每行输出渲染前过 scrub，命中 token 字面量即判 FAIL 并遮蔽。

### 10.3 覆盖了什么

**方法面**（mock 靶全部实现并逐条对拍）：`initialize`（兼容旧握手三连）/ `ping` / `tools/list` /
`tools/call` / `resources/list` / `resources/read` / `prompts/list` / `prompts/get` / batch（数组帧）/ notification（无 id 帧）。

**闸门面**（三道闸缺一不可，mock 自身同规格示范）：

| 对拍点 | 用例 |
| --- | --- |
| 仅回环 `127.0.0.1` + 动态端口 | 结构断言（vitest ③组） |
| Bearer：缺 → 401、错 → 401 + `WWW-Authenticate` | H23/H24 |
| Origin 白名单：缺 → 403、伪造 → 403（闸序在 Bearer 之前） | H25/H26 |
| 单端点 `POST /mcp`：其它路径 404、GET 405（无状态不供 GET 服务器流） | H27/H28 |
| 非法 JSON → 400 + `-32700` | H29 |
| Accept 协商：纯 JSON → 单帧；含 `text/event-stream` → SSE | H30/H31/H18 |

**授权面**（tier 过滤 + 第四张表语义）：read 会话不见 edit/privileged（H04/S03，**privileged 默认缺席**
在端到端通道复钉）；edit 会话加 edit 仍无 privileged（H05）；privileged 会话全量可见（H06）；
tier 不匹配 `tools/call` → `-32000 E_TIER_DENIED`（拒绝可见，不静默过滤，H11）；`approvedTools`
未命中 → `-32000 TOOL_NOT_APPROVED`（H12），命中后可执行（H13）。

> **口径差（2026-11-06 收口，余项⑥＝`b77b248f`）**：`E_TIER_DENIED` 现在**是真 Rust 端点的码**，
> 不再只存在于 mock 对拍靶——`tools/call` 侧补了 `check_tool_call_permission` 的 tier 纵深闸，判定与
> `tools/list` 的 `filter_tools_list` 严格同源（`host_required_tier` / `tier_rank` / `approved_tool`），
> 并有端点级回归（真 TCP 帧 `-32000` + `data.code` + 一条 denied 审计 + 桥零调用）。闸序钉死：
> privileged 未精确批准先吃 `E_TOOL_NOT_APPROVED`（危险面），tier 不足才吃 `E_TIER_DENIED`（档位面）。
> **2026-11-28 收口（WP-1）**：harness 批准面字面码已补 `E_` 前缀（`E_TOOL_NOT_APPROVED`，与
> Rust `codes::TOOL_NOT_APPROVED` 逐字一致），并由一条跨语言断言钉死「harness 的 `E_` 码 ⊆ Rust 码表」，
> 旧无前缀字面一经回退即红。`tools/list` 审计的剔除原因同时结构化：`FilterOutcome` additive 加
> `details: Vec<FilteredTool>`（名字 + `FilterReason`），被 tier 剔除记 `tier_filtered`，
> privileged 未批准仍 `privileged_not_approved`，market 仍 `market_fail_closed`；旧
> `filtered: Vec<String>` 逐字保留、闸序不变。

**错误帧面**：未知 method `-32601`（H22/S13）；参数错 `-32602`（未知工具 / 缺 name，H08/H09/S 系透传）；
结构化错误 `{code, message, data}`（`MOCK_FAILURE` 带 `retryable:false`，H10/S12）；错误帧是 200 应答，
shim 不吞、主循环不死（S14）。

**SSE 面**：单请求 SSE（H18/H31）、batch SSE 多 `data:` 帧逐帧合法 JSON（H21）、真 shim 吃 SSE 应答
逐帧转发到 stdout（S11——mock 对 SSE Accept 的请求恒以 `text/event-stream` 应答，stdio 通道全程走 SSE）。
mock 按**真 Rust 端点形态**发 `event: message` 元数据行，钉住 shim 只转发 `data:` 行、
绝不把元数据当 JSON-RPC 帧写进 stdout（真壳取证发现的污染路径）。

**batch / notification 面**：混合 batch 只回非 notification 项（H19）；纯 notification batch → 202 空体（H20）；
notification 转发后不回帧、不挂住 stdio（S02/S05）；batch 数组行 shim 按 notification 语义转发、不等待（S06）；
坏 JSON 行 → shim 显式终结 exit 4 + stderr 提示（S15，不静默红线）。

**资源面**：大资源 text 截到上限 + 显式 `truncated:true`（H15/S08）；未知 URI `-32002 UNKNOWN_RESOURCE`（H16/S09）。

### 10.4 mock 的定位与卫生

- **协议对拍靶，不是能力真源**：所有工具名带 `mock.` 前缀、资源 URI 用 `mock://` scheme、
  `serverInfo` 自报 `kojo-mcp-mock-endpoint`、无执行体的工具显式 `MOCK_NO_EXECUTOR` 拒绝——
  绝不空串冒充成功、不伪装真能力清单；
- mock 零 fs import（结构上不可能写任何项目文件）；请求记录不含 token 值；
- 资源文本上限 1000 字符（`RES_TEXT_LIMIT`），超限截断并显式 `truncated`。

### 10.5 当前能力面读数与剩余缺口（真值自 `node tools/mcp-inventory.mjs --print`）

> 下列数字随仓库命令 / 槽贡献增减而变，**以脚本当下输出为准**（2026-11-28 复核）。
> **本节数字与机器读数的一致性由 `node tools/mcp-health.mjs` 当场对账**（五格体检：枚数 / 帧余量 /
> 缺口分布 / 孤儿写腿 / README 漂移），漂移即 exit 1 并点名是哪一格——本节不许再靠人手抄对账。

- 能力面：命令 **61** / Rust 命令 **91** / 语义读数 **23** / 槽贡献 **103**（命令类 4）；
  tools **86**（read **41** / edit **15** / privileged **30**）；resources **12**（规格清单 11 + 生产注入的 `fs-freshness`）；prompts **3**；
- 缺口：`totalGaps=164` / `wiredGaps=69` / **`deferredGaps=95`**，逐条带原因，
  按六类归因（合计 95，逐条清单跑 `node tools/mcp-inventory.mjs --print` 看 `deferred` 数组；
  「刻意不登记」两条例外由 `INTENTIONALLY_UNREGISTERED` 表显式点名，机器读数与本节结论同口径）：

| 原因类 | 条数 |
| --- | --- |
| 纯 UI / 注册槽贡献：无独立数据面可暴露；领域知识只经 `mcp.prompt` 槽注入 | 37 |
| 危险工具（privileged）：默认不进 tools/list，须宿主经第四张表逐会话批准 | 20 |
| 写 / 授权 / 原生 UI 交互：面向人的操作或需宿主接线，首期不默认暴露（含桌面壳独占的附加根授权 / clone / git 面板 / CLI 冷启动六条，以及 2026-12-11 两段式写域 describe） | 22 |
| MCP 会话控制 / 审计内建命令：由宿主线协议与第四张表管理，不作为模型工具 | 13 |
| 编辑器写 / 光标副作用：首期不面向只读模型面（`format` 仍是异步 provider 通道） | 1 |
| 刻意不登记（已判性，WP-5）：`updater_relaunch`＝重启动作（进程生命周期属面向人的操作）· `actions`＝注入面不可达（无稳定读数面/落地观察件） | 2 |

- **读数轨迹**：`read 28→35`（第四波 6 枚只读具名工具 + 第五波 `editor.cursor`）→ 余项① `quickFix`
  （`b8ff59d4`）→ 余项⑤ `tasks.start` / `tasks.status` / `tasks.cancel`（`784cc077`）⇒ tools **43**、
  resources **10**、`wiredGaps 31` / `deferredGaps 149`；B3 编辑器写腿（`f3dad97c`）再 +5 枚具名 `edit`
  工具 ⇒ tools **48**（edit 5→**10**）、`wiredGaps 36` / `deferredGaps 144`；B1 分页游标（`5f8c8df5`）
  **零新工具名**，只给分页面加 `limit` / `cursor` 入参与完整性账（见 §5.5）；B2 批读（`e5406978`）+1 枚
  只读 ⇒ tools **49**（read 36→37）、`read_files_raw` 一条 deferred 转 wired；**B4 启动器族**（`e1e9de71`）
  +**27** 枚具名 `privileged` ⇒ tools **76**（privileged 2→**29**）、`wiredGaps 64` / `deferredGaps 116`
  （危险工具桶 46→19）。**B5 吞吐与延迟**（`d1a43790`）**零新工具名**，只新增一条宿主命令
  `mcp_latency_query`（会话控制 / 审计内建，不作模型工具）⇒ Rust 命令 **90**、`deferredGaps 116→117`；
  **B10 打开文档面**（`ebc3d714` / `3b13f7ad`）+1 枚具名 `edit` ⇒ tools **77**（edit **10→11**）、
  写腿 wired **39→40**，缺口账不变（`totalGaps 181` = `wired 64` + `deferred 117`）。
  `orphanedWires=0` / `missingSources=0` 全程为零；写腿状态段见 §5.4
  （wired 12→**45** / NOT_WIRED 0）。此后 **B24**（`220c3aa0` `commands.run`）/
  **B25**（`5a8682b4` 文件族三面）/ **MCP-PERF S 系**（S3 `562ada2f` / S4 `cc76b537` /
  S6 `d4de3132` / S10 `c640e848`）继续推进 ⇒ 2026-11-28 真值 tools **86**
  （read 41 / edit 15 / privileged 30）、`wiredGaps 68` / `deferredGaps 113`；逐笔轨迹以 git 提交信息为准。
  **2026-11-30 机器对账订正**：`node tools/mcp-health.mjs` 当场报 README 漂移（`totalGaps 181→184`、
  `deferredGaps 113→116`），差额 3 条全落「纯 UI / 注册槽贡献」桶（67→70）——T5 收敛批落账时只更新了
  别名/帧读数、没跟着刷缺口账。本节数字已按机器真值订正；`wiredGaps 68` 与写腿 45/45 一字未动。
  **2026-12-03 再次对账**：`mcp_harness_query` / `mcp_harness_configure`（宿主侧一键接入桥）按「会话控制 /
  审计内建」口径不登记为模型工具 ⇒ 该桶 10→12；连同此前 AESTHETICS 批次带来的 UI / 注册槽增量，
  机器真值为 `totalGaps 192` / `deferredGaps 124`，本节已同步。
  **2026-12-26 对账（Issue #4 默认档位批）**：新增宿主命令 `mcp_default_grant_set`（设置默认能力档策略，
  会话控制内建、不作模型工具）⇒「MCP 会话控制 / 审计内建命令」桶 12→13、`totalGaps 163→164` /
  `deferredGaps 94→95`；tools 面 86 枚（read 41 / edit 15 / privileged 30）与写腿 45/45 一字未动。
- **刻意不登记**（铁律「真源不存在 = 不登记」，留在缺口里）：第四波 11 条 `cheap-read`
  逐条判性只登记 6 条，余 3 条 = `read_file_bytes_raw`（二进制帧 + path 即任意绝对目标路径）、
  `updater_relaunch`（重启动作）、`debug.actions`（注入面不可达）——`debug.type` 已于 B3 批由具名工具
  `editor.type` 覆盖，`read_files_raw` 已于 B2 批由结构化面 `fs.readMany` 覆盖（逐条根内相对路径 + ≤64 硬上限）；
  第五波 Wave4 #4 的
  `editor.revealPosition` 判性 = 组合面没有独立诚实数据面（视口＝`editor.revealLine`、光标＝
  `editor.setCursor` 各自带读回核对），**不登记**（只留显式缺口 + 防御性 `NOT_WIRED`，不假实现）；
  同批的 `editor.openDocument` 已于 B10（`ebc3d714`）转登记为具名 `edit` 工具——四条判性一条没被推翻，
  变的是观察件（执行时反查上屏登记簿），判据与诚实边界见 §5.9。`editor.format` 同判（异步 provider
  通道 + 前后长度读数，登记即假实现，Rust 侧也不提前点名未接线名）。启动器/市场面的不登记清单逐条见 §5.6。
  调用一律显式可见，不静默。
- **截断账目**：`documentSymbols` / `referencesAt` 两处静默截断已改成 `total` 真实 +
  `truncated` 可见（连带 `definitionAt` / `suggestAt` / `codeActionsAt` 同形补齐，旧字段 additive 保留）。
- **零参工具的 schema 契约**（`1061df6b`）：`app.dataDir` / `editor.cursor` 两枚真无入参的只读工具
  原先写空 `{type:'object', properties:{}}`，撞上 `packages/mcp-host/tests/mcp-host.test.ts` 的
  「不许空 schema 兜底」闸，成为 2026-11-06 空闲全量首跑的**唯一真红**（单跑复现，非满载假红）。
  现改为 `properties:{}` + `additionalProperties:false`（显式拒绝任何入参），闸新增零参白名单：
  零参工具必须逐个登记且真走零参契约、白名单不留残项；新增零参工具不登记仍红，**闸未放宽**。

### 10.6 本 harness 不覆盖什么（如实边界）

- **mock ≠ Rust 真端点**：token 轮换作旧、审计轮转、第四张表落盘与发现文件生命周期、
  `MCP-Protocol-Version` 头校验等 Rust 侧行为由路 C3 的真实 TCP/HTTP 集成测试覆盖；
- **线协议形状归一不接 mock**：WebView 注册表按冻结契约 v1 回裸数组 / 裸结果对象，
  由 Rust `finalize_reply` 在二次过滤前补成 `{tools}` / `{resources}` / `{prompts}` / `content`
  规范形状（`mcp::tests` 两例钉住，真壳端到端取证复核）；mock 本身已是规范形状，不接生产桥；
- **mock 不接能力真源**：semantic 8 腿 / kernelIo 3 腿 / 8 个 resource 真读数 / `runSupplemental`
  的接线与路径闸，由路 A3 接满真源，本 harness 只钉协议形状与转发；
- **SSE 服务器流（GET /mcp）显式不支持**（405）：这是无状态单端点形态的边界（见 §11），
  不是缺陷；`capabilities.resources.subscribe=false` 同理。

## 11. P5 演进边界（sampling / elicitation / resources-subscribe / progress）

以下四项本期**只描述方向，不实现、不排期、不动契约**（与 ADR-0013「后续演进」节同口径）。
它们的共同前置是「有状态会话或反向通道」——与 P0 冻结的「无状态、按请求协商能力、单端点 POST /mcp」
形态相斥，任何一项落地都属独立信任模型变更，须单独拍板。

### 11.1 sampling（服务端反向请求模型补全）

- **为何不做**：sampling 要求服务端能向客户端发 JSON-RPC **请求**并等待回包（server→client 回路），
  本期只有 client→server 单向请求；且「模型自主决策的每次调用都可能让另一个模型回答」，
  授权必须逐次、可见——与铁律 4 叠加后是新授权面，不是纯协议问题。
- **前置条件**：会话层（SSE 服务器流或会话 id 维持反压通道）；sampling 授权进第四张表
  （逐会话、逐次批准，`mcp_approvals.json` 扩字段）；审计留痕（谁在何时让哪个模型答了什么）。
- **未来接入点**：`@kojo/mcp-host` capabilities 增 `sampling: {}`；Rust `mcp/*` 帧型扩
  server→client request/response；stdio shim 增反向帧转发（notification 之外的 server-initiated 帧）。

### 11.2 elicitation（服务端向客户端收集结构化输入）

- **为何不做**：同 sampling 需要 server→client 反向请求；elicitation 的表单/确认 UI 属「面向人的
  授权交互」，要在设置页新增渲染与应答流，涉及 UI 面（`settings-ai.tsx`）与审计面的协同扩展。
- **前置条件**：设置页 elicitation 表单（schema 驱动渲染 + 显式提交）；会话层；审计记录
  （elicitation 的展示与提交都要留痕，不静默）。
- **未来接入点**：capabilities 增 `elicitation: {}`；`mcp://request` 事件族扩 elicitation 帧；
  `SettingsAi` 增应答面板；shim 反向帧转发与 sampling 共用同一条通道。

### 11.3 resources/subscribe（资源变更推送）

- **为何不做**：本仓资源是**按请求现算**（`readResourceData` 每次求值），没有变更事件总线；
  subscribe 需要 `listChanged` / `resources/updated` 通知 + GET /mcp 服务器流 + 订阅状态管理，
  三者都与「无状态单端点」形态冲突。
- **前置条件**：内核资源真源给出失效信号（编辑器内已有事件面可挂）；会话层记录订阅关系并随
  撤销（`revokedAt`）一并清理。
- **2026-11-06 余项③ 收口后的口径**：前半条已到位（监视回执 + `file.changed` / `file.watchState`
  经 `fs-freshness` 变成可比对的单调序号基线），但**推送形态仍不开**——传输层是无状态单请求 HTTP，
  `notifications/resources/updated` 出不去，故收口形态＝**只读应答逐条附 `fsFreshness` 标注**，
  `subscribe` / `listChanged` 继续如实 `false`（抬成真值即谎报能力）。
- **未来接入点**：协议面已钉死闸门——`capabilities.resources.subscribe=false`（harness H01/S01
  已把该断言钉进对拍表）；开启时 Rust 侧开 GET /mcp 服务器流 + WebView 桥订阅事件 + shim 增通知转发。

### 11.4 progress（长任务进度通知）

- **现状（2026-11-06 余项⑤ 收口＝`784cc077`，ADR-0013 P5 已拍板）**：「长任务」本体**已经建模**——
  三件套（进度 + 取消 + 可查询状态）齐备的两族登记成 `tasks.start` / `tasks.status` / `tasks.cancel`
  与资源 `kojo://tasks`；索引 / 导出 / 启动器任务表逐族写明缺什么，缺席事实在 `notIncluded[]` 可见。
  但 **`notifications/progress` 仍不做**：本端点是无状态单请求 HTTP（`GET /mcp` 回 405，不供服务器流），
  通知帧推不出去 ⇒ 进度契约＝**轮询读**（`tasks.status` / `kojo://tasks`），
  `capabilities` 的 `subscribe` / `listChanged` 继续如实 `false`（抬成真值即谎报能力）。
  本仓其余能力面仍是短只读调用为主，唯一长任务族已从「只描述不实现」变成实现。
- **前置条件**：任务资源模型（任务 id / 可查询 / 可取消，`kojo://tasks` + `tasks.*`）**已具备**；
  缺的是可推送的服务器流（GET /mcp 单向流 + 订阅态）；`notifications/progress`
  帧协议与客户端展示契约；超时 / 取消与既有三件套（AbortSignal / 30s / 体积上限）已部分打通（取消腿真接）。
- **未来接入点**：`tools/call` 的 `_meta.progressToken` 透传 → 桥分发任务进度 → shim 转发
  `notifications/progress`；任务本身以 resource 形态暴露，复用 tier 与第四张表授权。

### 11.5 跨机 TLS（前瞻，不属于 P5 四项）

若将来要跨机器接入，回环 + Bearer + Origin 三道闸需整体升级为 mTLS + 显式主机白名单 + 证书轮换
（ADR-0013「后续演进」）；这是独立的信任模型变更，不得由「仅回环」配置平滑过渡。本 harness 的
三道闸对拍（H23–H26）届时是对拍的**下限基线**。

## 12. 能力面演进的两次裁决：T6 能力包 / T7 资源侧分页（2026-11-28）

T1–T5 把「面还能不能再长」从「靠人记」变成了「靠机器守」。剩下的两个候选是在这个基础上
提出的**演进方向**，不是缺陷。两枚都评估过，结论都是**不做**，理由如下——写下来是为了
下次有人再提时不必从头想一遍，也为了把「什么条件下该重启」说清楚。

### 12.1 T6 能力包（`packs`：按族收窄 `tools/list`）—— 不做

提案是给 `McpSessionScope` 加 `packs?: string[]`，按族（editor / fs / search / launcher …）
收窄可见面。听上去两头都赚，但两头的论据都不成立：

1. **字节论据不成立。** read 会话全帧 **59,877 B**（2026-11-29 收官复验 **59,884 B**），而传输上限 1 MiB——占 **5.7%**。
   最激进的 pack（只留 fs + semantic + editor）能压到约 2 万 B，省下的 4 万 B 对 1 MiB 毫无意义。
   T1–T5 那五批瘦身是为了**每面 2,048 字符的描述闸**与自设帧带，**不是**为了撞 1 MiB。
2. **第三根过滤轴会和现有两根打架。** 现在 `tier`（read / edit / privileged）+
   `approvedTools`（逐项精确名）已经把「谁能看见什么」说清了。加 `packs` 之后每个组合都要
   重新回答：`packs:['fs']` 且 `approvedTools:['launcher_start']` 时后者可见吗？特权面被 pack
   挡掉时审计原因写哪个？——T3 刚把「为什么被拒」做成可见列，packs 会立刻需要**第四枚原因码**，
   而它回答的是**我们自己造出来的**问题。
3. **17 个族本身就不可选。** read 会话跨 **17 个族**（semantic 10 枚最大、fs 8 枚、lang 6 枚、
   editor 3 枚……）。让用户或客户端从 17 个族里挑组合，比让模型从 41 枚面里挑工具**更难**。
4. **没有可测的需求证据。** 「41 枚面让模型挑不准」是合理猜想，但本仓没有任何量具能证明它。
   要证伪需要一个选择准确率探针（同一任务、41 面 vs 12 面、比对选中率）——那是研究项目，
   不是一批能交付的工程。
5. **已有更便宜的替代。** T2 的 `initialize.instructions` 已把取向说清；
   `kojo://server/capability-face` 已把「可见 / 隐藏 / 各多少」报给模型；prompts 骨架（3 枚）
   本来就承担「该怎么用这套面」的引导。

**重启条件（可证伪）**：出现一个能测出「面数 → 选择准确率」下降的探针，且下降幅度大到
值得多一根过滤轴与第四枚原因码。没有这个读数之前，加 packs 是拿契约复杂度换一个测不出的好处。

### 12.2 T7 资源侧分页（`file-tree?cursor=` 之类）—— 已裁决，不重复认领

**代码里已经写死了这个取舍**，不是没人想过：

- `RESOURCE_TRUNCATION_HINT`（`packages/mcp-host/src/index.ts`）原话：
  「resources 面按 MCP 协议只有 `uri` 入参、自身无法翻页，所以显式把客户端引到**带游标的工具面**（同数据源）」，
  并逐一点名 `fs.readFile` / `document.active`（文本面 offset+limit）与
  `commands.list` / `fs.tree` / `io.listDir` / `problems.diagnostics` / `semantic.*`（列表面 limit+cursor）。
- `pagingPointer(truncated, tool, unit)` 在 4 处投影里给出结构化指针
  （`{hasMore, pageableVia:'tool', pageTool, pageUnit, pageHint}`）。
- 资源侧上限：文本 24,000 字符（`RESOURCE_TEXT_LIMIT`）、列表 200 条（`RESOURCE_ITEM_LIMIT`）；
  超了给 `{truncated:true, cap, originalLength, preview, hint}` envelope，**fail loud 不静默**。

做 URI 族分页等于给**已经有游标的数据造第二套分页协议**，正好违反 T1–T5 一直在守的
「一个旋钮」纪律（`limit` 是唯一旋钮、`nextCursor` 是唯一续页凭据）。资源面的定位是
**取向快照**，取全量是工具面的活。

> 唯一可做但**建议不做**的小改动：`truncateResourceText` 的 `truncated` 返回值在调用点被丢弃
> （`const { text } = …`）。但 envelope 里已带 `truncated:true`，模型看得见——这不是缺陷，
> 只是一个没人用的返回值。为它加代码是净负债。
