# NNG：Nielsen 10 Usability Heuristics、NN/g 文章、Growth.Design 案例拆解、Google UX 证书的旅程图

## 读过什么（2026-11-28）

- 一手：10 Usability Heuristics（1994，2020 修订措辞，https://www.nngroup.com/articles/ten-usability-heuristics/ ）全文和 H1–H10 各篇专文；Response Times: The 3 Important Limits（《Usability Engineering》第 5 章节选，含 2014 补充）；Designing for Long Waits and Interruptions；Empty States in Complex Applications；Progressive Disclosure；Error-Message Guidelines；AI Chatbots Discourage Error Checking；Prompt Controls in GenAI Chatbots；Designing AI Agents（Qwen Agent，2026）；Initial Impressions of ChatGPT’s Agent；Journey Mapping 101（2026-11-13 版）。《Usability Engineering》只读到 NN/g 书页目录和 O'Reilly 第 5 章开头几行。Growth.Design 的原理清单、llms.txt 案例目录、Labor Perception Bias 和 LinkedIn Retention Triggers 两个案例的全部 slide。
- 二手：Google UX 证书的旅程图模板（学员作品集 PDF）；Coursera 的旅程图文章（只经摘要工具读取，未引用原文）。
- 局限：NN/g 的研究对象多是非专家，Michi 只有一位专家用户，「配文字标签」「空状态里的学习提示」这类为新手写的建议要降级。Growth.Design 的目标是转化、留存、营收，只借它的格式（逐步截屏、每步标原理、第一人称反应），不借增长目标。
- 不采纳：错误信息里用新奇内容缓和灾难性故障（与 UX-CT-06 冲突）；长等待后的完成提示用模态、每次附耗时（与 UX-AT-01、UX-ST-04、owner 去掉「Since you left」冲突）；为了「让人安心」人为放慢（Labor Perception 案例的另一半）；对话式 yes/no 请求通知权限（与 UX-CT-02、ST-35 冲突）。

格式同 [doet.md](doet.md)。`#n` 指 [owner-decisions.md](owner-decisions.md) 的行。P18–P20 是 ux-journey-walkthrough 和 hook-loop-review 的方法依据。

## 原则

### NNG-P01 H1 系统状态可见：只报前台相关状态
> "The design should always keep users informed about what is going on, through appropriate feedback within a reasonable amount of time."

来源：https://www.nngroup.com/articles/ten-usability-heuristics/ §1（一手）；细则 https://www.nngroup.com/articles/visibility-system-status/
- 查：① 界面字符串（含 aria-label、toast）里没有 WebSocket、hydration、heartbeat、session；② 后台事件让一项从列表消失或移走时，原处或同组留下痕迹并写明是谁动的（Today 的「Moved by <名字>」折叠组算 pass，静默消失算 fail）；③ 每次点击 0.1 秒内有按下态或乐观更新。
- 注意：同文「Many backstage components ... are of little interest to users」支持正常零 UI；但也要求「When an external event or the passage of time caused a change in the state of the system, explain it in brief but understandable terms」。
- Michi：owner-conflict #4（记忆整理不可见），只查 Settings › Memory 能查能删。#5 与本条一致。
- 规则：UX-ST-01、UX-AT-04、UX-AG-09、UX-RV-04

### NNG-P02 响应时间三档：0.1 / 1 / 10 秒
> "Anything slower than 10 seconds needs a percent-done indicator as well as a clearly signposted way for the user to interrupt the operation."

来源：https://www.nngroup.com/articles/response-times-3-important-limits/ （一手，2014 补充一节）。
- 查：e2e 里用 performance 时间戳量：① 直接操作 ≤100ms（⌘K 输入到高亮、折叠块 Enter 到首帧、@ 候选移动高亮）；② 导航 ≤1s，Michi 自定 400ms（UX-ST-02）；③ 超过 1 秒有忙碌指示（spinner 延迟出现，见 `frontend/src/components/terminal/AgentLineBlocks.tsx` 的 spinner 延迟常量）；④ 超过 10 秒的 turn、Run、workflow，任一截图都有 Stop 且在原位；⑤ 离开超过 10 秒再回来，落在首条未读（UX-ST-06）。
- 注意：2–10 秒的操作不要上完整进度条（display inertia）。agent turn 的工作量事先未知，原文允许报已完成的绝对工作量。
- Michi：#16、#8。
- 规则：UX-ST-02、UX-AG-07、UX-ST-06、UX-IN-01；ST-14

