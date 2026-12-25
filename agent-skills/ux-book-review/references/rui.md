# RUI：Adam Wathan、Steve Schoger《Refactoring UI》（2018）

## 读过什么（2026-11-28）

- 一手：官网完整目录（50 章及起始页码）和首页摘录（https://www.refactoringui.com/ ）；官网免费预览四章：Labels are a last resort、Line-height is proportional、Building Your Color Palette、Supercharge the defaults。
- 二手：作者在 Medium 的两篇文章（7 Practical Tips for Cheating at Design；Redesigning Laravel.io）；CSS Day 2019 演讲的听众笔记（ynotdraw gist）；读书笔记（manikandanraji gist、Mohit Khare、velog 系列 7 篇、Azeez 摘要、Debbie 的 substack）。
- 局限：全书付费，正文只读到四章预览，其余靠作者文章和读者笔记。RUI 面向营销页和普通 SaaS，Michi 是高密度的专家工作台：「先给太多留白」是做设计的方法，不是成品要稀疏。
- 不采纳（`docs/design/ux-guidelines-sources.md:509-512`）：宽栏行高加到 2；确认框一律大红实心（深色配色按 TK-Q5 用浅红底红字）；选中项加粗（违反 ST-23）；流内卡片用阴影区分（违反 TK-24）；降低文字透明度做弱化（ST-05、TK-27 都禁止，作者演讲也说「Don't reduce opacity - it'll look washed out」）；营销页式的装饰（bullet 换图标、放大引号、装饰背景、空状态插图）。

Michi 的视觉规则已比 RUI 细（DESIGN.md 的 TK 表），所以这份表主要拿来找「档位太密、配方太多、层级只靠字号」这类问题，而不是补体系。格式同 [doet.md](doet.md)。`#n` 指 [owner-decisions.md](owner-decisions.md) 的行。

## 原则

### RUI-P01 先做功能，细节后定，先用灰度
> "Instead of starting with the shell, start with a piece of actual functionality. … By designing in grayscale, you’re forced to use spacing, contrast, and size to do all of the heavy lifting."

来源：https://gist.github.com/manikandanraji/00a7933e9eb3e88d5d5dd6acfb9fdc4a （二手笔记，Starting from Scratch，p.7、p.10）。
- 查：1440 和 390 截图加 `html{filter:grayscale(1)}`（Playwright `addStyleTag`）。去色后仍能一眼指出三样：等你回答的卡或错误、当前项、唯一的主按钮；任一样只能靠色相找到即 fail。B/A 的 After 只改功能内容区，不在同一个 B/A 里重做 pane 外壳或顶栏。
- 注意：灰度只是检查用的滤镜，成品照用状态色（TK-05）。
- Michi：B/A 用 dev 上的真组件和 token（DESIGN.md:54），低保真草图阶段不适用。
- 规则：UX-VS-01、UX-ST-07、UX-A11Y-03

### RUI-P02 限制选择：小决定从预定义体系里取
> "Look for opportunities to introduce new systems as you make new decisions, and try to avoid having to make the same minor decision twice."

来源：https://gist.github.com/manikandanraji/00a7933e9eb3e88d5d5dd6acfb9fdc4a （二手，Limit your choices，p.24）。
- 查：对 diff 跑 DESIGN.md 的自检 grep（DESIGN.md:58 起）。新增的 font-size、padding、margin、gap、radius、shadow、颜色全是 token 或密度变量；同一组件里同一属性用到的不同值，个数不超过对应 token 的档数；需要新值就加进 docs/design/tokens.md 的表，不写单点字面量。
- 注意：档位定得太密等于没有体系（见 P10、P13、P15）。
- 规则：UX-VS-07；TK-01、TK-02、TK-10、TK-17、TK-20、TK-24

### RUI-P03 层级不只靠字号：用颜色和字重
> "Instead of leaving all of the heavy lifting to font size alone, try using color or font weight to do the same job. … Similarly, two font weights is usually enough for UI work"

