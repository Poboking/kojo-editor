//! MCP Harness 接入桥（宿主侧薄桥）。
//!
//! 职责边界：只做「定位 `tools/mcp-harness.mjs` + shim + Node → spawn →
//! 解析 `--json` stdout → 原样透传」。客户端名字 / 数量 / 配置内容一律来自
//! Node CLI 的 JSON 输出：本文件不硬编码任何 Harness 名字，不把 token / 端口 /
//! 主机拼进参数，不写任何客户端配置文件（那是 `tools/mcp-harness.mjs` 的职责）。
//!
//! 两条 Tauri 命令不放本文件：`generate_handler![mcp::mcp_harness_query]` 会在
//! `mcp` 模块下解析 `#[tauri::command]` 生成的 `__cmd__*` /
//! `__tauri_command_name_*` 隐藏宏，所以命令面与既有十条命令同处 `mod.rs`。
//! 本文件只暴露纯函数 `run_cli`，由 `mod.rs` 末尾的包装调用。

use std::path::{Path, PathBuf};
use std::process::{Command, Stdio};

/// Node CLI 入口文件名（相对 tools 目录）。
const HARNESS_SCRIPT: &str = "mcp-harness.mjs";
/// 默认 shim 文件名（相对 tools 目录）。
const DEFAULT_SHIM: &str = "kojo-mcp.mjs";
/// 向上找 workspace 根的最大层数（current_exe / CARGO_MANIFEST_DIR 各一份）。
const MAX_CLIMB: usize = 8;
/// 错误信息里回显 stdout / stderr 的字符上限，避免整段输出灌进 IPC。
const BRIEF_CHARS: usize = 2000;

#[cfg(windows)]
const NODE_BIN: &str = "node.exe";
#[cfg(not(windows))]
const NODE_BIN: &str = "node";

/// 相对路径转绝对路径。不 `canonicalize`：Windows 会返回 `\\?\` verbatim 前缀，
/// 原样拼进 `--shim=` 反而容易让下游解析器困惑；只做 cwd.join 已足够绝对。
fn absolutize(p: PathBuf) -> Result<PathBuf, String> {
    if p.is_absolute() {
        return Ok(p);
    }
    let cwd = std::env::current_dir().map_err(|e| format!("E_HARNESS: current_dir 失败: {e}"))?;
    Ok(cwd.join(p))
}

/// 从 `start` 逐级向上（最多 `MAX_CLIMB` 层）找 `<dir>/tools/mcp-harness.mjs`。
/// 每一级试过的候选都记进 `tried`，供「找不到」时显式列出（不静默）。
fn climb_for_tools(start: &Path, tried: &mut Vec<String>) -> Option<PathBuf> {
    let mut cur = Some(start.to_path_buf());
    for _ in 0..MAX_CLIMB {
        let dir = cur?;
        let candidate = dir.join("tools").join(HARNESS_SCRIPT);
        tried.push(candidate.display().to_string());
        if candidate.is_file() {
            return Some(dir.join("tools"));
        }
        cur = dir.parent().map(Path::to_path_buf);
    }
    None
}

/// 定位 tools 目录（绝对路径）。优先级：
/// ① `KOJO_TOOLS_DIR`（指向 tools 目录；也兼容指向 workspace 根的写法）→
/// ② `std::env::current_exe()` 逐级向上找 `tools/mcp-harness.mjs` →
/// ③ 编译期 `env!("CARGO_MANIFEST_DIR")` 逐级向上找 workspace 根。
/// 三者都找不到返回**明确错误**，含全部尝试过的路径；不兜底、不造数据。
pub fn locate_tools_dir() -> Result<PathBuf, String> {
    let mut tried: Vec<String> = Vec::new();

    if let Ok(raw) = std::env::var("KOJO_TOOLS_DIR") {
        if !raw.trim().is_empty() {
            let base = absolutize(PathBuf::from(&raw))?;
            let direct = base.join(HARNESS_SCRIPT);
            tried.push(direct.display().to_string());
            if direct.is_file() {
                return Ok(base);
            }
            let nested = base.join("tools").join(HARNESS_SCRIPT);
            tried.push(nested.display().to_string());
            if nested.is_file() {
                return Ok(base.join("tools"));
            }
        }
    }

    // ② 运行时：dev 下 exe 在 target/debug，安装后在安装目录；两者都从 exe 所在处向上摸。
    if let Ok(exe) = std::env::current_exe() {
        if let Some(parent) = exe.parent() {
            if let Some(found) = climb_for_tools(parent, &mut tried) {
                return Ok(found);
            }
        }
    }

    // ③ 编译期兜底：源码树 / dev 场景指向构建机源码，用户机上路径不存在会自然跳过。
    if let Some(found) = climb_for_tools(Path::new(env!("CARGO_MANIFEST_DIR")), &mut tried) {
        return Ok(found);
    }

    Err(format!(
        "E_HARNESS: 找不到 {script}；可设 KOJO_TOOLS_DIR 指向 tools 目录。已尝试:\n  - {list}",
        script = HARNESS_SCRIPT,
        list = tried.join("\n  - "),
    ))
}

