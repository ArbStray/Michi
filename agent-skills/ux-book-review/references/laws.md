# LAWS：Jon Yablonski《Laws of UX》第 2 版（O'Reilly，2024）与 lawsofux.com

## 读过什么（2026-11-28）

- 一手：O'Reilly 第 2 版书页和第 1–10 章预览（每章的定律原句、Key Takeaways、Overview 开头，https://www.oreilly.com/library/view/laws-of-ux/9781098146955/ ）；A 部索引；lawsofux.com 的 30 个条目和第 2 版说明页；作者刊出的第 9 章 Tesler's Law 全章书摘（https://lawsofux.com/articles/2024/teslers-law/ ）。
- 二手：作者 2015–2024 年的网站文章；NN/g 的 Fitts 文章和导航项数视频摘要；Doherty & Thadani 1982 原文（经许可转载，https://jlelliotton.blogspot.com/p/the-economic-value-of-rapid-response.html ）。
- 局限：书的正文只读到预览。网站条目不等于书的章节：Working Memory、Selective Attention、Goal-Gradient、Zeigarnik、Serial Position、Flow、各 Gestalt 定律只在网站上。书和网站都不给数值：Fitts 没有 px，Doherty 原论文没有 400ms（只说 sub-second）。审查报告里的 24、40、44、400 要标 WCAG、DESIGN.md 或 lawsofux.com 的概括，不标成书。
- 不采纳（`docs/design/ux-guidelines-sources.md:501-502`）：人为进度、刻意延迟（第 10 章 Key Takeaway「Purposefully adding a delay…」）、「进度条无论准确与否都有用」、design to delight、改版时让用户暂用旧版、用 7±2 给条数设上限、Mailchimp 式吉祥物确认、幽默 404 页。

格式同 [doet.md](doet.md)。`#n` 指 [owner-decisions.md](owner-decisions.md) 的行。

## 原则

### LAWS-P01 Jakob：通用操作按别处已有的心智模型
> "By leveraging existing mental models, we can create superior user experiences in which the users can focus on their tasks rather than on learning new models."

来源：https://www.oreilly.com/library/view/laws-of-ux/9781098146955/ch01.html （一手，第 1 章 Key Takeaways）；另见 https://lawsofux.com/articles/2024/familiar-vs-novel/
- 查：在被审 surface 逐键试，结果与 macOS 或常见聊天工具不同、又没有可见提示即 fail：Esc 关最上层浮层并把焦点还给触发处；⌘Z 撤销上一动作；⌘K 开命令面板；Enter 发送、⇧Enter 换行；文本框里 ⌘A/⌘C/⌘V 与系统一致；右键或长按出上下文菜单。新颖结构（森林、Map、Merge）能经熟悉路径（侧栏树、菜单项）完成同一任务。界面上的词与用户的心智模型一致（没有 node）。
- 注意：只管平台级通用操作。作者允许新颖交互，前提是「novelty does not come at the expense of overall usability」。
- Michi：composer 的 ⌘↵ 是以分支发送（`frontend/src/components/MentionEditor.tsx:890-892`），别处 ⌘↵ 多是普通提交；owner 已习得，只记张力。
- 规则：UX-IA-02、UX-IA-07、UX-IN-06、UX-RV-01、UX-PH-02

### LAWS-P02 Fitts：目标够大、间距够
> "Touch targets should be large enough for users to accurately select them. / Touch targets should have ample spacing between them."

来源：https://www.oreilly.com/library/view/laws-of-ux/9781098146955/ch02.html （一手，第 2 章 Key Takeaways）；https://lawsofux.com/fittss-law/
- 查：用 Playwright 量每个可交互元素的命中框（含 ::after）。细指针 ≥24×24，或按 WCAG 2.5.8 间距例外（以每个目标中心画 24px 圆，不与相邻目标相交）。粗指针下行和菜单项 ≥44px，按钮、图标按钮、chip ≥40×40（ST-21，states.md:356-367）。密度切到最紧再量一次。把不达标的加进 `e2e/specs/mobile-touch-layout.spec.ts` 的检查列表。
- 注意：数值出自 WCAG、平台指南和 owner，报告里不能标成 [LAWS]。纯键盘路径不适用 Fitts。
- Michi：专家密度下不少控件靠间距例外通过（states.md:371）；手机 agent line 36px 是 owner 例外（states.md:364）。按 ST-21 判，不加码到 44。
- 规则：ST-21；UX-PH-03