来源：https://medium.com/refactoring-ui/7-practical-tips-for-cheating-at-design-40c736799886 §1（作者文章，二手；书中 Size isn't everything，p.32）。
- 查：一行或一张卡里，主次文字至少差一档颜色（`--term-fg` 对 `--term-mid` 或 `--term-muted`）或一档字重。只差一级 `--fs`（13 对 12px，同色同重）即 fail。同一 surface 上承载信息的文字色不超过 3 档（fg、mid、muted），faint 只给不承载信息的记号。
- 注意：ST-23 规定状态变化不改字重，字重只表达静态层级。
- Michi：Michi 有 400/500/600 三档（TK-12 已记为冲突并选定）。9–14px 每档只差 8–11%，单靠字号区分主次尤其不可靠。
- 规则：UX-VS-01、UX-VS-07；TK-04、TK-10、TK-12

### RUI-P04 彩色底上不用灰字，不用透明度弱化
> "Making the text closer to the background color is what actually helps create hierarchy, not making it light grey."

来源：https://medium.com/refactoring-ui/7-practical-tips-for-cheating-at-design-40c736799886 §2（二手，p.36）；翻转对比见 https://velog.io/@yhc-key/Refactoring-UI05 （p.142）。
- 查：在任何彩色或染色的底上（`--term-*-f` 状态底、accent 按钮、`--sel-bar-bg`、toast、危险按钮），次要文字用该色相的 text token 或那块底自带的 -mid/-muted，不用 `--term-muted`、`--term-mid`，不用 `opacity`。devtools 量对比度 ≥4.5:1，不取整。`git diff dev...HEAD -U0 -- frontend/src | grep -nE '^\+.*opacity: ?0\.'` 列出新增的透明度，落在文字上的每一处都要量。
- 注意：翻转对比（浅色底配深色字）是 RUI 的做法，深色配色的危险按钮（TK-Q5）正是这样，判 pass。
- Michi：用户能选 46 种 palette × accent 组合，Michi 用计算出的配对代替逐块手挑（accentButtonFor，TK-04）。
- 规则：TK-04、TK-05、TK-27、TK-Q5

### RUI-P05 弱化周围来突出重点；整行可点的列表不上色
> "Tip: Instead of making text darker or bolder to emphasize it, try de-emphasizing the surrounding text by making it thinner or lighter."

来源：https://medium.com/refactoring-ui/redesigning-laravel-io-c47ac495dff0 （二手，De-emphasize to emphasize p.39、Not every link needs a color p.109）。
- 查：① 突出当前项、焦点 pane、等你的卡时，改动落在其余元素上（未聚焦 pane 的 recede 层），目标本身不改字重、不加框（ST-23）；② 1440 截图加 4px 模糊，只剩 UX-VS-01 的第 ① ② 层可分；③ 侧栏、⌘K、Today 这类整行可点的列表，行标题用 `--term-fg` 或字重，不用 accent，重复出现在每张卡上的同一个词不上色；④ 未聚焦 pane 的 muted 字在 recede 底上按 Settings 里 Dim 的最大值仍 ≥4.5:1。
- 注意：弱化不能跌破对比下限，承载信息的文字不能降到 `--term-faint`。
- Michi：与「外围优先、平静」（P4）同向；风险在 Dim 的强度由用户设置决定。
- 规则：UX-VS-01、UX-AT-04

### RUI-P06 标签是最后手段
> "When you're able to combine labels and values into a single unit, it’s much easier to give each piece of data meaningful styling without sacrificing on clarity."

来源：https://www.refactoringui.com/previews/labels-are-a-last-resort （一手预览，p.41）。
- 查：行、卡片、回执、Today、看板卡里「X: 值」的写法为 0（规格表和 Settings 除外），值本身带单位或格式（3 tasks、2h、+12 −3）。确需标签的地方，标签小一档或用 muted，值用 fg。用户在扫标签找东西的地方（Settings 的设置名、参数表）反过来：标签深、值略浅。
- 注意：原文第一句说这条不管表单（「this isn't about forms」），输入框仍要有 label（WCAG 3.3.2）。
- Michi：#1 管的是控件。对数据，RUI 是靠值的格式省掉标签，不是换成图标。
- 规则：UX-VS-04、UX-CT-01

### RUI-P07 视觉层级与文档层级分开
> "Tip: In an application UI, don’t blindly choose the size of your headings based on hierarchy without considering content priority."

