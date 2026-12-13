# HOOKED：Nir Eyal《Hooked》（2014，修订版 2019/2024）与《Indistractable》（2019）的伦理部分

## 读过什么（2026-11-28）

- 一手：Penguin 修订版样章（版权页、带页码的目录、An Important Note From Nir、Introduction 全文 pp.1–14，https://cdn.penguin.co.uk/dam-assets/books/9780241184837/9780241184837-sample.pdf ）；作者发布的 Hooked 配套练习册全文（22 页，https://www.nirandfar.com/download/hooked-workbook.pdf ）；作者据 Indistractable 改写的文章 One Question to Help You Get More Done（文末注明 adapted from my book）；两本书的出版社页面。
- 二手：作者 2012–2023 年的文章（Hook 四步、可变奖励、触发、投入、Habit Zone、Habit Testing、操纵矩阵、后悔测试、断路器、hack back、timeboxing）；客座文章 Getting Traction（转述书中四种外部触发）；Cool Tools 书评。
- 局限：两本书的正文只读到样章和练习册；四种外部触发的分类出自客座文章的转述。Hooked 的目标是让人养成习惯、提高回访，Michi 只有 owner 一个人用、平静优先，所以这份表反过来用：查每个回访机制是否在为 owner 服务，而不是怎么加强它。
- 不采纳：缩短已装填触发重新触达用户的延迟以加快循环（workbook Exercise 5）；用不确定的奖励制造反复查看；streak、积分、徽章；用「未完成」制造焦虑；为了回访提前提醒；Indistractable 的 timeboxing 用到界面上替用户排日程。

格式同 [doet.md](doet.md)。`#n` 指 [owner-decisions.md](owner-decisions.md) 的行。审查流程见 `agent-skills/hook-loop-review/SKILL.md`。

## 原则

### HOOKED-P01 只给高频且有用的行为做习惯设计
> "“The Habit Zone,” as I call it, is where an action occurs with enough frequency and perceived utility for it to become the default behavior."

来源：https://www.nirandfar.com/habit-zone/ （作者文章；对应第 1 章 The Habit Zone）。
- 查：PR 写出改动涉及的行为在 data.db 里的频率（近 30 天每天的 turn 数、每周 merge 次数）。低于每周 1 次的行为（Scheduled、Merge、Digest、Pages 数据库），这次改动不得新增任何触发：徽章、桌面通知、横幅、空状态推荐、「新」标记。diff 里新增的 toast、notification、badge 调用为 0。
- 注意：低频但重要的事（不可逆操作、配置 Scheduled）不该追求习惯化。workbook p.6：一周内都不发生的行为很难成为习惯。
- Michi：与 UX-LR-04 已定的「不在相关时刻露出低频能力」一致（ux-guidelines.md:646-647）。
- 规则：UX-LR-01、UX-LR-04、UX-SE-01

### HOOKED-P02 外部触发自带「下一步做什么」
> "External triggers tell the user what to do next by placing information within the user's environment."

来源：workbook p.7（一手；第 2 章 Trigger，修订版 p.39 起）。
- 查：用 mock 让两个 thread 各等一个审批，窗口失焦。两条 OS 通知只看标题就分得出是哪个 thread，正文写出工具或命令名即 pass。文案在 `shared/src/attention.ts` 的 `approvalAttentionCopy`、`questionAttentionCopy`、`completionAttentionCopy`。点通知一次落到对应卡片，焦点不在 Allow 上。
- 注意：标题加 thread 名，不加感叹号和强调色。命令全文和路径只放卡片 detail，不进 OS 通知（锁屏会被旁人看到）。
- Michi：thread 名截到约 40 字符（P5 少字）。
- 规则：UX-AT-02、UX-AT-07、UX-IA-03、UX-AG-02

### HOOKED-P03 自有触发由用户选择开启
> "these are triggers that are a part of your user’s environment by their choice: the app icon on a user’s phone, an email newsletter the user subscribers to, or push notifications the user has opted in to."

