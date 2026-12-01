//! 「命令行路径转发」与「最小 Git 只读面」的判据（EDW-OS-GIT）。
//!
//! 照 `shell_tests` 的分文件先例：只钉**纯构造与纯解析**，真实 spawn 是副作用不测
//! （git 在不在 PATH 因机而异，测了就是把环境当地契约）。

use crate::cli_open::{open_paths_from_args, CliIntake};
use crate::git_ops::{
    parse_branch, parse_status_porcelain_z, relative_path_problem, GitChange, GIT_DIFF_LIMIT,
};

/* ---------------------------- argv → 路径 ---------------------------- */

fn argv(items: &[&str]) -> Vec<String> {
    items.iter().map(|s| s.to_string()).collect()
}

#[test]
fn argv_skips_program_name_and_switches() {
    let got = open_paths_from_args(&argv(&[
        r"C:\apps\kojo-editor.exe",
        "--flag",
        "-x",
        r"C:\proj\a.ERB",
        r"D:\notes",
    ]));
    assert_eq!(got, vec![r"C:\proj\a.ERB".to_string(), r"D:\notes".to_string()]);
}

#[test]
fn argv_drops_empties_and_dedupes_case_insensitively() {
    // Windows 大小写不敏感：同一个文件两种写法只开一次（否则会抢同一个标签）
    let got = open_paths_from_args(&argv(&[
        "kojo-editor",
        "",
        "   ",
        r"C:\Proj\A.ERB",
        r"c:\proj\a.erb",
    ]));
    assert_eq!(got, vec![r"C:\Proj\A.ERB".to_string()]);
}

#[test]
fn argv_without_paths_is_empty() {
    assert!(open_paths_from_args(&argv(&["kojo-editor"])).is_empty());
    assert!(open_paths_from_args(&argv(&["kojo-editor", "--help"])).is_empty());
}

#[test]
fn intake_take_is_destructive_and_dedupes() {
    let intake = CliIntake::default();
    intake.push(&["a.ERB".to_string(), "A.erb".to_string(), "b".to_string()]);
    intake.push(&["b".to_string(), "c".to_string()]);
    assert_eq!(intake.take(), vec!["a.ERB".to_string(), "b".to_string(), "c".to_string()]);
    // 领过就空：前端重挂载不会重复开一遍
    assert!(intake.take().is_empty());
}

/* ---------------------------- porcelain 解析 ---------------------------- */

fn change(code: &str, path: &str) -> GitChange {
    GitChange {
        code: code.to_string(),
        path: path.to_string(),
    }
}

#[test]
fn porcelain_parses_modified_untracked_and_staged() {
    let raw = " M src/a.ERB\u{0}?? new.kojo\u{0}A  staged.erm\u{0}";
    assert_eq!(
        parse_status_porcelain_z(raw),
        vec![
            change("M", "src/a.ERB"),
            change("??", "new.kojo"),
            change("A", "staged.erm"),
        ]
    );
}

#[test]
fn porcelain_rename_carries_original_path_and_does_not_eat_next_entry() {
    // -z 下重命名多一格原路径；吃掉它之后下一条必须完整，不许前一格把后一格吞了
    let raw = "R  new.ERB\u{0}old.ERB\u{0} M b.kojo\u{0}";
    assert_eq!(
        parse_status_porcelain_z(raw),
        vec![change("R", "new.ERB ← old.ERB"), change("M", "b.kojo")]
    );
}

#[test]
fn porcelain_ignores_short_fragments_and_empty() {
    assert!(parse_status_porcelain_z("").is_empty());
    // 只有结尾空串 / 半截残片 ⇒ 不猜条目
    assert!(parse_status_porcelain_z("\u{0}\u{0} M\u{0}").is_empty());
}

#[test]
fn branch_parse_trims_whitespace() {
    assert_eq!(parse_branch("dev\n"), "dev");
    assert_eq!(parse_branch("HEAD\n"), "HEAD");
    assert_eq!(parse_branch("   "), "");
}

/* ---------------------------- 相对路径闸 ---------------------------- */

#[test]
fn relative_path_gate_rejects_absolute_and_parent_segments() {
    assert!(relative_path_problem("").is_some());
    assert!(relative_path_problem("   ").is_some());
    assert!(relative_path_problem(r"C:\proj\a.ERB").is_some());
    assert!(relative_path_problem("/etc/passwd").is_some());
    assert!(relative_path_problem("../outside.ERB").is_some());
    assert!(relative_path_problem("a/../../b").is_some());
    // 正常相对路径放行（含中段点号、空格、Unicode）
    assert!(relative_path_problem("src/口上 1/a.ERB").is_none());
    assert!(relative_path_problem("./a.kojo").is_none());
}

#[test]
fn diff_budget_is_stated_in_kb() {
    // 截断文案里的数字与常量同源（写死 256 的地方只有一处）
    assert_eq!(GIT_DIFF_LIMIT / 1024, 256);
}