### LAWS-P03 Fitts：下一步的目标放在注意点旁，危险动作有意放远
> "Likewise, the distance between a user’s task/attention area and the task-related button should be kept as short as possible."

来源：https://lawsofux.com/fittss-law/ Origins（网站）；书第 2 章的 Reachability、infinite targets 例子只核到索引。
- 查：主按钮紧接最后一个字段，中间不隔别的控件；上下文菜单在指针或触发元素处打开；Send 与 Stop 互换时中心偏移 0px；手机上 toast、sheet 主动作在屏幕下 1/3 且不挡输入；不可撤销的动作不与高频安全动作同行、同尺寸、紧挨着（Retry 与 Copy 相距 2px 即 fail）。动作的 Undo 或结果离注意点超过半个窗口宽、又没有 ⌘Z 这类等价路径时记一条。
- 注意：屏幕边缘「无限大」只对鼠标有效（NN/g）。权限卡的默认焦点不能因为近就落在 Allow 上（UX-AG-02）。
- Michi：桌面 toast 固定在右上角（`frontend/src/App.tsx:226-234`，TR-15），⌘Z 是等价路径，只记录。#2 截断语义不动，只谈位置。
- 规则：UX-AG-07、UX-PH-04、UX-RV-06、UX-RV-01、UX-A11Y-06

### LAWS-P04 Miller：不拿 7±2 设上限，要分块
> "While there is value in limiting the number of options available to users (see Chapter 4, “Hick’s Law”), it is misleading and inaccurate to attribute such dogma to Miller’s law."

来源：https://www.oreilly.com/library/view/laws-of-ux/9781098146955/ch03.html （一手，第 3 章 Overview）；https://lawsofux.com/chunking/
- 查：① 报告里凡「≤7 项」「≤5 项」的建议，依据只有 Miller 或工作记忆的，判建议无效，改用 Hick、选择过载和使用数据；② 长 turn 结束后的首屏、Settings 页、Today 分成有小标题或明显组间距的块，连续超过一屏没有分隔即 fail；③ 给人比对的长串分段：路径带分隔符，大数有单位或千分位（12.4k）。
- 注意：工作记忆页的「4-7 chunks」「20-30 seconds」没有出处，不当阈值。分块不等于删减总量。
- Michi：有过前例，研究员曾用工作记忆给 Digest 条数设上限，已删（ux-guidelines-sources.md:508）。
- 规则：UX-PD-01、UX-VS-02、UX-VS-04

### LAWS-P05 工作记忆：记忆负担放在系统上
> "Place burden of memory on the system, not the user. We can lessen the burden of memorizing critical information by carrying it over from screen to screen when necessary…"

来源：https://lawsofux.com/working-memory/ （网站条目，书中有无对应小节未核）。
- 查：走三个跨 surface 任务：在 pane A 读到结论到 pane B 引用；Home 选 workspace 后新开 thread；切走再切回。系统已知的值却要用户复制粘贴或凭记忆重输的步骤为 0 才 pass（@ 引用、chip、草稿保留都算 pass）。回到有新消息的 pane，首屏能认出从哪里开始是新的。
- 注意：「区分已访问链接、面包屑」是网页场景，不照搬。
- Michi：owner-conflict #13（不加分隔线）、#10（不加路径）。UX-ST-06 的 :196、:198 与 :195 矛盾，按 :195 判，矛盾报为文档修正。
- 规则：UX-IN-03、UX-IN-04、UX-ST-06、UX-IA-08、UX-VS-05

### LAWS-P06 Hick 与选择过载：少给项、突出推荐、先给过滤
> "Minimize choices when response times are critical to decrease decision time. / Avoid overwhelming users by highlighting recommended options."

