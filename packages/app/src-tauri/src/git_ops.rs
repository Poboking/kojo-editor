//! 最小 Git 只读面（EDW-OS-GIT，2026-12-01）：工作区状态 + 单文件 diff。
//!
//! 口径（三条闸，写死在这里）：
//! 1. **只读**：只跑 `git status` / `git diff`，`GIT_OPTIONAL_LOCKS=0` +
//!    `--no-optional-locks`（连 index 刷新都不去拿锁），且不提供任何写命令；
//! 2. **不走 shell**：`Command::new("git")` + argv 数组，路径参数只许相对、不许 `..`
//!    （落点用 `is_within` 复核），杜绝「路径里塞参数」这一族；
//! 3. **不猜仓库根**：`root` 就是会话根（用户在界面上打开的那个目录），显示出来的是
//!    "这个目录下的状态"；真仓库根由 `git rev-parse` 不跑——读得多一分，风险多一分。
//!
//! 为什么 clone 不在这里：clone 会**写盘**（新目录），必须走写允许域那条法定通道
//! （原生目录对话框 + 与写盘同一条命令），不能用一条"随便给个目标路径"的命令开先例。

use std::path::Path;
use std::process::Command;

use serde::Serialize;

/// 单条状态（porcelain v1 的两列码 + 路径；重命名/复制时带上原路径）。
#[derive(Serialize, Clone, Debug, PartialEq, Eq)]
pub struct GitChange {
    /// 两列状态码（`XY`，未跟踪是 `??`）
    pub code: String,
    /// 相对仓库根的路径（重命名/复制形如 `新 ← 旧`）
    pub path: String,
}

/// 一次状态查询的结论。
#[derive(Serialize, Clone, Debug, PartialEq, Eq)]
pub struct GitStatus {
    pub is_repo: bool,
    pub root: String,
    pub branch: String,
    pub changes: Vec<GitChange>,
}

/// diff 上屏上限：超过就截断并明说（不静默吞掉后半篇）
pub const GIT_DIFF_LIMIT: usize = 256 * 1024;

fn git_command() -> Command {
    let mut cmd = Command::new("git");
    // 只读姿态：不拿锁、不弹凭据、不认外部 diff 驱动（外部驱动是可执行文件）
    cmd.env("GIT_OPTIONAL_LOCKS", "0")
        .env("GIT_TERMINAL_PROMPT", "0")
        .env("GIT_PAGER", "cat")
        .args(["--no-optional-locks", "-c", "core.quotepath=false"])
        .args(["-c", "diff.external="]);
    cmd
}

/// 相对路径闸：绝对路径、`..` 段、空串一律拒（返回原因给前端原样说）。
pub fn relative_path_problem(path: &str) -> Option<String> {
    if path.trim().is_empty() {
        return Some("文件路径是空的".to_string());
    }
    let p = Path::new(path);
    // Windows 上 `/etc/x` 不算 `is_absolute()`（没有盘符），但语义仍是"从根起"——
    // 前导分隔符一律当绝对路径拒，别把跨盘符/根相对路径放进来。
    if p.is_absolute() || path.starts_with('/') || path.starts_with('\\') {
        return Some("只接受相对会话根的路径".to_string());
    }
    for seg in p.components() {
        if matches!(seg, std::path::Component::ParentDir) {
            return Some("路径里不许出现 `..`".to_string());
        }
    }
    None
}

/// `git status --porcelain=v1 -z` 的 stdout → 状态行（纯函数，测试直接喂串）。
///
/// `-z` 的形态：每条 `XY PATH\0`；重命名 / 复制多一条原路径 `XY NEW\0OLD\0`。
/// 任何短于 4 字节的残片（结尾空串 / 半截）直接跳过，不猜。
pub fn parse_status_porcelain_z(raw: &str) -> Vec<GitChange> {
    let mut out: Vec<GitChange> = Vec::new();
    let mut it = raw.split('\0');
    while let Some(tok) = it.next() {
        if tok.len() < 4 {
            continue;
        }
        let code = tok[..2].to_string();
        let path = tok[3..].to_string();
        let renamed = code.starts_with('R') || code.starts_with('C');
        if renamed {
            let from = it.next().unwrap_or("");
            out.push(GitChange {
                code: code.trim().to_string(),
                path: format!("{path} ← {from}"),
            });
        } else {
            out.push(GitChange {
                code: code.trim().to_string(),
                path,
            });
        }
    }
    out
}

