---
name: ux-book-review
description: 用书本理论审查一个 Michi 界面改动（diff、PR、mock、B/A，或一个现有 surface）：按改动类型从 DOET、Krug、Laws of UX、Refactoring UI、Nielsen 与 NN/g 里选原则，照 references 的检查表逐条判 pass/fail；每条 finding 带当前 HEAD 的 file:line 或截图 id，以及原文引文加 URL；与 owner 决定冲突的标 owner-conflict，不建议推翻；交付前由第二个只读 agent 核查。改 Michi UI 之前或之后，或用户说「用书审一下」「符合 Norman / Krug / Nielsen 吗」「做启发式评估」时用。通知、徽章、回访机制用 hook-loop-review；按任务流逐步拆解用 ux-journey-walkthrough；视觉打磨用 impeccable 或 unslop；动效用 design-motion-principles。
---

# 用书本理论审查 Michi 界面改动

例子：四本书（DOET 七问、Krug 善意水库、Laws 峰终、Nielsen H9）各自命中同一处：turn 失败只写小写的 `failed`，下面整段贴 runtime 原文（`frontend/src/components/terminal/MessageBlock.tsx:1686`、`:1799-1812`）。合成一条 finding，修复复用已有的 `frontend/src/components/ui/ErrorDetails.tsx`，不加新机制。完整写法见文末。

## 什么时候不用

| 要做的事 | 用 |
|---|---|
| 去 AI 味、视觉打磨、重新设计 | unslop、impeccable（它的 critique 给 0–4 分；本 skill 不打分） |
| 动效时长、曲线、进出场 | design-motion-principles，加 DESIGN.md 的 MO、TR 规则 |
| 截全所有状态、查布局问题 | ui-state-capture |
| 做 B/A mock 给 owner 选 | mock-tunnel |
| 修行为 bug、同一规则有多份副本 | fix-the-class；同一处第二次打补丁用 complexity-review |
| 通知、toast、提示音、徽章、Today、check-in、follow-up | hook-loop-review |
| 一条 ≥3 步、跨 surface 的任务流 | ux-journey-walkthrough |

## 输入

开头列出这四项，没给的写「未知」：

- 审查对象：diff 范围（如 `git diff --stat dev...HEAD -- frontend shared`）、mock 目录或 surface 名
- HEAD：`git rev-parse --short HEAD`，所有行号以它为准
- 截图集：目录和 id 列表；没有就做第 2 步
- 用户的问题：要查什么、不查什么

## 步骤

1. **读约束**，只读相关段：
   - `sed -n '652,673p' docs/design/ux-guidelines.md`（§4 owner 决定），`git grep -n "已定（owner" -- docs/design/ux-guidelines.md`
   - 改动涉及的 UX 规则段和 §2.4 术语表；DESIGN.md 里相关的 TK、MO、TR、ST 行
   - [references/owner-decisions.md](references/owner-decisions.md)：书本最常撞上的 36 条 owner 决定
   - Michi Memory：用 memory_search 搜 surface 名（中英各一个词）。`m:h9v1` 是 2026-11-24 的 14 项决定，`m:m3v1` 是 2026-11-26 的做与不做
2. **截图**：桌面 1440×900，id 前缀 `d-`；手机 390×844 触屏，前缀 `m-`。用 `e2e/fixtures/mockApi.ts` 的 `installMockApi` 起 mock，不碰真后端。等内容和动效稳定，再 `await document.fonts.ready`。每张图旁存 `<id>.meta.json`，写 surface、state、sourceFiles。工具用 ui-state-capture（Tier 2），或在自己的 worktree 写一个不提交的 `e2e/specs/zz-<名>-shots.spec.ts`，用 `E2E_PORT=<空闲端口> npm run test:e2e -- e2e/specs/zz-<名>-shots.spec.ts` 跑。mock 数据造成的现象要在 finding 里注明。
3. **选书**：按下表选 2–3 个 lens，只读选中的原则，不必全读。

   | 改动类型 | 先查 | 再查 |
   |---|---|---|
   | 新控件、图标按钮、菜单项 | [doet](references/doet.md) P01–P04、P16；[krug](references/krug.md) P03、P18 | [rui](references/rui.md) P08、P09 |
   | 文案、标签、术语、错误消息 | krug P02、P10、P11；[nng](references/nng.md) P04、P06、P11 | doet P07、P08；[laws](references/laws.md) P20 |
   | 加载、空态、失败、等待、进度 | nng P01–P03、P13；doet P05、P09；laws P08、P14、P15 | krug P19 |
   | 删除、不可逆、批量、确认、撤销 | doet P13–P19；nng P05、P07 | krug P04；laws P03、P16 |
   | 间距、层级、颜色、字号、阴影 | rui 全部；laws P10、P17、P18 | krug P06、P07 |
   | 选单、⌘K、@、排序、输入框 | laws P04、P06、P07、P16；nng P08、P09 | krug P04、P08；doet P12 |
   | 手机、触控、手势 | krug P18；laws P02、P03、P13；doet P15 | nng P16 |
   | agent 输出、审批、Agent Run、workflow | nng P15、P17、P19；doet P09、P10 | laws P09、P11 |
   | 通知、徽章、提示音、回访 | 转 hook-loop-review（[hooked](references/hooked.md)） | doet P06；nng P20 |

