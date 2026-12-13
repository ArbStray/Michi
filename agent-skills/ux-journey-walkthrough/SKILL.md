---
name: ux-journey-walkthrough
description: 按一条 Michi 任务流逐步截图拆解，做法学 Growth.Design 案例和 NN/g 旅程图。任务流指 3 步以上、跨 surface 的流程，如开新研究到分支、审批一次权限、委派 Agent Run 后回来审结果、手机上处理 Today。每一步记动作、起作用的原理、摩擦（多出的操作、等待秒数、要记住的东西）、情绪（有出处的 owner 原话，否则标「假设」）和机会，再标出最低点和结尾。新 surface 合入 dev 前要走一遍，或用户说「走一遍 X 流程」「画旅程图」「像 Growth.Design 那样拆」「这条路哪里卡」时用。单个改动逐条对原则用 ux-book-review；通知、徽章这类回访机制用 hook-loop-review。
---

# 任务流逐步拆解

例子：派出一个 Agent Run 后去看它，三步里两步有摩擦。Run 行能点却没有工具行那样的 ›（`frontend/src/components/terminal/subagents/SubagentRoster.tsx:193-210`，对比 `frontend/src/components/terminal/AgentLineBlocks.tsx:398`）；点开后，行里写 working、completed，抽屉里写 Running、Done（`frontend/src/components/terminal/subagents/subagentPresentation.ts:32-39`，`frontend/src/components/terminal/backgroundWork/runNesting.ts:122-125`）。名字不一致这类问题，单看一张静态图看不出来，按任务点一遍才看得到。完整写法见文末。

## 只借格式，不借目标

Growth.Design 的案例追求转化、留存和营收，Michi 不追这些。这里只借它的格式：逐步截屏，每一步标出起作用的原理，写下第一人称的反应。不设计首次用户、aha moment 或 onboarding（`docs/design/ux-guidelines.md:26`）。

## 输入

开头列出，没给的写「未知」：

- 旅程：一个 actor（owner）、一个场景、起点和终点。优先从 `docs/design/ux-guidelines.md` §2.2 的核心任务流表里选。
- HEAD：`git rev-parse --short HEAD`
- 环境：mock 还是真后端，桌面、手机还是两者都要
- 已知的 owner 原话：用 memory_search 搜这条流程的关键词，记下 m: 和 c: ref

## 步骤

1. **写任务原文**：像 RSME 测试脚本那样写一句任务，不提示怎么做（例如「你派了一个 agent 去跑迁移测试，去看看它跑完没有，结果怎样」）。owner 亲自走时，按 KRUG-P17 只用中性话。agent 能准备脚本、整理问题，但不能代替参与者。
2. **截图**：每一步截桌面 1440×900（id 前缀 `d-`）和手机 390×844 触屏（前缀 `m-`）。等内容和动效稳定，再 `await document.fonts.ready`；测闪烁、流式、长按时保留原来的观察窗口和帧节奏。用 `e2e/fixtures/mockApi.ts` 的 `installMockApi` 起 mock，截图做法同 ux-book-review 第 2 步。截不到的状态写「代码判定」，并附 file:line。
3. **四栏**：每步填 原理 / 摩擦 / 情绪 / 机会。
   - 原理：写 ID，优先用这几条：每步七问（DOET-P09）、第一个像样的选项对不对（KRUG-P04）、落点名字与点击处一致（KRUG-P13）、峰终（LAWS-P08）、劳动感知（NNG-P19）。每条的「查」见 `agent-skills/ux-book-review/references/` 下的书目文件。
   - 摩擦：写可测的量：多出的操作数（KLM 算子）、等待秒数、要记住的信息条数、同一请求在几处出现，并和上一版比。
   - 情绪：-2 到 +2。只有 owner 原话（带 ref）或行为证据（如 data.db 里的取消次数）才算有出处，其余写「假设」。结论只建立在摩擦栏上，不按情绪分排序。
   - 机会：一句话，加规则 ID 和要复用的已有机制。