/// 定位要传给 `--shim=` 的绝对路径。默认 `<toolsDir>/kojo-mcp.mjs`，
/// 可用 `KOJO_MCP_SHIM` 覆盖。文件不存在一律显式报错。
pub fn locate_shim(tools_dir: &Path) -> Result<PathBuf, String> {
    if let Ok(raw) = std::env::var("KOJO_MCP_SHIM") {
        if !raw.trim().is_empty() {
            let shim = absolutize(PathBuf::from(&raw))?;
            if shim.is_file() {
                return Ok(shim);
            }
            return Err(format!(
                "E_HARNESS: KOJO_MCP_SHIM 指向的文件不存在: {}",
                shim.display()
            ));
        }
    }
    let shim = tools_dir.join(DEFAULT_SHIM);
    if shim.is_file() {
        return Ok(shim);
    }
    Err(format!(
        "E_HARNESS: 找不到 MCP shim（{name}）：{path}；可用 KOJO_MCP_SHIM 指定绝对路径",
        name = DEFAULT_SHIM,
        path = shim.display(),
    ))
}

/// node 可执行名：`KOJO_NODE`（绝对路径）> Windows `node.exe` / 其它 `node`（走 PATH）。
fn locate_node() -> PathBuf {
    if let Ok(raw) = std::env::var("KOJO_NODE") {
        if !raw.trim().is_empty() {
            return PathBuf::from(raw);
        }
    }
    PathBuf::from(NODE_BIN)
}

/// 按字符截断（不切 UTF-8 边界），超出加标注——错误仍完整可读，只是不灌整段输出。
fn brief(s: &str) -> String {
    let mut chars = s.chars();
    let head: String = chars.by_ref().take(BRIEF_CHARS).collect();
    if chars.next().is_some() {
        format!("{head}…(truncated)")
    } else {
        head
    }
}

/// 执行一次 Node CLI，把 `--json` 的 stdout 解析成 `serde_json::Value` 原样透传。
/// 任何失败（定位 / spawn / 非零退出 / 非法 JSON）都转 `Err`：不吞、不伪造 `ok:true`。
/// `ids` 为 None / 空时写全部已检测客户端（不追加 `--ids`）；非空时透传 `--ids=a,b`。
pub fn run_cli(action: &str, ids: Option<&[String]>) -> Result<serde_json::Value, String> {
    let tools_dir = locate_tools_dir()?;
    let script = tools_dir.join(HARNESS_SCRIPT);
    let node = locate_node();

    let mut cmd = Command::new(&node);
    cmd.arg(&script);
    match action {
        "detect" => {
            cmd.arg("detect").arg("--json");
        }
        "connect" => {
            cmd.arg("connect").arg("--json");
            let shim = locate_shim(&tools_dir)?;
            cmd.arg(format!("--shim={}", shim.display()));
            if let Some(list) = ids.filter(|v| !v.is_empty()) {
                cmd.arg(format!("--ids={}", list.join(",")));
            }
        }
        other => return Err(format!("E_HARNESS: 未知 action {other:?}")),
    }
    cmd.stdout(Stdio::piped()).stderr(Stdio::piped());

    let output = cmd.output().map_err(|e| {
        format!(
            "E_HARNESS: 启动 Node.js 失败（需要 Node.js 才能检测 / 自动写入客户端配置；\
             可用 KOJO_NODE 指定绝对路径）。node={node}, script={script}: {e}",
            node = node.display(),
            script = script.display(),
        )
    })?;

    let stdout = String::from_utf8_lossy(&output.stdout);
    let stderr = String::from_utf8_lossy(&output.stderr);

    // 非零退出码一律转 Err，绝不拿 stdout 冒充成功。
    if !output.status.success() {
        return Err(format!(
            "E_HARNESS: `{action} --json` 退出码 {:?}（不伪造结果）。stdout: {}; stderr: {}",
            output.status.code(),
            brief(stdout.trim()),
            brief(stderr.trim()),
        ));
    }

    // stdout 必须是合法 JSON；解析失败把 stderr 一并写进错误（CLI 不输出 token）。
    serde_json::from_str::<serde_json::Value>(stdout.trim()).map_err(|e| {
        format!(
            "E_HARNESS: `{action} --json` 的 stdout 不是合法 JSON: {e}; stderr: {}; stdout: {}",
            brief(stderr.trim()),
            brief(stdout.trim()),
        )
    })
}
