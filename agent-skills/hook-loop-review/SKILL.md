---
name: hook-loop-review
description: 审查 Michi 里把用户拉回来、抓注意力的机制：OS 通知、toast、提示音、徽章和未读点、Today 与 check-in、Scheduled 的完成通知、Explore further 建议、streak 和计数。按 Hooked 的「触发 → 行动 → 奖励 → 投入」画出每个回访循环，用操纵矩阵和后悔测试逐个机制判定，查每个机制有没有 owner 出处，用 data.db 计数量出打扰频率。新增或改动这类机制、改通知的默认值或档位时用；用户问「会不会太打扰」「这算不算操纵」「我为什么把通知关了」时也用。其他界面原则的审查用 ux-book-review；一条任务流的逐步拆解用 ux-journey-walkthrough。
---

# 回访循环与打扰审查

例子：两个 thread 同时等审批时，OS 通知的标题都是固定的「Tool approval needed」和「Agent needs your input」（`shared/src/attention.ts:301-307`），看不出是哪个 thread；同一文件里的完成通知已经用 thread 名做标题。修 shared 这一处，前后端的调用就一起改了。完整写法见文末。

## 立场

Hooked 讲的是怎么让人上钩，这里反过来用：逐个查这些机制是在为 owner 服务，还是在让 owner 为它服务（HOOKED-P15）。Michi 只有 owner 一个人用，平静优先（`docs/design/ux-guidelines.md` P4）。所以不追回访率，不缩短触发的间隔，不用不确定的奖励。原则和引文见 `agent-skills/ux-book-review/references/hooked.md`，需要时加看 DOET-P06、NNG-P20、LAWS-P11 和 LAWS-P19。

## 输入

- 改动范围，或要审的机制名
- HEAD：`git rev-parse --short HEAD`
- data.db 路径：默认 `~/.michi/data.db`（`MICHI_DATA_DIR` 可覆盖）；开发环境是 `~/.michi-dev`

## 步骤

1. **列机制**：逐个写出触发源、默认值、用户在场时的行为、能否从提醒处关掉。从这些地方找：

   ```bash
   git grep -lnE "presentAttention\(|playAttentionSound\(|showOsNotification\(|companionBadgeCount\(|attentionLevelAllows\(" -- frontend/src shared/src backend/src ':!*.test.*'
   ```

   默认值在 `shared/src/prefs.ts:228-236`（notifications、notificationSounds、followUpCount）和 `shared/src/scheduledJobs.ts:231-237`（notify）。档位和说明在 `frontend/src/components/terminal/pages/settings/NotificationsPane.tsx:18-22`、`:40-50`；在场与否的判断在 `frontend/src/services/attention/policy.ts:222-242`；Michi 自发唤醒的上限在 `backend/src/services/companion/checkinPlanner.ts:52-66`；徽章数在 `shared/src/companionStatus.ts:106-110`。
2. **量频率**（只读）。attention_notifications 里已结束的记录只保留 7 天（`backend/src/services/attention/attentionService.ts:239`）：

   ```bash
   DB='const db = new (require("node:sqlite").DatabaseSync)((process.env.MICHI_DATA_DIR || require("os").homedir() + "/.michi") + "/data.db", { readOnly: true }); console.table(db.prepare(process.argv[1]).all())'
   node --experimental-sqlite --no-warnings -e "$DB" "select kind, reason, count(*) n from attention_notifications group by 1, 2"
   node --experimental-sqlite --no-warnings -e "$DB" "select strftime('%Y-%m-%d %H', created_at/1000, 'unixepoch', 'localtime') hour, count(*) n from attention_notifications where kind='finished' group by hour order by n desc limit 3"
   node --experimental-sqlite --no-warnings -e "$DB" "select key, value from meta where key like '%notification%'"
   node --experimental-sqlite --no-warnings -e "$DB" "select count(*) items, sum(feedback is not null) with_feedback, sum(status='muted') muted from companion_items"
   node --experimental-sqlite --no-warnings -e "$DB" "select count(*) jobs, sum(notify) notify_on from scheduled_jobs"
   ```

   如果 owner 已经把通知档位调成 off，说明「只能整体静音」这一层已经失败了。报告里要写这一条，但不替 owner 改回来。
3. **画循环**：每个循环一行：触发（外部、内部）、行动、奖励（tribe、hunt、self）、投入（用户留下了什么、装填了哪个下一次触发）、操纵矩阵象限、证据。
4. **逐个机制过检查**：按 hooked.md 的「查」：
   - 标题写清 thread 和要做的事（P02）
   - 由用户选择开启（P03）
   - 声音只给 needs_input（P04）
   - 不在读写中途打断（P05）
   - 看一眼有终点：落点与数字来源一致，未读只在真正被看到时清零（P08）
   - 有上限，不自动开始下一轮（P09）
   - 没有空洞的 streak、积分、夸奖（P10）
   - 每个提醒都追溯得到用户的某次动作（P12）
   - 设置说明与代码一致（P14）
   - 从提醒出发 ≤2 步能关掉这一类（P15）
   - 非阻塞的结果合批送达（P16）
   - Michi 自发的循环有命名常量定的上限（P19）