来源：https://lawsofux.com/hicks-law/ （网站；第 2 版第 4 章 Key Takeaways 首条同句）；https://lawsofux.com/choice-overload/
- 查：高频选单（workspace chip、模型、权限 chip、⌘K、@）打开时已有一项高亮，直接 Enter 就走默认路径；超过一屏或 10 项时可以直接打字过滤，打开后的第一个按键就进过滤；Ask 卡 2–5 个选项加 Other…；推荐项不是风险更高的那一项（权限卡默认焦点不在 Allow）。
- 注意：Hick 讲已知选项间做决定的时间，扫陌生无序列表不归它管。NN/g：导航项数「not 7, despite a common myth」。对专家，位置稳定常比项数少更要紧。
- Michi：#17。owner-conflict #1：Hick 页「Be careful not to simplify to the point of abstraction」与只留图标冲突，按 owner。
- 规则：UX-IA-06、UX-IA-07、UX-IN-01、UX-AG-02、UX-AG-04、UX-VS-05

### LAWS-P07 Postel：输入宽容，输出严格
> "Accept variable input from users, translating that input to meet your requirements, defining boundaries for input, and providing clear feedback to each user."

来源：https://www.oreilly.com/library/view/laws-of-ux/9781098146955/ch05.html （一手，第 5 章 Key Takeaway）。
- 查：对每个自由输入（⌘K、@、重命名、Scheduled 时间、Settings 数值、粘贴）喂：大小写不同、首尾空格、全角字母和全角冒号（中文输入法）、多行粘贴、超长文本。pass：被接受并规整，规整结果 400ms 内可见；越界时原位写出允许范围。fail：静默拒绝、静默改写不显示、只报 Invalid。输出侧：复制消息得到标准 Markdown。输入法组字时 Enter 不发送（`frontend/src/lib/ime.ts`）。
- 注意：宽容不等于猜，原话限定「as long as the meaning is clear」。
- Michi：owner-conflict #12（不加别名）。⌘K 的分词在 `frontend/src/state/commands.ts` 的 queryWords，不做 NFKC。
- 规则：UX-IA-07、UX-IN-04、UX-RV-02、UX-CT-03

### LAWS-P08 峰终：管好结尾和负面峰值
> "we tend to focus on an emotional peak and on the end, regardless of whether those moments were positive or negative. / Remember that people recall negative experiences more vividly than positive ones."

来源：https://www.oreilly.com/library/view/laws-of-ux/9781098146955/ch06.html （一手，第 6 章 Overview）；https://lawsofux.com/peak-end-rule/
- 查：turn 的四种结尾（完成、失败、用户 Stop、中断）各在结束后 1 秒截图，任一项不满足即 fail：运行动画已停；最后一行是回执（对象 · 度量）或三段式失败，不是错误堆栈或原始 JSON；Stop 显示为停止，不是红色错误；下一步（follow-up、Retry、Resume）在首屏。超过 10 秒的等待，任一时刻读得出步骤名。Scheduled 行能看出连续失败，不只是最近一次。
- 注意：不采纳 design to delight、吉祥物确认、幽默 404，与 UX-MO-01、UX-CT-06 冲突。
- Michi：owner-conflict #8（不做卡住检测），只记录。
- 规则：UX-ST-05、UX-CT-03、UX-AG-07、UX-RV-05、UX-ST-02

### LAWS-P09 审美-可用性：精修的图会掩盖问题
> "Visually pleasing design can mask usability problems and prevent issues from being discovered during usability testing."

来源：https://lawsofux.com/aesthetic-usability-effect/ ；https://www.oreilly.com/library/view/laws-of-ux/9781098146955/ch07.html
- 查：每次 B/A 评审除静态截图外，至少附一项可用性证据：键盘走完主任务的步骤数，或空、失败、超长文本、390px 四种状态截图。只有 happy path 截图即 fail。agent 输出另查：同一种回执在「跑过测试」和「没跑测试」时截图，两者只能靠排版精致度去分时记一条信任风险。
- 注意：原研究（Kurosu & Kashimura 1995）测的是自评易用性和审美的相关，不是任务表现。
- Michi：DESIGN.md:54 的 B/A 正是最容易被美观掩盖的场合。owner-conflict #9（不做未验证标记）。
- 规则：UX-AG-08、UX-VS-01、UX-A11Y-07