### NNG-P03 长等待：步骤清单、后台运行、结束时交代结果
> "When reasonably accurate percent-done or time-remaining estimates cannot be provided, indicate relative progress by providing a list of completed and remaining steps."

来源：https://www.nngroup.com/articles/designing-for-waits-and-interruptions/ §1、§2、§5（一手）。
- 查：超过 10 秒的 turn、Agent Run、workflow，每 5 秒截一张：① 每帧读得出当前步骤名（purpose 或 Step N/M），没有只剩循环动画的帧；② 计划清单显示已完成和剩余（UX-AG-05）；③ 用户能切到别的 pane 继续；④ 结束回执写出对象和度量，失败或跳过的步骤逐条列出。Step N/M 在 Claude、Codex 上是否出现要实测（`frontend/src/components/terminal/StreamActivityIndicator.tsx` 的注释说只来自 Kiro 的计划）。
- 注意：原文也提醒「do not overburden users with overly detailed information about system actions」。
- Michi：只采纳步骤清单、当前步骤、后台运行和结果回执，见上面的不采纳。
- 规则：UX-ST-02、UX-ST-03、UX-ST-05、UX-AG-05、UX-AG-06、UX-ST-08

### NNG-P04 H2 说用户的语言，信息按任务顺序出现
> "The design should speak the users' language. Use words, phrases, and concepts familiar to the user, rather than internal jargon."

来源：https://www.nngroup.com/articles/ten-usability-heuristics/ §2（一手）；https://www.nngroup.com/articles/match-system-real-world/
- 查：① 界面字符串里没有 node、hydration、turn_active、session binding、project（§2.4 的检查）；② 开发者通用词（git、diff、MCP、worktree）照用；③ 后果写在相关那一步之前（Discard 会做什么，在 Discard 按钮之前可读）。
- 注意：对开发者 owner，worktree、diff 就是他的语言，不必替换。
- Michi：owner-conflict #11（不做锚定）；#35 分清存储值。
- 规则：§2.4、UX-CT-04、UX-CT-05、UX-A11Y-06

### NNG-P05 H3 紧急出口与可发现的 Undo
> "Unfortunately, the message only appears for a few seconds. Users would need to know they want to undo and act quickly in order to make use of this feature."

来源：https://www.nngroup.com/articles/user-control-and-freedom/ Ensure Undo Is Discoverable（一手）。
- 查：每个改变状态的动作（移到 Trash、归档、移动、关 pane、Today 的 Done 和 Tomorrow）：① toast 带 Undo；② toast 过期后 ⌘Z 仍能撤销，或两步内到 Trash 恢复；③ 手机两步内可达。每个运行中的过程（turn、Run、workflow、多模型、spawn_branches）：Stop 一次点击可达，且在过程显示的地方（卡片上就有，不必先开抽屉）。
- 注意：原文还建议「use Back instead of < and Close instead of X」。
- Michi：owner-conflict #7（6 秒）、#1（不带字）。
- 规则：UX-RV-01、UX-RV-03、UX-AG-07、UX-AG-09、UX-PH-04

### NNG-P06 H4 一致性：同一概念同词、同按钮、同位置
> "Users should not have to wonder whether different words, situations, or actions mean the same thing. Follow platform and industry conventions."

来源：https://www.nngroup.com/articles/ten-usability-heuristics/ §4（一手）；https://www.nngroup.com/articles/consistency-and-standards/
- 查：① 列出「等你」的所有入口（Today 标题、角落卡、侧栏、pane caption、Agent Run 卡）逐个比对用词，§2.4 定的是 Needs you；② 五个审批入口的按钮文案和顺序来自同一组常量（UX-AG-02）；③ 同类列表用同一套键（UX-IN-07）；④ 同类的两张卡（workflow 卡和多模型卡）在同一位置提供同一个动作（Stop）。
- 注意：常见误用是为了一致把不同概念并成一个词。
- Michi：#35 是 owner 定的例外。
- 规则：§2.4、UX-CT-04、UX-CT-05、UX-AG-02、UX-IN-07、UX-VS-07

