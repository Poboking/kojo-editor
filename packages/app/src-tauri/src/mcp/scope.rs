//! 第四张授权表：MCP 会话授权（`%APPDATA%/dev.kojo.editor/mcp_approvals.json`）。
//!
//! **互不继承（冻结契约③ / AGENTS.md 铁律 7）**：本表与下面三张表没有任何继承或自动
//! 派生关系，各自独立签发、独立复验：
//!   1. 内核 `writablePaths`（JS 闸 `kernel/src/io.ts:1011 assertWritable`）；
//!   2. Rust `exportFile`（`lib.rs::export_file`；对话框与写盘绑在同一命令内）；
//!   3. 启动器 `launcher/paths.rs` 的 `approvals.json`。
//!
//! 本表只回答「某个 MCP 客户端会话能用哪一级 tier、哪些根、哪些工具」，**不授予任何
//! 写盘权限**：
//! - 项目内写仍要求内核 `assertWritable` + Rust `ensure_write_allowed` 双闸；
//! - 域外写只能走 `export_file` 的「对话框与写盘同一命令」形态，MCP 工具不得接受
//!   落点路径（见 `protocol.rs` 的路径闸门）；
//! - `open_url_external` / `launcher_*` / `market_*` / `export_file` 一律不自动落盘 /
//!   不自动放行；`market_*` 保持 fail-closed。
//!
//! 时间戳复用宿主时钟 `crate::launcher::iso_now()`（pub(crate)，不复制第二份日历算法）。

use serde::{Deserialize, Serialize};
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicU64, Ordering};

use super::protocol::{
    codes, is_market_tool, is_root_id_shape, validate_relative_path, McpError, McpSessionScope,
    McpTier,
};

pub const SCOPE_FILE: &str = "mcp_approvals.json";
pub const ENDPOINT_FILE: &str = "mcp-endpoint.json";
pub const SCOPE_VERSION: u32 = 1;

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct McpScopeState {
    pub version: u32,
    #[serde(default)]
    pub sessions: Vec<SessionGrant>,
}