来源：https://medium.com/refactoring-ui/redesigning-laravel-io-c47ac495dff0 （二手，Separate visual hierarchy from document hierarchy，p.46）。
- 查：应用页（Settings、Scheduled、Trash、Branches、Pages 数据库、Today、Home 分区）的页面标题 ≤ `--fs-4xl` 22px，且不是页里最抢眼的元素。区块标题当标签用：`--fs-xs` 或 `--fs-sm`、`--term-muted`、500，桌面句首大写（owner 2026-12-22，手机仍全大写），不比它下面的行标题大。DOM 用 h2、视觉上是 13px 的灰色小字，判 pass。
- 注意：文档型内容（Pages 文档、消息里的 Markdown 标题）按文档层级。
- Michi：Home 的 28px 问候和 36px hero 标题是 owner 定的展示文字（m:6pv1，TK-10），不缩小。
- 规则：TK-10、TK-15

### RUI-P08 平衡字重与对比
> "To reduce contrast, give icon a softer color … Works like a counter balance - heavier elements feel lighter even though the weight hasn't changed"

来源：https://gist.github.com/ynotdraw/9351627d7509cc35813eeac4245cab3b Tip #5（演讲听众笔记，二手；p.48）。
- 查：图标和文字在同一行时，图标比旁边文字低一档颜色（文字 fg，图标 mid 或 muted；不承载信息的空闲图标 faint）。实心或粗描边图标不用 fg 跟 400 字重的文字并排。承载信息的图标 ≥3:1。1px 线太淡时，先在 TK-23 允许的 1.5px 或 2px 角色里加宽，不把颜色加深到 `--term-line-s` 以上。截图上图标不比同行文字先被看到。
- Michi：#1 后很多图标旁没有文字，不能一律压到 faint。
- 规则：UX-VS-01；TK-04、TK-19、TK-23

### RUI-P09 动作金字塔：一处一个主动作
> "Every action on a page sits somewhere in a pyramid of importance. Most pages only have one true primary action … Save the big, red, and bold styling for when that negative action actually is the primary action"

来源：https://medium.com/refactoring-ui/7-practical-tips-for-cheating-at-design-40c736799886 §7（二手，Semantics are secondary，p.52）。
- 查：每个对话框、卡片、sheet、表单区里 `variant="primary"` ≤1 个；次要动作 secondary，第三级 ghost 或文字按钮（`frontend/src/components/ui/controls.tsx` 的四种 variant 对应金字塔）。破坏性动作不是主动作时用 secondary 或 ghost 加危险文字色，不用实心红；只有破坏性动作本身就是主动作时才用 `<Button variant="primary" danger>`。拒绝组与允许组要用间距分开（组间距大于组内）。
- 注意：一个 pane 里并排几张卡都有主按钮时会互相抢，同屏只突出需要你的那一张。
- 规则：UX-CT-02、UX-RV-06、UX-VS-07、UX-AG-02；ST-35、TK-05

### RUI-P10 留白先给多再减；间距档彼此拉开 ≥25%
> "If you want your system to make sizing decisions easy, make sure no two values in your scale are ever closer than about 25%."

来源：https://mohitkhare.com/blog/notes-refactoring-ui/ （二手，p.56、p.60）。
- 查：① 同一组件里表达不同关系的两个间距（组内与组间、label 到字段与字段到下一组）比值 ≥1.25：8/12、12/16、16/20 pass，10/12、20/22、22/24 fail；② 新加间距优先从 4、6、8、12、16、20、24、32、40、48、64 里取；③ 低频界面（Settings、Scheduled、对话框、空状态）的 B/A 先给大间距再收，高频界面按专家密度（UX-PD-03）。
- 注意：RUI 自己在 Laravel.io 里为开发者把侧栏压紧了（「Technical audiences love the density」）。25% 管的是在几个档之间做选择，表达同一关系的重复间距可以相等。
- Michi：TK-17 允许 2–24px 的每个偶数，相邻只差 8–10%。DESIGN.md 优先，本条只当评审启发，不建议改 TK-17。
- 规则：UX-PD-03、UX-VS-02；TK-17

### RUI-P11 用间距分组，少用边框
> "…using too many of them can make your design feel busy and cluttered. … If the margin below the label is the same as the margin below the input, the elements in the form group won’t feel obviously “connected”."