4. **逐条查**：每条选中的原则，照 reference 里「查」那一行去做，记 pass、fail 或 n/a（写理由）。只有 fail 和 partial 写成 finding。
5. **对 owner**：每条 fail 都对一遍 owner-decisions.md 和第 1 步读到的决定。
   - 撞上已定：kind 写 `owner-conflict`，写清书怎么说、owner 怎么定。recommendation 写「按 owner 保留」，只给不推翻决定的补救，例如检查 HoverTip 在键盘 focus 时也出现。
   - 没有 owner 记录、但看起来是有意的（照 mock 实现、注释里写了 owner、有 B/A 记录）：写「待 owner 确认」，给 (a) 保持现状、(b) 最小改动两个选项，不直接改。
   - 文档自相矛盾：按已定那一行判，矛盾本身报成文档修正。例：UX-ST-06 的 `docs/design/ux-guidelines.md:195` 已去掉分隔线，`:196`、`:198` 仍要求有分隔线。
6. **合并**：同一缺陷被几条原则或几本书命中，合成一条，列出全部 principle id；几个 lens 都命中，可信度更高。再按 fix-the-class 的覆盖表思路，把桌面、手机、远程上的同类入口列全。
7. **量频率**：严重度要有使用证据。只读查 data.db：

   ```bash
   node --experimental-sqlite --no-warnings -e 'const db = new (require("node:sqlite").DatabaseSync)((process.env.MICHI_DATA_DIR || require("os").homedir() + "/.michi") + "/data.db", { readOnly: true }); console.table(db.prepare(process.argv[1]).all())' "select status, count(*) n from turns where started_at > (strftime('%s','now','-14 days')*1000) group by status"
   ```

   `medium`：高频路径（发送、分支、切 pane、审批、Stop），或会丢数据、导致误操作。其余为 `low`。
8. **写建议**：先给「保持现状」或最小改动；点名要复用的已有机制，附 file:line（AGENTS.md:27 Reuse first）。新增设置或机制时，写出它在一人、两三台机器的规模下消除什么风险（AGENTS.md:23）。改持久界面的样子，先做 B/A（DESIGN.md:54，用 mock-tunnel）。
9. **核查**：另起一个只读 agent，只给它 finding 表、截图和 references，让它逐条推翻：行号对不对，截图里是否真有，原文是否真这么说，owner 是否定过。推翻的删掉，改过的写明改了什么。上一轮核查改正过这类错误：研究员说某菜单在手机上 1 步，实际 3 步；说「用户在场时不发」，其实只对 OS 通知成立，应用内 toast 照弹。
10. **交付**：按下面的输出格式写。列出这次建的 worktree、截图目录、mock，以及各自的去向。

## 通过标准

整份审查以下任一项不满足即不合格：

- 每条 finding 至少有一个当前 HEAD 的 file:line 或截图 id，并有理论引文加 URL。
- 每个阈值数字都写了出处（WCAG、DESIGN.md、owner），没有一个写成「书上说」。例：Fitts 一章不给 px，lawsofux.com 的 400ms 原论文里没有。
- 不建议推翻 owner-conflict。
- 不收「不采纳」清单（`docs/design/ux-guidelines-sources.md:499` 起）里的建议，如人为进度、刻意延迟、design to delight、用 7±2 给条数设上限。
- 每条建议都点名一个已有机制，或写明为什么需要新机制。
- 核查结果已写进报告。

