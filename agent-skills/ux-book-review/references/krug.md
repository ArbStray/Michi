# KRUG：Steve Krug《Don't Make Me Think, Revisited》第 3 版（New Riders，2014）及 Rocket Surgery Made Easy

## 读过什么（2026-11-28）

- 一手：Pearson 样章（第 3 版目录、前言、第 4 章全文 pp.42–47、索引 pp.197–200，https://ptgmedia.pearsoncmg.com/images/9780321965516/samplepages/0321965515.pdf ）；Pearson.de 样章（第 6 章开头 pp.54–58）；Peachpit 授权节选：第 1 章 https://www.peachpit.com/articles/article.aspx?p=2209309 、第 3 章 https://www.peachpit.com/articles/article.aspx?p=2209310 、第 7 章 p=2209312、第 9 章 https://www.peachpit.com/articles/article.aspx?p=2209313 ；O'Reilly 第 1–3 版若干章开头；作者网站 sensible.com 的书页、第 4 版第 1 章样章（含第 3 版封底）、RSME 样章和测试脚本、观察者说明、主持话术。
- 二手：Web Axe 2014 年带页码的第 3 版引文（https://www.webaxe.org/category/twitter/ ，页码未核）；Goodreads 读者摘录（部分标的是旧版）；UXPA Magazine 经许可转载的善意水库图文字；Michelle Mac 2021 读书笔记；Coding Horror 2004 引第 1 版 happy talk。
- 局限：第 2、5、8、10–13 章正文没读到，靠二手笔记。第 4 版（2026）已出，本表按第 3 版。Krug 设想的是普通网站用户，Michi 只有一位专家用户：严格的「零问号」只用于低频功能、异常态和手机。

格式同 [doet.md](doet.md)。`#n` 指 [owner-decisions.md](owner-decisions.md) 的行。

## 原则

### KRUG-P01 第一定律：自明，做不到就自释
> "every question mark adds to our cognitive workload, distracting our attention from the task at hand." ／ "If you can’t make something self-evident, you at least need to make it self-explanatory."

来源：https://www.peachpit.com/articles/article.aspx?p=2209309 （一手，第 1 章）；第二句 https://www.goodreads.com/work/quotes/561281 （二手）。
- 查：取 390 和 1440 的静止截图，5 秒内回答：Where am I? Where should I begin? What are the most important things on this page? Why did they call it that? 每个答不出的问题记一个问号，标出元素和截图 id。高频界面（pane、composer、侧栏、审批卡）问号为 0 才 pass；低频界面允许自释：问号能靠界面上已有的一个词、一处意符或一步内的 HoverTip 消除就 pass。
- 注意：原文是「as far as is humanly possible」，不是零思考。不要拿「会让人想一下」否决专家快捷键。自释先改名、改意符，最后才加字。
- Michi：#36（不设计首次用户）。
- 规则：UX-IA-03、UX-PD-03、UX-CT-01

### KRUG-P02 名字偏向显而易见
> "My main point is that the tradeoffs should usually be skewed further in the direction of “Obvious” than we think."

来源：https://www.peachpit.com/articles/article.aspx?p=2209309 （一手，第 1 章）。
- 查：列出全部可见名词和按钮文字，对照 §2.4 术语表。fail：出现实现词（node、project、spaces、contexts、hydration）；§2.4「不说」列的词有新增；同一概念两个名字（「N waiting on you」与「Needs you」）。同一字形、同一位置在不同区域触发不同动作的要逐个列出（手机上两个 + 分别是 New thread 和 Start a task from this page）。HoverTip 与 aria-label 同词同大小写。
- 注意：每个缺陷背后都有 plausible rationale（同页脚注），这不是禁止新词。
- Michi：owner-conflict #11（不做锚定）和 §2.4 改名（ux-guidelines.md:670）。Digest、check-in、Pages upkeep、On your plate 按 Krug 偏 obscure，只标出，不建议改名。#35 分清存储值。
- 规则：§2.4、UX-CT-02、UX-CT-04、UX-CT-05、UX-IA-07

