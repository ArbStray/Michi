# DOET：Don Norman《The Design of Everyday Things》修订版（Basic Books，2013）

## 读过什么（2026-11-28）

- 一手：作者网站的序言全文（https://jnd.org/preface-design-of-everyday-things-revised-edition/ ，逐章说明修订版改了什么）；作者网站书页的完整小节目录（https://jnd.org/books/the-design-of-everyday-things-revised-and-expanded-edition/ ）；ETH 图书馆收录的带页码目录（https://toc.library.ethz.ch/objects/pdf03/e03_978-0-465-05065-9_01.pdf ）。Google Books 只拿到元数据，书内搜索被验证码拦住。
- 二手：livelib 上读者从英文修订版逐字摘录的引文，不标页码，每条单独成页；Core77 逐字转引第 1 章 Feedback 一段；UX StackExchange 转引 p.31；作者的书外文章（jnd.org，2008–2019）；NN/g 文章；MIT 6.813 讲义。
- 局限：正文没有合法全文，引文页码多数未核。第 5 章 capture slip 的正文没读到，定义用 MIT 讲义。Wikipedia 上七阶段的文字出自 1988 版，Wikiquote 是 2002 版，两者只用来区分版本。
- 修订版的新内容：第 1 章加了 signifier，第 4 章把强制函数分成 lock-in 和 lock-out，第 5 章把 slip 分成 action-based 和 memory-lapse，第 6 章新写双钻。

每条原则的格式：引文、来源、查（pass/fail）、注意、Michi（与 owner 的张力）、相关规则。`#n` 指 [owner-decisions.md](owner-decisions.md) 的行。

## 原则

### DOET-P01 可发现性：看得出能做什么、现在处于什么状态
> "Discoverability. It is possible to determine what actions are possible and the current state of the device."

来源：读者摘录 https://www.livelib.ru/quote/42353326-the-design-of-everyday-things-don-norman （二手）；第 2 章 Seven Fundamental Design Principles，节起 p.71，引文页未核。
- 查：列出这个 surface 最常用的 5 个动作。静止截图（不悬停）里，每个动作要么有可见控件，要么在可见的 ⋯、右键或长按菜单里有同名项；只能靠悬停、手势或快捷键触发的动作数为 0。同一张截图读得出当前状态：运行、等待、完成、失败、停止，以及权限模式。
- 注意：可发现不等于常驻。作者认可「All operations can be discovered by systematic exploration of menus」（Norman & Nielsen 2010）。
- Michi：owner-conflict #1（只留图标）。悬停才出现的控件按 ST-04 另有菜单路径（docs/design/states.md:71），只查有没有同名菜单路径。
- 规则：UX-A11Y-01、UX-PH-02、UX-LR-01、UX-PD-03

### DOET-P02 意符必须看得见
> "Signifiers signal things, in particular what actions are possible and how they should be done. Signifiers must be perceivable, else they fail to function."

来源：https://www.livelib.ru/quote/42353301-the-design-of-everyday-things-don-norman （二手，第 1 章 Affordances、Signifiers 诸节，页未核）。序言也说「Signifiers are of far more importance to designers than are affordances」。
- 查：逐个可交互元素，任一项不满足即 fail：① 静止态至少有一个意符（图标、›、下划线、填充），无文字的图标对背景 ≥3:1（WCAG 1.4.11）；② 显示 pointer 光标的都可交互，可交互的都显示 pointer（ST-22，states.md:375）；③ 只有图标的控件在悬停和键盘 focus 时都出 HoverTip。
- 注意：意符可以靠缺席来表达（「Signifiers, not affordances」2008：空站台），所以正常时什么都不显示也成立，前提是失败时一定出现。说明文字不能代替意符。
- Michi：owner-conflict #1。作者 2015 年的书外文章说「Icon plus label is superior to icon alone or label alone」，按 owner 不建议加字，只查 focus 时 HoverTip 也出现、同一图标全局只有一个含义。
- 规则：UX-CT-01、UX-A11Y-01、UX-PH-02

