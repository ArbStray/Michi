# 书本最常撞上的 owner 决定

用法：每条 fail 先对这张表。撞上的标 `owner-conflict`，不建议推翻，只做「审查只查」那一列。表外的决定在：

- `docs/design/ux-guidelines.md` §4（`:652-673`）和各规则下的「已定（owner …）」行：`git grep -n "已定（owner" -- docs/design/ux-guidelines.md`
- DESIGN.md 的 `[OWNER]` 标签，`docs/design/*.md` 里的 `*-Q` 决定表（`git grep -nE "^\| (TK|ST|MO|TR)-Q" -- docs/design`）
- Michi Memory：`m:h9v1`（2026-11-24 的 14 项）、`m:m3v1`（2026-11-26 的做与不做）

行号已在 22b6be269 核过。「常撞上的原则」列取自 2026-11-28 的六本书审查，ID 见同目录各书的 reference。

| # | owner 决定 | 出处 | 常撞上的原则 | 审查只查 |
|---|---|---|---|---|
| 1 | 图标全部不带字，加 HoverTip | ux-guidelines.md:668；m:h9v1 | DOET-P02、P11、P16；KRUG-P03、P09；LAWS-P06、P12、P20；NNG-P05、P08、P16 | 鼠标悬停和键盘 focus 时都出 HoverTip；aria-label 与 HoverTip 用同一个动词；手机长按能读到名字（UX-PH-03）；相邻图标不相近 |
| 2 | 编辑重发和 Retry 在原节点截断 | ux-guidelines.md:658 | DOET-P19；KRUG-P19；LAWS-P03 | 不提「保留旧回答」；可以改位置、加前馈、对非最新消息加确认（DOET-F03） |
| 3 | YOLO 下，离开本机或不可逆的动作全部放行 | ux-guidelines.md:661 | DOET-P13；NNG-P07 | YOLO chip 有独有图形和危险色（`frontend/src/components/terminal/ComposerPermissionControl.tsx:32-34`）；进入 YOLO 不在高频位置 |
| 4 | 后台记忆整理自动进行、不可见、没有回执 | UX-AG-01，ux-guidelines.md:213-214；m:iv2 | DOET-P07；NNG-P01；HOOKED-P11；KRUG-P19 | Settings › Memory 能查能删 |
| 5 | 同步正常时零 UI | UX-ST-01，ux-guidelines.md:167；m:e1v1 | DOET-P06；NNG-P01；HOOKED-P17 | 失败信号可靠：出错时出现，恢复后消失 |
| 6 | transcript 正文列不限宽，行高不再加大 | UX-VS-03，ux-guidelines.md:448-449；m:dwv1 | RUI-P12、P14 | 只对 transcript 以外的多行 chrome 文字查每行 45–75 字符 |
| 7 | Undo toast 6 秒，过期后从 Trash 恢复 | ux-guidelines.md:669 | NNG-P05 | ⌘Z 和 Trash 两步内可达 |
| 8 | 不做卡住检测 | ux-guidelines.md:206；m:m3v1 | LAWS-P08；NNG-P02 | Stop 常驻原位，步骤名可读 |
| 9 | 不做未验证标记 | ux-guidelines.md:259；m:m3v1 | LAWS-P09；NNG-P15 | 只提不加 UI 的补救（如追问提示词） |
| 10 | 深链落点不显示路径 caption | UX-IA-03，ux-guidelines.md:112-113 | KRUG-P13；LAWS-P05 | 侧栏高亮跟着焦点 pane（`frontend/src/components/terminal/ThreadRow.tsx:253` 的 aria-current） |
| 11 | 自造词首次出现处不做锚定 | UX-CT-04，ux-guidelines.md:412 | KRUG-P02；NNG-P04 | 一词一义，用 §2.4 的词 |
| 12 | ⌘K 不加别名 | UX-IA-07，ux-guidelines.md:137 | LAWS-P07 | `:136`、`:138`、`:140` 仍写着别名，报为文档修正 |
| 13 | 回到对话停在首条未读，不加 New · N 分隔线 | UX-ST-06，ux-guidelines.md:195 | LAWS-P05 | `:196`、`:198` 仍要求分隔线，报为文档修正 |
| 14 | 不在日常入口教快捷键，提示里不加键 | UX-LR-02，ux-guidelines.md:634；m:m3v1 | DOET-P11；NNG-P09 | 菜单行和 ⌘K 行显示同一个键 |
| 15 | Merge 和「跳到等得最久」不配 chord | ux-guidelines.md:663 | KRUG-P08；HOOKED-P06 | 只查每步无歧义，不数按键 |
| 16 | 长 turn 计时保持逐秒 | ux-guidelines.md:664 | NNG-P02；LAWS-P08 | 无 |
| 17 | workspace 选单按最近使用排，打开期间冻结 | UX-IA-06，ux-guidelines.md:130-134；m:gcv1 | LAWS-P06、P16；HOOKED-P07；KRUG-P04 | 四处选单的相对顺序相同，打开期间不变 |
| 18 | 从 ⌘K、通知、侧栏打开对象都新开 pane | ux-guidelines.md:667 | DOET-P04 | 新 pane 在同一帧获得焦点（UX-IA-11） |
| 19 | 手机 Today 的手势方案 | UX-PH-02，ux-guidelines.md:578-579；c:2g3 | DOET-P15；KRUG-P18；LAWS-P18 | sheet 和长按菜单同名同序；每个手势动作有 Undo |
| 20 | 手机只做处理；有待处理项时点 Michi 图标直接进 Today | UX-PH-01，ux-guidelines.md:573；m:gyv1 | KRUG-P18；HOOKED-P08 | 徽章数字的构成与落点一致 |
| 21 | Home 问候实时更新，没有新 headline 时退回时段问候 | UX-AT-05，ux-guidelines.md:515-516、:665；m:6pv1 | KRUG-P10；LAWS-P19 | 一帧原地替换，不挪布局 |
| 22 | 工具行只写 purpose，失败时露出真实内容 | UX-AG-06，ux-guidelines.md:243；m:76v1 | DOET-P08、P09 | 抽查 purpose 与实际命令不符的条数 |
| 23 | 权限卡不适用 purpose-only | ux-guidelines.md:660（`ef6e8a178`） | NNG-P10 | 第一行写动作，detail 区写命令和目录 |
| 24 | 等审批时工具行不再显示在跑 | UX-AG-03，ux-guidelines.md:224；m:m3v1（要做） | KRUG-P06；LAWS-P10 | ask_user 等待也应套用（KRUG-F05、LAWS-F03） |
| 25 | White、Black 两个纯中性灰主题 | docs/design/tokens.md:945（TK-Q15） | RUI-P16 | 不改 |
| 26 | 弹窗去掉描边和顶部 1px 高光，只留外投影 | docs/design/tokens.md:662（2026-11-16） | RUI-P18 | 不改 |
| 27 | ask 卡用 v2 卡片语法 | `frontend/src/components/terminal/UserInputBanner.css:2` | RUI-P11 | 新卡片不再往里嵌第三层框 |
| 28 | 空状态图标是 30px、`--term-faint` 的线条图标 | docs/design/states.md:625（ST-Q6） | RUI-P20 | 只取「突出下一步动作」，不加插图 |
| 29 | 未读条灰、蓝、绿三色同尺寸同位置 | m:8zv1 | RUI-P17 | 可以建议拉开三者的明度差 |
| 30 | Agent Run 尽量像普通 SubAgent：不要求用户点 Apply，继承 YOLO | m:kev1；c:2zm | NNG-P17 | 父对话接手的结果读得到改了什么 |
| 31 | Run 的外发和破坏性写由用户批 | m:j7v1 | NNG-P07 | 与 #3 分清各管哪里 |
| 32 | Today 分组默认收起 | UX-PD-05，ux-guidelines.md:373；c:2g3 | NNG-P14 | 折叠行带计数 |
| 33 | Explore further：桌面默认 3 条，手机默认收起，可设为 0 | m:hrv1、m:hqv1 | HOOKED-P09 | 有上限，不自动发送 |
| 34 | check-in 心跳每小时一次 | `backend/src/services/companion/checkinPlanner.ts:58-59`（Q24） | HOOKED-P12、P19 | Michi 自发的循环都有命名常量定的上限 |
| 35 | Today 的 On your plate 保留；任务库的存储值 Waiting on you 不动 | ux-guidelines.md:672-673 | KRUG-P02；NNG-P04、P06 | 分清存储值和 Today 的可见标题 |
| 36 | 首次接触 Michi 的用户暂不设计 | ux-guidelines.md:26 | KRUG-P01、P14；LAWS-P13；NNG-P12、P13、P18 | 不加导览、onboarding、aha moment |

另有两条流程上的决定，每次都要守：持久界面的视觉改动先做 B/A，由 owner 选（DESIGN.md:54）；扩展功能前先查使用量（AGENTS.md:23）。

## 没有出处时

查完上面这些地方都没找到出处，但机制看起来是有意做的（照 mock 实现、注释里写了 owner、提交说明里有理由），就写「待 owner 确认」，给 (a) 保持、(b) 最小改动两个选项。2026-11-28 的例子：完成时也响提示音（`10f7a9e96` 引入）、Scheduled 默认开 Notify（`shared/src/scheduledJobs.ts:235`）、Profile 页的 streak 胶囊（照 Claude-Design 的 profile.html mock 实现），都没有找到 owner 记录。