### KRUG-P03 能点的一眼看得出
> "As a user, I should never have to devote a millisecond of thought to whether things are clickable—or not."

来源：https://www.peachpit.com/articles/article.aspx?p=2209309 （一手，第 1 章；Lembrée 标 p15，页未核）。
- 查：在静止截图（无悬停、无焦点）上圈出你认为能点的元素，再和 DOM 里的 button、a、[role=button] 对照，漏圈或误圈即 fail。同族行的意符一致（工具行末尾有 ›，能打开抽屉的 Run 行也要有）。触屏模拟下悬停才出现的控件要常显或有长按、菜单等价（ST-04）。没有只能点击的 div（ST-20）。
- 注意：第 3 版另说「Too subtle visual cues are actually a very common problem」（Lembrée 转引，二手）。位置惯例（标题栏右上角的 ×）也算线索，不必每个控件都加边框。
- Michi：owner-conflict #1。只标出静止态认不出能点的具体控件，不建议加文字。
- 规则：UX-A11Y-01、UX-PH-03、UX-PD-02；ST-04、ST-20

### KRUG-P04 扫描与凑合：第一个像样的选项要对，选错要便宜
> "As soon as you find a halfway-decent match, click. If it doesn’t pan out, click the Back button and try again."

来源：https://sensible.com/wp-content/uploads/2026/11/DMMT-rev4-Chapter-1.pdf （作者网站样章，内含第 3 版封底，标「from chapter 2」，一手）。
- 查：对每个选单、菜单、⌘K 结果、@ 候选：按最可能的意图，写下第一个看起来合理的项，核对它的结果。选错后 1 步（Esc、Back、⌘Z、Undo toast）回到原状，且 1 秒内有可见反馈。破坏性项不在首位，在菜单末尾、分隔线之后（UX-RV-06）。第一个合理项通向错误结果，或回到原状要 2 步以上即 fail。
- 注意：凑合之所以合理，是因为猜错代价低；不可逆操作不能指望「点了再退」。
- Michi：#17（最近使用排序），首项会变；选单打开期间冻结顺序是缓解。
- 规则：UX-RV-01、UX-RV-06、UX-IA-06、UX-IA-08、UX-IN-03

### KRUG-P05 惯例优先，确信更好才创新；清晰胜过一致
> "Innovate when you know you have a better idea, but take advantage of conventions when you don’t." ／ "If you can make something significantly clearer by making it slightly inconsistent, choose in favor of clarity."

来源：https://www.goodreads.com/work/quotes/561281?page=2 、https://www.goodreads.com/author/quotes/35842818.Krug_Steve （二手，第 3 章）。
- 查：列出每个非惯例做法（自造手势、自造控件、改动平台默认键位）。每个都写出替代了哪条惯例、换来什么，写不出即 fail。平台惯例不能反义：Esc 关闭，⌘Z 撤销，⌘K 是命令，Back 是返回。同类对话框的大小写、按钮写法一致（sentence case，按钮写动作）。为了一致让某处更难懂也算 fail。
- 注意：「conventions only become conventions if they work」（Goodreads，二手）。「更好」要靠观察确认（P15）。
- Michi：森林、Map、Digest、Today 手势是有意自创，是否更好由 owner 判定；只要求写出替代了什么惯例。
- 规则：UX-PH-02、UX-IN-06、UX-IN-07、UX-IA-07、UX-VS-07、UX-CT-05

### KRUG-P06 视觉层级说真话
> "The more important something is, the more prominent it is." ／ "Things that are related logically are related visually."

来源：https://www.peachpit.com/articles/article.aspx?p=2209310 （一手，第 3 章）。
- 查：390 和 1440 截图做 6px 模糊测试，最显眼的应是用户下一步要处理的东西（正文、composer、等你回答的卡）。同级元素字号、色阶、间距相同。每个标题只覆盖属于它的内容。同一 pane 里不能同时出现两种轮次信号（卡片写 Needs you，下面仍是「Working 6s」和 Stop）。同屏同一列表只用一种顺序。
- 注意：全都醒目等于没有醒目。状态不能用字重表达（ST-23）。
- 规则：UX-VS-01、UX-VS-02、UX-VS-07、UX-AG-03；ST-26