### DOET-P03 常驻控件要么能用，要么说出为什么不能用
> "They are always visible, suggesting that they are always operative. True for three out of the four, but not for the menu button."

来源：Norman & Nielsen，Gestural Interfaces: A Step Backwards In Usability（2010），Misleading signifiers 一节，https://jnd.org/gestural-interfaces-a-step-backwards-in-usability/ （作者书外文章）。
- 查：列出常驻控件（composer 的权限和模型 chip、Topbar 按钮、选择条上的 Merge、Digest），在远程 workspace、归档树、不支持该能力的 runtime、Experimental 关闭等上下文里逐个按一次。每个要么生效，要么是 `aria-disabled`，并在一次悬停或 focus 内读到原因（ST-12，states.md:202）。点了 1 秒内没有任何变化即 fail；原生 `disabled` 让控件掉出 Tab 顺序，也 fail。
- 注意：为了不骗人而移除控件会破坏位置稳定，Michi 选的是灰显保留（UX-IN-02：选项集合不变）。
- Michi：UX-IA-10 已定「不做」（ux-guidelines.md:152-157），其差距行记的远程原因说明属于本条的已知违例，只记录。
- 规则：UX-RV-02、UX-IN-02、UX-IA-10

### DOET-P04 映射：控件挨着它影响的对象
> "Mappings. The relationship between controls and their actions follows the principles of good mapping, enhanced as much as possible through spatial layout and temporal contiguity."

来源：https://www.livelib.ru/quote/42353326-the-design-of-everyday-things-don-norman （二手，第 2 章，节起 p.71）。空间映射的实例见 https://jnd.org/floorplan-light-switches/ （修订版图 4.4、4.5）。
- 查：随机抽 5 个控件，凭位置就能说出作用对象才算 pass：① 控件与对象在同一容器（同一消息、同一 pane、同一行）；② 跨容器的控件（Topbar 上作用于聚焦 pane 的按钮）在目标处同帧给出可见变化；③ 位置键（⌘1–9、⌃Tab 顺序）与屏幕上 pane 的左右顺序一致；④ 复选框和它的标签在同一行。
- 注意：没有空间布局的命令不适用空间映射，交给 ⌘K。
- Michi：#18（新开 pane）离触发处远，只查新 pane 同帧获得焦点（UX-IA-11）。
- 规则：UX-IA-04、UX-IA-11、UX-IA-02

### DOET-P05 反馈即时，出现在动作处
> "some way of letting you know that the system is working on your request. …Feedback must be immediate: even a delay of a tenth of a second can be disconcerting."

来源：Core77 逐字转引修订版第 1 章 Feedback，https://www.core77.com/posts/91122/Bad-Button-Design-The-Verges-Science-Team-Learns-About-It-the-Hard-Way （二手，页未核）。
- 查：用 Playwright 量：① pointerdown 到按压态 ≤1 帧，`:active` 不受 hover 门控（ST-06，states.md:101）；② 直接操作从按键到首帧 ≤100ms；③ 结果或进度 1 秒内出现在被操作的控件上或旁边；④ 异步动作进行中再点不会重复提交（ST-13，states.md:215）；⑤ 超过约 10 秒的等待不能只剩一行静态文字。
- 注意：十分之一秒指「已收到」，不是任务完成。长任务的反馈是进度和步骤名。
- Michi：UX-ST-02 的交互预算是 400ms（ux-guidelines.md:174），比书宽 4 倍。分开量「按下的确认」（≤100ms）和「打开 ⌘K、切 pane 的首帧」（≤400ms），不改 400ms 预算。
- 规则：UX-ST-02、UX-ST-05、UX-AG-07

