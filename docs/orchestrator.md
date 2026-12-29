# The Orchestrator

One agent coordinates the others through `devhub --tell` (see the README,
"Orchestrating"). DevHub gives it a place in the window (the Orchestrator
row), keeps its tasks, its plan and its escalations, and drives every task
forward with **one loop**. DevHub owns the mechanism and a short charter
(what the orchestrator is for, that it never does hands-on work, DevHub's
conventions: "The charter"); how the orchestrator judges, and the
team's own knowledge, are the person's, in skills in the
orchestrator's folder.

This document is the current specification, one section per concept, the
loop first. Why it is so, and what it replaced, is in the decision records
(`docs/decisions/orchestrator.md`).

```text
┌───────────────┬──────────────────────────┬────────────────────────┐
│ Orchestrator 3│ グラフ ターミナル        │                        │
│    research ● │ 実行中 1/5 · 回答待ち 2  │  the orchestrator      │
│ Scratch       │ ┌%1 回答待ち┐→┌%4 待機┐  │  agent's own pane      │
│ ▼ payments    │ └──────────┘ └───────┘  │  (an ordinary GUI      │
│    Claude ●   │ ┌gate 2 ┐               │   Agent)               │
│ ▼ web-console │                          │                        │
│    Claude ○   │                          │                        │
└───────────────┴──────────────────────────┴────────────────────────┘
```

## 用語

What the person and the agents read — the charter, the UI, notices — names
who by role, never by how a delivery is sent:

| 呼び名           | Who                                                                          | In this document and the code                      |
| ---------------- | ---------------------------------------------------------------------------- | -------------------------------------------------- |
| マスター         | the person using DevHub                                                      | the person                                         |
| リーダー         | the main leader and every session DevHub forks from it for one piece of work | a leader turn; `router` (the main session), a fork |
| メインリーダー   | the Orchestrator row's own session                                           | the main leader; `router` in the code              |
| メンバー         | an agent that does a task's work                                             | the member; `role=worker` on the wire              |
| タスク           | DevHub's internal ticket for one piece of work                               | `Task`                                             |
| エスカレーション | one question, raised on a task, answered once                                | `Escalation`                                       |
| イベント         | a fact about a task DevHub observes (a condition, or a one-off occurrence)   | an event; a row of the ledger                      |
| 通知             | DevHub conveying an event to the member or the leader                        | a notification; one per rung                       |
| デスクトップ通知 | the OS notification to the person (an escalation shown, a `done` arriving)   | `escalationNotifications.ts`                       |
| アプリ内通知     | the notices in the window's bottom right, and their history (通知履歴)       | `main/shell/noticeBoard.ts`                        |
| エスカレ         | raising to the master                                                        | an escalation                                      |

"fork" names the delivery mechanism only ("Forked turns").

## The loop

DevHub drives every task with one **level-triggered reconcile loop**. All
of a task's state lives on the task; each pass reads it and does what is
missing. There is no queue: nothing is handed from one mechanism to
another to be remembered, so nothing can be left behind.

```
for task in order_by_priority(tasks):
    if task.direct_talk: continue                    # the person talks with its member: held, never dropped
    if task.instruction: send(task, task.instruction)   # the person's or the leader's words go even while the member works, gated, and in off; the person's interrupt its turn first
    if task.escalation_answer and no leader turn for the task: answer(task)   # the person's answer goes to a leader turn, even while the member works, gated, and in off
    if its member's question and no leader turn for the task: ask(task)   # the question to a leader turn of its own, before anything else for the task; not in off; unanswered: a trouble
    if task.is_working() or off: continue             # active: anyone at work on it; nothing is told
    if task.escalation and not released: screen(task.escalation)   # a leader turn of its own; one that ends with no verdict: a trouble
    if task.escalation or task.blocking_trouble: continue   # the task waits on the master
    event = task.event_in_flight()                  # one at a time: leader-first kinds, then member-first, oldest first; no_progress last
    if event: tell(event)                            # its next rung, after GitHub is read again: member → leader (an audit) → master (a trouble)
```

**When it runs.** On every change DevHub observes — a store change, an
agent's status, a GitHub reading, an answer, a time coming — and at least
every `SWEEP_INTERVAL_MS`. A pass is cheap and idempotent: running it twice
in a row does nothing the second time, because everything it starts makes
the task `is_working()` or clears the field it acted on.

**Before the tasks, in the same pass:** the completion evaluator
("Completion") closes every task in a `done = "auto"` state, a task whose
workflow state is marked `drop` is dropped ("Workflows"), DevHub's
observations are recorded as the tasks' news ("News for the member"), the conditions
DevHub tells the leader about are recorded as the tasks' notices ("Notices
to the leader"), the escalations whose task moved are withdrawn ("One
escalation per task"), and the gates are looked at ("Gates in the pass",
below).

### What is on the task

Every field the loop reads is the task's own, kept in
`orchestrator-tasks.json`, so a restart of DevHub resumes exactly where it
was:

| Field                                                                                                   | Set by                                                                                                                                                                                      | Cleared                                                                                                                     |
| ------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------- |
| `instruction`                                                                                           | words for the member: the person's (its popover's composer, with their pictures' paths) and the leader's (`agent send` to the member, its answer to an escalation, an escalation sent back) | when it has been sent into the member's conversation                                                                        |
| `escalation_answer`                                                                                     | the person's answers to the task's escalations, a list, oldest first: a later one never takes an earlier one's place                                                                        | each when the leader turn that carried it is over (done, dropped stale, or dropped by the person), the next one then        |
| `escalation`                                                                                            | a member, the leader, `task done` (each a draft first), or DevHub ("Escalations")                                                                                                           | when answered, or withdrawn (its condition read false, its member running, or the person's re-check: "Re-checking at once") |
| `cleanupHold` (完了 or 外す, why it was decided, the close's note, what is left in its worktrees, when) | DevHub, when a close's or a drop's cleanup stopped at work left in the task's worktrees ("Completion": the cleanup's hold)                                                                  | with the task, once the leader's `task cleanup` runs the cleanup through                                                    |
| `suppressed` (the event, its subject, the `suppress_event`, when)                                       | the person's 「通知を止めてよい」 on a `suppress_event` ("Muting an event: `suppress_event`")                                                                                               | when its pull request is read closed or merged; and with the task done                                                      |
| `directTalk` (on the member's entry, `TaskAgent.directTalk`: since when)                                | the person starting to talk with the member directly: its pane's switch, or writing to it                                                                                                   | when they end it: the switch off, or End direct talk on the board                                                           |

What DevHub tells about the task — its notices to the leader, its events
for the member — is not on the task but on **the ledger** beside it, each
a row about the task ("The ledger"), kept while its condition holds. Two of its rows are written where the thing
happens and taken off where it ends, not by a rule that reads the task: a start
that failed (`start_failed`, until an agent is on the task) and a member's wait
on its CLI's usage limit (`usage_limit`, with the reset in `until`).

A field is cleared **when the words were actually delivered** — the agent's
CLI took them (they were written into it), or the leader turn
that carried them is over — never when they were handed to something that
might drop them. For what goes to the leader (the person's answer, a
request's `sentAt`, the plan review's `reviewedAt`) that is the one place
the rows of the ledger are counted too: the turn's end (done, dropped stale,
or dropped by the person). While a turn carries it — waiting, running, or
failed and held for the person — it is not due; a restart of DevHub (the
turns are memory), an orchestrator stopped with it waiting, or a router
gone before it took the words leaves it as it was, and it is said again. A
delivery that fails leaves the field as it was, and the next pass tries
again; one on its way is never sent twice. The person talking with
the member directly (`directTalk`) holds the member's deliveries and the
leader turns about its task (every field stays) until they are done; the
loop does nothing for the task meanwhile, nags nothing and raises nothing.
It is not an escalation: the task's escalation, if any, stays as it was.
Its end gives the leader the notice `direct_talk`, and tells the member
(DevHub's `instruction`). Ended with the conversation's switch
(直接会話モード) while its composer holds words, those words are sent
first, while the talk is still direct, and the held deliveries go after
them; a send that fails leaves the talk direct. Ended from the board
(直接会話を終了), where the composer is not in view, its words are not sent:
they stay in the composer, and a notice says they are there, with
「会話を表示」. Every word for it (the switch, the state 直接会話中, the
button, the charter, the notices) is built from the one name 直接会話
(`model/directTalk.ts`).

### Each step

- **`order_by_priority`.** The plan order: open tasks by descending
  priority ("The plan"). A pinned task is not reordered; it is only exempt
  from the mode.
- **Usage limit.** A task whose member stands stopped at its CLI's usage
  limit (its row `usage_limit`) is 待機 (`codex の使用上限、11/8 15:00 に再開`) until the
  reset: it holds no `max_running` slot, nothing is nagged, and at the
  reset DevHub resumes its member ("Usage limits").
- **Stopped member.** A task whose member's conversation stands stopped by
  a failure (`AgentRoundReading.stop`: its provider says it is not signed in, or
  its last turn failed and nothing runs) is 回答待ち on the trouble
  DevHub raises for the stop, until the stop is over: it holds no
  `max_running` slot, nothing is nagged and no words are sent to it
  ("Stopped members").
- **後片付け保留.** A task whose close or drop stopped at work left in its
  worktrees (`cleanupHold`) is 待機 (`後片付け待ち: 完了したが worktree に作業が残っている`)
  until the leader settles it ("Completion": the cleanup's hold): nothing
  is nagged, no news goes to its member (the work is over), the leader's
  words still do, and the leader is given `cleanup_leftovers`.
- **Off.** In the mode **off** a task that is not pinned is 待機 ("Modes"):
  only the words go — an `instruction` is sent and the person's
  `escalation_answer` given to a leader turn as in full (someone acted,
  and holding it would leave the work a step behind them). Nothing else
  is done for it: no news, no notices, no screening, no nag.
- **A gate.** True when an unsatisfied **predecessor** is before the
  task in the plan (a task not done, a gate not met), and when its
  workflow state holds it (`work = "paused"`, or `waiting` / `deferred`
  with a gate recording the wait: "Workflows"). A gate, like an open
  escalation, **only stops the nagging and allows the member to wait
  without an escalation**: the person's words and answers, DevHub's
  events and an escalation's screening still go to a gated task. A gated
  task with no member is not given one: the leader is not asked to start a
  member for work that is not due. A gated task is 待機 on the board. A
  `waiting` state with no gate before the task is not gated: DevHub gives
  the leader the notice `wait_unrecorded`.
- **`instruction`.** Sent to the task's member, even while the member
  works: it joins the conversation the way the person's composer does (the
  CLI takes it at its next input point). Words with the person's among
  them interrupt a turn at work first ("The person's instruction
  interrupts"); the leader's alone never do. The person's words go as their
  own message (`マスターより: この指示どおりに進めてください:`)
  (not copied to the main leader: "What reaches the main leader"); the
  leader's as the leader's. With no member, the leader's words wait on the task, and the
  leader is asked to start one (the notice names them); a stopped member
  is resumed with it. The person's words never wait for a member: with
  none bound they go to the leader at once ("The master's words go to
  whoever owns the task").
  Who holds the task is read off the open agents alone, every time
  (`holderOf`; no save, observe or restart changes it). A member whose
  agent is open but not followed (a GUI agent not managed, or of a kind
  DevHub does not follow) is `unfollowed`: nothing is sent into it, no
  member is asked for, and the leader's `agent send` says the words wait on
  the task. Right after a launch, before the first save reads which session
  each open agent runs, a closed member is `unread`: nothing is resumed or
  asked for until it is. A terminal open on any of its records holds the
  task (refused, 待機) from the first pass.
- **`answer(task)`.** The person's answer goes to **the leader**, never to
  the member: a leader turn about the task (`person.answered`), with the
  escalation, the answer and the task's context. Answers are often about
  the work rather than for the member to carry out (「的外れ: 強いモデルで
  見直させる」, 「別のプロファイルでやり直す」, 「タスクを分ける」); the
  leader acts on it — instructs the member (`agent send`, which is the
  task's `instruction`), resumes or replaces the agent, re-plans. It goes
  even while the member works (the leader may need to stop it), but never
  while another leader turn about the task is outstanding. A CLI's prompt
  (`permission`, `member_question`) and 「完了」 on a `done` are the
  exceptions: answered into the prompt, or carried out by DevHub at once
  ("The person's answer, and the leader's").
- **`notify(task)`.** The task's notices that wait for the leader, in one
  leader turn ("Notices to the leader"). They go even while the member
  works, and to a gated task (a wait with no gate is what a notice is
  about), but never while another leader turn about the task is
  outstanding.
- **`is_working()`.** True while anything runs for the task: a member's
  turn (working, or held on nothing but its own CLI, or words on their way
  into its conversation), a leader turn about the task (screening its
  escalation, a notice, the person's answer, a leader line about it, or
  the turn that made the task, until that turn ends), or a run of either
  accepted by `run_background` and not started yet. Background work alone
  (a dev server left running after the turn ended) is not working. An
  agent stopped on a permission prompt or a question is not working: it
  waits on its escalation, and so do words sent to it meanwhile (an
  instruction), which nothing takes before the prompt is answered: the task
  is 回答待ち, never 処理中 for them.
- **`deliver(task, events)`.** The task's events go to its member ("The
  task's member"), in one message, as a member's run. A stopped member is
  resumed on its own session with them as its first message (`agent
resume`). With no member to resume, the leader is asked to start one
  (the notice names them), and they stay on the task until a member has
  them — for a gated task, until it is due. Delivered **gated or not,
  escalation or not**. To a **gated** task's member the message says
  first that the task waits and on what (`not_your_turn`): DevHub does not
  nag it meanwhile, and whatever it can do about the event it goes on and
  does — the gate stops the nagging, never the work. Waiting on an earlier
  task needs no escalation (its skill says so); it may still raise one when
  the event warrants it. Starting the run puts the task back in progress, which
  withdraws its open escalation ("One escalation per task").
- **`screen(escalation)`.** A leader turn about an escalation a member
  raised that the screener handed to the leader and the leader has not
  judged yet ("Screening: the screener, then the leader"): it sends it
  back, answers it itself, or raises it to the board.
  It is `screening` given by a turn of its own: sent once; a turn that
  ends with no verdict climbs to the master as a trouble on the task
  ("困りごと"). Never sent again and again: a leader that does not
  judge it is a DevHub bug or a design error, not a reason to send it
  once more. **An orchestrated agent does not ask through its CLI's
  question tool** (it waited there, shown
  at work, with nobody at its window): the question of a task's member
  or a managed agent — Claude's AskUserQuestion, Codex's
  requestUserInput — is declined at once by DevHub (`CliAsks.declineQuestions`,
  deciding by `DirectTalk.orchestrated`, the one reading of whom the orchestrator
  answers for), with `managed_question`: the escalation to raise instead
  (`escalation new --task T …`). Claude's is denied with those words; Codex's
  protocol has no decline, so they are each question's answer. Not in
  direct talk: the person is at its window then. The main leader, forks
  and gate checks are not members and keep the tool. Only a question the
  decline failed on (said in the log) goes the route below. A member's
  question is `question` on its task, given the
  same way by a turn of its own (`devhub.member_question`): sent once,
  and when that ends unanswered DevHub raises the question to the
  person (a `question` escalation: only the master may know the
  answer). Its rung is on the ledger, so a restart of DevHub does not
  send it again. **In off it is queued** (off
  stops the work at a clean boundary — a member that asks has stopped at
  one): it goes to no leader, the task is 待機 (オフ · 保留中の質問あり),
  never 回答待ち with no one asked (回答待ち only for the person's own
  escalation beside it), and the popover's state line says it is queued. Once the mode
  is on, the loop gives it as above. A pinned task is not off, so its
  question goes at once; a permission prompt is the person's in every
  mode. An escalation on the board
  waits for the person, and the loop does nothing more for the task — but
  it still delivers events, still gives an answer to the leader, and still
  sends an instruction.
- **Ask the leader to start one.** The notice `start_member` (no live or
  resumable member): start one (`agent new --task T …` / `issue assign …
--task T`), have an earlier one go on (`agent resume <agent>`), or end the
  task's need for one (a gate with its satisfier, `task drop`, `task done`). The leader names everything the member needs
  ("Managed agents"); DevHub cannot. If the task is quiescent again with
  none of these, the event climbs to the master as a trouble on the
  task (a member that will not start is almost always a DevHub bug or a
  design error), and the leader is asked no more. Never while a start of the task is accepted or
  on its way (`is_working()`): that is its member coming, and asking again
  would start a second. A start under the name one of the task's agents
  has (open or resumable) is refused: that is the same member twice;
  another role is another `--name`.
- **`tell(event)`.** The task is quiescent, with no escalation and no
  blocking trouble: its event in flight ("One event at a time") is
  told on its next rung ("The ladder: member → leader → master"), after
  the task's cards are read again (`CardRereads.freshBefore`; an event that
  rests on no card is told at once). With nothing else to
  tell and a member that does nothing, the event is `no_progress`
  ("Nagging: `no_progress`"). "No escalation" is one fact (`escalatedOn`):
  none of the task's escalations is pending — waiting for the leader's
  screening, or shown — nor is its draft, and no CLI prompt or question
  waits on the person. A draft counts: its raiser has said its part, and
  what holds it is someone else's move, never a stall of the member's
  ("Raising one: a draft").

### Gates in the pass

A gate is a node of the plan, not a task, and the tasks it holds are
gated. So the pass also walks the open gates: one whose check is due (an
`external:` gate, every 30 minutes) gets a `gate.check` leader turn (all
gates due in one turn, the gate checker), asked once per slot while it
stays due — a row of the ledger per gate, so a restart in the same slot
asks nothing again; one past its expected time is a row of its own about
the gate (`gate_overdue`, subject `gate N`, its marks the time it was
expected by), said once by a leader turn of its own
(`devhub.gate_overdue`) that names the tasks it holds — one turn per gate,
however many tasks it holds, and again only when `--expect` moves it
(never an escalation: the leader drives the satisfier or re-plans, and the
plan review keeps the order right, "The plan review"). A pass reads the
gates before it reads what the plan needs, both off the same reading of
GitHub: a gate that reading meets is not said as due by it. Everything else
about a gate DevHub reads itself ("Gates").

### Nagging: `no_progress`

Nobody moving the task is an event like any other, `no_progress`, on the
one ladder ("The ladder: member → leader → master"); it has no ladder or
count of its own.

- **Only a member that finished a turn idle, with nothing pending, is
  told it.** Not one whose ended turn left background work listed (a
  shell, a subagent, a watcher: the `background` status): that member is
  the illegal-waiting watch's, looked at every 10 minutes ("Members:
  illegal waiting"), and a `no_progress` already standing is kept as it
  is meanwhile, neither cleared nor told, as while a turn runs. Once the
  background work is over or stopped, or the watch looks again and finds
  nothing new since its last look, it is idle and this rule reads it.
  Words handed to the member (a start or resume that came up,
  a send its CLI took, an instruction) keep the task active until the
  agent's facts read them back. A send written into its conversation
  answers with a receipt (the conversation's count of lines written); it
  is held until the agent's facts reach that count — no clock, and an
  agent that goes releases it, logged. A start or resume is held until
  an agent of the task is at work or asks — or `HANDOVER_MS`
  passes, logged, and with no agent of the task there said as a failed
  start (`start_failed`). A resume that waited its turn while somebody else
  went on with the conversation is dropped, no failed start: its words stay on
  the task until that Agent takes them or closes. Words queued for it, or written and not yet
  taken by a turn, read as sending, never as the idle prompt they were
  written at. At most one start or resume of a task is in flight.
- **Words never taken are DevHub's delivery failing**, not the member's
  silence: a member that has not taken words written to it for
  `SILENT_TURN_MS` is a blocking trouble on its task
  (`words_untaken <agent>`, "困りごと"), standing until
  the member takes them. The task reads 処理中 meanwhile: its member is at work as
  far as DevHub can read.
- **Its marks are the fingerprint**: what would show that the task
  moved — its substance (`premiseRev`), its cards' facts (state, head,
  checks, unresolved threads, lane, assignees), the member worktree's
  local `HEAD` (read when a turn of the member ends, and once before the
  task is first judged after a start of DevHub: a commit is movement), its workflow state, what before it is not satisfied, and
  its escalations. Plan bookkeeping and the member's own turns are not
  part of it. Any move is a new fingerprint, so a new `no_progress`
  event, from its first rung.
- **Not read is not moving**: while a card of the task, or a pull
  request's details, could not be read, or the member's `HEAD` has not
  been read yet, the fingerprint is unknown and
  the row stands as it is (`TaskMoment.factsRead`); while its
  member works the row stands too, so a turn on it that moves nothing
  goes on up the ladder (the leader's audit, `[member_ignored]`).
- **It is told last**: of a task's events, `no_progress` waits for every
  other ("One event at a time").

### Concurrency: `run_background`

Every agent run and every leader turn goes through one function,
`run_background(kind, task, …)`. It accepts the run at once and starts it
when its limit allows:

| kind                                           | limit         | full        | saving                                                        |
| ---------------------------------------------- | ------------- | ----------- | ------------------------------------------------------------- |
| a member's turn (start, resume, delivery, nag) | `max_running` | the setting | `SAVING_MAX_RUNNING`                                          |
| a leader turn (fork)                           | `FORK_CAP`    | `FORK_CAP`  | `SAVING_FORK_CAP` (the person's words and screening: as full) |

- **Nothing outside can observe the limiter.** Accepted-but-not-started is
  `is_working()`, exactly as started is: a task behaves the same
  whether its run waits for a slot or not. No task state, no line to an
  agent, no refusal says "queued"; only the screen marks it, beside its
  state 処理中 (キュー待ち, "What the board shows"), and on the row of the
  Workspace its start is prepared in.
- **A pinned task** starts past the limit, and counts toward it.
- **A task waiting on a usage reset holds no slot** (`usage_limit`,
  "Usage limits"): whatever of it is at work, started or handed over, it is
  not counted, and a start or resume of it handed over is over once its
  agent stands stopped at the limit. The one rule, in the limiter
  (`MemberRuns`).
- **One run of each side per task at a time.** `is_working()` already
  guarantees it for the loop's own runs. A leader turn and a member's turn
  about one task may run at once: the person's answer goes to the leader
  while the member works (the leader may need to stop or redirect it), and
  so does an event the leader is told about the task. Only the
  person talking with the member directly holds the turns about its task.
- **One reply.** A start the leader types (`agent new --task`, `issue
assign --task`, `agent resume` with a prompt) is accepted at once and
  answered the same whether a slot was free or not (`started: DevHub runs
… for %T`); what it settles when typed (its worktree, its Issue's
  folder) is settled then, and only the launch waits. The Workspace open for
  it is held by it meanwhile (`MemberRuns.startsIn`): it is under its task's
  status, says キュー待ち, and no sweep closes it. Once the task ends or the
  start fails, nothing holds it. Its failure counts
  on the task's row `start_failed` (`Ledger.startFailed`), the leader's notice (its ladder: the leader, then a trouble).
- **A restart of DevHub** forgets the runs accepted and not started (they
  are not task state). The next pass finds the task not working and does
  again what was missing. The notices' turns are counted on the ledger, so a
  restart neither gives the leader a third try nor forgets one.
- **Views of the internals may show it**: the status bar's counts (「メンバー n/m」,
  「リーダー h/cap」), the main leader's background tasks (why each waits),
  `orchestrator forks`, `task plan`'s first line, and
  a task's キュー待ち beside its state ("What the board shows").

### What the board shows

The task's state is read off the loop's own facts, by one function, and is
what every view and the CLI say. A view that lists or counts tasks files
them by it too (`byState`), so a heading or a number never says another
state than its tasks: `board`'s sections, `orchestrator status` and the head
of `task plan` (`処理中 2 · 放置 1`), and the tooltip of the Sidebar's
Orchestrator row (「放置 1 件」「進行中 2 件」, the words of the グラフ's nodes;
回答待ち there counts what there is to answer, as its badge does). A state no
task is in is not listed.

| State      | When                                                                                                                                                                                                                                                                                                                                                                                                                                                   |
| ---------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| 処理中     | `is_working()`, for a member's run, or background work its ended turn left going                                                                                                                                                                                                                                                                                                                                                                       |
| 直接会話中 | the person talks with its member directly (`directTalk`)                                                                                                                                                                                                                                                                                                                                                                                               |
| 確認中     | `is_working()`, for a leader turn (screening, a notice), or the screener reading its escalation ("Screening: the screener, then the leader"), or its cards being read again before what is due about it is told                                                                                                                                                                                                                                        |
| 回答待ち   | its escalation is on the board, waiting for the person, or a trouble stands on it — blocking, or separate on its own task ("困りごと"): only the master handles either                                                                                                                                                                                                                                                                                 |
| 未読       | its cards are not read from GitHub yet: nothing known holds it. Until they are, the loop passes only the person's words (an instruction to the member, an answer to the leader); DevHub's own — news for the member, a notice, a question's or a screening's turn, a nag — waits (読込中 on the screen, never 待機)                                                                                                                                    |
| 待機       | gated, or off (the reason — a gate, a predecessor, its workflow state, a usage limit until its reset, a cleanup held at a worktree's leftovers, off, the one event that stands muted by the person, its close being carried out, an act of DevHub's that failed and is tried again at a time it says, this computer's network being away — in `task show` and `task plan`, on the task's page, and in the tooltip of its state wherever that is drawn) |
| 放置       | none of these. Never a resting state: it is said with what acts on it next ("放置 is said with what acts next")                                                                                                                                                                                                                                                                                                                                        |

Precedence: 処理中 > 直接会話中 > 確認中 > 回答待ち > 未読 > 待機 > 放置. Deadline risk
(遅れ気味 / 間に合わない / 期限超過) is a flag beside the state, never a
state. 要対応 (the △) marks a task in 放置 and a managed agent with no task.

#### What a task waits on

"Why is nothing happening on this task, and what ends that" has one answer,
of one type (`Wait`, `model/wait.ts`). 未読, 待機 and 放置 each carry it
(`on`), the pass acts on it, and a report on a task that stands still is
known by it:

- **What holds it** (`Hold`): something of the task's own, or of who has it,
  that ends when that changes — a terminal, the mode, a gate, a usage limit,
  a member that stopped, its cards, work left in its worktrees, this
  computer's network. A task its cards may hold, for they are not read, says
  what that reading waits on instead: 未読.
- **A step** (`NextStep`): what DevHub does next about it, or something that ends
  by itself. Each stands in one table with its bound, its words, and what the
  person can do once it stood that long.
- **A try**: an act of DevHub's that failed, at the time it is made again.
- **A cause it shares** with other tasks (`Cause`).

All that is decided on a task — its state, what acts next, whether anything
may be told, what the pass does — is read off the task as it stands at one
moment (`TaskMoment`, `model/taskMoment.ts`): the task, who holds it, its rows
of the ledger, its escalations and reports, what DevHub is at for it, and what
every task is read beside (`Moment`: the agents, the plan, the leader, the
mode, the network, the clock). What is due about it, or left alone, or failing,
is worked out from those, never kept beside them; what would be so if something
were set aside is asked of the same rule. A pass first records what holds of
every task, then reads all of them at one time and decides on that, so two
rules cannot decide on two readings. It is read again for each pass and each
board, never written and never kept.

#### 放置 is said with what acts next

A task whose close or drop was decided is never 放置: until it is gone it is
待機 (後片付け中, a clean-up tried again at its time, or held at work left), or
回答待ち with its report. Nor is one because a trouble's button was pressed: the
button is done at the head of a pass, and the board shows the task as that pass
leaves it: told on, or 確認中 while its cards are read again first. A
report closed with its cause likewise: what it held back, a draft or the next
telling, goes on in the pass that closed it.

放置 is never a resting state. The state is derived together with what acts
on the task next, by one pure function (`nextOf`, `model/taskMoment.ts`),
which the board's state and the pass both read, so a task cannot read 放置
with nothing due to it and nobody told. Its words are one function too
(`waitWords`): its page says them under the state (「次: 「…」をリーダーに
伝える」), the tooltip of the state wherever it is drawn, and the
CLI after the state's word (`放置 (次: …)`). What is next is one of:

- **A step**: its event is told on its next rung, or DevHub waits on
  something that ends by itself — a leader to take the turn, GitHub's facts
  (or its rate limit's reset), the open agents' sessions, the watch on a
  member's background work, a draft whose raiser is still at work, a
  screening. The passes count how long they
  find one step due and not done. Past its bound (`StepRule.limit`: ten
  minutes; one with no leader running; half an hour on background work;
  seventy minutes on the rate limit, which resets within the hour) it is
  overdue, whatever it said it waited on. The count is of the passes' time: a
  machine asleep counts nothing, a try that fails and is made again is one
  step standing, not two, and a look at background work that finds it going
  on (PROGRESS or NEEDED, "Members: illegal waiting") starts the count again.
- **A failure**: an act of DevHub's for the task failed. It is tried again
  at a time that is said ("A step that failed is tried again"), and the task
  is 待機 until then, not 放置.
- **Overdue**: the person is needed — the step stood its bound, or an act
  keeps failing. The pass that finds it puts the task before the person at
  once. An escalation that stands still is shown itself: a draft as if its
  raiser had stopped, one nobody judged straight on the board, saying so.
  A cause that other tasks may stand on too is one report for all of them
  ("One cause, one report"). Anything else is the task's own report, a
  blocking trouble (`task_stalled`, "困りごと"): what does not go on and why,
  whom DevHub told and when, what it tried, and what the person can do.
- **The report does not stop the work.** Alone among the blocking reports
  these two hold nothing (`holdsNothing`): the passes go on trying under
  them, and one closes by itself once a pass finds the task moving.
- **On another task already** (a report moved to a task of its own): not
  said twice.
- **Muted**: the one event that stands is one the person said to stop
  telling. The task is 待機, 「マスターが通知を止めた」.

These bounds are on DevHub carrying a step out, never on an agent reacting
to one: the ladder itself has no clock ("The ladder"). They are kept in
memory. A restart counts afresh, and in off nothing stands still: the task
is 待機, and its own report closes. That of a cause it shares does not ("One
cause, one report").

#### A step that failed is tried again

On every pass a task is either held by something open that belongs to it (a
question, a report, a limit, an agent at work) or acted on. What DevHub fails
to do for a task is therefore never left for someone to set off: it is
**tried again, without a limit**, and nothing about it is said anywhere but
on the task.

- **One record per act, on the task** (`Task.failedActs`,
  `model/failedAct.ts`): what failed (`TaskAct`), why (`Reason`, below),
  how many times in a row, since when, and when it is tried again. The acts:
  the clean-up after its end (`cleanup`), a leader turn about it
  (`leader_turn`), words to its member (`send`), the re-read before telling
  (`read`), the person's words with nobody to take them (`words`), a member's
  question passed on (`question`), its escalation's screening (`screening`),
  the look at a member's long turn (`wait_check`). A member's start keeps the
  record it has (its row `start_failed`). The record is kept
  with the task, so a restart loses neither it nor its report; whatever
  failed before the restart is tried by the first pass after it.
- **Why is kept as each of its two readers reads it** (`Reason`,
  [window-and-pages.md](window-and-pages.md), "Whose words a failure is"):
  the row, the task's page, the phone and a report draw the person's words;
  `devhub --tell`, what a leader is told and the log have an Agent's, whole.
  So is every reason of a failure that is kept here: a start
  (`start_failed`), a member's stop (`AgentStop`), a card not read, a
  screener that gave no verdict, a leader turn that did not finish. An event
  that quotes one has the person's words of it beside its text
  (`Standing.shown`), for the report. A **report quotes the person's words
  and keeps the failure** (`Trouble.reason`): `trouble show` and `task show`
  give it whole after the report's body, under 「失敗の内容」. A tasks file
  written with one text reads as an Agent's words, and the person's are made
  of it (`reasonFrom`).
- **Spaced out**: soon after the first failure, then further and further
  apart (`RETRY_AFTER_MS`). A try is safe to
  repeat: a clean-up goes on with what an earlier one left ("Completion"),
  words are sent only while they are still due.
- **Said where the task is**: the task is 待機 with the act and the time
  (`後片付けが失敗、05:18 に再試行`) when nothing else is its state; whatever
  its state, its node in the グラフ and a gate's lists carry the mark
  `再試行 05:18`, and its page and `task show` the whole line with the reason
  (`TaskWire.retry`). No line names a time at which nothing happens: a leader
  turn the mode holds says that it goes again once on ("The ladder").
- **The person is told after `REPORT_AFTER_TRIES` failures in a row**, or when
  it failed again `REPORT_AFTER_MS` or more after the first; of their own words
  that nobody takes, at once. The report is the task's (`task_stalled`, marks
  `failed <act>`), blocking, shown as its escalations are; its words follow the
  last try and the next. It does not stop the tries.
- **It closes by itself** when a try works, or when the act is no more the
  task's to be done (the question answered, the event settled, the task
  ended). 「再試行」 tries at once, and a failure then is said again at once;
  「閉じる」 is as if it had never failed: tried at once, and
  counted from one.
- **What the network's absence did is no failure** ("The network away").

#### One cause, one report

What stops one task often stops others: no leader running, no usable
profile, GitHub not answering, a card this token cannot read. Such a cause is
**one report that stands on every task it stops** (`shared_cause`,
`causeOf`), not one report for each, and not a notice beside the
tasks:

| Cause (its marks) | What stands still on it                                                                                                                            | Said                                          |
| ----------------- | -------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------- |
| `no_leader`       | the person's words with nobody to take them; an event, an answer or a screening that waits for a leader; a leader turn that failed while none runs | the words at once; else past the step's bound |
| `no_profile`      | a leader turn about the task that no profile of its purpose can run                                                                                | at once                                       |
| `github`          | its cards, not read: the read got no answer for the card, or the rate limit held it past its bound                                                 | after three failures in a row, as any act     |
| `card <key>`      | that card, which GitHub answers is not there for this token (`CardGoneError`)                                                                      | after three failures in a row, as any act     |

- **Each task is on it only while the cause is what stops it.** Every pass
  asks each task it finds stopped for its cause (`causeOf`), and brings the
  report's tasks (`Trouble.tasks`) and its words to what it found. An
  escalation of the task that stands still for the cause is shown itself, as
  with any wait that is overdue.
- **Each of its tasks is 回答待ち through it** and shows it on its page;
  `trouble list` and the Sidebar's count have it once.
- **It alerts once for as long as the cause stands**: a task that joins it
  changes its words, not its number.
- **It ends only when something shows the cause gone** for each of its tasks
  (`onCause`), or with the last of them to end:

  | Cause        | What shows it gone for a task                                                                             |
  | ------------ | --------------------------------------------------------------------------------------------------------- |
  | `no_leader`  | a leader is there                                                                                         |
  | `no_profile` | a start got past the profiles: of the turn about it, or, with none waiting, of any turn of a leader's own |
  | `github`     | GitHub answered for its cards since the report was raised, by whatever read, be it that one is not there  |
  | `card <key>` | GitHub gave that card since the report was raised, or the task links it no more                           |

  Finding nothing shows nothing. A restart forgets what was tried and in off
  nothing is tried, so either leaves the report and its tasks as they were. A
  task that is at work, or that something else has, is not stopped: the
  report leaves it but keeps it in mind (`Trouble.resting`). Stopped by the
  cause again, it is back on the same report, with no new alert. While all of
  them rest the report is shown nowhere.

- **「再試行」 tries for all of them**: every card read again, every act that
  failed on it, every leader turn held. The report stays until the tries show
  the cause gone; failing again, they say nothing new.
- **「知らせを止める」 says "I know"** (`Trouble.seen`), where another report
  has 「閉じる」. Until the cause is gone, the report stands before the person
  no more (`whatStands`): it is not counted, does not alert, and holds no
  escalation of its tasks back. Each task it stops is 待機 with the cause
  (「待機: リーダーが動いていない」), and still shows the report, with 「再試行」
  alone. A cause that went and came back is a new report, which alerts and
  counts again.
- **It is not moved** to a separate task: the work would not go on for it.

What concerns no task (a leader turn about none that no profile can run, a
card that only a gate or a line to the leader waits on) stays on the アプリ内通知 ("DevHub's own
failures").

#### The network away

While this computer has no network, or just woke from a sleep, a step that
fails says nothing about the step. The Orchestrator reads the network where
the remote machines' connections read it (Electron's `net.isOnline()`, and
the wake that `powerMonitor` tells), through one watch
(`main/orchestrator/networkWatch.ts`):

- **Away, nothing past this computer is tried**: no card is read, no leader
  turn started, no event told, no question asked of a profile. Every task
  that nothing else holds is 待機, 「ネットワーク待ち」. What stood before stands
  as it was: no step's time is counted, and no report of a stall is raised or
  closed.
- **Nothing is counted as a failure**, from the moment it goes until
  `SETTLING_MS` after it is back: a request made before ends within it. It
  is kept with its reason and tried again, with no count (`FailedAct.tries`
  0). The person's own words are the exception: they wait for a leader to be
  started here, which needs no network.
- **Nothing alerts until it is back.** A report raised as it went alerts
  then, if it still stands.
- **Back, everything is tried at once**: each failed act whatever its next
  time, each card not read, each leader turn held. Time without a network is
  no time that a step failed, a member was silent, or a review waited.
- **A member that stopped with it** is got going again once when it is back,
  as 「再試行」 on its report would; stopping again, it is reported
  ("Stopped members"). One refused its sign-in is reported as ever.
- **A wake with a network is a return.** The network is looked at when the
  loop runs and when something fails, and every two seconds while it is away.

**処理中, running or queued.** A task 処理中 whose member's run was accepted
and waits for a slot (`max_running`, "Concurrency: `run_background`") —
nothing of it started, no agent of it at work, no words handed over — is marked
**キュー待ち** on the screen, beside its state; a task 処理中 that runs
is not. Only the drawing differs: the state stays 処理中, and its counting,
its notices and how the loop handles it are 処理中's. Main reads it once,
off the facts the limit counts (`MemberRuns.queued`), into the task's wire
(`TaskWire.queued`; an agent's row reads its task's, by `taskId`),
and every view marks it the same way, the phone's page included (it draws
the same board):

- the グラフ's node: the 「キュー待ち」 chip, the first of its flags (never
  folded into the count), and its state word in the quiet colour rather
  than the working colour; its label says 「進行中、キュー待ち」;
- the node's popover: its state in the quiet colour, the chip among its
  flags; a gate's lists of what is before it and what waits on it: the
  chip beside a task's state;
- the task's view: its state's pill quiet, the chip beside it;
- the Sidebar: an agent row's tooltip `%3 (進行中 · キュー待ち): …`, the
  Orchestrator row's 「進行中 3 件（1 件キュー待ち）」.

The status bar's 「メンバー 2/2」 counts the same: the running of the limit, how many
are queued in its tooltip.

**後片付け保留.** A task whose close or drop is held at work left in its
worktrees (`cleanupHold`, "Completion") has the state of what the leader does
about it (確認中 for its notice turn, 処理中 while its member commits, 回答待ち
while the leader asks the person); with nothing running for it, it is
待機 (後片付け待ち). `task show` lists what is left (`TaskWire.cleanupHold`).

## Tasks

A **task** is DevHub's internal ticket for one piece of the orchestrator's
work (`model/tasks.ts`). It has no thread and no body: what the work is,
what it is about, who works on it, and the loop's fields.

```text
{ id, title, priority, pinned?, ephemeral?, rev, premiseRev,
  estimate?: S|M|L, scope?: [paths], deadline?: { at, setAt, weight0 },
  issue?: url, pulls: [URLs of the pull requests attached to the task],
  agents: [{ agentId, name, profileId, model?, machine, folder, branch?,
             sessions: [ids, newest last], startedAt, workedAt, seenAt, stoppedAt? }],
  approvals?: { <step>: { escalation, at, entered? } },   # the steps the person let it proceed to
  request?: { text, at },
  instruction?, escalation_answer?, events: [...], notices: [...],
  createdAt, updatedAt }
```

- **Closed is not gone: the archive**.
  The tasks file holds only what is open — a task done or dropped
  leaves it at once, an escalation closed past the last `CLOSED_ESCALATIONS_KEPT`, a handled
  trouble past the last `HANDLED_TROUBLES_KEPT` — and what leaves is appended,
  in the same write and before it, to a file of its own beside it,
  `orchestrator-archive.jsonl` (`model/archive.ts`): one line each, the record
  as stored with how it ended (完了 / 外す and why, from the decision on the task;
  answered or withdrawn; how a report was handled) and when. It is never edited
  again and never read by the loop: a lookup reads it, the first time one asks.
  Every reference resolves open-or-archived in one lookup (`closed`): `task show
N` and `escalation show N` print what it was and the record; a `devhub:task/N`
  or `devhub:escalation/N` link in a conversation, an escalation or a report is
  a quiet chip 「%N <title> 閉じた · 完了 <day>」, going nowhere; one opened from
  outside DevHub says what it was. A write that names a closed one (`task edit`,
  `escalation answer`, `trouble edit`, …) is refused with what it was: read
  only, nothing changed, where its record (`task show`) is; work that goes on is
  a new task. Numbers are never given again (the counters only grow). What
  closed before there was an archive is not in it: it is said so, and cannot be
  brought back.
- **Who makes them.** The leader creates a task before starting its
  managed agent. Start the agent with the URL and `--task T`, the task made
  for that Issue (`task new --issue`). The person can create a request with the board's **+**.
  DevHub creates a tracking task for an escalation that names no task
  ("Tracking tasks").
- **A deadline is optional.** A task carries one only when a real,
  explicit deadline is given (the person or its Issue states one); by
  default it has none, and DevHub never makes one up ("Weights, deadlines
  and the latest finish").
- **Nothing sets a state.** There is no `task status` (refused by name):
  the state is the loop's ("What the board shows"). Nothing proceeds by a
  time limit: an escalation waits for its answer or
  the person's re-check ("Re-checking at once"), and a deadline passing is the leader's to act on.
- **`rev`** counts plan changes (title, its pull requests, estimate, scope,
  deadline, edges, a gate met, completion). **`premiseRev`** counts only
  the task's substance — title, scope, its pull requests — and is what the nag's
  fingerprint reads: plan bookkeeping never moves it.
- **Kept** per profile in `<userData>/devhub/orchestrator-tasks.json`, with
  the escalations, gates and edges, written whole and atomically on every
  change; a file that does not read is moved to `.corrupt` and said (and in
  that run no Workspace is taken for a done one: each left with no agent
  closes with its folder kept). The
  file holds exactly the open tasks: a done or dropped task leaves it in the
  change that ends it, with its edges. Ids are given in order (`nextTask`),
  so an id below the counter the store no longer holds is finished.

### One controlling Issue

There is no act of linking an Issue to a task. **A task has exactly the
Issue it was made for, its controlling Issue, or none**, and the only other
links a task has are the pull requests under that Issue.

- **A task gets its controlling Issue at creation and never another**
  (`task new … --issue URL`; a GitHub blocker's task is made the same way).
  `issue assign URL --task T …` takes only T's own Issue (or one of its pull
  requests). The store allows one Issue per task, open or closed, and
  prevents two open tasks from having the same Issue. Everything that set
  or placed links before is refused by name: `task link T <issue>` (the
  named wrong turn `second_issue`), `--under` /
  `--not-under`, `task new --link`, link labels, any URL that is not a
  GitHub pull request.
- **Its pull requests are the ones on its record** (`Task.pulls`), and
  the record is the one fact for "this pull request is this task's"
  (GitHub has no API to put a pull request
  under an Issue's Development, so nothing asks GitHub whether the two
  are related). **`task link T <pr>`** attaches one: any GitHub pull
  request URL this token can read (it is read first, "Read on demand";
  one GitHub does not have, or not this token's, is not attached),
  on an open task that has an Issue. As a convenience DevHub also
  attaches what GitHub does relate to the Issue — its closing pull
  requests (`closedByPullRequestsReferences`) and its Development links,
  read with it by GraphQL — as it reads the Issue
  (`CardReads.syncPulls`, on a poll's reading): attached only.
  **Nothing is refused, warned of or taken off for GitHub lacking the
  relation.** A pull request leaves the record by **`task unlink T
<pr>`** (refused for one GitHub relates to the Issue, which the sync
  would attach again: that relation is removed on GitHub first), or when
  GitHub answers that it is not there or not this token's to read
  (`links_changed` to the main leader). A change moves the task's
  `premiseRev`. The saved pull requests are what the workflow, CI
  notices and review reminders use.
- **A task with no Issue has no links and no tracking**: no cards, nothing
  read from GitHub for it, no events from GitHub, and no workflow: its
  work is free ("Workflows"): work before its Issue ("Work with no Issue
  yet"), a request, an ephemeral check.
- **The cards** — the card tree — are the controlling Issue and its pull
  requests, and nothing else: the one set every rule reads (the workflow's
  facts, completion, the events, what is read from GitHub by URL). Another
  Issue a pull request also closes may be tracked separately.
- **Read on demand.** A command that needs a card's facts and finds it
  unread reads that card from GitHub first (`readNow`, one request per card,
  at most 20 s): `task new --issue`, `issue assign`, `task link T <pr>`,
  gates, `task show` and `task done`. A
  card that cannot be read fails the command with GitHub's reason and
  raises 「困りごと:」 (one per card and reason). The loop reads the
  cards the passes have not read the same way, as it sweeps the tasks
  ("Read on demand, as the loop sweeps").

### Discovering Issues

After the first complete read, DevHub reports open, untracked Issues on
registered Projects that are assigned to the viewer as
`devhub.untracked_issues`, each once while it stays untracked (a row of
the ledger, "The ledger"). Paused workflow states, and states marked
`drop`, are skipped. The Issue is read again before it is reported
("Reading GitHub: allow on the cache, deny on a fresh read"). An Issue
that a task tracked before is reported with the task closed last on it, how
and when, and the leader is told not to track it again without a new request
or a change since: work the master took as done often leaves its Issue open.
The leader checks for existing work or a transfer and decides which task should
track the Issue. A tracked Issue stays linked when it is reassigned.

### One item, one id

GitHub numbers a repository's Issues and pull requests together, so
`/issues/128` and `/pull/128` are two addresses of one item. DevHub tells an
item by one id (`ItemId`: the address `/issues/N`, lower case), whichever of
the two a link has; what it is (an Issue or a pull request) is asked of the
item, never of its id. Every lookup, task link, mute, ledger mark and
dependency goes by it, and links are taken apart only where they come in.

What GitHub itself holds constant is the item, not its name: a repository is
renamed, an Issue transferred. Until GitHub first answers for a link, its
item is the one its address names. When GitHub answers a link with an item of
another name, that name is the item's from then on: every task's Issue and
pull requests, gate, mute, dependency and ledger row kept under the old one
is written anew under it (`TaskStore.itemsRenamed`), the leader is told of
each task's changed link (`links_changed`), and a command given the old
address finds the same task.

Two open tasks found to have one Issue (each made under one of its names) are
both kept, and the leader is told once to choose the one that goes on
(`devhub.shared_issue`, a `shared_issue` row while they are both open).

### The task's member

**A task has one Agent**, its member (担当): the one bound to it, recorded as
one fact, `Task.member`. Its card and GitHub events, the master's words, nags,
`%T` and what an extension sends to "the agent beside" (review-relay's
comments, `agents.send`) go to it, through `memberAgentOf`; nothing guesses
another. The Agents that were it before stay on the task's record
(`Task.agents`), to be read and gone on with. An Agent is on at most one open
task: binding moves it.

- **One, whatever is wanted.** Another pair of eyes or hands (a review, an
  investigation, work in parallel) is the member's to ask of a child of its
  own (`docs/agent-gui.md`, "An Agent's children"): it hands the part over,
  waits, and takes the answer into its work, so nothing on the task has to be
  passed between Agents by the leader. The leader decides that one is wanted,
  and says so to the member.
- **Another is refused while it is open** (`memberInTheWay`): `agent new
--task T …`, `issue assign … --task T`, `task bind T A` and `agent resume` of
  an earlier one say who is on the task, how to ask it, and that it is
  replaced by stopping it first (`agent stop`). With the member closed, the
  one started, bound or resumed is the member. `task unbind T A` takes one off.
- **A resume takes its entry's place.** `agent resume` that comes back
  under a new id replaces the old entry (`succeedAgent`: its sessions,
  history kept), never binds the new id beside it. An entry
  provably superseded (stopped, and its last session one a later entry
  continued) is dropped on load and on every observation
  (`withoutSuperseded`), its place going to the entry that continued it;
  this is what left old agents 「再開できる」 beside the current one after a
  change of model or CLI. Nothing else is closed automatically.
- **Never memberless.** With no live or resumable member, `start_member`
  tells the leader at once, in the master's voice, the exact next step:
  start one, or, when agents worked on it before, have one of them go on
  (`agent resume`, or `task bind` for one that is open). Events addressed to
  the member wait on the task for it; none is dropped.
- **A member is live** when its agent is open (idle, working, asleep — a
  sleeping CLI is woken by the delivery — or stopped on a prompt). A
  member whose agent is closed is **resumable** when its CLI session can be
  resumed (`agent resume`); else the task has no member. A closed member
  with something known in the way of its resume (its profile retired, its
  removed worktree of no one clone: the obstacle main reads from the
  task's record for the board's pill, `setResumeObstacles`; a branch that is gone is cut again, never in
  the way) is not resumable: the task has no member, and
  `start_member` tells the leader so with the obstacle's sentence
  (「担当 … は再開できません: …」).
- **A member in error** (its CLI failed, or reads `unknown`) is still the
  member: the loop delivers to it, or resumes it; it never asks the leader
  for a second one while it exists.
- **How a task gets its member**: `agent new --task T …`, `issue assign …
--task T`, `agent resume %T` (in its own entry), `task bind T A` (moving A
  off any other task), and the person's 「Orchestrator で管理」 followed by
  the leader's bind.

### Managed agents

Every agent carries one flag, **managed** (`Agent.managed`); only a managed
agent must work on a task ("Every managed agent works on a task", below). The flag is
set by who started it: anything the orchestrator's side starts — the
leader, a fork, a managed agent, a run DevHub carries out for them — is
managed; what the person starts in the window is not, unless they hand it
over (**Orchestrator で管理**, `agent manage`). Nothing the person
does takes one back. A managed agent is never a member of a Workspace's
group chat (`docs/group-chat.md`). Workspaces carry the same flag. The details of
the flag, its UI and its events are in "Managed agents and Workspaces"
below.

**The orchestrator names everything.** For work the orchestrator's side
starts, DevHub derives no name: `issue assign` takes `--branch`,
`--worktree-name` and `--name` and requires an explicit URL and `--task`
that already links it. Unmanaged `issue assign` can use DevHub's name
and link the item to the task the person supplies. `agent new` takes `--name`, and in a
clone's main checkout `--branch` and `--worktree-name`; `workspace open
--worktree` takes `--worktree-name`. A call without one is refused, naming
the flag. One rule for the three (`unnamed`, `model/startRules.ts`), by who
asks and not by `--managed`: a managed start of the person's may leave any
name to DevHub. `--worktree-name` is one path segment, taken exactly (a folder
already there, or the branch checked out elsewhere, is refused). The
person's own starts keep DevHub's derived names (`<repo>_<branch>`). The
branch is never renamed when the work moves to an Issue's task. A
tracker's Issue (one in another repository than the code, `issue assign
--repo`) is the one name DevHub checks: the branch must name it as GitHub
writes a reference across repositories (`feature/acme/tracker#9-…`,
`issueName`), because the branch is where DevHub reads a Workspace's
Issue from and a bare `9` is the code repository's own #9; a branch that
does not is refused, saying the form. The leader puts the tracker in the
worktree's folder name too (`app_acme-tracker-9`).

**A clone's main checkout is git's answer, asked when it matters.**
Whether `agent new`'s Workspace is one (so `--branch` and
`--worktree-name` apply, and from the orchestrator's side are required)
is asked of git on the Workspace's own machine — an SSH Workspace's host
— at that moment (`readCheckout` in
`shell/gitReadings.ts`): the top of a
non-bare checkout whose git directory is the repository's own (not a
linked worktree's), with an `origin`. It is never read off the Sidebar's
last status round, whose failure on a loaded host left no facts and read
as "no repository". git that does not answer — a
timeout (the 30 s every read of a repository gets, on any machine), a
connection that failed, git exiting with an error — refuses the start
with git's own reason and changes nothing; only git's "not a git
repository" is the answer "no repository". `agent new` with neither flag
asks git only from the orchestrator's side.

`workspace open <w> --worktree <branch> …` takes an open Workspace's id for
`<w>`: the worktree is made of that Workspace's folder on its own machine
(on an SSH Workspace's host, its git run there as every other git of the
Workspace), never of a folder of that name where `devhub` was typed.

**Every managed agent works on a task.** A managed agent bound to no open
task is **untasked** (△ on its row, `agent.untasked` to the leader as a
leader turn, said once while it stands — a row of the ledger — and again
only once it settled and came back): the leader binds it (`task bind`) or
stops it after asking about unpushed work. Not while it is an open escalation's contact. A start
with `--task` binds the agent the moment its id is known, so it is never
untasked for one reading.

### Roles: what each session may do

Every session DevHub starts for the orchestrator's work carries its role
and subject in `DEVHUB_CONTEXT`, space-separated `key=value` words
(`orchestrator/sessionContext.ts`): `role=router`; `role=handler task=3
esc=5 delivery=fork-2` (a leader turn screening escalation 5); `role=gate-check gate=4 delivery=fork-3`;
`role=worker task=12 item=<Issue URL>`. Whoever makes the agent says what
it is for (a delivery's fork its delivery, a start for a task that task),
and its launch reads it from that creation (`shell/launchContext.ts`);
a relaunch reads the task it is bound to. It tells the session, and DevHub
never reads it back: who a caller is comes from what DevHub has now (the main
leader, a running leader turn, the open task an agent is bound to), since a
session may write its own environment. Nothing is filled in from it: the CLI
is strict, and every
argument that names a subject (`--task`, `--agent`, an escalation's or a
gate's id, `trouble new`'s `--task` or `--no-task`) is given. A caller with no
context (the person's terminal) is not limited.

**Who may run a verb is said on its card** (`VerbCard.by`,
`model/verbCards.ts`: the person, the leader, a member, any other Agent) and
judged in one place, before its function is reached
(`main/cli/tell/mayRun.ts`). A verb that is the person's alone is no
Agent's, whatever its role, and who runs one is read from the process that
connected (`cli/whoConnected.ts`), not from what its environment says. What
rests on what a command turns out to reach is asked further on: an Agent's
grants and a terminal's rights by what carries it out (`VerbCard.held`), and
another's Agent of the person (`docs/decisions/layout.md`, "Who may do
what").

The rules never leave an agent stuck. A member's act outside its own lane
runs and the leader is told (a `task.notice` on the member's task); its
`task drop` / `task cleanup`, which discard a task's agents and worktrees,
are not run but asked of the leader. Each refusal says who may run it, what
to do instead and, to a member, how to report it as a trouble if it is
wrong.

| role                     | may                                                                                                                                                                                                                        |
| ------------------------ | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| worker                   | its own task's work as is; another task's, and the plan's upkeep, run and the leader is told; what discards a task's work is asked of the leader; what is the master's own or the leader's is refused                      |
| gate-check               | its own gates; another subject's act is recorded as also acted on                                                                                                                                                          |
| handler (a fork)         | anything but the master's own verbs; its subject is a focus, not a limit; screens the escalations it is given and withdraws them; while its subject is an escalation (`esc=N`), no verb that reads an agent's conversation |
| router (the main leader) | anything but the master's own verbs; recorded; and its housekeeping ("Completion")                                                                                                                                         |

Which verb is which is its card's to say, and the table of the verbs ("Rule
cards") is rendered from the cards. What an act leads to is the card's class
(`VerbCard.class`), every card saying one: `read` (changes nothing), `transcript` (reads what is an Agent's
own, its conversation, its state or what is noted on it, or waits on it:
read, but never a screening turn's), `upkeep` (the
orchestrator's: a member's runs and the leader is told), `gate` (upkeep a
gate check does on its own gate), `discard` (ends a task's work: a member's
is asked of the leader) or `act` (work on a task: a member's on another task
runs and the leader is told). A line of which one form only reads is two
verbs, of one spelling (`agent meta`, `agent-access`, `secrets approve`,
`orchestrator mode`): each has its own card. So a new verb is placed by its
card, and what it is about — the task, the escalation, the gate — is read
from the arguments its card declares (`main/cli/tell/subjects.ts`).

**Who is told of each verb** is the verbs' rule cards ("Rule cards"): the
leader's charter, the gate checker's brief, `/devhub-member`, the skills
every agent DevHub starts reads (`/devhub`, `/devhub-terminal`,
`/devhub-browser`: "anyone"), and `--help` alone ("help"):

<!-- prettier-ignore-start -->

| reader | verbs |
| --- | --- |
| leader | `help`, `workspace open`, `workspace close`, `profile list`, `agent new`, `agent child`, `agent read`, `agent send`, `agent ask`, `agent goal`, `agent answer`, `agent forward`, `agent stop`, `agent restart`, `agent resume`, `issue actions`, `issue assign`, `browser navigate`, `usage`, `focus`, `link`, `status`, `task new`, `task edit`, `task deadline`, `task after`, `task before`, `task deps set`, `task priority`, `task plan`, `task gate new`, `task gate pass`, `task gate wait`, `task gate edit`, `task gate remove`, `task link`, `task unlink`, `task bind`, `task unbind`, `task done`, `task drop`, `task cleanup`, `task show`, `task workflow enter`, `escalation new`, `trouble new`, `trouble list`, `trouble show`, `trouble edit`, `trouble separate`, `trouble screen`, `escalation reraise`, `escalation show`, `escalation list`, `escalation edit`, `escalation screen`, `escalation withdraw`, `memory show`, `memory edit`, `memory forget` |
| gate | `help`, `agent send`, `task plan`, `task gate pass`, `task gate wait`, `task show`, `trouble new` |
| member | `agent new`, `agent child`, `issue assign`, `browser navigate`, `link`, `board`, `task edit`, `task link`, `task unlink`, `task done`, `task show`, `task workflow enter`, `escalation new`, `trouble new`, `trouble list`, `trouble show`, `trouble edit`, `trouble separate`, `escalation reraise`, `escalation show`, `escalation edit` |
| anyone | `help`, `skill`, `workspace list`, `workspace show`, `workspace open`, `workspace close`, `profile list`, `agent list`, `agent show`, `agent new`, `agent child`, `agent rename`, `agent meta`, `agent read`, `agent send`, `agent interrupt`, `agent ask`, `agent goal`, `agent loop`, `agent requests`, `agent answer`, `agent forward`, `agent wait`, `agent wait --any`, `agent stop`, `agent restart`, `session list`, `session meta`, `agent resume`, `group ask`, `group show`, `issue actions`, `issue assign`, `browser navigate`, `browser navigate-back`, `browser snapshot`, `browser click`, `browser type`, `browser wait-for`, `browser take-screenshot`, `browser handle-dialog`, `browser file-upload`, `browser downloads`, `browser ask`, `browser logins`, `browser fill-login`, `browser fill-secret`, `browser status`, `browser log`, `browser cdp-endpoint`, `browser run`, `pane`, `pane list`, `term`, `term capture`, `usage`, `usage --by`, `secrets exec`, `secrets askpass`, `command list`, `run`, `focus`, `notify`, `board`, `status`, `task new`, `task deps set`, `task priority`, `task done`, `task drop`, `task show`, `task list`, `trouble new`, `trouble list`, `trouble show`, `trouble edit`, `trouble separate`, `escalation show` |
| help | `settings check`, `workspace manage`, `agent manage`, `browser navigate-forward`, `browser reload`, `browser press-key`, `browser hover`, `browser drag`, `browser select-option`, `browser fill-form`, `browser tabs list`, `browser tabs new`, `browser tabs select`, `browser tabs close`, `browser evaluate`, `browser console-messages`, `browser network-requests`, `browser close`, `secrets set`, `secrets list`, `secrets refs`, `secrets logins add`, `secrets logins edit`, `secrets logins remove`, `secrets logins list`, `secrets approve`, `secrets log`, `secrets migrate`, `agent-access`, `secrets delete`, `extensions list`, `extensions update`, `extensions forget`, `debug keys`, `perf`, `debug cpu-profile`, `orchestrator start`, `orchestrator status`, `orchestrator stop`, `orchestrator restart`, `orchestrator mode`, `orchestrator pause`, `orchestrator resume`, `orchestrator recheck`, `orchestrator forks`, `orchestrator forks stop`, `orchestrator forks drop`, `orchestrator events`, `orchestrator emit`, `orchestrator timer list` |

<!-- prettier-ignore-end -->

**The parent is DevHub's.** Every agent an Agent starts gets
`parent=<who started it>` in its metadata from DevHub (`cli/tell/starts.ts`,
`tag`): the starting Agent's id, and for a leader (the main leader or a
fork), which also takes what it resumes, the main leader's. `agent list
--meta parent=<id>` finds them all, and it says whose an Agent is to end
(`docs/decisions/layout.md`, "Who may do what"), so nobody gives it:
`--meta parent=`, `agent meta … set parent` and `session meta … set parent`
are refused, saying DevHub records it. `--meta` where it is no flag
(`task new`, …) is refused naming the commands that take it: `agent
new` and `issue assign` to tag, `agent list` and `session list` to
filter.

**Who is the main leader**: the caller whose agent id (the last field of
the `DEVHUB_ORIGIN` DevHub puts on the agent's process) is the live
orchestrator's; its tools and the subagents of its own CLI inherit it. A
fork is another agent, so it is not. A role a caller states is never read
for this.

### Work with no Issue yet

Some work comes before its Issue: reading error logs to find out what to
write in one. It is a task with no Issue, with a worktree and an agent
bound to it like any other. Once the member has filed the Issue, the work
goes on in **a task made for that Issue**: the leader makes it (`task new
--issue`), binds the agent to it (`task bind`), and drops the
investigation task (`task drop`; its agent and worktree moved on, so the
cleanup leaves them). A pull request only comes after that: it hangs under
the Issue.

```sh
devhub --tell workspace open ~/src/app --worktree investigate-api-500s --worktree-name app_investigate-api-500s
devhub --tell task new --title "API 500 エラーの調査"   # %12
devhub --tell agent new --workspace ~/src/app_investigate-api-500s --profile claude \
    --managed --task 12 --name "API 500 investigation" --prompt -
# … the agent investigates, and files the Issue (gh issue create) …
devhub --tell task new --title "API 500 の修正" --issue https://github.com/acme/app/issues/130   # %13
devhub --tell task bind 13 <agent>
devhub --tell task drop 12
```

In the window, the Open Workspace picker (`Cmd+Q f`) offers what is typed as
a **New Branch** row beside the repository's branches: the branch, started
from the default, in a worktree of its own; `⌘↵` starts an agent there too,
unmanaged like every agent the window starts. The row is always the **last**
one — after the branches, the folders and New Project…/Clone Project…/SSH/
Other… — and never the one the sheet starts on, so Return after typing part
of a branch's name opens that branch rather than cutting a new one; `↑` from
the top row reaches it.

- **The branch is named by whoever starts the work**, whole, and DevHub
  makes nothing up: `workspace open --worktree` takes any branch, as the
  picker's branch rows always did. It is checked out if it exists (here or
  on a remote) and otherwise started from `origin`'s default branch, as an
  Issue's is. The `/devhub` skill suggests `investigate-<a-few-words>`.
- **The folder is named by whoever starts the work too**: from the
  orchestrator's side `--worktree-name` is required and taken exactly
  ("Managed agents"). The person's own `workspace open --worktree` and the
  picker keep `<repo>_<branch>` (`branchWorktreeDirectory`, `/` and other
  awkward characters as `-`).
- **A task with no Issue is driven like any other** (with no workflow, its
  work free: "Workflows"), so investigating is never a stray to be closed. The agent
  and its sessions stay where they were when it moves to the Issue's task.
- **The Issue just filed** and not on a registered Project yet is simply
  not in the population, so it is the leader's `task new --issue` that
  makes its task.
- **The branch is not renamed when the work moves to the Issue's task.** _Why_: the agent
  is working in it — its shell, its CLI session's folder, maybe a pushed
  branch with a pull request — and the folder cannot follow a rename
  without moving the agent; the Orchestrator links by the task, never by
  the branch. If the team names branches by Issue, the agent renames it
  itself (`git branch -m 130-api-500s`) before pushing.

### `status`: one subject's whole state, in one call

A line never carries state. What a subject is now is one call, `devhub
--tell [--json] status <subject>`, the subject being what a line names it
by: a task (`%12`, or `#12`), an item (`acme/app#123` — an Issue's or a
pull request's number alike — or its URL) or an agent (its id, a 4+ prefix,
or its name). Built from the reading the loop was just made from
(`BoardWire.status`), never fetched for the call:

- **a task**: the task as the board has it (state, links, agents,
  what it waits on, its escalation, its loop fields), its linked items as DevHub read them (state, assigned, in
  the population, lanes, pull request: state, review decision, unresolved
  conversations, checks) and its agents (status, managed, the clause each
  fails);
- **an item**: its kind, state, whether it is assigned to the viewer and in
  the population, its lane on each watched Project, its pull request, the
  open tasks that link it;
- **an agent**: its status and management, the task it is bound to (id,
  title, state), and, bound to none, that it needs one and since when
  (`needsAction`).

```text
$ devhub --tell --json status %12
{ "subject": "task",
  "task": { "id": 12, "title": "設定画面のレビュー対応", "state": { "kind": "neglected", "next": … },
            "links": ["https://github.com/acme/app/issues/8", "https://github.com/acme/app/pull/9"], "agents": [{ "agentId": "a1b2c3d4-…", … }],
            "escalations": [], … },
  "items": [{ "kind": "pr", "ref": "pr=acme/app#9", "state": "open", "assigned": true, "inPopulation": true,
              "projects": [{ "project": "acme/7", "lane": "Review" }],
              "pull": { "number": 9, "state": "open", "review": "changes_requested", "unresolved": 2, "checks": "failing" } }],
  "agents": [{ "id": "a1b2c3d4-…", "name": "PR 9 review", "ws": "web", "status": "idle", "managed": true,
               "needsAction": null }] }
```

An item DevHub has not read (on no registered Project, linked by no task)
is refused with what it does read.

### Resuming the agent that did the work

Work comes back: a pull request gets review comments, CI fails after a
merge, the person answers a question the work stopped on. The agent that did
it has the context — its conversation, its folder, its branch — so it is
that agent the orchestrator brings back, not a new one.

**The task holds it.** Each task keeps the agents bound to it, managed
Claude and Codex ones, after they stop and across restarts: each agent's
id, name, profile, machine (`local` or `ssh:<host>`), folder, branch, the
CLI sessions it ran (newest last, at most 10) and when it was last seen and
stopped (`TaskStore.observe`, on every save of the state, with the session
the session-meta keeper knows each runs; at most 8 agents a task). The
keeper knows an agent's session when its CLI names it (its conversation
tells main, `ConversationRegistry.onSession` / `EngineClient.onSession`,
once per session, again after `/resume`); a save never asks a CLI or
reads the filesystem for it. An agent
that goes on with a recorded session (`agent resume`, Reopen Closed,
`/resume`) takes its entry's place under its new id — the same conversation
is the same agent. What the tasks file keeps of it follows it to the new id
(`withAgentsNow`: the questions it raised, the gates that wait on it, the usage
limit it stopped at, an answer on its way to it); a request its CLI made, or a
stop, is of the run that ended and keeps that run's id. The entry keeps the ids
it had (`ranAs`, at most 10), by which a command and a `devhub:agent` link
still name it (`agentNow`), and what still runs under one of them is ended before the agent goes on
(`docs/process-model.md`).

**Which agent `%T` names** (`memberAgentOf`, `model/taskAgents.ts`). `%T`
always names the task's member (`Task.member`), never one that was it
before: with none recorded it names none, and a message (`agent send %T
--text …`) reaches the member only while it is open.

**The verb.** `devhub --tell agent resume %<T>|<agent> [--prompt
TEXT|-]` brings back the agent the task names (above) — or one of a task's
stopped agents by its id, a 4+ prefix or its name — on its latest session,
in its own folder on its own machine (an SSH host's included; a worktree
that is gone is checked out again, as for a session), through the existing
resume path: a GUI agent, its name, metadata and management given back,
bound to the task again. `--prompt` is its first message. A session id still works as before. When it cannot, it says so
and does nothing, and the charter tells the orchestrator to start a new
agent then (`agent new --task T …`): no agent bound to the task; the agent is
open now and well (nothing to resume: `agent send`); it stopped before its
CLI named a session; it ran a CLI DevHub cannot resume, or a profile that
is gone; its record does not say where it ran (written before DevHub kept
that); its CLI no longer has the session in that folder (asked of the CLI
by the session's id, not looked for in a listing, when the agent stopped and
again at the resume; the task's record keeps the answer, which the board
reads). An open row on the
session that is broken (a failure on it, a Stop that did not finish) is
stopped first and the session started afresh.

### Choosing the model

An agent the orchestrator starts runs on the model its work needs, not
always the profile's (often the strongest and dearest): `agent new`, `issue
assign` and `agent resume` take `--model <name>` — Claude's aliases
`haiku`, `sonnet`, `opus`, `fable`, or a full model id, passed through as it is
(`model/agentModel.ts`). Only a Claude profile takes it; any other kind is
refused, saying so, before anything starts (Codex has a `--model` of its
own, but not these names, and a GUI Codex agent's model is chosen over its
app-server: no mapping is safe).

The model goes into the agent's profile snapshot as Claude's one
`--model`, **in place of** any `--model` the profile's arguments carry
(never a second one beside it). So a restart of DevHub and Restart Session,
which start the snapshot again, keep it. That it was chosen is kept beside
it (`AgentProfile.chosenModel`, `profile_chosen_model` in `state.json`):
DevHub also names `[agents.claude] model` on the command line of a session
whose profile names none (`model/cliDefaults.ts`), so the arguments alone
cannot say whether `--model` was given. It is also written down under the
agent's CLI session in `session-meta.json` (beside its metadata and
management) whenever it differs from the profile's own, and a launch that
resumes that session — `agent resume` (by session or `%T`), the picker's
earlier sessions, Reopen Closed — is started
on it again; the task keeps it too (`TaskAgent.model`). `agent resume
--model` is the one way to change it: a stronger model for an agent that
failed or looped on a cheaper one.

It is shown where the agent is: `agent list` (`model <m>`), `agent show` (its
model, and where it came from as far as that is known: chosen with
`--model`, the profile's, or else named by the profile, DevHub's default or
the session it resumes, never a `--model` that was not given; `--json`
`model`, `chosenModel` and `profileModel`), `profile list` (each Claude
profile's own `model`). In the window a quiet badge follows an agent row's
words only when its start chose its model (`AgentProfile.chosenModel`) — and a
word after the agent's chip in a task's view; the row's tooltip says
`モデル: <m>`. The charter (10, below)
and `worker_guide` say which member fits which work.

## Workflows

**The workflow is the single source of process rules**: what state the work
is in, whether it waits, who acts, which state needs the person's
permission to enter, where the work may be declared done, and where
DevHub closes it. A task has at most one:

- **its Project's workflow** — `[[orchestrator.github.workflows."OWNER/N"]]`
  — when its controlling Issue is on a registered Project that has one (on
  several, the first in `[orchestrator.github] projects`);
- else **the default workflow**, when one is configured
  (`[orchestrator.github] default_workflow = "OWNER/N"`, naming one of the
  workflows): for a task whose Issue is on no Project with a workflow;
- else **none**: a task with no Issue, or none configured. **Without a
  workflow, work is free**: nothing gates a state, the member proceeds as
  it judges (asking the master before what cannot be undone), and
  `task done` is allowed. There is no built-in workflow.

### States

```toml
[orchestrator.github]
projects = ["example/42"]

[[orchestrator.github.workflows."example/42"]]
name = "ready to work"
work = "active"
primary_entry_point = true
entry = { lane = "Queue", assign_to_me = true }
when = [
  { fact = "issue.state", equals = "open" },
  { fact = "issue.lane", equals = "Queue" },
  { fact = "issue.assigned_to_me", equals = true },
]
instruction = "Start the work and record the result on the controlling Issue."

[[orchestrator.github.workflows."example/42"]]
name = "ready to merge"
work = "active"
approval = "deliverable"
entry = { lane = "Merge" }
when = [
  { fact = "issue.state", equals = "open" },
  { fact = "issue.lane", equals = "Merge" },
  { fact = "issue.assigned_to_me", equals = true },
]
instruction = "Merge the pull request and close the Issue."

[[orchestrator.github.workflows."example/42"]]
name = "blocked"
work = "waiting"
when = [
  { fact = "issue.state", equals = "open" },
  { fact = "issue.lane", equals = "Blocked" },
  { fact = "issue.assigned_to_me", equals = true },
]

# What an assignment means is this workflow's to say: here an open Issue
# that is not assigned to me (someone else's, or nobody's) waits, nobody
# nudged — 待機 (担当が他の人). Without this state such an Issue would match
# no state above and be said as unmatched; a workflow whose states do not
# ask about assignees works on anybody's Issue. While it is someone else's,
# its failing CI and unresolved review threads are not said (mute).
[[orchestrator.github.workflows."example/42"]]
name = "担当が他の人"
work = "paused"
mute = ["ci_failing", "review_comments"]
when = [
  { fact = "issue.state", equals = "open" },
  { fact = "issue.assigned_to_me", equals = false },
]

[[orchestrator.github.workflows."example/42"]]
name = "finished"
done = "auto"
when = [
  { fact = "issue.state", equals = "closed" },
  { fact = "cards.all_closed", equals = true },
]

[[orchestrator.github.workflows."example/42"]]
name = "closed, pull request open"
work = "paused"
when = [
  { fact = "issue.state", equals = "closed" },
  { fact = "cards.all_closed", equals = false },
]
```

- **`when`**: every condition must hold (`equals` for strings and booleans,
  `starts_with`, `contains` for lists, `not = true` to negate). An unread
  fact stays unread, negated or not. States must not overlap; an optional
  last state with `when = []` matches when no other does.
- **`work`**: `active` — the member acts (the loop drives it);
  `waiting` — the work waits on something outside, recorded as a gate (the
  task is gated while a gate is before it; with none, DevHub gives the
  leader the notice `wait_unrecorded`); `deferred` — may wait on a gate,
  none required; `paused` — gated, nobody nudged: the task is 待機 and
  the reason said is the state's own name (`待機 (担当が他の人)`,
  `待機 (レビュー中)`), so name a paused state for what it waits on.
  Required on every state
  but a `done = "auto"` one, which takes none (nobody works there).
- **`approval = "<step>"`: the state is entered only with the person's
  `approval`** for that step ("Escalations"). The gate is on **entering**,
  never on staying (leaving is `exit_approval`'s, below): moving between
  free states (In Progress ↔ Blocked) needs nothing. Read as:
  - the state matches only while the step is **proceeded** for the task
    (`Task.approvals[<step>]`, recorded when the person answers
    「すすめてよい」 on an `approval` for that step);
  - once the task has been read in a state of that step, the approval is
    **in use**; it stays while the task is in a state of that step,
    whatever moves meanwhile (a new head, a change of substance): staying
    is never gated;
  - leaving every state of that step **consumes** it: coming back needs a
    new `approval`;
  - entering without it — a member or a person moving the card on GitHub —
    does not match, and the move is said to whoever must fix it ("Guarded
    moves", below), whenever it is seen; DevHub never writes it back.
    The member asks with `escalation new … --step <step>`: naming the step
    is what makes the escalation an `approval`. `--step` is never
    implied, even with one step in the workflow: without it the
    escalation is a plain question (a policy, whether to write to
    someone, a request for production work), whose answer records
    nothing. The `entry`
    of such a state requires it too. Not on the primary entry point, nor on a
    `drop` state (refused on load).
- **`exit_approval = "<step>"`: the state is left only with the person's
  `approval`** for that step: once the task was read in it, a reading in
  any other state (or in none) while the step is not proceeded is a
  guarded move, said ("Guarded moves"). For a state the work must not
  leave on its own — a review the person holds, a release waiting on them.
  The approval is asked and recorded as for `approval` (`escalation new …
--step <step>`); it is in use while the task is in the
  state and consumed when it leaves. `task workflow enter` out of the
  state is refused without it. Not on a `done = "auto"` or a `drop` state
  (the task does not stay there; refused on load). A state may have both.
- **The fact `approved`**: the set of the task's proceeded steps (as
  above). `{ fact = "approved", contains = "<step>" }`, usually with `not
= true`, lets another state say that the step is _not_ proceeded yet; the
  gated state needs no such condition (its `approval` implies it). The step
  named must be the `approval` or `exit_approval` of some state of the same
  workflow (refused on load otherwise). For two states that share one lane — the master's
  `alice/1`, whose lanes cannot be changed:

  ```toml
  [[orchestrator.github.workflows."alice/1"]]
  name = "実装"
  work = "active"
  when = [
    { fact = "issue.state", equals = "open" },
    { fact = "issue.lane", equals = "In Progress" },
    { fact = "approved", contains = "publish", not = true },
  ]
  instruction = "実装し、レビュー公開してよいかを escalation new --step review で聞く。"

  [[orchestrator.github.workflows."alice/1"]]
  name = "レビュー公開"
  work = "active"
  approval = "publish"
  done = "confirm"
  when = [
    { fact = "issue.state", equals = "open" },
    { fact = "issue.lane", equals = "In Progress" },
  ]
  instruction = "プルリクエストをレビューに公開し、公開できたら task done で報告する。"

  [[orchestrator.github.workflows."alice/1"]]
  name = "完了"
  done = "auto"
  when = [
    { fact = "issue.state", equals = "closed" },
    { fact = "cards.all_closed", equals = true },
  ]
  ```

  Before the approval only 「実装」 matches; after 「すすめてよい」 only
  「レビュー公開」, and it stays so while the work goes on there (a new head
  does not send it back). Without the `approved` condition both would
  match once proceeded — a choice, not a state.

- **`done`: how the task is done in this state** ("Completion"). One key,
  one of three; without it `task done` is not refused: it raises the
  `done` escalation with the state said at the report's head (which
  states allow it), for the master to judge:
  - **`done = "confirm"`**: the member (or the leader) may declare the
    work done here with `task done`; it raises the `done` escalation and
    the master's 「完了」 closes the task. For a workflow whose work ends
    before the Issue closes (the review published, the merge someone
    else's).
  - **`done = "self"`**: `task done` here is not confirmed by the master.
    It closes the task at once, with no `done` escalation, doing what the
    master's 「完了」 does: the cleanup runs (`TaskEndings.#end`: its agents
    stopped, its worktrees removed). The cleanup comes first: a worktree
    with uncommitted or unpushed work holds it ("Completion": the
    cleanup's hold — `task done` says so, the leader is given
    `cleanup_leftovers`), a step that fails is tried again as a close's is;
    either way the task stays open and nothing is said or told. Closed, the
    log says it (who ran `task done`, the state, the setting).
  - **`done = "auto"`**: DevHub closes the task by rule, with no agent's
    turn, as soon as the task is read in this state: the completion
    evaluator, at the start of every pass ("Completion"). What "over"
    means is the state's own `when`, nothing built in — usually
    `{ fact = "cards.all_closed", equals = true }` beside the Issue's
    state. Nobody works there, so the state takes no `work` and is never
    nudged; it takes no `entry` (DevHub enters a task into a state to put
    work back in, and entering this one would close it), no `drop` (one
    state either drops the task or closes it) and needs conditions of its
    own (a catch-all `when = []` would close every task the other states
    miss) — each refused on load, naming the state. `task done` there
    closes the task at once too, as with `"self"`.

  `done` with any other value is refused, naming the state.
  `work = "complete"`, `done_allowed` and `done_confirm` are gone: each is
  refused on load, saying what to write (`done = "auto"` and the fact
  `cards.all_closed`; `done = "confirm"`; `done = "self"`).

  ```toml
  [[orchestrator.github.workflows."alice/1"]]
  name = "レビュー公開"
  work = "active"
  done = "self"   # task done closes the task here, unconfirmed
  when = [{ fact = "issue.lane", equals = "In Review" }]
  ```

- **`mute = [<event>, …]`: the task's events that are not said while it
  is in this state**. The events are the ones DevHub observes on the
  task's cards: `ci_failing` (a pull request's checks failing),
  `review_comments` (unresolved review threads waiting on us),
  `review_approved`, `changes_requested`, `conflict`, `comment`,
  `mention`, `pr_closed`, `issue_closed`, `pr_under_closed_issue`,
  `cards_closed`. A muted event is told to nobody — not the member, not
  the leader, no trouble — and its row leaves the ledger;
  once the task is read in a state that does not mute it, it is said if
  it still holds. Which tasks are muted is the state's `when`, like
  everything else: for "no CI or review notices on an Issue assigned to
  someone else", put `mute` on the state whose conditions say
  `issue.assigned_to_me = false` (the example above). Read in the one
  place a task's observations are read (`readInvariant`); a reading not
  decided (unread, ambiguous, unmatched) mutes nothing. Any other name,
  an empty list or a repeat is refused on load, naming the events.
- **`instruction`**: what the member is told in this state (`task show`
  prints it with the state; the nag carries it).
- **`entry`**: what DevHub writes to put an Issue into the state (its Status
  lane, the viewer as an assignee); a state without one cannot be entered
  by DevHub. An entry is offered whenever its changes would make the
  whole state true — whose Issue it is plays no part in that. The write
  itself is refused, with that reason, on an Issue someone other than the
  viewer is assigned to (`changeWorkflowPlacement`: DevHub's own hand on
  GitHub, not a rule about the task).
- **`primary_entry_point = true`**: exactly one state per workflow, with an
  `entry`: where work outside the workflow is put back in. Validated on
  load.
- **`drop = true`**: a task whose Issue matches the state is **dropped by
  rule**: in the pass, DevHub drops the task itself (`task drop`) — its
  agents stopped and its worktrees removed as at completion — and logs it
  (`[task.drop]`); the main leader is not told ("What reaches the main
  leader"). GitHub is not
  touched: the Issue is neither closed nor unassigned. Only on facts read:
  a state unread or undecided drops nothing. A dropped task is not
  tracked any more; it comes back only if the leader tracks its Issue
  again (an Issue assigned to the person that no task tracks is brought to
  the leader). For a state like 「着手前・担当外」; a `paused` state
  without `drop` (「レビュー中・担当外」) keeps the task, which still
  receives its events. Not with `entry` or `primary_entry_point` (a state
  DevHub enters a task into is not one it drops it from): refused on load.
  | Facts | Meaning |
  | ----------------------------------------------------------------------------------- | --------------------------------------------------------------------------------- |
  | `issue.state`, `issue.lane` | the controlling Issue's state and Project Status (by name) |
  | `issue.assigned`, `issue.assigned_to_me` | whether anyone, or the viewer, is assigned |
  | `issue.assignees` | the assignees' logins, lower-cased (`contains`: one login) |
  | `pull.exists`, `pull.state`, `pull.base`, `pull.head_branch`, `pull.authored_by_me` | the first explicitly linked PR, as observed (no PR linked: every `pull.*` fact is its absence — `""`, `false`, no markers — never "not read"; a deleted author is not me) |
  | `pull.review`, `pull.checks` | its review decision and check rollup |
  | `pull.comments` | bracketed markers at the start of lines in unresolved review threads (`contains`) |
  | `wait.met` | descriptions of gates met for the task (`contains`: one whole description, see below) |
  | `cards.all_closed` | the controlling Issue and every pull request of the task read closed or merged |
  | `approved` | the task's proceeded steps (`contains`; a step some state's guard names) |

`wait.met` holds each gate met before the task as its node words it
(`termShort`: an `external:'<what>'` gate as `「<what>」`, cut to its
first 24 characters; several conditions joined with `/`), and `contains`
matches one of them **whole**: `contains = "「レビュー」"` is met by
`external:'レビュー'`, not by `external:'レビュー (2 人)'`. Words added to a
gate's condition change what it records, so the state does not match.

**Nothing but the workflow reads an Issue's facts for the task's state**.
DevHub has no rule of its own about an assignee, a lane, a label or a
review: an open Issue is workable, a closed one closed, and everything
else is what the matched state says (`work`, `done`, `drop`). What an
assignment means differs by team, so a workflow that cares says so in
its conditions: the example's 「担当が他の人」, above,
and the states where the person works add `{ fact = "issue.assigned_to_me",
equals = true }` (states must not overlap). Variations, by the same facts:

| To say                                      | Conditions                                                                                        |
| ------------------------------------------- | ------------------------------------------------------------------------------------------------- |
| assigned to me                              | `{ fact = "issue.assigned_to_me", equals = true }`                                                |
| assigned to someone else only               | `{ fact = "issue.assigned", equals = true }`, `{ fact = "issue.assigned_to_me", equals = false }` |
| nobody assigned                             | `{ fact = "issue.assigned", equals = false }`                                                     |
| a named person is (not) among the assignees | `{ fact = "issue.assignees", contains = "bob" }` (`not = true`)                                   |

What the state does with it is its `work`: `paused` to wait quietly (the
task is kept and still receives its events, but those the state lists in
`mute`), `paused` with `drop = true`
to stop tracking it, `waiting` to wait on a recorded gate, `active` to
work on it all the same. A workflow with no such condition holds nothing
by assignment, and neither does a task with no workflow.

### Reading and entering

- **When.** The facts are read on every GitHub reading, and the controlling
  Issue again when its member ends a turn (the turn-end check).
- **Unread or undecided.** Facts not read yet leave the state unread —
  only while their read is in flight: a fact missing is read on demand at
  once ("Read on demand, as the loop sweeps"), and a read that failed is
  said on the task. **The task says why it is unread** (`UnreadWait`;
  a read is expected to settle within seconds of the board showing it
  unread): 読込中 while the read is on its way,
  読込失敗 with why from a read of its cards that failed until one succeeds
  (and when it is read again: at the time its spacing gives, at once, or
  after the rate limit's reset; failing on, it is a report on the task, "One cause, one report";
  a sweep whose read throws marks each of its cards so, never only a log
  line), 読込待ち with the reset
  while the rate limit holds the reads — on its node, its page and the
  CLI's state (`未読 (カード未読: …)`); never a bare 未読込;
  several states matching fully is a choice, made by the `quick_text`
  profile from the same snapshot; matching none is **unmatched**. All three
  are shown as 「ステップ未確定」, never as a hold of another kind, and the
  task is not gated for them. **A fact not read is a card not read**:
  a step undecided for want of a fact (its
  pull request's details not read) is the task's 未読, its cards'
  standing unknown, as for an Issue not read — never "undecided" — so
  nothing acts on it meanwhile (no gate taken off, no `task gate new`
  refused or allowed by it, no nudge). The step line says the same why as
  the task's state, by one function (`workflowStepWords`, the CLI's `task
show`, the done words and the facts of DevHub's own report alike): it fits no
  step, it fits several (which), or it is not read (GitHub からの読み込み中, 読めない: …
  — an anomaly —, or the rate limit's words), each with what decides it. A fact is undefined only while its card or details are not
  read; everything else is defined: no pull request linked is each
  `pull.*` fact's absence.
- **Unmatched at the first full reading** after the mode turns on: DevHub
  enters the task into the primary entry point (`task workflow enter T
<primary>`), logs it and tells the main leader the list. Unmatched later
  (changed on GitHub, or after a member's turn): the event
  `workflow_unmatched`, leader first. DevHub writes nothing: the card
  stays where it is until someone moves it. A state gated by `approval`
  and entered without the approval is a guarded move, the same event in
  its own words ("Guarded moves").
- **An open escalation has the state in hand.** While an escalation of the
  task is open (shown, in screening, or a draft) — typically the `approval`
  for the very step whose approval keeps the Issue out of it — the task
  waits on the master and nothing is told; `workflow_unmatched` stands
  on the ledger, and is told once the task is quiescent with none open,
  if the state still does not hold.
- **`devhub --tell task workflow enter T [STATE] [--project OWNER/N]`**: the
  person or the leader. A state already matched needs no write; otherwise
  only states with an `entry` are eligible, and the result must match the
  whole state.
- **DevHub moves no card otherwise.** Lanes are moved on GitHub by a member
  or a person; DevHub only reads them, except for `entry`. It never puts a
  card back: a state that does not hold is said to whoever must fix it
  (`workflow_unmatched`, a guarded move's included).

### Guarded moves

A state's `approval` guards entering it, its `exit_approval` leaving it.
A move on GitHub across a guard whose step is not proceeded — an agent's
`gh`, a person in GitHub's UI, anything — is **said, never put back**,
level-triggered: judged on every reading
of GitHub (each pass), not only when a member's turn ends. DevHub writes
nothing to GitHub for it; whoever must fix it is pressed to.

- **What it is judged against.** Each task keeps the state it was last
  read in without a breach, with its lane and assignees then
  (`Task.placed`, kept across a restart; recorded on every such reading).
  A reading now is a breach when the task left that state and the state
  has an `exit_approval` not proceeded, or when it matches no state but
  would match a state with an `approval` not proceeded
  (`workflowBreach`). Two states in one lane, before and after a step, are
  a choice of the approval, never a breach; a reading not decided (facts
  not read, an approval not known) is none; a task with no state recorded
  yet (just tracked) is left to the unmatched handling above.
- **What DevHub does.** The move is the task's `workflow_unmatched`
  (one judgment per fact: the reading's own `workflow_unmatched` is not
  said beside it), leader first, on the one ladder: its words say what
  moved and the state DevHub last read correctly, with its lane and
  assignees (「Issue が承認なしで…前に正しく読んだ工程…」), read on GitHub.
  The leader acts on it as it judges (moves the card back, has the
  member do so, or asks for the step's `approval` when it is needed); still
  standing when the task is quiescent again, it climbs to a trouble.
  While an escalation of the task is open (its `approval` for this very
  step, say), the task waits on the master and nothing is told.
- **Not in the step meanwhile.** While the breach stands the reading is no
  state for what it would do: no approval is consumed by it, the task is
  not entered in the gated state, it is neither closed (`done = "auto"`)
  nor dropped (`drop`) by it, and `Task.placed` keeps the state it left.
- **Approval later.** A breach is judged on the approvals as they stand
  when the card is read: a move made after 「すすめてよい」 is none, and a
  move standing when 「すすめてよい」 is given is let through then — the
  next reading records it as the new state.
- **The person's own move is no approval.** DevHub reads GitHub with the
  person's token, which is also the one its agents' `gh` uses: a move by
  the person and one by an agent read the same, so every move across a
  guard is said alike. The person approves in DevHub (「すすめてよい」 on
  the `approval`); to move past a guard without one, they change the
  workflow.
- **Once per move.** The same move standing is one event (its marks:
  the state left or entered, the guard, the placement); moved back (read
  legitimately in a state) and made again, it is a new event. A closed
  Issue is said as such. Its rungs are on the ledger, so a restart says
  nothing again.
- **Not while off.** Saying it is something DevHub does, so the mode holds
  it like every act for a task not pinned (`ModeSwitch.holds`, the one gate
  `is_waiting()` reads too): while off a breach read on GitHub stands as
  it is — recorded, not said, the reading no state as above.
  The first pass after the turn-on says it if it still stands then
  (level: no queue). A pinned task's move is said as in full.

## Completion

A task is closed in one of two ways, and **both run the same cleanup**:

1. **By its workflow** — the completion evaluator (`evaluateCompletion`),
   run at the start of every pass: the task's workflow, read now, is in a
   state with `done = "auto"` — that state's conditions say when the work
   is over (the fact `cards.all_closed`: every card, the controlling Issue
   and its pull requests, read closed or merged; a card not read leaves the
   state unread, and is read on demand).
2. **By the person's 「完了」** on the task's `done` escalation, which
   `task done` raised ("Escalations"): closed at once, by rule, whatever
   the cards say.

**Cards that close are said**. A close
on GitHub never closes a task by itself outside a `done = "auto"` state
(nothing built in says the work is over), so it is told, each close by
one event to the member ("Who is told first"), saying what it does next:
a pull request merged (残作業は自分で判断して
進め、なければ task done) or closed unmerged (理由を確かめ、続けるか質問する) is
`pr_closed`; an Issue of the task closed is `issue_closed` (as done: the
same as a merge; as not planned or a duplicate: the same as a close
unmerged); an open pull request under a closed Issue is
`pr_under_closed_issue`; and
**every card read closed or merged while the task is still open is
`cards_closed`**, once per such set of cards, never while a card is not read. The
fact is all it says: the member declares the work done (`task done`,
then the cleanup) or says what is left; a task with no member has it in
the leader's `start_member`, and one nobody moves after it is
`no_progress` and its ladder. A task its workflow closes there is ended
in the same pass, before anything is told.

**An ended task closes, level**. A close
or a drop, once decided — the person's 「完了」 (in the answer's own
write), the evaluator's reading, `task done` where it closes, a drop — is
written on the task first (`Task.cleanupHold`, nothing left yet): from
then on the task is **ended**, and **every pass closes each ended task**
(`TaskEndings.completeDue`), its cleanup run, until it is closed. Nothing else holds
the decision: DevHub restarting while the cleanup runs, a step that failed
("A step that failed is tried again"), a later pass closes it all the same.
An ended task's work is over: the loop leaves it alone, nothing goes to its
member, and what stood on it goes with it when it closes (its escalations
withdrawn, a report for a condition closed as `over`, any other report on a
task of its own: "困りごと").

**The cleanup**, always:

- the task's agents are stopped (members and any fork bound to it);
- their worktrees are removed; the branch is kept. Which are the task's own is
  one rule for every removal (`model/worktreesOfTask.ts`): a managed Workspace
  that is a worktree, holds only this task's agents, is not among the person's
  rows too, and in which no other open task's agent ran. It is asked again as
  the cleanup runs, and one that came to be another's stays, said. **Before
  anything is stopped, each worktree is checked**: one with uncommitted or
  untracked files, or commits not pushed, holds the cleanup (below) —
  DevHub discards nothing by itself here (unlike the done-Workspace sweep,
  "The orchestrator's work in the Sidebar", which closes a Workspace no
  task holds any more);
- **what it removes is decided once**: the worktrees are written on the
  task (`CleanupHold.worktrees`) before anything is stopped, since its
  agents and their Workspaces, which show them, are what the cleanup ends.
  Run again after a step that failed, it does what is left of them: an
  agent stopped, a Workspace closed and a folder gone are done, and a
  worktree whose Workspace has closed since is removed by itself, checked
  first as any. So a cleanup is safe to repeat, and a task never closes with
  a worktree of it left behind unsaid;
- the task leaves the store with its edges, its pin and its fields;
- **it holds nothing after**: whatever DevHub kept about it in memory —
  keyed by the task, its agents, its escalations or its cards — goes at
  the next pass, whatever closed it (done, dropped, closed on GitHub); the
  board's pane forgets its scroll, unsent words and pictures once the
  board no longer shows it (said, "An answer being written"); a closed Workspace's state goes with it. On
  disk, its folder (`tasks/<id>/`) goes, and an escalation's
  (`escalations/<id>/`) once it is closed: each only when the archive says
  that the task or escalation is over. One no record names is kept (its record
  did not read, in this run or an earlier one), and what is made later is never
  given its number. What of the tasks file does not read is kept in
  it from then on (`TasksFile.unread`, as it was stored, with where the file is
  kept as it was), and while there is any, no folder and no finished work's
  worktree is taken: a notice says so at every start, and its button
  (「残すのをやめる」) lets go of it. The person's own pictures left unsent
  (`unsent/`) stay for 30 days.

**The cleanup's hold: work left in a worktree is the leader's.** A
finished task's worktree with something in it is almost always the
agents' scratch — an investigation's notes, a temporary file — since the
work itself was merged; but it may be real work not pushed. DevHub cannot
tell which, and the person should not be asked every time (the person:
「完了してるならPRもだしてマージされてるわけだし、単に調査のためのゴミファイルが
残ったとかに過ぎない気がするので、毎度人間に上がってくるのも。まずはリーダーに上げ
て対応させて」). So the close (or the drop) is **held**, not failed:

- nothing is stopped, removed or discarded; the task records it
  (`cleanupHold`: 完了 or 外す, why it was decided, the close's note, what
  is left — each worktree's `git status` lines, at most 30 a worktree and
  the rest counted, its commits not pushed, and those no branch has (made
  with HEAD detached: `--discard` is refused too while a worktree holds such
  commits, before anything is stopped, with the `git branch` command that
  keeps them; only the person's own deletion takes them, "Deleting a task")
  — and when);
- the task stays open, **待機 (後片付け待ち)** ("What the board shows"); the loop nags nothing and sends its
  member no news, and neither the completion evaluator, a workflow's
  `drop`, nor a tracking task's close runs its cleanup again by itself
  (its worktrees are only read again, below);
- the leader is given the notice **`cleanup_leftovers`** ("Notices to the
  leader") with what is left and what `--discard` would discard; nothing
  goes to the person;
- the leader looks at the worktree (`git status`, `git diff`, `git log`)
  and settles it with **`task cleanup T --discard`** (scratch: discarded,
  the branch and its commits kept, the task closed or dropped as decided),
  or has the member commit and push what must be kept (`agent send`) and
  then runs **`task cleanup T`** (refused while work is still left, saying
  what, the hold kept with what is left now; refused while anything runs
  for the task). When discarding would lose real work, or it cannot judge
  whether it would, it asks the person itself — `escalation new --task T …`, a
  plain question, saying what would be lost ("The leader's own route to the
  person") — and acts on the answer with `task cleanup`;
- `cleanup_leftovers` does not hold while the task's member works (the
  commit the leader asked for) or while an escalation of the task is
  waiting (the leader's question to the person): there is nothing for the
  leader to do then. Still standing when the task is quiescent again
  after the leader's turn, it climbs to the master;
- **the hold is level** (principle 1). Its worktrees are read again from
  git (`readLeftovers`, nothing done) at most once a sweep
  (`SWEEP_INTERVAL_MS`) and never while anything runs for the task:
  what is left changed, the hold records it (another hold: told
  afresh); nothing left — the member committed and pushed, the person
  removed it — the hold holds nothing, the task is ended, and the next
  pass closes (or drops) it as decided, its cleanup checking the
  worktrees again first;
- **what reaches the master is a trouble, DevHub's, for the hold**
  (principle 3: DevHub cannot carry out the close it decided without
  discarding; `origin: devhub`, `condition`: the hold, read off the task):
  it stands while the hold reads and is withdrawn (`over`, `ShownEscalations.closeGone`)
  the pass it reads false — the task then closes —, and goes with the
  task as `over`, never moved to a task of its own. Its two buttons, as
  every report's, discard nothing: **「再試行」** runs the cleanup again
  now (nothing left: the task closes; work still left: held again, and
  reported again; while anything runs for the task, its worktrees are
  read again once it stops); **「閉じる」** closes the report and nothing
  more: work still left, it is raised again at once (one stands per
  condition: never two, never back before it was closed), so an ended
  task with work left never stands with nothing on it;
- **discarding is said by one command only**: `task cleanup T --discard`
  — what is left (uncommitted changes and untracked files) is destroyed
  with the worktree, the branch and its commits kept, and the task closed
  or dropped as decided. The leader runs it, or the person from their own
  terminal (no agent: never a member); the report names it, and the
  person may also ask the leader in the task's bar.

Any other step that fails (an agent that does not stop, a worktree that
cannot be removed, a Workspace that does not close) is logged and is the
task's own failed act (`cleanup`, "A step that failed is tried again"): the
task stays open, ended, and the passes run that close or that drop again,
wider and wider apart, until it is done. After three failures in a row the
task carries a report with the step's own words, whose 「再試行」 runs it at
once; done, the task and its report are gone. Until it is closed, the loop
leaves the task alone: nothing goes to its member, so nothing it runs holds
the task's slot. The person's 「完了」 is not lost: it is on the task. After a
restart the first pass runs the close again.

- **`task done T --body -|TEXT [--title T] [--agent A] [--attach …] [--link …]`**: the
  member (its own task) or the leader declares the work done. Allowed in a
  workflow state with `done`, or with no workflow; refused
  elsewhere (a decoy-style answer naming the states that allow it, and the
  right move: finish the workflow's steps, or ask for a step's `approval`), and
  refused while the state is unread. It raises the task's **`done`
  escalation** straight to the board (no screening: it is rule-based), with
  the member's report as its body — what was done, its evidence, and that
  nothing is left. In a state with `done = "self"` (or `"auto"`) it raises
  nothing: the task is closed at once, as the master's 「完了」 would
  ("States"). Its contact (the agent it is from, whom 「直してほしい」
  is for) is `--agent` when given (one of the task's agents), else the
  caller when it is one of the task's agents, else the task's member: the
  agent `%T` names ("Which agent `%T` names"). The leader declaring a
  task done is never asked for `--agent`, stopped agents or not. Any
  other escalation pending on the task is withdrawn by it.
- **`task done` leaves nothing behind.** Done means no follow-up: `task
done T --follow-up …` (or `--then`, `--next`) is a decoy (`done_follow_up`),
  answered: work that remains is not done — continue it, or ask the
  master; a separate piece of work is the leader's to plan (`task new`),
  never a tail of this one.
- **An ephemeral task, and a tracking task** (neither is the person's work
  item), close at once on `task done`: no escalation. A tracking task also
  closes by itself once its escalation closes ("Tracking tasks").
- **The person's 「すすめてよい」 on an `approval`** records the step it
  names (`--step`); it closes nothing, it lets the workflow advance. A
  plain question records nothing, whatever the answer.
- **Giving work up is not completion: `task drop T`.** The leader — the
  main leader or a fork alike — drops any
  task with nothing running: one with no card (an investigation before its
  Issue, "Work with no Issue yet"; a request merged into another task),
  or one with cards (housekeeping:
  consolidating duplicates, merging or splitting tasks). A task with an
  Issue otherwise leaves by its workflow — whose Issue it is, is the
  workflow's to say: a state with `drop = true` for someone else's. Its
  escalations are withdrawn, the cleanup runs, nothing is said to the
  person; an Issue still assigned to the viewer can be tracked again by
  the leader. A member's `task drop` (or `task cleanup`) is not run: it
  reaches the
  leader as a request on the member's task, and the member is told so.
  **The answer says what the cleanup did**: each agent stopped, each worktree
  removed (with the agents in
  it), each Workspace left and why (the person's, DevHub's, not a
  worktree, another agent in it), or that nothing was stopped or removed;
  and that an agent moved to another task — no longer the dropped one's —
  and its worktree were not touched. `task done`'s immediate close and
  `task cleanup` say the same scope.
- **The leader's housekeeping** is `task drop` (moving links and
  agents to the task that keeps the work first); it never closes a task as
  done but through these two ways.

### Deleting a task

The person deletes a task themselves from its right-click — its node on
the diagram, and its head in the details over the diagram and on its
page (on the phone, a long press; the confirm is the Mac's) — or with the
command line's `delete_task` / `delete_task_and_worktree`, which act on
the task open over the board (its popover or its page). No default key.
Two items, each that command (`model/commands.ts`):

- **「タスクを削除…」**: the task dropped, its worktrees kept;
- **「タスクとワークツリーを削除…」**, offered only when the task has a
  worktree: the task dropped and its worktrees removed.

A task's worktrees are those its cleanup removes ("Completion") and the folders its
agents ran in whose Workspace has closed since (a stopped member's,
closed by the unheld sweep with its folder kept) — each only when the
folder says itself it is a linked worktree (`.git` file naming a
repository's `.git/worktrees/`), no Workspace is open on it and no other
open task's agent ran there. The main checkout and a folder that is not a
worktree are never removed (the confirm lists them as kept, with why).

**Asked first** (`main/orchestrator/taskDeletion.ts`), on the desktop in the
window's quick pick (`native-picker.md`), its キャンセル row first so
Return as it opens deletes nothing: the task,
the agents stopped first, each worktree removed (or kept) with its branch
and, read from git now, its uncommitted changes, its commits not pushed and
those no branch has, counted. A worktree to be removed with work left in it
refuses the plain deletion: the only row that goes on is
**「変更を破棄して削除」**, which says how many uncommitted changes are lost, that
the commits not pushed stay on the branch, and that nothing brings back those
no branch has; anything else cancels. Branches are never deleted; the Issue and
the pull requests stay on GitHub.

The answer takes the commits no branch has that it was given to: their number
goes with each worktree on the decision (`TaskWorktree.looseTold`), so a
cleanup run again for it takes them too. More than that in a worktree when it is
read again, before anything is stopped or at its removal, and it holds the
cleanup as work left does ("Completion").

Then it is a drop (`deleteTaskByPerson`): the decision is written on the
task (`cleanupHold`, 外す, with `keepWorktrees` for 「タスクを削除」, which
every cleanup run again for it reads, so a retry never removes what the
person kept, and with the worktrees to be removed), the cleanup
runs — its agents stopped through the row's
stop, whatever they were doing (the person's word, as 「完了」's), its
worktrees, open or closed, each read again first and removed with
`git worktree remove` (forced only on the forced choice) or kept — its
Workspace then taken off the orchestrator's side, so that it closes as one
nothing holds, not as a done one, whose worktree may go — and the
task leaves with its escalations withdrawn: once all of it is done, never
before with a worktree left behind.
Refused while its cleanup runs or while one of its agents is being
started. Any failure is said to the person in words; the task stays, and
the cleanup goes on as any ("Completion"). The main leader is told (`task.notice`) that the master deleted
the task, and not to track its Issue again unasked: an Issue still
assigned to the viewer is reported as untracked again ("Discovering
Issues").

## The board: what waits on the person

The board is **the list of escalations**: everything that waits on the
person's judgement is one, whoever raised it and whatever it is about. One store
(`TasksFile.escalations`), one number space (`!N`, kept for an
escalation's whole life, a restart included), one lifecycle, one answer
path. **Every escalation is on a task**: one on an open task is on that task's row (the task is 回答待ち);
one that names no task is on a tracking task made for it ("Tracking
tasks"), a node of the graph like any task. There is no list of
escalations beside the tasks.

### Tracking tasks

**Whoever raises an escalation that names no task** — DevHub's live
requests (a CLI's prompt or question of an agent no task has, a usage
limit), a managed agent on no task asking (`question_untasked`), the
leader's `escalation new` without `--task` — **DevHub creates a tracking
task for it and puts the escalation on that task**, in the same write.
So does a **separate trouble** ("困りごと"): the task of its own
it is put on names the task it came from. A tracking task is never a
retreat: DevHub's raise about a task stands on that task, in the order of
what stands there ("What stands on a task: one, the strongest").

- **One tracking task per escalation or report**, never one per subject:
  the tracking task lives exactly as long as what it holds.
- **It is not the person's work item** (`Task.tracking`): 「… を追跡」,
  no member, no workflow; the loop starts nothing on it and tells no
  member. The person's answer on it goes to the main leader (`%N
(追跡用タスク)`); with no main leader it is refused.
- **It waits on the master** while what it holds is open: 回答待ち, a
  separate trouble's as an escalation's ("困りごと").
- **It closes at once** when nothing it holds is open (its escalation
  answered or withdrawn, its trouble handled), or on `task done`
  (`TaskEndings.closeTracking`, level: read each pass); its cleanup runs as any
  task's. It is on the graph and the board like any task while open.
- **An escalation on a task that closes or is dropped is withdrawn with
  the task** (「タスクが閉じたので取り下げ」); so is
  a trouble DevHub raised about it, closed as `over`; an agent's report
  moves to a task of its own ("困りごと").
- **An escalation on no task is a DevHub bug**: constructing one, or a
  store holding one, throws, loudly (`requireEscalationTask`).

## Escalations

An escalation is **one question to the person, answered once**
(`model/escalations.ts`). A member, the leader or DevHub raises it; what
the leader alone must act on is a notice, not an escalation ("Notices to
the leader").

```text
{ id, taskId?, origin: member | leader | devhub, kind, title,
  question: { markdown, at, options? }, recommendation?, agentId?,
  links: [urls], linkLabels?, attachments (files in its folder), createdAt,
  raisedBy?,                          # the agent that raised it
  draft?: { held? },                  # raised by an agent, not shown yet
  screening?: { released?: { at, by, reason } },  # waiting for the screener, then the leader's screening, until released
  screener?: { at, verdict, reason },  # the screener's: return | master | leader | failed
  step?, shownHeads?: { pull, head, own? },   # an approval's: its step, where its pull request was as it was shown
  suppress?: { event, subject },            # a suppress_event's (ci_failing, the pull request)
  noVisualAppropriate?: true,               # raised with --no-visual-appropriate ("Every body shows something")
  condition?: { subject, kind, marks },     # DevHub's: what it raised it on
  cause?, answer?, withdrawn? }
```

`origin` is who raised it, shown and never branched on (but for the
screening of a member's). `agentId` is **the contact**: the agent it is
from and the answer is for. `condition` is set on what DevHub raises: the
condition it read (a CLI's prompt, a usage limit, a browser ask…),
which keeps it from raising the same thing twice. `createdAt` is when it was shown.

**The person is notified each time one reaches them**
(`main/shell/escalationNotifications.ts`): an OS notification (and sound,
`[general] notify_on_idle` / `notify_sound`) when an escalation is first
seen open on the board — published from a draft, released from screening,
or raised again (`escalation reraise` makes a new one, so it is notified
again). A draft, a screening, an answer and a withdrawal are not; what is
open at DevHub's start is not either. It names its task (a tracking
task's title for one about no task) and the question's first words; a click opens it as its
`devhub:escalation/N` link does. Not while the window is focused on it. The
orchestrator's own agents — it, its forks and leader turns, the agents it
manages — get no "Finished" or "Waiting" notification of their turns
(`orchestratorOwns`); the person's own agents (and one in direct talk) do. The
system keeps the notifications; DevHub's notification history is its toasts
([window-and-pages.md](window-and-pages.md)).

### The principles

Everything that reaches the master follows from five rules.
Nothing below is an exception to them; each kind and each case is an
instance.

1. **Level.** What is raised for a condition — by DevHub (a CLI waits on
   a prompt or asks a question, a usage limit, a browser handover, an
   event nobody on its ladder settled, a member stands stopped, a close
   held at work left in a worktree) or by an agent about an event (`--event`) —
   stands while the condition holds and goes the pass it reads false,
   shown, in screening, a draft or held under something stronger alike:
   **nothing raised for a condition is ever shown while it reads false**
   (`ShownEscalations.closeGone`, one rule for every such thing, withdrawn
   「上げたときの条件がもう成り立たないので取り下げ」; a report
   closed as `over`, with a line in its task's history). Nothing is remembered that the next pass can read
   again: closed while its condition still holds, it is raised again —
   at once, whatever raised it (a stop's report, a held
   cleanup's), one standing per condition, so it never stands twice and
   comes back only after the person closed it. **Not read is never
   false**: what an agent asked, or that it stands stopped, stands while
   its conversation is not read (DevHub just started, its machine does not
   answer: `Agent.notRead`), and is settled by the first reading.
   What is raised for no condition — an agent's words — is ruled by its
   member's runs ("Escalations and running members") and the person's
   re-check ("Re-checking at once"). A
   report of something that happened — an agent's, a failure of DevHub's
   own that is over once said — is history, not a condition: it stands
   until the master handles it.
2. **An escalation is a question.** Everything asked of the master is
   one: words and buttons, answered once, the answer going to a leader
   turn. **What it is about decides the one thing DevHub adds to its
   first button, by rule** — a step of the workflow (`--step`): its
   approval is recorded; an event (`--event`): it is muted; the work
   done (`task done`): the task closes. About nothing more it is a plain
   question, and its answer records nothing. Nobody names a kind: the
   kind is read off what the escalation carries (`askedKind`).
3. **A trouble is something wrong.** Everything DevHub got wrong, or
   that stops the work from outside it, is one: words and two buttons,
   **「再試行」** (do again what failed, and let the task go on) and
   **「閉じる」** (as if it had never been raised; nothing else). That of a
   cause tasks share is not the person's to close: it has 「知らせを止める」
   instead. Anyone may revise its words.
4. **One stands on a task**, the strongest; what it outranks waits as the
   task's draft, never withdrawn for it ("What stands on a task: one, the
   strongest").
5. **The person's own words record nothing.** Only a button acts by
   rule; words go to the leader, who acts on them.

### The kinds

**The kinds differ only by what their first button does** (`KIND_CARDS`
in `model/escalationKinds.ts`, principle 2). Whether their member running
withdraws them is no attribute: what stands for a condition is ruled by
it alone (principle 1, `standsForCondition`), the rest — an agent's
words — goes when its member runs ("Escalations and running members").
Three are asked by an agent (`ASKED_KINDS`: what it
carries names it), `done` is `task done`'s, and two are DevHub's own on
a live condition. The person's re-check withdraws every kind an agent
raised ("Re-checking at once"); a member stopped by a failure and DevHub's
own troubles are no kind: they are troubles ("困りごと"). Nobody
classifies an escalation afterwards: the leader handed a member's
answers it for the master or releases it as it is, never changes what it
is about.

<!-- prettier-ignore-start -->

| kind | raised by | for | the board's buttons | special button: what DevHub does by rule |
| --- | --- | --- | --- | --- |
| `question` | a member or the leader (`escalation new` with neither `--step` nor `--event`); DevHub, for a member's CLI's permission prompt or question (the leader's `agent forward` too) | anything you cannot settle yourself that only the master can: a judgement, a permission, something only they can do: a policy check, deleting data, branches, uncommitted changes, commits on no branch and the like (not a worktree with no work left in it), a force-push, a merge into a shared branch such as main, a release, a deploy, an apply or other work on production, a message to others, outside or to the master (Slack, mail), spending money, a change of permissions or of who can see something, a login, credential or access only the master has (never the secret itself) | — | — |
| `approval` | a member or the leader (`escalation new … --step S`) | the approval to pass a step of the task's workflow (`--step <step>`): a state's `approval` (entering it) or `exit_approval` (leaving it) | 「すすめてよい」 / 「直してほしい」 | 「すすめてよい」: records the step (`Task.approvals`), which lets the task pass the state that needs it once ("Workflows") |
| `done` | `task done` (never `escalation new`) | the work is finished, nothing left | 「完了」 / 「直してほしい」 | 「完了」: the task is closed at once, by rule, with the cleanup ("Completion") |
| `usage_limit` | DevHub | a member's CLI stopped at its plan's usage limit: which CLI, when the limit resets, the task it stopped | 「上限回復まで待つ」 / 「閉じて開き直す」 | 「上限回復まで待つ」: nothing more: the task already waits on the reset holding no slot (`max_running`), and DevHub resumes its member on its session once the limit resets ("Usage limits"); 「閉じて開き直す」: DevHub closes the agent and takes it off the task; the leader, told the task has no member (`start_member`), starts the next on a profile it chooses, and the handover waits on the task for it ("Usage limits") |
| `suppress_event` | a member or the leader (`escalation new … --event KIND [--pr URL]`) | muting an event of the task DevHub keeps telling, believed wrong: ci_failing for a CI that fails from a cause outside the work, such as an external service | 「通知を止めてよい」 / 「通知を続ける」 | 「通知を止めてよい」: the event is no longer told (`Task.suppressed`) until its condition is read false once, or the task ends ("What an agent may ask early: `suppress_event`") |
| `browser_handover` | DevHub (a member's `devhub --tell browser ask …`) | a member waits for the person to operate DevHub's browser: a sign-in, 2FA, a captcha | 「できない」 | 「できない」: DevHub declines the agent's `browser ask` with the person's words (any answer does), and the agent goes on at once; handing the browser back in the browser is the other answer: it closes the escalation and the agent resumes ("Handing the browser to the person") |
| `credential_question` | DevHub (its question about a secret, for a member) | a member waits for the person to answer DevHub's question about a secret: filling a login, a command run with a secret, an SSH password | 「断る」 | 「断る」: DevHub answers its question with the person's no, and the agent is told so and goes on at once; every other answer is given on the question itself, on its task or on the card in the agent's conversation, and closes the escalation ("A question about a secret") |

<!-- prettier-ignore-end -->

`escalation list --kind K` filters by kind. A stored kind or origin DevHub
does not know is refused when the file is read, naming it (the reader is
strict: a file of an older DevHub is converted once, below). **The kinds
of before the kinds' unification are read as what they are now**, in one
place (`escalationToday` in `model/tasksStorage/old/records.ts`, no version): a `proceed`
naming a step is an `approval`; a `proceed` naming none, a
`blocked_by_mechanism` and an `observed` are a `question`; a `sign_in` or
`member_failed` still pending is withdrawn as it is read
(`retireStopEscalations`, said on the log) — its stop, still read, stands
as a trouble from the next pass ("Stopped members"). The CLI's old
spellings are not taken: `escalation new --kind` is refused, saying how
to ask now.

What DevHub raises, and on what condition:

| kind                  | condition (`condition.kind`)                                                                                                 | about                                |
| --------------------- | ---------------------------------------------------------------------------------------------------------------------------- | ------------------------------------ |
| `question`            | `permission`: a task's managed agent's CLI waits on a permission prompt; the CLI's choices are the buttons, deny recommended | the task                             |
| `question`            | `question`: a member's CLI question the leader forwarded (`agent forward`), or no leader turn answered                       | the task                             |
| `question`            | `question_untasked`: a managed agent on no task asks                                                                         | a tracking task                      |
| `usage_limit`         | `usage_limit`: a member's turn failed at its CLI's usage limit, marked by the agent ("Usage limits")                         | the task                             |
| `browser_handover`    | `browser_handover`: a member's `devhub --tell browser ask …` waits on the person ("Handing the browser to the person")       | the task, even while its member runs |
| `credential_question` | `credential_question`: DevHub's question about a secret stands for a member ("A question about a secret")                    | the task, even while its member runs |

What DevHub could not settle (an event that climbed the ladder, a turn
it could not check or interrupt, words its member never took) and a
member stopped by a failure are no escalation but a trouble
("困りごと", "Stopped members"); so is what DevHub keeps failing to do for a
task ("A step that failed is tried again"), and a cause that stops several
("One cause, one report"). What it failed to do for no task is neither, but
an アプリ内通知 with 「再試行」 ("DevHub's own failures").

**Release quality.** What a member writes is what the person reads: a
released escalation is published to the master **without edits**. So the
member writes it ready for the board — it stands on its own (no pointer
outside itself: 「前回の件」, 「先ほどの」, 「上記タスクで」), names every
Issue or pull request by its URL, says what was done and why, the evidence
(real output, screenshots by `--attach`, the pull request), what is needed
now, and what the member will do once answered. **It shows, not only
tells**: the body carries at least one visual — a screenshot placed in it, or
a figure that shows what words do not — or its raiser says that words are
enough ("Pictures, attachments and links", "Every body shows something"). An `approval` says what
the step does and what it reaches; a question about what only the master
has (a sign-in, a credential, access) says what is needed, where (which
machine, which command) and what goes on once done, never the secret
itself.

### Raising one: a draft

```sh
devhub --tell escalation new --task T --title "…" --body - [--option O]... [--attach FILE[=CAPTION]]... [--link URL[=LABEL]]...   # a plain question
devhub --tell escalation new --task T --step S --title "…" --body - [--attach …]            # the approval of the workflow's step S
devhub --tell escalation new --task T --event KIND [--pr URL] --title "…" --body -          # muting an event
devhub --tell trouble new --title "…" --body - (--task T | --no-task) [--blocking]   # DevHub is wrong: a trouble, no draft, no screening
devhub --tell trouble edit N (--title "…"|--body -)...           # revise a report's words, anyone
devhub --tell escalation edit N (--title "…"|--body - [--attach …] [--no-visual-appropriate])...
devhub --tell escalation reraise N [--reply "…"]                 # --reply: the answer to the screener's return of N
devhub --tell escalation new … --returned N --reply "…"           # N, sent back, written again
devhub --tell task done T --body - [--title "…"] [--agent A] [--attach …] [--link …] [--no-visual-appropriate]
```

`escalation new`, `task done` (where it raises the `done` escalation) and
`escalation edit --body` take `--no-visual-appropriate` too: see "Every body
shows something".

**What an agent raises is first the task's draft.** `escalation new`,
`task done` and `escalation reraise` each make the task's draft (`draft`),
not on the board yet. A second raise while one exists is never refused
(no state rule may leave an agent stuck): it is another draft, and the
drafts are shown one at a time, the strongest first; a raiser amends its
own with `escalation edit N …`. **The draft is shown —
promoted, level-triggered, on every pass — when all of these hold**
(`ShownEscalations.promoteDrafts`):

- its raiser has stopped: idle or gone (a CLI's prompt waiting on the
  person is not stopping; a leader's turn ended);
- the task's member is not running ("Escalations and running members");
- the task shows no other escalation;
- no answer of the person's about the task is on its way to the leader,
  and no leader turn about it runs (`#answerInFlight`): the leader acts on
  the answer first, and may resume the member.

Shown, a member's goes to screening (the screener, then the leader's
when the screener hands it on), any other to the board — and so does a
member's approval of a step of its workflow (`--step`, the step checked:
`screenedKind`): the step is the master's
alone, needed by the system even when the master said yes beforehand, so
no screener or leader stands before it. Nothing of screening applies to one: no screener's
verdict, no leader's release or answer. One stored in screening by an
older DevHub is put on the board when the tasks file is read (said in the
log), as one raised then is: with its kind's buttons;
_Why_: an agent that raises and goes on working
would otherwise have the person judge what it is about to change; the
draft waits until the raiser has said all it has to say. Waiting, it
stops the nagging as a shown one does: the next move is DevHub's or the
leader's. A run of DevHub's to the member that its facts read back is
over before the draft is read (the observation settles it first), so a
turn that writes `task done` and ends before any reading sees it at work
has its draft shown by the pass that reads the turn over.

`--task` is given (nothing is filled from the agent's context); the
contact is `--agent`, or the member that raised it. Raising refuses only
what cannot be an escalation at all: an empty body, no task, an
attachment that cannot be read, a malformed `devhub:` link, `--step` with
`--event` (one question asks one thing), `--pr` without `--event`,
`--option` on an approval or a mute (their buttons are their kind's), an
event that cannot be muted, a `--pr` that is no pull request's URL, a
`--step` that is no `approval` or `exit_approval` of the task's workflow
(the refusal names the steps it has, or says it has none and to raise it
without `--step`; one whose Issue is not read yet is refused until it is;
`reraise` refuses a carried step its workflow no longer has, the same
way). A step that cannot be approved is not an approval to ask: asked as a plain
question instead, the screener would send it back for `--step` again, round in a
circle. So the raiser is told at once. What
looks wrong but may be right is raised and said, never refused — the
**pre-checks** (`Escalation.checks`, said to the raiser and put in the
screening's 「事前確認で…」 lines): a mute
of an event that does not stand now, about a pull request not the task's
or muted already, a `devhub:` link that leads nowhere now (a `--link` is
left out, a body's is said). An escalation on a task already closed is
refused, as every write to one is: the raiser is told what it was, and to make
a task for what follows. `--kind` is gone (refused,
saying how to ask: nothing names a kind). `--replaces` is gone
(refused, saying so): one is amended while a draft, and a shown one is the
task's until answered or withdrawn.

**`escalation reraise N`** raises again an escalation that was
**withdrawn**, **as it was** — a new draft carrying N's title and body,
kind, step or event, buttons, recommendation, links, attachments and
contact (`reraiseRequest`). **It never rewords**: `--title` and `--body`
are refused, saying that changed words are **a new escalation**
(`escalation new`). One the screener sent back (`return`, or, the leader's
own, `leader`) goes up again only with its raiser's **reply** to the reason
(`returnsAnswered`): with the words as they were (`reraise N --reply`), where
the reason does not hold, or written again (`escalation new … --returned N
--reply`). The pairs of reason and reply are kept on the new one
(`Escalation.returns`), one more each time, and the screener reads them
(below). _Why_:
an escalation is one question as it was asked; a different question is
another escalation. The new one is written to stand on its own
(`RAISE_NEW` in `model/ruleCards.ts`, the one sentence the sent-back and
withdrawn notices, `howToReword`, the skill, the charter, the help and the
refusals say): the earlier information and what is asked now restated as
one ask, and, since `escalation new` carries nothing, what the old one
named named again (`--step`, `--event`, `--option`, `--link`, `--attach`,
`--agent`). There is no `--add`: nothing is appended to an escalation's
text (refused, saying so). _Why_: with
`--add` re-raised escalations read as the old text with 「## 追記」 after
it, and the master had to put the two together to see what was asked now.
The screener judges the same: an earlier question with additions tacked
on is not self-contained (`SCREENER_CRITERIA.selfContained`) and is sent
back to be written as one ask. The task's member or the leader may. DevHub keeps
the last `CLOSED_ESCALATIONS_KEPT` closed escalations for this; `escalation show` reads
older ones from the archive ("Tasks").

**Which command changes the words is one fact, by state**
(`howToReword`, `model/escalationRules.ts`):
a **draft** is amended in place (`escalation edit`); a **withdrawn** one is
raised again as it was (`escalation reraise`), or, its words to change —
one the screener sent back takes a reply either way — followed by a new one (`escalation
new`); a **shown**
one, in screening or on the board, is not amended (what was read stays what
was read): it is withdrawn when its task's member runs, or by its raiser's or the
leader's `escalation withdraw`, and then raised again; an **answered** one is
followed by `escalation new`. Each of `edit` and `reraise` refuses the
others' states with that sentence, naming the command that works now, and
`sent_back` names `escalation new` (a title the screener asks to be
reworded is the commonest return) and `reraise --reply`: never `edit`, which
a withdrawn one refuses. _Why_: the screener asked a member to fix a title, the member
reached for `escalation edit` (its skill's way to fix words), and the
refusal said 「いまはマスターが答えるもの」 of an escalation that was
being screened or had been withdrawn — two places disagreeing about what is
editable when.

**DevHub's own raises are shown at once** (`raiseByDevhub`): it is not
an agent that goes on writing. Nothing is raised while one stands for its
condition (shown, or held). It is raised on its task and takes it
from any other escalation, which goes back to its draft; one raised
where an older live request stands waits held behind it ("What stands
on a task: one, the strongest"). While a trouble stands on the task,
DevHub's raise is not made, and its rule raises it once the report is
handled; one about no task goes on a tracking task made for it. A rule that reads its condition each pass (a
prompt) raises through the task's judgment: not while the person talks
with the member, nor while the person's answer about it is on its way to
the leader, so the same request is never answered twice. Its words are
as raised; it stands while the request does (neither its age nor the
re-check takes it), and goes when the request is answered or gone.

### One escalation per task

**A task shows at most one escalation** — one slot, of any kind and any
raiser; its drafts wait behind it. 「エスカレって自分では何も進められない
っていうタイミングで出すものでしょう」: while one is shown, the task waits on
the person; nothing else needs to reach them about it until it is
answered. Something stronger takes the slot first, and the task then holds
what it showed as a draft beside any others ("What stands on a task: one,
the strongest"). No draft refuses a raise.

### What stands on a task: one, the strongest

**At most one thing stands on a task for the master, ever: one
escalation — a CLI's permission prompt included — or one trouble**
(「(エスカレ(含む権限プロンプト)+不具合)<=1 が常に成り立つはずです。」).
One function answers what stands on a task for
the master (`forMaster`, `model/forMaster.ts`): the strongest of what is
open there. The judgment (`escalated`), the task's state (回答待ち: the
board's grouping, the status bar's count, the Sidebar's, `task plan`), the
popover, the task's page, the board's wire and `escalation list` read
it; the window reads it again on the wire's shapes (`whatStands`).

**The order** (`PRECEDENCE`, `precedes` in `model/forMaster.ts`, said
there once):

| rank | what                                                                                                                                                                                                                    | why it outranks what follows                                                                                             |
| ---- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------ |
| 1    | a trouble (the oldest open one on the task)                                                                                                                                                                             | DevHub is wrong about the task: nothing it would show there can be trusted until the person has handled it               |
| 2    | a member's live request (`isLiveRequest`: what DevHub raised on a live condition — a CLI's permission prompt or question, a usage limit, a `browser_handover`, a `credential_question`, a question the leader forwards) | the member is stopped on it now and nothing moves until the person answers; it cannot wait as a draft the way an ask can |
| 3    | any other escalation (an agent's or the leader's ask: `question`, `approval`, `done`, `suppress_event`)                                                                                                                 | raised as a draft, it can wait as one                                                                                    |

Of two of one rank, the older (the lower number) stands. **The store
keeps the order on every write** (`applyPrecedence`, `TaskStore`'s
`#settled`, and on load): what a raise, a show or a report leaves
outranked goes back to the task's draft in the same write, so no reader —
the pass, the wire, the CLI — ever sees two.

**What is outranked goes back to its task's draft** — not withdrawn,
nobody told (the draft is what holds a
task's other escalation while a permission prompt stands):

- **What is held**: under a trouble, every escalation pending on the
  task — on the board or in the leader's screening, of any kind and
  raiser, the member's live requests included; under a live request,
  every other escalation pending there (an agent's request, `task
done`'s, a `suppress_event`, a live request raised after it). It goes
  back to being the task's draft (`Escalation.draft.held`: what it is
  held under — `trouble N` or `!N` — and when), kept as it was — its
  screening or its release, its condition — and leaves the
  board; nobody is told, and nothing goes to its raiser.
- **Held, it is a draft**: not shown, not the person's to answer; the
  re-check leaves it ("Re-checking at once": a draft is its raiser's); its task closed or
  dropped withdraws it with the task, as any draft. It is not amended
  (the person may have read it: `escalation edit` is refused, naming
  what it is held under); its raiser may withdraw it and raise anew. Another raise on
  the task is a draft beside it, as ever. A DevHub request held
  so stands for its condition (`standsFor`): nothing is raised twice.
- **It comes back by the draft's promotion** (`ShownEscalations.promoteDrafts`) once
  nothing stands on the task — the report handled (「再試行」, 「閉じる」,
  moved by `trouble separate`, or closed by DevHub once its stop is over), the
  live request answered or
  withdrawn, and no other escalation shown — of several drafts, the
  strongest first (`precedes`) —
  under the rules every draft is shown by: its task's member not running
  (but a held one that stands for a condition, `standsForCondition`: its
  condition, read true that pass, rules it — a `browser_handover`'s turn
  is the wait), the task not otherwise
  active, no prompt of its member waiting to be raised. A member's goes
  to the leader's screening again; any other, a released one included,
  to the board.
- **What would end it shown ends it held**: its member running withdraws
  an agent's words, held or shown, its raiser told as ever
  (`withdrawn_moved`, `report_withdrawn`: "Escalations and running
  members"); whatever stands for a condition read false — a CLI's prompt
  or question gone, a `browser_handover` whose ask is over, a
  `suppress_event` whose event no longer stands — is closed held as it is
  shown (principle 1): never promoted.
- **A held one comes back**: once nothing outranks it, its member and its
  raiser are at rest and no run of its member is on its way, the next pass
  shows it (the random walk asserts it within two passes, at every step).
- **What is on its way under a report waits**: an agent's raise is the task's
  draft (beside the one held there); DevHub's
  raise is not made (`overridingTrouble`) and its rule raises it once the
  report is handled; the leader's `agent forward` is refused, naming the
  report.
- **One report at a time**: of the open reports on a task, the oldest
  stands; a later one (a second blocking report, an event's master rung
  while an agent's report stands) is kept, open, and waits — not on the
  board — until the one before it is handled, then stands. So the task
  never shows two.
- **Which reports count**: those on the task (`Trouble.taskId`). A
  blocking report is on the task with the problem. A separate report is on
  its own tracking task, naming the task it came from (`about`): it does
  not touch that task's escalation.
- **Stored with two** (written before this rule: an escalation and a
  report, or an escalation beside a live request): applied on load, each
  escalation held so said in a line (`applyPrecedence`); a held draft is
  an optional field of the stored escalation, so no version.

_Why held, not withdrawn_: a withdrawal asked its raiser to raise it
again and told it so — words for an agent, a new number for the person,
and DevHub's own requests raised afresh — for something nobody had
answered. Before troubles were their own store, a trouble was an
escalation kind and took the task's slot the way every escalation does,
the one shown standing and the other waiting as the task's draft; the
draft is how DevHub already keeps something back until its turn.

### Screening: the screener, then the leader

Every agent's escalation — every one but a step's approval and a completion
(`screenedKind`) — is **read by the screener on its way up one level**, a
fresh session of its own: a
member's before the leader, and only what it hands on reaches a leader turn
— the leader spent most of its tokens screening; the leader's own (an
outside caller's among them, "The leader's own route to the person")
before the master. One rule for every raiser; only
where "one level up" is differs (`Escalation.origin`).

- **It judges the escalation's text alone** (`model/screener.ts`): its kind
  (its event, for a mute), title, body, buttons, recommendation, links and
  how many files are attached, and who raised it (a member, or the
  leader: then `leader` means "back to the leader to decide itself"). No
  transcript, no tools: whether a person could decide
  from this text alone is judged best by something that knows nothing
  else. Beside the text it is told, in every case, two facts DevHub read of
  the task (`Screening.#screeningFacts`): its steps (criterion 4 below), and which
  Issue and pull requests it has (`cardFactsLine`), so a link to one that
  does not exist is never asked for.
- **It is told how this one was sent back before, and what its raiser said to
  that** (`Escalation.returns`): each reason of its own and the reply, oldest
  first, as many as there were. It is to think again: a reply that settles the
  reason (a rule says to ask the master always) has it take the return back;
  it returns again only where the reason stands, saying what the reply lacks,
  and never asks for the opposite of what it asked. The earlier words are
  **not** shown, nor the task's other escalations: with them the text is no
  longer judged by itself. What only the reply says is asked for in the body,
  since the master never reads the reply.
- **What it judges by** is the rule cards' (`SCREENER_CRITERIA` in
  `model/ruleCards.ts`, which its prompt, the leader's charter and the
  member's skill read): (1) **self-contained** — someone who knows
  nothing of its history can decide from this text alone, and what it is
  about is identified (`SUBJECT_IDENTIFIED`, below) — an earlier
  question with additions appended (「追記」) is not: it is sent back to
  be written again as one ask; (2) **worth
  escalating** — it asks what its raiser cannot settle or do by its own
  work; (3) **only the master can decide it** — what cannot be
  taken back, breaks something or reaches others (`IRREVERSIBLE_ACTS` in
  `model/irreversibleActs.ts`), what only the master has (a sign-in, a key
  or token, an OAuth approval, access) or muting an event (`--event`) —
  a step's approval never reaches it. Everything else the leader
  decides for the master: a design,
  implementation or plan choice, an order or priority, which agent does
  what, what follows from the master's decisions, any choice that can be
  undone. In doubt, `leader`; (4) **no step's approval asked without the
  step** — on a task whose workflow has a
  step not proceeded yet, a plain question asking whether to make the move
  it gates (entering a state, leaving the current one: publishing a
  review, merging, going on) is sent back to be raised with
  `escalation new --task T --step S …`: a yes to a plain question records no
  approval, and the member would do what the step guards unapproved (the root cause of a review published that nobody wanted). The
  task's **step facts** are said with every escalation screened, in every
  case (`stepFactsLine`), to the screener
  and to the leader's screening turn alike (which the screener's failure
  falls back to; its charter tells it never to answer such a one yes):
  each step not proceeded and the move it gates, as the task's reading and
  approvals stand (`pendingSteps`); or that the task has no steps, or
  every one proceeded — then (4) does not apply and `--step` is never to
  be asked for; or that they are not read yet. Without the "no steps"
  fact the screener asked for `--step` on tasks that have none: the
  member raised it with `--step`, DevHub asked it as a plain question,
  and the screener sent it back for `--step` again, round in a circle.
  A `--step` its task's workflow does not have is now
  refused instead (below), so the circle cannot close either way.
- **What is identified, and what may be asked for**
  (`SUBJECT_IDENTIFIED`, `SEND_BACK_ASKS` in `model/ruleCards.ts`): what
  exists is identified by its URL or name; what does not exist yet and is
  to be made — an Issue to file, a pull request to open, a branch to cut,
  whether to make it often being the very question — by what will be made
  and where. It has no URL because it does not exist. A send-back asks only
  for what the raiser can write now, never for what exists only once the
  question is answered. The leader's `release` reads the same rule.
- **Rules in code refuse a form, never judge a meaning.** `escalation new`
  refuses what DevHub can know: a field that is empty or too long, a link
  that is not one, a task, step or agent that does not exist, an attachment
  the body does not place, a body that shows nothing (which its raiser may
  say is right, `--no-visual-appropriate`). Whether a report ought to have a
  link is not such a fact: no rule asks for one, and only the screener or
  the leader sends an escalation back. Nor is whether a figure is a good one:
  that is asked for in words (`model/figureGuide.ts`).
- **The order** (`SCREENER_ORDER`): (1), (2)
  and (4) first. What fails one of them goes back to its raiser, even when
  it also asks what only the master can decide — above all one whose
  subject cannot be
  identified, its reason saying what is missing: it is made clear before
  anyone above decides it. `master` or `leader` is chosen only among what
  passes them. The leader's screening turn, which the screener's failure
  falls back to and which has no `return`, answers such a one asking the
  member to raise it again with what identifies it, never `release`.
- **Its reason travels with the escalation**, one fact in one place
  (`Escalation.screener.reason`): handed to the leader, it is in the
  screening turn's message (why the leader was handed this); sent to the
  master, it is on the escalation's row on the board (「スクリーナー:
  あなたへ: …」); either way it is in `escalation show` / `list`, the log
  (`[screener] !N: <verdict>: <reason>`) and the archived record. A release
  by the screener names whose it was (`screening.released.by` `screener`), not the
  reason again.
- **Its verdicts** (`SCREENER_CARDS`), its reason one sentence, and in
  the same reply a summary of the escalation under `要約:` (at most three
  lines: what the master is to decide, what it rests on, the options),
  kept on it for the main leader's copy of the answer
  (`Escalation.summary`, "What reaches the main leader"; never shown to
  the person):

<!-- prettier-ignore-start -->

| verdict | shown as | when | what happens |
| --- | --- | --- | --- |
| `return` | 差し戻し | not self-contained (its subject not identifiable among them), not worth escalating, or a step's approval asked without the step (named in its reason, raised again with `escalation new … --step S`, which `reraise` cannot add) — first, even when it also asks what only the master can decide (`SCREENER_ORDER`); a send-back asks only for what its raiser can write now, never for what exists only once this question is answered (the URL of the Issue whose filing is being asked about) | withdrawn; its reason goes to the raiser (a member's `instruction`, the leader's `report_withdrawn`), which writes it again whole as a new escalation (`escalation new`: the earlier information and what is asked now in one ask, never the old text with something appended; or, where the reason does not hold, `escalation reraise` as it was), its reply to the reason with it (`--reply`), or goes on by itself |
| `master` | あなたへ | self-contained, worth escalating, and only the master can decide it | on the board as its raiser wrote it — a member's past the leader (DevHub's pre-checks were in the screener's question, never a rule that sends it back) |
| `leader` | リーダーへ | self-contained and worth escalating, and the leader can decide it for the master — everything but what only the master can decide, and whatever is in doubt | a member's: the leader's proxy turn, the screener's verdict and reason in its message (why it was handed this): it answers for the master (`answer`) by the master's past decisions, and releases it, with why, only when it must not answer it. The leader's own: withdrawn and back with the leader, the reason told (`report_withdrawn`), to decide itself |

<!-- prettier-ignore-end -->

- **Shown.** The verdict and its reason are recorded on the escalation
  (`Escalation.screener`) and kept whatever comes of it: the escalation's
  row on the board says them (「スクリーナー: あなたへ: …」), and so do
  `escalation show` and `escalation list`.
- **A failure is never swallowed.** No usable `screener` or `quick_text` profile, a
  session that fails or does not answer within `QUICK_ASK_TIMEOUT_MS`, or
  a reply whose first line is not one verdict word or that gives no
  reason or no summary: a member's escalation goes to the leader's screening as before, marked
  `failed` with why (「スクリーナー失敗 (リーダーへ): …」), said in the leader's
  message and on the row; the leader's own goes to the board as the
  leader raised it — the leader judged it the master's — marked the same
  way (「スクリーナー失敗 (あなたへ): …」, `SCREENER_FAILED_NOTE`).
- **How it runs.** A one-shot step like the `quick_text` ones ("quick_text
  steps"), on its own purpose: the first usable profile of
  `[orchestrator.purposes] screener`, then of `quick_text` (unset: straight
  to `quick_text`'s), picked top to bottom by usage headroom, bare or not (a
  one-shot text answer needs no CLI). It runs on that profile as it is: a
  purpose chooses the profile, the profile alone says its model, tools and
  `bare`. Level-triggered (`ScreeningRounds.runScreeners`): every
  pass gives the screener each escalation in screening it has not judged
  and is not reading, so one a restart cut off is read again; not while
  the mode is off. A verdict that comes back after the escalation left
  screening (the leader judged it, it was withdrawn or held) is logged and
  not used. While the screener reads it, the escalation is not given to the
  leader.

What the screener hands on is **a leader turn's proxy judgement**: a fork
of the leader on its one subject, which carries `esc=N` in its context, its
message saying the screener's verdict and reason. Since screening moved to
the screener, what reaches the leader is what the screener found it can
answer (or what the screener failed on): **answering for the master is the rule, releasing the
exception**. Its message (`screening`) says so in the master's words:
「過去のマスターの判断に従って代理回答してください。回答してはいけない部類
ならば、理由をつけて release してください。」 The leader does not send back:
what cannot be judged from itself the screener already returned
(`return`), so `send-back` is gone (refused by name, saying to answer
from what is at hand and to ask the member, in the answer's words, for
what it should check). The screener's verdict does not bind it.

- **It cannot read the member's transcript.** While it screens, `agent
read`, `agent show` and every verb that reads an agent's
  conversation are refused (`mayRun.ts`). It judges only from what
  the member wrote — the body, its attachments and links — and the task's
  Issue and pull requests (`status`, `task show`, read-only `gh`), and
  the lines of the leader's memory ("The leader's memory"). _Why_: the person will see only the report, so the
  report must be enough; a screener that can look behind it fills the
  gaps in its own head and passes on a report the person cannot judge.
- **Its verdicts** (`escalation screen N <verdict> --reason …`):

<!-- prettier-ignore-start -->

| verdict | when | what happens |
| --- | --- | --- |
| `answer --text T` | the rule: the leader answers for the master by the master's past decisions (the leader's memory in its conversation, 「■ リーダーの記憶」) — everything but what only the master can decide; never with 「通知を止めてよい」 on a mute, a button only the master may press (refused, telling it to answer otherwise or release; a step's approval, the other such button, never reaches it) | answered; the leader's words go to the member (its `instruction`, after `leader_prefix`) |
| `release` | the exception: it is not the leader's to answer (only the master can decide it), said with why. Never one whose subject cannot be identified: answer it first, asking the member to raise it again with what identifies it (the URL or name of what exists, what will be made and where of what does not yet) | on the board as the member wrote it, with its buttons |
| `release --incomplete` | a decoy ("Named wrong turns") | **nothing is raised**; answered: 「情報不足で上げることはしません。文面だけで判断できないものはスクリーナーが差し戻しています。手元のもの (本文、Issue と PR、「■ リーダーの記憶」) で代理回答してください (escalation screen {ID} answer --text "<メンバーへの言葉>" --reason "<理由>")。回答してはいけない部類ならば、理由をつけて release してください。何も上げていません。」 |

<!-- prettier-ignore-end -->

- **The pre-checks: suspicions, never a rule** (`model/escalationBrief.ts`:
  never send back by rule). DevHub reads the report for what
  makes one not stand on its own — a number in its title, a pointer
  outside it (前回, 上記のタスク), a number with no URL (a number that is
  the task's own pull request asked about as such; a count, 「Issue 3 件」,
  names none) — and for what it noticed when it took the report
  (`Escalation.checks`: a `--step` that is no approval of the workflow, a
  link that leads nowhere, a task already done, an event not standing).
  Each finding is a concrete question, put to the screener in its
  question and to the leader's screening turn in its message, under one
  heading: 「事前確認で以下の点がきになりました。他と合わせてこちらも確認して
  ください。\n- 題に「PR 123」とかいてありますが、これは自分自身の PR 123 を
  さしていませんか？…」. The screener and the leader still decide: a
  `master` verdict or a `release` is never refused for them.
- **What it releases.** What only the master can decide by the
  screener's criterion (3) above, and only that: the leader decides what
  it can and raises only what it must. DevHub's own defect is no
  escalation: a trouble goes straight to the master. Everything else —
  a plan, a design or implementation choice — the leader decides for the
  master (`answer`, the rule), a member's 「方針: …」
  included ("Plan first is the skill's"). `task done`'s `done` and what
  DevHub raises by rule (`usage_limit`, `browser_handover`,
  `credential_question`, a CLI's prompt or question) are not screened.
- **No kind selection, no rewording.** The leader never changes what a
  report is about or rewrites it: the author of what the person reads is
  the member, and the member gets the answer.
  What is to be fixed — a title, the URL
  of something that exists — goes back to the member, who fixes it and raises it anew: in the
  screening turn, `escalation screen N answer --text "<what to fix; raise
it again with escalation new>" --reason "<why>"`. `escalation edit` on a member's
  escalation by anyone else is refused saying exactly that, whatever its
  state: a draft (`editDraft`'s own refusal: tell the member, `agent
  send`), in screening (`othersToReword`: the answer above), on the board
  (`othersToReword`: `escalation withdraw`, then tell the member). There
  is no `release --title`.
- **A member's question** is the leader's notice `question` ("Notices to
  the leader"), answered with the CLI's own answer path: `agent answer A
REQUEST …` (the leader answers it) or `agent forward A REQUEST` (DevHub
  raises it to the board, a `question` escalation).

### The leader's own route to the person

A proxy turn judges from the report alone, and the screener from its text,
so either can be wrong: what was answered for the master, or returned, may
have an effect outside (a merge, a release, a message to someone else,
money) or need what only the person has. When the leader finds that — in
the proxy turn, or later, from
the member's report, a task's turn or the plan review — it raises it to the
person **itself**:

```sh
devhub --tell escalation new --task T [--agent A] [--step S] --title "…" --body -
```

- **On the task** it is about (`--task` is required; on a task with agents, `--agent` names the one it is from
  and the answer is for, refused when the leader leaves it out: the leader chooses): a
  plain question for what cannot be undone or what only the person has,
  `--step S` when it is a workflow step's approval.
- **Its body carries the member's report and why it is the person's**:
  the report as the member wrote it (or what stands of it now), then the
  leader's reason — what the effect outside is, or what is needed — ready
  for the board as any escalation is ("Release quality").
- **A draft, then the screener, then the board** as the leader's
  (`origin: leader`): shown once the leader's turn has ended and the
  task's member is not running ("Raising one: a draft"), it is read by
  the screener on its way up, by the same criteria as a member's:
  only what the master alone can decide
  reaches the board (`master`); what it sends back (`return`) or finds the
  leader can decide (`leader`) is withdrawn, and its reason goes to the
  leader (`report_withdrawn`) — to decide itself, or to write it again
  and raise it anew. An `approval` goes straight to the board and takes
  its buttons at raise, as a member's does.
- **One escalation per task**: while a member's is shown, the leader
  withdraws it (`escalation withdraw`) before its own can be shown; the
  answer comes to a leader turn, as any answer does.
- Not for what the leader can settle itself, nor for passing on a report
  it has not judged: that is what screening is for.

**One raised by no agent takes the same route**:
`escalation new` run outside any agent — the person's own terminal, a
program DevHub did not start — is the leader's (`origin: leader`). It has
no raiser whose turn it waits for, so it is shown as soon as the task's
member is not running and the task shows no other; it is screened as
the leader's own is (above: a send-back goes to the leader, whose it
is), and a withdrawal is told to the leader (`report_withdrawn`). On a task with agents it may name none
(`--agent` left out: no contact) — its answer goes to a leader turn, as
every answer does, and the leader decides whom it concerns.

**Told to raise one anew, the raiser is told every rule it would be
refused by**. Every notice that sends one
back or withdraws it (`sent_back`, `withdrawn_moved`, `withdrawn_recheck`, `withdrawn_settled`,
the leader's by `report_withdrawn`) ends with what raising it anew takes,
read from the escalation and its task (`reattachWords`): each flag it
carried named again (`--step`, `--event`/`--pr`, a plain question's
`--option`s, `--link`s, the leader's `--agent`), and the rules for this
one — an `--step` or `--event` question's buttons are its kind's own, by
rule, so it takes no `--option` (`optionsProblem`); on a task with agents
the leader names its contact (`CONTACT_RULE`). It is appended in code, so
a text override never drops it; `RAISE_NEW` says the same rules in
general, from the same cards. And a raise names every rule it breaks at
once (`problemsText`): the command line's own (`--title`, `--task`,
`--body`, `--pr` without `--event`, `--step` with `--event`, an unknown
event), then, with the task read, the visual, the step, the buttons and
the contact (`Escalations.raise`), so one retry is enough.

### Lifecycle

```
agent ──raise / task done / reraise──▶ draft ──(raiser stopped, member not running, slot empty)──▶
    member's: screening ──(the screener)──▶ return (withdrawn) │ master ──▶ open
                                         └─ leader │ failed ──(a leader turn)──▶ answer │ release ──▶ open
    leader's: screening ──(the screener)──▶ return │ leader (withdrawn, to the leader) │ master │ failed ──▶ open
    an approval, a done: open
DevHub ──raise──▶ open (on its task, in the order of what stands there; about no task, on a tracking task)
open ──▶ answered │ withdrawn (the person's re-check; its condition read false; its member running; the leader's `escalation withdraw`, its raiser's own)
withdrawn ──escalation reraise N──▶ a new draft
```

- **Open** (on the board) it waits for the person; its task is 回答待ち
  and is not nagged.
- **Answer.** The person answers in the window (a button, or words); a
  button pressed with words written in the answer box sends both — the
  button's effect is applied, and the words go with it as its supplement
  (`選択肢「すすめてよい」 補足「…」`); neither is dropped. Nothing on screen
  says so: words written and then a button pressed simply both go (the
  master: what goes without saying is not written). The answer and the
  escalation's close are one store change, so a restart never loses it.
- **Withdraw.** DevHub (the person's re-check, its condition read false, its member running), the leader
  (`escalation withdraw`: an agent's escalation, never one DevHub raised
  on a condition — only the person's answer or its condition read false ends that), its
  raiser. Another Agent is refused (`withdrawRefusal`): a question is not
  another's to end.

### The person's answer, and the leader's

**A member's own answer goes to the member; a leader reads what objects or
teaches.** A plain yes or a pick needs nobody to pass it on, and a leader turn
for each only fills the queue. For an escalation a member raised, while that
member still holds the task:

- **A button with no words and no pictures** — a yes DevHub records
  (「すすめてよい」, 「通知を止めてよい」), or one of the choices the member put on
  a plain question — goes to it at once, as the person's instruction on the
  task (`answered`).
- **Anything else is sifted first** (`AnswerSifting`, `siftPrompt`): the
  screener's profile is asked who is to read it. **A leader** where the master
  objects to what was asked (its content, premise or course; do it again,
  stop), where the reason holds for other cases too, or where the member
  cannot carry it out alone (another Agent or model, the task split, other
  tasks touched); **the member alone** otherwise. In doubt, a leader.
- The answer is owed on the task from the moment it is given
  (`AnswerDelivery.sifting`), so a restart sifts it again, the task stays
  確認中 and nobody is nagged meanwhile. No usable profile, a step that
  fails, a reply that does not read, or a member that let go of the task:
  a leader reads it. Nothing is lost or held.

What a member alone reads runs no leader turn, and the main leader is not
told; its reason is still read for the leader's memory ("The leader's
memory"). Every other answer in words goes to a leader turn, but a special
button pressed alone whose rule settles all that follows it (`toLeader`,
"What reaches the main leader") and the button of a CLI's permission prompt
(below).
About an open task: the task's
`escalation_answer` (a list, given in order), taken by a leader turn
about the task with the escalation, the answer and the task's context. About no open task: the main
leader, which acts on it ("What reaches the main leader"); with no main
leader, the answer is refused. The
person's answers are often about the work, not for the member
(「的外れ — 強いモデルで見直させて」, 「別のプロファイルでやり直して」,
「タスクを分けて」); the leader acts on it: instructs the member (`agent
send`), answers a CLI's question (`agent answer`), resumes or
replaces the agent, changes the plan. Every answer a leader turn takes also
reaches the main leader ("What reaches the main leader").

**The click takes effect at once.** The board shows the question
answered, and its task 確認中, the moment the person sends — its
popover or page moves on then, never waiting on the round trip. The
answer waiting for a leader turn (the fork pool's queue, a turn already
at work on the task) is 確認中 as one taken is. An answer that is refused
is said where the person is, their words kept: the question stands open
again (no main leader to take an answer on a tracking task, pictures with a
button that reaches no one), or was withdrawn meanwhile and stays so.

**An answer is given now, to what stands now.** It is recorded as it
arrives, reading nothing first, and is never thrown away for what changed
since the question was asked: new commits on the pull request, another
title or scope, a pull request linked. What a member's own work changes
withdraws its question before anyone answers it ("The invariant stays").

**An approval says when its pull request was updated after it was asked**:
「質問のあとに PR が更新されています」 over the question, with a link to the
pull request, on every page that shows it, while it waits for the person. It
stops nothing. It is read off what DevHub knows already, no read made for
it: the head as last read is neither the pull request's as last read when the
question was first shown (`Escalation.shownHeads`), nor the `HEAD` of the
member's worktree as its turn ended, since the member's own last push may
reach DevHub from GitHub only after the question is shown. So what it tells
of is somebody else's push, "Update branch" included. The question waits for
none of it: git still reading that `HEAD`, it is filled in when it answers.
Until then, when it never does, or while a head of the pull request is not
known, nothing is said.

Before it goes, a **special button** has DevHub act by rule (the kind's
card; principle 2: only the first button of an approval, a mute or a
`done`, and a live request's own):

- **「完了」 on a `done`** closes the task at once, with the cleanup
  ("Completion").
- **「すすめてよい」 on an `approval`** records the step
  (`Task.approvals`).
- **「上限回復まで待つ」 on a `usage_limit`** does nothing more: the task
  already waits on the reset, holding no slot, and DevHub resumes its
  member then ("Usage limits").
- **「閉じて開き直す」 on a `usage_limit`** has DevHub close the stopped
  agent and take it off the task; the leader starts the next member on a
  profile it chooses ("Usage limits").
- **「通知を止めてよい」 on a `suppress_event`** mutes its event ("Muting
  an event: `suppress_event`").
- **「できない」 on a `browser_handover`** — any answer to one, words
  alone too — declines the member's `browser ask` with the person's
  words, and the member goes on at once ("Handing the browser to the
  person").
- **「断る」 on a `credential_question`** answers DevHub's question about
  a secret with the person's no ("A question about a secret").
- **A trouble's buttons** (「再試行」, 「閉じる」, 「知らせを止める」) are done by
  rule too ("困りごと"); DevHub's own failures carry 「再試行」 on the
  アプリ内通知.

**A permission prompt's button goes to the CLI at once**
(`CliAsks.passPrompt`), in every mode, by the road the card in the member's
conversation takes: the member goes on without a leader turn between, as it
does when the person answers in its conversation. The main leader is told of
the answer as of any other, and has nothing to do. Words beside the button go
to the CLI with a choice that takes some (a denial's reason); beside one that
takes none, and any pictures, they go to a leader turn as every answer does,
which is told the choice was given already. An answer that does not reach the
CLI is asked for again, the escalation saying why. The prompt is not asked
again while its answer is on its way.

**Answered in words alone**, it is the leader's to read, which gives the CLI
the choice they mean with `agent answer A REQUEST
--option N [--text T]` — only once the person has answered the
escalation raised for that prompt (its own condition names the request:
an answer to anything else — a leader's question shown on the task while
the member waited on the prompt, say — passes nothing), the latest such
answer, and only the person's own (not one a leader turn gave for them).
The person may also answer in the conversation itself; the
agent then runs, and the escalation is withdrawn ("Escalations and running
members").

- **The leader's answer** (`escalation screen N answer …`, a sent-back
  report's reason) is its words to the member: the task's `instruction`,
  marked as the leader's (「リーダーより: …」), sent by the loop.
- **What only the person answers**: everything on the board. `escalation
screen` refuses an escalation already released, a draft, and one DevHub
  raised.
- **The person's decisions are learned**: where the master's answer parts
  from the leader's stance, a `quick_text` step draws one line from it
  into the leader's memory, given back to the main leader's conversation
  ("The leader's memory"); the charter tells every leader turn to follow
  it before deciding. No agent writes the memory.

### Usage limits

A member's turn that fails because its CLI hit its plan's usage limit is
one fact, read in one place (`limitStop` in `model/conversationReadings.ts`, next
to the usage readers): the CLI's own structured signal (Codex's
`usageLimitExceeded`, Claude's `rate_limit`), else the CLI's limit words on
the failed turn (`usageLimitSaid`: Codex's "You've hit your usage limit …
try again at 3:05 PM", Claude's "5-hour limit reached ∙ resets 3pm", …).
Any other failure is not a limit stop and stays what it is (the member
stopped; the nag says so). When it resets, and whether it is over, is what the
member's conversation says of it (`AgentLimitStop`, by `LimitResumer`: "Going
on after a usage limit" in [agent-gui.md](agent-gui.md)); the Orchestrator works
out neither. None known, the escalation says so.

**The rule.** When the task's member stands stopped so, DevHub, at the
next pass:

- records the wait as a row `usage_limit` of the task, one for each member
  stopped so (marked by the agent, the CLI
  and the turn; `until`: the reset), told to nobody by itself — kept in `orchestrator-tasks.json`, so a restart keeps it;
- frees the slot: a task with a `usage_limit` is not counted toward
  `max_running` (`MemberRuns`, the one rule), and the start or resume of it
  handed over is over, so the next task's start goes now;
- raises one `usage_limit` escalation on the task (`requireEscalationTask`,
  one per task like every escalation): which CLI, when the limit resets,
  the task it stopped and the CLI's own words; 「上限回復まで待つ」
  recommended.

When the agent goes on is DevHub's, through `max_running`, and not its
conversation's by the clock (`[agents] resume_after_limit`). That is so of every
member of an open task, stopped or not: the pass says who they are
(`MemberStops.sayMembers`), and nothing is asked for a stop. The conversation
says so at its end, for as long as it is so: once the task is closed the stop
is the clock's.

The task is then 待機 (使用上限) until the reset, the last one with more than
one of its members stopped (`Ledger.limitOf`; one not known is the last) (回答待ち while the
escalation stands), never 処理中: while the wait stands nothing on its way
to its member is work (`Members.waitsOnPerson`, the same fact the slots read),
so a run accepted for it, or words handed over that the stopped
conversation never takes, do not make it read as working. Starts and resumes are
never held back for a CLI known to be at its limit: one that fails at
once is the same limit stop, and the same rule.

**The choices.**

- **「上限回復まで待つ」**: nothing more by rule. Once the reset (plus `RESET_MARGIN_MS`)
  is past — the conversation says so, which brings the pass; the row keeps the
  reset for an agent closed meanwhile, and across a restart — DevHub
  resumes the member on its session with
  `[agents] resume_after_limit_message`, as its notice, taking a `max_running`
  slot like any
  resume, then, once nobody works on the task, each other member still
  stopped; a wait is cleared once the words are delivered. The member running
  again withdraws any escalation still open. A reset not known keeps the task
  waiting until the member works again or the person answers otherwise.
- **「閉じて開き直す」**: DevHub closes the stopped agent, takes it off
  the task (closed, it would be the member the loop resumes, on the CLI at
  its limit) and clears the wait. DevHub starts nobody itself: a member's
  profile is the leader's choice at every start ("Choosing a member's
  profile"). The task, with no member, is the leader's `start_member`; the
  handover `limit_reopen` (「%T「…」を <name> から引き継いでください (<name> は
  使用上限で止まったので閉じました)…」) waits on the task as DevHub's words,
  listed in that notice (「DevHub の知らせ」) and carried to whichever
  member the leader starts. The stopped CLI stays at its limit until its
  reset although no task waits on it any more (`#reopenedLimits`, read
  with the tasks' waits by `usageWaits`; not kept across a restart, after
  which the usage readout says it), so `profile list` marks its profiles
  `member: no` and a start on one is refused. A close that fails is the
  leader's `start_failed`, and the wait stands (the member is resumed at
  the reset). The wait is cleared only once the agent is closed, and the
  stop of an agent being stopped is never read as a new one: the answered
  notice is the only one, and nothing is raised again for that stop.
- **The person's own words**: an answer like any other, to a leader turn;
  the wait stands until the reset, the member works again, or it is
  reopened.

### Stopped members

A member whose conversation a failure stopped is neither at work nor idle
at its prompt: it is **stopped, waiting on someone**. That is one rule for
every cause and every CLI, and it holds in both places an agent runs; the
causes are its instances. The one reading is `agentStop`
(`main/agent/conversation/reading.ts`, `AgentRoundReading.stop`, `AgentStop` in
`model/agentReading.ts`), taken off the conversation each pass, never stored (a
restart of DevHub reads it again off the conversation's journal):

- **`sign_in`**: the provider says the agent is not signed in — its
  sign-in missing, expired or revoked (`ConversationFailure`
  `not_signed_in`, `signInStop` in `model/conversationReadings.ts`). Each adapter
  raises it from its CLI's own signal (Claude's `authentication_failed`,
  Codex's `unauthorized` and `account/read`, ACP's `auth_required`) or,
  failing that, from the provider's refusal in its words (`signInSaid`:
  "OAuth token has expired", "refresh token has expired … sign in again",
  "Authentication required", …).
- **`failed`**: any other failure of the provider or the CLI: the last turn
  failed and nothing has run since (`turnStop`: the conversation reads
  `error`), the CLI refused to start (`refused`), or its process died where
  DevHub can follow it again (`followsAgain`). These are the person's to
  retry: the fault is the provider's or the process's, not DevHub's.
- **`devhub`**: DevHub's own fault: the CLI speaks a protocol DevHub's
  adapter cannot read (`protocol_mismatch`), or the conversation crashed
  where DevHub cannot follow it again (its own code threw).

The three are one stop to the rule below; the cause only words the
report.

Not stops: a usage limit, whose wait is its own (time-triggered, persisted
as the row `usage_limit`, resumed at the reset: "Usage limits"), and a lost link to
the CLI's machine, which DevHub reconnects itself.

Nor is **a member whose program is gone** — the machine restarted, its CLI
exited or was killed: it stays the task's member, asleep, its turn cut
(`docs/agent-gui.md`, "Its program gone"). It is a member that stopped with
its work open, so it is told to go on as any such one is (`no_progress`),
through `max_running`: after a restart of the machine the members come back
as many at a time as may run, each in its own agent, never a second one
beside it. The leader is woken by the next thing it is given. A fork whose
program is gone before its turn was over has failed, and its delivery is held
as any failed fork's.

**A member that was closed** has left the roster, and the task has no member.
The loop's one rule for a task with no member picks it up at its next pass,
never leaving it 放置: with a session, it resumes the member on it with
the task's event (a CLI that comes back goes on; one refused, or never
seen at work within the hand-over, is `start_failed`); without one, the
leader is asked for a member (`start_member`). Either climbs the ladder,
so what nobody settles is the master's blocking trouble after one
leader turn (the test "its member closed mid-turn …").

**The rule: a stop is a trouble** (principles 1 and 3). Something outside the work stops it, and the person
puts it right; that is what a trouble stands for, whatever the cause.
While the task's member reads stopped, DevHub, at each pass
(`MemberStops.kinds`):

- frees the slot: the task holds no `max_running` slot (`#waitsOnPerson`,
  the one rule it shares with the usage limit's wait), words queued for the
  member do not make it read as working (`stoppedOn` in
  `model/memberState.ts`), nothing is nagged, and nothing is sent to it
  (the member could take nothing; the task's events wait in its queue);
- stands **one blocking trouble** for the stopped agent on its task
  (`origin: devhub`, condition `member_stopped`, marked by the agent): the CLI,
  why it stopped, and for a sign-in the command that signs
  it in on the agent's machine (`signInCommand`). **Level, both ways**:
  raised while the stop reads and none stands for it — after 「閉じる」, or
  a 「再試行」 that did not clear it, it is raised again at once under a
  new number — and closed by DevHub (`handled.how: "over"`), telling no
  one, once the stop no longer reads (the CLI started again from the
  agent's own notice or the Sidebar, the agent closed). It ranks as every
  report: what stood on the task goes back to its draft and comes back
  once the report is gone ("What stands on a task: one, the strongest") —
  unless the member runs again first (「再試行」), which withdraws it as
  it withdraws anything held ("Escalations and running members").

**Its buttons are every report's two.**

- **「再試行」** (after signing in, for a `sign_in`: `claude auth login`,
  `codex login`, `opencode auth login`, `cursor-agent login`, in a
  terminal on the agent's machine, or the agent's notice's
  「ターミナルを開いてサインイン」): the report closes, and DevHub gets the
  member going again on its session as the agent's own failure notice's
  「再試行」 does (`agentRetry`, the one choice: its CLI started again —
  Restart Session, a fresh process, so it reads a new sign-in, never a
  stale token — or followed again where its machine failed; where the
  notice offers no 「再試行」, nothing is started, and the log says why), and the conversation writes
  for the person `resumeAfterStopMessage` (`after-stop`): the stopped turn
  goes on from where it stopped. The member at work again, the task takes a
  slot again. Failing again, the stop reads again and is reported again:
  the press always has a response.
- **「閉じる」**: the report closes, nothing else; a stop still read is
  reported again at once (principle 1). To start the task's
  member afresh instead, the person closes the agent in the Sidebar, or says so in the
  task's bar, and the leader starts it again, on a profile it chooses: a
  CLI an open agent of which stands stopped for want of a sign-in
  (`UsabilityFacts.signedOut`) reads `member: no` in `profile list` and a
  start on it is refused, as at its usage limit.
- Like every report its words may be revised by anyone (`trouble edit`); it
  is never moved to a separate task (`trouble separate` is refused: the stop
  is the task's).

A plain conversation (no task) has the same stop and the same way on: its
failure notice's 「再試行」 starts the CLI again and goes on with the turn
(docs/agent-gui.md, "Not signed in, and the CLI in a terminal").

### Muting an event: `suppress_event`

An agent that knows an event is wrong (a CI failing for a cause outside
the work) asks the master to mute it:

```sh
devhub --tell escalation new --task 12 --event ci_failing --pr <the pull request's URL> --title "…" --body -
```

- **Any event of its task.** `--event` names any kind of the kinds table
  ("Who is told first: one table"); the master judges whether muting it
  is right, not a list of DevHub's. `--pr` names the subject when the
  kind is about a pull request (one of the task's). Refused, saying why,
  only when malformed: `--event` with `--step`, `--pr` without `--event`.
  A pull request that is not the task's, or an event that does not stand
  on the task now, is raised with a pre-check (`checks`) for whoever
  screens it; one raised while its event does not stand stands for no
  condition, so principle 1 does not withdraw it as gone.
- **The task waits on it.** Raised by the task's member or the leader
  (`--task`), screened on its way up like any (the leader's to the
  master). While
  it is open the task waits on the master like any escalation's: nothing
  is told about it, but rows are still recorded, so nothing is lost. It
  stands for its event
  (principle 1), so its member running does not touch it: it is not about
  the member being stuck.
- **「通知を止めてよい」** (its special button; the master's alone) records
  the mute (`suppressed` on the task: the event, its subject, who). The mute is level: **it lasts until
  its condition is read false once** — the check passes, the threads are
  answered — and is then withdrawn (principle 1:
  「上げたときの条件がもう成り立たないので取り下げ」), shown or held,
  so the next failure is said again. It ends with its subject too (a pull
  request closed or merged, the task done).
- **Any other answer** records nothing: the escalation closes, and what
  stands is told again by the ladder, after the leader's turn on the
  answer.
- **Seen, not silent.** The task's pull request row on the board says
  「CI 通知停止 !N」 while a `ci_failing` is muted (`ciMuted`: who muted
  it); `task show` says the same on its card tree.

### Handing the browser to the person

A member that needs the person in DevHub's browser — a sign-in, 2FA, a
captcha — asks with `devhub --tell browser ask --text "…"` (`docs/browser.md`,
"Take-over and hand-back"): the browser is the person's at once, the
question is under its toolbar, and the verb waits until they hand back
(exit 0) or decline with their words (exit 1). The member waits on it
synchronously, in its turn, so that the moment the person hands back it
goes on. **For a task's member, DevHub raises that request as an
escalation**, so
it reaches the person wherever they are, as every escalation does:

- **The one fact is the request** (`BrowserAgents.askOf`, read off the
  Workspace's browser: who asked, what, since when, the page in front).
  Each pass, level: a task's member with a request waiting has one
  `browser_handover` on its task (`CliAsks.kinds`, its condition
  `browser_handover`, marked by the agent and the request's time, so each
  request is its own); a `browser_handover` whose request is over is
  closed. A request starting or ending has DevHub look at once.
- **Raised by DevHub, shown at once** (`raiseByDevhub`), with its
  notification, on the task — **even while its member runs**: the
  member's turn is the waiting `browser ask` itself: it stands for the
  ask (principle 1), not for the member's rest. One per task like any: what the
  task showed goes back to its draft, and behind an older live request it waits
  as one ("What stands on a task: one, the strongest"). Its body names the
  member, the page (title and URL)
  and the member's words.
- **It stands through the re-check and through its member running**: the member waits on exactly this, and withdrawn it would wait
  on a request nobody shows. The leader cannot withdraw it nor answer it:
  only the person operates the browser.
- **「ブラウザを開く」** is a link on it, `devhub:agent/<id>`: it opens
  the member's Workspace, whose browser tab DevHub brought to its pane
  when the request came, the question under the toolbar.
- **Handing back answers it.** The person operates the page and hands
  back in the browser (**返す**, `Cmd+Q Cmd+T`): the request is over,
  the member's verb returns and it goes on at once, and DevHub closes the
  escalation (principle 1: 「上げたときの条件がもう成り立たないので取り下げ」),
  telling no one — the member has its answer from the browser. The same
  when the request ends any other way: declined in the browser's own
  **できない…**, the browser switched off for agents, or withdrawn —
  the member's turn interrupted (the person's instruction interrupts it),
  its command killed, the agent stopped or closed (`docs/browser.md`,
  "Take-over and hand-back").
- **「できない」** (its special button) — any answer of the person's to
  it, words alone too — declines that request (never a later one) with
  their words: the member's verb fails with them (「マスターはできなかった:
  …」) and it goes on at once. The answer goes to a leader turn like every
  answer, but 「できない」 pressed alone: DevHub's rule is all of it
  (`toLeader`).
- **An agent on no task** — the person's own, or a managed one not bound
  to a task — raises nothing: its request is in its browser, as it always
  was. The request UI in the browser is the same for every agent; only a
  task's member's is also on the board.

### A question about a secret

A member that would use a secret — a login filled in the browser, a command
run with one, an ssh that needs a password — has DevHub ask the person, as a
card in the member's conversation (`docs/secrets.md`, "The questions"), and
waits on it in its turn. **For a task's member, DevHub raises that question
as an escalation too**, as it does a `browser ask`, so it reaches the person
wherever they are:

- **The one fact is the question** (`CredentialCards.asks`, read off
  the register of DevHub's questions). Each pass, level: each question that
  stands for a task's member has one `credential_question` on its task
  (`CliAsks.kinds`), marked by the agent, the question and when
  it was asked, so each is its own; one whose question is over is closed,
  answered by nobody.
- **It draws the question itself.** Its body says who asks and what for, and
  in the composer's place is the card's own form (`CredentialQuestionForm`):
  approved or typed there, it is answered by the card's call
  (`answerCredentialQuestion`) and not as the escalation's answer, which is
  stored and which a leader may read. 「カードを開く」 opens the member's
  conversation, where the same question stands; answered in one it is gone
  from both. The phone cannot answer it.
- **The escalation takes no words**, for the same reason
  (`KindCard.buttonsOnly`): while its question is not there to draw, the
  board says why, and words that come anyway are
  refused and kept nowhere.
- **「断る」** answers that question (never a later one) with the person's
  no, and the member is told so and goes on. Pressed alone it is all of the
  answer and reaches no leader (`toLeader`).
- **An agent on no task** raises nothing: its card is in its conversation.
  Nor does a member in a terminal, which has no card: its question is the
  standing notice.

## The ledger

Every condition DevHub tells someone about — the leader, a task's member,
the person — is one **row of the ledger** (`TasksFile.standings`,
`model/row.ts`), kept in `orchestrator-tasks.json` beside the tasks.
One rule for all of them: **while condition C holds about subject S, it
is told once on each rung of its ladder, its first responder first; when
it still holds once the task is quiescent again, it climbs to the next
rung** ("The ladder: member → leader → master"). A restart of DevHub
reads the rows back, so nothing is said twice and no rung is forgotten. What
DevHub has said is never kept in memory alone, save a workflow choice
asked of the leader: its answer is lost with a restart, so it is asked
again.

- **A row** is a subject (`task 12`, `agent <id>`, `gate 4`,
  `item acme/app#7`, `devhub`: `model/subject.ts`), a kind, its marks,
  its words, when it was first recorded, and how many times it was said
  (`rungs`: to whom, when, and the words that went); a kind with a count where more is news (unresolved threads,
  comments) keeps the highest recorded.
- **The rules** are pure functions of the facts, each giving the
  conditions holding now within what it looked at; the same condition
  (subject, kind, marks) keeps its count, other marks start afresh, one
  that no longer holds is gone. Level-triggered: a condition that clears
  and comes back is said again; one that stands is never said on a clock.
- **A row goes only when its rule read the condition false.** A rule
  that cannot read it now keeps the row as it stands, its number and its
  count, neither saying it nor putting it on the board meanwhile: a
  member's question before the open agents' sessions are read; the
  invariant's (`wait_unrecorded`, `workflow_unmatched`), a gate past its
  time and a deadline read off a quiet workflow before GitHub's first
  complete pass; the loop's own (`start_member`, `no_progress`) while the
  task's member or cards are not read (`loopReads`); a gate's check, off,
  for a gate before no pinned task; the member's news (`Ledger.recordEvents`)
  about a card not read, a pull request whose details (review, threads,
  checks) are not read yet, or REST's signals (conflict, notifications)
  not read yet. Every rule says what it could not read: `rowsNow`
  takes it as a required argument (`NotRead`), and a rule that read its
  whole scope says so (`READ_IN_FULL`). Facts are three-valued: not read
  is never "none" or "passing". Off and direct talk stop only the
  telling (`judge`): the condition is read as ever, so a row stands
  through them and is not said again after.
- **The kinds** differ only by their row in `ROW_RULES`: their
  first responder, what tells it, and whether it is told once and gone
  ("Who is told first: one table").
- **A rung is recorded one of three ways.** A line to the leader carries
  the rows it says (`conditions`), and their rung is recorded when the leader
  turn carrying it is over — a fork done or failed, a turn the main leader
  carries ended (its words read back and the main leader at rest, or lost,
  unseen, or its main leader gone once it took them), or the person dropping it — never when it is handed
  over. While a turn carries a row (waiting, running, or held after a
  failure: `ForkPool.carries`), it is not due again, so no pass in
  between says it twice. A line nobody would take now (off, no leader,
  filtered out by `[orchestrator] events`) is not dispatched at all —
  there is no queue in front of the leader to keep it — and its rows stay
  due: the first pass that can say them does (the turn-on's, a
  restart's). Dropped stale before its turn (its rows no longer stand),
  it was never a turn and counts nothing; a restart in the middle of a
  turn forgets the turn (the pool is memory) and says its rows again, the
  count as the ledger has it, and so does a main leader gone before it took a
  turn's words. A fork of a forgotten turn whose agent outlived DevHub
  is no leader turn any more: its commands are refused but those that read
  (it was started for a delivery, and no running turn is its), so only the
  new turn acts on its rows. A row for a member is
  counted when the member took the delivery. A row is **born said** where
  the act is its own record: a card's comments first read, what DevHub's
  side wrote, the member stopped and told not to wait (its words go as an
  instruction).
- **Rows about a task** leave with the task when it is done or dropped.
- **What follows a row's last rung** is a trouble DevHub raises on
  the row's condition (`#raiseUnsettled`), blocking its task: the master
  sees what nobody on the ladder could settle. A member's question nobody
  answered is a `question` escalation instead (only the master may know
  the answer). The row stays, its rungs kept, and is not told again while
  the report stands; the report over, by a button or by itself, its rungs are cleared:
  read afresh and, still holding, told from its first responder again.
  「閉じる」 makes the report as if it had never been raised,
  so the event goes on as the usual flow
  tells it; no rung of the master's is ever recorded.
  **The one row that is no event of the work is `cleanup_leftovers`**:
  the task's work is over, and what stands is DevHub's own close that it
  cannot carry out without discarding (principle 3). Its last rung is
  DevHub's report for the hold (`origin: devhub`; "Completion": the
  cleanup's hold), as a stop's: closed while it holds, the next pass
  raises it again, not told again from the first rung. Any subject's row may
  climb, not only a task's. It is its condition said, never a fact that
  condition reads, or the row would clear its own condition and come
  back under a new number each lap.
- **A file an older DevHub wrote is converted once, as it is read**
  (`readTasksFile`, `model/tasksStorage/`): `current/` reads today's form,
  strictly, and `old/` turns every older one into it, a version at a time;
  the domain, the store and the service know today's form alone. What cannot
  be re-read without GitHub starts empty, and each thing converted or dropped
  is a line of the log of its own (`[devhub] tasks: …`), never a reset of the
  file. The old file is copied aside
  (`orchestrator-tasks.json.v<version>.migrated`, never over an earlier copy) before the converted one is
  written.

## Events, notifications and escalation

The decision and what was weighed are in the decision record
(`docs/decisions/orchestrator.md`, "Events: one first responder, one ladder,
one event at a time").

Four words, each for one thing:

- **イベント (event)**: a fact DevHub observes about the work — about a
  task, or about an Issue, an agent or a gate no task holds ("Events with
  no task") — CI failing, the workflow step wrong, no member. A condition
  DevHub reads, or a one-off occurrence it saw; a row of the ledger ("The
  ledger"). DevHub's own failures are none ("DevHub's own failures"), and
  neither are the master's answers and instructions ("The master's words
  are not events").
- **通知 (notification)**: DevHub conveying an event to the member or to
  the leader. One event gets at most one notification per rung.
- **エスカレ (escalation)**: raising to the master a question only the
  master can settle.
- **困りごと (`trouble`)**: a report that an agent is stuck — something
  does not work, it was refused, or a notice or refusal is not fitting and
  leaves it nothing it can do (CI takes very long and its wait was judged
  wrong) — not an escalation ("困りごと"). An agent does not know DevHub's
  rules, so it is never asked whether a rule fits.

What reaches the person outside the board is two things, never one:
**デスクトップ通知**, the OS notification (an escalation shown, a `done`
arriving: `escalationNotifications.ts`), and **アプリ内通知**, the
notices in the window's bottom right (an error, a standing condition)
with their history (通知履歴). Neither is a 通知 in the sense above:
DevHub never notifies the master of an event; it escalates. The
glossary's Notice is お知らせ, the アプリ内通知 (`docs/ui-glossary.md`),
not this 通知.

### Active and quiescent: when anything is said

A task is **active** while anyone works on it, and **quiescent** while
nobody touches it. **Nothing is notified about an active task**, and no
rung is judged on it. From the master's answer to the moment nobody touches the task is
one atomic stretch: the answer reaches the leader, the leader instructs
the member, the member works and perhaps raises an escalation, and only
then is the task quiescent. No event cuts into it.

```
active(T) = a run of T's member      # a turn, words on their way into it, a start or resume in flight
         or a leader delivery naming T   # running, waiting for a fork, or failed and held (forks' subjects: `task T`)
         or the master's words for T not yet carried   # an answer on its way to its leader turn, an instruction not yet taken
         or direct talk on T            # the master is working with its member
```

- **Per task, never global.** A leader turn is active for the tasks its
  delivery names (`eventTasks`: a fork's subjects, `task N`), not for
  every task: a busy leader holds only what it is busy with. A turn with
  no task in its subjects (the plan review, the master's words to the
  main leader, a gate check) makes no task active. A leader turn that
  acts on another task (`agent send` to its member) makes that task
  active through what it sent, not through the turn.
- **A stopped member's words are nobody's work.** What is on its way to a
  member that stands stopped, at its usage limit or by a failure, goes
  nowhere until it gets going again, so it does not keep the task active:
  what stands on the task meanwhile is told. A member's words count while
  the next pass would send them (`wordsDue`) or they are on
  their way to a member that can take them. The pass and whatever asks
  later whether what it decided still stands (a leader turn that waited
  for its fork, a member's run) read these facts in one place
  (`TaskMoment`), so a notice the pass gives is never
  dropped by its own check.
- **Held is active.** A delivery failed and held for the person keeps its
  task active: the chain it carries is not over. The fork's failure is
  the task's failed act (`leader_turn`, "A step that failed is tried
  again"); of a turn about no task, it is on the アプリ内通知.
- **Off** is not active, but it says nothing either: while the mode holds
  a task (off, not pinned), nothing is notified about it. Observing goes
  on (rows recorded in every mode, conditions read), and the turn-on
  finds them standing.

**At quiescence, level-triggered, one rule per pass:**

1. **An escalation is open** on the task (shown, in screening, a draft):
   it waits for the master — until answered or withdrawn ("Re-checking
   at once").
2. **A trouble** stands on it — blocking, on the task with the
   problem, or separate, on its own task: it waits for the master
   ("困りごと").
3. Otherwise, **a condition still holds**: DevHub reprimands by rule —
   it notifies the event's current rung, or, the rung already notified,
   advances the ladder ("The ladder").

There is no timer anywhere in this: no window after an answer, no "wait before
raising again". An answer in flight is simply active. Once the
member's work is over the assignment is fixed, the lane moved, and so on
— what is not fixed then will not be fixed in an hour, so waiting is
pointless.

This one predicate is the only hold: no kind of event has one of its own. A gate
stays its own:
it stops `no_progress` only. So do a usage wait and a cleanup hold,
which are states of the task.

### The master's words are not events

The master's answer to an escalation and the master's instruction to a
member (`instruct`) are **not events**. They go **at once**: an instruction into the member's
conversation, interrupting a turn at work; an answer to its leader turn.
They are never queued behind notifications, never held by the rule above,
never one of "one event at a time". They make the task active, and the
stretch they start ends only at quiescence.

#### The master's words go to whoever owns the task

Who receives the master's words for a task is **one decision**
(`MemberWords.wordsRecipient`): its **member**
when one is bound — any holder of the task but none (`holderOf`); a
terminal refuses them at the door — else the **leader**, who owns the
task. Every path that carries the master's words for a task asks it: the
popover's instruction (`instruct`) and its 「再試行」 below — on a task a
trouble stands on too, whose words go by this bar alone
("困りごと"); an answer to an escalation goes to a leader turn as ever. The board shows what it decides
(`TaskWire.instructTo`): the composer's placeholder says
「%N のメンバーに指示」 or 「%N のリーダーに指示」, as it is.

- **To the leader** the words go at once as their own message
  (`person.instructed`, `isPersonInput`), a leader turn of the task (one
  fork per subject, as an answer): `%N マスターより (メンバーなし):
この指示どおりに進めてください:` (`instruction_leader`), their pictures, and the
  words. The task is active (確認中) until that turn is over: nothing is
  notified meanwhile. Nothing is copied to the main leader.
- **Kept until the leader's turn on them is over**, as an answer is: they
  are on the task (its `instruction`) from the moment they are given, so a
  DevHub that quits or crashes meanwhile, an orchestrator that goes, or a turn
  that fails leaves them to be given again. While a turn carries them they
  wait for nobody: a member bound meanwhile is not sent them again.
- **No leader either** (no orchestrator running): the words wait on the
  task, and the task says so to the person at once
  (`words`, "A step that failed is tried again"). They go to whoever can take
  them first, a leader started or a member bound.

### Reading GitHub: allow on the cache, deny on a fresh read

One read rule for every judgment, not a step of any flow: a
**stale cache is tolerated where it leads to allowing or staying
silent**; a judgment that would **deny, urge or reprimand** first reads
the facts it rests on from GitHub again, and goes ahead only if they
still hold. A notification is a reprimand: before one goes, and before a
rung advances or DevHub raises a trouble by rule, the cards its
condition reads are read again; read fresh and no longer holding, nothing
is said and the row resolves. For example: the cache still shows the
member assigned, the fresh read shows another assignee — nothing is
notified.

The rule holds for refusals (`readCards({ fresh: true })`, "so a
reading that lags behind GitHub never refuses what GitHub allows"): on
`task workflow enter`, the turn-end workflow check, the tell service's
refusals (`task gate new`, `task deps set`,
`task done`, `task drop`, `task link`) and the on-demand reads. Every
notification goes through it too, by one re-read (`CardRereads.#readAgain`), and the
pass after it tells only what still holds:

- **About a task** (`CardRereads.freshBefore`): before an event is told on any rung,
  and before a rung climbs to a trouble, the task's cards.
- **About no task** (`#say`, the one way out of such lines): the cards of
  the row's subject (`CardRereads.#cardsUnder`) — an untracked Issue; the Issue whose
  blockers the dependency sync could not take in; the items a gate waits on
  and, for one past its time, the cards of the tasks it holds where a
  workflow is read off them. A row about an agent, or about DevHub, rests on
  no card. A line about several rows waits until all of them are read, so it
  stays one line, and leaves out a row whose card could not be read.

At most `CARDS_AT_ONCE` cards are read at one moment. A card that
cannot be read is DevHub's own failure; the judgment that needed it does not
run meanwhile, nothing is told on the old reading, and the card is read
again for as long as the event stands untold: a task's as `read` ("A step
that failed is tried again"), any other as `github_unread` ("DevHub's own
failures"), at the same spacing. GitHub's rate limit is no failure but a
wait: read again each sweep.

A fact not in the cache at all is read from GitHub then, never
answered as "not read yet" when it can be read.

### A notification is a fact and the one next step: the one rule

DevHub **never encodes what the right reaction to an event is, and never
judges an agent's explanation**. It observes the condition, and nothing
else ends the event: an event ends only when its condition no longer
holds. 「私にはすることがない」 does not end it.

The ways an agent misreads a routine notification as "nothing for me"
are without number — 「レビュー待ちなので私にはすることがない」 is one of
them. So there is **one mechanism for all of them, and no
mechanism for any one of them**: the condition unchanged when the task
is quiescent again brings the leader, who audits what the member
misunderstood and instructs it; unchanged after that, a trouble,
since DevHub's view of the facts may be what is wrong ("The ladder").

**The standing rule for agents**, stated once (the member's skill and the
charter): a 通知 states a fact DevHub sees **and the one next step** that
usually makes it untrue — so the recipient never has to ask 「で？」. The
step is the usual way, not the only one: any means of making the fact
untrue is valid — editing GitHub yourself included — as is raising it to
the master (an escalation) or reporting DevHub wrong (a trouble). Ending
the turn with the fact unchanged leaves it for the leader's audit. Every
notice reads as an instruction. A member's starts with the one word
「システム: 」 (`system_prefix`), as the master's words start with
「マスターより: 」 and the leader's with 「リーダーより: 」, so whose instruction
it was can be audited later; nothing longer (no 「システム通知:」, no
「DevHub からの通知 (マスターではありません)」, no 「(HH:MM UTC に … で読んだ)」
trailer: DevHub reads GitHub again before telling, so the time adds
nothing). It ends with one line: how to raise a 困りごと when this notice
is not fitting and leaves the agent nothing it can do (`trouble_line`,
`{WHAT}` 通知), and, for an event the master can mute, how to ask to mute
it (`suppress_line`, `escalation new --event`). Every refusal of the CLI
ends with the same 困りごと line (`withTroubleLine`, `{WHAT}` 断り), with the
asking member's own task in it (`{TASK}`) where DevHub knows it.

**Every condition is the ball with its responder**: a fact
the responder's right action makes untrue. One the responder cannot
make untrue climbs to a trouble however well it acts — which is
right, it is DevHub's error, but the table starts well-formed. A fact
nobody on the ladder may change is no event: it is the master's
information (the second table of "Who is told first").

### Events with no task

What is about no task — an untracked Issue (`untracked_issue`), a managed
agent on no task (`agent_untasked`), a gate past its time
(`gate_overdue`) — is an event of its subject (the Issue, the agent, the
gate), leader first, on the same ladder; its subject is active while a
leader delivery names it. "One event at a time" is about a member's
attention and does not apply: each such subject is its own. A managed
agent on no task asking (`question_untasked`) goes on a **tracking task**
made for it ("Tracking tasks"). Such an event's master rung is
a trouble on a separate task ("困りごと"). **Nothing retreats to a
tracking task as a side effect**: an escalation about a task stays on
that task; a trouble report moves only by someone's act.

### DevHub's own failures: アプリ内通知

**What DevHub itself could not do and no task waits for is no event and no
escalation**: a card that no task has, but a gate or a line to the leader
waits on, and that it could not read
(`github_unread`), no usable profile for a leader turn about no task
(`no_profile`), such a turn lost, a write to GitHub refused. What stops a
task is not here but on the task ("A step that failed is tried again", "One
cause, one report").
Each is a **standing condition on the
アプリ内通知** — the notice in the bottom right, kept in 通知履歴 — the
app's notice board, the one mechanism for that (`noticeBoard.ts`:
`report({key, summary, detail?, actions?})` and `resolve(key)`; the
orchestrator's ports `report(key, OwnFailure)` and `resolve(key)`):

- **Level, one per failure.** Its source names the failure and its
  subject (`orchestrator:github_unread:<card>`,
  `orchestrator:no_profile`, `orchestrator:step:<what>:<subject>`).
  It goes up once when the failure starts; DevHub says it on every pass
  it holds, and only a change reaches the screen (a report under the same
  key replaces its entry in place, in the history too), so it is
  never toasted again per sweep; once the operation succeeds, its source
  takes it down; a failure that comes back after that is a new toast and
  a new row. It is never swallowed: there is no clock and no "said once".
- **「再試行」** on it (再試行 is the app's failure toasts' word and the
  glossary's Retry): the notice's action (`OwnFailure.retry`) has DevHub
  try the operation **now** —
  read the card again, re-run the failed step, start the deliveries held
  for no profile — not at the next sweep. Succeeded, the source takes the
  condition down; failed again, the condition stands as it was (its words
  updated if the failure's words moved): no new toast. The same action is
  the history row's while the condition holds (`NotificationHistory`
  offers a current entry's first action), so it is reachable after the
  toast faded.
- **What waits on the missing fact does not run.** While a fact is not
  read, every judgment that needs it waits (three-valued, "The ledger":
  not read is never "none"): no rung is judged or advanced on it, no
  event is resolved by it. Nothing else is held.

### Who is told first: one table

Every event kind has **one first responder**, fixed by what the event is
about. The kind's row in `ROW_RULES` (`model/row.ts`) carries that and
what tells it, and the table is rendered from it. There is no count and no
retry: where an event stands on its ladder is on its ledger row.

<!-- prettier-ignore-start -->

| kind | what | first responder | told by | once |
| --- | --- | --- | --- | --- |
| `start_member` | 動ける担当がいない | leader | the task's ladder |  |
| `no_progress` | 前のターンから何も動いていない | member | the task's ladder |  |
| `start_failed` | 起動に失敗した | leader | the task's ladder |  |
| `wait_unrecorded` | 待ちが記録されていない | leader | the task's ladder |  |
| `workflow_unmatched` | ワークフローの工程に当てはまらない | leader | the task's ladder |  |
| `cleanup_leftovers` | 完了・外すときの後片付けが worktree に残った作業で止まった | leader | the task's ladder |  |
| `gate_overdue` | ゲートが予定を過ぎた | leader | its rule itself |  |
| `direct_talk` | マスターとの直接会話が終わった | leader | the task's ladder | once |
| `report_withdrawn` | リーダーの報告を取り下げた（マスターが一括で再確認した、またはメンバーが動き出した） | leader | the task's ladder | once |
| `card_held` | カードが保留・外す工程に移った | leader | the task's ladder | once |
| `screening` | メンバーのエスカレーションにリーダーの代理判断が出ない | leader | a leader turn of its own |  |
| `question` | メンバーの質問に答えが出ない | leader | a leader turn of its own |  |
| `untracked_issue` | 担当になった未追跡の Issue | leader | its rule itself |  |
| `shared_issue` | 同じ Issue のタスクが 2 つ以上開いている | leader | its rule itself |  |
| `dependency_sync` | 依存の GitHub 同期で取り込めないもの | leader | its rule itself |  |
| `illegal_wait` | 待たないように言った | member | its rule itself | once |
| `usage_limit` | メンバーが CLI の使用上限で止まり、リセットを待っている | nobody | its rule itself |  |
| `agent_untasked` | 管理下のエージェントがどのタスクにも紐づいていない | leader | its rule itself |  |
| `gate_check` | 外のことを待つゲートの確認の時期 | leader | its rule itself | once |
| `gate_removed` | DevHub がゲートを外した | leader | its rule itself | once |
| `links_changed` | タスクのリンクを DevHub が直した | leader | its rule itself | once |
| `workflow_reset` | 起動時にワークフローの入口へ入れた | leader | its rule itself | once |
| `emitted` | off の間にスクリプトが送った知らせ（orchestrator emit） | leader | its rule itself | once |
| `ci_failing` | CI が落ちている | member | the task's ladder |  |
| `review_comments` | 未解決のレビュー | member | the task's ladder |  |
| `pr_under_closed_issue` | 閉じた Issue の下の PR | member | the task's ladder |  |
| `comment` | 新しいコメント | member | the task's ladder | once |
| `conflict` | PR が衝突している | member | the task's ladder |  |
| `mention` | メンション・レビュー依頼 | member | the task's ladder | once |
| `pr_closed` | PR が閉じた・マージされた | member | the task's ladder | once |
| `issue_closed` | Issue が閉じた | member | the task's ladder | once |
| `review_approved` | レビューで承認された | member | the task's ladder | once |
| `changes_requested` | レビューで修正を求められた | member | the task's ladder | once |
| `cards_closed` | カードがすべて閉じた | member | the task's ladder | once |

<!-- prettier-ignore-end -->

How a condition that stands is observed, and what ends it:

| event                               | observed as                                                                   | resolved when                                                                                  |
| ----------------------------------- | ----------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------- |
| `ci_failing`                        | the pull request's head and its checks                                        | the head's checks pass or run, a new head, the pull request closed or merged                   |
| `review_comments`                   | the pull request's unresolved threads whose last comment is not the viewer's  | none such: each answered or resolved                                                           |
| `conflict`                          | the pull request's mergeability                                               | it merges cleanly, or is closed                                                                |
| `pr_under_closed_issue`             | the Issue's state, the pull request's                                         | the Issue reopened, or the pull request closed or moved                                        |
| `no_progress`                       | the task's fingerprint ("Nagging")                                            | the fingerprint changes                                                                        |
| `start_member`                      | the task's member (`holderOf`)                                                | a member is live or resumable, or the need ended (a gate, `task drop`, `task done`)            |
| `start_failed`                      | the start's outcome                                                           | an agent bound, or holding the task where nobody held it as the start failed; the task over    |
| `workflow_unmatched`                | the workflow reading against the state last read legitimately (`Task.placed`) | the Issue reads in a state, reached legitimately                                               |
| `wait_unrecorded`                   | the workflow state, the gates before the task                                 | a gate records the wait, or the state moved                                                    |
| `cleanup_leftovers`                 | `cleanupHold`, its worktrees read again (`readLeftovers`)                     | the cleanup ran through, or nothing is left in its worktrees (then the task closes as decided) |
| `screening`                         | the escalation's state                                                        | a verdict (`answer`, `release`)                                                                |
| `gate_overdue`                      | the gate, its `--expect`                                                      | the gate met, removed, or its time moved                                                       |
| `untracked_issue`, `agent_untasked` | their rule's reading                                                          | the Issue tracked, the agent bound or let go                                                   |
| `shared_issue`                      | the open tasks' controlling Issues                                            | one task left open on the Issue                                                                |
| `dependency_sync`                   | the blocked-by sync's reading                                                 | the blockers taken in or the edge settled                                                      |

**One judgment per fact.** A workflow that reads no state, or a state
entered or left without its approval, is `workflow_unmatched` and nothing
else. The leader, its first responder,
acts on it as it judges. Direct talk is read in one place, `active(T)`.
A GitHub write refused (`sync_refused`) is DevHub's own failure, not an
event.

**A card moved into a holding state.** A member cannot record a gate
(`task gate new`, `task workflow enter` are the leader's), but it edits
GitHub itself: a card moved into a `paused` state gates the task (no
`no_progress`, ever), and one moved into a `drop` state has DevHub drop
the task in the pass (`TaskEndings.dropByWorkflow`, logged). No rule
defers or refuses that. The move into `paused` is the one-off
`card_held` told to the leader (「カードが保留の工程「…」に移りました」),
which audits it like any other; the first reading since DevHub started
is no move. What it asks follows the state's own rules, which come first:
a state with no `exit_approval` asks the
leader to check who moved it and move it back if the move breaks the
workflow, else the task waits (`card_held_free`); a state with
`exit_approval` tells it not to move the card back itself but to ask the
master with `escalation new --step` (`card_held_locked`). Neither speaks
of a gate.

Not on the ladder, and why:

| what                                                                                                                 | how it is treated                                                                                                                                                                                                                                                                               |
| -------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| the member's kinds told once                                                                                         | **one-off occurrences**: no condition stands, nothing to re-read. Each waits its turn in the task's queue and is said once ("One event at a time"); a member that does nothing about it leaves the task not moving, which is `no_progress` and its ladder.                                      |
| the leader's kinds told once, and `illegal_wait`                                                                     | one-off notifications, said once and gone.                                                                                                                                                                                                                                                      |
| `question` (a member's CLI question)                                                                                 | a request, not a failure: the leader answers it (`agent answer`) or forwards it; a turn that ends with it unanswered raises it to the master as the question it is (a `question` escalation).                                                                                                   |
| `gate_check`, the plan review                                                                                        | the leader's duties on a clock, not events.                                                                                                                                                                                                                                                     |
| a deadline that passed                                                                                               | **not an event**: nobody on the ladder may make it untrue — a deadline is moved only when a new one is given (the charter: 「期限を延ばすのは新しい期限が示されたときだけ」), and re-planning leaves it passed. It is the master's information: the board's 期限超過 flag, and the plan review. |
| a member that says nothing                                                                                           | not an event: a long or stuck turn is the audit's ("Long turns: the audit").                                                                                                                                                                                                                    |
| `permission`, `browser_handover`, `credential_question`, `usage_limit`                                               | the member's live requests only the master can answer: raised at once.                                                                                                                                                                                                                          |
| a member stopped by a failure (`sign_in`, `failed`, `devhub`)                                                        | not an event: a blocking trouble while the stop reads ("Stopped members").                                                                                                                                                                                                                      |
| `github_unread`, `no_profile`                                                                                        | not events: on the tasks they stop ("One cause, one report"); アプリ内通知 where they stop none ("DevHub's own failures"). What DevHub failed to do for a task is on the task ("A step that failed is tried again").                                                                            |
| an agent's `escalation new` (`question`, `approval`, `suppress_event`), `task done` and the leader's `agent forward` | escalations, not events.                                                                                                                                                                                                                                                                        |
| an agent's `trouble`                                                                                                 | a trouble, not an event ("困りごと").                                                                                                                                                                                                                                                           |
| the master's answer, `instruct`                                                                                      | not events ("The master's words are not events").                                                                                                                                                                                                                                               |

### The ladder: member → leader → master

The ladder is **fixed**: member, then leader, then master. An event
whose first responder is the leader starts on the leader's rung; no rung
is skipped or repeated. **Each rung gets one notification, with its own
words** — never the same text again, never a "second time":

1. **Member** — the fact, as DevHub read it ("A notification is a
   fact"); for `no_progress`, that nothing moved since its last turn.
2. **Leader** — an **audit instruction**, not the member's text passed on.
   For an event that started with the member: 「メンバーはこの通知に反応
   しなかった。これはルール違反。メンバーが何を誤解しているか突き止め、
   解消するよう指示する」, with the member's notification as it went and
   what the member did since (its turns, its last words, its commits, the
   event's facts now). _Why_: a member that ignores a routine
   notification has misread it as not its work, in one of countless ways.
   Telling the member again repeats what it already ignored; the leader
   audits and corrects the misreading. A member whose turn on the
   notification was cut (stopped, or its program ended with the machine)
   ignored nothing: the leader is told that instead, and to have it go on
   (`[member_cut]`), and a report that quotes the turn says it was cut. For an event that starts with the
   leader, the rung's words are the fact.
3. **Master** — DevHub raises a **trouble** on the task, by rule
   ("困りごと"), and it is the task's error state: the leader could
   not settle it either, which almost always means DevHub itself is wrong
   (a stale reading that reports what is not so, a member that cannot
   start). Its body says what stands, whom DevHub told, and what the person
   can do, each button by what it does. Under 「詳細」, folded, is its record
   (`Trouble.record`): the event as an agent is told it, every notification
   that went, what each did since, and the facts DevHub believes with where
   and when each was read — so the master can spot the wrong one. An Agent
   reads both (`troubleText`). Like every reprimand, it
   rests on facts read fresh ("Reading GitHub"); there is no step of its
   own. Its title: 「誰も解消できなかった: <the event>」. It is the
   person's to read: the event by what it is called (`KindRule.title`),
   never its kind's id; an agent by its name (one closed and unnamed, by
   its role alone), never its id; times on the person's clock
   (`clockTime`), never UTC. The kind, the ids and the exact times are a
   line of the log (`[trouble.unsettled]`).

   **Their last words**: the report
   quotes, under 「最後のセリフ」, what the member and the leader said
   back — for each rung told to an agent, the last words of the turn
   that took what it was told, as theirs (a quote; one past 2,000
   characters is cut there and given whole under 「全文」 at the end). Each
   rung records whom it went to (`RungTold.agentId`); a leader fork's
   words are kept on its rung when its turn is read over (`said`: the
   fork closes with it), the others are read from the agent's
   conversation before the report is raised — it is raised only with
   them, so a restart while they are read reads them again at the next
   pass. Where there are none it says why: the turn ended saying
   nothing, no turn on it has ended, the conversation carries no such
   message or is gone, it could not be read, the leader turn failed.
   The same rule as DevHub's other reports about an agent: a member
   that does not take its words carries its transcript, a stopped
   member its CLI's own words.

   **What each did after it was told**: the last words of one turn do
   not say what happened on the ladder — a leader acts through its
   calls, and what a member did on the leader's words comes after the
   turn that took DevHub's notification. So under each agent's quote the
   report carries its account, 「伝えてからしたこと」
   (`accountAfter`): every top-level entry of its conversation after the
   words it was told, in order — what it was told since (`[user]`: a
   leader's `agent send` to the member), its words (`[assistant]`), each
   call on one line with how it went (`[tool] <command> (succeeded |
failed: <reason>)`), a failure — **to the end of the conversation as
   read when the report is raised**, never cut at the next message (its
   last 6,000 characters). When it is read is the same as the words: the
   member's and the router's from their conversations just before the
   raise (`lastWords`), a leader fork's kept on its rung when its turn
   is read (`RungTold.did`, also for a fork ended by force) — a fork's
   conversation closes with its turn, the one recorded reason the report
   holds a copy rather than reading the conversation when it is shown.
   The report is a record of the moment the ladder ran out: what the
   agents do after it is in their conversations, linked from each
   heading. This is the one section every event that climbs to the
   master's rung gets (`unsettledEvent`), whatever its kind.

**Did not react** is read at quiescence: the rung's notification was
taken, the task has been active since (the one told acted, or was given
the chance to) and is quiescent again, and the condition — read fresh —
is **the same**: the same subject, kind and marks, with no move toward
its resolution. Other marks are another event (a new failing head after
a push is the member reacting; its failure is a new event, from the
member's rung). A count that only grows (more unresolved threads, more
comments) is the same event, not notified again; the next rung's words
carry the count as it is then. A condition read false at any point
resolves the event, whatever its rung. The leader's rung needs no rule
of its own for "the member too": the leader's instruction makes the task
active, and it is judged only once all of it is quiescent.

The rungs told are on the event's row (`rungs`: to whom, when, and the
words that went), so a restart resumes the ladder.

**A rung whose turn failed** (a leader turn that carried it lost its
words, or never acted) is recorded as told to nobody (`RungTold.failed`):
the ladder waits on it — no rung after it, so a failure of DevHub's never
climbs to a trouble as if the leader had ignored the event — and the turn is
the task's failed act (`leader_turn`, "A step that failed is tried again"):
at each try's time the failed rung is taken off, and the event is told on
that rung again; 「再試行」 on the task's report does so at once. A lost turn
about no task is on the アプリ内通知
(`orchestrator:step:router_turn_unseen:…`, `…router_turn_lost:…`), its
「再試行」 alike.
The main leader's turns are watched the same whatever the mode is: off,
DevHub starts nothing of its own accord, and still notices that what it sent
was never taken. A pinned task's turn, and one that carries the person's
words or answer, are tried again and reported off as on. Any other sent
before the turn-off is not told again while off (`FailureShown.held`): in
place of the time of a next try, the task's mark (`オンで再試行`), its line
and a report on it that was open say that it is told again on the turn-on,
whatever the task's state.

### One event at a time

**A task has at most one event in flight**, at whatever rung (a
second failure is not told while another event is handled). The
task's other events wait in its queue, standing on the ledger, said to
no one.

- **The order**: leader-first events before member-first ones (a member
  cannot settle a CI failure while the task has no member, or while its
  step is wrong), then the oldest first (the row's `at`); `no_progress`
  last, only when nothing else waits.
- **Taken up level-triggered.** When the event in flight resolves, the
  next is read again (fresh) before it is notified: one whose condition
  is gone meanwhile is dropped, never said.
- **Reach first.** An event in flight for the member while the task has
  no member goes back to the queue's head, its rung kept, and
  `start_member` (or `start_failed`) is taken.
- **One-offs wait their turn.** A `comment` or `mention` arriving while
  an event is in flight waits in the queue too, later ones about the
  same card folded into it (「新しいコメント 3 件」); it is said when the
  task is free, and is done once said.
- **A gate** (a recorded wait) still only stops `no_progress`.

### Escalations and running members

**The member's live requests** are shown at once (`raiseByDevhub`) and take the
task's slot ("What stands on a task: one, the strongest", rank 2). A prompt not
raised yet holds a draft back (`ShownEscalations.#promptUnraised`), so the
prompt is shown first.

**The invariant stays**: an agent's escalation
(`question`, `approval`, `done`) is withdrawn when its member
starts running — its premise changed. It no longer loops: DevHub
notifies nothing while a task is active or an escalation is open, so only
the master's words (or the leader's words it acts on) set the member
running. **What stands for a condition is not touched by a run**
(`standsForCondition`, no per-kind attribute): DevHub's live requests,
a `browser_handover`, a `credential_question`, a `suppress_event` are ruled by their condition
alone (principle 1) — a CLI's prompt the member settles by running is
read gone that same pass and closed for it, not for the run.

- **`ShownEscalations.watchOverridden`**, level, reads its member
  running (withdrawn, shown or held: `overrideOf`) and logs what the
  store held; the order itself is kept by the store on every write
  (`applyPrecedence`, "What stands on a task: one, the strongest").
- **`Escalations.withdrawToRaiser`** withdraws and tells the raiser.
- **Telling the raiser** stays: the member by its `instruction`
  (`withdrawn_moved`), the leader by the one-off `report_withdrawn` for a
  run the leader did not start, and at the person's re-check
  (`withdrawn_recheck`).
- **`ShownEscalations.promoteDrafts`** keeps a draft unshown while its raiser works, the
  task shows another escalation, or the task is active (`#memberBusy`,
  `#answerInFlight` as a fact, an `instruction` waiting): shown then, it
  would be withdrawn the moment those words ran. `#wordsDue` reads only
  an `instruction` waiting (nothing is notified while a draft is open);
  `ShownEscalations.#promptUnraised` stays (above): the request is shown before the draft.

### Re-checking at once

**Nothing withdraws an escalation by its age.** The person, coming back to
work, presses 「一括再確認」 in the board's status bar (or runs
`orchestrator recheck`; `Escalations.recheck`, the one mechanism):
every escalation shown that an agent raised in its own words — whatever
its kind, in screening too — is withdrawn into the past
(`RECHECK_NOTE`), and its raiser is told to look again
(`withdrawn_recheck`: the member by its task's `instruction`, the leader by
`report_withdrawn`) and to raise it again only if it still needs the
master: what it asks is most often settled outside DevHub while the person
was away, which DevHub cannot see. The plan review
(`timer.review_plan`) goes at once with it, whatever its half hour and
whether anything changed.

It leaves what stands for a condition (DevHub's live requests, a
`browser ask`, an agent's `--event`: read every pass, principle 1), a
draft (its raiser's), one the person is typing an answer to, and troubles (no
escalation).

**A question whose subject is over is withdrawn, and says so.** An `approval`
is about the pull request it was shown on (`Escalation.shownHeads`, open then).
Read merged or closed, by whoever did it, there is nothing left to approve:
the escalation is withdrawn with what was read as its note (「PR acme/app#5
はマージ済みなので取り下げ」), and its raiser is told
(`Escalations.withdrawSettled`, `withdrawn_settled`). An approval asked once
the pull request is over is about what comes after, and stands. What a
`question` is about DevHub cannot read, so it stands until it is answered,
its member runs or the person re-checks.

Besides these and its member running, what withdraws an escalation is
read: its condition read false (principle 1: a CLI's prompt answered, a
`browser ask` over, an event no longer standing), its raiser's or the
leader's `escalation withdraw`, its task closed or dropped.

### Long turns: the audit

A turn that runs long never reaches quiescence, so no event judges it.
**One mechanism looks at it: the audit** (`#watchWaiting`,
`waitWatch.ts`): a member's turn in progress for `WAIT_CHECK_MS`, and each
interval after, has its transcript's tail judged by the `quick_text` profile —
work, or only waiting (on a background task, in a sleep or poll, on its own pull
request to merge). Only waiting, DevHub interrupts the turn (never its
background work) and tells the member to correct it (`illegal_wait`); waiting
the same way again, DevHub files a 困りごと for the leader and the master to check.
No escalation.

- **Silence has no mechanism of its own.** A turn that is silent is one thing the audit
  sees; words DevHub wrote that never get taken are DevHub's delivery
  failing, below.
- **The interrupt failing is a DevHub bug**: a trouble beside the task
  (not blocking: the member goes on). So is DevHub's words not taken, and a
  check of the turn that could not be made.

### 困りごと

A **困りごと** (`trouble`) says an
agent is stuck: something does not work, it was refused, or a rule does
not fit what is really happening (e.g. CI takes very long and its wait
was judged wrong). It is **not an
escalation**:
its own store (`TasksFile.troubles`), its own numbers (`trouble N`,
`devhub:trouble/N`), no draft. One stands on a task
at a time, and alone ("What stands on a task: one, the strongest").

**The leader checks an agent's report first** (so that not
everything climbs to the master). An agent's `trouble new` stands at once
(a blocking one holds its task), but the master's desktop notification
waits for the leader's check — the same check, record (`model/screening.ts`)
and verdicts as an escalation's: DevHub gives the leader a turn
(`trouble_screening`, `model/injectedTexts.ts`), which either settles it — a misunderstanding or
misuse (the CLI, a notice misread, a rule mistaken), or something the
leader decides — with `trouble screen N answer --text W --reason R` (closed,
`resolved`, R kept on it; the task it is about is given W as the leader's
words), or raises it with `trouble screen N release --reason R` (what the
leader checked). The check is the leader's alone, as an escalation's is: a
member adds to its report (`trouble edit`) or takes it off its task (`trouble
separate`). What differs is what waits: an escalation stands before
nobody until it is released, a trouble stands at once, and no longer than
`TROUBLE_SCREENING_MS` without the master, for the leader works through the
very thing it may be about: with no leader turn to ask it is released at
once, and a check not done in time releases it. DevHub's own reports, the
ladder's among them, are not checked: they climbed already.
`trouble screen N answer …` refuses one of those while what it was raised for
still holds (its condition, the ladder's row, words still not taken), saying
what stands, how the report ends and what to do now
(`Troubles.#refuseWhileItHolds`): the next pass would raise it and alert the
master again. Once that is over, or for a report of something that happened
once, it is taken off as asked.
Requests to mute an event are escalations, so the screener checks them
first (`screenerPrompt`: a mute asked for a notice merely misread is
returned with the right next step).

It is shown as escalations are, **overlaid on a task**, and **in the
escalation's own format**:
one component draws both (`ReportCard`, `shell/agents/OrchestratorReport.tsx`),
in the graph's popover and on the task's page alike — the number, the
title, the line saying where it came from, the body (Markdown) — and
**laid out exactly as a 「完了」 or 「直してほしい」 escalation is**: the
popover is the same popover (its head names it beside the task, `%3 (trouble
1)` as `%1 (!1)`; its facts say what it is, 困りごと or エスカレーション,
when, and who raised it), and its buttons are **the quick replies over the
composer** at the popover's foot and under its card on the task's page,
where an escalation's options are, the same buttons; the composer's field
is the task's bar (below). The card holds no buttons and no edge of its
own. What marks a trouble is its words: the label 「困りごと」
(`data-kind="trouble"`), its own numbering, which buttons, and the task's node
**glowing red** (where an escalation's 回答待ち glows in the accent). The
CLI says it as it says an escalation: the board's and `status`'s line
under the task (`? trouble 1 「…」 asked 3m ago` as `? !1 「…」 asked 3m ago`),
and `task show`'s block (number and title, `origin:`, the body, then its
`actions:` as an escalation's `options:`). The board's 回答待ち and the Sidebar's count
it with the escalations, and it reaches the person by デスクトップ通知 like
an escalation.

**Two kinds of report, by whether it holds the work:**

| report                                                                                                                                                                                | where it is                                                                                         | what it does to the task                                                                                                                                                                                                                                                                                                                                                                                                                               |
| ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| **blocking** — the ladder's master rung (rule-raised), a member stopped by a failure ("Stopped members"), or an agent that cannot go on because of the trouble (`--blocking`)         | on the task with the problem                                                                        | **the task's error state**: nothing is notified about it, no rung moves ("Active and quiescent"); one DevHub raised for a condition (`Trouble.condition`: the event's row, the stop, the cleanup's hold, …) stands only while that reads true (principle 1): DevHub closes it (`over`) the pass it reads false, or when the task it is about closes; any other stands until the master handles it, never withdrawn by its member running or by a timer |
| **separate** — an agent that can go on (「devhubの不具合のせいで非効率であるということをメンバーが報告しながらも作業自体は続行できる」), the default; a task-less event's master rung | on a **separate task** made for it (「困りごと: …」, `Task.tracking`), naming the task it came from | none: the work goes on; its own task is 回答待ち                                                                                                                                                                                                                                                                                                                                                                                                       |

**Either kind waits on the master** (only the master can
handle a report, so its task is 回答待ち, not 待機): one fact,
`forMaster` (`model/forMaster.ts`) — an open report on the task, and then
nothing else ("What stands on a task: one, the strongest") —
is what the task's state reads (`taskStateOf`'s `answer`: the board's
grouping, the status bar's count, the Sidebar's 回答待ち count, `task
plan`) and what the judgment's `escalated` reads. A blocking report makes
the task it holds 回答待ち; a separate one, its own task; moved
(`trouble separate`), the task it left is no longer 回答待ち for it.

**Raising one is cheap** — cheaper than an escalation:

```sh
devhub --tell trouble new --title "<what DevHub did wrong, in a line>" --body - (--task T | --no-task) [--blocking]
devhub --tell trouble edit N (--title "…"|--body -)...
devhub --tell trouble separate N [--reason …]
devhub --tell trouble list [--task T]     # the open reports, one line each, in `escalation list`'s columns
devhub --tell trouble show N              # one open report, all of it
```

**Two nouns, one way of writing them.** An escalation (`!N`) is a question
about a task that only the master can decide; a trouble (`trouble N`) says
DevHub itself is wrong or lacks something. Every noun of the CLI that has
records is written `<noun> <verb>`: `new` makes one, `list` shows the open
ones, `show <id>` reads one, `edit <id>` revises one. So `trouble new`,
`trouble list`, `trouble show` stand beside `escalation new`, `escalation list`,
`escalation show` and `task new`, `task list`, `task show`. A bare
`trouble "<title>"` is refused with what to write (an agent asked
`escalation list` for the troubles because `trouble` had no `list`). Each
list's help and its empty answer name the other list; DevHub does not
guess which one was meant.

- **Any agent may**, member or leader, at any point in its turn; the verb
  returns with the report's number (after the duplicate check below), and **the agent goes on**: no
  draft, nothing waits for it to stop, no release check. Its words and
  its task are given, never filled from the caller's context: `--body`,
  and `--task T` (the task it came from; with `--blocking`, the task it
  holds) or `--no-task` (a separate report from no task names none, as
  DevHub's own task-less reports do). A
  report from a task already closed is raised as a separate one, said so;
  never refused. The contact is the agent that raised it.
- **Separate by default.** `--blocking` is for a trouble that stops the work
  ("I cannot go on because DevHub …"); its raiser then ends its turn, and
  the task is in its error state. An escalation shown on that task goes
  back to its draft and comes back once the report is handled ("What
  stands on a task: one, the strongest").
- Not for what the master must decide (that is an escalation), nor for
  a fault of the work (that is the work).

**One report per defect** (「同じ種類の不具合通知が
いっぱい来る」 — 「quick_textでフィルタリングして既に同じ不具合として起票されていそう
だったら断ろう（それがエラーになったら問答無用で出す）」). Every leader fork
that stumbles on the same thing raises it again, so before an agent's
`trouble new` is filed (`Troubles.raiseTrouble`, the only place
an agent's report is made), one `quick_text` step reads it beside the
reports open now (`model/troubleSame.ts`):

- **The question** (`trouble_same`, `[orchestrator.texts]`): the new
  report's title and body (cut to `SAME_REPORT_CHARS`) and the open
  reports — any origin, under review or with the master, the newest
  `SAME_CANDIDATES` — each its number, title and the start of its body
  (`SAME_BODY_CHARS`), any secret replaced (`scrubSecrets`). It asks
  whether the new one is the same defect as one of them (the same cause,
  or settled by the same fix), no tools, the reports data; the answer is
  that report's number or `NONE`, and a doubt is `NONE`.
- **The same: not filed.** The answer to `trouble new` (an answer, not a
  refusal: it does not end with the line that says to raise a 困りごと)
  names the open report and the way to add to it — `trouble show N`,
  then `trouble edit N --body -` ("Revising one"; the body is replaced,
  so the old words go in too). A `--blocking` one matched holds no task.
  Logged (`[trouble] not raised … the same defect as trouble N`).
- **No verdict: filed all the same** (「問答無用で出す」): no usable
  `quick_text` profile, the step failing, no answer within
  `QUICK_STEP_LONGEST_MS` (the step's own bound and a little more, so a start
  that hangs never holds the raiser), or an answer neither `NONE` nor exactly one
  open report's number. Never swallowed: DevHub raises a separate report
  of its own (`sameCheckReport`, 「困りごとの重複を確かめられない（…）」:
  which report went unchecked and why), **one per cause** (its key,
  `trouble_same <cause>`); while it is open a check failing the same way
  is logged only. Like every report DevHub raises it is read first
  (`trouble_reading`), and it never passes this check itself.
- **Nothing open, or no step wired: filed at once**, nothing asked.
- **One check at a time**: reports raised together are each checked
  against the ones filed before them, so a burst of the same report
  files one.

**Revising one** (`trouble edit N …`):
**anyone** — the raising member, any leader turn (a fork included), the
person at the CLI — may replace an open report's title or body, any
report, DevHub's own included; no approval, no ownership check. It stays
standing as it was: the same number, the same place in its task's order,
blocking or not as before. The master sees the revised words; the words
it had are kept on it (`Trouble.revisions`: who, when, and the title
and body before; the last 20), so the raiser's are never lost silently,
and the board's card says 「改訂 <who> <when>」 under its title, `task
show` and the board's lines a `revised: by …` line. A separate report's
own task, named after it (「困りごと: …」), is renamed with it,
unless someone renamed the task since. A revision that changes nothing
is refused. A handled report is not revised.

**Handling one: two buttons** (`TROUBLE_BUTTONS`, `troubleButtons` in
`model/troubles.ts`, for the board and `task show` alike). Like an
escalation's special buttons ("The kinds") each is done by rule in main;
nothing goes on to a leader turn, no profile run. The report of a cause that
tasks share (`shared_cause`) is the exception: neither button closes it, and
its second is 「知らせを止める」 ("One cause, one report").

| button     | what DevHub does                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                          |
| ---------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 「再試行」 | the report closes, and **what failed is done again**, so the task goes on: a held cleanup's (`cleanup_leftovers`) runs the cleanup again now, discarding nothing; an event nobody resolved is read again (fresh, at quiescence, like every rung) and, still holding, its ladder **starts again from the first responder**, as a new event; gone, nothing (the ladder's own re-observation, the rungs cleared). A stopped member is got going again on its session (`member_stopped <agent>`, "Stopped members"; until it goes it still stands stopped, and nothing is sent to it). A task that stands still (`task_stalled`) has what stands still tried again now: the act that keeps failing ("A step that failed is tried again"; a leader turn the mode holds: once on), or its next step. An agent's report, or one of DevHub's on a failure with nothing to run again (words never taken, a turn it could not interrupt): the task's agent is asked, in the master's words to it, to try again from where it stopped and report again if it still fails (`Troubles.#askToTryAgain`) |
| 「閉じる」 | **the report as if it had never been raised** (「エスカレそのものが「出てなかった」ことにするのが「閉じる」です」), in one click: nothing more is done by rule, nobody is told (its raiser neither: what was never raised is not withdrawn), and nothing it did stays in what drives the work (principle 1): what holds still is read at once as ever. A blocking report stops holding its task, which is judged again as usual: drafts it held come back, nags and raises resume. A rule-raised report's event, still standing, starts its ladder again from its first responder, as 「再試行」 starts it (its rungs cleared; nothing kept on the ledger for the master): the usual flow nudges it again, and, nobody settling it again, it climbs to the master again. A stop that still reads, a cleanup still held at work left in its worktrees, or a failure of DevHub's that still holds, is reported again under a new number at once. A separate report's own task closes as it does once its report is handled                                                                  |

**A condition is one thing, whatever stands for it** (`model/condition.ts`): a
subject, a kind of one closed list, and the marks that tell one from another of
its kind. A row of the ledger, an escalation and a trouble each stand for one.
How a kind is read, and what raises it as soon as it is read, are one row of one
table (`KindReading`, `main/orchestrator/conditions.ts`), written by the part
that has its source. A kind that says that something happened (words that could
not be checked) is read by nothing again: it stands until someone handles it.

**A report DevHub raised is over with its cause.** One rule for every
one that stands for a condition, whoever's rule raised it
(`Conditions.reads`, read each pass, and again just
before the person is alerted): the cause gone, the report closes by itself
(`over`), with nothing to press. An event's cause is its row on the ledger.
Three are read off more than a row:

- `no_progress` (「前のターンから何も動いていない」): untrue while its member
  runs, though the row stays for the ladder; the member working again, the
  report is over and the card reads 処理中. That turn moving nothing either,
  the event is told again from its first responder.
- `screening`: off the escalation, which has no row while it is held as a
  draft under the very report.
- words never taken, a turn not interrupted, waiting again as told not to,
  a leader's session waiting: off the agent.

**What became of a report is in its task's history**: a line on the task's
page and in `task show`, one per report that ended — by a button, by the
leader (with the reason), or by itself (`TaskWire.pastTroubles`,
`TROUBLE_ENDED`).

No other button is a report's own: not telling an event is what
`suppress_event` asks the master for, a report is moved to a task of its own
by `trouble separate N`, which anyone may run (below), and a stopped member is
started afresh by closing it, or asking the leader in the task's bar
("Stopped members").

**A reading before the person is told**. Every
report DevHub raises by itself — `origin: "devhub"` (a task that stands
still or an act for it that keeps failing, a member stopped, words never
taken, an interrupt that failed, a repeated wait, a leader waiting on its
background work, a cleanup held, an event whose ladder ran out: `ranOut`)
— goes through one place (`Troubles.raiseByDevhub`), and there it is read
once by a `quick_text` step before the person's alert (`Troubles.#readThenAlert`,
`model/troubleReading.ts`). An agent's own `trouble new` is not read (its
alert waits on the leader's check), nor are DevHub's own failures on the
アプリ内通知 (level conditions, said again each pass).

- **The report stands at once**: its task, its key, blocking or not, what
  it holds — as before. Only the person's alert (the デスクトップ通知,
  `troubleRaised`) waits for the reading.
- **The question** (`trouble_reading`, `[orchestrator.texts]`) is the
  report's title and body, with the failure it is on whole
  (`troubleText`), cut to `READING_REPORT_CHARS`, with any secret
  its words carry replaced (`scrubSecrets`); it asks why it went wrong, in
  at most three sentences, for the person, no tools, the report data.
- **The answer is added as the step's reading, never as fact**: under 「なぜ
  うまくいかなかったか（短い問いの見立て）」, marked 「DevHub の短い問いがこの報告
  だけを読んで書いた推測です。確かめた事実ではありません。」, quoted, cut to
  `READING_REPLY_CHARS`. Then the alert goes.
- **A reading that does not work leaves the report as raised**: no usable
  `quick_text` profile, an empty answer, a step that failed, or none within
  `QUICK_STEP_LONGEST_MS` (from the raise, a little past the step's own bound:
  the alert never waits longer, even on a session's start that hangs) —
  each is logged (`[trouble] trouble N: …`) and the alert goes with the
  report unchanged. An answer after that is not added (logged). A report
  handled before its reading settles is not alerted (logged). **A
  reading's failure is the log's alone**: it raises nothing, so it can
  never start another report nor another reading.
- **One reading at a time** (each is a session, and one failing provider
  stops many members at once): the others wait their turn, each still
  alerted by its own bound; one whose alert went, or that was handled,
  while it waited is not read. A reading that outlives its bound frees the next.
- A restart while a reading runs loses only the alert: the report stands on
  the board.

**The master's words about a report go where the trouble happened, by the
task's own bar**. A report has no field for words of
its own: the master writes in the bar at the foot of the task's popover or
page — the task's ordinary instruction (`instruct`), to whoever receives
the master's words for that task (`#wordsRecipient`, "The master's words
go to whoever owns the task": its member when one is bound, else the
leader), delivered at once and interrupting, as ever ("The master's words
are not events"), and carried as the master's (`person-words`, to the
member as to the leader). A separate report's own task has no member, so words
there go to the leader; words for the member of the task a separate
report came from go by that task's bar. They do not handle the report:
an agent's blocking report holds the task until a button handles it, while
the member runs on the master's words. Why there is no channel to the leader:
what the member cannot settle climbs to the leader anyway (an escalation,
the ladder), and what failed on a passing slip of the member's goes back
to the member.

**Moving** (`trouble separate N [--reason …]`): **anyone** may move a
blocking report to a separate task — the raising agent ("I found a way
around it"), any leader turn, the person at the CLI; no ownership check
— moving is never automatic. A separate report is never moved onto a
task, and neither a stop's report (the stop is its task's) nor one of a
cause several tasks share is ever moved.

**A task that closes or is dropped** takes the reports DevHub raised about
it with it (`over`): they are about that task alone, and nothing is left to
settle. An agent's report says something is wrong whatever becomes of the
task, so it moves to a task of its own (`TaskStore`'s `#troublesKept`, in the
same write), and that task closes only when the report is handled.

### What an agent may ask early: `suppress_event`

A member or the leader that knows an event is wrong (a CI failing for a
cause outside the work) need not wait for the ladder: it raises
`suppress_event` for that event ("Muting an event: `suppress_event`").
Its 「通知を止めてよい」 records the mute; while it is open the task waits on the master like any
escalation's. It may name any event of its task.

## Notices to the leader

The leader's notices are the leader's rung of the ladder ("Who is told first:
one table", "The ladder: member → leader → master"): a fact whose first
responder is the leader is told it once, as `[task.notice] %T … — [<kind>] …`,
and one still standing when the task is quiescent again climbs to a rule-raised
trouble. The leader's own turns that are not events stay as they were: the
screening of a member's escalation (`screen`), a member's CLI question
(`question`, before the task's other events), the audit of a long turn ("Long
turns: the audit"). A member's event its member did not react to reaches the
leader as `member_ignored`, the leader's rung of it. A screening or question
turn that ends without its verdict climbs to the master as a trouble.

## Rule cards

What DevHub tells an agent about the escalation kinds, the screening
verdicts, the decoys and the CLI's verbs is written once, as structured
cards (`model/ruleCards.ts`; the verbs', `model/verbCards.ts`): the charter,
the skills, `--help`, the CLI's
refusals, the injected texts' defaults and this document's tables of them
("The kinds", the verdicts, "Named wrong turns", "Roles") are renderings
of the cards. `ruleCards.test.ts` holds them together: every verb the
charter or a skill names is a verb of the CLI, every verb of the CLI has a
card naming whose texts tell of it and its entry in `--help`, and each
table here is the cards' rendering.

## Named wrong turns

**A general rule for every choice DevHub offers an agent** — a CLI verb, a
screening verdict, an escalation's kinds, the charter's instructions.
When an agent is likely to make a wrong move for a reason, offering only
the right choices does not stop it: it squeezes the wrong intent into A or
B, and a rule cannot see that, because rules cannot read meaning. So the
tempting wrong move is **offered explicitly, by name**, as its own choice
(a _decoy_), and choosing it is answered with guidance that corrects the
misunderstanding behind it. Nothing is carried out. The agent's own
interpretation does the work no rule can: it recognises its intent in the
decoy, and the answer meets that intent.

- **A decoy is a named choice, never a trap**: it is listed with the others
  (in `--help`, the charter, the verdict table), its answer is a refusal
  with the right move in it, logged (`decoy <name>`), and repeated choices
  of the same decoy by the same role are counted on the board's internals
  view, as a sign the instructions need work.
- **One place**: decoys are named templates (cards in `model/ruleCards.ts`), each with
  its trigger (a verb or flag) and its answer text, overridable like the
  injected texts (`[orchestrator.texts]`).

The decoys:

<!-- prettier-ignore-start -->

| decoy | who is tempted, and why | its answer |
| --- | --- | --- |
| `escalation screen N release --incomplete` (`screen_incomplete`) | the leader feels it lacks information and wants the person to judge | the screener already sent back what cannot be judged from itself: answer it from what is at hand (the report, the Issue and pull requests, the leader's memory), or release it with why when it is not the leader's to answer; never as incomplete |
| `task done T --follow-up TEXT` (`done_follow_up`) | the member wants to hand on the rest | done means nothing is left: continue the work, or ask the master (`escalation new`); a separate piece of work is the leader's to plan |
| `agent wait-background` (`wait_background`) | waiting looks like progress | do not wait: work on in the foreground, or raise an escalation saying what you are waiting for; DevHub tells you when something changes |
| `task link T <an Issue>` (`second_issue`) | the work seems to span two Issues, or the task seems to need its Issue after it was made | a task has exactly the Issue it was made with: make a task for the other Issue (`task new --issue`) and order the two in the plan |
| `escalation new --to-master` (`to_master`) | the member thinks only the person can help | every escalation is read by the screener, which raises what is the person's to the person; just raise it |

<!-- prettier-ignore-end -->

## What DevHub observes

### News for the member

The member's news items are the member's rung of the ladder ("Who is told first:
one table"): a fact whose first responder is the member is told it once, when
the task is quiescent, one event at a time ("One event at a time"). A guarded
move is `workflow_unmatched`, the leader's. What the observers record, before
anything is told:

- **Marks.** A row is recorded once per mark: per failing head
  (`ci_failing <pr>@<sha>`), per thread count, per comment count past the
  one recorded, per conflict seen anew. A condition that clears and comes
  back is a new row. CI still running on a head records nothing.
  A `comment` or `mention` says where (and, for a comment, who), never the
  words: the member reads them with the CLI to answer anyway.
- **The member judges what it was asked.** A comment, a review's thread,
  a requested change or a failing check is never an order to change the
  code: the member checks whether it is right, acts on it, and where the
  design is better as it is, says why (「妥当かどうかを確認した上で対応して
  ください。設計上いまのままのほうがよいときは、理由を説明してください」). The
  other events say the same in their way: what is left after a merge, the
  step after an approval, are the member's to decide within what it was
  given.
  `review_comments` counts only threads awaiting an answer: unresolved,
  their last comment not the viewer's. A review's verdict on an open pull
  request is its own event, once each time GitHub's decision turns to it:
  `review_approved` (次の工程は自分で判断して進める; a merge that is the
  master's is asked for by an escalation) and `changes_requested` (各指摘が
  妥当かを確認した上で対応し、返信する; keeping the design as it is, with
  the reason said, is an answer too).
- **Unread is not false.** A card not read (a launch's first pass, a read
  that failed) reads no checks, threads or review — not "passing", "0"
  or "none": its rows stand as they are, neither added nor dropped, and
  `no_progress` is not judged either (its fingerprint is unknown). A
  card not read is read on demand as the loop sweeps the tasks; one
  whose read keeps failing is a report on its tasks ("One cause, one
  report").
- **Re-read before telling.** Every tell, and every rung climbed, first
  reads the task's cards afresh (`CardRereads.freshBefore`): a fact read false then
  is dropped, not told; a read that fails tells nothing.
- **Comments.** A card's comments as first read are a baseline: only a
  comment after it is news. A comment DevHub wrote (`[devhub] …`) moves
  the baseline and is said to nobody. **A comment by the viewer** (its
  author is `viewer.login`) moves the baseline too and is said to nobody:
  said, it set the member running, which withdrew the escalation shown and
  had the member raise it again. It is never carried as the master's
  words either: GitHub tells the person and an agent posting with their
  token apart by nothing, so an agent's own `gh` comment would come back
  to it as the master's (a loop). The master speaks to a member through
  DevHub (the board, direct talk, an answer).
- **Recorded in every mode.** Off, and a terminal bound, stop only the
  telling, never the observing: the turn-on finds the rows standing, and
  what cleared meanwhile is gone.
- **One message.** A delivery carries the one event in flight, with
  what folded into it ("新しいコメント 3 件"). Details (a CI log, a
  comment's text) are fetched by the member with its own tools (`gh`).
- **`status`** gives any subject's whole state in one call ("`status`").

### The sources: what DevHub reads

- **The board** (`orchestratorService.ts` runs each pass over its parts): the
  answers (`answers.ts`), the person's direct words (`directTalk.ts`); the plan
  (`taskPlan.ts`, `gates.ts`, `model/plan.ts`: gates met off what the poll
  reads, a time or a command, the run queue, its states, one timer for its next
  moment); and the loop's facts (`taskStates.ts`), read off every projection
  and every GitHub poll.
- **GitHub** (`githubItems.ts`): read — never written — one request per
  tick. The population is asked of GitHub directly: one search,
  `is:open assignee:@me archived:false` (100 a page; one page, as a rule),
  giving each open Issue and pull request assigned to the viewer with its
  state, assignees, for an Issue the pull requests that close it, and the
  Projects it is on (`projectItems`, with `pageInfo{ hasNextPage }`, so a
  list cut short is known) with its lane (Status: the option's
  name and id) on each; an item
  is in the population when one of those is a registered Project.
  A search gives 1,000 items at the most, whatever its pages, and counts
  them all (`issueCount`). Where it counts more than it gave, nothing is
  taken for gone because the answer does not have it: an item known before
  stands as last read, until REST's watch of it (the item's own state, not
  its card's) sees it move; the
  GitHub card and `orchestrator status` say how many the search did not
  give (one linked to a task is read by its URL). An answer without the
  search at all is a failed poll, not one that found nothing.
  **Projects only add the population**: with none registered nothing is
  searched, the population is empty and known once the first pass is in,
  and a pass is its extras alone (the linked items and their pull
  requests' details, one request) at the same interval and with the same
  fairness. DevHub works without a Project, and says "no Project
  registered" where it matters (the GitHub card's 「自分に割り当て」;
  `task workflow enter`, a workflow being a Project's), never as an
  escalation. No Project is read in full, so a Project of thousands of cards (Done, closed)
  costs nothing more than a small one. The first page of a **pass** also
  carries the extras: the review decision, unresolved conversations and
  checks of the open pull requests the last pass named (`nodes`, at most
  50), the items the open tasks link that the search did not give
  (`resource(url:)`, 20 a batch, up to 5 batches a pass while at least half
  the rate limit is left, else one — so a task's merged pull request or closed
  Issue is seen), and a look at each registered Project (its title, or
  that GitHub has none). **Every capped list is read fairly** (`fairPick`):
  the ones never read first, then the least recently read, ties at random —
  the linked items and the pull requests' details alike — and what was read stays known until it is read again, so nothing
  is starved by the cap. Only when a pass found what its extras never read
  yet (at launch: the pull requests just named) does one request of
  extras alone follow it. A card not read records no news and leaves the
  task's workflow state unread (「カード未読」).
- **Read on demand, as the loop sweeps.** GitHub is read transparently:
  conceptually DevHub reads it every time, and the passes and what they
  keep only make that rarer. So a linked item the passes have not read —
  never (linked since the last pass, past the cap, or answered as
  nothing), or read once and not again for `UNREAD_PASSES` passes —
  is due a read now (`GitHubItemSource.due`). So is a pull request a task
  links whose details (review, threads, checks, base, head branch,
  author) are not cached, searched or not, open or merged. Details are
  read in one shape by every reader (a pass, a read on demand), whether
  workflows are configured or not, so details read never lack a fact a
  workflow names; review threads past the first page (more than 100) make
  them not whole — a miss, and the read on demand pages through to the
  last (a pass reading one page again leaves them a miss again, read
  through again: correct over cheap for so rare a pull request). The passes
  read the details of open pull requests only, but a task's pull request
  keeps its details whatever its state, let go only once no task links it,
  and a reading of the item newer than its details that says another
  state (closed, reopened) never has the old details laid over it — they
  are a miss, read again. Every fact a reader uses is read through this
  way, so "not read" means only that a read is in flight (or failed: said,
  below), never that nobody went to read it. Each time the loop sweeps
  the tasks it reads the due ones on demand, asynchronously, through the
  operations' own path (`readCards` → `readNow`, one request a card),
  and a card read projects the tasks again. Bounded: a card is read on
  demand at most once a pass, `MAX_LINKED_ITEMS` a pass in all,
  never two at once for one card (in flight is not due), and none while
  the pass's own request asks it or the request of extras that follows a
  pass is due. While the rate limit is low none is read: the reason (what
  is left, its reset) is logged, and the cards are read after the reset.
  Being unread is never by itself a failure. A read that was tried and failed —
  GitHub's error, no such card, a timeout; not the rate limit — is said until
  the card is read (on demand or by a pass) or linked no more: on the tasks it
  stops ("One cause, one report"), or, no task having it, on the アプリ内通知
  ("DevHub's own failures"). **A pass is about one request** — a few points of
  GitHub's 5,000 an hour, at the interval's pace — and further search pages
  (rare) follow at once, one request at a time. That is what the population and the cards' facts
  are read off (`items`); news is recorded from it ("News for the member"). A complete pass waits the
  interval, which starts at `[orchestrator.github] interval` and only backs
  off (slower as the rate limit runs down — mid-pass too, the pages then go
  at the interval's pace —, paused until it resets when low, doubling after
  a failure). While paused it does not poll at all. It is never silently
  unread: until the population is known, the GitHub card
  (「読み込み中」) and `orchestrator status` ("the population is not known yet:
  …") say what is being read (the search and its page), and the last error
  (「最後のエラー」, `last error (since …)`) says where it came from (a Project,
  「検索」, a linked item, 「プルリクエストの詳細」, or `GitHub` for the
  whole request) in GitHub's words. A Project GitHub answers as nothing
  without a word (an owner it does not know, a Project the token cannot
  see) is said as such,
  and a missing `read:project` scope (`projectItems` needs it) says to run
  `gh auth refresh -s read:project`. 「最後の取得」 is when the last request
  was sent and how it went (ok, failed, in flight); 「次回の取得」 when the next is to
  be sent — never before the last ("right after this one" while
  one is out). 「自分に割り当て」 is the count once known, else why not: not
  polled, events paused, see 「最後のエラー」, or reading. Nothing is kept on
  disk: it reads state, not diffs, so a restart reads afresh.
  With REST's change detection (next section) a pass at the interval is
  skipped while REST says nothing moved since the last pass began, and read
  regardless after `PASS_FLOOR_MS`; an item REST saw move is
  read again at once (`refresh`), and a moved population wakes a pass
  (`MIN_PASS_GAP_MS`, after the last request at the soonest). 「最後の取得」 is the
  last GraphQL request, so it can be minutes old while REST is
  watching.
- **The Workspaces' pull requests** (the Sidebar's repository rounds): an
  agent's facts carry its Workspace's pull request — state, review decision,
  unresolved conversations, checks — as the row's tooltip has it.
- **Timers** (`timers.ts`), **the usage readout**,
  `orchestrator emit`.

### What DevHub reads from GitHub

**REST first; GraphQL only for what REST cannot say.** A REST GET answered
`304 Not Modified` to `If-None-Match` (the ETag) or `If-Modified-Since` costs
nothing of the primary rate limit (checked against api.github.com: two 304s
left `x-ratelimit-used` where the 200 before them had put it); GraphQL has no
conditional request, so every GraphQL read is paid for whether or not anything
moved. DevHub therefore asks "has it moved?" of REST, often, and asks GraphQL
only for what moved and only for what REST does not have. The Events API is
not used: GitHub says it is not real-time (30 s to 6 h late).

**The client** (`main/shell/githubRest.ts`, one instance shared by the
Workspace watcher and the orchestrator, so one budget): per URL, in memory,
the ETag, Last-Modified, body, the next page's link (a 304 need not carry
`Link`) and `X-Poll-Interval` (the URL is not asked again before it; the
kept answer stands). Pages (`rel="next"`) are each conditional, and read for
as long as the reader wants the one after (`more`): no list is cut at a number
of them, so these limits are the one bound. At most 4
requests in flight and 300 sent a minute (304s counted: GitHub's secondary
limits count requests). `retry-after` is waited out; an exhausted primary
limit waits for `x-ratelimit-reset`; a secondary limit said without either
waits a minute, doubling to 15 minutes while it recurs, and success forgets
it; while waiting, a request is refused at once with when it may go, never
sent. Writes (`write`) go through the same limits, one at a time and a
second apart (GitHub: "at least 1 second between mutative requests"),
never retried by the client and never touching what is kept for the reads.
Every answer's `x-ratelimit-*` headers, and every request's outcome, feed
the GitHub card (`githubHttp.ts`, `gitHubBudgets`; see "The GitHub card"
below). Not persisted:
nothing derived from GitHub is kept on disk, so a restart reads afresh, and
persisted ETags would only turn a handful of `core` 200s into 304s once.

**How an item stands is kept once**, by its URL
(`main/shell/githubItemKeeper.ts`): its title and state, a pull request's
reviews, conversations and CI, an Issue's Projects. Whoever reads an item
says there what it learned and when it asked, part by part, and the answer
asked last stands: one asked earlier that arrives later replaces nothing,
and a merged pull request stays merged. Whoever shows an item reads it from
there and is told when somebody else learned something new of it, so no two
places say different things of one pull request. The keeper asks GitHub
nothing itself. The Orchestrator's source lays what others learned over its
own reading, each part only where it was asked later
(`orchestrator/itemAhead.ts`); which items there are, and what is asked
again, follow its own readings alone, so news from elsewhere sends no
request. An Issue known closed ahead of that reading
(`KnownItem.stateAhead`) says nothing yet of the pull requests under it:
they were read before it closed. Every GraphQL request goes through one place
(`postGraphQl`, `main/shell/githubGraphQl.ts`), which refuses it unsent while GitHub's
limit holds, whoever asks.

**The Workspaces' branches** (`main/shell/branchReadings.ts`) keep which pull
request and Issue each is about, and each have an age of their own. Whoever needs one says how old its answer may be, and
every branch older than that is read, all of them together, the one longest
without first; how many requests that takes is GitHub's limits' business and
no branch is ever left out of a round:

- a round (`repositoryPollMs`): each is looked at with REST's free
  conditional requests, and what only GraphQL says is trusted for
  `GRAPHQL_FLOOR_MS` while nothing moved;
- somebody looks at the row (the pointer rests on it, the Workspace is
  selected, an Agent of it is opened on the phone), or acts on what it says
  (a smart button, closing a worktree, `workspace show`): what is older than
  10 s is read first, waited for 2 s at most (then the last known goes, with
  its age where one is said). What is cached may be old where it lets
  something pass, and not where it leads to a refusal, a question or a
  reminder: whether a worktree holds changes is waited for;
- a refresh somebody asks for: nothing is trusted.

A failed look leaves the last answer standing, with the reason beside it. A
row nothing is known of yet says 「#12 を読み込み中」, or, while GitHub's
limit holds it back, from when it is read; the limit is never drawn as an
error. What keeps rows behind and no row says is a notice, one for GitHub
and one for a folder whose `HEAD` cannot be watched, each with its own
reason and what helps (`troubled`, `main/shell/repositoryStatus.ts`). A
watch that ends begins again by itself (`main/runtime/followedFolder.ts`);
the notice stands only while it cannot.

**Every read, and where it is asked:**

| reader (file)                                                                     | what                                                                                                                                                            | how often                                                                                                                                                                      | REST (conditional)                                                                                            | GraphQL, and why                                                                                                                                                                                                                                                                                                                            |
| --------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | ------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Workspace rows, `readBranchStatuses` (`shell/github.ts`, `branchReadings.ts`)     | a branch's pull request (number, title, state, draft, merged)                                                                                                   | every `repositoryPollMs` (1 min), every branch a Workspace is on; one somebody looks at or acts on, then, if it is older than 10 s                                             | `GET /repos/{o}/{r}/pulls?head={owner}:{branch}&state=all&sort=updated`                                       | —                                                                                                                                                                                                                                                                                                                                           |
| same                                                                              | the Issue the branch names (title, state, URL)                                                                                                                  | same                                                                                                                                                                           | `GET /repos/{o}/{r}/issues/{n}`                                                                               | —                                                                                                                                                                                                                                                                                                                                           |
| same                                                                              | the pull request's review decision, unresolved conversations, CI verdict and counts                                                                             | when REST saw the pull request, its head's check runs (`GET …/commits/{sha}/check-runs`) or combined status (`GET …/commits/{sha}/status`) move, else every `GRAPHQL_FLOOR_MS` | the change detectors                                                                                          | `reviewDecision` (required reviewers, CODEOWNERS), `reviewThreads.isResolved` (REST has no resolution), `statusCheckRollup` (GitHub's verdict, branch protection's `EXPECTED` included; never recomputed from REST, one fact in one place)                                                                                                  |
| same                                                                              | the Issue's Projects lanes                                                                                                                                      | when the Issue's REST answer moved, else every 5 min                                                                                                                           | —                                                                                                             | an Issue's Project items (not in REST, below). The branches due are asked for together, ten a request, as the pull requests are                                                                                                                                                                                                             |
| assignment, `readPullRequestHead` (`shell/github.ts`, `issueAssignments.ts`)      | a pull request's head branch and repository, state                                                                                                              | once, on demand                                                                                                                                                                | `GET /repos/{o}/{r}/pulls/{n}`                                                                                | —                                                                                                                                                                                                                                                                                                                                           |
| assignment, `readIssueLinkedBranch`                                               | an Issue's linked branches (Development)                                                                                                                        | once, on demand                                                                                                                                                                | —                                                                                                             | `linkedBranches`: not in REST                                                                                                                                                                                                                                                                                                               |
| reference links, `readItemKinds` (`shell/github.ts`, `conversation/itemKinds.ts`) | whether a `#12` drawn on the Agents page is a pull request or an Issue                                                                                          | once per reference a document draws, kept for the document (a refusal or signed out: again after a minute)                                                                     | `GET /repos/{o}/{r}/issues/{n}` (`pull_request` in the answer)                                                | —                                                                                                                                                                                                                                                                                                                                           |
| orchestrator pass, `GitHubItemSource` (`orchestrator/githubItems.ts`)             | the population: open Issues and pull requests assigned to me, each with state, assignees, closing references, Development links, blocked-by, Projects and lanes | at the interval while REST is not quiet; else on a REST wake, or every 10 min                                                                                                  | — (detected by the watches below)                                                                             | one search carries all of it per item; REST would need several requests per item, and has no closing references (`closedByPullRequestsReferences` / `closingIssuesReferences`) and no Development connections with their subject (the REST timeline's `connected` events, as documented, do not name the other side; not checked live here) |
| same, extras                                                                      | the open pull requests' review decision, conversations, checks, head, diff size, base/head, author, first comment of each unresolved thread (workflows)         | with the pass                                                                                                                                                                  | —                                                                                                             | as for the Workspace rows; thread comments for the markers                                                                                                                                                                                                                                                                                  |
| same, linked items by URL; `readNow`; `refresh`                                   | the open tasks' items outside the search; a card an operation needs; an item REST saw move                                                                      | with the pass; on demand; when REST saw it move                                                                                                                                | —                                                                                                             | the same item fields as the search                                                                                                                                                                                                                                                                                                          |
| orchestrator watches, `GitHubFreshness` (`orchestrator/githubFreshness.ts`)       | which items are assigned to me                                                                                                                                  | every `FRESH_MS`, longer when its requests would pass 240 a minute                                                                                                             | `GET /issues?filter=assigned&state=open` (every page)                                                         | —                                                                                                                                                                                                                                                                                                                                           |
| same                                                                              | each registered Project's cards (moved: `updated_at`)                                                                                                           | same                                                                                                                                                                           | `GET /{orgs,users}/{owner}/projectsV2/{n}/items?q=is:open assignee:@me` (every page)                          | —                                                                                                                                                                                                                                                                                                                                           |
| same                                                                              | each tracked item (open: every round; closed or merged: every 6th)                                                                                              | same                                                                                                                                                                           | an Issue's `GET …/issues/{n}`; a pull request's `GET …/pulls/{n}` and, open, its head's check runs and status | —                                                                                                                                                                                                                                                                                                                                           |
| same                                                                              | notifications, as a wake-up (never marked read)                                                                                                                 | same, within `X-Poll-Interval`                                                                                                                                                 | `GET /notifications` (Last-Modified), back to the newest seen before                                          | —                                                                                                                                                                                                                                                                                                                                           |
| dependency sync, `writeBlockedBy`                                                 | the blocker's REST id, for the write                                                                                                                            | on a sync                                                                                                                                                                      | `GET /repos/{o}/{r}/issues/{n}`                                                                               | —                                                                                                                                                                                                                                                                                                                                           |
| workflow placement, `changeWorkflowPlacement`                                     | the Issue's state, assignees, its item and lane on the Project, the owner's kind                                                                                | on a move                                                                                                                                                                      | the Status field and its options: `GET /{orgs,users}/{owner}/projectsV2/{n}/fields`                           | the verification read: an Issue's Project items are not in REST (it lists a Project's items, not an Issue's), nor is the owner's kind without a 404                                                                                                                                                                                         |
| `readGitHubLogin`, extension updates and installs                                 | who I am; releases; contents                                                                                                                                    | on demand                                                                                                                                                                      | `gh api user`, `gh api repos/…` (already REST)                                                                | —                                                                                                                                                                                                                                                                                                                                           |

What a watch sees decides what is read: an item whose REST answer moved
is read again by URL (`refresh`: one GraphQL request for up to 20, its open
pull request's details included); a change in which items are assigned,
in a Project's cards, or a notification asking something of me (assigned,
review requested, mentioned) about an untracked item wakes a pass. A pass
is skipped while every watch was read without a failure in a round that
began after the last pass began and nothing woke one; any failure (no token,
a refusal, a limit, a Project REST does not know) is said in the GitHub
card's 「最後のポーリング（REST）」 (`last REST poll`), until a round reads all, and passes are read at the
interval as before. A token that may not read notifications loses only the
wake-up, said once in the log. A new item's first REST answer is its
baseline, so a change between its GraphQL read and that answer waits for
the floor. Not verified against live GitHub from DevHub's own sandbox: the
Projects items endpoint's `q` filter with `@me`, and that moving a card moves
its item's `updated_at`; if either does not hold, a lane move is seen at the
10-minute floor (a watch that errors falls back to the interval).

**Every write, and where it goes.** All of DevHub's writes to GitHub are
REST's: no GraphQL mutation is left. DevHub writes nothing else of
GitHub's — no comments, labels, Issue or pull request state, pull request
operations or reviews (the agents do those with their own `gh`, not
DevHub).

| writer (file)                                                      | what                                | REST                                                                                                                                                                                             |
| ------------------------------------------------------------------ | ----------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| dependency sync, `writeBlockedBy` (`orchestrator/githubWrites.ts`) | add a blocked-by                    | `POST /repos/{o}/{r}/issues/{n}/dependencies/blocked_by` `{issue_id}`                                                                                                                            |
| same                                                               | remove one                          | `DELETE /repos/{o}/{r}/issues/{n}/dependencies/blocked_by/{issue_id}`                                                                                                                            |
| workflow placement, `changeWorkflowPlacement`                      | put the Issue on the Project        | `POST /{orgs,users}/{owner}/projectsV2/{n}/items` `{type: "Issue", owner, repo, number}` (its answer's `id` is the item's)                                                                       |
| same                                                               | move its lane (Status), or clear it | `PATCH /{orgs,users}/{owner}/projectsV2/{n}/items/{item_id}` `{fields: [{id, value: option id or null}]}`                                                                                        |
| same                                                               | assign, unassign                    | `POST` / `DELETE /repos/{o}/{r}/issues/{n}/assignees` `{assignees: [logins]}`; GitHub silently leaves out whom it will not assign, so the answer's assignees are checked and a miss is a failure |

What stays GraphQL is reads only, each for the reason in the table above.
The item's id for the `PATCH` is GraphQL's `ProjectV2Item.fullDatabaseId`
from the verification read (REST's `item_id` is that database id: not
checked live from DevHub's sandbox); the field's id and the option's are
REST's own (`…/fields`), so the write never mixes the two APIs' ids.

**Two budgets** (GitHub's "Rate limits for the REST API" and "Rate limits
and query limits for the GraphQL API", read 2026-12): REST's primary limit
for a user's token is 5,000 requests an hour (`core`; 15,000 for an app of
a GitHub Enterprise Cloud organisation), GraphQL's 5,000 points an hour —
counted apart, so a read or write moved to REST spends nothing of
GraphQL's. The secondary limits are shared: at most 100 concurrent
requests across both, 900 points a minute for REST endpoints and 2,000
for GraphQL's (a REST GET is 1 point, a POST, PATCH, PUT or DELETE 5; a
GraphQL query 1, a mutation 5), 90 s of CPU time a minute (60 s of it
GraphQL), and 80 content-creating requests a minute, 500 an hour. A
REST 304 costs nothing of `core`.

**The GitHub card** shows REST and GraphQL apart: each one's last poll
(GraphQL's: the pass; REST's: `GitHubFreshness`'s round, with why it
failed), each one's last failed request (when, and GitHub's or the
network's words — every request of either API says how it ended, the
Workspace watcher's too, and one refused unsent while a limit is waited
out counts as a rate-limit failure), and each resource's reading
(remaining / limit, used, reset; REST's `core` and any other REST
resource, GraphQL's `graphql`). What a reading is worth is judged when the
card is shown (`model/githubBudget.ts`), from raw times main sends
(`readAt`, the failure's time, the reset): **none to claim** while the
API's last requests failed for a rate limit and none succeeded since, or
a limit is waited out (until when, and why): a `retry-after`, REST's
backoff, GraphQL's points used up; **stale** once its reset went by or a request failed after it was
read; the reading otherwise. All of it is a state of its own beside the
board (`GitHubStanding`, `model/githubHealth.ts`; `main/shell/githubStatus.ts` tells it): its times and
counts move with every request, and the board does not. The pages are told
it within a second of a request that ended, read or not, and when the
polling itself moved. `orchestrator status` says the same, in the same
words.

**What it costs.** GraphQL points by GitHub's formula (each connection asks
as many requests as its `first`/`last` times its parents'; their sum over
100, at least 1), for N tasks of one Issue and one open pull request each,
all assigned (one search page), with workflows (the thread comments) and a
Workspace on each task's branch:

- A pass: the search page ≈ 9 (100 × 9 connections over the two
  fragments) + the pull details ≈ 1.02 N (`reviewThreads` 100 and its
  `comments(first:1)` 100 × 100 per pull) — 19 at N = 10, 40 at N = 30.
- The Workspaces' branches: 1 for every ten pull requests due + 1 for every
  ten Issues due (their Projects), the selected
  Workspace's asked for on its own ahead of the rest. Ten, and not the
  hundred GitHub takes: it ends a query that runs past 10 s, and then
  answers none of them. A request it gave up on is asked again at once, each
  thing on its own, so the same ones never fail together every round, and
  only the one it cannot answer alone goes without. A row somebody looks
  at (points at, selects, opens on the phone) or acts on: the same 1 + 1,
  at most once every 10 s a branch, not in the table.
- A `refresh`: ≈ 1–2 (one item and its pull request's details).

|                                                                                        | N = 10    | N = 30      |
| -------------------------------------------------------------------------------------- | --------- | ----------- |
| passes at the 10-min floor (6), plus woken ones (≈ 4 an hour)                          | 190       | 400         |
| `refresh`es, each item moving ≈ 4 times an hour, 1.5 each                              | 60        | 180         |
| Workspace rows at the 5-min floor (≈ 48 for every ten), plus CI moving (≈ 15 a branch) | 200       | 600         |
| **an hour**                                                                            | **≈ 450** | **≈ 1,180** |

It scales with how much moves, not with time. The REST side costs the `core`
budget only for
its 200s (an item that moved, a page that changed); its 304s are free. A round
for N = 30 asks ≈ 125 URLs (3 + 1 + 1 + 30 + 90), so it runs every ≈ 31 s
within its 240 a minute; for N = 10, every 20 s.

### What goes to the leader, and how

The leader acts only in **leader turns**, each about one subject:

| leader turn          | when                                                                                                                                                                                          |
| -------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| screen an escalation | the loop's `screen`: a member's escalation, or a `member_question`                                                                                                                            |
| an event             | the loop's `tell` on the leader's rung: a leader-first event (`start_member`, `workflow_unmatched`, …) or the audit of a member's (`member_ignored`) ("The ladder: member → leader → master") |
| `gate.check`         | external gates due (every 30 minutes on the clock's slots), all in one turn, on the gate checker; about each gate it asks (`gate N`)                                                          |
| `agent.untasked`     | a managed agent bound to no open task (`agent_untasked`)                                                                                                                                      |
| `timer.review_plan`  | every 30 minutes while a task is open and something moved ("The plan review")                                                                                                                 |
| `timer.elapsed`      | one of the person's `[[orchestrator.timers]]`                                                                                                                                                 |
| `custom.*`           | a script (`orchestrator emit`)                                                                                                                                                                |
| `devhub.*`           | DevHub's own rules: the leader's kinds told by their rule itself or by a turn of its own ("Who is told first: one table")                                                                     |
| the person's words   | a request from the board's +, an agent handed over (`person.manage_agent`), the person's words to the main leader                                                                             |
| `devhub.init`        | the orchestrator starts: to the main leader itself                                                                                                                                            |

Each goes through `run_background` as one leader turn (a fork, "Forked
turns"). The person's own words go ahead of everything else waiting.
Nothing waits in front of `run_background`: the dispatcher
(`eventDispatcher.ts`) sends a line the moment it is dispatched, or drops it and
logs why (`orchestrator events`: `dropped`, reason `off`; `filtered`) —
it never keeps one to send later, gathers several into one, or merges two
about the same subject. Nothing waits in it, the person's answer neither:
with no orchestrator running, an answer is its task's
`escalation_answer`, given to a leader turn once one runs. DevHub's own
lines are not even dispatched while off, their rows of the ledger staying
due. A script's `custom.*` (`orchestrator emit`) is such a row too
(`emitted`, a one-off about DevHub): it goes at once while on; while off,
or with none running, it is kept and said once on the first pass that can
(the same type and text fold into one row), and `emit` says which
(`delivered`, or `kept` and why). A type `[orchestrator] events` filters
out is refused (a non-zero exit, nothing sent or kept): it would never
reach the leader.
`[orchestrator] events` filters which of these reach the leader (patterns
over the type, the last match deciding); DevHub's own (`devhub.*`, and
the notices) are not filtered. A pattern naming one of their old
`custom.*` names is refused with the new name.

## The plan

Every open task is a node of **the plan**: a directed acyclic graph of the
orchestrator's work (`model/plan.ts`), kept in `orchestrator-tasks.json`
beside the tasks (`gates`, `edges`). The leader places every task in it;
DevHub derives from it what is waiting, what is late and what is stuck.

```text
⏸ %14 待機 「リリース」 ⏰ 11/28 18:00 (あと 11日)
  ▶ %12 処理中 「API」 [L] (遅くとも 11/24 10:00 (あと 7日))
  ⏸ %13 待機 「UI」 (遅くとも 11/26 14:00 (あと 9日))
    ↑ %12 (上に)
    ◇ gate=3 open 「#130 の checks が通ったら」 by %12 (予定 11/17 13:00)
```

### Priority: the one order

Every open task has a **priority** (`Task.priority`), a real number unique
among the open tasks; **the plan order** is the open tasks by descending
priority. It is the only order: the loop's pass, the board's lists, the
graph's roots and `task plan` read it. `task priority set T1 T2 T3 …`
submits every open task once, highest first, saved as one change;
`task new` takes `--priority V`, `--priority-before T` or
`--priority-after T`, and with none goes below the lowest. A closed task
leaves the order. `timer.review_plan` has the priorities re-checked.

Drag a task in the graph's left column above or below another task to change
its priority. With the task focused, Alt+↑ and Alt+↓ move it one place in that
column. DevHub saves each move and sends the leader the net order changes
after a short pause.

### Pinned tasks

The person pins a node of the graph (the pin at the top right of its card
or popover, shown on hover and yellow once pinned;
`Task.pinned`). A pinned task **goes as in full whatever the mode**: in off
it is not kept waiting by the mode, and in every mode its runs start past
`run_background`'s limits — and count toward them. `task done` drops the
pin; the pin is the person's alone. `task plan` marks it `· ピン留め`.
What holds a pinned task is read off its cards, which GitHub, read in
every mode ("Modes"), keeps current. The pin is the task's, not the plan's: off,
the pinned tasks' lines and `gate.check` for their gates go, never the
plan review ("The plan review").

### Nodes and edges

- **Nodes** are tasks (work someone does) and **gates** (something the
  work after it waits for). **An edge `A → B` means "B after A"**: B may
  not start until A is satisfied — a task done, a gate met.
- A node may have **several predecessors** (a join: 「リリース」 after both
  「API」 and 「UI」) and several successors; the graph may be
  **disconnected** (a forest of unrelated work).
- **A cycle is refused when an edge is registered** (`checkEdge`), naming
  it: `%1 after %3 makes a cycle: %1 → %2 → %3 →
%1`. A `task new` whose `--after`/`--before` would close one is
  refused whole.
- Commands: `task new … --after A,B --before C`, `task after T A,B`,
  `task before T C` (`--remove` takes an edge away). A node is `12` (or
  `%12`, `t12`) for a task, `g3` (`gate=3`) for a gate.
- **The dependencies as one change: `task deps set T=A,B T2= T3=C …`.**
  Each word gives one task's whole set of _tasks_ it comes after (`T2=`:
  none); its gates are left as
  they are (they have their own commands). The edges to take out and the
  ones to put in are worked out from the plan as it is, applied to it as
  one edit, checked on the result as a whole — a cycle, a task not
  open, the gate rule — and written in one commit
  (`TaskStore.editEdges`), so everything that reads the plan (the
  loop, the board, the leader turns) sees the
  graph before and after, never a step between: a task is not unblocked
  and blocked again by a re-wiring done in two commands. Refused whole.
  The charter asks for it whenever more than one edge changes.
- **One commit, one telling** (`TaskStore.transaction`): a change made of
  several store edits (a task made and its edges, an import of GitHub's
  blocked-by) runs inside a transaction: each edit is checked and applied
  as it is made, the listeners are told once at its end, and a refusal
  puts the file back as it was.

### Dependencies and GitHub's blocked-by: one graph

A task has one Issue at most ("One controlling Issue"), so an edge between
two tasks that each have an Issue _is_ a pair of Issues, and GitHub's
issue dependencies ("blocked by") are the same graph. DevHub keeps the
two together, both ways, continuously (`model/issueDependencies.ts`,
`DependencySync.sync`):

- **When.** On every GitHub reading (`GitHubSourcePorts.polled` →
  `githubPolled`), never on a store change (what the sync writes does not
  set it off again). Every Issue DevHub reads — the search's, and the
  open tasks' linked ones read by URL — is read with its blockers
  (`blockedBy(first: MAX_BLOCKED_BY)`: id, URL, title, state). An Issue
  whose list was cut short or not given is not judged that time, nor is one
  waiting for a write of DevHub's to show: what was said of it (an untracked
  blocker, a write refused) stands as it is, and is not said again.
- **An edge stands when either side has it**, merged against the
  **provenance**: the pairs last seen on both sides
  (`TasksFile.issueDependencies`). GitHub's alone → put in the plan (an
  edge between tasks whose Issues are linked). DevHub reports an untracked
  blocker to the leader and imports the edge after the Issue is linked.
  DevHub's alone → written to GitHub
  (REST `POST …/issues/{n}/dependencies/blocked_by`, cross-repository
  too). A pair once on both and now on
  one side only was **removed** there, and is removed on the other
  (REST `DELETE …/dependencies/blocked_by/{id}`, or the edge taken out);
  a pair never on both is
  never removed. So nothing DevHub wrote comes back to it as a change of
  GitHub's, and no edge bounces between them.
- **Not imported**: a closed blocker (it blocks nothing: no edge, no
  task); a pair that would close a cycle in the plan (said, left). A
  blocker whose task is done or dropped left the plan with its edges —
  that is not a removal, and GitHub keeps the pair; nor is it imported
  again (kept as `left` in the provenance until GitHub drops it), so a
  task dropped by hand is not made again on the next reading. Gates are
  not part of it.
- **One change.** The plan's side of a sync — edges out,
  edges in, the provenance — is one store transaction (as `task deps
set`): the loop and the forks see before and after only.
- **GitHub's side** is written with REST
  (`GitHubItemSource.writeBlockedBy`): per change, the blocker's REST id
  (`GET /repos/{o}/{r}/issues/{n}`, conditional) and one write on the
  blocked Issue, through the shared REST client (`githubRest.ts`: its
  limits, one write at a time, a second apart), at most `SYNC_WRITES`
  changes a sync, one sync's writes in flight at a time. Each change is
  answered on its own: one refused does not hold the others back. While
  off a write is held, as every act ("Modes"): only a pair with a pinned
  task's Issue in it is written; the rest stay to write, and the first
  sync after the turn-on writes them (GitHub's side is taken into the plan
  while off as ever: that is reading). The provenance takes a write in
  only once GitHub answered it; an Issue written is not judged until a
  reading of it shows the write, for at most `WRITE_SETTLE_MS` (
  `DependencySync.#settling`, so an answer read before the write landed never reads as
  GitHub having changed it back).
- **Failures surface, once each**: a change GitHub refused, or a request
  that could not be sent, is logged and told to the leader once, as a
  turn of its own (`devhub.dependency_sync`;
  while off its row of the ledger stays due and is said on the turn-on),
  and that pair is not
  tried again for `SYNC_RETRY_MS`. A task made for a blocker and
  a cycle left out are told the same way. Never an escalation.
- **An API without them**: an answer refusing `blockedBy` (an undefined
  field fails the whole request) turns the field off for the session
  (`GitHubItemSource.blockedByProblem`): the next request reads everything
  else again, and the main leader is told once that the sync is off.
- GitHub's issue-dependencies API: read as GraphQL's `Issue.blockedBy`
  (with the rest of an item, in the pass), written as REST's
  `/repos/{owner}/{repo}/issues/{n}/dependencies/blocked_by` (`issue_id`:
  the blocker's REST id, not its node id).

### Gates

A **gate** is a node the work after it waits for: something outside the
task's own work, with **who satisfies it** named.

```text
devhub --tell task gate new --before 13 --until changed:upstream/lib#130 --by 'upstream maintainer' --expect 3d
devhub --tell task gate new --before 15 --until "external:'Bob の Slack の返事'" --by Bob --expect 2d
devhub --tell task gate new --before 9 --until time:2026-11-20T10:00 --expect 2026-11-20T10:10
devhub --tell task gate pass 4 --note "Slack で OK"
devhub --tell task gate wait 4 --note "Slack のスレッドを確認: まだ返事なし"
```

- **Conditions** (1 to 8, any of; `model/gateTerms.ts`):
  - `changed:<owner/repo#N|URL>` — any change to an Issue or pull request,
    counted from when the gate is armed. On the task's own cards too:
    nothing refuses it (the refusal also
    stopped a wait for someone else's review or answer on the task's own
    pull request). What an agent must not do is said to it instead (the
    charter, `task gate new`'s help): never gate on a change the task's
    own side will make — that is work, not a wait, and the member's own
    push or comment would meet the gate;
  - `time:<datetime>` — met when it comes, in every mode;
  - `external:'<what>'` — what only its satisfier can say; met by
    `task gate pass G`.

  DevHub runs no command for a gate: one that polled a command ran on the
  person's machines with nobody approving it, and stood mostly for what an edge
  or `changed:` says. Refused at `--until`, each with what to write instead: the kinds there
  once were (`RETIRED_WORDS` in `model/retiredWords.ts`).

- **The satisfier** (`--by`) is required: an agent, a task (`%7`), or a
  named party outside DevHub. **Never the person** (`human`, `person`, `人`,
  `マスター` are refused): work only the person can do is an escalation. A
  gate of times alone is the clock's.
- **`--expect` is required**: past it, `gate_overdue` ("Gates in the pass").
  Two forms, nothing else: a duration (a whole number and `s`, `m`, `h` or
  `d`: `90m`, `2h`, `3d`), counted from when the gate is armed, or a
  datetime (`2026-12-20T18:00`, `2026-12-20`), the expected time itself.
  A refusal names both forms with examples, on `new` and `edit` alike; a
  date and its time typed apart (`--expect 2026-12-20 18:00`, unquoted) is
  said to be split, with the joined form.
- **A gate holds something**: `--before` at least one node; `--after` arms
  it only once those are satisfied, and what is counted from its arming is
  counted from the moment the last of them was.
- **When a gate may be added**: before a task whose workflow state is
  `waiting` or `deferred`, or before a task with no cards. Refused before a
  task whose card is not read yet. Task-to-task edges are free, refused only
  on a cycle. An escalation on the task changes nothing about its gates.
- **A met gate is deleted at once** — a condition read true, `task gate
pass`, a time come, or one of its items read closed (a gate never watches
  a closed item) — with its edges; what it alone held is released. The
  file keeps a short record (`emptiedGates`, with what met it), so a later
  command on it says it was met. To wait again, add a new gate.
- **An empty gate is deleted the moment it is empty** (it holds nothing, or
  has no condition left), recorded on the last task it held and in
  `emptiedGates`.
- **Kept consistent** on startup, every plan change and every reading: a
  gate before a task no longer `waiting`/`deferred` loses its edge to it; a gate
  whose satisfier waits on what it holds is removed. Each removal is logged
  and kept for the leader as a one-off row of the ledger (`gate_removed`,
  about DevHub), said as a `devhub.gate_removed` turn once a leader takes
  it, and gone once said.
- **Editing a gate** (`task gate edit G …`): any of `--until`, `--by`,
  `--expect`, `--note`; none is refused. `--until` (repeatable, the same
  forms as `new`, 1 to 8) **replaces the conditions whole**: nothing is
  merged with the old ones, and a condition kept is given again. New
  conditions are counted from the edit, as if the gate were armed then
  (`Gate.conditionsAt`):
  - an `--expect` duration, and the expectation of a gate with none, count
    from the edit (an `--expect` datetime is that time, whatever the edit);
  - the last "still not" (`task gate wait`) is dropped, so an `external:`
    gate is asked at the first slot half an interval after the edit;
  - a `changed:` item the gate had keeps what it is compared against (a
    change since the arming still meets it); a new item is read at the
    next pass and counts from that reading;
  - a condition already
    true (a past `time:`, a closed item) meets the gate at once, said in
    the answer;
  - a clock's gate (times only) given other conditions needs `--by` in
    the same edit (DevHub names no satisfier), else it is refused saying
    so.
    The edit gets the second look a new agent's gate gets. `--expect` alone
    (no `--until`) does not re-arm: a duration counts from when the gate was
    armed, so to count from now give a datetime.
- **A gate never refuses a start or a resume.** `agent new --task`,
  `issue assign --task` and `agent resume` of a task that waits in the plan
  go on, and the answer says what the task waits on and how to change the
  plan if the wait is no longer wanted (the
  refusal left a leader stuck; how gates are used is the master's to
  review).
- **A second look, for an agent's gate, after it is made.** A gate an
  agent adds is checked and **made at once**; its answer adds a short
  prompt per kind (could an assignment or an edge say it instead?) and
  how to remove it (`task gate remove G`). Nothing is held for a
  confirmation.
  The person's and DevHub's calls get no prompt.
- **The external gates' checks.** A gate DevHub cannot read itself (an
  `external:` one) is **due** every `GATE_CHECK_EVERY_MS`, on
  the wall clock's slots (:00, :30). Every gate due goes in one
  `gate.check` turn on the gate checker, a line each; it answers
  `task gate pass G --note …` or `task gate wait G --note "<what it checked,
what it found>"` (the note required). Unanswered, it stays due. A gate
  past its expected time is `gate_overdue` instead: one turn of its own
  about the gate, naming the tasks it holds.
- **Targets are links.** Each condition says where it opens (`urls` on the
  wire: an item's URL, every URL in an `external:` condition or a note),
  drawn as link chips wherever the gate is named.

### Weights, deadlines and the latest finish

- **A task's estimate** is S, M or L — ½, 1 and 2 **units**, M (one unit)
  when none is given; **a unit is `ESTIMATE_UNIT_MS` of an agent's work**. A **time gate
  weighs its real time**: the time left until it opens. Other gates weigh
  nothing: how long they take is their _expected_ time (below), which says when
  they are stalled, not how long the path is.
- **The remaining weight** `W(t)` of an open node is how long from `t`
  until it can be finished if every open task before it takes its
  estimate and every time gate opens when it says: the longest path
  through the open nodes before it, in ms. It is `max(a, C − t)` — `a` the
  heaviest chain of estimates, `C` the latest a chain through a time gate
  can end (`Plan.form`) — so between graph changes it is either constant
  or falls with the clock.
- **A deadline** belongs to a task: a goal (no successors) or a milestone
  (`task new --deadline`, `task deadline T <datetime>`, `--clear`). **It is
  optional, and set only for a real deadline** — one the person or the
  Issue states — never a provisional one: behind, late and overdue are
  said only of deadlines, so a made-up one makes every task look late and
  the person cannot tell a real deadline from a guess. A task with none,
  its own or derived, has no latest finish and no risk; `task new` makes
  it like any other, and nothing flags or nudges it. When it
  is set its **denominators are frozen**: `R0 = D − setAt` (the time it
  was given) and `W0 = W(setAt)` (its remaining weight then), stored as
  `{ at, setAt, weight0 }`. Their quotient is the deadline's **pace**,
  `R0 / W0`: the calendar time allowed per unit of estimated work. Once
  the work before the deadline has grown past `W0` (tasks added before it,
  estimates raised), the pace is `R0 / max(W0, a)`, `a` the heaviest
  chain now: the window is shared over the work as it is, never a
  latest finish before the moment the deadline was set. (With `W0` alone,
  a goal given five days whose chain then grew to twice `W0` put its first
  tasks' latest finish at the moment the deadline was set: every one of
  them read 最遅完了 = いま and overdue.)
- **The latest finish** of every open node before a deadline is derived
  by a **backward pass along the longest path**: the deadline minus the
  pace times the estimated work after the node on the way to it
  (`latestFinish`). **The time left is split between the remaining nodes
  in proportion to their estimates**, at the pace fixed when the deadline
  was set: a task twice as big gets twice the time, and the first nodes of
  a long chain get the earliest latest finishes. A node before several
  deadlines takes the earliest.
- **Gates and the risk, the rules.**
  - **A time gate** adds its wait from now, `max(0, opensAt − now)`, to
    the remaining time `W(t)` (as `C − t`), and nothing to the backward
    pass. It makes the deadline **late** only when it opens after the
    latest it can: the deadline minus the work after it **at its own
    estimates**, not the paced schedule. (The paced latest finishes share
    the whole window out, so the first node's is the moment the deadline
    was set: compared against them, every time gate opening after that read
    as late — the person saw 間に合わない on a three-day deadline behind a
    gate an hour off.)
  - **A gate on anything else** — an Issue, a pull request, checks, a
    command, an outside party — adds **no weight**: waiting on somebody is
    not work, and its expected time (`--expect`) only says when it is
    stalled.
  - **Behind** compares work against time (below); a time gate's span as it
    stood when the deadline was set (`C − setAt`) counts in `W0` when it is
    the larger, so a gate placed after the deadline does not read as work
    that was never in it.

### Urgency: computed, never polled

- A deadline is **behind** when the share of work left exceeds the share
  of time left:

  ```text
  (W(t) − h) / W0  >  (D − t) / R0
  ```

  The numerator is current — nodes added later raise `W`, so the nudge
  comes sooner — and the denominators are frozen. **`h` is half the
  smallest estimate on the remaining critical path**: work is only seen
  done when a node completes, so the two shares, equal when the deadline
  is set, would otherwise cross at once and stay crossed until the first
  completion. With it, the nudge comes once the time of half a step has
  gone by without that step (three one-unit tasks against 30 hours: behind
  after 5 hours with none done), and a single task is behind once half its
  time is gone.

- **Not polled.** Both sides are linear in `t` between changes (the time
  side falls linearly; the work side is constant, or falls with a time
  gate), so the moment they cross is solved (`Urgency.at`) and **one
  timer** is armed for the plan's next moment — the earliest of every
  deadline's crossing and passing, a node becoming stalled, a time gate
  opening, an external gate's check falling due (`planNextAt`) — together
  with every other moment a part of the Orchestrator waits for (`DuePart`:
  the plan review, a failed act's next try, the next look at a wait, the
  nightly switch, the reset that ends saving). No part holds a timer for
  one. It is armed again on every projection and every change to the store,
  so a change to the graph re-arms it, and never for longer than a sweep.
- **A deadline that passes** with its task open is no event (nobody on
  the ladder may make it untrue): the task's risk reads `overdue`, the
  board flags it 期限超過, and the plan review re-plans; the deadline
  moves (`task deadline`) only to a new one given explicitly.

### Scopes and conflicts

- A task declares its **scope**: the paths or areas it changes (`--scope
apps/desktop/src/main/orchestrator/ --scope docs/orchestrator.md`;
  `task edit --scope … | --no-scope`). Leading `./` and trailing slashes
  are not part of it; two scopes **overlap** when one is the other or lies
  inside it (`apps/x` and `apps/x/y.ts`, not `apps/xy`).
- **A site in DevHub's browser** is a scope too: `--scope
browser:github.com` means the task changes the browser's state for that
  site — signs in or out, switches account, changes the site's settings —
  and `browser:` alone means every site. Two overlap when they name the
  same site, or one is bare; a path never overlaps one. Reading a site needs
  no scope ([browser.md](browser.md), "Take-over and hand-back").
- **Checked at registration**: two open tasks that are **unordered**
  (neither reaches the other, so they may run in parallel) with
  overlapping scopes are a **scope conflict**, **refused** by the command
  that would make it (`task new`, `task edit --scope`): order them by an
  edge first (`--after`), or narrow the scope.
- **Come about later** — the edge between two such tasks taken off, or the
  task that stood between them dropped — it is not refused: it is each
  one's risk (`scope_conflict`), and `task plan` says it on them
  (`⚠ 範囲衝突`) and in a section of its own (「スコープの衝突:」) until they
  are ordered again or a scope is narrowed. A deadline's risk is said first.
- **An integration is an ordinary task.** A merge conflict — reported by
  an agent, or found by the orchestrator — is fixed by a task between the
  two sides, owned by an agent like any other: `task new --title '統合: …'
--after A --before B --scope …`, then `agent new --task`. The path
  `A → I → B` orders the two, which settles the scope conflict by the
  ordinary edge rule; there is no `--integrates`, no `task conflict` and
  nothing told back (whoever ran `task new` knows; if an agent did, the
  loop drives the task like any other).
  **The person never resolves merges.**
- Only a genuine policy contradiction goes to the person, as one
  self-contained question (the charter).

### The plan review

Every `PLAN_REVIEW_EVERY_MS`, **while at least one task is open**, DevHub sends
a `timer.review_plan` (`main/orchestrator/planReview.ts`,
`PlanReview.announceReview`). With no open task, nothing is sent: the time
passes and the next is an interval on.

- **What it asks.** An agent does not re-plan on its own initiative, so
  the review tells it to: read the plan (`task plan`), re-check the order
  of the dependencies and the deadlines, and restructure it — `task after`
  / `task before`, `task deadline`, `task new`, `task done`, gates —
  wherever something will not make it in time, or the person's later words
  mean other work should come first. It ends by saying what changed,
  `計画: <変えたこと>`, or `計画: 変更なし — <短い理由>`.
- **What it carries: why it is due, and nothing of the plan.** One line of
  what moved since the last review (`前回から: %7 閉じた、gate=3
満たされた、マスターの行い 1 件`; `reviewChanges`, at most six, then a count),
  and the instruction to read the plan itself — `devhub --tell --json task
plan` — then tend the deadlines at risk (`behind`, `late`, `overdue`: the
  graph's red flags, said nowhere else to the orchestrator), re-check the
  priorities (`task priority`; notably a waiting or blocked task lingering
  at the top — is that right?), restructure, and answer 「計画: <変えたこと>」
  or 「計画: 変更なし — <理由>」 with the priority order. The plan is pulled
  rather than carried because a turn can start minutes later (an
  embedded plan would be stale). The states are said by
  their own lines — small, each with its subject's key facts — and the
  external gates' checks by `gate.check`.
- **Keeping the order by priority.** The line names the **inversions** it
  finds (`順番: %9 (待機: gate=3) が %12 (放置) より上`, at most six): a task
  that cannot move now — 待機 (gated), 回答待ち, or behind an overdue gate —
  ranked above one that can, and asks to reorder (`task priority set …`)
  or to say why the order stands. A task whose state moved (処理中 →
  待機 / 回答待ち and back) and a gate past its expected time count as
  changes, so the review is not skipped while one stands (`%9 待機に`,
  `gate=3 予定超過`); `gate_overdue` comes to the leader once, by a turn
  about the gate, and the order is the review's to keep.
- **A gate that is an edge.** A gate that waits on another open task's work —
  its satisfier is that task or its member, or its item is that task's — is
  marked (`→ %12 の作業`) and is to be an edge (`task after`) instead.
- **Every open gate, asked whether it is still right.** The line also
  lists every open gate: each one's id, its age, what it waits on, by
  whom and before which task (`開いているゲート: gate=3 (2日前から;
#9 が変わったら, by carol, %7 の前)`), and asks of each not whether it
  is met but whether waiting on it is still the right call: could the work
  go on without it, or be split so part proceeds; is the blocker right (the
  item assigned to whoever really blocks it, in a waiting workflow state for a
  real reason); has it gone stale (the plan changed, the thing came another
  way). One that is not is removed or replaced, the reason in the decision
  log; gates the orchestrator added are its own to remove. The charter
  asks the same whenever a leader turn looks at a task's gates.
- **The plan as data** (`devhub --tell --json task plan`): `tasks` — each
  open task's `id`, `title`, `state` (`kind`, and `on`: what it waits on,
  or what acts next on a 放置 one, `overdue` once it is reported), `plan`
  (its predecessors and successors, deadline, latest finish, risk:
  `behind` / `late` / `overdue` / `scope_conflict`, its priority), `agents` (id, name, live,
  status) and `questions` (each open one's `esc`, title and contact
  `agent`); `run` — the limits' counts as the status bar has them, and `order` (the plan
  order); `gates` — each gate's conditions, satisfier,
  expected time, `stalled`, and for an external one its `check` (`everyMs`,
  `last`: when and what was found, `nextAt`); `needsAction` — the plan's states that hold. `board`
  is the screen's data (`tasks` in the plan order, each with its `state`; the mode, the forks); `task plan`
  is what to edit from.
  Wherever an Issue or a pull request stands in a command's `--json`
  (a task's `issue` and `pulls`, a gate condition's `item`), it is the item
  as DevHub last read it, with `url`, its page, and `unread`: the names of
  what DevHub has not read of it (`title`, `boards`, `pull.base`). A field
  neither there nor in `unread` is read, and there is none
  (`main/cli/tell/answerJson.ts`).
- **Skipped when nothing changed.** A review that would read what the last
  one read is not sent: no task's revision, completion, agents or state,
  no edge, no gate (met, added or overdue), no deadline's risk (its kind —
  `behind`, `late`, `overdue` — not its shares, which move with the
  clock), no order moved, and
  the person did nothing (an answer,
  words to an agent, a request, an agent handed over) since. The log says
  `plan review skipped`. A night waiting on the person costs nothing.
- **It blocks nothing.** It is a fork of its own on its own subject (`plan
review`), run beside the others.
- **When.** Counted from the last review — `reviewedAt`, when it was asked,
  kept in `orchestrator-tasks.json` once its turn is over — or from the orchestrator's
  start (its `devhub.init` has it read the board), or the last time one was due,
  whichever is latest. An orchestrator restored that was never reviewed is
  due at once. Never while off, a task pinned or not: it is the whole
  plan's, and off sends only the person's words and the pinned tasks' own
  lines ("Pinned tasks"). One that came due while off, or was queued
  before the mode went off, goes with the turn-on's delivery. `devhub --tell --json board` (`planReview`) says when the last went
  and the next is due.

## The leader

The leader decides; it never does hands-on work. It acts in **leader
turns**, one subject each ("What goes to the leader, and how"), and in its
main session when the person talks to it.

### Forked turns

Every leader turn is a **fork of the main leader's session**, made by
DevHub at the process level (`main/orchestrator/forks.ts`,
`main/shell/orchestratorForks.ts`; `[orchestrator] fork_deliveries`,
default on):

- **How.** A GUI agent in the orchestrator's Workspace on Claude Code
  (`[orchestrator] model`, `effort`, `env`), `--resume <the main leader's
session> --fork-session`: the main leader's whole conversation, its charter
  and its tools, its first request read from the main leader's prompt cache.
  A Codex leader forks with Codex's own `thread/fork`. Its first message is
  the turn's subject exactly as the main leader would have been sent it — the
  person's words first, as typed — then DevHub's note: it is a fork; handle
  this itself, to the end and without subagents (there is nothing to hand
  to the main leader: a fork can do everything); end with a 1–3 line
  summary, which goes to DevHub's log and the forks' list only. Nothing
  of the other forks is in it: a fork reads the state as it is now.
- **One subject, one fork.** A fork handles exactly one subject (a task, an
  escalation, a gate, an agent), so it reads nothing it does not
  need; a `gate.check` is about each gate it asks, so it waits for a turn
  about one of them, and a check of other gates does not. The gate checker is the exception that is not a fork: a short fresh
  session on the `gate_checker` purpose's profile, with its own small
  charter, that only says whether each gate due is met.
- **Concurrency** is `run_background`'s (`FORK_CAP`, saving
  `SAVING_FORK_CAP`; the
  person's words and screening at full's cap in saving too; a pinned
  task's past the cap, counted). One fork per subject at a time: the loop's
  `is_working()` already keeps a second one away. **Forks of one
  conversation start one first**: while forks of the main leader's
  conversation (on one purpose, so one model) run and none has had a first
  response of its own, the next waits (`ForkPool`, `#warming`), so forks
  started together do not each write the same prompt cache again at once.
  The first fork's first response — the prompt cache its CLI reports
  (`cacheWrittenAt`) — lets every one that waited start together; a first
  fork that ends first, done or failed (its failure said as any), lets
  them go too. The gate checker forks nothing and waits for none.
  The wait is bounded (`WARMING_MS`): a first response slower than that
  holds the others no more. The gate checker's short sessions take no slot of
  the cap.
- **A fork that failed is tried once more as a fork**, at once, its delivery
  back in its place in the queue: carried by the main leader it would wait
  behind the leader's own talk. Only when that one fails too is it held for
  the person and then the main leader's, as below.
- **A turn that went stale while it waited is dropped** before its fork
  starts (its subject no longer needs it: the escalation closed, the task
  started), logged as `dropped-stale`. The person's words never are.
  DevHub's own turns are read level, off the store as it is then: a
  screening only while its escalation waits for screening, a notice turn
  only while every notice it gives still stands (and none is underway:
  "Notices to the leader"), a member's question only while it is
  unanswered. A failed fork held and then sent to the main leader
  is checked the same way first. A task that leaves the plan (deleted by the
  person, dropped) takes what waits about it alone out of the queue at once
  (`ForkPool.taskLeft`); of a deletion the one line that says so is left.
- **In the window** a fork is shown in the main leader's conversation, as a
  subagent is, and nowhere else (below, "DevHub's own sessions are the
  leader's subagents"), named for what it handles (「!12 の対応」, 「%7 の対応」);
  when its turn ends DevHub reads its last message as the summary and closes
  it (its session stays to resume; one the person is reading stays in view,
  ended, until they leave it).
- **Its turn is over by its conversation** (`forkTurnOf`): once it is idle
  after it was seen at work, or with nothing left queued for it, DevHub
  reads its conversation, and the turn is over only once a turn ended
  after its last message; the summary is what it said after that message,
  never the main leader's conversation it was forked from. Idle with nothing
  queued is not enough: right after its message is typed the CLI is still
  idle before it starts. A turn too short to be seen working is still over by its
  conversation. Words the round just typed are in flight past the
  reading it took before the send (they read as sending, off their
  receipt), so nothing — a fork's end, a turn of the main leader's, a nag's answer —
  is read off that stale idle. A fork idle with nothing queued and no turn over for
  `FORK_TURN_WAIT_MS` has **failed**: said, held, then the
  main leader's, as any fork that broke.
- **Its line is one of the main leader's background tasks**
  (`docs/agent-gui.md`, "Background tasks"; `shell/agents/childAgents.tsx`):
  its state, label, current activity and run time. A delivery that waits, one
  that failed and one the main leader carries itself have a line there too,
  and the count says how many wait and how many failed. A failed one stays,
  says why, and **メインリーダーに渡す** sends its subject to the main leader
  now (by itself after `FAILED_HOLD_MS`). One that waits says what
  for under its line. That is one typed fact (`ForkWait`,
  `model/forkWait.ts`: which wait, and its counts or its time), said in
  Japanese on the line and in English by the command below. **取り消し** drops a
  waiting or failed one (the person's words only after a confirmation).
  `devhub --tell [--json] orchestrator forks` and `orchestrator forks drop
<fork-N>|--all-waiting` do the same from the command line.
- **A main leader with no session yet.** A fork needs the main leader's session; at
  a launch it may have none. The fork's turn is put back (not failed), and
  waits while an init turn of the main leader waits or runs: that is the one
  fact. With none, DevHub asks for one — whatever the mode: what needs the
  session (the person's words, a pinned task) runs in off too. Every
  `devhub.init` — the start's (with `orchestrator start --prompt`'s words
  in place of the template), and one a fork asks for — is a turn of the
  pool the main leader carries, ahead of everything waiting, one per main
  leader: its end is read off its receipt as any router turn's
  (`router_turn_lost` / `router_turn_unseen` when it never ends), and what
  waited forks as usual once it is over. A fork refused again after an
  init turn ended counts; after `SESSION_INIT_TRIES` such inits that
  made no session, a turn goes to the main leader itself.
- **Not forked: the main leader carries it** (it then forks in its own
  conversation as the charter's fallback says): `fork_deliveries` off,
  an orchestrator not on this Mac, no session file, a fork that could
  not start, and after its hold one that failed. It is a turn of the
  same pool — the same queue, the person's words first, one turn per
  subject, stale ones dropped before they start, held while the person
  talks with the task's agent — but takes no slot of the cap. It is a line
  among the main leader's background tasks as a fork is, with nowhere to go:
  it is this conversation. Each of its messages is written to the main leader's conversation
  at a receipt, and the turn is its leader turn about their tasks
  (確認中) until the main leader's facts have read the last receipt and it
  is neither at a turn nor still sending its words. Words its CLI never
  takes (held back, cancelled, with its main leader still there) close the
  turn as failed (`router_turn_lost`); so do DevHub's words a
  main leader is silent on for `SILENT_TURN_MS` (of that turn's
  own, however long it was silent before; `router_turn_unseen`). A main
  leader that went (the person stopped it, or another was assigned) closes its turn with a log line and no trouble, the
  words it had not taken with it, however many sends there were. A turn
  is never left open for good nor closed silently; what it carried (a
  person's answer included) stays due on its task and goes again ("A step that
  failed is tried again"). Its rows are counted when it
  ends, however it ends ("The ledger"); a turn lost or unseen consumes
  nothing the person gave — an answer, a request — nor the plan review:
  they stay due and go again, as when the main leader goes with words not
  taken (`TurnEnd` `failed`). A task the main leader makes in
  its talk with the person, outside a turn of the pool, opens one of
  its own, over once it is not at work. Its `devhub.init` is a turn of the
  pool too ("A main leader with no session yet").
- **The summaries go nowhere but the log and the forks' list**
  (`summaryLine`; words in them for the master are read and sent back to
  the fork: "The leader's words the master does not read"): the main leader is not told what its forks did, and no
  fork is given another's. A message to the main leader is
  written with its origin (`AgentMessage`: `event` for DevHub's own
  account, `person-words` for the person's words), made together so no
  sender gives one without the other. `fork-summary`
  stays an origin only to read the past of a session written before.
- **The main leader's pane shows every message.** What DevHub writes to the main
  leader is the master's answers, which it
  must read. Each message says whom DevHub wrote it for by its origin's
  label (`UserView.tsx`); a `fork-summary` line in the past of an older
  session shows like any other, with its label.
- **A fork acts for the orchestrator**: what it opens is managed.

### The person's words

The person's words reach agents **as their own message**, exactly as
typed, never inside `event_prompt` or a template: an auto-mode classifier
treats text quoted inside a prompt conservatively and may refuse what the
person just asked for. The message starts with the ids naming where it
comes from (by id, never by title): an answer `!12 「承認する」` (words that
are not exactly an option's text name the option first: `!12 選択肢「承認する」
「…」`); a request `%3 マスターからの依頼 (…):` and the text from the next line;
an instruction `マスターより: この指示どおりに進めてください:` and the words.

- **An answer** is the task's `escalation_answer`, delivered by the loop
  to its addressee ("Escalations").
- **An instruction about a task** — written in the composer at the foot
  of the task's popover ("The task popover's composer"; ⌘Return sends) —
  is the task's `instruction`, sent by the loop to the member even while it
  works ("The loop"), interrupting its turn ("The person's instruction
  interrupts"). With no member it goes to the leader at once ("The
  master's words go to whoever owns the task"). A done or gone task, or neither words nor a picture,
  refuse it. Its pictures go with it ("Pictures with the person's words").
- **A request** from the board's + is a task at once and a leader turn
  ("Requests: the board's +").
- **An agent handed over** (`person.manage_agent`) is a leader turn: adopt it
  (`task bind` to a matching open task, else `task new` and bind).
- **The person writing to an agent directly** goes to that agent as
  always, and, when the agent is a task's member, starts direct talk (the
  member's `directTalk`, "What is on the task"); its end gives
  the notice `direct_talk` for the leader to catch up ("Notices to the leader").
- **The person writing to the main leader** is a turn of the main leader, as in
  any conversation; it closes nothing, even naming `!12`.
- **With no orchestrator running** the person's words wait, in order, and
  go once one starts.

**A maintenance turn is not work.** A turn that only compacts the
conversation (DevHub's keep-warm `/compact`, or one the person typed), a
CLI starting again on its session (`/resume`, Restart Session, a wake from
sleep), and the past replayed after a restart of DevHub
(`restoring`) are read as maintenance (`isMaintenanceTurn`,
`model/conversationReadings.ts`): nothing is typed into the agent meanwhile, but
none of them is work — none moves a task or a nag's fingerprint, raises
`direct_talk`, notifies "finished" or raises the unread mark.

#### The person's instruction interrupts

The person's instruction is for now, not for when the member is done.
The one rule, in one place
(`MemberWords.interruptFor`), by who spoke: a delivery of the
task's `instruction` with the person's words among it, to a member whose
turn is **at work** (`working`, not a maintenance turn, not waiting on the
person), interrupts that turn before the words go:

1. DevHub interrupts the turn through its CLI's own interrupt — Claude:
   the stream-json `interrupt` control request (the Agent SDK's
   `interrupt()`); Codex: app-server's `turn/interrupt` (`interruptTurn`). The
   CLI stops at its next checkpoint as it does for the composer's Stop: a
   call in flight ends as the CLI ends it on an interrupt, and the
   conversation shows the turn as 「ターンを中断」, as any interrupt.
2. The words stay on the task, never typed over the turn, until the member
   is not at work; then they go as its next turn, in one message (the
   orchestrator's, `マスターより: この指示どおりに進めてください:`), right after the
   interrupted turn in the conversation.

- **A burst is one interrupt.** Every word given while the interrupted
  turn ends — the person's further instructions, the leader's `agent
send` — joins the same message, in the order given. The next turn of the
  member is a new one: the person's next instruction interrupts it again
  (the earlier words are in its conversation already, so nothing is lost).
- **Not at work, nothing to interrupt**: an idle member, one at its prompt
  with background work, or one stopped (resumed with the words) gets them
  as before.
- **Waiting on the person** — a CLI's permission prompt or its question —
  is not interrupted: its turn already waits on the person, and an
  interrupt would decline the prompt behind their back. The words go as
  before: held while the prompt stands, and at the member's next input
  point once it is answered (the prompt is raised and answered as always,
  "The person's permission"). An escalation of the task is not a turn: its member is
  idle, and gets the words at once.
- **A maintenance turn** (a `/compact`) is not interrupted either: the
  words go once it ends.
- **Direct talk** holds the words, as it holds every word, and interrupts
  nothing.
- **Loud, never silently queued**: a turn not ended `INTERRUPT_GRACE_MS` after
  the interrupt, an interrupt that failed, or a DevHub with no `interruptTurn`
  sends the words at the member's next input point, as the leader's go, saying
  so in the log (`[loop] %N: the person's
instruction to …`).
- **The leader's words alone** (`agent send` to a task's member, an
  escalation's answer) interrupt nothing: they go at the
  member's next input point, as before.

### What reaches the main leader

Every leader turn is a fork of the main leader, and every fork starts from
the main leader's conversation: what DevHub writes there is what every
later leader turn knows. So DevHub writes there **on its own account only
when the master answers an escalation** (`AnswerCopies.tellAnswered`, `routerReach.test.ts`). What
reaches the main leader (the original session) is:

- **Each answer of the master's to an escalation** a leader is to read —
  not what its member alone reads
  ("The person's answer, and the leader's") —
  a member's escalation answered through a fork, a CLI's prompt or
  question, one on a tracking task (the main leader acts on it) — but a
  special button pressed alone, with no words, whose rule DevHub applied
  and which settles all that follows it, reaches no leader, only the log
  (`SpecialButton.leaderActs`, `toLeader`): 「完了」 on a `done` (the task closed),
  「上限回復まで待つ」 (DevHub resumes the member at the reset), 「閉じて
  開き直す」 (the agent let go; the leader hears of the empty task by its
  own notice, `start_member`), 「できない」 on a `browser_handover` and
  「断る」 on a `credential_question` (the member goes on at once). 「すすめてよい」 and 「通知を止めてよい」
  only record a fact, and the member stopped on its question goes on only
  when told: those go to it, or, the leader's own, to a leader. Pictures with
  a button that reaches no one are refused. Its words, written beside it,
  do reach it:
  **one message** (origin
  `event`), so the question is never read without its answer (`leaderCopyText`). In this order:
  1. **Who acts on it and a summary of the escalation**
     (`answered_summary`): `!12 (%3) にマスターが答えました。<who acts>`
     and, under `■ エスカレーションの要約 (スクリーナーが作成)`, the summary
     the screener wrote in the same reply as its verdict (`screenerPrompt`:
     a `要約:` section after the reason)
     and DevHub keeps on the escalation (`Escalation.summary`: internal,
     never shown to the person). No second step runs at answer time.
     **No summary is never no message**: an escalation the screener did
     not summarise (no screener, it failed, a record from before summaries,
     not a member's) or that is unreadable puts its own title and body in
     the summary's place under 「■ エスカレーションの題と本文」 alone
     (`answered_unsummarized`), and logs why. No preface says why to the
     leader: the screener's summary only
     saves the leader's context, and the original is the fuller text.
  2. **The master's words, verbatim**, under their own heading
     (`answered_words`: `■ マスターの回答 (マスター本人の言葉、原文のまま)`):
     `!12 「<their words>」` (`answerQuote`, the form a leader turn reads
     them in too: an option picked with other words is `!12 選択肢「…」
補足「…」`), a line per piece. The heading and the words are joined by
     DevHub, not by a template, so no text set in `[orchestrator.texts]`
     can leave the answer out. A copy recorded before the words were kept
     says so in their place.
  3. **What the main leader does with it** (`answered_next`,
     `answeredNext`): apply the answer to the
     other open escalations it settles — awaiting screening, `escalation
screen N answer --text … --reason …`; no longer standing, `escalation
withdraw N --note …`; the board's are the master's. Never one whose
     content only the master may judge, however alike it looks
     (`NO_PROXY_FOR_MASTERS_OWN`; the
     charter's sentence says the same from the one constant). What the leader is
     to learn from the answer is not its to write: a `quick_text` step
     draws it ("The leader's memory"); their `decisions.md` is theirs.

  **Each agent gets the answer once**.
  When the main leader itself carries the answer's delivery (no fork took
  it), that delivery is how it gets the answer, and no copy goes: the
  delivery ends with the same `answered_next`, as DevHub's (`event`), so
  the asks reach it either way (`Forks.carrier`, asked before the
  delivery is made). Once
  the main leader has the answer — by its copy or by carrying the
  delivery — the escalation records it (`Escalation.leaderTold`) and no
  copy goes again: not after a restart, not when the answer, not yet
  consumed, is said again to another leader turn (a turn let go, a fork
  retried). The one case the main leader reads the words a second time is
  a fork that failed and whose delivery DevHub hands to the main leader
  (「メインリーダーに渡す」): it then acts on what the fork did not.

  **Owed until delivered.** The copy is recorded on the escalation as it
  is answered (`Escalation.leaderCopy` in the tasks file: what the main
  leader is told it is to do, and the words to quote) and cleared the
  moment the message is written (`Escalation.leaderTold` set); the store keeps an escalation whose
  copy is owed past `CLOSED_ESCALATIONS_KEPT`. A copy still owed after a restart, or
  one that found no main leader, is delivered by the first pass with a
  main leader (`AnswerCopies.sendOwedCopies`): the summary, else the title and body
  with the reason, as above, with the words under it either way. With no
  main leader at the moment it would go, it stays owed for the next one.

  Both are records: the main leader does not relay them (it acts on them
  only as `answered_next` asks). Nothing else
  of the work is copied to it — not the forks' summaries, not the
  master's instructions to a member or to a fork, not a task closed by `done = "self"` or dropped (the
  log says it). None of those carried an anomaly of DevHub's: a fork that
  fails is said as it was (below, and the アプリ内通知).

- **`devhub.init`** at its start (`init_prompt`), to the main leader itself.
  If DevHub's current version differs from the one recorded at the last start
  or there is no record, init asks the leader to review its skills, startup
  prompts, and related settings against the current DevHub. When both versions
  are known and differ, init also asks it to close DevHub bugs fixed in the
  current version. These instructions are also included with `--prompt` or
  a template that only uses `{EVENT_JSON}`.
- **A delivery whose fork could not start or broke** (held for the person
  first, `FAILED_HOLD_MS`), and a delivery DevHub could not fork (the
  setting off, no session yet).
- **What the person types** in its own conversation.

A gate check's answers are on the gates: nothing of it goes to the main
leader. Every fork gets the same charter as the main leader (role `fork`),
so the prompt cache is shared; only the gate checker has its own (`gate`).

### The main leader keeps room for its forks

A fork starts from the whole of the main leader's conversation. Near the
CLI's compaction line it would compact within a few words, and so would every
fork after it. So DevHub compacts the main leader itself (`/compact`,
`main/orchestrator/leaderRoom.ts`) between its turns, once its context passes
`ROOM_SHARE` of the line: the smaller of the model's window and
`CLAUDE_CODE_AUTO_COMPACT_WINDOW` in `[orchestrator] env`. Forks at work go on
as they are, and the leader's memory is given again after it. Not while the
mode is off, in direct talk, or while the leader is at work; one that did not
come about is not asked for again until the conversation has moved on.

### The leader's words the master does not read

The master reads the board — escalations — and the main leader's replies
to what they type to it; nothing else of a leader's conversation
(「リーダーがサラッとコメントしても気付けない。
それをすべてエスカレにしてほしい。なんとか仕組みで縛りたい」). A remark or a
question a leader turn ends with went nowhere: a fork's last words to the
log and the forks' list (`summaryLine`), the main leader's turn on
DevHub's own message (an answer's copy, the memory, a delivery it carried,
the person's board words it carried) to a pane the master does not watch.
So DevHub reads them (`main/orchestrator/leaderWords.ts`):

- **Which turns**: every fork's turn but a gate check's, before its fork
  is closed (`ForkPool`); every turn of the main leader's on a message of
  origin `event` or `person-words`, once over (`RouterWords`, seen at work
  in this run). Never a turn on what the person typed to it (`person`),
  nor one started by a command line (a `/compact`).
- **One `quick_text` step** (`unseen_words_question`) reads its last
  words: `YES` — they hold a question or a request that waits on the
  master and was not raised — or `NO`: anything else, a remark or a report in
  the master's direction included, and whatever is in doubt.
- **YES: the same leader is told, once** (`unseen_words`, 「システム: 」):
  the words, quoted, did not reach the master; what is for the master
  goes as an escalation (`escalation new --task T …`), written by the leader
  so it is on a task and reads on its own; else end the turn. A fork stays
  open for that turn (its slot and subject kept; `over` is told after it,
  so what it raises is its turn's) and closes after it, its summary both
  its first words and its reply. Its reply to the note is never read
  again; nothing is converted by DevHub.
- **A check that fails is a trouble DevHub raises** (`WordsUnread`,
  `unreadWordsReport`; never swallowed — words meant for the
  master may have gone unread): no usable `quick_text` profile, a reply
  neither `YES` nor `NO`, the step failing (its timeout included), or —
  read as `YES` — the note not taken by the leader. The turn closes as it
  would have, and `Troubles.raiseByDevhub` files a separate report (`origin:
"devhub"`, 「リーダーの言葉を確かめられない (…)」): which leader turn (the
  fork's key and label, or the main leader and the DevHub message its turn
  was on), why in Japanese, the words quoted (at most `WORDS_QUOTE_CHARS`),
  and that the master reads them there and acts on anything addressed to
  them. Beside the delivery's task when it is about one, else on a task of
  its own. Like every report DevHub raises it is read first
  (`trouble_reading`), and that reading failing is only logged — never
  another trouble.
- **One stands per cause** (its condition `unseen_words`, marked by the cause): a cause
  that fails every turn (no profile configured) raises one report, not
  one per turn; while it is open, a turn failing the same way is logged
  only, which the report says. Closed, the next such turn raises it again.

### The leader's memory

The master's decisions outlive the leader's conversation
(restarting the leader lost every 「基準」).
Modelled on Claude Code's auto memory: kept only when it will be useful in
future, small, given back whenever the conversation starts afresh or is
compacted, and the person's to read and edit (Claude Code's `/memory`).
`model/leaderMemory.ts`.

- **What is kept** (`TasksFile.lessons`): lessons, one line each (at most
  `MEMORY_LINES` of at most `LESSON_CHARS`: a page the leader reads whole, so
  nothing is ranked or left out), each with when it was written and the
  escalation it was drawn from. A lesson is drawn where the leader's stance and
  the master's answer parted — the leader proxy answered or went on by itself
  and the master judged the other way, or released as the master's what the
  master says the leader could decide. Agreement, common sense and the case's
  particulars are not kept; nor is any leader turn's proxy answer, nor a routine
  answer.
- **Who writes it: a `quick_text` step after the master answers**
  (`LeaderMemory.learnFrom`, the same one-shot step as the trouble reading). Not read
  at all (`lessonSkip`, logged): a leader turn's proxy answer, a question
  DevHub raised by rule (a usage limit, a browser handover, a permission),
  and the approving button alone (「完了」, 「すすめてよい」, 「通知を止めて
  よい」) with no words — any other answer to those is read. The question
  (`memory_lesson`, secrets scrubbed) gives the case — the screener's
  summary (else the title and a clipped body), who raised it, the raiser's
  recommendation, the screener's routing, the leader's release reason, the
  leader's last three proxy answers on the same task, the master's answer —
  and the list as it is, numbered. The reply is one line: `NONE`, `ADD:
<lesson>`, or `REPLACE <n>: <lesson>` (merging with a line, so lines do
  not repeat). The answers offered come from `memory_lesson_room`, or,
  when the list given is full (30 lines), `memory_lesson_full`: it says the
  list is full and asks for a line no longer needed (or one to merge with)
  to be replaced — only `NONE` or `REPLACE` then, and an `ADD` does not
  read. The cap stays: nothing is dropped to make room.
- **A reading that failed** (`TasksFile.lessonFailure`): a reply that does
  not read (an `ADD` to a full list among them), a failure, no reply
  in the step's time (`withinStep`), or no usable `quick_text` profile — logged,
  nothing learned, and recorded as the last failure: when, the escalation
  read, and why in Japanese. The person's view of the memory shows it as
  one line under its hint (「前回の教訓の読み取りに失敗しました (16:50、!42
  の答え): …」) until a later reading reads (`NONE` included), which clears
  it. Never a notification, a report or an escalation of its own. Readings
  run one at a time, each reading the list as the last left it; a rewrite
  of a line the person changed meanwhile, a duplicate, or an add to a list
  the person filled meanwhile is logged and not made (the reading itself
  read). Never awaited by the answer; a reading in flight is lost with a
  restart. The person's other decisions (words to the leader, a member's
  conversation) are not read: DevHub cannot tell the leader's stance there.
  The answer to a question a leader turn already answered cannot be given
  (the board is closed to it): the person tells the leader in words.
- **The person's view** (「リーダーの記憶…」 on the command line,
  `orchestrator_memory`): the Orchestrator screen, an editor at the board's
  top (the request composer's box) with the list as plain text, a line
  each. ⌘Return saves, Esc closes; deleting a line forgets it, editing one
  rewrites it. The board carries the text, its digest and the last failed
  reading (`OrchestratorBoardWire.memory`); a save made on a list that changed
  meanwhile, more than 30 lines, or a line over 150 characters is refused
  in words.
- **The leader's verbs**:
  `devhub --tell memory show` reads the list, a numbered line each;
  `memory edit <n> --text <line>` rewrites line n and `memory forget <n>`
  forgets it, through the person's same save (a list that changed between
  the read and the save is refused). The leader's (the main leader, a fork)
  and the master's (a caller that is no agent); a member's is refused. The
  answer names the line as it was, so a number read from an older list is
  seen at once. The charter and `memory_head` say when: when the master
  asks, or when a line is at odds with a newer answer of the master's. No
  agent adds a line: only the `quick_text` step does.
- **When the main leader is given it** (`memoryCheck`, on its `contextKey`
  and the lines it was given; `TasksFile.memoryGiven`): a new session gets it
  after DevHub's first message (the start's `devhub.init`), never with the
  person's words; after a compaction, and after the list changed (the step
  or the person), it goes at the next pass as a message of its own
  (`memory_notice`, 「システム: 」, no reply asked) — not while off, in
  direct talk, before the session is known, or again in a context whose
  give the CLI did not take. An empty list is given only when it became
  empty. Recorded as given once sent, put back when the CLI never took it.
  A fork made while the main leader's context lacks it gets it in its
  first message too.
- **What is given** (`memoryGiving`): where
  the context lacks the memory — a new session, a compaction — the whole
  list; where it holds the copy given before (the same session, not
  compacted since: the one fact `memoryCheck` derives from the
  `contextKey` DevHub observes against the one recorded with the lines
  given), only what changed against that copy (`memoryChanges`, line by
  line: 追加, 削除, 書き換え 「前」→「後」, under `memory_changes`),
  whatever made it (the step's `ADD` / `REPLACE`, the person's edit, or
  several while off). A change that would take as many lines as the list is
  given whole. A record from before (a digest, no lines) does not read: the
  next give is the whole list.

### Waiting on background work

**Leaders.** The main leader, each fork and the gate checker run one pass and
end it: while one runs something long, the events behind it are not handled.
The charter says so (`NO_BACKGROUND_WAIT`, `backgroundWait.ts`): nothing that
takes a minute, in the foreground or the background, no `sleep`, polling or
waiting for a subagent; what is complex or has to wait is a task of its own
from its investigation on, with an agent assigned.

DevHub holds it (`LeaderWaits`). While a leader's session is `working` or
`background` it is read every half `BACKGROUND_WAIT_MS` for what it runs
itself (`runningWork`): the calls its turn waits on, and the background tasks
its CLI lists. Its subagents' own calls are not its.

- One that has run `BACKGROUND_WAIT_MS` (a constant like the other timings of
  the mechanism) since DevHub first saw it is **stopped**: the turn interrupted
  for a foreground call, the task stopped for background work. The session is
  told what was stopped, why (the queue behind it stalls), and to make such
  work a task of its own (`leader_work_stopped`). Told first and then stopped:
  a fork with words on their way is not over, so it reads them.
- Still running `BACKGROUND_WAIT_MS` after that (its CLI cannot stop it, or
  did not): DevHub files a 困りごと, one per session. A fork whose turn is over
  already is then closed as any fork whose turn is over, its slot freed; the
  main leader is left as it is.
- One at its prompt, waiting on the person, or in direct talk with them is
  left alone. Nothing of it is kept: after a restart the count starts again.
  Each step is logged.

**Members: illegal waiting.** A member may wait for what its
work needs, that runs now and ends by itself — a training run, a long build
or test run, CI, a workflow — in the foreground or the background, however
long. It must not wait for what stalls the task for nothing or never comes:
until tomorrow, for its own pull request's merge (a deadlock on itself), for
an answer nobody was asked for, on a dev server or a watcher. A member whose turn ended with only background tasks listed is
not working ("The loop": it holds no slot), but its task shows as 処理中
until the watcher finds nothing new in it, and `no_progress` is **not** said of it: whether what it left running moves
the task cannot be read off its status, so the watcher judges it, like a
turn in progress. One mechanism looks
at background work, every 10 minutes.

- **The watcher** (`waitWatch.ts`) judges **a turn in progress, or an
  ended turn whose background work is still listed** (`agentWatched`,
  `model/memberState.ts`): a member that has been so for a whole
  `WAIT_CHECK_MS`, and every interval after while it stays so
  (the count starts again once it has been idle with nothing running, or
  waited on the person). **An idle member with nothing running is never
  judged** — that is the loop's to nag — and neither is a turn waiting on
  the person (a pending permission prompt, or
  its CLI's question, AskUserQuestion). An escalation of its task, or an
  event in flight, does **not** exempt it: waiting inside a turn
  is never the member's to do. The latest 30 entries of its transcript —
  its words and each tool call compactly (command, foreground or
  background, status, how long it has run; `activityExcerpt`) — plus the
  CLI's background task list go to the `quick_text` purpose's profile (no
  usable profile: no check) with one question: NEEDED (a legitimate wait, as
  above), BACKGROUND (an illegitimate wait on background work: its turn runs
  just for that, or ended with it left running), FOREGROUND (one in a running
  call that only sleeps or polls), PROGRESS or UNCLEAR. **NEEDED is left
  alone** and judged again at every look, its transcript changed or not: what
  it waits for may have died. Any other turn whose
  transcript has not changed since its last look is not asked again (the
  excerpt carries how long each background task has run, so one that
  hangs is asked about again), and a member whose turn is over is the nag's
  from that look on ("Nagging: `no_progress`"); one that went idle with nothing running,
  or came to wait on the person, while the question was out is not
  touched.
- **On BACKGROUND or FOREGROUND, DevHub acts, then tells**, in this order:
  1. interrupts the member's turn, if one is running (`interruptTurn`).
     **It never stops background work**: the judge can be wrong (a CI run
     or a build that really takes an hour), and killing real work is worse
     than a wait;
  2. sends it one message (`illegal_wait`), what it saw first: stop
     waiting and go on with other work, or end the turn (the background
     work goes on), with which waits are right and which never end; one that
     was right after all goes on, the member saying what it waits for and
     until when; a wait that is the master's to decide is an escalation.

  Besides the person's own instruction ("The person's instruction
  interrupts"), this is the one place DevHub interrupts a member.

- **One outstanding at a time.** After the message, nothing is re-sent to
  that member until it has taken a turn on it and the transcript has
  changed since; then it is judged afresh. The message is a row of the
  ledger about the agent, its marks the transcript it judged, so a restart
  of DevHub does not send it again. Judged working, the row is over.
- **Waiting the same way again is DevHub's 困りごと, not a second
  interrupt**. Told once and judged BACKGROUND or FOREGROUND again
  on a moved transcript, the member is neither interrupted nor told
  again: DevHub files a trouble beside the task (not blocking: the
  work goes on; `wait_again <agent>`, one open per member, over once it waits no more) saying how it
  waits and why DevHub thinks that wrong (「…待っていますが、…ので、間違った
  待ち方だと思います」), with the transcript's tail as evidence, and tells
  the leader in a turn of its own, so the leader and the master check
  whether the wait is needed and DevHub's judgment wrong.
- **The last verdict is a reading, not the task's** (`WaitChecks.verdictOf`:
  verdict, agent, when, whether the turn was interrupted; gone with the agent
  or with DevHub, and judged again at the watch's interval), said by the commands that show the
  task (`task show`, `board`, `status`: 「待機判定: BACKGROUND 10:12 — 番を中断」)
  and logged (`wait check …`). No page draws it.
- **A check that fails is loud.** The question is a `quick_text` step ("quick_text steps", below: a one-shot CLI run on a
  bare profile, a GUI session of its own on any other). A question that
  fails — its run or session could not start, failed, had its message
  dropped, ended its turn other than completed, or gave no answer within
  `QUICK_ASK_TIMEOUT_MS` — or an interrupt that
  fails, is the task's failed act (`wait_check`, "A step that failed is
  tried again"): nobody is interrupted, the member works on, and the check is
  made again at its time, on the turn as it is then (the turn over, nothing
  is asked and the failure is gone). Failing on, it is the task's report,
  with why. The
  audit is the harness's: it corrects a flow that is wrong (a member
  waiting forever); only how its judgment is run is a session.
- Nothing is watched while the mode is off, except a pinned task's
  members, nor while the person is talking to the member directly.

### quick_text steps

DevHub's short text steps — the open escalations a worded answer touches
(`relatedPrompt`), the wait audit's judgment of a long turn (`waitPrompt`),
the reading of a report DevHub raised by itself (`troubleReadingPrompt`,
"困りごと", "A reading before the person is told"), the duplicate check of
an agent's report (`samePrompt`, "困りごと", "One report per defect"), the
lesson read from the master's answer for the leader's memory
(`LeaderMemory.learnFrom`), the reading of a leader turn's last words for the master
(`wordsPrompt`, "The leader's words the master does not read"), whether a
goal DevHub keeps for an Agent is met (`goalPrompt`; `docs/agent-gui.md`, "A
goal": without a usable profile no goal is started), and the
screener's verdict on a member's escalation (`screenerPrompt`, on its own
purpose `screener`: "Screening: the screener, then the leader"). Each is one
question, short-running, with nothing to keep between questions. How it runs
is the picked profile's:

- **On a bare profile: the CLI's own one-shot mode** (`main/orchestrator/oneShot.ts`,
  the argv and the reading of the output beside what a bare session is told,
  `main/agent/conversation/bareOneShot.ts`'s `oneShotArgs` / `oneShotReply`). One
  process per question, on this Mac (its CLI must be installed here, wherever
  the orchestrator's Workspace is), in DevHub's own folder for these runs
  (`<userData>/one-shot`): no pane, host, app-server handshake, row,
  injection queue or close, so nothing is left behind and the
  orchestrator's Workspace need not be open. The question goes in on stdin
  (never argv), the answer comes out on stdout:
  - Claude: `claude <profile args> <CLAUDE_BARE_FLAGS> -p --output-format json`
    (no tools, no setting sources, no MCP servers, no skills or slash
    commands, the one-line system prompt); the answer is the `result` of
    its last message of type `result`. `json` writes that message alone, or
    the array of every message of the run where the CLI's verbose output is
    on: `--verbose` among the profile's arguments, or `verbose` in the CLI's
    own `.claude.json`, which leaving out the setting sources does not leave
    out.
  - Codex: `codex <profile args> exec --skip-git-repo-check --ignore-user-config --json --sandbox read-only -c approval_policy="never" -c model_instructions_file=<the one-line prompt> -c <codexBareThread's overrides>… -`;
    the answer is the last `agent_message` of a completed turn.
  - OpenCode, Cursor and other ACP agents have no one-shot mode DevHub
    runs; a profile of theirs cannot be bare (refused on load), and a step
    that reached one would fail saying so.

  The profile is resolved as a launch resolves it (its command looked up,
  `[agents.<cli>]`'s defaults), with its environment and secrets as every
  program of it gets them (`profileProcess`: a key from the secret store,
  read by the launch script, never on the command line), and for a Claude
  profile of `[claude] accounts` on the account a new session of it would
  start on (`ClaudeAccounts.oneShotEnv`). Claude's API route (its key once
  the plan is out) is given to an Agent's own starts only, which a one-shot
  run is not: a pick
  that only has that route fails, saying so — add a profile with room to the
  list. Every failure says why: it could not start, it did not answer within
  `QUICK_ASK_TIMEOUT_MS` (the whole run; it is stopped), it wrote more
  than a short answer, it exited non-zero, its output said an error (the
  CLI's own words and the tail of its stderr), or there is no answer in its
  output (the types of the messages it wrote and how they start, without
  secrets, and what to check). Each run is logged with how long it took and
  its session.

- **On any other profile: a GUI session DevHub manages** (`main/orchestrator/quickAsk.ts`),
  as every agent is, with the CLI's own prompt and tools (and DevHub's
  skill) — slower and dearer. DevHub starts a GUI agent in the
  orchestrator's Workspace on the profile, with the question as its first
  message (origin `orchestrator`), reads the answer as the final text of
  that turn off its conversation (`quickReplyOf`, `turnWordsAfter`), and
  closes the agent. A turn that left something at work in the background is
  not the last: the answer is the text of the turn that follows it.
  `QUICK_ASK_TIMEOUT_MS` covers its start and its answer.
  It runs where the orchestrator's Workspace is open; with none open, the
  question fails, saying so.
- **One per question.** Either way, no question carries another's context.
  The profile is the step's purpose's first usable one (`PURPOSE_FALLBACK`:
  `quick_text` alone, no fallback; the screener's `screener`, then
  `quick_text`).
- **Always closed**. Every session DevHub
  starts for itself — a `quick_text` step on a profile that is not bare,
  the screener's likewise, a gate check, a delivery's fork — goes through one lifecycle
  (`main/orchestrator/ownSessions.ts`): made with the mark `purpose=<role>`
  (`quick_text`, `screener`, `gate_checker`, `delivery`) from its first
  moment (`create_agent`'s `meta`); closed when a step after that (its name,
  its first message, its launch) fails, and by the call that started it when that call ends — answered,
  failed, refused or timed out. A session is held by its call from its
  row's creation until that close; a row marked so that no call holds is
  closed (`ownSessionsToClose`) — at startup
  (no call outlives a restart: every such row the state brings back) and
  at a reaping pass every `OWN_SESSION_REAP_MS`, so a close whose
  stop failed (the row's 「後片付けの処理が完了しませんでした」) is asked for
  again until the row goes. The failure is said once per
  session and cause (with that it is being retried) and logged at each
  try; a row whose close is running is left to it. A one-shot run has no
  row, so none of this is needed for it.
- **Bare.** Mark the `quick_text` profile `bare = true` (`docs/agent-gui.md`,
  "Bare profiles"): no tools, a one-line system prompt, no settings,
  CLAUDE.md, MCP servers, skills or hooks, none of DevHub's instructions,
  and no session to start — the fastest and cheapest the profile's model
  answers. The prompts are the question alone. DevHub ships no
  `quick_text` profile.
- **Never a member's.** A bare profile has no `devhub` CLI, so an agent
  that works never runs on one: `profile list` marks it `member: no`, a
  start naming it for a task or from the orchestrator's side is refused
  (`memberProfileProblem`, "Choosing a member's profile"), and the gate
  checker leaves it out of its list, for a start and on the board alike
  (`workingPurposes`; a list of bare
  ones is as unset). For text-only members, the leader names a profile
  that is not bare and whose description says it suits such work
  (`docs/agent-gui.md`, "Bare profiles").
- **Where it is seen.** A one-shot run's CLI keeps its session (Claude's
  session file, Codex's rollout), and DevHub writes `purpose=<step>` (and
  `parent=<the orchestrator>`) for it in `session-meta.json`:
  it ran in `<userData>/one-shot`, not in a Workspace, so
  `devhub --tell session list --all --meta purpose=quick_text` finds it, and
  the Token Manager counts its tokens under its name (`quick_text`) by that
  metadata (`docs/token-manager.md`, "Who a session is"). It is never a row. A GUI session on a profile that
  is not bare is shown in the leader's conversation while it runs (as the
  gate checker is: "DevHub's own sessions are the leader's subagents"), named
  `quick_text`, and found the same way once closed; New Agent's earlier
  sessions open it, as an Agent of the person's own. Reopen Closed does not
  list it: nothing the person had open closed.
- **Failures** are each step's, as before: no usable profile, the step is
  skipped (the words kept as written, every escalation listed, no wait
  check, the screener `failed`); a question that fails or times out is
  logged and skipped for the summary and the pick, is the blocking trouble
  above for the wait audit, the screener's `failed` (the leader screens it)
  for the screener, and for a report's reading the report alerted as
  raised (logged, never a report of its own).

### Purposes: `[orchestrator.purposes]`

```toml
[orchestrator]
usage_limit_percent = 90         # a provider at or over this % of a usage window is skipped
worker_guide = """
残りが同じくらいなら Claude を優先。設計の判断が要る仕事は説明に「設計」とあるものから。
"""

[orchestrator.purposes]
quick_text   = ["codex-luna-bare", "claude-haiku-bare"]  # DevHub's quick questions
gate_checker = ["claude-haiku", "codex-luna-low"]

[[agent_profiles]]
id = "codex-luna-low"
display_name = "Codex Luna (low)"
kind = "codex"
args = ["-m", "gpt-6-luna", "-c", "model_reasoning_effort=low"]
hidden = true
description = "trivial text only: classify, pick, summarise. Poor at code"

[[agent_profiles]]
id = "codex-luna-bare"
display_name = "Codex Luna (bare)"
kind = "codex"
args = ["-m", "gpt-6-luna", "-c", "model_reasoning_effort=low"]
bare = true                      # no tools, a one-line prompt: DevHub's quick_text steps
hidden = true

[[agent_profiles]]
id = "claude-haiku-bare"
display_name = "Claude Haiku (bare)"
kind = "claude"
args = ["--model", "haiku", "--effort", "low"]
bare = true
hidden = true

[[agent_profiles]]
id = "codex-sol"
display_name = "Codex Sol"
kind = "codex"
args = ["-m", "gpt-6-sol"]
description = "implementation and careful review; slower on open-ended design"

[[agent_profiles]]
id = "claude-haiku"
display_name = "Claude Haiku"
kind = "claude"
args = ["--model", "haiku"]
hidden = true
description = "light bounded work with tools: checks, lookups, mechanical edits. Loses its way on large changes"

[[agent_profiles]]
id = "claude-sonnet"
display_name = "Claude Sonnet"
kind = "claude"
args = ["--model", "sonnet"]
description = "normal implementation and judgement"

[[agent_profiles]]
id = "claude-opus"
display_name = "Claude Opus"
kind = "claude"
args = ["--model", "opus"]
description = "design, hard investigation, deep review; costly for routine edits"
```

The person maps each fixed **purpose** — a session **DevHub itself**
starts, where no leader is there to choose — to an ordered list of
profiles (one id is fine too); each new session of that purpose starts on
the first profile usable now. DevHub fixes which purpose each of its
launches uses. **A member's profile is no purpose's**: the leader chooses
it at every start ("Choosing a member's profile", below). Each id must be
a profile shown as a GUI (Claude or Codex), refused on load otherwise, as
is a purpose DevHub does not have. A profile carries its own kind, model,
effort (Claude: `--model` / `--effort` in `args`; Codex: `-m` or `-c
model=…` / `-c model_reasoning_effort=…`) and `env`; what its `args` leave
out comes from `[agents.claude]` / `[agents.codex]`, as for every session
DevHub starts (`docs/agent-gui.md`, "Settings in the composer"). The
purposes (`PURPOSES`, `model/orchestratorPurposes.ts`):

| purpose        | used for                                                                                                                                                                                                                                                               | when unset or exhausted (`PURPOSE_FALLBACK`)                                          |
| -------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------- |
| `quick_text`   | DevHub's short text steps, each a one-shot CLI run on a bare profile ("quick_text steps", above; mark the profile `bare`): the escalations a worded answer touches, the wait audit's judgment, the reading of DevHub's own reports, whether a goal DevHub keeps is met | that step is skipped; a goal is refused (all listed, no check)                        |
| `screener`     | the screener: a fresh GUI session that reads a member's escalation first ("Screening: the screener, then the leader"); bare profiles are fine                                                                                                                          | `quick_text`'s list; none there either: the leader screens it alone                   |
| `gate_checker` | the gate checker: a short fresh session (not a fork) for a delivery made of `gate.check` only, that only says whether each gate is met; never a bare profile                                                                                                           | unset: the orchestrator's own profile; exhausted: the delivery is held (`no_profile`) |

A purpose only chooses the profile: what the profile is (its model, tools,
`bare`) is the profile's own setting, and no purpose changes it. There is
no `handler` purpose: every other delivery is a fork of the leader (below),
on `[orchestrator] model` / `effort`; and none for a member: the leader
chooses its profile at every start, and what a profile is good and bad at
goes in its `description`.

The leader — the main session and every fork of it — runs on
`[orchestrator] model` / `effort` / `env`. The gate checker runs on its
purpose's profile, and each member on the profile the leader named, with
that profile's environment.

**Choosing a member's profile.** DevHub does not pick a member's profile:
not by an order, not by a purpose, not by a default. The leader names it,
`--profile`, at every start (`agent new`, `issue assign`, a start for
`start_member` after 「閉じて開き直す」, a replacement), judging from two
facts `devhub --tell profile list` shows of each profile: its
`description` (what it is good and bad at, in the person's words) and what
its CLI's plan has left (each window's share left and its reset, from the
usage readout as last read: `left: 5-hour 84% (resets 19:20), 7-day 61%`,
`no plan limits`, or `not known`; and, when it cannot start a session now,
why and until when: `not usable now: 5-hour 96% until 19:20`). Each row
also says whether a member may run on it now — `member: yes`, or
`member: no — <why>` — by one rule (`memberProfileProblem`,
`model/startRules.ts`): not bare (a member on it could never
report), has a GUI (the orchestrator's side starts GUI agents only), not
at its limit now (`limited`: a window at `usage_limit_percent`, an agent
of its CLI stopped at its limit or a CLI 「閉じて開き直す」 left at its
limit, not installed or not resolvable here; usable through a paid route
counts as usable). DevHub checks the choice at the start and refuses,
changing nothing:

- a start from the orchestrator's side without `--profile`: the refusal says
  to choose the member's profile oneself, by what each is good and bad at and
  what its plan has left, followed by every profile a member may run on now,
  each as `profile list` shows it (the refusal is where the choice is made,
  so it carries what the choice needs);
- a profile that does not exist (the ids listed);
- a profile a member cannot run on now: why, and to choose another, with the
  same list.

The leader's start of a task's member is checked when it is typed and
again when DevHub carries it out from the run queue (`runStart`): a
profile that reached its limit while the start waited for a slot fails
then, as the leader's `start_failed`, and the leader chooses again. The
person's own starts are theirs: a start for a task from their terminal is
refused only on a bare profile, and their GUI Agent may start on any.
`agent resume` goes on with the agent's own profile (`--profile`
switching it is the same choice); a member that is open switches in place
with `agent restart <a> --profile <p>` (the same session and pane, a
profile of the same CLI only; its running turn stops with it; the CLI is
started in a host of its own under `<p>`'s variables, secrets and account,
on `<p>`'s model, a model chosen with `--model` before not carried over;
a stopped task member is resumed the same way), which the
leader may run on any member but one in direct talk, as `agent restart`. A member that hits its limit mid-run is
handled as before ("Usage limits"); the next member, after
「閉じて開き直す」 or any replacement, is again the leader's choice.

**The member guide: `[orchestrator] worker_guide`.** How the leader weighs
the two facts is the person's policy in their own words, `worker_guide`,
put into the leader's charter (section 14, `charterFor`). Unset: a short
built-in default (`DEFAULT_WORKER_GUIDE`: among the profiles marked
`member: yes`, the ones whose description suits the work, then the one
with the most left; never one described as poor at it). Settings has it as
a multi-line field (Member guide).

**Plan first is the skill's.** Whether a member settles a large change's
plan with the leader before implementing is no setting. The leader's instruction or
the team's skill asks for it; the `/devhub-member` skill says how
(raise 「方針: …」 as a plain question and wait), and the charter has the
leader answer it itself, never releasing it to the person.

**Every leader turn is a fork, but a gate check.** Each
delivery is a fork of the leader's session (Claude's `--resume …
--fork-session`), so it shares the leader's context, charter and kind. A
delivery made of `gate.check` alone goes instead to the **gate checker**: a
short fresh session on the `gate_checker` profile (any kind), with the
`gate` charter (`orchestratorCharter.ts`) and a minimal brief
(`gateCheckMessage`): say of each gate whether it is met (`task gate pass`
/ `wait`), nothing else (`sessionContext.ts` refuses every other verb).
Whether a gate is still right is asked in the plan review. Its answers are
on the gates; no summary goes to the leader.

**Codex's own fork.** Codex's app-server has `thread/fork` (`codex fork
<thread>` on the CLI): a new thread with the other's history, the other
left as it was. DevHub's Codex adapter starts a Codex agent as a fork when
its arguments have `fork <thread>` (the equivalent of
Claude's `--resume <session> --fork-session`); the parent's turns are drawn
as the fork's own, and a restart resumes the fork, never forks again.
The leader's deliveries fork only a Claude leader (`OrchestratorForks`).

**Usable now.** At every start of a purpose's session (never for a running
session, which is not moved) DevHub skips a profile whose provider (its
kind) is at its limit, and a member's start on such a profile is refused
(`limited`, above) — the provider:

- has a usage window at or over `usage_limit_percent` (90) until it resets —
  the Task Manager's readings: Claude's 5-hour and weekly from its usage
  reader and the stream's `rate_limit_event`, Codex's primary and secondary
  from `account/rateLimits/updated` and its reader. A provider that gives no
  utilisation counts only when it stops;
- has an agent stopped at a usage limit, until the resume DevHub scheduled
  (`limitResume.ts`), or a task waiting on that CLI's reset (`usage_limit`,
  "Usage limits"; a reset not known counts as a day), or a stopped member
  「閉じて開き直す」 closed, until its reset;
- is not installed (the reader's `cli_not_found`) or the profile cannot be
  resolved here (every profile checked at each leader turn's start).

**Subscriptions before pay-per-use.** The pick is made in two passes over
the whole chain — the purpose's list, then each fallback purpose's (the
table above):

1. **Subscription pass:** the first profile usable on its own plan, by the
   rules above. Claude's API key and extra usage do not count here.
2. **Paid pass:** only when no profile of the chain is usable on its plan,
   the first, in the same order, usable through a paid route — Claude via
   the API key (`[claude] api_switch` on, a key readable, the hard monthly
   limit allowing it) or Claude's extra usage (some left; not past a limit
   stop still ahead), the two in `billingChoice`'s order
   (`api_before_extra_usage`, [claude-billing.md](claude-billing.md)).

So with `gate_checker = ["claude-haiku", "codex-luna-low"]` and Claude's
plan out, a gate check starts on Codex's subscription; only with Codex out
too does it start on Claude via the API key (or extra usage). The
screener's fallback (`quick_text`'s list) is tried on its plans before any
paid route. A one-profile chain keeps its order: plan, then
API, then extra usage (`pickPurposeProfile`, `purposeUsability.ts`).

Overload and 429/529 errors that do not stop an agent at a usage limit are
not seen. Every switch is logged (`[devhub] orchestrator purpose
gate_checker: a -> b`), and the Orchestrator row's tooltip has a line per
purpose with its active profile now (`gate_checker: claude-haiku`; a fallback's
purpose in parentheses; `via API` or `extra usage` when the paid pass
picked it; `exhausted`). When no profile of the chain is usable, the
delivery is held (nothing starts) until the earliest known reset, else
five minutes, and one report on the tasks they are about ("One cause, one
report"; for what is about no task, the アプリ内通知 `orchestrator:no_profile`)
says which profiles are exhausted and until when, its 「再試行」 starting them
now.

A `hidden` profile is not offered in the person's New Agent pickers and
menus; the purposes and the orchestrator still use it, and `profile list`
shows it to the leader. In Settings, General has a list editor per
purpose (add, reorder, remove profile ids), and each profile its
description (説明).

**An example setup**: the `quick_text` step and the screener on a bare
Codex Luna at low effort with a bare Haiku behind it, gate checks on a
Haiku profile with Codex behind it, the leader on `[orchestrator] model`,
and every profile a member may run on described for the leader's choice —
what it is good at, what it does poorly — so that the leader can weigh it
against what each plan has left.

### The person's permission: `[orchestrator] permissions`

Claude Code's auto mode classifier does not take the charter or a skill as
the person's permission — they come from the system side — and refused the
charter's own work (`agent stop`, `agent new`, `escalation screen`) as
"Destructive or Unwanted Actions". So DevHub says the permission in the
person's place, from `[orchestrator] permissions` (a list of `devhub --tell`
command prefixes; the settings window's Orchestrator → Permissions shows and
edits it, and the default covers the charter's work: agents, issue assign,
escalations (screening included), tasks, gates, decisions, the board —
each verb by name, from its card: `unasked` in `model/verbCards.ts`). `agent
ask` is in it, for the leader's own members; of any other Agent it takes the
grant `ask_agents` as well ([agent-gui.md](agent-gui.md), "A question on the
side"). `agent
goal` (setting another Agent's goal, which then works on its own until the
goal is met) and `agent loop` on another Agent (sent to it until it is
stopped) are not in the default: the person adds one to the list to grant
it, and whether the default should carry it is the person's decision, left
open; until then the leader asks the person (or sets no goal). A list that
is in the file and cannot be read (not a list, or with an entry that is
never granted) grants nothing until it is rewritten, not the default, and
the notice says so (`docs/decisions/layout.md`, record 2, "A permission
that cannot be read is at its strictest"):

In the person's turn, a fixed text built only from the list
(`model/orchestratorPermissions.ts`, `grantMessage`), saying that the person
set it and DevHub puts it there for them, after the first message of every
orchestrator session DevHub starts — the main leader's start (`devhub.init` or
the start prompt), each fork's delivery. After,
not before, so a message that invokes a skill still starts with it.

Not as permission rules (`--allowedTools`): the devhub CLI also has dangerous
commands (driving the browser, among others), so the orchestrator still relies
on auto mode's classifier for every call, with the grant to go by.

Nothing irreversible is granted whatever the list says: an entry naming
delete, remove, rm, force, push, merge, release, deploy or publish is refused
by the settings and left out of the grant. The words
are those of the acts in `model/irreversibleActs.ts`, the one list of what
stays the person's to confirm (the charter, the screener's criteria and the
kinds of escalation read it). Some acts there no word tells (work on
production, spending, a change of permissions), and DevHub checks this list
alone, not the shell commands an Agent runs: beyond it the rule holds only
as far as the Agents follow what they are told.

### Requests: the board's +

`Cmd+Q +` ("Orchestrator: New Request…" in the command line and the
palette, which shows the screen first) opens a small composer at the
board's top — the conversation's box — for asking the orchestrator for
something. ⌘Return (or 送信) sends it, Esc closes it and gives the keyboard
back to the board. The board has no header and no + button: what it says of
itself (its counts, the run mode, GitHub) is in the window's status bar
(`docs/design-language.md`, "Status bar").

- **It makes a task at once**: a task whose title is the request's first
  line and which keeps the words as typed (`person.new_request`), a root of the plan
  (グラフ) straight away, with no deadline unless one is given later. There is
  no second kind of item to keep in step.
- **It is the person's words**: a `person.new_request` event, delivered at once as its
  own message (`%3 マスターからの依頼 (…):` and, on the next line, the
  text as typed) — in every mode, off included (what the person did), and never by saving's gates. One sent with no orchestrator running
  waits for one, and goes once it starts, as do the ones kept from before a
  restart or let go with a stopped orchestrator (a task's request without
  `sentAt`, set when the turn that carried it is over).
- **The orchestrator takes it from there**: `task edit` to retitle it, `task
link`, placing it in the plan (`--before`, `task deadline`, `--scope`),
  agents bound to it, `task done`.

## Modes

The **Full · Saving · Off** choice in the window's status bar, the command
line's **Orchestrator: Full / Saving /
Off** and `devhub --tell orchestrator mode [full|saving|off]` set one mode
(`main/orchestrator/mode.ts`; `orchestrator pause` / `resume` are `mode
off` / `mode full`). The mode is read in one place, by the loop's
`is_waiting()` and by `run_background`'s limits:

| mode       | the loop                                                                                                                                                                                                                                                                         | `run_background`                                                                             | GitHub                                                                                                         |
| ---------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------- |
| **full**   | every task                                                                                                                                                                                                                                                                       | `max_running`, `FORK_CAP`                                                                    | searched at its interval                                                                                       |
| **saving** | every task: saving differs from full only in concurrency                                                                                                                                                                                                                         | `SAVING_MAX_RUNNING`, forks `SAVING_FORK_CAP` (the person's words and screening: `FORK_CAP`) | as full                                                                                                        |
| **off**    | pinned tasks only, and the person's own words (an instruction, an answer they gave); no events recorded; leader turns other than the person's not sent and not kept (their rows stay due for the turn-on); the plan review and the timers off (a timer due while off is dropped) | as saving                                                                                    | as full: off pauses what DevHub does, never what it reads; its writes wait for the turn-on but a pinned task's |

- **Off pauses acting, not reading.** GitHub is read on its normal
  cadence in every mode, so the board, the tasks' states and their
  workflow steps stay current while off. What a reading would have DevHub
  do — start or nudge a member, a notice or news, an escalation, a write
  to GitHub (the blocked-by sync), a guarded move said — is held by
  the one gate the loop reads (`is_waiting()`, `ModeSwitch.holds`), as the
  condition it is, never queued.
- **Turning on** needs no catch-up of its own: the next pass reads every
  task as it stands (GitHub already current), records the events that
  hold then, and does what is missing.
- **A pinned task goes as in full in every mode** ("Pinned tasks").
- **Off at every launch.** The mode is not written anywhere — not
  `state.json`, not `orchestrator-tasks.json` — so DevHub always starts off: an
  orchestrator agent restored with its session costs nothing until the
  person turns it on. The pause was never persisted either, so nothing kept
  across launches had to stay. **Start Orchestrator** (the window's, or
  `orchestrator start`) turns an off one to full — starting one is asking it
  to work — and leaves full or saving as they are. The control works with no
  orchestrator running.
- **Off by itself at night** (`[orchestrator.auto_off]`, off by default;
  window 20:00–05:00 local). The person turns it off for the night and may
  forget; so at **every hour on the hour** in the window (20:00, 21:00, …,
  04:00), a mode that is not off goes off, by the same path as choosing
  Off. Each hour
  once: turned back on at 21:30, it stays on until 22:00, and goes off
  again then. It **never switches anything on**; the morning is the
  person's. A Mac asleep across an hour switches at the wake if the
  window still holds (`powerMonitor`'s `resume`: the hour it wakes in, not
  every hour it slept through). Launching, or changing the window, counts
  the hour it is in as done: the next switch is the next hour. The mode
  control shows 「21:00 に自動で Off」 beside it while it stays off, and
  its card the next hour it will; `orchestrator events` lists each switch
  as `mode.auto_off` (`noted`: a note, never delivered), and the log says
  `auto_off: the nightly switch`. `enabled = true` turns it on; `from`
  and `until` are `HH:MM`, `until` not included, and the window may wrap
  midnight (`from = "01:00"`, `until = "06:00"` does not).

**The automatic switch.** While the mode is **full** and any account window
of the usage readout — Claude's 5-hour or weekly (a per-model week, `7-day
Opus`, stops only that model and does not count; neither does any of
Antigravity's, each a pool of models), Codex's when it is read —
stands at `[orchestrator] saving_threshold` or more in its
current period, the mode becomes **saving** by itself, and a quiet toast
says why (「Claude の 5 時間枠が 82% になったため、Orchestrator を Saving に
切り替えました。」), what Saving changes and when Full comes back: a condition toast that hides by itself and
stays in the notification history, taken down when that saving ends.

- **Back to full** when every window is under the threshold again — it
  reset, or reads below — **only if saving was entered automatically**. A
  saving the person chose stays saving. A reading whose reset time has
  passed is the last period's and counts as under; DevHub also looks once
  at the window's reset, in case the readers are slow to say so.
- **Never out of off**, up or down: off is the person's.
- **The person's choice wins.** Choosing full while an automatic saving is
  in force holds full until every window is under again (the next crossing,
  after a reset, switches again). Choosing saving by hand makes it the
  person's: it no longer returns to full on a reset. Turning on as full
  from off while a window is over is saving at once, with the toast — as
  it would have been, had it been full when the window crossed.
- **Why a setting.** The threshold is the person's to choose:
  `saving_threshold`, in Settings ▸ General ▸ Orchestrator. `100` switches only on a full window.

## The row and the screen

- **The row** is the Sidebar's first, above Scratch. It ends with the number
  of open questions — escalations waiting for the person's answer, on every
  task — the one filled badge in the Sidebar.
  The orchestrator agent's status mark sits before it. The orchestrator agent is
  drawn on this row only, not under its Workspace.
- **DevHub's own sessions are the leader's subagents.** A session DevHub
  starts for itself (`purpose=<role>`: a fork, a gate check, a `quick_text`
  step, the screener) has one place on screen, the conversation of the Agent
  it was started for (`AppModel.parentOf`; `AgentSnapshot.parent`): the main
  leader, or the one there is now when that one is gone. It has no tab, no
  row in the Sidebar and no entry in a picker, the tab order or Reopen
  Closed (`listedAgents`); starting it, its work, its question and its end
  open nothing and move no selection. Selecting it (a `devhub:` link, the
  command line, a phone's address) selects its parent. Its parent's mark says
  it: 回答待ち while it asks, バックグラウンド while it works and the parent's own turn
  is over. A tab an earlier DevHub left of one is closed at startup. With no
  leader at all it is listed as an Agent of its own, and its pane opens when
  the person selects it. An Agent's child (`purpose=child`, `docs/agent-gui.md`,
  "An Agent's children") is shown so too, in its own parent's conversation. An
  Agent the leader starts for a task (a member, a
  helper: `parent` alone, no `purpose`) is not one of these: it is shown in no
  conversation, and has its row and its tab.
- **The row is its Workspace's row**, the way Scratch's row is Scratch's
  Workspace's (`AppModel.orchestratorWorkspaceId`, `orchestratorWorkspaceId`
  on the wire). The orchestrator's folder is never an ordinary row: its other
  agents — helpers the person or the orchestrator start there — are listed
  under the Orchestrator row, in their lanes (below, "The orchestrator's
  work in the Sidebar"), and its `+` starts one there. Selecting one shows its pane as usual. The
  Workspace is labelled `Orchestrator` (the window title, `workspace list`, the
  board's chips), takes no digit (`Cmd+Q 1` is still the first row below
  Scratch), and is walked by `Cmd+Q N`/`]` through its helpers only. Closing
  its last helper lands on the row.
- **Which Workspace that is** is read, never stored: the orchestrator agent's
  Workspace while one is assigned, else the open Workspace on this Mac at
  `[orchestrator] root` (main resolves `~` and symlinks and tells the model,
  `orchestrator_root_resolved`). Never Scratch. So a root that was already
  open as an ordinary row — persisted by the earlier design, or opened by
  hand — becomes the Orchestrator row's on startup with no duplicate, and
  `state.json` is unchanged (an older DevHub reads it as an ordinary row).
- **Changing `root` while one runs** changes nothing at once: the running
  orchestrator's Workspace stays the row's while its agent is assigned. Once
  it has stopped, the Workspace at the new root (if one is open) is the row's,
  and the one at the old root is an ordinary row again. An orchestrator
  started with a `--root` other than the setting is the same: its folder is
  the row's while it runs.
- **Its Workspace is an ordinary Workspace but for one tab.** The first
  tab of its tree is **locked** (`docs/decisions/layout.md`, "a locked
  tab"): exactly two panes, the board and the leader's pane. That tab is
  never closed and takes no pane. Every other tab of the Workspace is
  ordinary: its terminals, its Editor windows (`devhub <file>` in the
  root, a `devhub:file` link to a file there, a path in a task that no open
  Workspace holds), its browser views, its other Agents. Whatever would
  make a pane in the locked tab (the leader's `term run` or `pane split`,
  its browser, `show_page`) makes it in the nearest ordinary tab, or a tab
  of its own. Only the person's own press on a file link in the locked tab
  opens over the pane it was pressed in, and `<D-q>x` or `:q` shows the
  pane again.
- **Restarting it**: the row's right-click, while an orchestrator runs, has
  **Orchestrator を再起動** and **Orchestrator をクリーン再起動…**,
  and the command line has both (`orchestrator_restart`,
  `orchestrator_clean_restart`; `main/orchestrator/restart.ts`). Both first
  stop the forks at work; the loop's next pass asks again for what they
  were doing, from the restarted orchestrator: nothing is lost and nothing
  is sent to the main leader. 再起動 is
  Restart Session on the orchestrator agent (`orchestrator restart`): its
  CLI again with `--resume <its session>`, the same conversation. クリーン
  再起動 asks first (the window's quick pick, キャンセル first), since the
  conversation goes; then it is closed and
  a new one made in the same folder as the window's Start makes it, a new
  session, `devhub.init` delivered. The plan, tasks,
  escalations and gates are DevHub's and stay as they are.
- **Selecting it** shows its Workspace's tree on the locked tab: the board
  on the left, the leader's pane on the right, both ordinary pages drawn at
  their panes (`shell/pane/PageApp.tsx`; the tab is worked out from
  who leads, `model/agentSeats.ts`). `<D-q>h` and `<D-q>l` move between the
  two, the seam between them resizes them, and `<D-q>z` zooms one.
  Selecting the orchestrator agent any other way (a chord, `focus A`)
  selects the row. With no Workspace open at the root yet, the row shows
  the board and Start alone while main opens the folder (unselected), and
  the locked tab once it is there.
- **`Cmd+Q Shift+O`** (`toggle_orchestrator`, "Navigate: Orchestrator" in the
  command line, rebindable like every chord) goes to the screen, and
  pressed again there goes back to where you were — `Cmd+Q Shift+J`'s toggle
  for Scratch, with a way back of its own (`AppModel.togglePlace`). Both
  directions enter Back and Forward's history at once, as a click on the row
  does. With no orchestrator assigned it still opens the screen, which offers
  Start.
- Start opens `root` as the row's Workspace (nothing selected), so the
  orchestrator's skills and instructions are an editor click away.
- With no orchestrator, the leader's pane says so and offers **Start
  Orchestrator**, from `[orchestrator]` below (in `~/orchestrator` unless
  `root` says otherwise; the folder is made if it is missing).
- Back/Forward are unchanged: its helpers are Agents and its editor is a
  Workspace's, entered in the history as Scratch's are; an entry for one of them highlights the
  Orchestrator row as its own selection does.
- A restart opens on this row when it was selected, as on any other
  selection, whatever the mode: with no orchestrator it is the board and
  Start.
- **The window title** names what is being worked on, for time trackers
  (`main/shell/shellTitle.ts`): while the row is selected, the
  highest-priority task that is 処理中 — the first `processing` task of the
  board's own list, in the plan order — whatever the left pane shows. It
  moves with the board: a task starting or finishing, the priorities set
  again, a task retitled. A task above it that is not 処理中 (確認中,
  回答待ち, 待機, …) is skipped. Its Workspace is its newest bound agent's:

  | At work                       | Title                                                                   |
  | ----------------------------- | ----------------------------------------------------------------------- |
  | no task 処理中                | `Orchestrator — DevHub`                                                 |
  | a task                        | `payments · 本番DBマイグレーション承認 — Orchestrator — DevHub`         |
  | a task, Workspace on an Issue | `payments #123 · 本番DBマイグレーション承認 — Orchestrator — DevHub`    |
  | a task, Workspace on a PR     | `payments PR #130 · 本番DBマイグレーション承認 — Orchestrator — DevHub` |
  | a task with no agent          | `本番DBマイグレーション承認 — Orchestrator — DevHub`                    |
  | a helper agent under the row  | as any Agent: `helper — Orchestrator — DevHub`                          |

  The Workspace is that of the task's first open bound agent (by its usual
  label; not the Orchestrator's own), so the time lands on that project. That Workspace carries its Issue as everywhere else in the title
  — `#123`, `owner/repo#123` when the Issue is in another repository,
  `PR #130` on a pull request's branch with no Issue, nothing when none is
  known ([window-and-pages.md](window-and-pages.md#the-windows-title)). The
  task's title is put on one line and cut near 80 characters; no question or answer text is ever in the title. It follows
  every open, Back, Forward and tab, and the screen coming back as it was.

## The orchestrator's work in the Sidebar

```text
 Orchestrator        ✓ 1
   ▢ rounding-migration  #128              (回答待ち)
   ▢ investigate-500s   #131               (処理中)
     └ ◌ Claude
   ▢ review-517  PR #517                   (処理中)
   ✓ research          △                   (待機; a helper: its agent's row)
   ▢ docs-pass  要整理                     (待機; done; kept: the person's agent is in it)
 Scratch
 dotfiles  main
   └ ◌ Claude                   (the person's)
 notes  main
```

Under the Orchestrator row is what the orchestrator is doing, in one column
with no headings, ordered by the status of its tasks in the board's order
(`shell/components/sidebar/orchestratorLanes.ts`; the person: 「オーケストレ
ーターの下はステータスごとにグルーピングしない」). A row's mark and motion say
its status. The rest of
the Sidebar is the person's places, as before.

**What is there.** Two kinds of item:

- **its helpers**: the agents in the orchestrator's own folder, apart from
  the orchestrator agent itself (it is the row) and DevHub's own sessions,
  which are in its conversation;
- **the managed Workspaces.** _Managed_ is one flag, said of agents and of
  Workspaces alike (`Agent.managed`, `Workspace.managed`): the
  orchestrator's work is in it. There is no second notion — "opened by the
  orchestrator" is the same thing, and is how most Workspaces come to be
  managed. A Workspace is managed
  - when the orchestrator's side opens a folder that was not open —
    `devhub --tell workspace open` (a worktree included, for work with no
    Issue yet too) or `issue assign`, asked by the orchestrator agent or by
    an agent it manages (the `open_folder` intent's `managed`, applied by
    the coordinator only to a Workspace that open adds);
  - when an agent in it is put under management — `agent new --managed`,
    `issue assign --managed`, `agent manage`, a managed session resumed
    there (`AppModel.setAgentManaged`);
  - by `workspace manage W`, or the row's **Orchestrator で管理**
    (right-click, or `Cmd+Q Shift+M` with the row selected; also in the
    palette, `Cmd+Q :`). With one of its agents selected the same key is
    that agent's 「Orchestrator で管理」 ("Managed agents and Workspaces").

  Nothing the person does takes it out: the row offers 「Orchestrator で管理」 only
  while it is not managed, and the key does nothing on a
  managed one. Only DevHub takes one out, when its work is done and only
  the person's agents are left in it (below), **and its agents with it**:
  a Workspace holding a managed agent is managed, so leaving them managed
  would leave it where it was. Scratch and the Orchestrator row's own
  Workspace are rows of their own and never managed. The flag is kept with the Workspace in
  `state.json` (`managed`; an older DevHub ignores the key). A file written
  before Workspaces had the flag needs no migration: a Workspace in it
  holding a managed agent is read as managed (`hydrateModel`), so the
  orchestrator's existing worktrees are under the row at once. The
  `opened_by` key a short-lived DevHub wrote is dropped on load.

What that means:

- **The person's rows list only what the person opened.** A Workspace is
  among them when the person opened it explicitly — the Workspace picker
  (`Cmd+Q F`), Assign Issue (`Cmd+Q I`), or `devhub --tell workspace open`
  / `issue assign` / `agent new --branch` from the person's side (their
  shell, or an Agent of their own) — a fact kept with the Workspace in
  `state.json` (`pinned`, `Workspace.pinned`) and set by those paths only.
  A Workspace the orchestrator's side opened by itself (`workspace
open`, `issue assign`, a member's or fork's open) exists
  and works — the board, links and its panes are as before — but is
  not in the Sidebar unless it is managed (then it is under the Orchestrator
  row) or the person later opens it with `Cmd+Q F` / `Cmd+Q I`, which lists
  it. A `state.json` written before the fact was kept for every Workspace
  reads `pinned` as "not managed".
- **Every agent the orchestrator runs is under the Orchestrator row, and
  only there** (the person: 「オーケストレーターで動かしてるエージェントは
  サイドバーの下には出ない想定だった。ワークスペースと手動のやつだけしたに
  出る想定」). The person's rows list the person's agents only. Scratch is
  never managed, so an agent of the orchestrator's in Scratch is drawn in a
  Scratch item under the Orchestrator row, and Scratch's own row keeps the
  person's (`orchestratorItems`).
- **A managed Workspace stays under the Orchestrator row while it is open**
  — when its last managed agent closes or is taken out of management
  (DevHub's release of a terminal leaves the Workspace as it is), and when
  the person starts an agent of their own in it. It leaves when it is
  closed (the orchestrator's `workspace close`, or the person's), or when
  DevHub closes it or leaves it to the person once its work is done
  (below).
- **The person closes any Workspace they see, from either place**, as any
  other: the row's × (under the pointer), its right-click **ワークスペースを閉じる… /
  ワークツリーを閉じる…**, `Cmd+Q Shift+W` with it selected, the
  command line. Nothing about being managed or done holds it: the close is the
  Workspace's own (`closeWorkspaceOrWorktree`), asking first where it
  would lose something — an agent still running (the close confirmation),
  uncommitted changes in a worktree (the worktree's own question); a
  worktree's branch, pushed or not, stays in the repository.
  One exception, by reference: a Workspace the person opened (`pinned`)
  that the orchestrator holds too (`managed`) is held by both, so the
  person's close in the window lets go of theirs only — it leaves their
  rows and stays open under the Orchestrator row, with no question asked
  (`request_close_workspace`'s `byPerson`). It closes when the other close
  comes: the orchestrator's `workspace close`, DevHub's close once its work
  is done or once no agent is left in it (it is no longer among the
  person's rows), or the person closing it again from the Orchestrator row.
- **A managed Workspace holding the person's own agents is drawn in both
  places** (the person: 「オーケストレーター側にも通常のサイドにも表示されて、
  どっちのワークスペースもアクティブ状態表示」; `holdsOwnAgents` in
  `model/sidebarOrder.ts`): under the Orchestrator row with its managed agents
  only, in the lane those agents and its tasks give it; and among the
  person's rows, where a Workspace of theirs stands in their order, with
  only their agents (an agent not managed: one the person started). It is
  one Workspace, not a copy:
  either row selects it, and both show it selected while it is; an agent is
  highlighted on its own row, in the one place it is listed. Its terminal
  and editor are the Workspace's, the same from either row. The person's
  row has a digit and is dragged like any of theirs; its tree id is
  `own:<id>`, so `↑`/`↓` visit both rows. Main's walk (`Cmd+Q N`/`]`, the
  tab picker, `sidebarOrder`) visits the Workspace once, where it first
  stands, under the Orchestrator row. A managed Workspace with only the
  person's agents left is drawn the same way: under the Orchestrator row with
  no agents, and among the person's rows with theirs. An agent's own
  **Orchestrator で管理** moves just that agent to the Orchestrator
  row's side (its row on the person's side goes when it was their last). A Workspace with only managed agents is under the
  Orchestrator row only; one not managed is among the person's rows only.

**Which status.** Three places, in this order; each row says its own state in
its mark and tooltip. An item is
under the first that holds of the tasks its agents are bound to (for a
Workspace, also the open tasks one of whose bound agents ran there):

| place    | when                                                                                                                                                                         |
| -------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 回答待ち | one of those tasks is 回答待ち: an open escalation, or a trouble on it                                                                                                       |
| moving   | one is 処理中, 直接会話中, 確認中 or 放置 (DevHub moves it on; the △ says it is left), or one of its agents is at work (working, background, on a prompt, still being read)  |
| held     | one is 待機 or 未読, or one of its agents needs action with no task (stopped, bound to nothing: the △ says so), or nothing about it is open and it is not closed yet (below) |

**Done is not a lane** (the person: 「完了タスクは消して … ずっとのこって
いるので、消そう」). A managed Workspace that nothing about is open — its tasks done, or
none, and nothing about it needing action — is **closed by DevHub**
(`main/orchestrator/autoClose.ts`): once it has stayed done for
`WORKSPACE_CLOSE_DELAY_MS` (re-read then, so a follow-up the orchestrator is about to
start keeps it), closed as the window closes it.

**Its folder goes only where it is a worktree DevHub made for the
orchestrator's side and an agent of a task, open or closed, ran in it.** Who
made it is on the worktree itself: DevHub locks each one it makes, and the
lock's reason says when it was for the orchestrator's side
(`ORCHESTRATOR_LOCK_REASON`; `git worktree list --porcelain` shows it). Any
other folder is kept: the person's own checkout or worktree the orchestrator
opened, one it opened with no task, one made before DevHub wrote this down or
with a git that cannot lock. A kept folder is said in a notice with where it
is, those of one moment together.

In a worktree that goes, what is in it does not keep it (the
person: 「未コミットの変更があるといってもオーケストレーターやエージェント
が作ったものなのでいらんはず。サイドバーに出てないやつは削除して閉じよう」):
uncommitted and untracked files are the agents' leftovers and are
discarded, and the terminals end with them; unpushed
commits stay on the branch. A worktree git cannot read is not closed: what
would go with it is not known. `orchestrator events` says each:
`[workspace.auto_closed] app_12: 完了して 60 秒、閉じた; 未コミットの変更 2
件を破棄 (a.txt, b/c.ts); ブランチ 12-fix に未 push のコミット 2 件
(ブランチは残る)`, `フォルダ <path> は残した` for one kept (or
`workspace.auto_close_failed` with why, not tried
again while it stays done). What keeps it, drawn in 待機 with **要整理** on
its row and the reason in its tooltip (`board.tidy`), for the person to
close by hand: an agent in it at work, starting or awaiting an answer
(「エージェントが動作中」), text typed in its Editor and not saved
(「エディタに未保存のファイルあり（notes.md）」: an agent writes files, so
what a buffer holds is the person's, whoever made the folder; after a restart
it is what hot exit keeps, before the Editor is opened again; saved or
dropped, it no longer keeps it), a program running in a terminal the person
opened (「ターミナルでプログラムが実行中（vim）」, by the one rule of every
close, `docs/window-and-pages.md`, "What runs in a terminal"; ended, it no longer keeps it, and what runs in a terminal an Agent
opened never does), or the person's own agents in it
(「人のエージェントあり」), or the person having opened it too
(「人のサイドバーにある」) — a Workspace among the person's rows is never
closed this way (the person: 「人側のサイドバーに表示されているなら残し」),
and with no managed agent left it leaves the orchestrator's side
(unmanaged) and is theirs: kept while it is among their rows, closed (its
folder kept) a minute after its last agent has gone once it is not
(`docs/window-and-pages.md`, "What holds a Workspace open"). The sweep is
read again at every change of the window's projection, not only when the
board moves.

A managed Workspace whose work is not done is not held by being managed
either: once no agent is left in it and it is not among the person's rows
(「もうされてないなら閉じる」), it is closed a minute later, its folder kept —
a task whose stopped member ran there stays 再開可, its resume opening the
folder again. The orchestrator's own
`workspace close` is unchanged; one it closes first is simply gone.

**要対応 is a mark, not a place.** A task nobody moves, or an agent with no
task, wears the △ (the needs-action mark) on its row, wherever the row
stands: it is a flag on the work, not a fourth status, so a row does not
jump to another place because it needs action — `agentStates.needsAction`,
and the clause in its tooltip. Moving rows only for a
status change keeps the glide (below) for what the work is.

**Always shown.** The group does not fold: the Orchestrator row's items
are always drawn under it, and a Workspace in it is always open, its agents
under it (「オーケストレータがトグル式になっていて配下を隠せるようになって
いるが、これを廃止して常時表示にしたい」). There is no disclosure, no count
in its place and nothing kept about it. With nothing under it the row is
exactly the row it was: not expandable.

**In the rail.** Compact mode's rail draws the group row for row, so every
row stands at the same y in the rail as in the Sidebar it grows into under
the pointer (and as in the docked column): a hand that went for a row in the
rail finds it under it once the rail has grown. The Orchestrator row is its
mark, carrying the badge. An item is its mark, as a top-level row
is in the rail: an agent's status mark (spinner, check, unread dot), a
Workspace's icon; the orchestrator's own marks (⏳, △) are its tooltip's to
say there, as a top-level agent's are its tooltip's. Every one has the same
tooltip, the same click and the same keys as in the Sidebar (→/← walk),
and a lane change glides in the rail as it does expanded. `orchestratorLanes.test.tsx` ("the rail and the expanded
Sidebar") holds the rows and the stylesheets to it: the same rows in the same
boxes, and no rail-only rule that says anything vertical of a
row's boxes.

**What an item is.** A helper is its agent's row. A managed Workspace is
always the Workspace's own row, its agents under it, as anywhere in the
Sidebar — with one agent (almost every worktree the orchestrator makes) as
much as with several or none (`WorkspaceRow`). Drawn as its one agent's
row, the Workspace itself would have no row, and switching to its terminal would
select nothing the Sidebar shows (the person:
「子供一つしかなくてもワークスペース自体を省略しないで」). It is always
open, as every Workspace in the Sidebar is, and no other row in the
Sidebar ever stood in for its Workspace. Items wear no managed wash: where they are says
it. They are not dragged (their place is their status's); agents under a
Workspace still are.

**A lane change moves the row, calmly.** One rule each for the eye, the
keyboard and the pointer (`orchestratorGroup.ts`, `useSettledArrangement`):

- **It waits until it stands.** A change of lane, or a new item, is drawn
  once it has stood for `SETTLE_MS`: an agent that has just started
  reads idle, needs action and working within a fraction of a second, and a
  worktree is followed by its agent a moment later; none of that moves a row.
  An item that has gone leaves at once. The rows' own content (status marks,
  words, the badge) is live throughout. The board's first reading is drawn at
  once.
- **It glides.** The row goes to its new place by FLIP (`glide.ts`, 240 ms,
  the standard curve, transform only), and the rows between make room by
  the same glide; a row that passes over others (more than 64 px) dips to
  faint on the way so the words it crosses stay readable (opacity 1, 0.3,
  1). What arrives rises in (`--motion-rise`, 180 ms) once the rows making
  room for it have landed: until then its slot is empty. Only a change of the
  group's shape moves anything: the rail folding, a rename or a Workspace
  opened below are drawn where they land. Reduce Motion: nothing glides.
- **The pointer holds it back.** While the pointer is in the group and in
  use — moved within the last `POINTER_IDLE_MS`, or a button held —
  what is drawn is what was drawn: each item in the lane it stood in, a new
  one not yet. The change lands when the pointer leaves the group, or rests
  there 1.5 s with no button down. So a row is never taken from under a hand
  on its way to it, and a pointer left lying there does not hide a change.
- **The keyboard follows the row.** The roving tab stop is the row's id, and
  a row drawn anew in another place takes the keyboard with it. Nothing is
  held back for the keyboard.

**Keys.** The items are tree items at `aria-level` 2, a Workspace's agents
level 3. `↑`/`↓`/`Home`/`End` walk the rows drawn; `→` on the Orchestrator
row (or a Workspace) enters its first child; `←` goes to the parent. **Digits** (`Cmd+Q 1..9`) are
the person's Workspaces only, counted below Scratch as before: the
orchestrator's come and go, so a digit that pointed at one would point at
another a minute later. They are reached by the row, `Cmd+Q Shift+O`,
`focus`, `devhub:` links and `Cmd+Q N`/`]`, which walk them after the
Orchestrator row's helpers in the order they were opened.

## The screen: the board and the leader

The locked tab's first pane is the board: its tools (the request, the
mode, GitHub) over one page, the plan's diagram (`PlanGraphView.tsx`), with
a task's full page (`TaskPage.tsx`) pushed over it
(`shell/agents/OrchestratorScreen.tsx`). The leader's own
conversation is the pane beside it. There is no questions tab and no tab
strip on the board: the diagram is where a question is found (its node
glows, the status bar says 「マスター n」 and a click on that goes to the first
such node — "Going to a node" below) and answered — in its popover, or on
its task's full page. The folder's terminals and its Editor are ordinary
tabs of the Workspace.

The tab carries a lock mark in the tab strip. A key that would change
its panes (split, close, move, swap, rotate, detach) is refused and the
mark is emphasised for a moment; the same typed as a command is refused
in one sentence (`docs/decisions/layout.md`, "Two constraints said on a
node"). The new-tab key works as anywhere.

1. **グラフ** — **the plan drawn as a diagram** (`planGraph.ts`): every
   open task and every gate, as nodes, with a line from each to what comes
   after it; done tasks are gone from it, and a met gate is deleted from
   the plan.
   - **Left to right.** The first column is the roots — what can be
     worked on now: a runnable task, a gate being waited on. Right of each node are the nodes that depend on it;
     each node sits in the column of its **longest path from a root**, so a
     join sits right of the deeper of what it waits on. A plan's depth is
     a few columns and its breadth many roots, so the roots grow
     **downward**, and the wheel scrolls through them.
   - **The roots are the one ordered column** (the person: only the
     ranking is fixed). Top to bottom: the tasks purely by their place in
     the plan order (descending priority, every open task's — not by the run
     queue, nor by what each is doing: a working, an answer-waiting and a
     queued task interleave as the order has them), then every gate below
     them, each by the highest-placed task it holds, so its line leaves
     near that task.
   - **The other columns are free**, laid out for the simplest lines:
     ordered by the **barycenter** of what they hang from, seeded from the
     roots (a sweep right, one left with the roots kept, one right again),
     for few crossings; then placed (the priority method, column by
     column): each item as near the median height of what it hangs from as
     the order and the gaps allow — pushed down from there, pushed up from
     there, and the mean of the two — so a chain is one straight line, a
     node's children sit around it, and nothing overlaps. Lines over
     several columns run through virtual points placed the same way. It is
     drawn at its own size, compact (nodes 156 × 60), and a plan longer or
     deeper than the pane scrolls — never scaled down.
   - **Lines.** Each leaves its source's right side and enters its target's
     left side at a point of its own, spread along the side in the order
     of the other ends, and ends in an arrowhead, so the lines into a join
     stay apart to the end. A line over more than one column gets a
     virtual point in each column it passes (Sugiyama's dummy nodes),
     ordered with the nodes, and runs through them in a gap between the
     nodes — never through one. Pointing at a node, or focusing it (Tab
     reaches gates as well as tasks), draws its lines in and out in the
     accent and steps the rest back.
   - **The counts** are in the window's status bar (`OrchestratorSummary.tsx`):
     マスター, how many tasks wait on an answer; メンバー and リーダー, what
     runs of its limit (`2/2`), how many are queued in the tooltip — the one
     place `run_background`'s limits show. Each node says its state ("What
     the board shows") in its head, never a place in a queue.
     The popover and `task plan` say it whole. A node shows two flags beside its state; more are a count
     (「+1」) whose tooltip, like the node's label, says them all — never cut
     mid-word.
   - **A node at a glance.** Its number and title; its state, as a word in
     its colour (the node has no coloured edge: the word says it) —
     回答待ち (the accent), 処理中 and 確認中 (the working colour), 待機
     (the waiting colour); a task with no state (a
     DevHub bug being repaired) shows no word; its flags — 予定超過 (a
     gate past its expected time: "The plan"), 間に合わない or 期限超過 (late or
     overdue), in the danger's colour, and these three alone also draw the
     node's own edge in it; 遅れ気味 (behind), as a warning; 「キュー待ち」 first, quiet,
     on a task 処理中 held for a run slot, its state word
     then quiet too ("What the board shows");
     and its deadline or latest finish with how far off. **A gate** is a pill on no
     ground (it is not work): its conditions, `by` its satisfier, when it
     is expected, 予定超過 past that. **A gate DevHub cannot check** (an
     `external:` one) shows its checks instead: when it was last checked
     and when the next is due (`確認 10:12 → 次 10:42`, `未確認 → 次 …`,
     `→ 次 確認待ち` once due); who satisfies it, when it is expected and
     what the last check found are on hover.
   - **Awaiting an answer** (回答待ち): a soft glow in the accent around
     the node — a blur with no spread, so no edge of its own and never a
     second line around it — and a ripple that leaves its outline and fades as it goes
     out, every 2.4 s — the one thing on the diagram waiting on the
     person. Every such node ripples in step (the phase is the page's
     clock), one calm beat rather than many. It only scales and fades an
     absolutely placed `::after`, ending 8 px out — inside the diagram's
     padding and the gaps between nodes — so nothing moves and the scroll
     box never clips it. Under Reduce Motion it does not run; the glow
     stays (`docs/motion.md`: a loop is what something is doing now).
   - **One edge, no rings.** A node's edge is a single line on the node
     itself; pointed at or focused (the keyboard's focus too), that line
     is the accent, 1.5 px, with a very soft shadow — never a ring standing
     off it. The precedence, the later winning: its own (a task's line, a
     gate's waiting ink); the danger's (予定超過, 間に合わない, 期限超過);
     pointed at or focused, the accent — it is the selection, as its lines
     are (the danger's flag still says the danger, and the edge goes back
     when the pointer leaves). The glow and the ripple are outside the
     edge, under any of these. The same rule is the whole Orchestrator
     view's: tabs, cards, question cards, pull request rows and buttons
     show focus as their own edge in the accent, with no gapped ring.
   - **A task node's main agent** is a pill on the card (its name; Enter or
     a click goes to that agent), in place of any date DevHub derived: the
     node says who is working, not when something was recorded.
   - **Off-screen questions**: a question awaiting an answer outside what the
     pane shows is marked at the edge it lies past (「↓ さらに N 件が回答待ち」, over the
     diagram, so nothing moves); a click goes to the nearest one.
   - **Going to a node** from a count in the status bar or an off-screen mark
     (`revealNode.ts`, one path for both; the person: 「スムーズなアニメーションで
     スクロールしてほしい。また、一回だけひときわ大きく拍動させてどれのカードかもっと
     わかるようにして」): the keys go on the node at once; the diagram glides
     to it when it is not wholly shown under the counts bar — its middle to
     the middle of what the pane shows there, as far as the scroll goes —
     the real scroll, 240 ms for a hop up to 480 ms for a long way, on
     `--ease-standard`, and a wheel, a press or a key in the pane lets go of
     it where it is. On arrival the node beats once: it swells to 1.12 and
     back (640 ms), far past the answer's ripple, drawn over its
     neighbours, and its edge goes to the accent with a brighter glow that
     fades back over 1.2 s. A node already in view beats where it is.
     Under Reduce Motion the scroll lands at once and the beat is the edge
     and the glow alone, with no swell.
   - **Every node opens a popover**: a click on a task node (any state —
     処理中, 直接会話中, 確認中, 回答待ち, 待機, 予定超過) or a gate, or Enter
     on it (in the tab order like every card), opens its popover over the
     diagram, which says all the task's page does (there is no button for the
     full view; a pane too small for it is filled by it). A
     `devhub:escalation` link opens the page, whose back link says
     「← グラフ」.
   - **A popover is the state of its entry, not a place of its own.**
     An entry keeps the
     popover the way a browser's entry keeps its scroll
     (`NavigationHistory.keep`; `placeView` is the place without it):
     **Back and Forward bring an entry back with the popover it was left
     with**, a task's page's ‹ (Back to the diagram it was opened from)
     included; opening, moving or closing one — Escape, a click outside,
     the node again, an answer sent — writes the entry on screen and is
     never a visit, so Forward stays; **Back with one open closes it and
     moves nothing else**, and its entry is left without it. The mouse's
     side buttons are Back and Forward over it, not a click outside. A
     `devhub:` link to a task still selects the row, as a navigation, with
     the node's popover open over the diagram. The same holds for every
     popover on the diagram — a task's, a gate's, one with a question or
     a trouble in it. The tabs keep their own history as before.
   - **Popovers over the diagram**, one at a time, anchored beside the
     node (right or left of it, else below or above it, whichever hides the
     least of the diagram; scrolled inside when tall), absolutely
     placed so nothing moves, with the tokens' one-line edge — no ring, no
     coloured bar. Escape, a click outside or the node again closes it;
     the keys go into it, to the composer's field, and are the field's again
     after a press on its text; while nothing is written, ↑ ↓ PageUp PageDown
     there scroll the popover. On a touch screen, where the field would raise
     the keyboard, they go to a question's text, else to the first control.
     Escape gives them back to the node.
     - **A gate** (a click, Enter or Space): every condition **uncut**
       (`GateWire.conditions[].full`: a node's label and a line cut a long
       `external:`), its note, who
       satisfies it, when it is expected and whether it is past that, for
       an external one its last check and next, what is before it and
       what waits on it (each a button that moves the popover there), and
       the Issues and pull requests it names as link chips. Everything in
       a popover wraps — a long word, an unbroken URL — and the popover
       scrolls inside when tall; nothing is cut with an ellipsis.
     - **A task** (any but 回答待ち): laid out as the board's cards are —
       `%N` at the top left, then the title in full, and the pin at the top
       right (shown on hover, yellow once pinned). Its state once: its
       workflow Step in the state's colour (the node's), else the state's
       words; then its flags (キュー待ち among them, as on its node) and
       estimate (no separate キュー待ち or Pin row,
       no Before / After: the diagram's lines say those),
       its deadline or latest finish and risk, 要対応,
       its agents as pills (all of them, as in its view: the contact
       first, then the open ones, then the stopped; `shownAgents`), beside
       each the Workspace it is in, its card tree — the Issue's row, then its pull requests' rows —
       and its recent history (gates met, or deleted as empty).
       A Workspace's chip selects it as the Sidebar does (a deliberate
       move: Back returns to the popover); `t`, pressed outside the field,
       goes to the one the task's links open in.
     - **A 回答待ち node**: the same head, `%N (!M)` at the top left (no
       kind word); how long ago the question was raised stands beside its title,
       and where it came from under it; then its question **in full** — the
       whole body
       by the full view's renderer (背景, やったこと, 実行結果, 確認方法,
       決めてほしいこと, マスターに聞く理由, 推奨 …, with its pictures and code),
       the recommendation,
       the link chips and the Issue and pull request rows, and the task's
       own facts (as a task's popover has them, folded) — scrolled inside the
       popover (a keyboard stop of its own), with
       the choices and the answer composer together in the popover's foot
       ("The task popover's composer") while the question scrolls above
       it, so it is read while one types, and an option pressed with words
       or pictures written is plainly both (the popover closes once the
       answer went). The popover is up to 600px wide and as
       tall as the pane shows, placed right of the node, else left of it,
       else over it.

**The task popover's composer.** Every task's popover ends in one
composer, held at its foot (`.orchestrator-popover-foot`, sticky at
`--z-sticky`; on the phone too) while the rest scrolls above it — there
is no Instruct… button to find first:

- **No pending question**: the instruction about the task — the field
  「%N についての指示」, Send 「%N についての指示を送信」. Once sent it
  says 「送信しました」 and the field is empty for the next one; that stays said
  until the next is written.
- **A pending question** (on the task) — the **answer** is what the
  foot is for —
  the choices, then the field, Send 「!N に回答を送信」. There is no
  switch between answering and instructing, and nothing on screen tells
  them apart: with a question shown the field answers it, with none it
  instructs (the master's decision: what the field does follows from
  what is shown, so it is not said). To have the member go on instead,
  the person answers with words.

Both take **pictures** — pasted (⌘V), dropped on the field, or, on
the phone's page, chosen with the picture button — shown as thumbnails
over the field. A thumbnail is a button (Tab, Return opens it whole) with
a remove button of its own; removing one returns the focus to the field.
What the loop or the main process refuses (a picture an agent does not
read, too large, pictures on a CLI prompt) is said in the composer's
alert, and nothing is sent.

**A task's full page.** A link to a question
(`devhub:escalation/N`; a `devhub:task/N` link opens its node's popover), opens the task
in place over the diagram: its title and status, its card tree on rows of
its own — **its Issue first** (what the work is), with
repo#n, its title, Open or Closed (· 完了, 対応しない, 重複 when GitHub says why:
`stateReason`, read in the same search), its lane on the Project (「ほぼ完了」)
and its assignees; then the pull requests (title, state, CI, size) — click,
Enter and the right-click menu as a link's; its agents (a click
shows that agent, to talk to it directly; beside it, a folder and its
Workspace's name selects that Workspace), what it waits on and its deadline,
the person's request, then **each open
question** in full — drawn by the GUI conversation's own Markdown renderer
(code, tables, KaTeX math, Mermaid, SVG, Vega-Lite — whatever a chat answer
can show) — each with its own composer under it: free Markdown, ⌘Return
sends, and the question's options as quick replies, the recommended one
last and filled as the default answer, with no 推奨 tag on it
(`docs/design-language.md`, "The order of answers"; 「はい（推奨どおり）」
when it names no option). A question with no options and no
recommendation still has one quick reply, 「OK」 (`OK_REPLY`);
the person can answer it in words as
ever. Members are guided to give `--option` whenever the answer is a
choice (the member skill; the screener may suggest it in its reason, never
as a reason to send it back). Only the open questions
are drawn: an answered or withdrawn one is not shown anywhere (each open
question stands on its own, so none needs the past to be read). Esc (in a
composer, while it is empty), its ‹ or the mouse's Back button goes back to
the diagram; Forward opens again what Back left. A page and
a task are two pages of one stack: opening one pushes it in from the right
and going back reverses it (220 ms, transform and opacity only; under Reduce
Motion an instant swap). The left pane's width is the layout's and never
changes with what it shows — a wide code block or diagram scrolls or scales
inside it. Focus goes to the first composer (or the task) on open and back
to what opened it on return. Sending an answer (⌘Return, the send button or
a quick reply) goes back the same way when no question is left open on the
task; a send that fails stays, with the error and the draft. Jumping to an agent
or a Workspace from a task is a deliberate move (`reason: "explicit"`), so
Back (prefix+h) returns to the task.

The screen speaks one language, Japanese — the states, the counts, the chips
(選択肢 3, 推奨) and each page's empty line —
its states those of `--tell board` (処理中 is drawn 進行中, 未読 読込中). The modes' names
(Full · Saving · Off) stay English: they are the setting's own values.

The left pane is where it was left. Whichever way the Orchestrator row is
selected again — Back, its Sidebar row, `focus orchestrator` — the pane
shows the same task over the diagram, scrolled as it was and each
unsent answer still in its composer (per escalation)
(`shell/agents/orchestratorMemory.ts`). It is shown in place, without
sliding in again. A task that is gone lands on its page instead. A task
open is a place in Back and Forward of its own (`{ kind: "task", id }`,
`model/orchestratorView.ts`): opening one is an entry, Back from it is the
diagram as it was left — its scroll and popover included — and its ‹ is "up
to the diagram", which is Back when it was opened from the diagram
(`docs/window-and-pages.md`, Back and Forward). The diagram is a place too
(`graph`, its popover `{ kind: "graph", popover }`). This
is kept for the session only; a restart starts on the diagram, with the words
not sent yet in their fields (`docs/drafts.md`).

**An answer being written is the person's until they let it go**
(「エスカレのポップアップを開いているタイミング
で画面の更新が入るとポップアップが閉じたり入力が中断させられたりする」).
An unsent answer is kept with the question it was written to
(`shell/agents/boardDrafts.ts`), and while it has words or pictures it is what the task's
composer is about — in the popover and on the task's page alike
(`answerSubject`) — whatever the board says since: an update changes how
the question stands, never which one is drawn, so the same field keeps its
words and the keys. Main does not always wait for it: precedence holds a
question behind a trouble or a member's live request (it leaves the board
until it stands again), a running member withdraws an agent's question,
a condition settles, a phone answers. The composer then says so in place
— 保留中, 取り下げられました, ほかで回答されました — with Send off, the words
kept to copy, and 「書きかけの回答を破棄」 (a held one also 「あとで続ける」,
which keeps them for when it stands again). A draft ends only when it is
sent (at the click; a failed send puts it back) or the person discards it;
its question leaving the board lets nothing go. A task that ends with an
answer or an instruction unsent closes its popover, and main tells the person
(`sayLeftUnsent`), in the window and on each phone's page there is,
the words with it, also where only pictures were attached: how many, where
they are, `<userData>/devhub/unsent/task-<id>-<n>.<ext>` (one pasted was
nowhere but in the page), and for how long: `UNSENT_KEPT_DAYS`, after
which the next start removes them (`releaseUnsent`). One on its way when its
task ends is not unsent.

### The folder's terminal and files

They are the Workspace's own, in its ordinary tabs: `Cmd+Q E` on the row
shows the Workspace's Editor as on any Workspace, `show_terminal` its
terminal, `Cmd+Q c` starts an Agent in its folder, `<D-q>n`/`<D-q>p` step
through its tabs, the locked one included. `toggle_workspace_agent` has no
answer of its own on the row: as on any Workspace it goes to the Agent of
that Workspace the person was last in. A path in a task or escalation that
no open Workspace holds opens in this Workspace's Editor
(`openOrchestratorFile`), as a deliberate move.

### 待機: waiting in the plan

A task is 待機 when the loop keeps it waiting ("The loop"): a terminal agent
bound to it (ターミナルのエージェント: nothing DevHub can read, so the loop does
nothing for it, pinned or not; "The orchestrator's side starts GUI agents
only"), a predecessor not done, a gate before it not met, its workflow
state, its member's CLI at its usage limit until the reset ("Usage
limits"), or off. On the screen it
is a node of the グラフ, below what it waits on, with its deadline or
latest finish and its flags; its own view says in full what it waits on
(short and in Japanese: 「%7 の後」, 「#123 が閉じたら」, a gate's satisfier
after it) and its 期限, its own or derived. `devhub --tell board` lists them
(`待機 waiting (N):`; `--json` `tasks`, each with its `state` and why it
waits), each task's `plan` carrying its predecessors (`after`: ref, kind,
satisfied, short, words, title, by), successors, estimate, scope,
deadline, latest finish and risk; the board's
`plan.gates` carries every gate still holding something, and `plan.nextAt`
the plan's next moment. A waiting task's agents' rows wear an hourglass.

## Pictures, attachments and links

### Pictures

An escalation draws what a conversation draws — ` ```svg `, ` ```mermaid `,
` ```vega-lite `, ` ```html `, Marp, and local files as `![alt](path)`, also inside
a table's cells (a screenshot in a comparison table is drawn in place, at
most the cell's width, and opens large on a click; the conversation does the
same). A relative path is relative to the Workspace of the task's latest bound
agent, else the orchestrator's folder, and files are read with the
conversation's own embed readers on this Mac.

A **file path** in the thread (`src/a.ts:12`, in prose or inline code) is a
link when it names a file on this Mac under one of the task's folders,
looked through in order: each bound agent's own folder (its worktree, when it
is on this Mac) and its Workspace's, the latest agent first, then the
orchestrator's folder (`taskPlaces`). A click opens it in the editor of the
open Workspace that holds it, as a `devhub:file` link does; one in no open
Workspace opens in the Orchestrator row's Workspace's Editor
(`openOrchestratorFile`). Its right-click menu, and
every other link's, is the conversation's (`docs/agent-gui.md`, "A link's
right-click menu"), the task's and question's URL chips included.

**Typesetting.** The task view is typeset as a GUI conversation is: the
small space between Japanese and Latin letters or digits (`text-autospace`)
and trimmed full-width punctuation (`text-spacing-trim`), on the thread, the
request, the quick replies and the answer box —
`.conversation-typeset`, the conversation root's own rule — and off wherever
monospace is set. Its size stays the board's (13px), smaller than the
conversation's.

`escalation new` takes the local images (the pictures of
`model/pictures.ts`, told by their bytes) a body names into the
escalation's own folder,
`<userData>/devhub/escalations/<id>/`, and point the references at the
copies, the original path kept in the alt text — so an escalation still
shows its screenshots after the worktree that made them is gone
(`main/orchestrator/escalationFiles.ts`). Only files under an open
Workspace or the orchestrator's folder are taken (symlinks followed), at most
`MAX_FILE` each and `MAX_TOTAL` for a body
(`main/orchestrator/attachments.ts`); a reference that breaks a rule, or names a
file that is not there, refuses the command with the reason. Code spans and
fences are left alone.

### Attachments: screenshots from anywhere

`--attach FILE[=CAPTION]` on `escalation new`, `task done` and `escalation
edit --body` (any number; PNG, JPEG, GIF, WebP, AVIF, BMP or SVG, told by
their bytes, within the same limits) attaches a picture **on the machine the
`devhub` command runs on** — an SSH host or a container as well as this Mac.
The command reads it there and sends its bytes with the request (the `files`
round trip, `docs/devhub-cli.md`), so nothing in the app reads another
machine's disk. Each is copied into the escalation's folder and **placed in
the body by its file name**, `![画面](shot.png)`: it is drawn there, where
the sentence is, the reference pointed at the copy (an empty alt takes the
caption). Every attachment must be placed: one the body does not name (code
spans and fences do not count) refuses the command before anything is
written, naming each such file and the exact embed (`![説明](shot.png)`);
a name two attachments share is refused too. Nothing is listed under the
body: the task view draws an escalation's pictures only where its body
places them, with the conversation's own picture (a click opens it large in
the lightbox).

### Every body shows something

What an agent writes for the master — `escalation new`, `task done` where it
raises the `done` escalation (not where it closes at once), and `escalation
edit --body` — carries **at least one visual**, so the master sees the
situation at a glance rather than reading a description of it, or says that
words are enough.

**What a figure is for** is written once, in `model/figureGuide.ts`. A figure shows what words
show badly: where on the screen, what became what, how much, what overlaps
what and in which order, what touches what. A person who sees only the figure
gets the point. Its writer tests it by taking it away: if nothing is lost, it
was no figure, and boxes whose contents could be a bulleted list are written
as that list. Its form follows from what is asked, not from the tool:

| The question is about          | The figure                                                                                          |
| ------------------------------ | --------------------------------------------------------------------------------------------------- |
| a screen that changes          | the screenshots before and after, side by side, the changed place taken large or named              |
| a number, a measurement        | a chart: the unit on its axis, a line where the decision turns                                      |
| a choice between options       | one same example, drawn as each option would show it or do it                                       |
| order, a race, time            | a time axis with a lane for each thing that moves, the bad overlap marked                           |
| structure, what a change meets | the real parts (files, processes, data) by name, only those asked about, the one in question marked |
| a layout, a design             | a drawing of it                                                                                     |

It is said in full where it is needed: in the refusal of a body with no
visual, read by an Agent about to add a figure because it was told to. The
texts read long before that hold the rule alone (`VISUAL_RULE`: the leader's
charter, the help of `escalation new` and `task done`), the member's skill
the purpose and the time axis too.

**What counts** is a fact of form (`FigureKind.shows` in `model/figures.ts`,
the list the renderer's `previewKinds.ts` draws by): a picture file of this Mac
placed in the body (`![…](shot.png)`: PNG, JPEG, GIF, WebP, AVIF, BMP, SVG — an
attachment, a local image the body names, or one already in an
escalation's folder), ` ```svg ` (or ` ```xml ` that is one whole `<svg>`) and
` ```vega-lite `. ` ```mermaid ` is drawn wherever it is written and does not
count: it places the boxes and arrows itself, so a list in boxes takes no
thought of what to show. A picture from the web (not drawn until the person
asks for it), a table, a diff, an HTML page, slides and a Markdown preview do
not count either: they are words set out, and where they serve, words are
enough.

A body with no visual is refused (`Escalations.raise`,
`editEscalation`; the rule in `model/escalationVisuals.ts`, the Agent's refusal
in `main/orchestrator/escalationRefusals.ts`). The refusal teaches by itself:
what counts and why Mermaid does not, what a figure is for, the forms, the
example, how a picture is taken, attached and placed, and that none is a
choice.

**`--no-visual-appropriate`** says that words, a table or a quoted output are
enough for this question. It is a choice as good as a figure: one made to fill
the place only costs the master the reading of it. It is recorded on the
escalation (`noVisualAppropriate`, set or cleared by an edit's new body,
carried by `escalation reraise`) and shown to the master over the body:
「図なし（出した側が、文や表で足りると判断）」.
What DevHub raises itself, a forwarded question and a trouble are not held
to the rule.

**From a member.** Escalations are the members' own, so the member that
took the screenshot attaches it to the escalation it raises:
`escalation new … --attach FILE[=CAPTION]` (`main/orchestrator/attachments.ts`).
_Why the bytes go over the socket_: a member on a host has its file on the
host; the command is the one thing that runs there and can read it. There
is no separate store: `attachment add` and `--attach att-…` are refused,
saying so.

### Pictures with the person's words

The person's **instruction** about a task and their **answer** to an
escalation (free words, or an option with words or pictures added) take
pictures, and the agent they reach — the member, or a leader's fork —
gets them **as image blocks of the message**, the way a picture pasted
into a conversation goes (`main/orchestrator/personPictures.ts`):

1. **The page** sends each picture's bytes with the words
   (`PictureUpload`, `answerEscalation(id, markdown, choice, pictures)`,
   `sendOrchestratorInstruction(task, text, pictures)`); from the phone
   over the web wire as `{"$bytes": …}`, as the conversation's composer
   sends them (`ipc/webWire.ts`).
   Each picture is **placed in the words** by its file name, as an
   escalation's attachments are in its body ("Every body shows
   something"): the composer adds `![name](name)` on a line of its own as
   the picture is pasted, picked or dropped (a name no other picture of the
   message has: `image-2.png`), where the person moves it and says what it
   shows, and Remove takes the reference out with the picture
   (`model/escalationVisuals.ts`, `withPictureReferences`).
2. **The main process** refuses, before anything is written, a picture
   the words do not place or two pictures of one name, naming each and how
   to put it back (`unplacedPicturesRefusal`); then checks them as `--attach` is checked (by
   their bytes, each within `MAX_FILE`, and together within what one message
   to an Agent carries, `MESSAGE_PICTURES_BYTES`, naming what does not go in
   it; only what a CLI reads as an image:
   the page has made anything else a PNG, `docs/agent-gui.md`, "Images") and writes each **once** into the
   folder of what it is about: an answer's into its escalation's folder,
   `<userData>/devhub/escalations/<id>/answer-<time>-<n>.<ext>`, beside the
   question's own attachments; an instruction's into its task's,
   `<userData>/devhub/tasks/<id>/instruction-<time>-<n>.<ext>`. Never over a
   file already there. A task's folder goes once the task is closed, an
   escalation's once the store lets the escalation go ("Completion").
   The words that go point each reference at its copy
   (`![alt](<copy path>)`, `pointReferences`), so the agent reads where
   each picture belongs.
3. **The record that carries the words** holds the copies' paths, and
   nothing else does: `Task.instruction`'s words (`pictures`) and the
   answer's `person.answered` event. No bytes go into
   `orchestrator-tasks.json`; nothing keeps a second list. So the pictures
   wait wherever the words wait — the loop off, the members' cap, an
   instruction held behind direct talk, a restart of DevHub — and go when
   the words go: with a fork's first message, with the member's
   `agent-resume` prompt, or with the instruction typed into its run.
4. **At the send** the files are read again (`readPersonPicture`) as the
   message's image blocks; the words say 「マスターの添付画像 N 枚: このメッセージに画像として添付」.
   A copy that is gone fails the send loudly and the words stay queued
   with it (the Agents row shows the failure): words are never sent
   without the pictures they were written with.

The main leader's copy of the answer names the
pictures that came with the words (「添付画像 N 枚: <paths>」); the agent the
words went to is the one that looks at them.

**Refused, before anything is written:** pictures on an answer to a CLI
prompt (`permission`, `member_question` — what reaches the CLI is typed
words only) and on 完了 to a `done` question (nothing reads them
there); 直してほしい takes them. The composer knows
these too: with pictures attached a press of such an option says why and sends nothing, the pictures kept. A free answer needs
words (an option may be pressed with pictures alone: their references
are its words); an instruction may be pictures alone.

**Files dropped on the Orchestrator's page** are asked about as on an
Agent's (`docs/page-drops.md`): their paths as they are, copied into the
Workspace of the task whose composer takes them, or — when every file is a
picture — attached and placed as a paste is.

### Numbers: `%12`, `!12`, `#12`

One notation for a number, everywhere DevHub writes one — the board, the
Orchestrator screen's diagram and popovers, the escalation views, the
Sidebar, the CLI's output and help, and every text DevHub hands an agent
(events, injected texts, the charter, the skills, which tell agents to
write it so too; `model/numberNotation.ts`):

| written         | names                                |
| --------------- | ------------------------------------ |
| `%12`           | task 12                              |
| `!12`           | escalation 12                        |
| `#12`           | Issue or PR 12 of the context's repo |
| `owner/repo#12` | Issue or PR 12 of `owner/repo`       |

`task=12`, `esc=12` and 「task 12」 are not written any more. The CLI's
arguments take the number as they did (`12`, `#12`, `T12`, `task=12`) and
the sigil too (`%12` for a task, `!12` for an escalation; `agent resume
%12`, `--by %7`); its examples keep the bare number, since `!12` is history
expansion in an interactive shell. `DEVHUB_CONTEXT` stays `key=value`
(`role=worker task=12`): it is for programs, not people.

**Links.** The explicit one is Markdown's: `[%12 題名](devhub:task/12)`,
`[!34 題名](devhub:escalation/34)`, and an Issue's or a pull request's URL.
An agent that forgot is linked anyway: in drawn agent and escalation text
(the conversation's Markdown, an escalation's body, a fork's label, a
rule's words), a bare `%12` or `!12` is a link to the task (its popover
over the diagram) or the escalation (its task's page), through the same
navigation a `devhub:` chip takes (`shell/conversation/RefLink.tsx`); a
bare `#12` is the Issue or PR in the repository of the Agent's Workspace
or, on the Orchestrator screen, of the task's Issue and pull
requests, opened through the page's `openLink` (a Workspace's browser, `issueLinks.tsx`);
bare URLs are linked as before (`model/urlText.ts`). A sigil is a link
only as a word of its own — not run on from a letter, a digit or
`_ / . & @ # % ! -` before it nor into a letter, digit or `_` after it, so
`100%`, `a%20b`, `Wow!` and `!!12` are text — only in prose (never in
inline code, a fenced block or a command's output, where `%12` is tmux's
pane and `!12` the shell's history), and only when the number names a task
or an escalation the page knows: an unknown one stays plain text. Each is
a button with a link's role: Enter or Space follows it, right-click or
Shift+F10 offers 「開く」 and 「リンクをコピー」.

### Links: `devhub:`

A `--link` can say what it is: `--link URL=LABEL` (or `'URL LABEL'`, needed
when the URL has a `?`: a query's `=` is the URL's). The label is kept by
the link (`linkLabels`) and drawn on its chip, with the short form
(`PR pay#1234`) beside it. Labels are an escalation's: a task's only links
are its Issue and its pull requests, drawn as rows.

A task or an escalation (and any agent, in chat) links to places inside DevHub the way
it links to a web page: in `--link`, or as a Markdown link in a body or an
answer. The syntax is `model/devhubLink.ts`'s, each segment percent-encoded
as a URI component (`/` in a path excepted, `:` in a path as `%3A`):

| link                                               | goes to                                                                                                                  |
| -------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------ |
| `devhub:agent/<id or 4+ prefix>`                   | the agent (`select_context`)                                                                                             |
| `devhub:workspace/<id or name>`                    | the workspace (`select_context`)                                                                                         |
| `devhub:file/<path without its leading />[:L[:C]]` | the file, in the open workspace whose folder holds it: its Review tab followed beside one of its agents, else its editor |
| `devhub:task/<id>`                                 | the Orchestrator row, with the task open                                                                                 |
| `devhub:escalation/<id>`                           | the Orchestrator row, with its task open                                                                                 |
| `devhub:orchestrator`                              | the Orchestrator row                                                                                                     |
| `devhub:session/<session id>`                      | the agent running that session (resuming one stays `/resume`)                                                            |

For example `devhub:agent/3f2a9c1e`, `devhub:workspace/login-fix`,
`devhub:file/Users/me/app/src/a%20b.ts:12:3`, `devhub:task/12`, and in
a body `[失敗しているテスト](devhub:file/Users/me/app/test/api.test.ts:40)`.
`devhub --tell link agent A | workspace W | file PATH[:L[:C]] | task T |
escalation ID | orchestrator | session S` prints the canonical link (by id) for something
open, so nobody builds one by hand.

`escalation new` checks every `devhub:` link, in
`--link` and in the body: one that does not parse, or names nothing open (a
file outside every open workspace, or not there), refuses the command with
the forms that are valid. A `--link` is stored canonically.

They are drawn as compact chips — a glyph per kind and the place's live name
from the snapshot: the agent's display name and status mark, the workspace's
name, the file's basename and `:line`, `%12` (or `!12`) and the title — on
a hairline pill, unlike an underlined link out. A click is an explicit move
(`reason: "explicit"`, a place in Back and Forward at once) through the
intents the window has — `select_context`, the open-file routing
(`openLinkedFile`, which opens only a file inside the workspace named), the
board's reading view, as one move that selects the row with the task
open (`show_orchestrator_view`), so the link is one entry — and never reaches the system browser (main's
`openLink` refuses a `devhub:` URL). A link whose target is gone is
its text with a quiet 見つかりません, never a broken navigation. External
http(s) links open in the browser as before.

**A person copies one** from the Sidebar: an Agent's or a Workspace's row
menu has 「リンクをコピー」 (the canonical `devhub:agent/<id>`,
`devhub:workspace/<id>`) and 「Markdown リンクをコピー」
(`[<display name>](devhub:agent/<id>)`), and `Cmd+Q Y` / `Cmd+Q Shift+Y`
(`copy_link` / `copy_markdown_link`, also in the command line) copy the
same for what is selected — on the Orchestrator row, the task open over the
board (`devhub:task/<id>`), else `devhub:orchestrator`; nothing on Scratch,
whose folder is today's. Main writes the clipboard and says so in a quiet
toast that takes itself down (`DevhubLinks.copyDevhubLink`).

**And opens one from outside DevHub** — pasted into Slack, Notes or a
browser, or `open devhub:agent/3f2a9c1e`. The packaged app declares the
`devhub` scheme in its `Info.plist` (`CFBundleURLTypes`,
`scripts/darwin_bundle.py`'s `url_types`, added by `package-nightly.py`
only) and, as the default profile, claims it with
`app.setAsDefaultProtocolClient`; a source run (`DEVHUB_PROFILE=dev`)
claims nothing. macOS hands the URL to the running app as `open-url` (a
launch by link included, before `ready`); elsewhere a second launch's
command line carries it through the single-instance lock.
`main/shell/openFromUrl.ts` queues them until DevHub is ready and follows
them one at a time (`DevhubLinks.openDevhubUrl`): the window comes to the
front, and the link is followed by the same function a chip is
(`ipc/devhubLinkNavigation.ts`), so it is an explicit move Back returns
from. From outside, `devhub://agent/<id>` and a trailing `/` are read as the
canonical link (`parseExternalDevhubUrl`); inside DevHub `//` is still
refused. A link that does not read, or names nothing open, is one toast
(`link_unavailable`) saying why.

A link to an Agent that has been **closed** reopens it, directly, when it is
on Recently Closed and its session can be resumed — what the link asks for,
and undone by closing it again — through the same reopen `Cmd+Q Shift+T`
makes (`model/recentlyClosed.ts`, `closedAgentLink`; one closed with its
Workspace brings the Workspace back). A closed Agent's entry remembers its
id (`agent_id`) for this. Reopened, it is a new Agent with a new id, so the
pair is kept in `state.json` (`agent_aliases`) and the old link goes on
leading to it, across restarts and further closes. One that cannot be
resumed, or that DevHub no longer remembers, is said to be gone.

### Issue and pull request rows

**A pull request has a row of its own**, under the agent and link pills:
`owner/repo#n`, its title, Open / Draft / Merged / Closed, CI (成功 /
失敗 / 実行中), and the diff's size (`+120 −8`, two fields of the query
that already reads its review state, so free). What is not read yet is
left out, never guessed. The charter asks for the PR's full URL in
`## 確認方法` too: the row is the board's, the body is what the person
reads first.

**An Issue or pull request row is two lines** (`shell/agents/ItemRow.tsx`,
the same rows in the graph's popovers, the full task page and an
escalation; the person: 「ポップアップの issue と pr の前にアイコンを。改行
位置が悪くて詳細が右ですごい短く折り返してる」). The first: GitHub's mark
for the kind and state, inline before the ref in GitHub's colour (an open
Issue or PR green, a closed-completed Issue and a merged PR purple, a
closed PR red, a not-planned or duplicate Issue and a draft grey), then
`repo#N` and the title on one line, ending in an ellipsis with the whole
title as its tooltip. The second, from where the ref starts: the facts —
state, CI, size, lanes, assignees — one dot-separated line that wraps
between facts, never inside one. The whole row is still one click, Enter
and right-click target. `itemRowLayout.test.tsx` lays it out in Electron
at 280, 400 and 600px (no fact broken, never a narrow column, one line
from 400px up) and captures a popover light and dark into `.spike/layout`.

## Managed agents and Workspaces

Every agent carries one flag: **managed by the orchestrator** or not
(`Agent.managed`, a field of its own, not a metadata pair). Only a managed
agent must work on a task and is said as `agent.untasked` when it does not; the orchestrator
agent itself never is. The flag is set where the agent starts:

- **By who started it, not by a flag someone must remember.** An agent
  started from the orchestrator's side — by the orchestrator agent, a
  fork of it, any managed agent, or DevHub carrying out a start it held
  for a slot — is managed: `agent new`, `issue assign` and `agent resume`
  from there make it so whatever was asked. `--unmanaged` from there is
  refused: the orchestrator's side does not start an agent for the person.
  From the person's own terminal (no agent
  asking), `--managed` or `--unmanaged` is required as before, and is what
  it says (`--editor-only` starts no agent and takes neither).
- An agent an open task's record takes that is not managed — kept from
  before `--unmanaged` was refused from the orchestrator's side, or taken
  out by DevHub's own release — is put under management, on launch and
  every save (`adoptTaskAgents`): a task's agent is the orchestrator's
  work. `--unmanaged` with `--task` (on `agent new` and `issue assign`) is
  refused at the entry, from anyone: to put an agent on a task, use
  `--managed`; to keep it the person's, drop `--task`. A member that is
  still not followed (a kind DevHub does not follow) stands still and says
  so: the board row and `task show` read the task 待機
  (追跡外のエージェント), and it is given nothing until it is followed;
  then what waited for it goes once. Nothing else records who
  started an agent, so one the person started and no task binds stays
  theirs. A terminal is never managed, here or anywhere: see "The
  orchestrator's side starts GUI agents only". One that goes on with a
  task's session is still that task's agent, found
  by the session, and holds the task 待機 (ターミナルのエージェント). Who a task's
  record is, is one rule (`recordTakes`, `model/taskPresence.ts`): the agent it
  names; or, while that one is not open, an agent going on with the
  session the record resumes (its last, never an earlier one). The store's
  reading of who works, the adoption, the terminal that holds a task and
  the agents followed all read it, and so does every reading of a task's
  agents — its member's turns and questions, the limiter's busy tasks, a
  start's lapse (`taskTaking`, `agentsTaken`): an agent going on with the
  session before a save takes the record to it is the task's already. A
  GUI agent the rule gives a record is put under management on every save
  (`adoption`, `model/workAgents.ts`), and the record takes it at the
  next.
- `agent manage A` puts it under management later (it refuses the
  orchestrator). Nothing takes an agent out again (there is no
  `unmanage`). A task's agent is freed with
  `task unbind T A` — the task is another agent's — and the person who
  wants to talk to a member does it directly (direct talk). Only DevHub
  clears the flag: a terminal kept managed from before (on launch,
  `releaseTerminalAgents`), and a done Workspace left to the person
  (below).
- What a person starts in the window — New Agent (`Cmd+Q c`), the Assign
  Issue sheet — is not managed.
- **The person hands an existing agent over** from its row's menu,
  **Orchestrator で管理** (on a GUI agent not managed), where a
  Workspace's is, ahead of 「リンクをコピー」; or `Cmd+Q Shift+M` with the agent
  selected (`toggle_workspace_managed`: the selected agent, else its
  Workspace, the small thing first as `Cmd+Q X`, nothing on one managed
  already; in the command line as "Manage the selected Agent or workspace with
  the Orchestrator"). Neither is ever offered on the orchestrator agent
  itself, and main refuses it too; the page cannot ask main to take one
  out (`set_agent_managed` from the page is `managed: true` only). The flag moves as `agent manage` moves it — the agent's
  Workspace goes under management with it — and the orchestrator is told
  (below).

How the orchestrator names what it starts: "Managed agents", under "Tasks".

**Handing over is a takeover, not a flag.** `agent manage` is the
orchestrator's own word and tells it nothing; a managed agent with no task
would only show up as `agent.untasked` on the next batch. So the window's
「Orchestrator で管理」 sends the orchestrator **`person.manage_agent`**, a
message of its own, at once — the person's act, delivered like their words
(not inside `event_prompt`, not held by saving or by a turn):

    人がエージェント agent=a1b2c3d4 (API fix, ws=web, branch=fix/login) をあなたの管理下に移しました。devhub:agent/a1b2c3d4-…
    状態: idle。人からの最後の依頼:「ログインの 500 を直して」。どのタスクにも紐づいていません。
    引き取ってください: 中身を devhub --tell agent read a1b2c3d4 で確かめ、合う開いたタスクがあれば devhub --tell task bind <タスク> a1b2c3d4、なければ devhub --tell task new --title … で作って task bind a1b2c3d4 し、次の一手を決める。

— its name, Workspace and branch, its link, its status, the person's last
message to it (`agent read`'s, cut at 200 characters) and the task it is
bound to, if any. Off, or with no orchestrator, it waits: the agent is
`agent.untasked` on the board until the leader adopts it.

The same flag is said of Workspaces (`workspace manage W`, the row's
「Orchestrator で管理」): an agent
put under management puts its Workspace there too, and that is what draws
the Workspace under the Orchestrator row ("The orchestrator's work in the
Sidebar", above). `workspace list` says `managed`.

It is kept with the agent in `state.json`, and under its CLI session in
`session-meta.json` with its metadata, so a restart, `agent resume`, Reopen
Closed and `/resume` keep it. `agent list` and `session list` say `managed`,
`agent show` (and `--json` `managed`) too.

**In the Sidebar**, a managed Agent the person is in direct talk with stands
among their own rows (`orchestratorsAgent`), its row in a pale wash of the
accent — the orchestrator's colour — over its whole width
(`.agent-row.is-managed`, `--managed-tint`, light and dark), so the agents
the person started themselves are the plain rows at a glance; hover still
shows through it and a selected row is the selection fill alone. The tooltip
says it in words (「Orchestrator が管理」). Every other managed Agent is under
the Orchestrator row ("The orchestrator's work in the Sidebar"), with no
wash: the place says it. An Agent row also carries small marks after
its words (`AgentMarks`, off the board's `agentStates`), each said in words in
the row's tooltip:

- an hourglass — bound to a 待機 task ("%12 (待機): <title>");
- a warning (△), in the waiting ink — managed and needing action: its task
  is 放置, or it is bound to no task (「要対応: <clause>」).

So "stopped and fine" (hourglass) and "stopped and missed" (△) look
different at a glance. The tooltip also names the task it is bound to and
its status.

## Settings: `[orchestrator]`

What each key takes, its default and what it does is its declaration
(`model/configTables/orchestrator.ts`), which `devhub --tell skill --config`
prints. A file may hold:

```toml
[orchestrator]
model = "opus"                   # the orchestrator's own session (main leader, reviewer)
event_prompt = "/make-progress {EVENT}"
events = ["*", "!timer.*"]
max_running = 3                  # "Concurrency: run_background"
# worker_guide = """…"""         # your policy, in words ("Choosing a member's profile")
# [orchestrator.env]             # every orchestrator session's environment (main leader and forks)
# [orchestrator.purposes]        # the profiles of DevHub's own launches ("Purposes")

[orchestrator.auto_off]
enabled = true                   # off by itself at every hour on the hour in the window; never on by itself

[orchestrator.github]
projects = ["my-org/7"]          # their open items assigned to me are the population
# [[orchestrator.github.workflows."my-org/7"]]   # the workflow states ("Workflows")

[[orchestrator.timers]]
name = "sweep"                   # timer.elapsed carries it
interval = "30m"
```

**A lane means what a workflow's state says of it**, and nothing by itself: a
`waiting` state for a blocked lane, a `paused` one for a quiet lane.

**There is no orchestrator profile.** The orchestrator always runs Claude Code,
so of a profile only the command is needed, and that is your first Claude
profile's (`claude` with none). Its arguments are `--model` / `--effort` from
`[orchestrator]`, and its environment is `[orchestrator.env]` — a table, not a
fixed default, because what goes there (`CLAUDE_CODE_AUTO_COMPACT_WINDOW`, a
proxy) is the person's to choose and a profile's `env` was where they had it.
The profile of each agent the orchestrator's side starts is the one the leader
names with `--profile` ("Choosing a member's profile").

**The orchestrator's side starts GUI agents only.** The orchestrator, its
forks, the gate checker and its managed agents read, wait on and fork agents through the GUI, so a terminal
one would be work nobody can see:

- `agent new` / `issue assign` with a profile that has no GUI (a custom
  CLI), asked from that side, are refused, naming why and asking for a
  profile that has one. No flag chooses a GUI: every kind but `custom`
  starts as one.
- `agent resume` goes on in the GUI whatever the agent was (the CLI resumes
  every session as a GUI agent), and a profile with no GUI is refused.
- The orchestrator is always a GUI agent.
- Every `[orchestrator.purposes]` profile must have a GUI (not `custom`).
- The person's own starts are unaffected: a terminal is theirs to start —
  but never managed nor bound to a task. DevHub reads a GUI agent's
  conversation for what became of every word it gave (`model/turns.ts`,
  `turnReadable`); a terminal's screen says nothing it can hold a turn to.
  So a custom profile with `--managed` or `--task`, `agent manage` of a terminal,
  the Sidebar's 「Orchestrator で管理」 on one (not offered) and
  `task bind` of one are refused, each naming why and that the work goes
  on as a GUI agent (which does not carry the terminal's conversation
  over). Kept from before: on launch a managed terminal no task binds is
  taken out of management, logged (`releaseTerminalAgents`); one bound to
  an open task holds the task 待機 (ターミナルのエージェント), before every state
  but 完了 — nothing goes to it nor to the leader about it, and its screen
  working is not 処理中 — until it stops or is unbound. What could never
  reach it is refused at the door, saying why: `task instruct`, the
  leader's (or a fork's) `agent send` to it. Only the person is pointed at
  the terminal, which they type in themselves: their own `agent send` to it
  is refused too, as for every terminal agent (`unfollowedRefusal`), and
  what they type is not the task's instruction. Escalations on the task are as on any
  other: raised, shown, answered, withdrawn. Every answer
  goes to a leader turn about the task (the loop gives the person's
  answer even to a task the terminal holds, and nothing else), never to
  the terminal: the leader acts on it (tells the person, starts a GUI
  agent, re-plans); 「完了」 on a done report closes the task. An
  instruction kept from before stays, the board saying so (待機
  (ターミナルのエージェント · 保留中の指示あり)).

`root` defaults to `~/orchestrator`. The window's **Start** makes the folder
(and its parents) when it is missing; `orchestrator start --root` on a command
line never does, and refuses a folder that is not there.

`event_prompt` can invoke a skill: `"/make-progress {EVENT}"`; `{EVENT_JSON}`
may be added for a script.

**A template that invokes a skill invokes it every time.** The CLI expands
a skill's whole SKILL.md into the conversation on each invocation, so keep
the team's skill short: it holds domain knowledge only (lanes, where
things live, team conventions), never the procedures the charter already
gives (`/devhub-orchestrator`). The person's words never go through
`event_prompt`, and the default `event_prompt` invokes nothing.

The charter is not affected: it rides in the system prompt
(`--append-system-prompt-file`), sent with every request but cached, and kept
across a compaction; it is not expanded into the conversation.

Its default is `{EVENT}` alone: each line says
what it is, and the charter says how a batch of them is handled. The
person's words never go through it. `events` is a list of patterns over the
type — a type (`gate.check`), a family (`timer.*`) or `*`, each optionally
after `!` to take it out; the last pattern that matches decides, and `devhub.init`
always goes. The default is `["*"]`: every kind left is a signal. A pattern
naming a removed type (`RETIRED_WORDS` in `model/retiredWords.ts`, which
says what became of each) loads, is left out, and is said
once as a retired setting (`agent.*` is not retired: it holds
`agent.untasked`). A key that is gone is refused on load, saying what became
of it (`retired_key`: `REFUSED_KEYS` in `model/retiredKeys.ts`).
They are in Settings ▸ General ▸ Orchestrator and validated with every other
setting.

## The command line

Every verb is declared once, in `VERB_CARDS` (`model/verbCards.ts`): how it is
typed, what it is for and who is told of it. `devhub --tell help` prints them,
`devhub --tell help <verb>` one with what each argument is, and "Rule cards"
has the table of who is told of which. `--json` before a verb (`devhub --tell
--json task show T`) gives its answer as data.

A verb or a flag that is not there any more, or that an agent is likely to
guess, is refused by name with what to use instead: `RETIRED_WORDS`
(`model/retiredWords.ts`) and the decoys ("Named wrong turns").

`orchestrator start` opens the folder as the Orchestrator row's Workspace
unselected, starts the agent there unfocused, marks it
`role=orchestrator`, and sends it `devhub.init` (or `--prompt`). One
orchestrator at a time. That Workspace is addressed as **`orchestrator`**,
as Scratch is `scratch`, wherever a `<w>` is taken; `workspace close
orchestrator` is refused, as Scratch's is.

## The charter: what DevHub asks of the orchestrator

DevHub states how the orchestrator works, itself, at every start
(`main/orchestrator/orchestratorCharter.ts`, in Japanese); the team's
skill only adds domain knowledge and never restates or overrides it. Two
roles (`charterFor`): `fork` — the leader, the main leader and every fork of it
(one system prompt, shared for the cache) — and `gate`, the gate checker's
short brief. Each opens by naming the `devhub` command by the full path of
`/devhub`'s launcher (`<userData>/devhub/agent-skill/bin/devhub`,
`devhubSkillPaths(userData).cli`), as the skills do (`devhubCommandIs`), and
says `devhub` for it below: DevHub puts no `devhub` on an Agent's PATH on
this machine (the person's own install wins, if any), so a leader or a fork
told only bare `devhub --tell …` ran a command it may not have.
The `fork` charter says:

1. **Its role**: drive every item assigned to the person to closed or
   merged, by deciding who acts and handing it over. DevHub's loop drives
   each task ("The loop"); the leader acts when the loop asks it: screening
   an escalation, a notice (starting a member, a stall, a gate overdue…),
   a gate check, the plan review, the person's words.
2. **No hands-on work, ever.** Reading or writing code, CI logs, review
   comments or diffs in depth is the member's, with its own tools. The
   leader reads state (`devhub --tell --json status <subject>`) only to
   route.
3. **Forks.** A fork handles its one subject itself, to the end and
   without subagents, and ends with a 1–3 line summary for the log. The
   main leader is told none of it: only the master's answers to
   escalations reach it.
4. **The task model.** One task per piece of work, a node of the plan; one
   controlling Issue, pull requests under it; agents bound from the start
   (`agent new --task`, `issue assign --task`), every name given; the same
   work resumed on the same member (`agent resume %T`).
5. **Proxy judgement.** A member's escalation the screener hands on comes
   to a leader turn, which judges it from the report alone (no transcript):
   it answers for the master (following the leader's memory in its
   conversation) as the rule, and releases it to the board as written,
   with why, only when it must not answer it. Never raise one for lack of
   information, never send one back (the screener does), never change its
   kind. A member's CLI question is
   answered (`agent answer`) or forwarded (`agent forward`). It releases only an
   irreversible effect outside or a credential that needs a human (DevHub's own
   defect is a trouble); anything else, a member's 「方針: …」
   included, it answers itself. Notices are
   its own to act on; a notice it leaves standing comes back once, then
   goes to the person as a trouble.
6. **What it decides and what it asks.** Reversible: decided, on the
   person's past decisions, the easier to undo when nothing says.
   Irreversible, destructive or outward (`IRREVERSIBLE_ACTS`): the member asks the master (a plain question), the
   person decides.
7. **Completion is the workflow's.** A state gated by `approval` is
   entered with the person's `approval`; the work is declared done with
   `task done` where the workflow allows it (or with no workflow), and the
   person's 「完了」 closes it (or `task done` itself, in a state with
   `done = "self"`); a workflow that reaches a `done = "auto"` state
   closes the task itself. The leader never closes a task by judgement; `task
drop` gives work up.
8. **The plan.** Edges for order, gates for outside waits (with their
   satisfier, never the person), a deadline only where one is explicitly
   given (never a provisional one), estimates and scopes;
   the plan review every half hour, ending 「計画: …」.
9. **DevHub's limits.** A missing DevHub feature or a DevHub misbehaviour is
   a trouble (`devhub --tell trouble new`), never a change to DevHub. A stumble counts
   too: when a leader turn trips on how DevHub behaves, or gets a DevHub
   operation wrong even once (a refused verb, a surprise, a misread
   meaning), it does not just work around it — it raises it in that turn
   as a trouble titled
   「DevHub への要望: …」 (what it typed, what came back, what would have
   kept it from tripping), because one slip is the mark of something hard
   to understand or wasteful, and the next fork trips on it again. No
   waiting on background work: a pass ends; DevHub tells it when something
   changes.
10. **Team setup.** The cheapest setup that fits: one member for small,
    clear work; a review (a light one or one down to the design), asked of
    the member, who has a child of another model make it
    (`docs/agent-gui.md`, "An Agent's children"), only when the work
    warrants it; research,
    design and implementation split only for large or uncertain work. A
    member's profile is the leader's choice at every start, from `profile
list` (each profile's strengths and what its plan has left), weighed
    by `worker_guide` (the person's words), else a short default.

How it is given: Claude gets it appended to the system prompt from a
file (`--append-system-prompt-file`, beside the profile's own
`--append-system-prompt`) on the orchestrator's argv only
(`withOrchestratorSkill`). Claude reads only the last
`--append-system-prompt-file`, so a profile's own one is taken out of the
argv and its text goes first in the same file, then the charter; one that
cannot be read, or is not an absolute path, refuses the launch by its path.
The file is 0600, named by its text, under
`<userData>/devhub/orchestrator-charter/` (`writeCharter`): one text is one
file, so a leader and its forks read the same bytes, and it is kept while
DevHub runs because a session restarted on the same argv reads it again. At
DevHub's start, the files no running program's argv names (`ps`) are removed
(`sweepCharters`), except one a launch wrote or took since `ps` was read; a
launch writes its own again if it is gone.
The text is not on the argv because it is over 55 KB and a `worker_guide`
can add any amount: past tmux's command line and, at 128 KiB, past what
`exec` takes for one argument. A Codex GUI thread gets
it in `developerInstructions`. Members get `/devhub`, which tells them how
to raise escalations (what each carries, `--step` or `--event`, says what it
asks; a report
ready for the board as written, with evidence), when to ask with
an `approval`, when `task done` is theirs, and that nagging stops only when
they move the work, escalate, or wait behind a gate.

### Ephemeral tasks: a custom timer's own work

A custom timer's turn (`timer.elapsed`) may make `task new --ephemeral`
(refused anywhere else): routine checking the person need not see. It is
off the person's board and the Sidebar's task marks, has no workflow,
and its member raises escalations like any task's (shown on the board when
they reach it). `task done` closes it at once, with no `done` escalation.
It also ends itself when its work is done: once its member has worked and
stops (the pass judges it `quiescent` with its own `no_progress`) with no
escalation pending or drafted and no trouble open, DevHub closes it as
`task done` would, stopping its Agents, instead of nagging it through the
`no_progress` ladder. Only a member that ended its work normally ends it:
every Agent of it idle with its last turn completed
(`AgentRoundReading.lastTurn`), nothing stopping it (a failure, a usage limit) and
no 「再試行」 under way. Idle is the conversation's own word
(`conversationStatus`): an Agent with a command or a subagent at work in the
background, or with the end of one still to be told to it, is `background`,
and the task waits for the turn that follows (the step
`background`, with its bound). Whether that can be known is the CLI's
(`CliFacts.saysBackgroundWork`): Claude Code says when everything has ended; Codex
says it of its subagents only, and the others say nothing. So the leader's
words to a member of an ephemeral task on any of those end by forbidding
background work, with why (`leaderTo`, the text `ephemeral_no_background`).
A last turn that failed or was interrupted, a stop, or an Agent gone is not
the work done: the task stays, and its stop's report or the ladder takes it
as any task's. An escalation still open keeps it, and the ladder applies as
to any task ("Nagging: `no_progress`").

An ended Agent's pill (on the board, in a task's view or popover) opens
its conversation, read from its CLI's stored session without starting the
CLI (`readEndedConversation`; a Claude Code session — a Codex one needs
its app server, so the page says it cannot be read). Where the composer
would be, it says the Agent has ended and that sending needs it resumed,
and 「再開」 resumes it (`resumeAgent`, which says what is in the way when
it cannot). With nothing to go on with (`resumeOffered`), 「再開」 is not
drawn: 「新しいエージェント…」 stands in its place while the Agent's Workspace
is open, and nothing otherwise.

### DevHub's injected texts

Every fixed text DevHub injects into a conversation — the speaker
prefixes, the answers a member gets, the nudges, a fork's framing, the
screening line — is a named template (`model/injectedTexts.ts`).
`[orchestrator.texts]` replaces any by name; each takes only its own
`{PLACEHOLDER}`s, and an unknown name or placeholder is refused when the
settings are checked (`invalid_orchestrator_text`). The `/devhub-config`
skill lists every name with its placeholders and default. The charter and
the skills are not among them: the team's skill adds to those.

## `/devhub-orchestrator`: writing the team's skill

DevHub is the source of how the orchestrator works (the charter, above). The
team's own skill in `root` (say `/make-progress`, which `event_prompt =
"/make-progress {EVENT}"` may invoke) only adds what DevHub cannot know, and
is kept short. DevHub does not ship one, but it gives the orchestrator agent,
and no other agent, a brief guide to writing one: `/devhub-orchestrator`
(`main/orchestrator/orchestratorSkill.ts`).

- **What it says** (in Japanese): the charter already covers events,
  escalations, gates, the plan, delivery, and
  make-progress must not restate or override any of it. Put there only
  team knowledge: how lanes and columns map and which lane moves are
  allowed when; where things live (repos, boards, naming); team conventions.
  Do not put there event-handling procedures, escalation rules, model choice,
  delivery modes, fork or subagent instructions, or gate mechanics. Then a
  short interview, a draft shown before writing to
  `<root>/.claude/skills/<name>/SKILL.md` (plus an `AGENTS.md` pointer for
  Codex), and the `[orchestrator]` line to add — it never writes
  `settings.toml`.
- **Where it is**: rewritten on every start at
  `<userData>/devhub/orchestrator-skill/.claude/skills/devhub-orchestrator/SKILL.md`
  (`~/Library/Application Support/DevHub/…` on a Mac), beside `/devhub`'s
  `agent-skill`, naming the same `devhub` launcher.
- **How it is given**: when the agent being launched, restarted or starting a
  thread is the orchestrator — the one the row is assigned to, or the new
  agent `orchestrator start` (and the window's Start) is making — Claude gets
  a second `--add-dir=<userData>/devhub/orchestrator-skill` (and the charter,
  above), and a Codex GUI thread the charter and one more paragraph in
  `developerInstructions` pointing at the SKILL.md. Every other agent gets only `/devhub` (`isOrchestratorAgent`,
  `orchestratorSkill` in `shell/agentWiring.ts`).
- **From outside DevHub**: `devhub --tell skill --orchestrator` prints it
  (`--json`: `{ text, cli, skillFile }`) for an orchestrator DevHub did not
  start (Claude Desktop).

To get a make-progress skill, start the orchestrator and ask it:
「/devhub-orchestrator で make-progress を作りたい」. It interviews you about
the team's specifics, drafts, writes the skill into `root`, and tells
you the settings line.

## A recommended escalation template

Nothing in it is required: a member's report is free text ("Raising
one"). This is a starting point for the team's skill, for reports that
ask the person to decide. Escalate
only what cannot be undone, destroys or reaches others, or what agents
cannot do (a sign-in, a credential, access) — what can be corrected
later is decided, not asked (the charter's 6) — after the read-only
investigation (code, Notion, Slack) is done; when the facts are not enough,
send an agent to dig further instead. Each is read alone: restate the
background, say what each option leads to, never point at an earlier
question or the task's state. Write in the person's language, for an
engineer who does not know the system, the domain or the code: code
snippets, formulas, diagrams (Mermaid, SVG) and tables render as they do in
a chat answer.

```markdown
## 背景 — what this is about: all that someone new to the task, its history and progress needs

## やったこと — what has been done and found, and what the orchestrator decided on the way (a line each, with why)

## 決めてほしいこと — the one decision, stated as a question, with its options and what each leads to

## マスターに聞く理由 — what about it cannot be undone, destroys or reaches others, or why it is the person's own

## 推奨 — the recommended option, and why

## 確認方法 — a URL to try, screenshots placed where they belong (`--attach shot.png` and `![説明](shot.png)`) or a diagram, PRs and Issues as full URLs, a diff summary

## 回答の後 — what the orchestrator will have the agents do (optional)
```

```sh
devhub --tell escalation new --task 12 --step merge \
    --title "決済リトライのタイムアウトを 30 秒→60 秒にする修正をマージしてよいか" \
    --body - \
    --link "https://github.com/acme/pay/pull/1234=タイムアウト延長の PR" \
    --attach out/retry.png --attach out/staging.png=staging での再試行
```

with a body that places both where they are discussed, e.g.
`![本番相当での再試行](retry.png)` under 確認方法 and `![](staging.png)` (its
alt taken from the caption) beside it: an attachment the body does not place
is refused, and so is a body with no screenshot or diagram ("Every body
shows something").

The board shows the kind's buttons (「すすめてよい」 / 「直してほしい」); the
person can always answer in words, and the leader acts on them.