### KRUG-P07 清楚分区，降噪
> "Break pages up into clearly defined areas … Make it obvious what’s clickable … Minimize noise."

来源：https://www.oreilly.com/library/view/dont-make-me/0321344758/ch03.html （第 2 版第 3 章开头预览；第 3 版措辞未核）。
- 查：静止态（无悬停、无流式）一屏内，每个 pane 同时争注意的元素（强调色、危险色、在动的、横幅、徽章）不超过 1 个（UX-VS-07、UX-AT-04）。区块边界不靠多层边框或底色（ST-26）。同一请求在同屏出两套按钮（角落卡加 pane 槽位）即 fail。
- 注意：降噪不是删信息，计数和状态 glyph 是信息。
- Michi：运行态 pulse（MO-13）和逐秒计时（#16）是 owner 允许的，只在静止态计数。
- 规则：UX-VS-01、UX-VS-07、UX-AT-04、UX-PD-01

### KRUG-P08 第二定律：每次选择都无脑、无歧义
> "It doesn’t matter how many times I have to click, as long as each click is a mindless, unambiguous choice."

来源：Pearson 样章第 4 章 p.43（一手），https://ptgmedia.pearsoncmg.com/images/9780321965516/samplepages/0321965515.pdf
- 查：一条流程逐步截图，列出每步全部选项，让评审者在点之前写下每项去哪、做什么。任一步出现两个都可能对的选项即 fail（如旧的 Fork / Fresh，已改为 With context / Fresh）。同屏两个同形控件做不同的事即 fail。高频路径另数按键和点击次数，不能比上一版多。
- 注意：脚注 2 说同一路径反复走时，点击次数的价值会上升。「three mindless clicks equal one click that requires thought」原文是「might be something like」的估计，不是 3:1 的标准。
- Michi：#15（不配 chord）的两处只按无歧义查。
- 规则：UX-IN-06、UX-AG-02、UX-AG-05、UX-IA-06、§2.4

### KRUG-P09 难选择的指引：短、及时、躲不开
> "Brief: The smallest amount of information that will help me · Timely: Placed so I encounter it exactly when I need it · Unavoidable: Formatted in a way that ensures that I’ll notice it"

来源：Pearson 样章第 4 章 p.47（一手）。
- 查：对后果不显然的选择（权限模式、Always allow this tool、不可逆删除、With context 与 Fresh、Experimental 开关）查指引：不超过 1 句（UX-CT-01），在控件旁、DOM 顺序在按钮之前（UX-A11Y-06），不悬停也看得见，范围写清（如 Always allow 只对当前 chat）。唯一的说明只在 HoverTip、title 里，或在按钮之后，即 fail。
- 注意：Krug 把 tooltip 也列为例子，并不禁止；问题在 Unavoidable。常见动作的图标不在此列。
- Michi：#1。后果大的选择只有 HoverTip 解释时，标 owner-conflict，提出「控件旁一行」的位置，不推翻图标决定。
- 规则：UX-A11Y-06、UX-CT-01、UX-SE-02、UX-RV-02、UX-AG-02

### KRUG-P10 第三定律：删字，happy talk 必须删
> "Get rid of half the words on each page, then get rid of half of what’s left." ／ "Happy talk is like small talk – content free, basically just a way to be sociable."

来源：https://www.oreilly.com/library/view/dont-make-me/0789723107/ch06.html （第 1 版第 5 章）；https://blog.codinghorror.com/happy-talk-must-die/ （二手）；第 3 版索引「happy talk, eliminating, 50」。
- 查：把非内容文字分成 happy talk、说明、决策信息三类，happy talk 为 0；只复述标签的描述即 fail（UX-SE-02）。blah blah 测试：删掉不改变任何决定的句子即 fail。Settings 的 `description=` 数只减不增：`git grep -c "description=" -- frontend/src/components/terminal/pages/settings`。
- 注意：happy talk 最常出现在目录式首页（Pages Home、Workspace Home）。决策信息要留；删到看不懂就违反 P01。
- Michi：owner-conflict #21（时段问候），只标出不建议删。首次运行的「Welcome to Michi」面向首次用户（#36）。
- 规则：UX-CT-01、UX-SE-02、UX-AG-06、UX-AT-05