来源：https://www.nirandfar.com/traction/ （客座文章，转述第 2 章；二手）。
- 查：逐个列出后台触发源（Scheduled 完成、Watching、check-in 消息、Agent Run watch），查两点：创建时看得到 Notify 之类的选项；从这个源的通知或 Today 行出发，2 步内能关掉这一类。默认值在 `shared/src/scheduledJobs.ts:231-237`（notify: true）和 `shared/src/prefs.ts:228-229`（notifications: 'all'）。
- 注意：创建定时任务本身可以算 opt-in。给每个源都加开关违反 UX-SE-01，优先从提醒直达已有的设置。
- Michi：Settings › Notifications 是一个档位管所有通知（`frontend/src/components/terminal/pages/settings/NotificationsPane.tsx:10-17`）；Scheduled 默认 Notify 没有 owner 记录。
- 规则：UX-AT-01、UX-SE-04、UX-AG-09

### HOOKED-P04 声音只留给该打断专注的事
> "An audible notification is the most interruptive and should only be granted to the kind of apps who should be able to break your concentration even when you need to be most focused."

来源：https://www.nirandfar.com/hack-back-phone-distractions/ （作者文章；主题对应 Indistractable 第 18 章，未核是否同文）。
- 查：默认设置下窗口在前台，用户在 pane A 打字，看不见的 pane B 完成一次 turn，统计 `playAttentionSound` 的调用。finished 为 0 次、needs_input 为 1 次即 pass。出声逻辑在 `frontend/src/services/attention/policy.ts:242`，音色在 `frontend/src/services/attention/sound.ts:18-31`。再核对 Sounds 的说明与实际音色数一致。
- 注意：sound / sight / sayonara 是作者个人的分级，不是设计规则；用户离开时长任务完成响一声可能正是想要的。音量轻不改变打断的性质。
- Michi：没有 owner 对「完成也出声」的决定，交 owner 选，不直接改。
- 规则：UX-AT-01、UX-AT-03、UX-AT-04

### HOOKED-P05 在需要时提醒，避开读写中途
> "How can you time your external trigger so that it fires as closely as possible to when your user experiences their internal trigger?"

来源：workbook p.9 Exercise 2 第 7 题（一手）。
- 查：在 composer 里持续输入，同时让另一个看不见的 pane 完成一次 turn。输入期间不出 toast，发送后或停止输入至少 N 秒（命名常量）才出即 pass；需要用户处理的审批不受此限。现有的输入信号在 `frontend/src/state/companion/companionPresence.ts`。
- 注意：Michi 只取「在需要时出现」这一半，不制造需要。liminal moments 最容易被带偏，边界时刻的提示要少而准。
- Michi：要推迟 toast，得把输入信号接到主 composer，是新机制，按 AGENTS.md:23 写明消除的风险。
- 规则：UX-AT-03、UX-AT-05

### HOOKED-P06 从起念到结果的步数要少
> "Ability is user and context dependent and is influenced by six factors: time, money, physical effort, brain cycles, social deviance, and non-routineness."

来源：workbook p.10（一手；p.11 Exercise 3 要求数出从内部触发到预期结果的步数）。
- 查：三条核心路径在 PR 里写出输入次数：开新问题（⌘T → 输入 → ↩，非文字输入 ≤3 次）；从通知去审批（点通知 → Allow once，≤2 次，焦点默认不在 Allow）；手机 Today 处理一项（≤2 次点按）。改动让任何一条多出一步即 fail，除非这一步在保护不可逆操作。
- 注意：「社会偏离」对单用户不适用；「钱」对应回复 meta 行的成本。不可逆操作的摩擦是故意留的。
- Michi：owner-conflict #15（不配 chord），那两条路径不压缩步数。
- 规则：UX-IN-01、UX-IN-06、UX-AT-07、UX-PH-02、UX-RV-01

### HOOKED-P07 已成习惯的控件，位置和名字不轻易改
> "Though many aspects or Bing are identical to Google, even a slight change in pixel placement forces the would-be convert to learn something new."

