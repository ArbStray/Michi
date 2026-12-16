# 原地运行 shell 代码块

更新：2026-12-11 · 阶段：已合入

实现位置：分支 `feat/inplace-run`：契约 `1bd826d18`，backend `8e8a3234e`、`282c48fb2`，前端 `a1b80aacf`、`768a4da23`；`--ff-only` 合入本地 `dev`（`52028c513`），未 push。设计 mock：`mocks/inplace-run/`（Tunnel `inplace-run`）。owner 决定：`docs/design/ux-guidelines.md` §4「2026-12-11 owner 看完原地运行」。

## 目标与当前结论

回答里的 bash / sh / zsh / shell / console 代码块，点复制旁边的 ▷ 就在这个 workspace 的 Backend 上跑，输出接在代码块下面。只有人能触发，输出不进模型、不写 data.db。

## 状态

| 能力 | 实现 | 验证及环境 | 证据 |
|---|---|---|---|
| 契约：run id、开始请求、列表、流事件（reset / data / end / closed） | 已实现 | 单元测试 | `shared/src/commandRuns.ts`、`shared/test/commandRuns.test.ts` |
| Backend：`CommandRunHost`（child_process，`$SHELL -lc`，stdin 关，进程组停止，seq 补回，内存保留 24 小时、最多 64 条）和 `/api/command-runs` 路由，与 Terminal 共用一道门，流走 WS 复用 | 已实现 | 单元与路由测试，含真 `/bin/sh` 退出码和进程组停止 | `backend/test/commandRunHost.test.ts`、`commandRunRoutes.test.ts`、`streamTransport.test.ts` |
| 前端：▷ / ■ 在复制旁边、输出面板、看不全先确认、手机开关的锁、引用到输入框、在 Terminal 打开（bracketed paste，不回车） | 已实现 | 组件与单元测试；Playwright 桌面和手机视口（mock 后端） | `frontend/src/components/CodeBlockRun.test.tsx`、`MessageBlock.commandRun.test.tsx`、`e2e/specs/inplace-command-run.spec.ts` |

## 剩余工作与完成条件

- [x] Backend 与前端合入本分支，定向测试通过（2026-12-11）。
- [ ] 真 backend + 浏览器端到端：跑、停、重跑、断线补回、手机关着被拒。目前前端只对 mock 后端验证过，backend 只在测试里起过真进程。
- [ ] 真 iPhone 上看锁和触控尺寸。
- [x] 合入本地 `dev`（2026-12-11，`52028c513`）。
- [ ] `docs/features/README.md` 补上本功能的索引行：主 checkout 里另一个会话对它的改动提交后再加。

已知取舍：`-lc` 只读登录配置（`.zprofile`），`.zshrc` 里的 alias 和 PATH 可能找不到；没有 PTY，命令看不到 tty，多数工具不输出颜色。

下一步：在装好的 Michi 里对一个真实回答点 ▷，走一遍上面的端到端。