### KRUG-P11 没人读说明：帮助放在用的那一刻
> "The main thing you need to know about instructions is that no one is going to read them—at least not until after repeated attempts at “muddling through” have failed."

来源：https://www.goodreads.com/work/quotes/561281 （二手，第 5 章）；「及时」的一手依据见第 4 章 p.47。
- 查：没有多页 onboarding、导览、What's new 弹窗、「新」徽章（UX-LR-01）。空状态一句话加一个动作（ST-15）。操作说明只在该操作进行时出现，且不超过 6 个词（如放置注释时的「Click where the note goes」）。`git grep -n "Click to\|click to\|click retry" -- frontend/src ':!*.test.*'` 的每一条要改成控件本身的名字或写明例外；手机上 click 一词不对（UX-PH-03）。
- 注意：「eliminate instructions entirely by making everything self-explanatory」：先改设计，再写说明。模式提示是状态，可以留。
- Michi：Get started 卡是 owner 定的一次性入口，完成后消失，不算冲突。
- 规则：UX-LR-01、UX-LR-04、UX-PH-03、UX-CT-01；ST-15

### KRUG-P12 持久导航：回起点的路一直在
> "Having a Home button in sight at all times offers reassurance that no matter how lost I may get, I can always start over,"

来源：https://www.goodreads.com/author/quotes/35842818.Krug_Steve （二手，第 6 章）。
- 查：在对话、Home、Pages、Settings、Scheduled、Workspaces、手机 Today 各截一张：不开菜单就看得到回起点和后退的入口，位置跨区域一致。专注任务（Setup、API key、确认框）只留最小导航和明确的退出。某区域只能靠快捷键或菜单回起点即 fail。Electron 下品牌 Home 按钮不渲染，回 Home 靠 New thread（+）和 ⌘0，要实测。
- 注意：桌面应用的窗口本身起 Site ID 的作用。「Home」是一个能重来的起点，不一定是叫 Home 的按钮。
- 规则：UX-IA-01、UX-IA-08、UX-PH-04

### KRUG-P13 页名与「你在这里」：trunk test
> "Imagine that you’ve been blindfolded and locked in the trunk of a car, then driven around for a while and dumped on a page somewhere deep in the bowels of a Web site."

来源：http://ptgmedia.pearsoncmg.com/imprint_downloads/peachpit/peachpit/promo/Dont_Make_Me_Tipsheet.pdf （第 2 版 tipsheet，一手；第 3 版在第 6 章，索引 pp.82–83）。
- 查：从通知、⌘K、Today 各随机打开一个深层 pane，5 秒内答：哪个 workspace、哪个 thread（页名）、主要区域、能做什么、在树里的位置（侧栏当前行高亮且有 aria-current）、怎么搜。答出至少 5 个算 pass。落点的名字和点进来时的文字逐字一致（侧栏行名、⌘K 结果、通知标题、卡片标题），状态词在行和抽屉里用同一张表，否则 fail。打开的 Page 在侧栏要展开到它。
- 注意：Krug 说「You won't find all of the items on every page」，不要求六项齐全。
- Michi：owner-conflict #10（不加路径 caption），只查侧栏高亮跟着焦点 pane。
- 规则：UX-IA-03、UX-IA-02、UX-IA-05、UX-IA-11

### KRUG-P14 Big Bang：落地的头几秒
> "Like the Big Bang Theory, it’s based on the idea that the first few seconds you spend on a new Web site or Web page are critical."

