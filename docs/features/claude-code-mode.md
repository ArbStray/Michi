# Claude Code Mode

更新：2026-12-06 · 阶段：已合入

实现位置：分支 `feat/claude-code-mode`；runtime `12d55d172`（前置重构 `e0e6d483d`），设置 `8ed4ecca6`，脚本显示 `e56b1bc09`。

## 目标与当前结论

让 Claude chat 用上 Claude Code 的实验性 Code Mode（CLI 2.1.333+）：模型写一段 JavaScript（`REPL` 工具），一步发出多次工具调用。Michi 用 Settings › Experimental 的开关打开，只作用于新的 Claude chat；chat 保持它开始时的模式。模型写的脚本在工具行里显示。

## 状态

| 能力 | 实现 | 验证及环境 | 证据 |
|---|---|---|---|
| 开关：Settings › Experimental › Claude Code Mode，本机设置（`claudeCodeMode`，只有 Michi 应用能改）；改动后 warm pool 立即换成新模式的进程 | 已实现 | 单元 + 隔离实例 | `ExperimentalPane.test.tsx`、[验证记录](../validation/2026-12-06-claude-code-mode.md) |
| 开启方式：flag settings 的 `env` 块（`CLAUDE_CODE_EXPERIMENTAL_CODE_MODE`），CLI 不读进程环境；Michi 每次 spawn 显式写 `1` 或 `0`，并从子进程环境里去掉同名变量 | 已实现 | 单元 + 真实 CLI 探针 + 隔离实例（进程 argv） | `claudeSdkTransport.test.ts` |
| 恢复：resume 和 fork 时读源 transcript 的 `repl-mode` 记录，按源会话的模式启动（CLI 拒绝不开 Code Mode 去恢复 Code Mode 会话）；非 Code Mode 会话在开关打开后仍按原模式恢复 | 已实现 | 单元 + 隔离实例（关开关后恢复、开开关后恢复、重启后端） | `claudeCodeMode.test.ts` |
| 历史 fork（Branch from here）：子 transcript 带上源会话最后的 `repl-mode` 和 `api-request-route` 记录（Bedrock 上缺后者 CLI 会拒绝） | 已实现 | 单元（真实 SDK fork）+ 隔离实例 | 同上 |
| 查看脚本：每段脚本一行 `Ran a script`，排在它发出的调用之前；脚本从 transcript 读出（SDK 流里没有 REPL 调用，只有 `toolu_cc_` 的子调用），在下一次模型请求或本轮结束时补上；展开显示代码，可复制 | 已实现 | 单元 + 隔离实例 | `claudeCodeMode.test.ts`、`toolCallGrouping.test.ts` |
| 只给普通 chat：Agent Run、assistant、custom agent、维护记录不读开关，只按 transcript 记录的模式恢复 | 已实现 | 单元 | `claudeCodeMode.test.ts` |

## 剩余工作与完成条件

- [ ] 模型门槛：只有 Opus 5.5、Sonnet 5.5、Haiku 5.5 会真正进入 Code Mode。其他模型（Fable、Sonnet 5 等）CLI 不报错，照常运行；Michi 不提示。
- [ ] 脚本行不显示脚本自己的输出（`<repl-output>`），只显示它发出的各个调用的输出。
- [ ] 已有 chat 不能切换模式；要用 Code Mode 就开一个新 chat。
- [ ] auto mode 下 CLI 的分类器会审查脚本；Michi 的 Ask 审批仍按每个子调用逐个弹出。

## 调查与验证

- 2026-12-06 验证：[validation/2026-12-06-claude-code-mode.md](../validation/2026-12-06-claude-code-mode.md)（CLI 2.1.337、SDK 0.3.306、Bedrock；探针、自动化、隔离实例端到端）。
- 已知与本功能无关的失败：`backend/test/mcpCatalogParity.test.ts`（`external_list_tools missing in real MCP listTools`）在未修改的 dev 上同样失败。

下一步：在真实使用中观察脚本行的可读性，以及哪些模型被静默跳过；需要时在 picker 里标出不支持的模型。