来源：https://www.refactoringui.com/ （一手首页摘录，Use fewer borders p.206）；https://medium.com/@azeezbasitopeyemi/summarizing-the-first-3-chapters-of-refactoring-ui-book-by-adam-wathan-and-steve-schoger-12ccbc305826 （二手，Avoid ambiguous spacing p.83）。
- 查：在截图上量像素：① label 到自己字段的距离小于字段到下一个 label，比值 ≥1.5 更稳；② 同一行里分属两组的按钮（拒绝 | 允许），组间距大于组内距；③ 回执、工具组、follow-up 离自己那条回复比离下一条近；④ transcript 里上一条回答底到用户气泡顶，大于用户气泡底到它的回答顶（按 token 推算 compact 下是 24/28px，与 `frontend/src/index.css` 里的注释相反，要截图实测）；⑤ 已有底色差的相邻区域不再加边框，同一条边界只用一种手段（ST-26）。
- 注意：浮层叠在颜色相近的内容上，要 hairline 加阴影（TK-23）。
- Michi：owner-conflict #27（ask 卡 v2 语法）。owner 已朝这个方向定过：Page Pane 去掉纸张和边框（m:lrv1）、弹窗只留外投影（#26）。
- 规则：UX-VS-02；TK-23、TK-24、ST-26

### RUI-P12 宽度按内容需要：段落每行 45–75 字符
> "For the best reading experience, make your paragraphs wide enough to fit between 45 and 75 characters per line."

来源：https://mohitkhare.com/blog/notes-refactoring-ui/ （二手，Keep your line length in check，p.99）。
- 查：1440 下，Settings 说明、对话框正文、notice、空状态句子、Scheduled 描述、权限卡说明这类多行 chrome 文字，最长一行 45–75 个拉丁字符（截图上数，或用 getClientRects 每行宽度除以平均字宽）。ModalShell 默认 480px（`frontend/src/components/ui/ModalShell.tsx`）在 12px 下约 70 字符，pass。表单控件不随窗口拉满。
- 注意：45–75 按拉丁字符算，中文每行字数另算。
- Michi：owner-conflict #6：transcript 正文列不在检查范围。Pages Home 这类「像对话一样读」的页面是否沿用 #6，要先问 owner。
- 规则：UX-VS-03（方向相反）

### RUI-P13 字号手工定档；字距随字号和大小写调
> "it's not uncommon to find that every pixel value from 10px to 24px has been used in the UI somewhere. … Tip: When using all-caps, increase the letter-spacing a bit to improve legibility."

来源：https://velog.io/@yhc-key/Refactoring-UI04-6dgztw94 （二手，p.88、p.115）；https://medium.com/refactoring-ui/redesigning-laravel-io-c47ac495dff0
- 查：① devtools 抽查 chrome 文字的计算 font-size 落在 {9,10,11,12,13,14,16,18,22,28,36}px 里，diff 里没有字面 px（TK-10）；② 用相邻两档区分主次时（12/13、13/14px），必须同时差一档颜色或字重；③ `.prose` 里用 em 的地方，嵌套列表和引用不出现档外的零碎字号；④ 全大写用 `--ls-caps-wide`，≥22px 标题用 `--ls-tight`，其余为 0（TK-14）。
- 注意：RUI 的手工档小端相邻也只差 11–17%；25% 那条管间距，不管字号。
- Michi：9、10、11px 三档比 RUI 最小的 12px 还小，是高密度 chrome 的选择（TK-10 冲突 1 已记），不建议改档。
- 规则：TK-10、TK-14、TK-15

### RUI-P14 行高随字号反比、随行长正比；混排字号按基线对齐
> "Line-height and font size are inversely proportional — use a taller line-height for small text and a shorter line-height for large text."

来源：https://www.refactoringui.com/previews/line-height-is-proportional （一手预览，p.105）；基线对齐见 https://mohitkhare.com/blog/notes-refactoring-ui/ （p.102）。
- 查：① 对照 TK-13 的表：字号越大行高越小，新代码的行高不在表里即 fail；② 同一行并排两种字号（标题加元数据、计数加单位、标题加时间戳）时，容器用 `align-items: baseline`，截图上两段文字底边齐平；新加的混排行默认写成 center 的要查。
- 注意：只有一种字号的行、带图标的行，center 是对的。
- Michi：owner-conflict #6：RUI 说宽栏「might need a line-height as tall as 2」，owner 定行高不再加大，保持现状。
- 规则：UX-VS-03；TK-13

### RUI-P15 色阶预先定义，不在使用处临时调深浅
> "don’t get clever using CSS preprocessor functions like \"lighten\" or \"darken\" to create shades on the fly. That’s how you end up with 35 slightly different blues that all look the same."