来源：https://www.nirandfar.com/habit-zone/ （作者文章，The Mind Monopoly）。
- 查：改高频界面（composer 工具栏、pane 头、侧栏行、Today 行菜单）时按 DESIGN.md:54 做 B/A，对比已有控件：位置偏移 0px，名称和快捷键不变；有变化的每一项在 PR 里写明理由和 owner 的选择。
- 注意：作者讲的是转换成本带来的锁定，拿来为自用工具的稳定性辩护是引申。
- Michi：owner-conflict #17（最近使用排序），选单打开期间冻结是缓解。
- 规则：UX-IA-06、UX-IN-06、UX-PD-03

### HOOKED-P08 让「看一眼」有终点
> "these motivations go away as soon as we’ve actually opened all our emails and the mystery disappears. We struggle to stop checking email while there is still variability of reward"

来源：https://www.nirandfar.com/want-to-hook-your-users-drive-them-crazy/ （作者文章；对应第 4 章 Variable Reward）。
- 查：① 打开徽章对应的条目后徽章同帧减少；徽章数由 `shared/src/companionStatus.ts:106-110` 的 `companionBadgeCount` 决定（Needs you 新条目加 Michi 未读消息）；② 后台没有新的持久条目时，徽章、rail 点、侧栏未读点 10 分钟内不变；③ 都处理完时有明确的完成态（Home 的「All quiet today」），不是空白或三个 0；④ 点图标的落点与数字来源一致，未读只在真正被看到时清零，不能「打开面板就算看过」。
- 注意：AI 回答本身的不确定是产品价值（hunt 型奖励），本条只管回答外面的 chrome。
- Michi：owner-conflict #20（有待处理时进 Today），不改跳转，只查数字构成和落点。
- 规则：UX-AT-04、UX-PD-05、UX-PH-01、UX-ST-06

### HOOKED-P09 「再看一点」要有上限，不自动开始下一轮
> "The exciting juxtaposition of relevant and irrelevant, tantalizing and plain, beautiful and common, sets her brain’s dopamine system aflutter with the promise of reward."

来源：修订版 Introduction p.9（一手样章）。
- 查：Explore further 条数不超过 followUpCount（`shared/src/prefs.ts:235-236`），设置里可调到 0，发送后清空，滚动时不补新的。没有用户动作、也没有用户建的计划时，任何地方都不自动开始下一轮 turn。Home 和 ⌘K 的空状态里没有无限滚动的推荐列表。
- 注意：作者 2017 年把视频网站自动播放下一集当作反例。Scheduled 和委派是用户自己建的，不算。
- Michi：#33 与本条一致。
- 规则：UX-LR-04、UX-CT-01、UX-AT-06

### HOOKED-P10 不用空洞的积分、连续天数和拟人的夸奖
> "Their holier-than-thou products often try to “gamify” some task no one wants to do by inserting hackneyed incentives like badges or points that don’t  hold value for the user."

来源：https://www.nirandfar.com/the-art-of-manipulation/ （作者文章，The Peddler；对应第 6 章）。
- 查：`git grep -niE "streak|great job|well done|🎉" -- frontend/src ':!*.test.*'` 逐条看是不是界面字符串。合格条件：在低频页、中性色（不用 accent 填充）、没有「别断了」之类的提示、有 owner 决定。Done toast 只写结果、不放庆祝动效。agent 的感谢、夸奖类文案对照 UX-CT-06 的「chrome 中性」。
- 注意：作者在后悔测试文章里承认 Duolingo 的 streak 是好用法，问题在怎么用。按消息数算的 streak 衡量的是输入量，不是进展。
- Michi：Profile 页照 mock 实现，streak 胶囊没有 owner 记录，列为待确认，不直接删。
- 规则：UX-CT-06、UX-AT-04

### HOOKED-P11 用户的投入让下一次更好，看得见也删得掉
> "the investment implies an action that improves the service for the next go-around. Inviting friends, stating preferences, building virtual assets, and learning to use new features are all investments users make to improve their experience."

