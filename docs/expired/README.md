# docs/expired/ —— 已报废文档（只读）

本目录存放**已从顶层移除、不再作为当前规范 / 手册 / 数字真源**的文档。

与 `docs/archive/` 的区别：

- `docs/archive/`：冻结历史，但**仍被活文档或活代码引用**（如 `IMPLEMENTATION-LOG.md` 全量、`PERF-REVIEW`）。
- `docs/expired/`：已被后续真源取代，或只剩历史指针；保留供追溯，**不追加新状态**。

| 文件 | 来源 | 报废原因 | 新真源 |
|---|---|---|---|
| `SYNTAX-SUGAR-SURFACE-SPEC.md` | `docs/` 顶层 | 2026-12-05 kojo1（`.kojo1` 封存语法糖语言）整体删除：本规范描述的语法面在工具里已不存在（转译器 / 四个糖插件 / 预览 / 迁移器一并退场） | 现行写法见 `docs/USER-GUIDE.md` 与 `packages/plugins/eratw-adapter/src/tutorial-content-kojo2.ts` |
| `SUGAR-INTIMATE-EXPANSION-PROPOSAL.md` | `docs/` 顶层 | E15 设计提案已被 `SYNTAX-SUGAR-SURFACE-SPEC.md` v1.8 与 `kojo-sugar` 判据吸收；原 §3.0 的四条“现状糖”判断已被真转译校准推翻 | `SYNTAX-SUGAR-SURFACE-SPEC.md` + `packages/plugins/kojo-sugar/tests/*` |
| `IMPLEMENTATION-LOG.md` | `docs/` 顶层 | 2026-10-13 起全量内容已迁 `docs/archive/IMPLEMENTATION-LOG.md`，顶层只剩重定向 stub | `docs/archive/IMPLEMENTATION-LOG.md`；新回执只写 git 提交信息 |
| `BOARD-DELIVERED-2026-11-29.md` | 本次新增 | 从 `docs/BOARD.md` 删除的已交付 / 已裁决行删行前快照；不在办 | git 提交信息 |

新批次回执仍按 `docs/BOARD.md` 协议写进提交信息；不要把本目录当成新的在办或数字真源。