5. **出处表**：每个机制一行：机制、默认值、owner 出处（ux-guidelines 的已定行、§4、Michi Memory、B/A 记录、DESIGN 的 `*-Q` 表）。查不到就写「无，待 owner 确认」。这是操纵矩阵在单用户下唯一有区分力的用法（P13）：机制多是编码 agent 照 mock 做的，owner 未必知道它们存在。
6. **对 owner**：撞上已定的决定（`agent-skills/ux-book-review/references/owner-decisions.md` 的 #4、#5、#20、#21、#33、#34），标 owner-conflict，不建议推翻。没有出处的机制交给 owner 二选一：(a) 保持现状，(b) 最小改动（多半是改默认值，或在已有判断里多加一个条件）。不新增设置，不往 toast 上加按钮。
7. **核查**：另起一个只读 agent，只给它机制表、循环表和 finding，让它逐条推翻。上一轮被改正过的说法有两条：「用户在场时不发」只对 OS 通知成立，应用内 toast 照弹；Today 的 Don’t show this again，手机上是 3 步，不是 1 步。

## 通过标准

以下任一项不满足即不合格：

- 每个机制都有默认值、在场时的行为、关掉它要几步，以及 owner 出处或「待 owner 确认」。
- 每个循环都有 data.db 计数或代码证据。
- 不提缩短触发间隔、不确定奖励、streak、「未完成」焦虑、为回访提前提醒这类建议。
- 不新增设置；确实要加的，写出它在单用户规模下消除的风险（AGENTS.md:23）。
- owner-conflict 不建议推翻。

## 证据规则

与 ux-book-review 相同：写当前 HEAD 的 file:line，或命令加输出（data.db 写出 SQL 和结果）；截图写 id。理论引文不超过 40 词，附 URL，写明一手还是二手，优先用 hooked.md 里已核过的引文。Hooked 正文只读到样章和练习册，作者博客文章要标成书外材料。

## 输出格式

```
审查对象：<机制或改动>  HEAD：<sha>  data.db：<路径，统计时间范围>

#### 机制
| 机制 | 默认值 | 在场时 | 关掉这一类要几步 | owner 出处 |

#### 循环
| 循环 | 触发 | 行动 | 奖励 | 投入 | 矩阵 | 证据 |

#### finding（格式同 ux-book-review；owner-conflict 放最后）

#### 交给 owner 的选择
| 机制 | (a) 保持 | (b) 最小改动 | 依据 |
```

## 例子（2026-11-28 核实，HEAD 22b6be269）

```
### HOOKED-F03（HOOKED-P02、NNG-P20）提问和审批的 OS 通知看不出是哪个 thread
- kind：partial · severity：medium
- 位置：shared/src/attention.ts:301-303（approvalAttentionCopy：标题 'Tool approval needed'）、:305-307（questionAttentionCopy：'Agent needs your input'）；后端调用在 backend/src/services/attention/attentionService.ts:533、:548
- 频率：data.db attention_notifications 中 needs_input/question 201 条（2026-11-20 至 11-28）
- 现象：两个 thread 同时提问时，只能靠正文里的问题来分；同一服务的完成通知已用 thread 标题（attentionService.ts:596 调用 completionAttentionCopy）。窗口内的角落卡写了 thread 名，只有 OS 通知这一路缺。
- 建议：照 completionAttentionCopy 的参数，给两个函数加 threadTitle，标题用 thread 名（截到约 40 字符），正文写动作；调用方传已有的 facts.title。只改 shared 一处，前后端都跟着变（fix-the-class）。命令全文仍只放在卡片里。
- 理论：“External triggers tell the user what to do next by placing information within the user's environment.” — https://www.nirandfar.com/download/hooked-workbook.pdf（一手，workbook p.7）
- owner：无冲突。
```

没有出处时的写法，以 HOOKED-F01 为例：在场时对话完成也弹 toast、响铃（`frontend/src/services/attention/policy.ts:226-242`），没有找到 owner 决定。交给 owner 选：(a) 保持；(b) 在 deliver() 里，窗口在前台时 finished 不弹 toast、不响，复用现有的 windowAttended() 判断。选 (b) 就在 policy.test.ts 里补一个用例。

## 停止条件

- 机制表和循环表都填完并经过核查：停，不顺手改机制。
- 要改默认值或档位：停，交 owner 选（会影响他每天收到什么）。
- 发现某个机制在多处各写一份（如通知标题），转 fix-the-class。