来源：https://www.refactoringui.com/previews/building-your-color-palette （一手预览，p.129）。
- 查：diff 里每个新的 `color-mix(` 都对得上 TK-08 的配方表（docs/design/tokens.md:255 起）。统计每个基色用了几种混合比例，只减不增：

  ```bash
  for t in accent fg line danger; do printf "%s " $t; git grep -hoE "color-mix\(in srgb, var\(--term-$t\) [0-9.]+%" -- 'frontend/src/*.css' 'frontend/src/*.ts' 'frontend/src/*.tsx' ':!*.test.*' | sort -u | wc -l; done
  ```

  22b6be269 的结果是 accent 26、fg 25、line 12、danger 14。比例种数只是代理指标。
- 注意：RUI 也说「Trust your eyes, not the numbers」，可以微调已有档，别经常加新档。
- Michi：用户可换强调色，accent 一系必须运行时算（TK-04），检查落在「配方有几种」。
- 规则：TK-02、TK-08

### RUI-P16 灰要有色温，两端加饱和度
> "pure greys can make a UI look dull and unnatural … If working with HSL, increase saturation for the lighter and darker shades to maintain a consistent temperature; otherwise, they'll look washed out"

来源：https://gist.github.com/ynotdraw/9351627d7509cc35813eeac4245cab3b Tip #14（二手，p.139）。
- 查：用 HSL 量每个 palette 的灰阶（bg、alt、alt2、line、lineS、faint、muted、mid、fg，在 `frontend/src/components/terminal/tokens.ts`）：色相相差 ≤15°，两端饱和度不低于中段。同一 palette 里底面纯灰、文字暖色即 fail。
- 注意：灰的色温要跟主色协调；对比度下限优先于色温。
- Michi：owner-conflict #25（White、Black 纯中性灰）。Gruvbox 的 #282828 是原配色的底色，属于它的身份。
- 规则：TK-03

### RUI-P17 不只靠颜色
> "try relying on contrast. it's much easier for someone who's colorblind to tell the … difference between light and dark than it is for them to tell the difference between two distinct colors."

来源：https://velog.io/@yhc-key/Refactoring-UI05 （二手，Don’t rely on color alone，p.146）。
- 查：① 去色截图里运行、等你、完成、失败、未读、「马上要处理」仍能分辨，每种状态都有字形、文字或明度差（UX-ST-07）；② 同一位置的状态色两两之间，在 `frontend/src/components/terminal/tokens.test.ts` 的色盲模拟下 CIEDE2000 ≥8；③ 图表（成败点阵、ContextRing、多模型条形）除颜色外还有形状、位置或标签。
- 注意：纯装饰的颜色不需要冗余手段。
- Michi：owner-conflict #29（未读条三色同形），可建议拉开明度。
- 规则：UX-ST-07、UX-A11Y-03

### RUI-P18 深度：光从上方来，越高阴影越大
> "Instead of using large blur and spread values to make box shadows more noticeable, add a vertical offset. … Large shadows are great for modal dialogs"

来源：https://medium.com/refactoring-ui/7-practical-tips-for-cheating-at-design-40c736799886 §3（二手，p.150）；https://mohitkhare.com/blog/notes-refactoring-ui/ （p.158）。
- 查：① 浮起的面用 TK-24 对应级别的 token，阴影都有正的 y 偏移；② 级别越高 y 偏移和模糊越大（比较 `--term-float-shadow`、`--ui-popover-shadow`、`--ui-tooltip-shadow`、modal 的值）；③ 深色 palette 里浮起的面比页面亮（TK-03）；④ 内凹的面（深色 composer 的井）上沿暗、下沿亮；⑤ 流内卡片静止时无阴影。
- 注意：「Don't get carried away」，不做拟物。
- Michi：owner-conflict #26（弹窗去掉顶部高光）。Michi 的阴影级别按 surface 类型定，不按 z 高度。
- 规则：UX-VS-02；TK-03、TK-24、TK-25

### RUI-P19 把默认件做好：选中态用品牌色，用强调边线
> "Just using one of your brand colors for the selected states instead of the browser defaults is often enough to take something from feeling boring to feeling polished and well-designed."