### DOET-P06 反馈适量、分轻重
> "All can become confusing, irritating, and life-endangering places because of excessive feedback, excessive alarms, and incompatible message coding. Feedback is essential, but it has to be done correctly. Appropriately."

来源：https://www.livelib.ru/quote/42353302-the-design-of-everyday-things-don-norman （二手，属第 1 章 Feedback，页未核）。
- 查：① 一次后台 turn 完成时，pane、侧栏、Topbar、OS 通知、声音里的醒目信号 ≤1 个，其余只留外围痕迹（UX-AT-04）；② 成功且结果已在原处可见时不出 toast（ST-17，states.md:286）；③ 同一事件的同一类提醒不在两处同时出现（如审批：pane 槽位加角落卡算两处）。
- 注意：适量不等于没有，原则 2 仍要求「full and continuous information about the results of actions and the current state」。只对没有后果的状态不显示。
- Michi：#5（同步零 UI）与本条一致，只查失败信号可靠。
- 规则：UX-AT-01、UX-AT-04、UX-ST-01、UX-IA-09

### DOET-P07 概念模型一致
> "Conceptual model. The design projects all the information needed to create a good conceptual model of the system, leading to understanding and a feeling of control."

来源：https://www.livelib.ru/quote/42353326-the-design-of-everyday-things-don-norman （二手，第 2 章，节起 p.71）。
- 查：三项全过才 pass：① 同一种关系（父子、branch、Merge、digest）在侧栏、Map、pane caption 三处图形和色相一致（UX-IA-02）；② 界面字符串（含 aria-label、toast）里没有实现词，`git grep -nE "plural\([^)]*'node'|'(Untitled|Archived) node'|'By project'" -- frontend/src ':!*.test.*'` 为 0 行（22b6be269 时 9 行）；③ 同一概念全 app 一个名字（§2.4），两个窗口开同一 thread，一处 Allow 后另一处同帧收起（UX-IA-09）。
- 注意：模型可以简化，但不能与行为矛盾。Merge 只限同一 thread，界面上就不能出现跨 thread 的 Merge 入口（`61f359e8d`）。
- Michi：owner-conflict #4（记忆整理不可见），只查条目可查可删。
- 规则：UX-IA-02、UX-IA-09、UX-CT-04、§2.4

### DOET-P08 系统映像：用户只能从看得到的一切推出模型
> "We cannot talk to the designer, so we rely upon whatever information is available to us … by the product website and instruction manuals. I call the combined information available to us the system image."

来源：修订版第 1 章 The System Image，p.31。UX StackExchange 转引 https://ux.stackexchange.com/questions/95472/what-is-meant-by-system-image ，与 ETH 目录「The System Image, 31」一致（二手）。
- 查：① docs/features 和 michi_docs 写的入口路径与界面字符串一致；② 抽 20 条工具调用，purpose 的动词与实际命令不符的为 0（UX-AG-06）；③ 错误文案里点名的 runtime、服务器与实际出错方一致（「Cannot reach Kiro」只能出现在 Kiro 上）。
- 注意：过时的文档等于界面说错话。不要因此加说明文字。
- Michi：#22（工具行只写 purpose），只抽查不符率。
- 规则：UX-SE-05、UX-AG-06、UX-LR-01

### DOET-P09 用七问走查一个流程
> "What do I want to accomplish? What are the alternative action sequences? What action can I do now? How do I do it? What happened? What does it mean? Is this okay? Have I accomplished my goal?"

来源：https://www.livelib.ru/quote/42353325-the-design-of-everyday-things-revised-and-expanded-edition-don-norman （二手，第 2 章图 2.7，节起 p.40）。
- 查：对审批、Merge、/compare、Scheduled、turn 失败这类流程逐问作答，每问都能从屏幕上读出答案、不靠记忆。7 问全答为 pass，记下答不上的那一问。agent turn 的第 5–7 问要在 turn 结束那一帧由回执或三段式失败回答（UX-ST-05、UX-CT-03）。
- 注意：七阶段是近似，perceive 和 interpret 常分不开（Bhat 等 2023，arXiv 2304.02822，引的是 2002 版）。不要把七问做成界面上的七步。
- Michi：#22。第 6–7 问由「对象 · 度量」回执承担（ux-guidelines.md:189）。
- 规则：UX-AG-02、UX-AG-05、UX-ST-05、UX-CT-03