来源：https://heymichellemac.com/blog/2021/03/book-dont-make-me-think/ （二手，第 3 版第 7 章，页未核）。
- 查：Home 和任一深链落点的首屏（390×844、1440×900，不滚动）：Home 的 composer 可见并获得焦点；深链落点的目标消息可见并高亮（MO-24），不是从顶部开始；只有一个主动作；次要卡片不把 composer 挤出首屏；首帧就是稳定内容，不先空后填（MO-01）。
- 注意：第 7 章讲网站交代身份和使命（tagline），对本地单用户工具不适用；只用「从哪开始」。
- Michi：#36。Home 的内容由 owner 定，只量首屏，不建议删卡片。
- 规则：UX-IA-01、UX-IA-03、UX-AT-05、UX-ST-06、UX-RV-04

### KRUG-P15 别争论，问具体问题，用观察回答
> "The right kind of question to ask is “Does this pull-down, with these items and this wording in this context on this page create a good experience for most people who are likely to use this site?”"

来源：https://heymichellemac.com/blog/2021/03/book-dont-make-me-think/ （二手，第 8 章，标 p108，与索引「pull-down menus, limitations of, 108–09」相符）。
- 查：评审中的分歧改写成具体问题（这个控件、这些项、这些词、这个上下文），并给出观察依据：真实界面的 B/A（DESIGN.md:54），或一次走查的截图和状态 id。以「用户都喜欢」「大家习惯」为依据、又没有截图或观察的结论即 fail。
- 注意：测试回答好不好用，不回答该做什么。
- Michi：只有一位用户，owner 的偏好本身就是观察；审查员（包括 agent）的偏好不算证据。
- 规则：无（流程见 DESIGN.md:54）

### KRUG-P16 早测、简单测：你知道得太多
> "After you’ve worked on a site for even a few weeks, you can’t see it freshly anymore. You know too much." ／ "Testing one user early in the project is better than testing 50 near the end."

来源：https://www.peachpit.com/articles/article.aspx?p=2209313 （一手，第 9 章）。
- 查：新 surface 的 PR 描述有一次在真实构建或 mock 上的实际走查：截图 id、任务原文、看到的前三个问题，发生在合入 dev 之前。只读了代码没有实际操作，或首次观察在合入之后，即 fail。用 ux-journey-walkthrough 做。
- 注意：这是定性小样本，用来找问题，不用来证明什么；RSME 明说不适用于出错会伤人的系统。
- Michi：设计者和用户都是 owner；招募他人不在范围内（ux-guidelines.md:26）；用多模型代替评估者已列入不采纳。
- 规则：UX-A11Y-07

### KRUG-P17 RSME 走查：出声思考、中性主持、只修最重的、改动最少
> "The first thing I want to make clear right away is that we’re testing the site, not you. You can’t do anything wrong here."

来源：https://sensible.com/downloads/test-script-web.pdf （RSME 测试脚本，一手）；https://sensible.com/downloads/things-a-therapist-would-say.pdf ；https://sensible.com/downloads/instructions-for-observers.pdf ；RSME 第 11 章「The least you can do™」（http://sensible.com/downloads/rsme-toc.pdf ）。
- 查：走查记录有：任务原文；操作者出声思考的记录或录屏；主持者只用中性话（「What are you thinking?」「What would you do if I wasn't here?」）；每场结束写下最严重的 3 个问题。修复先列删、改词、挪位置；方案是加一行说明或加一个开关时，写明为什么删和改不够，否则 fail。
- 注意：每轮 3 名参与者对 Michi 不适用。
- Michi：参与者只能是 owner；agent 可以准备脚本、整理前三个问题，不能代替参与者。「改动最少」与 AGENTS.md:23 一致。
- 规则：UX-A11Y-07、UX-SE-01

### KRUG-P18 手机：可供性不能藏，扁平更难分，没有 hover
> "Don’t hide your affordances under a bushel" ／ "Flat design makes it harder to differentiate things."