### NNG-P07 H5 防错：先防专家的 slip 和高代价错误
> "Thus, ironically, slip-type mistakes often are made by expert users who are very familiar with the process at hand"

来源：https://www.nngroup.com/articles/slips/ （一手）；2020 Tips：「Prioritize your effort: Prevent high-cost errors first, then little frustrations.」
- 查：① 相邻且后果相反的控件（Stop、Steer、Send；Apply、Discard；Allow、Deny）在 390px 上中心距至少一个触控目标，或形态不同；② 不可逆动作有写明动作名的确认（ST-35），例如会删除 worktree 的 Discard；③ 默认焦点不在 Allow（UX-AG-02）；④ 不可逆命令不配快捷键（UX-RV-06）。
- 注意：可撤销的不必确认（ST-Q8）；确认太多，专家会不看就点。
- Michi：owner-conflict #3（YOLO）只管 agent 的动作，不管用户自己点的按钮；#30 与 #31 分清各管哪里。
- 规则：UX-RV-01、UX-RV-02、UX-RV-06、UX-IN-06、UX-AG-02

### NNG-P08 H6 识别而非回忆
> "Minimize the user's memory load by making elements, actions, and options visible. The user should not have to remember information from one part of the interface to another."

来源：https://www.nngroup.com/articles/ten-usability-heuristics/ §6（一手）；https://www.nngroup.com/articles/recognition-and-recall/
- 查：① @ 一打开、不输入就列出本线程最近的 diff、子 agent 结果和 Artifact（UX-IN-03）；② ⌘K 空查询显示最近项；③ Home 的最近内容有明确标题；④ 跨 pane 引用不需要复制粘贴，不记 ID、节点名或路径。任一步要凭记忆打字即 fail。
- 注意：Budiu 的 Volvo 图注说配标签「at least the first few times」有用，对熟练用户要求更低。
- Michi：owner-conflict #1，低频入口以 HoverTip 补。
- 规则：UX-IN-03、UX-IA-05、UX-IA-08、UX-LR-04

### NNG-P09 H7 加速器：可发现，不打扰
> "The classic solution for keyboard-shortcut accelerators is to show them next to the associated commands in a menu or toolbar."

来源：https://www.nngroup.com/articles/flexibility-efficiency-heuristic/ （一手）。
- 查：① 任挑一个有 chord 的命令，菜单行和 ⌘K 行显示同一个键；② 多选列表有批量动作，且与单项动作同名；③「用某模型分支」默认上次所选；④ 用 KLM 估算高频流程，chord 路径的操作数少于菜单路径。
- 注意：原文警告「excessive duplication makes systems harder to learn」，也说多数用户不会自定义。
- Michi：owner-conflict #14、#15，只查菜单和 ⌘K 行。
- 规则：UX-IN-06、UX-LR-02、UX-IN-07、UX-IA-07

### NNG-P10 H8 极简，但不缺必要元素
> "An important corollary to this definition is: a minimalist design contains all necessary elements to support user tasks."

来源：https://www.nngroup.com/articles/aesthetic-minimalist-design/ （一手）。
- 查：① 截图高斯模糊后只剩「等你回答的卡和错误」与「正文和用户消息」两层（UX-VS-01）；② 对每处删掉的说明问「它会改变决定吗」：权限卡不展开就读出命令或路径（UX-AG-02），Apply 和 Discard 的后果在按钮前可读（UX-A11Y-06）；③ 没有只为装饰的元素；④ 同一请求不在同屏出现两份（角落卡加 pane 槽位）。
- 注意：Fessenden：「minimalist visual design ... is often guilty of removing necessary elements」。
- Michi：#23 已定权限卡不适用 purpose-only；其余卡片逐个核对。
- 规则：UX-CT-01、UX-VS-01、UX-VS-04、UX-A11Y-06

### NNG-P11 H9 错误信息：就地、显眼、说人话、给办法
> "Error messages should be expressed in plain language (no error codes), precisely indicate the problem, and constructively suggest a solution."