### DOET-P10 执行侧给前馈，评估侧给反馈
> "On the execution side, provide feedforward information: make the options readily available. On the evaluation side, provide feedback: make the results of each action apparent."

来源：https://www.livelib.ru/quote/42376091-the-design-of-everyday-things-don-norman （二手，节和页未核）。
- 查：① 提交按钮写动作加对象或数量（「Delete 3 threads」），没有 OK 和 Confirm（ST-35，states.md:554）；② 会截断或删除的动作，提交前写出会删掉什么（编辑态已有「Replaces this message and everything after it」，同类动作都要有）；③ 拖拽一开始就分出合法和非法目标；④ 提交后 1 秒内结果出现在原处。
- 注意：前馈只写会改变决定的信息（UX-CT-01），常规可撤销动作不加预览层。
- Michi：与少字的张力已由 UX-A11Y-06 协调（ux-guidelines.md:561）。
- 规则：UX-AG-02、UX-RV-02、UX-A11Y-06

### DOET-P11 知识放在世界里，同时允许专家不看
> "Put the knowledge required to operate the technology in the world. Don’t require that all the knowledge must be in the head. Allow for efficient operation when people have learned all the requirements"

来源：https://www.livelib.ru/quote/42376091-the-design-of-everyday-things-don-norman （二手）；主题见第 3 章，节起 p.74。
- 查：① 只有快捷键或手势的命令，在 ⌘K 或菜单里都有同名入口，孤儿命令数为 0；② 低频功能（Scheduled、Merge、Pages 数据库、Settings）从可见入口就能完成（UX-PD-03）；③ 同一命令在菜单、HoverTip、⌘K 显示同一个键。
- 注意：作者明确允许专家不看界面上的知识，不能据此给高频路径加说明；低频操作则要靠界面上的知识。
- Michi：#14 与 #1。高频处与 owner 一致；低频处与「只留图标」冲突，按 owner 只查 HoverTip 可得。
- 规则：UX-PD-03、UX-IN-06、UX-IA-07、UX-LR-02

### DOET-P12 约束先于报错
> "Use the power of natural and artificial constraints: physical, logical, semantic, and cultural. Exploit the power of forcing functions and natural mappings." ／ "tell me before I enter it, not afterwards."

来源：前半 https://www.livelib.ru/quote/42376091-the-design-of-everyday-things-don-norman （二手，第 4 章，节起 p.125）；后半 Norman，Error Messages Are Evil（2014），https://jnd.org/error-messages-are-evil/ （书外文章）。
- 查：表单和拖拽四项全过：① 不合法的选项在选之前就不可选，且读得到原因（`aria-disabled` 加原因，ST-12）；② 选项集合不随上下文增减（不支持的项灰显加原因，不移除，UX-IN-02）；③ 输入格式要求在输入前可见，提交后才报格式错即 fail；④ 出错时已输入内容保留（UX-IN-04）。
- 注意：只在规则明确时加约束（NN/g slips：「in cases where there are clear rules」）。
- 规则：UX-RV-02、UX-IN-02、UX-IN-04、UX-A11Y-06

### DOET-P13 强制函数：lock-in、lock-out、interlock
> "The elaboration of forcing functions into two kinds: lock-in and lock-out."