### LAWS-P10 Von Restorff：只让关键的一项突出
> "Use restraint when placing emphasis on visual elements to avoid them competing with one another and to ensure salient items don’t get mistakenly identified as ads."

来源：https://www.oreilly.com/library/view/laws-of-ux/9781098146955/ch08.html （一手，第 8 章 Key Takeaways）；https://lawsofux.com/von-restorff-effect/
- 查：每个 pane 截图数被强调的元素（accent 填色、等待色、危险色、pulse、醒目徽章；ST-19 状态 glyph 不算）。除了「需要你的那一项」再有 1 个以上即 fail；多 pane 时整窗只有等你的那个 pane 被突出。危险色只给真实失败（好消息、提醒不用红）。灰度截图仍分得出运行、等待、完成、失败、停止。打开 Reduce motion 后靠动效的区别有静态替代。
- 注意：「被当成广告」对 Michi 对应 Home 上的推荐卡片。不只靠颜色：「Don’t exclude those with a color vision deficiency…」。
- Michi：运行态 pulse 是 owner 允许的（MO-13）；侧栏运行行不 pulse（UX-AT-04）。
- 规则：UX-VS-07、UX-ST-07、UX-A11Y-03、UX-AT-04、UX-MO-01；TK-05

### LAWS-P11 选择性注意：重要变化别和别的变化同时出现
> "Avoid this by analyzing your design for any competing changes that may happen at the same time and that may divert attention from each other."

来源：https://lawsofux.com/selective-attention/ （网站条目）。
- 查：录下关键变化（审批到达、turn 失败、Ask 出现）前后各 1 秒：焦点 pane 里只有这一处变化；同一秒内还有折叠动画、列表重排、toast 进场等无关变化即 fail。同一请求不在两处同时弹出。持续的状况就地提示（ST-17），不放在页顶横幅。
- 注意：同一状态在 pane、侧栏、抽屉同帧镜像（UX-ST-05）不算竞争。
- Michi：turn 结束时折叠、回执、follow-up、侧栏换态同时发生；需要你决定的东西不进折叠层（UX-PD-01）。
- 规则：UX-AT-03、UX-AT-04、UX-ST-01、UX-PD-01

### LAWS-P12 Tesler：去不掉的复杂度由系统承担
> "Ensure as much as possible of the burden is lifted from users by dealing with inherent complexity during design and development. / Take care not to simplify interfaces to the point of abstraction."

来源：https://lawsofux.com/articles/2024/teslers-law/ （作者刊出的第 2 版第 9 章书摘，一手）。
- 查：列出高频流程（新 thread、Branch、Retry、新建 Scheduled）每个必填项，系统能推断却仍要用户填的为 0（新 thread 继承上次的 runtime 和模型；workspace 预选最近使用的）。反过来，去不掉的复杂度（权限模式、不可逆动作、远程不支持）必须看得见；只有图标的控件，HoverTip 和 aria-label 要说出功能。
- 注意：对 agent 产品，复杂度会转到「审核 agent 做了什么」，并没有消失。
- Michi：owner-conflict #1。新线程不静默继承 YOLO（ux-guidelines.md:597），是有意留给用户的。
- 规则：UX-SE-01、UX-IN-06、UX-RV-02、UX-IN-02

### LAWS-P13 主动用户悖论：指引放在使用处
> "Instead, we can account for this paradox by making guidance accessible throughout the product experience. We can design it to fit within the context of use"

来源：https://lawsofux.com/articles/2024/teslers-law/ 第 9 章 Paradox of the Active User 小节（一手书摘）。
- 查：首次运行到第一个回复之间，遮罩导览、多页 onboarding、What's new 弹窗为 0。每个新能力至少在一个日常入口看得到（⌘K 命令名、菜单项或 HoverTip）。只有图标的控件：桌面悬停或聚焦出 HoverTip，手机长按或展开行显示同一说明（触摸时 HoverTip 不显示，要另给长按菜单）。
- 注意：原研究针对新用户，Michi 主要用于 owner 碰到 agent 新加、自己还没用过的低频功能。
- Michi：#36、#14、#1。
- 规则：UX-LR-01、UX-LR-02、UX-LR-04、UX-PH-03