来源：修订版 Introduction p.10（一手样章）；workbook p.14。
- 查：每类存储值（偏好、记忆、artifact、Page、授权）查两点：复用（新 thread 继承上次的 runtime 和模型；@ 找得到存过的 artifact；记忆在回答里用上）；可控（Memory 能逐条删和全部删，在 `frontend/src/components/terminal/pages/settings/MemoryPane.tsx`；workspace 能导出；Always allow 能撤销）。每类在使用处 2 步内能查能删即 pass；收集了却从没在下一次用上，或只能到数据库里删即 fail。
- 注意：投入会让人舍不得删（workbook p.14），自用工具不要利用这一点。
- Michi：owner-conflict #4。
- 规则：UX-AG-10、UX-SE-01、UX-IA-06

### HOOKED-P12 回访的触发由用户自己装填
> "Investments also increase the likelihood of users returning by getting them to load the next trigger. For example, sending a message prompts someone else to reply."

来源：https://www.nirandfar.com/the-psychology-behind-why-we-cant-stop-messaging/ （作者文章；workbook p.14 同一说法）。
- 查：抽 20 条通知或 Today 条目，每条都能指出来源动作或已开启的源；Today 行的「Why Michi put it here」能给出答案；选「Tomorrow 9:00」后条目在 9:00 前不再出现。出现找不到来源的提醒即 fail。
- 注意：workbook Exercise 5 还要求缩短触发重新触达的延迟以加快循环，不采纳。
- Michi：#34（心跳每小时）是 owner 的选择；它的消息会计入徽章。
- 规则：UX-AT-02、UX-AG-09、UX-AT-07

### HOOKED-P13 用操纵矩阵逐个审机制，而不只审产品
> "The matrix seeks to help you answer not, “Can I hook users?” but “Should I attempt to?”"

来源：https://www.nirandfar.com/the-art-of-manipulation/ （作者文章；workbook p.16 的矩阵表）。
- 查：列出所有吸引注意的机制（提示音、徽章构成、streak、Scheduled 默认 Notify、Home headline、follow-ups 默认条数、「新」点）。每项都有 owner 出处（ux-guidelines 已定行、Michi Memory、B/A 记录），或默认关闭，即 pass。
- 注意：n=1 时做的人就是用的人，矩阵在产品层面自然通过，没有区分力，所以要按机制审：很多机制是编码 agent 照 mock 做的，owner 未必知道。
- Michi：逐项确认会增加 owner 要做的决定，汇成一张表一次交给 owner。
- 规则：无

### HOOKED-P14 后悔测试：知道全部机制后还会这样用吗
> "If people knew everything the product designer knows, would they still execute the intended behavior? Are they likely to regret doing this?"

来源：https://www.nirandfar.com/regret-test/ （作者文章，书外材料）。
- 查：① 透明：Settings › Notifications 的说明和代码一致（档位描述在 `NotificationsPane.tsx:18-22`，Sounds 的说明在 `:42`，对照 `sound.ts` 的三种音色和 `frontend/src/services/attention/policy.ts:242` 前台也出声）；② 记录：Today 行有 Helpful、带原因的 Not helpful；toast 和 OS 通知的数量能从 data.db 查出来（attention_notifications 里已结束的记录只保留 7 天）；③ 复盘：因为「没人用」调整菜单的 PR 引用 Today 的记录。
- 注意：在打扰当下问「后不后悔」本身就是打扰，放到复盘时做。
- Michi：不往 toast 上加反馈按钮（P5 少字、#1），在 Today 或 Settings 汇总。
- 规则：UX-AT-01、UX-SE-02

### HOOKED-P15 每个触发都要经得起「它在为我服务吗」
> "Is this trigger serving me, or am I serving it?"