来源：序言第 4 章部分，https://jnd.org/preface-design-of-everyday-things-revised-edition/ （一手）；第 4 章 Constraints That Force the Desired Behavior 下有 Interlocks、Lock-ins、Lock-outs 三节，节起 p.141。
- 查：① lock-in：有未发送草稿或运行中 turn 时关 pane、窗口或退出，重开后草稿原样恢复，运行中的 turn 不被静默取消（AGENTS.md：断开连接不等于取消）；② lock-out：清空 Trash、删 workspace 这类不可逆动作要一个单独、不在高频位置、没有快捷键的动作（UX-RV-06），进入危险模式后状态常显；③ interlock：前置条件不满足时（如 Merge 少于 2 个 chat）不可执行并说明原因。
- 注意：频繁的强制步骤会被习惯化（MIT 6.813 讲义），只用于不可逆或代价大的转换。正文只读到目录和序言。
- Michi：owner-conflict #3（YOLO 全部放行），只查 YOLO chip 的独有图形和危险色。
- 规则：UX-RV-06、UX-IN-04、UX-IN-02、UX-AG-01

### DOET-P14 熟练者更容易 slip：高频路径按「注意力不在」来设计
> "An interesting property of slips is that, paradoxically, they tend to occur more frequently to skilled people than to novices. Why? Because slips often result from a lack of attention to the task."

来源：https://www.livelib.ru/quote/42376085 （二手，第 5 章 Slips and Mistakes 一带，节起 p.170）。
- 查：列出每天用 10 次以上的路径（发送、分支、切 pane、审批、Stop、Today 的 Done）。每一步误按后 1 步内可撤销或无害即 pass；误按就不可逆、又在高频位置即 fail。
- 注意：不要给高频动作加确认，会被习惯化；用可撤销代替。
- Michi：一位专家、高频使用，正是 slip 高发的情形。可撤销的不确认（ST-Q8）与本条一致，前提是撤销真的覆盖到（见 P19）。
- 规则：UX-RV-01、UX-RV-06、UX-IN-06

### DOET-P15 capture slip：高频序列不和危险序列共用开头
> "A capture slip occurs when a person starts executing one sequence of actions, but then veers off into another (usually more familiar) sequence that happened to start the same way."

来源：MIT 6.813 Spring 2016 Reading 5: Safety（Rob Miller 讲义原文，不是书中原文），https://web.mit.edu/6.813/www/sp16/classes/05-safety/ 。修订版对应第 5 章 Capture Slips，正文未读。
- 查：列出共用同一前缀的命令组（同一键、同一菜单开头、同一手势起点）。组内后果差别大时，pass 条件是第一步就不同，或后果大的那个可撤销。实例：composer 里 ↩ 发送、⌘↩ 分支、⌥↩ steer、⇧↩ 换行共用 Enter（`frontend/src/components/MentionEditor.tsx:849-893`），逐个记下误按的后果。
- 注意：共用前缀也是一致性的好处，只有组内后果差别大才是问题。
- Michi：#19（Today 按滑动长度分叉）有 Undo 兜底，按 owner。
- 规则：UX-IN-06、UX-RV-06、UX-PH-02

### DOET-P16 description-similarity：用途不同的控件要看起来不同
> "a description that usually suffices may fail when the situation changes so that multiple similar items now match the description. Description-similarity errors result in performing the correct action on the wrong object."

来源：https://www.livelib.ru/quote/42376086 （二手，第 5 章 Description-Similarity Slips，页未核）。
- 查：① 危险项与相邻的高频项至少在 2 个维度上不同（分组或分隔线、颜色、图标、文字），且在菜单最后一组（UX-RV-06）；② 不可撤销的动作不与高频安全动作同尺寸、同色、紧挨着（如 Retry 紧挨 Copy）；③ Undo toast 和批量动作写明对象（UX-RV-01）；④ 灰度截图仍能分出运行、等待、完成、失败、停止（UX-ST-07）。
- 注意：与「同类元素完全一致」不冲突：同类同形，异类异形。
- Michi：#1。图标按钮只靠图形区分，只查相邻图标不相近、无障碍名称能区分（UX-A11Y-02）。
- 规则：UX-RV-06、UX-RV-01、UX-ST-07、UX-A11Y-02