/// `git rev-parse --abbrev-ref HEAD` 的输出 → 分支名；空 / 不可读一律空串。
/// detached HEAD 时 git 本身就回 `HEAD`，原样透出（前端自己说“游离头”）。
pub fn parse_branch(raw: &str) -> String {
    raw.trim().to_string()
}

fn run_git(args: &[&str]) -> Result<std::process::Output, String> {
    git_command()
        .args(args)
        .output()
        .map_err(|e| format!("启动 git 失败（PATH 里有 git 吗）：{e}"))
}

/// 工作区状态（只读）。`root` 不是目录 / 不是仓库都如实回 `is_repo = false`，不报错。
pub fn status(root: &str) -> Result<GitStatus, String> {
    let root_path = Path::new(root);
    if !root_path.is_dir() {
        return Err("这个会话根不是一个目录".to_string());
    }
    let head = run_git(&["-C", root, "rev-parse", "--is-inside-work-tree"])?;
    if !head.status.success() {
        return Ok(GitStatus {
            is_repo: false,
            root: root.to_string(),
            branch: String::new(),
            changes: Vec::new(),
        });
    }
    let branch_out = run_git(&["-C", root, "rev-parse", "--abbrev-ref", "HEAD"])?;
    let branch = parse_branch(&String::from_utf8_lossy(&branch_out.stdout));
    let out = run_git(&["-C", root, "status", "--porcelain=v1", "-z"])?;
    if !out.status.success() {
        return Err(format!(
            "git status 失败：{}",
            String::from_utf8_lossy(&out.stderr).trim()
        ));
    }
    Ok(GitStatus {
        is_repo: true,
        root: root.to_string(),
        branch,
        changes: parse_status_porcelain_z(&String::from_utf8_lossy(&out.stdout)),
    })
}

/// 单文件 diff（只读；超 `GIT_DIFF_LIMIT` 截断并附一句明说）。
pub fn diff(root: &str, path: &str) -> Result<String, String> {
    if let Some(problem) = relative_path_problem(path) {
        return Err(problem);
    }
    let root_path = Path::new(root);
    if !root_path.is_dir() {
        return Err("这个会话根不是一个目录".to_string());
    }
    let full = root_path.join(path);
    let canon_root = crate::canonicalize_deep(root_path)
        .map_err(|e| format!("会话根读不出来：{e}"))?;
    let canon_full =
        crate::canonicalize_deep(&full).map_err(|e| format!("这个文件读不出来：{e}"))?;
    if !crate::is_within(&canon_full, &canon_root) {
        return Err("这个文件不在当前会话根里".to_string());
    }
    let out = run_git(&[
        "-C",
        root,
        "diff",
        "--no-color",
        "--no-ext-diff",
        "--no-textconv",
        "--",
        path,
    ])?;
    if !out.status.success() {
        return Err(format!(
            "git diff 失败：{}",
            String::from_utf8_lossy(&out.stderr).trim()
        ));
    }
    let text = String::from_utf8_lossy(&out.stdout).into_owned();
    if text.len() > GIT_DIFF_LIMIT {
        let cut = text
            .char_indices()
            .take_while(|(i, _)| *i <= GIT_DIFF_LIMIT)
            .last()
            .map(|(i, c)| i + c.len_utf8())
            .unwrap_or(0);
        return Ok(format!(
            "{}\n…（diff 太长，只显示前 {} KB）",
            &text[..cut],
            GIT_DIFF_LIMIT / 1024
        ));
    }
    Ok(text)
}

#[tauri::command]
pub async fn git_status(root: String) -> Result<GitStatus, String> {
    tauri::async_runtime::spawn_blocking(move || status(&root))
        .await
        .map_err(|e| format!("Git 状态查询线程没能跑完：{e}"))?
}

#[tauri::command]
pub async fn git_diff(root: String, path: String) -> Result<String, String> {
    tauri::async_runtime::spawn_blocking(move || diff(&root, &path))
        .await
        .map_err(|e| format!("Git diff 查询线程没能跑完：{e}"))?
}