来源：https://www.nngroup.com/articles/ten-usability-heuristics/ §9（一手）；https://www.nngroup.com/articles/error-message-guidelines/
- 查：每个原位失败截图：① 在出错元素内或紧邻（ST-17）；② 文字、字形、颜色至少占两样；③ 主文案不是服务器原文或错误码（`Failed to fetch`、`API Error: 529 {...}`、`Changes could not be read: <原文>` 都 fail）；④ 有一个动作（Retry、Open settings、Switch model），重试也没用的失败（如 403、鉴权）不只给 Retry；⑤ 失败后草稿和已填的值还在（UX-IN-04）；⑥ `npm run test:copy` 通过。
- 注意：2023 文的「Design errors based on their impact」指按严重度选 toast、横幅还是模态。「Avoid prematurely displaying errors」：还在探索时不报错。
- Michi：UX-CT-06 规定运行时错误不说俏皮话，不采纳 novelty。
- 规则：UX-CT-03、UX-CT-02、UX-CT-06、UX-IN-04、UX-RV-05；ST-16、ST-17

### NNG-P12 H10 帮助放在使用处：pull 优于 push
> "Favor pull over push revelations. Make help content accessible, but don’t force users into it."

来源：https://www.nngroup.com/articles/help-and-documentation/ （一手）。
- 查：① 首次运行到第一个回复之间没有导览、遮罩或多页 onboarding（UX-LR-01）；② 新能力只在第一次用得上时出现在相关入口；③ 问 Michi「怎么做」时，它能用 michi_docs 答出具体步骤；④ 关掉的推送式提示能在别处再找到。
- Michi：#36；⌘K 情境命令已定不做（m:m3v1）。
- 规则：UX-LR-01、UX-LR-04、UX-CT-04、UX-SE-04

### NNG-P13 空状态：说明状态、给一个动作，不误报为空
> "Do not default to totally empty states. This approach creates confusion for users, who may be left wondering if the system is still loading information or if errors have occurred."

来源：https://www.nngroup.com/articles/empty-state-interface-design/ （一手）。
- 查：① 每个集合（Today、侧栏、⌘K、Pages、Scheduled、Trash、Memory、Background work）渲染四态：加载中、已加载为空、过滤无匹配、失败，断言四种不同文字（ST-15）；② 停掉 backend 刷新：不显示「Nothing …」这类空态，显示 not loaded；③ 已加载为空时一句话加一个动作；④ 加载超过约 8 秒仍未完成，显示 Still loading 或原因加 Retry（照 `frontend/src/components/terminal/MessagesLoadingPlaceholder.tsx`），不能一直停在一行静态的 Loading。
- 注意：原文最担心先显示「No records」几秒后又出现内容。
- Michi：只取「一句话加一个动作」，不加说明段（m:5av1）；#36。
- 规则：UX-RV-04、UX-LR-01；ST-14、ST-15

### NNG-P14 渐进披露：首层放常用的，最多两层
> "In practice, designs that go beyond 2 disclosure levels typically have low usability because users often get lost when moving between the levels."

来源：https://www.nngroup.com/articles/progressive-disclosure/ （一手）。
- 查：① 任一路径折叠不超过两层（UX-PD-01）；② 折叠行本身写出里面是什么（purpose、计数、文件数）；③ 首层放什么用使用频率定，有日志时查 data.db 里各展开操作的次数；④ 需要你决定的东西不放进折叠层。
- 注意：「it's rarely a good idea to offer multiple ways to progress to secondary options」。
- Michi：#32（Today 分组默认收起），Needs you 的行不折叠，只有溢出部分折叠。
- 规则：UX-PD-01、UX-PD-02、UX-PD-05、UX-AG-06；TR-18、TR-19

### NNG-P15 生成式 AI 输出要可核查
> "Providing a deep link to the referenced passage or showing it in a preview of the source would greatly reduce the interaction cost of checking the LLM’s assertions."

来源：https://www.nngroup.com/articles/ai-chatbots-discourage-error-checking/ （一手）。
- 查：① 回答里的 file:line 点击后在该行打开；URL 引用可以预览；② 选中回答文字后一次操作就能 Quote 追问；③ Explore further 的追问里，多数技术回答至少有一条指向证据或不确定处（提示词在 `backend/src/agents/preamble.ts`）；④ agent 声称「测试已通过」却没有测试调用时，界面与真跑过测试的回执看起来不同（UX-AG-08）。
- 注意：「XYZ bot can make mistakes」这类固定标签会滚出屏幕，不要加。熟练用户在多数回答正确后也会放弃核查。
- Michi：owner-conflict #9。调追问提示词不涉及 owner 决定，可作为低成本选项。
- 规则：UX-AG-08、UX-IN-03、UX-VS-05、UX-VS-01

