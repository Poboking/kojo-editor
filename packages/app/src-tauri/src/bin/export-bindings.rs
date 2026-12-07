//! 生成前端 TS 绑定（PERF-START）。
//!
//! 单独一个二进制目标而不是塞进 `run()`：导绑定是**构建期**动作，不该要求拉起
//! 桌面窗，也不该在每次 debug 启动时写前端源码。调用口在 `tools/gen-bindings.mjs`：
//!   node tools/gen-bindings.mjs            # 写到 packages/app/src/bridge/ipc-bindings.generated.ts
//!   node tools/gen-bindings.mjs <临时路径>  # 只用来比对是否漂移（不碰工作树）
//!
//! 命令白名单住在 `kojo_editor_lib::specta_builder()`，这里不另抄一份，免得两边漂。

use std::path::PathBuf;

fn main() {
    let target = PathBuf::from(std::env::args().nth(1).expect(
        "用法：export-bindings <输出 .ts 路径>（通常经 node tools/gen-bindings.mjs 调用）",
    ));
    if let Some(parent) = target.parent() {
        std::fs::create_dir_all(parent).expect("创建绑定输出目录失败");
    }

    let builder = kojo_editor_lib::specta_builder();
    builder
        .export(
            specta_typescript::Typescript::default().header(
                "// 由 Rust 命令生成（PERF-START）。勿手改：改命令签名后跑 `pnpm bindings:gen`。\n",
            ),
            target,
        )
        .expect("导出 TS 绑定失败");
}