### LAWS-P14 Doherty：400ms 内有反馈，本地操作给完整结果
> "Provide system feedback within 400 ms in order to keep users’ attention and increase productivity."

来源：https://lawsofux.com/doherty-threshold/ （网站概括）；原论文定义的是「the moment a complete response is displayed」，结论是 sub-second，全文没有 400ms（https://jlelliotton.blogspot.com/p/the-economic-value-of-rapid-response.html ）。
- 查：用 Playwright 的 performance 时间线测 p95：按键或点击到第一个可见变化 ≤400ms（⌘K、切 pane、@ 候选、发送后用户消息进列表、菜单打开）。本地操作（切 pane、切树、打开 Map、Back）的完整内容也 ≤400ms，骨架不算。超过 400ms 的（agent turn、远程加载）在 400ms 内给确认，之后报已完成多少。有没有 e2e 断言把这些守住（`e2e/specs/pane-performance.spec.ts` 等），没有就记一条。
- 注意：不采纳刻意加延迟。动画时长（MO-04）不是响应延迟。
- Michi：UX-ST-02 把 400ms 限定为按键到首帧（ux-guidelines.md:175），比原文宽。
- 规则：UX-ST-02、UX-IN-01、UX-ST-08

### LAWS-P15 目标梯度与 Zeigarnik：真实进度，标出还有更多
> "Provide a clear indication of progress in order to motivate users to complete tasks. / Invite content discovery by providing clear signifiers of additional content."

来源：https://lawsofux.com/goal-gradient-effect/ 、https://lawsofux.com/zeigarnik-effect/ （网站条目，书正文未见）。
- 查：多步运行（计划、workflow、扇出）任一时刻读得出「当前步骤名 + 已完成量」；分母不跳、不回退、不从非零起步；没有不对应已完成工作的进度元素。收起或截断的内容都带数量意符（组标题条数、Show N more、+N），收起的组里有失败或等你的项时计数旁有对应状态。
- 注意：Zeigarnik 页后两条与 Goal-gradient 页逐字相同，是网站复制，只能用第一条；不支持用「未完成」制造焦虑。不采纳 artificial progress（UX-ST-03）。
- Michi：UX-ST-03 要求分母稳定后才显示（ux-guidelines.md:180），是为诚实做的取舍。
- 规则：UX-AG-05、UX-ST-03、UX-PD-05、UX-PD-04、UX-ST-02

### LAWS-P16 序列位置：关键动作放两端
> "Users have a propensity to best remember the first and last items in a series."

来源：https://lawsofux.com/serial-position-effect/ （网站条目）。
- 查：每个菜单第一项是该对象最常用的动作；危险或不可逆项在最后一组、前有分隔线；低频项在中间。工具栏和 composer 的主动作在一端。同屏两份同一列表只用一种顺序。固定命令列表不按频率重排。
- 注意：末尾项本身醒目，危险项放末尾必须有分隔和危险色。
- Michi：#17 首位会变；⌘K 结果保持声明顺序（ux-guidelines.md:138）与本条一致。
- 规则：UX-RV-06、UX-IA-06、UX-IA-07

### LAWS-P17 接近与共同区域：先用间距分组
> "Elements in close proximity are perceived to share similar functionality or traits. / Adding a border around an element or group of elements is an easy way to create common region."

来源：https://lawsofux.com/law-of-proximity/ 、https://lawsofux.com/law-of-common-region/ （网站条目）。
- 查：在 DOM 里量 px：从属元素（回执、工具组、follow-up、字段 label、复选框的标签）到所属对象的距离小于到下一个对象的距离，组间 ≥ 组内的 2 倍作经验比例（以 states.md:427 的 6px/18px 为准）。卡套卡、框套框，或同一组既加边框又加底色即 fail；流内卡片不得有阴影。
- 注意：「2 倍」是检查用的经验比例，不是书里的数。Michi 把边框排在空间和 hairline 之后（ST-26）。
- Michi：专家密度会压缩组间距，在最紧的密度下重新量。
- 规则：UX-VS-02；ST-26