来源：https://www.webaxe.org/category/twitter/ （Lembrée 引第 3 版第 10 章 p151、p153，二手；索引「affordances, 151–53」「Flat design, 152–53」相符）。
- 查：DevTools 触屏模拟（hover: none、pointer: coarse）下：① 所有动作不靠悬停可用（ST-02、ST-04）；② 手势动作有同名同序的可见等价（UX-PH-02）；③ 纯图标按钮长按能读到名字；④ 行 ≥44px，按钮 ≥40×40（ST-21；数值来自 WCAG 和 owner，不是 Krug）；⑤ 没有禁用缩放（frontend/index.html 不含 user-scalable=no）；⑥ 手机上缺的桌面功能有明确去处。
- 注意：Krug 批评的是扁平让东西难区分，不反对扁平本身。
- Michi：owner-conflict #19、#20、#1。Krug 建议给完整网站的入口，与 UX-PH-01 冲突，按 owner 只查等价路径和可区分性。
- 规则：UX-PH-01、UX-PH-02、UX-PH-03、UX-PH-04、UX-A11Y-01；ST-02、ST-04、ST-21

### KRUG-P19 善意水库
> "Sometimes a single mistake can empty it. For instance, just opening up a registration form with tons of fields may be enough to cause some people’s reserves to plunge instantly to zero."

来源：https://uxpamagazine.org/do-you-trust-me-enough/ （UXPA 2012 经许可转载的 Krug 图文字；第 3 版在第 11 章，索引 pp.166–71）。
- 查：故意制造失败：断网、错 key、权限被拒、超长输入、粘贴带空格或换行的 key、带 ~ 的路径。每次 1 秒内在出错处出现反馈，写明什么失败、影响哪里，并给一个动作（UX-CT-03、ST-17）；草稿和已填内容不丢（UX-IN-04）；常见格式被规整而不是报错。没有下一步、输入被清空、只有「Please try again」没有原因、主文案是原始 JSON，即 fail。
- 注意：哪些事增减善意，这次只读到二手转述。
- Michi：#5、#4、#2 的张力：截断的旧回答无处找回会消耗善意，标 owner-conflict 待核，不建议推翻。
- 规则：UX-CT-03、UX-RV-01、UX-RV-04、UX-RV-05、UX-IN-04、UX-ST-01

### KRUG-P20 无障碍是可用性的一部分
> "Put a ‘Skip to Main Content’ link at the beginning of each page" ／ "Make all content accessible by keyboard. Remember, not everyone can use a mouse."

来源：https://www.webaxe.org/category/twitter/ （第 3 版 p181，二手）；http://ptgmedia.pearsoncmg.com/imprint_downloads/peachpit/peachpit/promo/Dont_Make_Me_Tipsheet.pdf （第 2 版清单）。
- 查：① 拔掉鼠标完成主任务（UX-A11Y-01）；② 每个输入框有程序可读的 label，不用 placeholder 代替；③ 正文和次要文字 ≥4.5:1，信息性图标 ≥3:1（TK-03、TK-06）；④ 有一步把焦点送到当前 pane 正文或 composer 的路径（多 pane 应用里 skip link 的对应物）；⑤ 标题紧贴它下面的内容。
- 注意：清单写于网页时代，照搬一个 skip 链接不对。
- Michi：读屏实测还没做（ux-guidelines.md:554）。UX-A11Y-07 定无障碍不做单独模式，与 Krug 一致。
- 规则：UX-A11Y-01–06；TK-03、ST-07

## 2026-11-28 已核实的 finding

行号见审查报告；用前在当前 HEAD 用 git grep 重新定位，已修的不再报。

