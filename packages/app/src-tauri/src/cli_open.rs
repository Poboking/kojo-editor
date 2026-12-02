//! 命令行 / 第二实例的「打开这个路径」转发（EDW-OS-GIT，2026-12-01）。
//!
//! 两条入口共用一张待取清单：
//! - **冷启动**：`kojo-editor D:\x\a.ERB`（或拖到 exe 上）⇒ `setup` 里把 argv 解析成路径入单；
//! - **热转发**：应用已开着时再起第二实例 ⇒ 单实例插件回调把 argv 入单并广播
//!   [`CLI_OPEN_EVENT`]，主窗口当场接住。
//!
//! 本模块是**纯解析 + 一张清单**：路径怎么开（文件进编辑器、目录进会话）归前端判，
//! 宿主只负责"argv 里哪些是路径"。**不碰写允许域**：转发只是"替用户点开一下"，
//! 能不能写仍由既有写域闸判定（打不开就照旧只读）。

use std::sync::Mutex;

/// 第二实例把路径转给主窗口时广播的事件名（前端 `listen` 同名常量）。
pub const CLI_OPEN_EVENT: &str = "kojo://open-paths";

/// 待前端领取的打开请求（冷启动 / 第二实例共用）。
#[derive(Default)]
pub struct CliIntake {
    pending: Mutex<Vec<String>>,
}

impl CliIntake {
    /// 入单（保持 argv 顺序；同一路径重复出现只留第一条，Windows 大小写不敏感）。
    pub fn push(&self, paths: &[String]) {
        let Ok(mut guard) = self.pending.lock() else {
            return;
        };
        for p in paths {
            if !guard.iter().any(|q| q.eq_ignore_ascii_case(p)) {
                guard.push(p.clone());
            }
        }
    }

    /// 取走并清空（前端挂载时领一次；领过就不再重复打开）。
    pub fn take(&self) -> Vec<String> {
        match self.pending.lock() {
            Ok(mut guard) => std::mem::take(&mut *guard),
            Err(_) => Vec::new(),
        }
    }
}

/// argv → 待打开路径：跳过程序名与 `-` / `--` 开关，空串丢弃，去重保序。
///
/// **只认"字面上像路径"的剩余位**：不做存在性探测（那是前端的活，也避免在宿主主线程摸盘）。
pub fn open_paths_from_args(args: &[String]) -> Vec<String> {
    let mut out: Vec<String> = Vec::new();
    for raw in args.iter().skip(1) {
        let p = raw.trim();
        if p.is_empty() || p.starts_with('-') {
            continue;
        }
        if out.iter().any(|q| q.eq_ignore_ascii_case(p)) {
            continue;
        }
        out.push(p.to_string());
    }
    out
}

#[tauri::command]
pub fn cli_take_open_paths(state: tauri::State<'_, CliIntake>) -> Vec<String> {
    state.take()
}