### DOET-P17 mode error：能去掉的模式就去掉
> "In many cases, modes are not necessary and a human-centered design effort could eliminate them. When they are necessary, it isn’t difficult to make the mode status clear and obvious"

来源：Norman，Human Error? No, Bad Design（2014），https://jnd.org/human-error-no-bad-design/ （书外文章，指向修订版第 5 章）。
- 查：列出所有模式：权限模式、编辑重发态、临时对话、归档只读、Experimental，以及同一位置随状态换含义的按钮（composer 主按钮有 Send、Stop、Send next；失败 turn 的 Retry、Resume、Check original turn 在它自己的失败行上，主按钮不再变）。每个模式在注意焦点处至少有 2 个信号（颜色加图形或文字），Esc 可退出。同一键或同一位置在两种模式下效果不同、焦点处又没有信号即 fail；会停止工作的控件（Stop）因为别的状态而从原位消失也 fail。
- 注意：按住修饰键的 quasimode 能避免 mode error，但更难发现（NN/g Modes 2019）。
- Michi：composer 里 plain Enter 在代码块里换行，在列表、引用、标题里发送（`frontend/src/components/MentionEditor.tsx:884-888`），不是 owner 决定，可以实测。
- 规则：UX-IN-02、UX-RV-03、UX-ST-02、UX-AG-07

### DOET-P18 出错就改系统：slip 与 mistake 各用对的药
> "When people err, change the system so that type of error will be reduced or eliminated. When complete elimination is not possible, redesign to reduce the impact."

来源：https://www.livelib.ru/quote/42376084 （二手，第 5 章）；slip 与 mistake 的分类见序言。
- 查：对日志或反馈里重复出现的错误（发错 workspace、在错的 pane 发送、Merge 被拒），修复必须是设计改动（约束、默认值、可见状态），新增的说明文字或提示弹窗为 0 才 pass。memory-lapse 类：打断多步流程（切 pane、锁屏）后回来，已填的值和所在步骤保留（UX-IN-04、UX-IA-08）。mistake 类转去查 P07。
- 注意：故意违规不适用设计改动（第 5 章 Deliberate Violations，正文未读）。先有数据再改。
- Michi：单用户样本少，扩展功能前先查使用量（AGENTS.md:23）。
- 规则：UX-IN-04、UX-IA-08、UX-CT-03

### DOET-P19 为错误而设计：可撤销优先，确认只给不可逆
> "Assume that every possible mishap will happen, so protect against them. Make actions reversible; make errors less costly."

来源：https://www.livelib.ru/quote/42376090 （二手，第 5 章；Designing for Error 节起 p.198）。
- 查：给每个破坏性动作分类。可撤销的：立即执行，给写明对象的 Undo，toast 过期后 ⌘Z 和 Trash 仍能恢复。不可逆的：confirmDialog，按钮写动作名，初始焦点不在危险按钮上（ST-35）。fail 有两种：可撤销的动作前弹确认；不可逆的动作既不确认也不能撤销。`git grep -n "confirmDialog(" -- frontend/src ':!*.test.*'` 列出所有确认，新增的每一处都要是不可逆动作。移到 Trash 前的确认 confirmMoveThreadsToTrash 已由 `9adcd434c` 删除，`docs/design/states.md:568` 还写着「5 today」，是过时文字。
- 注意：撤销本身也要说清撤销的是哪一步（UX-RV-01 的 undoTarget）。
- Michi：owner-conflict #2（原节点截断）。只查编辑态有两个信号、「先 Branch 再改」的路径可见；手机没有 ⌘Z，见 #7。
- 规则：UX-RV-01、UX-RV-03、UX-IN-05、UX-PH-04