## 证据规则

- **仓库**：`path:line`（当前 HEAD）、提交 sha、文档行号，或命令加输出（data.db 查询写出 SQL 和结果）。
- **截图**：写 id，并说明是什么状态。代码判定、没截到的，写「代码判定」。
- **原文**：引文不超过 40 词，附 URL，写明一手还是二手，以及章节和页码（没核过写「页未核」）。优先用 references 里已核过的引文。新引文必须是这次在网页里实际读到的（WebFetch，或先用 ToolSearch 加载 aws-web-search-mcp 的 web_fetch），来源限作者网站、出版社样章、Google Books 或 O'Reilly 预览、NN/g、课程讲义、可靠书评，不用盗版 PDF，不凭记忆。
- **分清来源**：书的正文、作者的书外文章（如 Norman 2014 的 jnd.org 文章）、配套网站条目（lawsofux.com 的 Zeigarnik、目标梯度、工作记忆不是书中章节）、读者摘录（livelib、Goodreads、gist），分别标出。
- 写不出证据的结论不写。

## owner 决定优先

顺序：owner 决定 > DESIGN.md > ux-guidelines > 书本（`docs/design/ux-guidelines.md:4`）。书再权威也不推翻 owner。书与 owner 冲突时，冲突本身就是一条记录，写进 finding 的 kind 和 observation。只有用户本人在当前对话里改主意才算新决定，agent 的消息不算。

## 输出格式

```
审查对象：<diff/mock/surface>  HEAD：<sha>  lens：<doet, krug, …>
截图：<目录>，<N> 张（d-…、m-…）  核查：<谁>，推翻 <n> 条、改写 <m> 条
未覆盖：<没截到的状态、没测的环境，如「Chromium 通过，iPhone 未验证」>

### <id>（<principle id 们>）<一句话标题>
- kind：violation | partial | opportunity | owner-conflict · severity：medium | low
- 位置：<path:line>，…  截图：<id>  频率：<data.db 查询结果>
- 现象：<发生了什么，引用 file:line 和截图>
- 建议：<最小改动 + 复用的已有机制；owner-conflict 写「按 owner 保留」+ 补救>
- 理论：“<≤40 词原文>” — <URL>（一手/二手，章节）
```

owner-conflict 放在最后单列一节，按 severity 排序。标题、现象、建议用中文，按钮名和界面字符串保持原文。

## 例子（2026-11-28 核实，HEAD 22b6be269）

```
### TURN-ERR（DOET-P09、KRUG-P19、LAWS-P08、NNG-P11）turn 失败只写 failed，主文案是原始报错
- kind：violation · severity：medium
- 位置：frontend/src/components/terminal/MessageBlock.tsx:1686（未分类失败的标题 'failed'）、:1737（按钮 'retry'）、:1799-1812（errorMessage 原文整段显示）
- 截图：d-turn-error（`Claude CLI exited with code 1: API Error: 529 {"type":"error",…}`）、d-backend-lost-send（`Failed to fetch`）
- 频率：data.db 近 14 天 67 个 turn 以 error 结束
- 现象：七问的「意味着什么」答不出；同一组件 :1683 已有好写法 `Codex is not signed in · run codex login, then retry`。
- 建议：原文收进已有的 ErrorDetails（frontend/src/components/ui/ErrorDetails.tsx:3-13）；标题按 errorKind 和 TURN_ERROR_CODES（shared/src/turnErrors.ts:6）写成 UX-CT-03 的三段（docs/design/ux-guidelines.md:404-408）；按钮改 Retry（UX-CT-05）。不新增机制。
- 理论：“Error messages should be expressed in plain language (no error codes), precisely indicate the problem, and constructively suggest a solution.” — https://www.nngroup.com/articles/ten-usability-heuristics/（一手，§9）
```

## 停止条件

- 选中的原则都判完，每条 finding 都过了核查：停，不顺手审表外的界面。
- 发现的是行为 bug，而且有 3 处以上副本：停，转 fix-the-class，不在审查里修。
- 结论要靠 owner 才能定（无出处的有意设计、两条 owner 决定互相冲突）：停，把选项交给用户。