来源：https://www.nirandfar.com/one-question-to-get-more-done/ （作者据 Indistractable 改写，一手；对应 Part 3 第 13 章）。
- 查：给每一类提醒数「从提醒到关掉这一类」的步数，目标 ≤2，逐类填表，超过的列为差距。Today 行的 Don’t show this again 在桌面和手机上各要几步，要实测。「Tomorrow 9:00」「Snooze for 1 hour」满足「推迟到我安排的时间」。只能整体静音、而用户已经整体静音（data.db meta 表的通知档位为 off）时，说明这一层失败了。
- 注意：作者把 hack back 的责任放在用户身上；做成产品里的源头开关是引申。开关多了违反 UX-SE-01，优先「从提醒直达已有的设置」。
- Michi：代码注释写明不做 quiet hours（`NotificationsPane.tsx:15-16`），夜间静音交给系统勿扰模式。
- 规则：UX-SE-03、UX-SE-04、UX-AG-09

### HOOKED-P16 事先决定何时被打扰，后台结果成批送达
> "you’ll always get distracted unless you decide in advance how you want to spend your time."

来源：https://www.nirandfar.com/timeboxing/ （作者文章；对应 Indistractable Part 2）。
- 查：模拟 2 小时专注：3 个后台 turn 完成、1 个 Scheduled 成功、1 个审批。审批 1 条立即到；其余非阻塞结果合并送达，信号条数不超过批次数。Michi 自己的唤醒已有合批和间隔（`backend/src/services/companion/checkinPlanner.ts:52-55`）；对话完成按目标各发一条（`frontend/src/services/attention/policy.ts` 文档注释）。
- 注意：合并会推迟得知结果的时间；用户离开时长任务仍应单独通知。
- Michi：合并是新机制，先看 data.db 的离开时完成数（每小时超过约 10 条才值得做）。
- 规则：UX-AT-03、UX-AT-04、UX-AT-07

### HOOKED-P17 回应把人拉回来的不安，而不是放大它
> "Negative emotions frequently serve as internal triggers."

来源：workbook p.7（一手）。
- 查：准备三种情况：一个离屏 pane 在等审批，一个后台 turn 在跑，一个失败了。不点开任何东西截图，三种状态各有外围信号可见（侧栏等待点、rail、Michi 图标徽章、Home 的 Working / Waiting / Done 计数）。全部正常时没有额外 UI。要打开 Background work 或 Today 才知道有没有事在等即 fail。启动时后端不可达，超过约 10 秒仍只有「Loading…」也 fail。
- 注意：Q-tip Effect：缓解「怕漏掉」的信号一多，反而会制造查看的冲动。
- Michi：#5（同步零 UI），前提是失败信号可靠，不加「一切正常」的指示。
- 规则：UX-ST-01、UX-AT-04、UX-AT-07

### HOOKED-P18 用记录检验哪条路径真的成了习惯
> "Habit Testing helps clarify three things: 1) who your devotees are; 2) what part of your product is habit forming, if any; and 3) why those aspects of your product are habit forming."

来源：https://www.nirandfar.com/hooking-users-in-3-steps/ （作者文章；workbook p.18–19；第 8 章）。
- 查：声称改善了习惯路径的 PR 写出指标和查询（近 30 天每个菜单项的点击数、从通知到回答的中位时长），并附改动后的同一指标。只凭感觉调整高频路径即 fail。
- 注意：作者的 5% 门槛和 cohort 分析在 n=1 时没有意义。记录用量本身不能变成新的后台打扰。
- Michi：与 AGENTS.md:23 一致；Today 行菜单按 Today 自己的记录分组是正例。
- 规则：无（AGENTS.md Working practices）

### HOOKED-P19 Michi 主动做的事要有断路器，用户主动做的事不设限
> "Stack Overflow, a technical question and answer site used by 6 million coders, was designed with breakers built-in."