### LAWS-P18 相似与连接：同样子即同功能
> "Elements that are visually similar will be perceived as related."

来源：https://lawsofux.com/law-of-similarity/ 、https://lawsofux.com/law-of-uniform-connectedness/ （网站条目）。
- 查：同一种对象（回执、工具行、caption、按钮变体）在各 runtime 和 surface 的截图里结构、样式一致；外观相同、行为不同的控件对为 0（长得像 composer、按键却不同的输入框也算）；正文链接除颜色外还有下划线；Map 每条连线对应一种数据关系；状态 glyph 灰度下分得开。
- 注意：可编辑和只读做成同样外观，会被当成同类，归档要有明显区别（UX-RV-03）。
- Michi：#19 的手势只在手机有，只查可见等价路径。
- 规则：UX-VS-07、UX-VS-06、UX-IA-02、UX-ST-07、UX-A11Y-03

### LAWS-P19 心流：及时响应、少摩擦、不在读写中途打断
> "Optimize for efficiency and system responsiveness by removing any unnecessary friction, and making content and features available for discovery to avoid disengagement with the interface."

来源：https://lawsofux.com/flow/ （网站条目，第 2 版新增概念）。
- 查：在 composer 连续打字 60 秒，期间让一个后台 turn 完成、跑一次 check-in、更新一条记忆。任一项违反即 fail：document.activeElement 不变；不出现模态；toast 推迟到发送之后（needs_input 除外）；已输入的字一个不丢；流式期间 composer 不禁用；⌘K 打开瞬间敲的字进入查询；可撤销的操作不弹确认。
- 注意：去摩擦不适用于不可逆动作（ST-35）。通知时机的细查转 hook-loop-review。
- Michi：#21 问候换字只能一帧原地替换。
- 规则：UX-IN-01、UX-AT-03、UX-RV-01、UX-AT-06

### LAWS-P20 认知负荷与奥卡姆：删到不能再删
> "Extraneous cognitive load refers to the mental processing that takes up resources but doesn't help users understand the content of an interface (e.g. distracting or unnecessary design elements)."

来源：https://lawsofux.com/cognitive-load/ 、https://lawsofux.com/occams-razor/ （网站条目）；作者 2015、2017 年文章。
- 查：删除测试：把一个 surface 上的元素（说明行、图标、徽章、分隔线、标签前缀、重复标题的说明列）逐个隐藏，隐藏后不丢任何决定或状态信息的即 fail。另数三项：Settings 的 description 数只减不增；行和卡片里「标签: 值」对为 0；装饰性动画为 0。
- 注意：作者 2015 年也说「don't overvalue it at the cost of clarity」。内在负荷删不掉，由系统承担（P12）。
- Michi：owner-conflict #1：作者 2015 年建议图标「accompany them with text labels」，按 owner，只查 HoverTip 和 aria-label。
- 规则：UX-CT-01、UX-SE-02、UX-VS-01、UX-VS-04、UX-MO-01、UX-SE-01

## 2026-11-28 已核实的 finding

行号见审查报告；用前在当前 HEAD 重新定位，已修的不再报。