来源：https://www.refactoringui.com/previews/supercharge-the-defaults （一手预览，p.192）；强调边线见 https://medium.com/refactoring-ui/7-practical-tips-for-cheating-at-design-40c736799886 §6。
- 查：① 原生复选框和单选按 ST-28 带 `accent-color: var(--term-accent)`（docs/design/states.md:31），截图里没有浏览器默认蓝（#0075ff）；② 自绘的勾照 `.settings-history__check`（`frontend/src/components/terminal/pages/settings/history.css:159-173`）：填 `--term-accent-btn-bg`，勾用 `--term-accent-btn-fg`，不用固定白色或 `--term-surface` 画在 `--term-accent` 上（TK-04；ST-28 正文还写着 `--term-surface` mark，以 TK-04 和代码为准）；③ 当前项用 2px accent 边线（TK-23），不用整块深色填充；④ 父级的 input 规则不能把复选框拉成整行宽。
- 注意：同章的装饰性增强（bullet 换图标、放大引号、装饰背景）不用在高频工作界面。
- 规则：UX-VS-07；TK-04、TK-06、TK-23、ST-18、ST-28

### RUI-P20 别忽视空状态
> "Empty states are a user’s first interaction with a new product or feature. Use them as an opportunity to be interesting and exciting"

来源：https://mohitkhare.com/blog/notes-refactoring-ui/ （二手，p.203）。
- 查：每个列表、pane、数据库视图的空状态按 ST-15：一句 `--term-muted`、`--fs-md` 的说明加一个动作，这个动作是该区域唯一的主动作（P09），点了直接开始。加载中、为空、无匹配、失败四种文字各不相同（docs/design/states.md:253）。
- Michi：owner-conflict #28（30px faint 线条图标），只取「突出下一步动作」，不加插图；#36。
- 规则：UX-LR-01；ST-15

## 2026-11-28 已核实的 finding

行号见审查报告；用前在当前 HEAD 重新定位，已修的不再报。

| id | 原则 | 标题 | 类型·严重度 | 位置 | 截图 |
|---|---|---|---|---|---|
| RUI-F01 | P19 | Create a page 的复选框是浏览器默认蓝，还被拉成整行宽 | violation·low | `spaces/spaces.css` 的 `.spaces-modal input`、`spaces/MaintenanceStatus.tsx` | d-pages-new-page-dialog |
| RUI-F02 | P11 | 权限条的 Deny 和 Allow 分了组但间距相同（6/6px） | violation·low | `PermissionBanner.tsx` 外层与内层 gap | d-permission-card |
| RUI-F03 | P04 | 运行 chip 的耗时用 opacity 弱化，低于 4.5:1 | violation·low | `workflows/runChip.css` 的 `.run-chip__time`；同类 `.topbar-brand`、`.companion-work[data-stale]` | — |
| RUI-F04 | P19 | ask_user 多选的勾是固定颜色画在强调色上，20 种组合低于 3:1 | violation·low | `UserInputBanner.css`；`accentFills.css.test.js` 未覆盖 | — |
| RUI-F05 | P05 | Home 卡片把强调色给了重复的工作区名，Running 与时间同色 | partial·low | `home/homeCards.css`、`home/HomeRecent.tsx`（data-state 无对应 CSS） | d-home |
| RUI-F06 | P17 | Today 的「马上要处理」只靠图标块的色相 | violation·low | `companion/companion.css` 的 data-now | d-today |
| RUI-F07 | P05 | Dim 调高后未聚焦 pane 的 muted 字低于 4.5:1 | partial·low | `hooks/usePaneShellStyle.ts`、`terminal/tokens.ts` | — |
| RUI-F08 | P12 | Pages Home 的 22px 首段每行约 100 字符 | partial·low | `spaces/home/home.css` | d-pages-home |
| RUI-F09 | P15 | accent 混合有 26 种比例，没有检查拦新的 | partial·low | docs/design/tokens.md TK-08；`accentFills.css.test.js` | — |
| RUI-F10 | P18 | 阴影大小与高度顺序不一致；深色 composer 井的高光在上沿 | partial·low | `terminal/tokens.ts` 的 float 和 composer 井阴影、`index.css` 的 `--ui-popover-shadow` | — |
| RUI-F11 | P12 | transcript 不限宽、行高不加大 | owner-conflict·low | docs/design/ux-guidelines.md:448-452 | — |
| RUI-F13 | P16 | White 和 Black 是纯中性灰 | owner-conflict·low | `terminal/tokens.ts` | — |
| RUI-F14 | P11 | ask 卡里每个选项都带边框 | owner-conflict·low | `UserInputBanner.css` | d-ask-user |