来源：https://www.nirandfar.com/tech-companies-addicting-people-stop/ （作者 2017 文章，书外材料）。
- 查：Michi 自发的每个循环都有命名常量定的上限，并在测试里固定：唤醒间隔（`checkinPlanner.ts:55`）、心跳（`:59`）、委派关闭（`:64-66`）。统计一天内 Michi 自发产生的通知条数，PR 让这个数上升时要说明原因。没有任何提示或限制按用量阻止用户发送。
- 注意：作者反对家长式做法，不该武断认定用户「用够了」。
- Michi：#34。
- 规则：UX-AG-09、UX-SE-04

## 2026-11-28 已核实的 finding

行号见审查报告；用前在当前 HEAD 重新定位，已修的不再报。

| id | 原则 | 标题 | 类型·严重度 | 位置 |
|---|---|---|---|---|
| HOOKED-F01 | P04 | 用户在场时，对话完成也弹 toast、响提示音 | owner-conflict·low（无 owner 记录，交 owner 选） | `services/attention/policy.ts:222-242`、`sound.ts:18-31`、`shared/src/prefs.ts:228-229` |
| HOOKED-F02 | P15 | 提醒只能整体静音；本机档位已是 Off | partial·medium | `NotificationsPane.tsx:18-22`、`companion/CompanionItemRow.tsx` |
| HOOKED-F03 | P02 | 提问和审批的 OS 通知看不出是哪个 thread | partial·medium | `shared/src/attention.ts:301-307` |
| HOOKED-F05 | P08 | 打开 Michi 面板就把未读消息清零，不论落在哪个 tab | partial·medium | `companion/CompanionPanel.tsx`、`state/companion/companionStore.ts`、`CompanionTopbarButton.tsx` |
| HOOKED-F06 | P14 | 通知设置的说明和 UX-AT-01 表与代码不符 | partial·low | `NotificationsPane.tsx:42`、`sound.ts`、docs/design/ux-guidelines.md:486-495 |
| HOOKED-F07 | P16 | 对话完成逐条送达，不合批 | opportunity·low | `services/attention/policy.ts` |
| HOOKED-F08 | P13 | 几项吸引注意的机制没有 owner 出处 | partial·low | `shared/src/scheduledJobs.ts:235`、`frontend/src/services/attention/policy.ts:242`、`pages/Profile.tsx` |
| HOOKED-F09 | P11 | 在用到记忆的地方看不到它 | owner-conflict·low | `settings/MemoryPane.tsx`、`backend/src/services/chatPermissions.ts` |
| HOOKED-F10 | P01 | Michi 按钮首次打开前有「新」点 | partial·low | `companion/CompanionTopbarButton.tsx` |
| HOOKED-F11 | P17 | 启动时后端不可达，界面一直只显示 Loading | partial·low | `TerminalShell.tsx` |

## 2026-11-28 画出的四个循环

| 循环 | 触发 | 行动 | 奖励 | 投入 | 矩阵 |
|---|---|---|---|---|---|
| 对话完成 → 回来读 → 再发 | toast、OS 通知、侧栏未读点；内部：「它做完了吗」 | 点通知，新开 pane，停在首条未读 | hunt：回答本身；chrome 有终点 | 发下一条或选 follow-up；后台抽取记忆 | Facilitator；完成也出声、逐条送达、只能整体静音是 Q-tip 风险 |
| Michi 监看 → Today → 处理 | 徽章、Needs you 通知、check-in 帖子（用户开启 Michi 和 Watching 时选的） | 开 Today，Done、Tomorrow 9:00 或 Ask Michi | self：N 递减到 All quiet today | Tomorrow 装填下次提醒；反馈交给心跳（实际 0 条反馈） | Facilitator；徽章清零逻辑会诱发反复查看 |
| 定时任务 → 完成通知 → 调整 | run_completed 通知（Notify 默认开） | 点通知看这次 run | hunt：任务产出 | 建 job 本身；改 prompt 或时间表 | Facilitator；默认 Notify 无 owner 记录 |
| 对话 → 记忆 → 下一次更好 | 无外部触发 | 正常对话 | 下一次回答更贴合，界面上看不到 | Michi 替用户投入，没有用户动作和回执（#4） | Facilitator；可见性缺口是 owner 定的 |