### NNG-P16 Prompt 控件：减少打字、暴露能力、设范围
> "with the goal of minimizing manual input, increasing feature discoverability, and allowing users to easily set scope and other constraints for their conversations"

来源：https://www.nngroup.com/articles/prompt-controls-genai/ （一手）。
- 查：① composer 上每个控件（模型、权限、workspace、附件、@、Steer）有可见文字，或用 HoverTip 和 aria-label 说出功能；② 手机上每个纯图标控件能长按或展开读到名字（UX-PH-03）；③ 范围类控件与 Send、Stop 分组；④ 控件名是动作或对象，不是品牌词；⑤ 错误提示出在触发它的控件旁。
- 注意：原文要配标签是因为用户「have not yet formed mental models」，对 owner 降为「有 tooltip 即可」。
- Michi：#1 的边界情形：手机没有悬停，纯图标控件只剩 aria-label，只报告。
- 规则：UX-IN-02、UX-IN-03、UX-CT-01、UX-CT-04、UX-PH-03、UX-A11Y-02

### NNG-P17 Agent 工作可见，决策点给足信息
> "The agent's efficiency in narrowing options meant nothing once decision-critical information was missing."

来源：https://www.nngroup.com/articles/designing-ai-agents/ Lesson 4（一手）；https://www.nngroup.com/articles/impressions-chatgpt-agent/
- 查：① 长任务启动前一次问完（UX-AG-04）；② 运行中 Background work 每行有「对象 · 当前步骤」和 Stop；③ Run 结束后卡上不展开就读得到改了几个文件和 +/− 行数、有无冲突、能否看 diff，远程 backend 上同样能看；④ 权限卡第一行写真实动作，detail 有命令和路径；⑤ 从 Run 结果接手只需一步（Continue as branch）。
- 注意：决策门是「points where an agentic AI requests confirmation from a human before taking significant actions with potential adverse consequences」；人留在环里太多又会「erodes the agent’s value proposition」。
- Michi：owner-conflict #30（不要用户点 Apply）。决策门只适用于 #31 的外发和破坏性写。
- 规则：UX-AG-01、UX-AG-02、UX-AG-04、UX-AG-05、UX-AG-08、UX-AG-09、UX-ST-08

### NNG-P18 旅程走查：逐步截屏，标原理、摩擦、情绪
> "the map may show what the agent does, what obstacles it encounters, and when the person needs to approve a decision and intervene."

来源：https://www.nngroup.com/articles/journey-mapping-101/ AI and Journey Mapping（一手）；格式见 https://growth.design/case-studies/labor-perception-bias 、https://growth.design/case-studies/linkedin-retention-triggers ；Google UX 证书模板的四行 ACTION / TASK LIST / FEELING ADJECTIVE / IMPROVEMENT OPPORTUNITIES（第三方作品集 PDF，https://www.christopherebigwu.com/_files/ugd/0d95f5_322ea81c03c84b63bfcafe74712a1178.pdf ）。
- 查：方法见 `agent-skills/ux-journey-walkthrough/SKILL.md`。合格：每条旅程每一步都有截图 id（或「代码判定」加 file:line）和四栏；没有出处的情绪全部标「假设」；agent 代办的步骤也画进人的旅程。
- 注意：「A journey map is only as reliable as the evidence behind it.」同文提醒对 AI 推断的情绪格外小心。
- Michi：只有一个 actor（owner），情绪栏只能取 owner 的原话（Michi Memory、c: refs）。#36：不做首次用户、aha moment。
- 规则：§2.1、§2.2、§5

### NNG-P19 劳动感知：只在真有进展时动
> "You should use Labor Perception to reassure users, not to manipulate them. A more humane approach would be to only move the needle when the data is updated"

来源：https://growth.design/case-studies/labor-perception-bias Slide 15（一手）。
- 查：① 录一个 turn 或 Run：步骤名、计数、计划勾选只在对应事件到达时变化（对照 SSE 事件时间戳）；② 没有人为延迟：完成态不被 setTimeout 拖慢，loader 不设最短显示时长（ST-14）；③ 瞬间完成但有后果的操作（Apply 14 个文件、批量归档）仍留一行结果，写明对象和数量；④ 运行态 pulse 只动 opacity（MO-13）。
- 注意：同一案例也建议「slowing things down to reassure the user」，不采纳。
- Michi：逐秒计时（#16）计的是真实时间，不算虚假劳动；后台行不 pulse（UX-AT-04）。
- 规则：UX-ST-03、UX-ST-05、UX-MO-01；ST-14