### DOET-P20 先找对问题，再找对答案（双钻）
> "The Design Council divided the design process into four stages: “discover” and “define” — for the divergence and convergence phases of finding the right problem, and “develop” and “deliver” — for the divergence and convergence phases of finding the right solution."

来源：https://www.livelib.ru/quote/42376098 （二手，第 6 章 The Double-Diamond Model，节起 p.220）。
- 查：对新的 UI 提案（PR 或 mock）查三项，缺证据或只有一个方案即 fail：① 方案前写了观察到的问题证据（data.db 计数、日志、截图）；② 至少两个方案，各有 390 和 1440 的 B/A（DESIGN.md:54）；③ 写明对照了哪条 owner 决定。
- 注意：作者在同一章承认现实「doesn’t really work that way」，预算会压缩发散。
- Michi：AGENTS.md 要求先给「keep as is」或最小改动（AGENTS.md:23），两者一致的是先确认真实问题。
- 规则：无（流程要求在 AGENTS.md Working practices 和 DESIGN.md 的 B/A 清单）

## 2026-11-28 已核实的 finding

行号是审查时的（fe9b3895d；之后 22b6be269 只动了 composer 工具栏几个文件）。用前在当前 HEAD 用 rg 重新定位，已修的不再报。

| id | 原则 | 标题 | 类型·严重度 | 位置 | 截图 |
|---|---|---|---|---|---|
| DOET-F01 | P17 | 回复中一打字 Stop 就变成 Send next，Stop 没有别的入口 | violation·medium | `PaneComposerActions.tsx`、`PaneComposerActions.test.tsx`（「Typing during the reply turns Stop into Send next」）、`state/commands.ts` 无 Stop | d-composer-queued-crop |
| DOET-F02 | P19 | 编辑重发和 Retry 截断后无法恢复 | owner-conflict·medium | `chatStore.tsx` trimForRerun、`chatReducers.ts` | — |
| DOET-F03 | P16 | Retry 每条消息都有、紧挨 Copy，一键截断且没有前馈 | violation·medium | `PaneMessageList.tsx` onRetry、`MessageBlock.tsx` 操作条和 user-edit-footer | d-workspace-panes |
| DOET-F04 | P03 | 流式时权限、模型 chip 用原生 disabled，不说原因 | violation·low | `TPane.tsx`、`ComposerPermissionControl.tsx`、`ComposerModelTrigger.tsx` | d-workspace-panes |
| DOET-F05 | P06 | 可见未聚焦 pane 的审批，角落卡重复出现并盖住内容 | partial·low | `AskUserNotice.tsx` 只排除聚焦 pane | d-permission-card |
| DOET-F06 | P07 | waiting on you 与 Needs you 并存；Trash、Archived 写 node | partial·low | `CompanionToday.tsx`、`TrashPane.tsx`、`ArchivedPane.tsx` | d-today、d-trash |
| DOET-F07 | P09 | turn 失败只写 failed 加原文；ACP 系 runtime 出错都写成 Kiro | violation·medium | `MessageBlock.tsx:1681-1686`、`:1799-1812`；`backend/src/agents/chatHub.ts` | d-turn-error、d-backend-lost-send |
| DOET-F08 | P05 | 后端不可达时 16 秒以上只有「Loading workspaces…」 | partial·low | `TerminalShell.tsx`、`workspacePersistence.ts` | d-backend-unavailable-16s |
| DOET-F09 | P02 | 消息操作图标用原生 title，键盘 focus 时没有提示 | partial·low | `MessageBlock.tsx` 操作条 | — |
| DOET-F10 | P04 | Create a page 的复选框被拉成整行，与标签上下分开 | violation·low | `spaces/spaces.css` 的 `.spaces-modal input` 与 label | d-pages-new-page-dialog |
| DOET-F12 | P12 | 权限菜单删掉不支持的模式，YOLO 与 Trust 同组且不标危险 | violation·low | `ComposerPermissionControl.tsx` 的 choices 过滤 | — |