4. **画进 agent 的步骤**：agent 代办的步骤也写进人的旅程，标出 agent 在做什么、碰到什么、什么时候需要人批准或介入（NNG-P18）。
5. **标最低点和结尾**：按峰终规则，设计精力先给情绪最低、摩擦最大的那一步和最后一步。
6. **转 finding**：每个摩擦点要么按 ux-book-review 的格式写成 finding，要么写「不改（理由）」。撞上 owner 决定的标 owner-conflict（见 `agent-skills/ux-book-review/references/owner-decisions.md`），不建议推翻。
7. **核查**：另起一个只读 agent，只给它旅程表和截图，逐步推翻：截图里真有这个摩擦吗，行号对不对，情绪的出处是否真是 owner 说的。

## 通过标准

以下任一项不满足即不合格：

- 每一步都有截图 id 或「代码判定 + file:line」，四栏都填了，并有原理 ID。
- 情绪栏没有出处的全部标「假设」，结论不靠它。
- 每个摩擦点都有一条 finding 或「不改（理由）」。
- 标出了最低点和结尾两步。
- 没有转化、留存、激活之类的目标或指标。
- 新 surface 的走查发生在合入 dev 之前（KRUG-P16）。

## 证据规则

与 ux-book-review 相同：仓库证据写当前 HEAD 的 file:line 或命令加输出；截图写 id 和状态；原理引文不超过 40 词，附 URL，写明一手还是二手，优先用 references 里已核过的引文。mock 数据造成的现象要注明。

## 与 owner 决定冲突时

旅程里最常撞上的 owner 决定：新开 pane（owner-decisions #18）、图标不带字（#1）、Undo toast 6 秒（#7）、手机 Today 手势（#19）、Agent Run 不要用户点 Apply（#30）。撞上就在机会栏写「按 owner 保留」，只给不推翻的补救。owner 原话可以反过来当情绪的出处，例如 c:2zm「我作为用户其实不想进行任何指令的Approve」。

## 输出格式

```
### J<n> <旅程名>（actor：owner；<起点> → <终点>；HEAD <sha>；<mock/真后端>）
任务原文：<一句>

| # | 动作 | 截图 | 原理 | 摩擦 | 情绪 | 机会 |
|---|---|---|---|---|---|---|

最低点：第 <n> 步，<为什么>    结尾：第 <n> 步，<结尾那一帧给了什么>
finding：<id 列表，格式见 ux-book-review>    不改：<步骤和理由>
未覆盖：<没截到的步骤、没测的环境>
```

## 例子（2026-11-28 核实，HEAD 22b6be269）

```
### J1 派出 Agent Run 后查看它（actor：owner；回复里出现 Run 行 → 在抽屉里 Stop；mock）
任务原文：你让 agent 派了一个 Run 去跑迁移测试，去看看它跑得怎样，不想要就停掉。

| # | 动作 | 截图 | 原理 | 摩擦 | 情绪 | 机会 |
|---|---|---|---|---|---|---|
| 1 | 读回复里的 Run 行「Exec … working」 | d-workspace-panes | KRUG-P03 | 行末没有 ›，同族的工具行有（AgentLineBlocks.tsx:398），看不出能点 | 0（假设） | Run 行末尾加同一个 chevron，复用 agent-line__chev（KRUG-F13） |
| 2 | 点 Run 行，Background work 抽屉打开 | d-agent-run-drawer | KRUG-P13 | 同一个 Run 两套状态词：working/completed 对 Running/Done，组名换成 Subagents | -1（假设） | 两张表合成一张，复用 RUN_STATUS_WORD（KRUG-F01） |
| 3 | 在抽屉里 Stop | d-agent-run-drawer | KRUG-P04 | 无：抽屉里一步就能 Stop | +1（假设） | 不改 |

最低点：第 2 步，落点的名字和点进来时的字不一致。结尾：第 3 步，Stop 一步完成。
finding：KRUG-F13、KRUG-F01。不改：第 3 步。
未覆盖：手机上 Run 行的点按，没有截图。
```

## 停止条件

- 旅程的每一步都填完、核查完：停，不扩到相邻的流程。
- 摩擦来自行为 bug，且有多份副本：转 fix-the-class。
- 结论要靠 owner 才能定，例如两条 owner 决定互相冲突：停，把选项交给用户。