### NNG-P20 打扰的时机：紧跟相关动作，指名具体对象
> "The key is to show your users that you understand that their attention is precious and that you won't abuse it."

来源：https://growth.design/case-studies/linkedin-retention-triggers Slide 7–11（一手）。
- 查：① 桌面通知标题含 thread 名和需要的动作，不出现泛泛的「Tool approval needed」（UX-AT-02）；② 完成通知只在窗口失焦或该 pane 不可见时发；③ 请求系统通知权限在用户刚委派一个长任务后提出并点名该任务；④ Today 条目和角落卡写明对象。细查转 hook-loop-review。
- 注意：案例的目标是留存，只取「时机」和「具体对象」两点。
- 规则：UX-AT-01、UX-AT-02、UX-AT-03、UX-SE-01

## 2026-11-28 已核实的 finding

行号见审查报告；用前在当前 HEAD 重新定位，已修的不再报。四条旅程（J1 看谁在等我、J2 开 chat 到分支、J3 委派 Run 后回来、J4 手机处理 Today）的写法见 ux-journey-walkthrough。

| id | 原则 | 标题 | 类型·严重度 | 位置 | 截图 |
|---|---|---|---|---|---|
| NNG-F01 | P11 | 回合失败只写 failed，下面直接贴原文；Agent Run 同样 | violation·medium | `MessageBlock.tsx` ErrorTail、`agentRuns/AgentRunControls.tsx` | d-turn-error、d-backend-lost-send |
| NNG-F02 | P05 | 运行中的 workflow 卡上没有 Stop，多模型卡有 | owner-conflict·low | `workflows/WorkflowRunCard.tsx`、`multiModel/MultiModelRunCard.tsx` | d-workflow-card、m-workflow-card |
| NNG-F03 | P06 | Today 标题仍写 waiting on you；Pages 首页叫 Home | violation·medium | `companion/CompanionToday.tsx`、`state/companion/companionToday.ts`、`spaces/SpacesSidebar.tsx` | d-today、m-today、d-pages-home |
| NNG-F04 | P04 | 界面里还有 node 和 By project | violation·medium | `mentionItems.ts`、`TrashPane.tsx`、`ArchivedPane.tsx`、`sidebar/SidebarChrome.tsx` | d-composer-mention、d-trash |
| NNG-F05 | P20 | 审批和提问的系统通知标题不写 thread | partial·medium | `shared/src/attention.ts:301-307` | — |
| NNG-F06 | P07 | workflow 的 Discard 不确认就删除 worktree | violation·low | `workflows/WorktreeChanges.tsx`、`backend/src/services/agentRunActions.ts` | — |
| NNG-F07 | P13 | 后端连不上时一直显示 Loading workspaces…；Today 不可用态无 Retry | violation·low | `TerminalShell.tsx`、`companion/CompanionPanel.tsx` | d-backend-unavailable-16s |
| NNG-F08 | P08 | @ 候选里没有本线程最近的 diff 和子代理结果 | partial·low | `mentionItems.ts` | d-composer-mention |
| NNG-F09 | P10 | 角落卡重复显示可见 pane 的审批 | opportunity·low | `AskUserNotice.tsx` | d-permission-card |
| NNG-F10 | P15 | Explore further 的三条追问没有一条引导核查 | opportunity·low | `backend/src/agents/preamble.ts` | — |
| NNG-F11 | P01 | 后台记忆整理不可见 | owner-conflict·low | docs/design/ux-guidelines.md:213-215 | — |
| NNG-F12 | P05 | Undo toast 只显示 6 秒，手机上没有 ⌘Z | owner-conflict·low | `state/undoStack.ts` UNDO_TOAST_MS | d-undo-toast、m-drawer |
| NNG-F13 | P16 | 图标全部不带字，手机上只剩 aria-label | owner-conflict·low | `ComposerPermissionControl.tsx`、`ComposerModelTrigger.tsx` | m-composer、m-home |