| id | 原则 | 标题 | 类型·严重度 | 位置 | 截图 |
|---|---|---|---|---|---|
| LAWS-F01 | P08 | 普通失败的 turn 以原始报错收尾 | violation·medium | `MessageBlock.tsx` ErrorTail；可复用 `ui/ErrorDetails.tsx` | d-turn-error、d-backend-lost-send |
| LAWS-F02 | P03 | 不可撤销的 Retry 紧挨 Copy，每条消息都有 | owner-conflict·low | `MessageBlock.tsx` 操作条、`PaneMessageList.tsx`、`state/branchAnchors.ts` | d-workspace-panes |
| LAWS-F03 | P10 | Ask 卡等你回答时，下面仍在转 Working 计时 | violation·medium | `PaneMessageList.tsx`、`StreamActivityIndicator.tsx` | d-ask-user |
| LAWS-F04 | P19 | 后台 turn 完成时正在打字也马上弹 toast 并响铃 | partial·medium | `services/attention/policy.ts`、`state/companion/companionPresence.ts` | — |
| LAWS-F05 | P10 | Today 用危险色标「打断级」条目，好消息也是红的 | partial·low | `companion/companion.css` 的 data-now；mock 默认 severity 是 now | d-today、m-today |
| LAWS-F06 | P11 | 可见 pane 的权限请求，角落卡和底部条同时出现 | partial·low | `AskUserNotice.tsx` | d-permission-card |
| LAWS-F07 | P02 | 手机上 3 处控件命中区不到 40px | partial·low | `home/homeCards.css` 的 `.home-work__open`、`sidebar.css` | m-home |
| LAWS-F08 | P20 | @ 候选的说明徽章重复标题，还写 node | partial·low | `mentionItems.ts` | d-composer-mention |
| LAWS-F09 | P01 | 实现词 node 仍在界面上 | partial·low | `TrashPane.tsx`、`ArchivedPane.tsx`、`mentionItems.ts`、`pages/Profile.tsx` | d-trash |
| LAWS-F10 | P15 | workflow 卡的 k/n agents 分母随轮次变大 | partial·low | `shared/src/workflowRuns.ts` workflowProgress | d-workflow-card |
| LAWS-F11 | P15 | 侧栏收起的线程不显示有几条分支 | partial·low | `ThreadRow.tsx`（注释「this caret is the ONLY hint」） | d-home、d-map |
| LAWS-F12 | P14 | 后端不可达时一直只显示 Loading workspaces… | partial·low | `TerminalShell.tsx` | d-backend-unavailable |
| LAWS-F13 | P14 | 400ms 预算没有 e2e 断言 | partial·low | `e2e/specs/pane-performance.spec.ts` 等 | — |
| LAWS-F14 | P08 | Scheduled 行只显示最近一次结果 | partial·low | `pages/Scheduled.tsx`；`shared/src/scheduledJobs.ts:86` consecutiveFailures 前端未读 | d-scheduled |
| LAWS-F15 | P16 | 线程菜单把 Move to workspace… 放在第一组 | partial·low | `lib/threadRowContextMenu.ts` | d-sidebar-context-menu |
| LAWS-F16 | P16 | Scheduled 页同屏两个列表顺序不同 | partial·low | `pages/Scheduled.tsx`、`rail/AreaSidebars.tsx` | d-scheduled |
| LAWS-F17 | P17 | 新建页面对话框的勾选框离标签很远 | violation·low | `spaces/spaces.css` | d-pages-new-page-dialog |
| LAWS-F18 | P18 | Digest 指引框长得像 composer，按 Enter 却只换行 | partial·low | `pages/Digest.tsx` | d-digest-empty |
| LAWS-F19 | P13 | 手机上的消息操作只有图标，没有就地说明 | partial·low | `MessageBlock.tsx`、`lib/touchContextMenu.ts` | m-composer |
| LAWS-F20 | P07 | ⌘K 不规整全角字符 | partial·low | `state/commands.ts` queryWords | — |
| LAWS-F22 | P05 | 首条未读不加分隔线；UX-ST-06 正文仍要求分隔线 | owner-conflict·low | docs/design/ux-guidelines.md:195-198 | — |
| LAWS-F23 | P07 | ⌘K 不加别名；UX-IA-07 正文仍写别名 | owner-conflict·low | docs/design/ux-guidelines.md:136-140 | d-cmdk-query |
| LAWS-F24 | P08 | 不做卡住检测 | owner-conflict·low | docs/design/ux-guidelines.md:206 | d-workspace-panes |
| LAWS-F25 | P09 | 不做未验证标记 | owner-conflict·low | docs/design/ux-guidelines.md:259-261 | — |
| LAWS-F26 | P20 | 全部只留图标，与作者「图标配文字」冲突 | owner-conflict·low | `PaneComposerToolbarLeft.tsx`；docs/design/ux-guidelines.md:668 | — |