| id | 原则 | 标题 | 类型·严重度 | 位置 | 截图 |
|---|---|---|---|---|---|
| KRUG-F01 | P13 | Run 行写 working/completed，抽屉写 Running/Done；workflow 卡显示 slug | violation·medium | `subagents/subagentPresentation.ts` SUBAGENT_TONE_LABEL、`backgroundWork/runNesting.ts` RUN_STATUS_WORD、`workflows/WorkflowRunCard.tsx` | d-agent-run-drawer |
| KRUG-F02 | P02 | node 仍在 @ 候选和 Trash 里 | violation·low | `mentionItems.ts`、`settings/TrashPane.tsx` | d-composer-mention、d-trash |
| KRUG-F03 | P02 | 已接受的改名有遗漏：waiting on you、By project、This conversation、Pages 首页叫 Home | violation·medium | `companion/CompanionToday.tsx`、`sidebar/SidebarChrome.tsx`、`BackgroundWorkDrawer.tsx`、`spaces/SpacesSidebar.tsx` | d-permission-card |
| KRUG-F04 | P19 | turn 失败只写 failed，主文案是原始 JSON 或 Failed to fetch | violation·medium | `MessageBlock.tsx` ErrorTail | d-turn-error、d-backend-lost-send |
| KRUG-F05 | P06 | ask_user 等你回答时活动行仍写 Working 并计时 | violation·medium | `PaneMessageList.tsx`、`AgentLineBlocks.tsx` | d-ask-user |
| KRUG-F06 | P09 | Always allow this tool 没说只对本 chat 生效，说明在按钮之后 | partial·low | `PermissionBanner.tsx` | d-permission-card |
| KRUG-F07 | P07 | 同一个审批同屏两套按钮 | partial·low | `AskUserNotice.tsx` | d-permission-card |
| KRUG-F08 | P19 | 后端不可达时 Web 和手机停在 Loading workspaces… | violation·low | `TerminalShell.tsx`；Electron 有失败页 `electron/main.ts` | d-backend-unavailable-16s |
| KRUG-F09 | P18 | 手机上纯图标控件没有长按名字 | violation·low | `ui/Popover.tsx` HoverTip、`index.css` 的 `.t-action-kbd` | m-composer |
| KRUG-F10 | P08 | 手机 Pages 顶栏两个同形的 +，动作不同 | partial·low | `Topbar.tsx` | — |
| KRUG-F11 | P11 | 「Click …」说明还藏在 title 和正文里 | violation·low | `manage/FolderList.tsx`、`multiModel/MultiModelRunCard.tsx` 等 7 处 | — |
| KRUG-F12 | P05 | 新建 workspace 对话框和侧栏空态仍是终端风格小写 | violation·low | `NewWorkspaceDialog.tsx`、`WorkspaceRow.tsx`、`state/commands.ts` | d-new-workspace-dialog |
| KRUG-F13 | P03 | Agent Run 行能点，却没有同族工具行的 › | partial·low | `subagents/SubagentRoster.tsx:193-210` 对比 `AgentLineBlocks.tsx:398` | d-workspace-panes |
| KRUG-F14 | P10 | 几句删了也不改变决定的字 | partial·low | `settings/AppearancePane.tsx`、`FirstRunSetup.tsx`、`pages/Digest.tsx` | d-digest-empty |
| KRUG-F15 | P06 | Scheduled 同屏两份列表两种顺序；连续失败看不出 | partial·low | `rail/AreaSidebars.tsx`、`pages/Scheduled.tsx`；consecutiveFailures 前端未读 | d-scheduled |
| KRUG-F16 | P03 | 新建页面对话框的复选框被拉成整行 | violation·low | `spaces/spaces.css` | d-pages-new-page-dialog |
| KRUG-F17 | P13 | 打开某个 Page 时侧栏不展开到它 | partial·low | `spaces/SpacesSidebar.tsx` | d-pages-page |
| KRUG-F18 | P20 | 没有一步把焦点送到单 pane composer 的键 | opportunity·low | `TerminalShell.tsx` 的 ⌃Tab 只在 ≥2 pane 时循环 | — |
| KRUG-F19 | P17 | B/A 只比图，不记按任务走一遍的前三个问题 | opportunity·low | DESIGN.md:54 | — |
| KRUG-F20 | P10 | Home 没有新 headline 时退回 Good evening | owner-conflict·low | `state/home/homeGreeting.ts` | d-home |
| KRUG-F21 | P02 | Digest、check-in、Pages upkeep、On your plate 偏 obscure | owner-conflict·low | docs/design/ux-guidelines.md:412 | d-today |
| KRUG-F22 | P13 | 深链落点和手机 chat 只显示标题 | owner-conflict·low | `PaneCaption.tsx` | m-chat |