impl Default for McpScopeState {
    fn default() -> Self {
        Self {
            version: SCOPE_VERSION,
            sessions: Vec::new(),
        }
    }
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct SessionGrant {
    #[serde(rename = "clientId")]
    pub client_id: String,
    pub tier: McpTier,
    #[serde(rename = "approvedRoots", default)]
    pub approved_roots: Vec<String>,
    #[serde(rename = "approvedTools", default)]
    pub approved_tools: Vec<String>,
    /// additive（2026-11-06 写域多根）：显式批准的常驻可写根枚举标识。
    /// 缺省 / 空 ⇒ 默认拒绝；旧表（无此键）经 `default` 读成空，行为零变化。
    #[serde(rename = "approvedRootIds", default)]
    pub approved_root_ids: Vec<String>,
    #[serde(rename = "createdAt")]
    pub created_at: String,
    #[serde(rename = "revokedAt", default, skip_serializing_if = "Option::is_none")]
    pub revoked_at: Option<String>,
}

pub fn scope_path(app_data_dir: &Path) -> PathBuf {
    app_data_dir.join(SCOPE_FILE)
}

pub fn endpoint_path(app_data_dir: &Path) -> PathBuf {
    app_data_dir.join(ENDPOINT_FILE)
}

/// 读第四张表：文件不存在 = 首次运行（空表，最小权限）；损坏 / 版本不符一律显式报错。
pub fn load(app_data_dir: &Path) -> Result<McpScopeState, McpError> {
    let path = scope_path(app_data_dir);
    match std::fs::read_to_string(&path) {
        Ok(text) => {
            let state: McpScopeState = serde_json::from_str(&text)
                .map_err(|e| McpError::new(codes::INTERNAL, format!("第四张表损坏：{e}")))?;
            if state.version != SCOPE_VERSION {
                return Err(McpError::new(
                    codes::INTERNAL,
                    format!("第四张表版本不符：{}", state.version),
                ));
            }
            Ok(state)
        }
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => Ok(McpScopeState::default()),
        Err(e) => Err(McpError::new(
            codes::INTERNAL,
            format!("读第四张表失败：{e}"),
        )),
    }
}

/// 原子写（唯一 tmp + rename）：`rename` 在同一卷上原子替换，读方永远看不到半截 JSON。
/// 暂存名带进程号 + 序号，避免并发审批互相覆盖同一个 tmp；失败路径清理暂存，不留残渣。
pub fn save(app_data_dir: &Path, state: &McpScopeState) -> Result<(), McpError> {
    std::fs::create_dir_all(app_data_dir)
        .map_err(|e| McpError::new(codes::INTERNAL, format!("建应用数据目录失败：{e}")))?;
    let text = serde_json::to_string_pretty(state)
        .map_err(|e| McpError::new(codes::INTERNAL, format!("序列化第四张表失败：{e}")))?;
    static TMP_SEQ: AtomicU64 = AtomicU64::new(0);
    let tmp = app_data_dir.join(format!(
        ".{SCOPE_FILE}.{}-{}.tmp",
        std::process::id(),
        TMP_SEQ.fetch_add(1, Ordering::Relaxed)
    ));
    std::fs::write(&tmp, text).map_err(|e| {
        let _ = std::fs::remove_file(&tmp);
        McpError::new(codes::INTERNAL, format!("写第四张表暂存失败：{e}"))
    })?;
    std::fs::rename(&tmp, scope_path(app_data_dir)).map_err(|e| {
        let _ = std::fs::remove_file(&tmp);
        McpError::new(codes::INTERNAL, format!("落第四张表失败：{e}"))
    })?;
    Ok(())
}

pub fn validate_client_id(raw: &str) -> Result<(), McpError> {
    if raw.is_empty()
        || raw.len() > 64
        || !raw
            .bytes()
            .all(|b| b.is_ascii_alphanumeric() || matches!(b, b'_' | b'-' | b'.' | b':'))
    {
        return Err(McpError::new(codes::INVALID_PARAMS, "clientId 形状非法"));
    }
    Ok(())
}

/// 授权项的工具名 / 通配模式形状闸：`market_*` 一律拒（fail-closed）。
fn validate_tool_pattern(pattern: &str) -> Result<(), McpError> {
    if pattern.is_empty()
        || pattern.len() > 64
        || !pattern
            .bytes()
            .all(|b| b.is_ascii_alphanumeric() || matches!(b, b'_' | b'-' | b'.' | b'*'))
    {
        return Err(McpError::new(codes::INVALID_PARAMS, "工具授权项形状非法"));
    }
    if pattern.trim_end_matches('*').starts_with("market") {
        return Err(McpError::new(
            codes::TOOL_FAIL_CLOSED,
            "market_* 不可批准（fail-closed）",
        ));
    }
    Ok(())
}

/// 按客户端生成会话 scope（`mcp_start` 时调用；每个请求在 server 侧现算，反映最新审批）。
/// 表里出现越界根 / market 工具 ⇒ 显式报错（fail loud，不静默过滤）。
pub fn build_scope(
    state: &McpScopeState,
    client_id: &str,
    session_id: &str,
) -> Result<McpSessionScope, McpError> {
    validate_client_id(client_id)?;
    let grant = state
        .sessions
        .iter()
        .rev()
        .find(|g| g.client_id == client_id && g.revoked_at.is_none())
        .cloned();
    let (tier, approved_roots, approved_tools, approved_root_ids) = match grant {
        Some(g) => (
            g.tier,
            g.approved_roots,
            g.approved_tools,
            g.approved_root_ids,
        ),
        None => (McpTier::Read, Vec::new(), Vec::new(), Vec::new()),
    };
    for root in &approved_roots {
        validate_relative_path(root)?;
    }
    for tool in &approved_tools {
        validate_tool_pattern(tool)?;
        if is_market_tool(tool) {
            return Err(McpError::new(
                codes::TOOL_FAIL_CLOSED,
                "第四张表含 market_* 授权，拒绝加载",
            ));
        }
    }
    // 表内脏 rootId 属内部状态损坏：fail loud，不静默丢弃、不降级成项目根。
    for id in &approved_root_ids {
        if !is_root_id_shape(id) {
            return Err(McpError::new(
                codes::INTERNAL,
                format!("第四张表含非法 rootId：{id}"),
            ));
        }
    }
    Ok(McpSessionScope {
        session_id: session_id.to_string(),
        client_id: client_id.to_string(),
        tier,
        approved_roots,
        approved_tools,
        approved_root_ids,
    })
}

/// additive（2026-11-06 写域多根）：`approvedRootIds` 的批量形状闸。
/// 脏值整批拒（fail loud，不静默过滤），去重保序与 TS `buildApprovalBatch` 一致。
fn normalize_root_ids(root_ids: Vec<String>) -> Result<Vec<String>, McpError> {
    let mut out: Vec<String> = Vec::new();
    for id in root_ids {
        if !is_root_id_shape(&id) {
            return Err(McpError::new(
                codes::INVALID_PARAMS,
                format!(
                    "rootId 形状非法（只收 ws: + 8 位小写十六进制的枚举标识，绝不是目标路径）：{id}"
                ),
            ));
        }
        if !out.contains(&id) {
            out.push(id);
        }
    }
    Ok(out)
}

/// 一次批量审批：追加一条新 grant，同 client 的旧记录标 `revokedAt`（留痕不物理删）。
/// 六参版本收 `root_ids`；旧五参 `approve` 原样保留（委托空列表 ⇒ 默认拒绝）。
pub fn approve_with_root_ids(
    app_data_dir: &Path,
    client_id: &str,
    tier: McpTier,
    roots: Vec<String>,
    tools: Vec<String>,
    root_ids: Vec<String>,
) -> Result<McpScopeState, McpError> {
    validate_client_id(client_id)?;
    for root in &roots {
        validate_relative_path(root)?;
    }
    for tool in &tools {
        validate_tool_pattern(tool)?;
    }
    let approved_root_ids = normalize_root_ids(root_ids)?;
    let mut state = load(app_data_dir)?;
    let now = crate::launcher::iso_now();
    for grant in state.sessions.iter_mut() {
        if grant.client_id == client_id && grant.revoked_at.is_none() {
            grant.revoked_at = Some(now.clone());
        }
    }
    state.sessions.push(SessionGrant {
        client_id: client_id.to_string(),
        tier,
        approved_roots: roots,
        approved_tools: tools,
        approved_root_ids,
        created_at: now,
        revoked_at: None,
    });
    save(app_data_dir, &state)?;
    Ok(state)
}

/* ---------------- 默认签发策略（2026-12-26 AI 接入原型落地，Issue #4） ---------------- */

/// WebView 经 `mcp_default_grant_set` 下发的默认签发策略（只驻留内存，重启后由 WebView
/// 按持久化偏好重推；**不新增第五张授权表**——真正生效时仍落标准 `SessionGrant` 进第四张表）。
///
/// 形状收紧（fail loud，不静默丢弃脏项）：
/// - `tier` 只收 `read` / `edit`（拒 `privileged` 整档放开）；
/// - `approvedTools` 只收**精确工具名**（拒 `*` 通配与 `market_*`），上限 512 枚；
/// - `approvedRoots` 过 `validate_relative_path`，上限 64 条；
/// - `approvedRootIds` 只收 `ws:` + 8 位小写 hex，去重保序。
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct DefaultGrantPolicy {
    pub tier: McpTier,
    #[serde(default)]
    pub approved_roots: Vec<String>,
    #[serde(default)]
    pub approved_tools: Vec<String>,
    #[serde(default)]
    pub approved_root_ids: Vec<String>,
}

pub fn validate_and_normalize_default_grant(
    policy: &DefaultGrantPolicy,
) -> Result<DefaultGrantPolicy, McpError> {
    if policy.tier == McpTier::Privileged {
        return Err(McpError::new(
            codes::INVALID_PARAMS,
            "默认签发策略的 tier 只收 read / edit（不收 privileged 整档）",
        ));
    }
    if policy.approved_roots.len() > 64 || policy.approved_tools.len() > 512 {
        return Err(McpError::new(
            codes::INVALID_PARAMS,
            "默认签发策略的清单超长（approvedRoots ≤ 64，approvedTools ≤ 512）",
        ));
    }
    let mut roots: Vec<String> = Vec::new();
    for root in &policy.approved_roots {
        validate_relative_path(root)?;
        if !roots.contains(root) {
            roots.push(root.clone());
        }
    }
    let mut tools: Vec<String> = Vec::new();
    for tool in &policy.approved_tools {
        validate_tool_pattern(tool)?;
        if tool.contains('*') || is_market_tool(tool) {
            return Err(McpError::new(
                codes::INVALID_PARAMS,
                format!("默认签发策略只收精确工具名，拒收通配或 market_*：{tool}"),
            ));
        }
        if !tools.contains(tool) {
            tools.push(tool.clone());
        }
    }
    let root_ids = normalize_root_ids(policy.approved_root_ids.clone())?;
    Ok(DefaultGrantPolicy {
        tier: policy.tier,
        approved_roots: roots,
        approved_tools: tools,
        approved_root_ids: root_ids,
    })
}

/// 旧五参入口：零 `approvedRootIds` ⇒ 现有行为一字不变（既有调用点不动）。
#[allow(dead_code)] // 兼容入口：生产调用点已全迁 `approve_with_root_ids`，仅 `#[cfg(test)]` 判据仍走旧形
pub fn approve(
    app_data_dir: &Path,
    client_id: &str,
    tier: McpTier,
    roots: Vec<String>,
    tools: Vec<String>,
) -> Result<McpScopeState, McpError> {
    approve_with_root_ids(app_data_dir, client_id, tier, roots, tools, Vec::new())
}

pub fn revoke(app_data_dir: &Path, client_id: &str) -> Result<McpScopeState, McpError> {
    validate_client_id(client_id)?;
    let mut state = load(app_data_dir)?;
    let now = crate::launcher::iso_now();
    for grant in state.sessions.iter_mut() {
        if grant.client_id == client_id && grant.revoked_at.is_none() {
            grant.revoked_at = Some(now.clone());
        }
    }
    save(app_data_dir, &state)?;
    Ok(state)
}
