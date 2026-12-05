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
loop first. Where today's code still differs, "Migration from the current
code" (the appendix) says what is kept, merged or deleted.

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
| メインリーダー   | the Orchestrator row's own session                                           | the router                                         |
| メンバー         | an agent that does a task's work                                             | the task's member, worker                          |
| タスク           | DevHub's internal ticket for one piece of work                               | `Task`                                             |
| エスカレーション | one question, raised on a task, answered once                                | `Escalation`                                       |

"fork" names the delivery mechanism only ("Forked turns").

## The loop

DevHub drives every task with one **level-triggered reconcile loop**. All
of a task's state lives on the task; each pass reads it and does what is
missing. There is no queue: nothing is handed from one mechanism to
another to be remembered, so nothing can be left behind.

```
for task in order_by_priority(tasks):
    if task.direct_talk: continue                    # the person talks with its member: held, never dropped
    if task.instruction: send(task, task.instruction)   # the person's or the leader's words go even while the member works, gated, and in off
    if task.escalation_answer and no leader turn for the task: answer(task)   # the person's answer goes to a leader turn, even while the member works, gated, and in off
    if its member's question and no leader turn for the task: ask(task)   # the question to a leader turn of its own, before anything else for the task; not in off
    if task.notices and no leader turn for the task: notify(task)   # DevHub's notices to the leader; not in off
    if task.is_working() or off: continue
    if task.events and a member: deliver(task, task.events)   # its ledger rows to the member: conflicts, comments, CI, review threads… — gated or not; a gated task's member is told it is not its turn yet
    elif task.escalation and not released: screen(task.escalation)   # a leader turn: once, its one retry, then it turns to the person (an alarm)
    elif task.is_gated() or task.escalation: continue   # a gate, like an open escalation, only stops the nagging
    elif no member: notice the leader: start one        # its one retry, then it turns to the person (an alarm)
    else: nag(task)   # 1st: "continue, or raise an escalation"; 2nd with nothing changed: the notice `stalled` → its one retry → the person (an alarm)
```

**When it runs.** On every change DevHub observes — a store change, an
agent's status, a GitHub reading, an answer, a time coming — and at least
every `SWEEP_INTERVAL_MS`. A pass is cheap and idempotent: running it twice
in a row does nothing the second time, because everything it starts makes
the task `is_working()` or clears the field it acted on.

**Before the tasks, in the same pass:** the completion evaluator
("Completion") closes every task whose workflow is complete, a task whose
workflow state is marked `drop` is dropped ("Workflows"), DevHub's
observations are recorded as the tasks' events ("Events"), the conditions
DevHub tells the leader about are recorded as the tasks' notices ("Notices
to the leader"), the escalations whose task moved are withdrawn ("One
escalation per task"), and the gates are looked at ("Gates in the pass",
below).

### What is on the task

Every field the loop reads is the task's own, kept in
`orchestrator-tasks.json`, so a restart of DevHub resumes exactly where it
was:

| Field | Set by | Cleared |
| --- | --- | --- |
| `instruction` | words for the member: the person's (its popover's composer, with their pictures' paths) and the leader's (`agent send` to the member, its answer to an escalation, an escalation sent back) | when it has been sent into the member's conversation |
| `escalation_answer` | the person's answers to the task's escalations and board rows, a list, oldest first: a later one never takes an earlier one's place | each when a leader turn about the task took it, the next one then |
| `escalation` | a member, the leader, or `task done` ("Escalations") | when answered, or withdrawn (its premise moved, or an hour old: "How long an escalation stands") |
| `nag` | the loop's nag (count, the condition's fingerprint) | when the fingerprint changes, something is delivered to the member, the person's answer goes to a leader turn, an escalation is raised, or work starts; never read back after a restart (a restart resets it) |
| `directTalk` (on the member's entry, `TaskAgent.directTalk`: since when) | the person starting to talk with the member directly: its pane's switch, or writing to it | when they end it: the switch off, or End direct talk on the board |

What DevHub tells about the task — its notices to the leader, its events
for the member — is not on the task but on **the ledger** beside it, each
a row about the task ("The ledger"), kept while its condition holds.

A field is cleared **when the words were actually delivered** — the agent's
CLI took them (its injection queue says it sent them), or the leader turn
took them — never when they were handed to something that might drop
them. A delivery that fails leaves the field as it was, and the next pass
tries again; one on its way is never sent twice. The person talking with
the member directly (`directTalk`) holds the member's deliveries and the
leader turns about its task (every field stays) until they are done; the
loop does nothing for the task meanwhile, nags nothing and raises nothing.
It is not an escalation: the task's escalation, if any, stays as it was.
Its end gives the leader the notice `direct_talk`, and tells the member
(DevHub's `instruction`).

### Each step

- **`order_by_priority`.** The plan order: open tasks by descending
  priority ("The plan"). A pinned task is not reordered; it is only exempt
  from the mode.
- **Off.** In the mode **off** a task that is not pinned is 待機 ("Modes"):
  only the words go — an `instruction` is sent and the person's
  `escalation_answer` given to a leader turn as in full (someone acted,
  and holding it would leave the work a step behind them). Nothing else
  is done for it: no events, no notices, no screening, no nag.
- **`is_gated()`.** True when an unsatisfied **predecessor** is before the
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
  CLI takes it at its next input point). The person's words go as their
  own message (`%N へのマスターの指示 (…):`), recorded in the decision log
  and copied to the main leader as a summary line; the leader's as the
  leader's. With no member, it waits on the task, and the leader is asked
  to start one (the notice names it); a stopped member is resumed with it.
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
  the member: a leader turn about the task (`human.answered`), with the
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
  waits on its escalation.
- **`deliver(task, events)`.** The task's events go to its member ("The
  task's member"), in one message, as a member's run. A stopped member is
  resumed on its own session with them as its first message (`agent
  resume`). With no member to resume, the leader is asked to start one
  (the notice names them), and they stay on the task until a member has
  them — for a gated task, until it is due. Delivered **gated or not,
  escalation or not**. To a **gated** task's member the message says
  first: 「まだこのタスクの番ではない。前のタスク (前提) を待っているだけなら
  エスカレーションは要らない」 — it may still raise one when the event
  warrants it. Starting the run puts the task back in progress, which
  withdraws its open escalation ("One escalation per task").
- **`screen(escalation)`.** A leader turn about an escalation a member
  raised and the leader has not judged yet ("Screening: the leader's
  turn"): it sends it back, answers it itself, or raises it to the board.
  It is the notice `screening` ("Notices to the leader") given by a turn
  of its own: sent once; a turn that ends with no verdict gets **one
  retry**; when that ends with none either, it turns to the person (a
  `devhub_bug` alarm, "Prompts and alarms: rows of the ledger").
  Never sent again and again: a leader that does not judge it is a DevHub
  bug or a design error, not a reason to send it once more.
  A member's question is the notice `question` on its task, given the
  same way by a turn of its own (`custom.member_question`): sent once, one
  retry, and when that ends unanswered the question turns to the person
  (a `member_question` prompt; not an alarm: only the master may know the
  answer). Its count is on the ledger, so a restart of DevHub does not
  send it a third time. **In off it is queued** (the owner's decision: off
  stops the work at a clean boundary — a member that asks has stopped at
  one): it goes to no leader, the task is 待機 (オフ · 保留中の質問あり),
  never 回答待ち with no one asked (回答待ち only for the person's own
  escalation beside it), and the popover says it is queued. Once the mode
  is on, the loop gives it as above. A pinned task is not off, so its
  question goes at once; a permission prompt is the person's in every
  mode. An escalation on the board
  waits for the person, and the loop does nothing more for the task — but
  it still delivers events, still gives an answer to the leader, and still
  sends an instruction.
- **Ask the leader to start one.** The notice `start_member`: start a
  member (`agent new --task T` / `issue assign … --task T` / `agent resume
  %T`), or end the task's need for one (a gate with its satisfier, `task
  drop`, `task done`). The leader names everything the member needs
  ("Managed agents"); DevHub cannot. If the turn ends with none of these,
  the leader gets **one retry**; if that ends with none either, the notice
  turns to the person as a `devhub_bug` alarm (a member that will not
  start is almost always a DevHub bug or a design error), and asks the
  leader no more until the person answers it. Never while a start of the task is accepted or
  on its way (`is_working()`): that is its member coming, and asking again
  would start a second. A start under the name one of the task's agents
  has (open or resumable) is refused: that is the same member twice;
  another role is another `--name`.
- **`nag(task)`.** The task has a member, nothing to deliver, no
  escalation, no gate and nothing running: nobody is moving it. The first
  nag tells the member to continue, or raise an escalation. The nag
  records the condition's fingerprint ("Nagging"). If the member's next
  turn ends with the fingerprint unchanged, the second nag is not sent:
  DevHub gives the leader the notice **`stalled`**. If the leader's turn
  ends with the task still stalled, the leader gets one retry, and then
  the notice turns to the person as a `devhub_bug` alarm (a stall the
  leader does not settle is almost always a DevHub bug or a design
  error). "No
  escalation" is one fact (`escalatedOn`): none of the task's escalations
  stands, in any state — waiting for the leader's screening included —
  no row about the task is on the board (a prompt, an alarm), and no CLI
  question is asked. A nag still waiting for its turn
  (`max_running`) reads it again when it goes, and is dropped if one
  stands by then. A report the leader sends back is withdrawn (its words
  go to the member as the leader's instruction), so it stands no more:
  the member is at work on them, and nagged only if it then stalls. The
  nag is cleared when something is delivered to the member, an
  escalation is raised on the task, an agent is bound to it, or the
  person writes to the member.

### Gates in the pass

A gate is a node of the plan, not a task, and the tasks it holds are
gated. So the pass also walks the open gates: one whose check is due (an
`external:` gate, every 30 minutes) gets a `gate.check` leader turn (all
gates due in one turn, the gate checker), asked once per slot while it
stays due — a row of the ledger per gate, so a restart in the same slot
asks nothing again; one past its expected time
gives the leader the notice `gate_overdue` on the first task it holds
(never an escalation: the leader drives the satisfier or re-plans, and the
plan review keeps the order right, "The plan review"). Everything else
about a gate DevHub reads itself ("Gates").

### Nagging

- **Only a member that finished a turn idle, with nothing pending, is
  nagged.** Words handed to the member (a start or resume that came up, a
  send its CLI took, an instruction) keep the task `is_working()` until
  its agent is seen at work since — or `HANDOVER_MS` (2 min) passes,
  logged, and for a start or resume with no agent of the task there
  said as a failed start (`start_failed`); words queued for it are not work, since the run's own stay
  queued until the round that sent them reports — so no pass nags a member before its first turn on them, nor
  resumes its session a second time. At most one start or resume of a
  task is in flight; a second is refused. A nag waiting for a slot is
  dropped if, when its turn comes, the member has escalated, or events,
  an instruction or the person's answer wait: those go first, and the
  next pass decides again. It is dropped too while words the member took
  wait to be seen at work (an instruction sent past the limit). Never a nag in the same pass as another
  delivery to the member.
- **The count resets** on any delivery to the member, an instruction, the
  person's answer, an escalation raised, a start, and a restart of DevHub.
- **No second nag on the same condition.** The nag that went with this
  fingerprint is the last: with nothing changed, the loop does nothing
  more for the member, and the notice `stalled` gives the leader one turn
  and one retry, then `devhub_bug` ("Notices to the leader"). Nothing
  re-arms the nag but the task moving (a new fingerprint).
- **The fingerprint** is what would show that the task moved: its
  substance (`premiseRev`), its cards' facts (state, head, checks,
  unresolved threads, lane, assignees), the member worktree's local
  `HEAD` (read by git when a turn of the member ends: a commit is
  movement), its workflow state, its gates and edges, and its
  escalations. Plan bookkeeping (priority, estimates,
  deadlines) and the member's own `workedAt` are not part of it, so a
  re-sort or the member's turn alone never re-arms a nag.
- **The texts** (`[orchestrator.texts]`): the first nag names the ways
  out — continue, raise an escalation of the kind that fits (`escalation
  new --kind …`), or, when the workflow state allows it, `task done` — and
  says not to end a turn to wait on background work.
- **`stalled`** is a notice to the leader ("Notices to the leader"): the
  leader tells the member something, starts another member, re-plans, or
  closes the task.
- **An ephemeral task** whose check is done reads the same way: its member
  is nagged once, then `stalled` brings the leader, who closes it (`task
  done`).

### Concurrency: `run_background`

Every agent run and every leader turn goes through one function,
`run_background(kind, task, …)`. It accepts the run at once and starts it
when its limit allows:

| kind                                           | limit         | full              | saving                                  |
| ---------------------------------------------- | ------------- | ----------------- | --------------------------------------- |
| a member's turn (start, resume, delivery, nag) | `max_running` | 5 (setting, 1–20) | 2                                       |
| a leader turn (fork)                           | `FORK_CAP`    | 3                 | 2 (the person's words and screening: 3) |

- **Nothing outside can observe the limiter.** Accepted-but-not-started is
  `is_working()`, exactly as started is: a task looks and behaves the same
  whether its run waits for a slot or not. No task state, no line to an
  agent, no refusal says "queued".
- **A pinned task** starts past the limit, and counts toward it.
- **One run of each side per task at a time.** `is_working()` already
  guarantees it for the loop's own runs. A leader turn and a member's turn
  about one task may run at once: the person's answer goes to the leader
  while the member works (the leader may need to stop or redirect it), and
  so does a notice about the task (`gate_overdue`, `stalled`, …). Only the
  person talking with the member directly holds the turns about its task.
- **One reply.** A start the leader types (`agent new --task`, `issue
assign --task`, `agent resume` with a prompt) is accepted at once and
  answered the same whether a slot was free or not (`started: DevHub runs
… for %T`); what it settles when typed (its worktree, its Issue's
  folder) is settled then, and only the launch waits. Its failure counts
  on the task (`Task.startFailure`) and gives the leader the notice
  `start_failed` (its one retry, then `devhub_bug`).
- **A restart of DevHub** forgets the runs accepted and not started (they
  are not task state). The next pass finds the task not working and does
  again what was missing. The notices' turns are counted on the ledger, so a
  restart neither gives the leader a third try nor forgets one.
- **Views of the internals may show it**: the グラフ header's counts
  (`Member: n/m of k · Leader: h/cap of j`), the Leaders row (`Queued: …`
  with why each waits), `orchestrator forks`, `task plan`'s first line.

### What the board shows

The task's state is read off the loop's own facts, by one function, and is
what every view and the CLI say:

| State | When |
| --- | --- |
| 処理中 | `is_working()`, for a member's run |
| 直接対話中 | the person talks with its member directly (`directTalk`) |
| 確認中 | `is_working()`, for a leader turn (screening, a notice) |
| 回答待ち | its escalation is on the board, waiting for the person |
| 待機 | gated, or off (the reason — a gate, a predecessor, its workflow state, off — in `task show` and `task plan`) |
| 放置 | none of these: what a pass finds before it acts, never what it leaves |

Precedence: 処理中 > 直接対話中 > 確認中 > 回答待ち > 待機 > 放置. Deadline risk
(遅れ気味 / 間に合わない / 期限超過) is a flag beside the state, never a
state. 要対応 (the △) marks a task in 放置 and a managed agent with no task.

## Tasks

A **task** is DevHub's internal ticket for one piece of the orchestrator's
work (`model/tasks.ts`). It has no thread and no body: what the work is,
what it is about, who works on it, and the loop's fields.

```text
{ id, title, priority, pinned?, ephemeral?, rev, premiseRev,
  estimate?: S|M|L, scope?: [paths], deadline?: { at, setAt, weight0 },
  issue?: url, pulls: [URLs of the pull requests GitHub relates to the Issue],
  agents: [{ agentId, name, profileId, model?, machine, folder, branch?,
             sessions: [ids, newest last], startedAt, workedAt, seenAt, stoppedAt? }],
  approvals?: { <step>: { head?, premiseRev, at, entered? } },   # the steps the person let it proceed to
  request?: { text, at },
  instruction?, escalation_answer?, events: [...], notices: [...],
  nag?: { count, fingerprint, at },
  createdAt, updatedAt }
```

- **Who makes them.** The leader creates a task before starting its
  managed agent. Start the agent with the URL and `--task T`, the task made
  for that Issue (`task new --issue`). The person can create a request with the board's **+**.
  DevHub creates a tracking task for a `devhub_bug` the leader raises without one.
- **Every task is in the plan**: before a goal with a deadline, or a goal
  itself; one that is not is flagged 未配置 until it is ("The plan").
- **Nothing sets a state.** There is no `task status` (refused by name):
  the state is the loop's ("What the board shows"). Nothing proceeds by a
  time limit: an escalation waits for its answer, its premise to move or
  its hour ("The hour"), and a deadline passing is the leader's to act on.
- **`rev`** counts plan changes (title, its pull requests, estimate, scope,
  deadline, edges, a gate met, completion). **`premiseRev`** counts only
  the task's substance — title, scope, its pull requests — and is what a proceed and the nag's
  fingerprint read: plan bookkeeping never moves it.
- **Kept** per profile in `<userData>/devhub/orchestrator-tasks.json`, with
  the escalations, gates and edges, written whole and atomically on every
  change; a file that does not read is moved to `.corrupt` and said. The
  file holds exactly the open tasks: a done or dropped task leaves it in the
  change that ends it, with its edges. Ids are given in order (`nextTask`),
  so an id below the counter the store no longer holds is finished.

### One controlling Issue

There is no act of linking an Issue to a task. **A task has exactly the
Issue it was made for, its controlling Issue, or none**, and the only other
links a task has are the pull requests under that Issue.

- **A task gets its controlling Issue at creation and never another**
  (`task new --issue URL`; a GitHub blocker's task is made the same way).
  `issue assign URL --task T` takes only T's own Issue (or one of its pull
  requests). The store allows one Issue per task, open or closed, and
  prevents two open tasks from having the same Issue. Everything that set
  or placed links before is refused by name: `task link T <issue>` (the
  named wrong turn `second_issue`), `task unlink`, `--under` /
  `--not-under`, `task new --link`, link labels, any URL that is not a
  GitHub pull request.
- **Its pull requests are the ones GitHub relates to the Issue**: the
  Issue's closing pull requests (`closedByPullRequestsReferences`) and its
  standing Development links, read with it by GraphQL (REST has neither),
  and a pull request kept that itself closes or links the Issue. DevHub
  attaches and detaches them as it reads the Issue
  (`OrchestratorService.#syncPulls`, on a poll's reading), only when the
  Issue's relations were read in full (never from a partial answer), and a
  change moves the task's `premiseRev`. `task link T <pr>` attaches one at
  once, and only one GitHub already relates to T's Issue (refused on what
  was last read, both cards are read again and it is judged once more).
  Members make the relation: the pull request closes the Issue (`Fixes
owner/repo#n`) or is linked under its Development. The saved pull
  requests are what the workflow, CI notices and review reminders use.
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
  at most 20 s): `task new --issue`, `issue assign`, `task link <pr>`,
  gates, `task show`, `task done`, and `escalation screen … release` for a `proceed`. A
  card that cannot be read fails the command with GitHub's reason and
  raises 「DevHub の不具合:」 (one per card and reason).

### Discovering Issues

After the first complete read, DevHub reports open, untracked Issues on
registered Projects that are assigned to the viewer as
`custom.untracked_issues`, each once while it stays untracked (a row of
the ledger, "The ledger"). Paused workflow states, and states marked
`drop`, are skipped. The leader
checks for existing work or a transfer and decides which task should
track the Issue. A tracked Issue stays linked when it is reassigned.

### The task's member

A task's agents are the ones bound to it (an agent is bound to at most one
open task: binding moves it). **One picker** (`pickTaskAgent`) says which
of them is the task's member, used by the loop (deliveries, nags), `%T`,
the board's pill and every link: the contact agent of the task's open
escalation, else the agent that worked on it most recently (`workedAt`:
upkeep such as `/compact` is not work), else the one bound most recently.

- **A member is live** when its agent is open (idle, working, asleep — a
  sleeping CLI is woken by the delivery — or stopped on a prompt). A
  member whose agent is closed is **resumable** when its CLI session can be
  resumed (`agent resume`); else the task has no member.
- **A member in error** (its CLI failed, or reads `unknown`) is still the
  member: the loop delivers to it, or resumes it; it never asks the leader
  for a second one while it exists.
- **How a task gets agents**: `agent new --task T`, `issue assign --task
T`, `agent resume %T`, `task bind T A` (moving A off any other task), and
  the person's Manage with Orchestrator followed by the leader's bind.

### Managed agents

Every agent carries one flag, **managed** (`Agent.managed`); only a managed
agent must work on a task ("Every managed agent works on a task", below). The flag is
set by who started it: anything the orchestrator's side starts — the
leader, a fork, a managed agent, a run DevHub carries out for them — is
managed; what the person starts in the window is not, unless they hand it
over (**Manage with Orchestrator**, `agent manage`). Nothing the person
does takes one back. Workspaces carry the same flag. The details of
the flag, its UI and its events are in "Managed agents and Workspaces"
below.

**The orchestrator names everything.** For work the orchestrator's side
starts, DevHub derives no name: `issue assign` takes `--branch`,
`--worktree-name` and `--name` and requires an explicit URL and `--task`
that already links it. Unmanaged `issue assign` can use DevHub's name
and link the item to the task the person supplies. `agent new` takes `--name`, and in a
clone's main checkout `--branch` and `--worktree-name`; `workspace open
--worktree` takes `--worktree-name`. A call without one is refused, naming
the flag. `--worktree-name` is one path segment, taken exactly (a folder
already there, or the branch checked out elsewhere, is refused). The
person's own starts keep DevHub's derived names (`<repo>_<branch>`). The
branch is never renamed when the work moves to an Issue's task.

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
and its launch reads it from that creation — one at a time
(`shell/agentCreations.ts`) — since a launching agent is not in the model
yet; a relaunch reads the task it is bound to. It is the start-time hint: the
service reads the live state first (the open task an agent is bound to
now). Arguments that name the subject (`--task`, `--agent`, an escalation's
or a gate's id) default from it where supported. `issue assign` takes its URL and task explicitly. A caller with no context (the person's
terminal) is not limited.

| role | may |
| --- | --- |
| worker | its own task only: link, `escalation new` / `reraise`, `task done`, its own agents; no plan upkeep (order, gates, deadlines, bind), no escalation edit or screening, no orchestrator controls |
| gate-check | its own gates: `task gate pass` / `wait` / `edit`; otherwise read-only |
| handler (a fork) | anything; its subject is a focus, not a limit; screens the escalations it is given (`escalation screen`), withdraws them; while its subject is an escalation (`esc=N`), no verb that reads an agent's conversation |
| router (the main leader) | anything; recorded; and its housekeeping ("Completion") |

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
devhub --tell agent new --workspace ~/src/app_investigate-api-500s --profile claude --gui \
    --managed --task 12 --name "API 500 investigation" --meta parent=<orchestrator> --prompt -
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
(`OrchestratorService.status`), never fetched for the call:

- **a task**: the task as the board has it (state, links, agents,
  what it waits on, its escalation, its loop fields), the clause it fails
  and since when, its linked items as DevHub read them (state, assigned, in
  the population, lanes, pull request: state, review decision, unresolved
  conversations, checks) and its agents (status, managed, the clause each
  fails);
- **an item**: its kind, state, whether it is assigned to the viewer and in
  the population, its lane on each watched Project, its pull request, the
  open tasks that link it, and the clause it fails;
- **an agent**: its status and management, the task it is bound to (id,
  title, status), and the clause it or its task fails.

```text
$ devhub --tell --json status %12
{ "subject": "task",
  "task": { "id": 12, "title": "設定画面のレビュー対応", "state": "放置",
            "links": ["https://github.com/acme/app/issues/8", "https://github.com/acme/app/pull/9"], "agents": [{ "agentId": "a1b2c3d4-…", … }],
            "escalations": [], … },
  "needsAction": { "clause": "stalled", "line": "%12「設定画面のレビュー対応」 ws=web — 担当 (agent=a1b2c3d4) が止まっていて、誰も進めていない。…",
                   "since": … },
  "items": [{ "kind": "pr", "ref": "pr=acme/app#9", "state": "open", "assigned": true, "inPopulation": true,
              "projects": [{ "project": "acme/7", "lane": "Review" }],
              "pull": { "number": 9, "state": "open", "review": "changes_requested", "unresolved": 2, "checks": "failing" } }],
  "agents": [{ "id": "a1b2c3d4-…", "name": "PR 9 review", "ws": "web", "status": "idle", "managed": true,
               "needsAction": "stalled" }] }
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
the session-meta keeper knows each runs; at most 8 agents a task). An agent
that goes on with a recorded session (`agent resume`, Reopen Closed,
`/resume`) takes its entry's place under its new id — the same conversation
is the same agent.

**Which agent `%T` names** (`pickTaskAgent`, `model/tasks.ts`). A task
may have several agents; `%T` always names the same one, by what they
did, never by the order of the list:

1. the contact agent (`--agent`) of the task's most recent question that
   names one, open or answered (a withdrawn one no longer asks);
2. else the one that worked most recently — each entry keeps `workedAt`,
   when it last started or ended a turn of work (upkeep such as `/compact`
   is not work);
3. else the one bound most recently (binding again brings it to the end).

`agent resume %T` says which it chose and why, and names the others
with how to target one (`agent=a1b2c3d4 (実装) を再開: 直近のエスカレーション
(!3) の連絡先. The task's others — …`). The same pick is
`agent send` / `agent read` / `agent interrupt %T` (among the agents open
now), a gate's
satisfier `%T`, DevHub's own question's contact, and the agent the
Sidebar's tooltip names as resumable (`TaskWire.pickedAgentId`).

**The verb.** `devhub --tell agent resume %<T>|<agent> [--prompt
TEXT|-]` brings back the agent the task names (above) — or one of a task's
stopped agents by its id, a 4+ prefix or its name — on its latest session,
in its own folder on its own machine (an SSH host's included; a worktree
that is gone is checked out again, as for a session), through the existing
resume path: a GUI agent, its name, metadata and management given back,
bound to the task again. `--prompt` is its first message. A session id still works as before. When it cannot, it says so
and does nothing, and the charter tells the orchestrator to start a new
agent then (`agent new --task T`): no agent bound to the task; the agent is
open now (nothing to resume: `agent send`); it stopped before its CLI named
a session; it ran a CLI DevHub cannot resume, or a profile that is gone;
its CLI no longer has the session in that folder.

### Choosing the model

An agent the orchestrator starts runs on the model its work needs, not
always the profile's (often the strongest and dearest): `agent new`, `issue
assign` and `agent resume` take `--model <name>` — Claude's aliases
`haiku`, `sonnet`, `opus`, or a full model id, passed through as it is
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
earlier sessions, Reopen Closed, Continue in GUI / in terminal — is started
on it again; the task keeps it too (`TaskAgent.model`). `agent resume
--model` is the one way to change it: a stronger model for an agent that
failed or looped on a cheaper one.

It is shown where the agent is: `agents` (`model <m>`), `agent status` (its
model, and where it came from as far as that is known: chosen with
`--model`, the profile's, or else named by the profile, DevHub's default or
the session it resumes, never a `--model` that was not given; `--json`
`model`, `chosenModel` and `profileModel`), `profiles` (each Claude
profile's own `model`). In the window a quiet badge follows an agent row's
words only when its start chose its model (`AgentWire.chosenModel`) — and a
word after the agent's chip in a task's view; the row's tooltip says
`Model: <m>`. The charter (10, below)
and `worker_guide` say which member fits which work.

## Workflows

**The workflow is the single source of process rules**: what state the work
is in, whether it waits, who acts, which state needs the person's
permission to enter, where the work may be declared done, and when it is
complete. A task has at most one:

- **its Project's workflow** — `[[orchestrator.github.workflows."OWNER/N"]]`
  — when its controlling Issue is on a registered Project that has one (on
  several, the first in `[orchestrator.github] projects`);
- else **the default workflow**, when one is configured
  (`[orchestrator.github] default_workflow = "OWNER/N"`, naming one of the
  workflows): for a task whose Issue is on no Project with a workflow;
- else **none**: a task with no Issue, or none configured. **Without a
  workflow, work is free**: nothing gates a state, the member proceeds as
  it judges (asking with `proceed` before what cannot be undone), and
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
]
instruction = "Merge the pull request and close the Issue."

[[orchestrator.github.workflows."example/42"]]
name = "blocked"
work = "waiting"
when = [{ fact = "issue.state", equals = "open" }, { fact = "issue.lane", equals = "Blocked" }]

[[orchestrator.github.workflows."example/42"]]
name = "finished"
work = "complete"
when = [{ fact = "issue.state", equals = "closed" }]
```

- **`when`**: every condition must hold (`equals` for strings and booleans,
  `starts_with`, `contains` for lists, `not = true` to negate). An unread
  fact stays unread, negated or not. States must not overlap; an optional
  last state with `when = []` matches when no other does.
- **`work`**: `active` — the member acts (the loop drives it);
  `waiting` — the work waits on something outside, recorded as a gate (the
  task is gated while a gate is before it; with none, DevHub gives the
  leader the notice `wait_unrecorded`); `deferred` — may wait on a gate,
  none required; `paused` — gated, nobody nudged; `complete` — the
  completion evaluator closes the task ("Completion").
- **`approval = "<step>"`: the state is entered only with the person's
  `proceed`** for that step ("Escalations"). The gate is on **entering**,
  never on leaving or staying: moving between free states (In Progress ↔
  Blocked) needs nothing. Read as:
  - the state matches only while the step is **proceeded** for the task
    (`Task.approvals[<step>]`, recorded when the person answers
    「すすめてよい」 on a `proceed` for that step, its premise unchanged);
  - once the task has been read in a state of that step, the proceed is
    **in use**; it stays while the task is in a state of that step,
    whatever moves meanwhile (a new head, a change of substance): staying
    is never gated;
  - leaving every state of that step **consumes** it: coming back needs a
    new `proceed`;
  - entering without it — a member or a person moving the card on GitHub —
    does not match: the turn-end check puts the card back and tells the
    member to ask (`workflow_check`), and a move outside a turn gives the
    leader `workflow_unmatched`.
  The member asks with `escalation new --kind proceed --step <step>`
  (`--step` may be left out when the workflow has one step). The `entry`
  of such a state requires it too. Not on the primary entry point, nor on a
  `drop` state (refused on load).
- **The fact `approved`**: the set of the task's proceeded steps (as
  above). `{ fact = "approved", contains = "<step>" }`, usually with `not
  = true`, lets another state say that the step is *not* proceeded yet; the
  gated state needs no such condition (its `approval` implies it). The step
  named must be the `approval` of some state of the same workflow (refused
  on load otherwise). For two states that share one lane — the master's
  `statiolake/1`, whose lanes cannot be changed:

  ```toml
  [[orchestrator.github.workflows."statiolake/1"]]
  name = "実装"
  work = "active"
  when = [
    { fact = "issue.state", equals = "open" },
    { fact = "issue.lane", equals = "In Progress" },
    { fact = "approved", contains = "publish", not = true },
  ]
  instruction = "実装し、レビュー公開してよいかを proceed で聞く。"

  [[orchestrator.github.workflows."statiolake/1"]]
  name = "レビュー公開"
  work = "active"
  approval = "publish"
  done_allowed = true
  when = [
    { fact = "issue.state", equals = "open" },
    { fact = "issue.lane", equals = "In Progress" },
  ]
  instruction = "プルリクエストをレビューに公開し、公開できたら task done で報告する。"

  [[orchestrator.github.workflows."statiolake/1"]]
  name = "完了"
  work = "complete"
  when = [{ fact = "issue.state", equals = "closed" }]
  ```

  Before the proceed only 「実装」 matches; after 「すすめてよい」 only
  「レビュー公開」, and it stays so while the work goes on there (a new head
  does not send it back). Without the `approved` condition both would
  match once proceeded — a choice, not a state.
- **`done_allowed = true`**: the member (or the leader) may declare the work
  done here with `task done` ("Completion"): for a workflow whose work ends
  before the Issue closes (the review published, the merge someone
  else's). In every other state of the workflow `task done` is refused,
  saying which states allow it. A workflow that runs to a `complete` state
  needs none: the evaluator closes the task there.
- **`instruction`**: what the member is told in this state (`task show`
  prints it with the state; the nag carries it).
- **`entry`**: what DevHub writes to put an Issue into the state (its Status
  lane, the viewer as an assignee); a state without one cannot be entered
  by DevHub. It never takes over another person's assignment.
- **`primary_entry_point = true`**: exactly one state per workflow, with an
  `entry`: where work outside the workflow is put back in. Validated on
  load.
- **`drop = true`**: a task whose Issue matches the state is **dropped by
  rule**: in the pass, DevHub drops the task itself (`task drop`) — its
  agents stopped and its worktrees removed as at completion — logs it and
  tells the main leader (a summary line); never silent. GitHub is not
  touched: the Issue is neither closed nor unassigned. Only on facts read:
  a state unread or undecided drops nothing. A dropped task is not
  tracked any more; it comes back only if the leader tracks its Issue
  again (an Issue assigned to the person that no task tracks is brought to
  the leader). For a state like 「着手前・担当外」; a `paused` state
  without `drop` (「レビュー中・担当外」) keeps the task, which still
  receives its events. Not with `entry` or `primary_entry_point` (a state
  DevHub enters a task into is not one it drops it from): refused on load.

| Facts | Meaning |
| --- | --- |
| `issue.state`, `issue.lane` | the controlling Issue's state and Project Status (by name) |
| `issue.assigned`, `issue.assigned_to_me` | whether anyone, or the viewer, is assigned |
| `pull.exists`, `pull.state`, `pull.base`, `pull.head_branch`, `pull.authored_by_me` | the first explicitly linked PR, as observed |
| `pull.review`, `pull.checks` | its review decision and check rollup |
| `pull.comments` | bracketed markers at the start of lines in unresolved review threads (`contains`) |
| `wait.met` | descriptions of gates met for the task (`contains`) |
| `approved` | the task's proceeded steps (`contains`; a step some state's `approval` names) |

### Reading and entering

- **When.** The facts are read on every GitHub reading, and the controlling
  Issue again when its member ends a turn (the turn-end check).
- **Unread or undecided.** Facts not read yet leave the state unread;
  several states matching fully is a choice, made by the `quick_text`
  profile from the same snapshot; matching none is **unmatched**. All three
  are shown as 「ステップ未確定」, never as a hold of another kind, and the
  task is not gated for them.
- **Unmatched at the first full reading** after the mode turns on: DevHub
  enters the task into the primary entry point (`task workflow enter T
  <primary>`), logs it and tells the main leader the list. Unmatched later
  (changed on GitHub): the notice `workflow_unmatched` to the leader.
- **The turn-end check.** When a member's turn ends with the Issue in no
  state, DevHub puts back the lane and assignees observed when the turn
  began (when it can verify both) and tells the member to correct the
  state — one event on the task. A state gated by `approval` and entered
  without the proceed reads as no state, so it is put back the same way.
- **`devhub --tell task workflow enter T [STATE] [--project OWNER/N]`**: the
  person or the leader. A state already matched needs no write; otherwise
  only states with an `entry` are eligible, and the result must match the
  whole state.
- **DevHub moves no card otherwise.** Lanes are moved on GitHub by a member
  or a person; DevHub only reads them, except for `entry`.

## Completion

A task is closed in one of two ways, and **both run the same cleanup**:

1. **By its workflow** — the completion evaluator (`evaluateCompletion`),
   run at the start of every pass: the task's workflow reads `complete`,
   and every card (the controlling Issue and its pull requests) is read and
   closed or merged — read on demand when it is not.
2. **By the person's 「完了」** on the task's `done` escalation, which
   `task done` raised ("Escalations"): closed at once, by rule, whatever
   the cards say.

**The cleanup**, always:

- the task's agents are stopped (members and any fork bound to it);
- their worktrees are removed — the managed Workspaces that are a worktree
  and hold only this task's managed agents; uncommitted and untracked files
  are the agents' leftovers and are discarded, commits stay on the branch,
  which is kept (the same rule as the done-Workspace sweep, "The
  orchestrator's work in the Sidebar");
- the task leaves the store with its edges, its pin and its fields.

Each step is logged; a step that fails raises `devhub_bug` on the task and
the task stays open for the next pass.

- **`task done T --body -|TEXT [--title T] [--attach …] [--link …]`**: the
  member (its own task) or the leader declares the work done. Allowed in a
  workflow state with `done_allowed = true`, or with no workflow; refused
  elsewhere (a decoy-style answer naming the states that allow it, and the
  right move: finish the workflow's steps, or ask with `proceed`), and
  refused while the state is unread. It raises the task's **`done`
  escalation** straight to the board (no screening: it is rule-based), with
  the member's report as its body — what was done, its evidence, and that
  nothing is left. Its contact is the caller's agent (or the task's
  member). Any other escalation pending on the task is withdrawn by it.
- **`task done` leaves nothing behind.** Done means no follow-up: `task
  done T --follow-up …` (or `--then`, `--next`) is a decoy (`done_follow_up`),
  answered: work that remains is not done — continue it, or ask with
  `proceed`; a separate piece of work is the leader's to plan (`task new`),
  never a tail of this one.
- **An ephemeral task, and the tracking task of a DevHub bug** (neither is
  the person's work item), close at once on `task done`: no escalation.
- **The person's 「すすめてよい」 on a `proceed`** records the step; it closes
  nothing, it lets the workflow advance.
- **Giving work up is not completion: `task drop T`.** The leader drops a
  task that is not the person's (every card someone else's, all read); the
  **main leader** may drop any task with nothing running (housekeeping:
  consolidating duplicates, merging or splitting tasks). Its escalations
  are withdrawn, the cleanup runs, nothing is said to the person; an Issue
  still assigned to the viewer can be tracked again by the leader.
- **The main leader's housekeeping** is `task drop` (moving links and
  agents to the task that keeps the work first); it never closes a task as
  done but through these two ways.

## The board: what waits on the person

The board is **the list of what waits on the person's judgement**. Three
things are on it, and they differ in where they are kept, what ends them
and where the answer goes — nothing else:

| | an **escalation** | a **prompt** | an **alarm** |
| --- | --- | --- | --- |
| what | a report on a task, raised by its member, the leader or `task done` | a member's CLI waiting on the person: a permission prompt, or a question the leader forwarded | DevHub finding itself wrong, or unable to go on |
| kinds | `proceed`, `blocked_by_mechanism`, `done`, a member's or the leader's `devhub_bug` | `permission`, `member_question` | DevHub's `devhub_bug`, `no_profile` |
| kept | with the tasks (`escalations`) | a row of the ledger, to the person | a row of the ledger, to the person |
| about | one task | one agent's request | its condition's subject: a task, an agent, or DevHub |
| one per | task: **at most one pending, no exception** | request | condition (subject, kind, marks) |
| ends | answered, its premise moves, or an hour old ("How long an escalation stands") | when the prompt is gone | when its condition no longer holds; one with no condition (a failure) when answered, its task closes, or an hour old ("The hour") |
| the answer goes | to a leader turn (by rule: 「完了」, 「すすめてよい」) | to the CLI's prompt | 「リトライ」: DevHub runs again what failed; words: a leader turn about its task, else the decision log and the main leader |

Every one of them is a row of the board with its number, `!N`, which names
it for its whole life (a restart included): an escalation's is its id, a
prompt's and an alarm's the number its row of the ledger was given when it
reached the person. The board, `escalation list` and `escalation show`
show all three, each saying which it is; a task with any of them about it
is 回答待ち, and none of them is nagged past.

## Escalations

An escalation is **one report to the person, raised on one task, answered
once** (`model/escalations.ts`). DevHub raises none: what DevHub has to
tell the person is a prompt or an alarm ("The board: what waits on the
person"), and what the leader must act on is a notice ("Notices to the
leader").

```text
{ id, taskId, origin: member | leader, kind, title,
  question: { markdown, options? }, agentId?, links: [urls], linkLabels?,
  attachments (files in its folder), createdAt,
  screening?: { by },                 # raised by a member, not judged by the leader yet
  screened?: { at, by, reason },      # the leader raised it to the board
  step?, premise?: { premiseRev, head? },   # a proceed's
  workflowState?,                     # the task's workflow state when it was raised
  cause }
```

`origin` is who raised it: a task's `member`, or the `leader` (or an
outside caller). `agentId` is **the contact**: the agent the report is
from and the answer is for (the member's own id by default); it is the
task's member while the escalation is pending ("The task's member").
`createdAt` is when it was raised, `screened` when and why the leader
raised it to the board.

### The kinds

**A member raises exactly one of four kinds, and chooses it itself.**
Nobody classifies a report afterwards: the leader that screens it may send
it back, answer it, or raise it to the board as it is, never change its
kind. There is no reversible/irreversible flag. A kind differs from
another only by its buttons and what its go-ahead does
(`ESCALATION_KINDS` in `model/escalations.ts`).

| kind | raised by | for | the board's buttons | what the answer does |
| --- | --- | --- | --- | --- |
| `proceed` | a member (`escalation new --kind proceed [--step S]`), the leader | permission to go ahead with a step that is hard to undo: publishing a review, merging, releasing, deleting, writing to someone | 「すすめてよい」 / 「直してほしい」 | 「すすめてよい」 records the step (`Task.approvals`), its premise unchanged, which lets the task enter the state that needs it ("Workflows"); then, like any answer, to the leader |
| `blocked_by_mechanism` | a member, the leader | something agents cannot do by construction: a login, a credential or secret, an OAuth approval, access | 「済ませた」 / 「できない」 | to the leader |
| `devhub_bug` | a member, the leader (or an outside caller) | DevHub misbehaving or lacking what the work needs | 「DevHub を更新したので読み直してほしい」 | to the leader |
| `done` | `task done` (never `escalation new`) | the work is finished, nothing left | 「完了」 / 「直してほしい」 | 「完了」: the task is closed at once, by rule, with the cleanup ("Completion"); else to the leader |

`escalation list --kind K` filters by kind. A stored kind DevHub does not
know is loaded as `devhub_bug` (`unknown-rule …`), never dropped.

**Release quality.** What a member writes is what the person reads: a
released escalation is published to the master **without edits**. So the
member writes it ready for the board — it stands on its own (no pointer
outside itself: 「前回の件」, 「先ほどの」, 「上記タスクで」), names every
Issue or pull request by its URL, says what was done and why, the evidence
(real output, screenshots by `--attach`, the pull request), what is needed
now, and what the member will do once answered. A `proceed` says what the
step does and what it reaches; a `blocked_by_mechanism` says what is
needed, where (which machine, which command) and what goes on once done,
never the secret itself.

### Raising one

```sh
devhub --tell escalation new --kind proceed|blocked_by_mechanism|devhub_bug --title "…" --body - [--step S] [--attach FILE[=CAPTION]]... [--link URL[=LABEL]]... [--replaces N]
devhub --tell escalation reraise N [--title "…"] [--body -]
devhub --tell task done T --body - [--title "…"] [--attach …] [--link …]
```

The task and the contact come from the member's context. Raising refuses
only what cannot be an escalation at all: no kind or another kind, an
empty body, no task, an attachment that cannot be read, a `--step` that is
no `approval` of the task's workflow (`proceed` only; with one step it
may be left out). `--kind done` is refused, pointing at `task done`;
`--kind question` is a decoy ("Named wrong turns").

**`escalation reraise N`** raises again, cheaply, an escalation that was
**withdrawn** (the task moving, `--replaces`, an override, or sent back by
the leader): a new one with N's kind, step, title, body, links and
attachments, with `--title` / `--body` replacing what changed. The task's
member or the leader may; it takes the path its kind takes (screening for
a member's, the board for `done`, re-checked as `task done` is). The last
withdrawn escalation of an open task is kept, closed, for this, until its
task closes or another on it is withdrawn; an answered one is not: a
follow-up is a new escalation.

### One escalation per task

**A task has at most one pending escalation, without exception.** What is
raised while one is pending, by precedence:

- **the leader's `devhub_bug` overrides**: raised, it withdraws whatever
  else is pending on the task (「DevHub の不具合が上がったので取り下げ」), and
  while a `devhub_bug` is pending a member's or `task done`'s raise is
  refused, saying so;
- **`task done`** withdraws the task's pending escalation;
- **a member's raise** while its own is pending is refused: `--replaces N`
  withdraws N and raises the new one in one write.

Prompts and alarms are not escalations: they stand beside the task's
escalation, and neither overrides nor is overridden by it.

### How long an escalation stands

An escalation stands **until it is answered, its premise moves, or it is
an hour old**. Its premise is what it was raised on, and DevHub withdraws
it, and its task goes back through the loop, when that moves:

- **the task is moved on**: the loop starts a member's run for the task —
  events delivered, an instruction sent, a nag, a resume — after it was
  raised (the run it was raised in, and the leader's turn screening it,
  are not a change);
- **the workflow state** of the task is no longer the one it was raised in
  (`workflowState`);
- **the task is done or dropped**;
- **an override** ("One escalation per task").

A `proceed`'s premise also holds its task's substance (`premiseRev`) and
its pull request's head: those are read when the answer arrives, and
「すすめてよい」 on a premise that moved records nothing ("The person's
answer, and the leader's").

Withdrawn, it is closed; the member raises it again with `escalation
reraise N` if it still stands.

### The hour

A report open for an hour (`THE_HOUR_MS`, counted from its raise) is
**withdrawn by DevHub** (「1 時間経過: 状況を再確認」), whatever its kind and
whether or not its screening has ended. _Why_: most reports ask the person
for something they settle outside DevHub — "may I contact X on Slack?",
"may I merge Y first?" — and within an hour they usually have: contacted X
themselves, merged, closed or reorganised Y. DevHub cannot see that, so it
asks the one who raised it to look again:

- **its raiser is told**, once, that it was withdrawn because an hour
  passed: look at the situation again, and raise it again (`escalation
  reraise N`, a new number) only if it still needs the person. A member's
  report is told to its member (the task's `instruction`, sent by the
  loop); the leader's, to the leader (the one-off notice
  `report_withdrawn` about its task);
- **its task goes back through the loop**: nothing waits on the person any
  more, so a member that does nothing is nagged as any other.

It is a fact of the stored raise and now, read on every pass, with no
timer: one that came of age while DevHub was not running goes at the
first pass after its start. **One the person is typing an answer to stays**
until the draft is sent or cleared, as for every withdrawal (`setTyping`):
their words are theirs to send, and the first pass after the draft goes
withdraws it if it is still unanswered.

An **alarm of a failure** (DevHub's `devhub_bug` row: a cleanup, a card
read, a leader turn that failed — no condition DevHub can read again) goes
at the same hour, as an escalation did: what failed is tried again by the
rule that found it, and raised again, under a new number, if it fails
again. Prompts and the alarms of a condition (`no_profile`, unread cards,
a notice turned to the person) are not timed: they stand while their
condition does.

**What it does to its task: it stops the nagging, and nothing else.** The
loop still delivers events (which withdraws it) and answers, still sends
the person's instruction, still gives the leader its notices. It touches
no gate, no edge and no plan.

### Screening: the leader's turn

A member's escalation (and a member's question) is **screened by a leader
turn** before anything reaches the board: a fork of the leader on its one
subject, which carries `esc=N` in its context.

- **It cannot read the member's transcript.** While it screens, `agent
  read`, `agent status --transcript` and every verb that reads an agent's
  conversation are refused (`sessionContext.ts`). It judges only from what
  the member wrote — the body, its attachments and links — and the task's
  Issue and pull requests (`status`, `task show`, read-only `gh`), and
  the decision log. _Why_: the person will see only the report, so the
  report must be enough; a screener that can look behind it fills the
  gaps in its own head and passes on a report the person cannot judge.
- **Its verdicts** (`escalation screen N <verdict> --reason …`):

| verdict | when | what happens |
| --- | --- | --- |
| `send-back` | the report is not ready for the board, or cannot be judged from itself | withdrawn; the reason, naming what is missing, goes to the member (its `instruction`); it raises again with `escalation reraise N --body -` |
| `answer --text T` | the leader can settle it itself: a decision that follows from the person's decisions (search the log first), something the leader can do or arrange | answered; the leader's words go to the member (its `instruction`, 「リーダーより: …」); not in the decision log |
| `release` | only the person can settle it | on the board as the member wrote it, with its kind's buttons; a `proceed` takes its premise now (the task's `premiseRev`, the pull request's head DevHub reads) |
| `release --incomplete` | a decoy ("Named wrong turns") | **nothing is raised**; answered: 「情報が足りず判断できないなら、メンバーに差し戻すこと (send-back)。マスターに上げるのはこの場合は誤り」 |

- **The release checks** (refused with what is missing; the leader then
  sends it back): it stands on its own — no pointer outside itself, every
  `#12` / `PR 1234` resolvable to a URL in it, a title that says the
  matter in words; a `proceed` also its evidence (a picture, a code block,
  real output, or an attachment) and a step of the task's workflow when it
  has gated states.
- **No kind selection.** The leader never changes a report's kind or
  rewrites it: the author of what the person reads is the member, and the
  member gets the answer.
- **A member's question** is the leader's notice `question` ("Notices to
  the leader"), answered with the CLI's own answer path: `agent answer A
  REQUEST` (the leader answers it) or `agent forward A REQUEST` (to the
  board, a prompt).

### The leader's own route to the person

A screening turn judges from the report alone, so it can be wrong: it may
send back, or answer itself, what has an effect outside (a merge, a
release, a message to someone else, money) or needs what only the person
has. When the leader finds that — in the screening turn, or later, from
the member's report, a task's turn or the plan review — it raises it to the
person **itself**:

```sh
devhub --tell escalation new --kind proceed|blocked_by_mechanism --task T [--step S] [--replaces N] --title "…" --body -
```

- **On the task** it is about (`--task` is required for every kind but a
  `devhub_bug`), of the kind it is: `proceed` for a step that cannot be
  undone, `blocked_by_mechanism` for what only the person has.
- **Its body carries the member's report and why it is the person's**:
  the report as the member wrote it (or what stands of it now), then the
  leader's reason — what the effect outside is, or what is needed — ready
  for the board as any escalation is ("Release quality").
- **Straight to the board** as the leader's (`origin: leader`): it is not
  screened again. A `proceed` takes its buttons and its premise at raise,
  as a release does (refused while the pull request's head is unread:
  raise it again in a moment).
- **One escalation per task**: a member's still pending on the task is
  replaced with `--replaces N`; the answer comes to a leader turn, as any
  answer does.
- Not for what the leader can settle itself, nor for passing on a report
  it has not judged: that is what screening is for.

### Lifecycle

```
member ──raise──▶ screening ──(a leader turn)──▶ send-back (withdrawn) │ answer
                                               └─ release ──▶ open (on the board) ──▶ answer │ withdrawn
task done ──▶ done, open (on the board)
leader ──raise (its own route)──▶ proceed │ blocked_by_mechanism │ devhub_bug, open (on the board)
withdrawn ──escalation reraise N──▶ a new one, by its kind's path
```

- **On the board** the escalation is 回答待ち for its task and waits for the
  person.
- **Answer.** The person answers in the window (a button, or words); a
  button pressed with words written in the answer box sends both — the
  button's effect is applied (「すすめてよい」 records the step, 「完了」
  closes the task), and the words go with it as its supplement
  (`選択肢「すすめてよい」 補足「…」`), to the leader, the decision log and
  the main leader's copy; neither is dropped, and the buttons say so
  (「+ 補足」) while words are written. The
  answer joins the task's `escalation_answer` (a list, given in order) and
  the escalation closes, in one store change, so a restart never loses it. The loop gives it to a
  **leader turn** about the task, never to the member ("The person's
  answer, and the leader's"). 「すすめてよい」 whose premise moved (a new
  head, a change of substance) records nothing: the leader is told
  「前提が変わっていた」 with the person's words. Every answer of the
  person's is recorded in the decision log and copied to the main leader
  as a summary line.
- **Withdraw.** The raiser (its own), the leader (what it screens:
  `escalation withdraw`), and DevHub (its premise moved).

### Prompts and alarms: rows of the ledger

A prompt and an alarm are each **a row of the ledger to the person**
("The ledger"): a condition DevHub keeps while it holds, said to the
person by being on the board. Nothing raises or withdraws them: the rule
that finds the condition records the row, and the row is gone at the pass
that no longer finds it.

| row | to the person when | about | gone when | answered |
| --- | --- | --- | --- | --- |
| `permission` | a managed agent of a task stops on its CLI's permission prompt | the task; the agent and the request are its marks | the prompt is (answered here or in the conversation, withdrawn, the agent gone); at a launch, not before the open agents' sessions are read, so a prompt still standing keeps its number | the CLI's choices, deny recommended; words are the deny with a message |
| `member_question` (the notice `question`, forwarded) | the leader forwards a member's CLI question (`agent forward`), or its notice ran out, or no leader runs to take it | the task; the agent and the request are its marks | the question is; at a launch, not before the open agents' sessions are read, so a question still standing keeps its number | the question's options, or words as its free answer |
| `devhub_bug` | DevHub finds itself wrong: a step that failed (a cleanup, a card it cannot read, a leader turn lost), a notice the leader was given twice that still holds ("Notices to the leader"), cards it cannot read for its own limits, a managed agent on no task asking | what it is about: the task, the agent, or DevHub | its condition no longer holds; a failure with none, when answered, its task closes, or an hour old ("The hour") | 「リトライ」: DevHub runs again what failed (a notice's count starts again) |
| `no_profile` | no profile of a purpose is usable, so DevHub holds the deliveries | DevHub | a profile is usable again (the hold lifts) | 「リトライ」: the held deliveries are started now |

- **Not on a task's precedence.** A row stands beside the task's
  escalation; it withdraws nothing and refuses nothing.
- **On the task it is about.** A row about a task makes the task
  回答待ち; one about an agent, that agent's task's; one about DevHub is on
  the board's DevHub list and on no task.
- **A notice that runs out** ("Notices to the leader") is not raised as
  something new: its own row turns to the person, with its words and its
  two turns. 「リトライ」 gives it back to the leader with its count started
  again; a screening's gives the same report to the leader's screening
  again.
- **A failure seen again** while its row stands is the same row, not a
  second one.
- **Answered with words**, a row about a task goes to a leader turn about
  the task, as an escalation's answer does; any other is recorded (the
  decision log, the main leader's copy). Answered, a row is off the board
  while its condition holds with the same marks.
- **On a terminal's task** a prompt or an alarm stays: the person answers
  it here, and nothing goes to the terminal.

### The person's answer, and the leader's

- **To a prompt** (`permission`, `member_question`): a quick reply is
  that choice; words are the deny-with-a-message, or the question's free
  answer. It is delivered through the conversation's own answer path; an
  answer that cannot be delivered (the agent gone, the prompt answered
  elsewhere) is refused with why, and the draft stays. A prompt answered or
  gone elsewhere leaves the board at the next pass.
- **「完了」 on a `done`** closes the task at once, with the cleanup
  ("Completion"); **「リトライ」 on an alarm** has DevHub run again what
  failed (and start the notice's count again).
- **Anything else** goes to **the leader** — a leader turn about the task,
  with the escalation, the answer and the task's context — never to the
  member. The person's answers are often about the work, not for the
  member (「的外れ — 強いモデルで見直させて」, 「別のプロファイルでやり直して」,
  「タスクを分けて」); the leader acts on it: instructs the member (`agent
send`: the task's `instruction`), resumes or replaces the agent, changes
  the plan. The main leader is told what was said (a summary line) and the
  decision log has it.
- **The leader's answer** (`escalation screen N answer`, a sent-back
  report's reason) is its words to the member: the task's `instruction`,
  marked as the leader's (「リーダーより: …」), sent by the loop; not in the
  decision log (it is not the person's decision).
- **What only the person answers**: everything on the board. `escalation
  screen` refuses an escalation already released, and a prompt or an
  alarm.
- **The person's decisions are learned**: the decision log ("The decision
  log"); the charter tells every leader turn to search it before deciding.

## The ledger

Every condition DevHub tells someone about — the leader, a task's member,
the person — is one **row of the ledger** (`TasksFile.standings`,
`model/standing.ts`), kept in `orchestrator-tasks.json` beside the tasks.
One rule for all of them: **while condition C holds about subject S, say
it to its reader at most `limit` times per marks; when it still holds
after that, do what the kind's row says.** A restart of DevHub reads the
rows back, so nothing is said twice and no count is forgotten. What
DevHub has said is never kept in memory alone, save a workflow choice
asked of the leader: its answer is lost with a restart, so it is asked
again.

- **A row** is a subject (`task 12`, `agent <id>`, `gate 4`,
  `item acme/app#7`, `devhub`: `model/subject.ts`), a kind, its marks,
  its words, when it was first recorded, and how many times it was said
  (`given`); a kind with a count where more is news (unresolved threads,
  comments) keeps the highest recorded.
- **The rules** are pure functions of the facts, each giving the
  conditions holding now within what it looked at; the same condition
  (subject, kind, marks) keeps its count, other marks start afresh, one
  that no longer holds is gone. Level-triggered: a condition that clears
  and comes back is said again; one that stands is never said on a clock.
- **The kinds** differ only by their row in `STANDING_KINDS`: whom it is
  said to, what says it, how many times, and what follows.

| via | kinds | said by |
| --- | --- | --- |
| a notice turn | `start_member`, `stalled`, `start_failed`, `wait_unrecorded`, `workflow_unmatched`, `gate_overdue`, `deadline_passed`, `direct_talk`, `report_withdrawn` | the loop's `notify` ("Notices to the leader") |
| a turn of its own | `screening`, `question` | the loop's `screen` and `question` |
| its rule's own turn or act | `untracked_issue`, `dependency_sync`, `sync_refused`, `agent_untasked`, `gate_check`; the one-offs about DevHub `gate_removed`, `links_changed`, `workflow_reset` (to the leader); `illegal_wait` (to the member) | the rule, once per marks; a one-off once, then gone |
| the board | `permission`, `devhub_bug` (with `github_unread`), `no_profile` (to the person: prompts and alarms, "Prompts and alarms: rows of the ledger") | being on the board, with its number |
| the member's delivery | `ci_failing`, `review_comments`, `comment`, `conflict`, `mention`, `pr_closed`, `pr_under_closed_issue`, `workflow_check` | the loop's `deliver` ("Events") |

- **Said is counted one of three ways.** A line to the leader carries
  the rows it says (`conditions`), and they are counted when it is handed
  to the leader (the router or a fork's pool), never before: a line held
  while off is not said, and a restart in between says it after. While it
  waits its rows are not due again; it goes only while they still stand;
  dropped by a fork before a leader took it up, the saying is given back.
  A line nobody would take (no leader, filtered out by `[orchestrator]
  events`) is not sent, and is said once it can be. A row for a member is
  counted when the member took the delivery. A row is **born said** where
  the act is its own record: a card's comments first read, what DevHub's
  side wrote, the member stopped and told not to wait (its words go as an
  instruction), a row to the person (on the board as it is recorded).
- **Rows about a task** leave with the task when it is done or dropped.
- **What follows a row's last saying** (`then`) is the same row turned to
  the person — its reader changes, it is not raised as something new
  (`board`: the number it has on the board): a notice the leader was
  given twice, a member's question nobody answered. Any subject's row may
  turn, not only a task's. A turned row is its condition said, never a
  fact that condition reads: the loop's "the member has escalated"
  (`stalled`, `start_member`) does not count it (`turnedOnBoard`), or the
  row would clear its own condition and come back under a new number each
  lap. The task is still 回答待ち, and the nag still waits for it.
- **Version 3** of the tasks file brought the ledger: a version-2 file's
  task notices and events are carried over once, with their counts.
  **Version 4** brought prompts and alarms onto it: a version-3 file's
  pending `permission`, `member_question` and DevHub `devhub_bug`
  escalations (and a member's or the leader's of a kind no report is,
  which version 3 read as DevHub's) become rows to the person with their
  numbers (a question its `question` row, on the board); a pending
  `no_profile` is dropped, found again at the next pass, and so is any of
  DevHub's closed. From then on DevHub raises no escalation. A task's one
  `escalation_answer` became the first of its list.

## Notices to the leader

What a rule finds for the leader to act on is a **notice**: a leader turn
about the task, never an escalation. A notice is a row of the ledger
about the task ("The ledger"), kept while its condition holds, with the
condition's marks and how many turns it was given, so a restart resumes
the count. The loop gives a task's waiting notices to one leader turn
("notify").

| notice | given when | the leader settles it by | after the leader's turn, still holding |
| --- | --- | --- | --- |
| `start_member` | the task needs a member and has none (not gated) | starting one, or ending the need (a gate, `task drop`, `task done`) | one retry, then to the person (a `devhub_bug`) |
| `stalled` | the second nag would go with nothing changed ("Nagging") | telling the member something, another member, re-planning, closing or dropping the task | one retry, then to the person (a `devhub_bug`) |
| `start_failed` | a start or resume the leader asked for failed | another way to start | one retry, then to the person (a `devhub_bug`) |
| `wait_unrecorded` | the workflow state is `waiting` and no gate records the wait | a gate with its satisfier, or having the lane fixed | one retry, then to the person (a `devhub_bug`) |
| `workflow_unmatched` | the Issue matches no workflow state after the start | `task workflow enter`, or having the lane fixed | one retry, then to the person (a `devhub_bug`) |
| `gate_overdue` | a gate is past its expected time | driving its satisfier, `task gate pass` / `wait`, a new `--expect`, re-planning | nothing more: once per gate and expected time; the plan review keeps the order |
| `deadline_passed` | a task's deadline passed with the task open | `task deadline`, or re-planning | nothing more: once per deadline |
| `direct_talk` | the person's direct talk with the task's member ended | catching up on the conversation: the plan and the decision log | — (once) |
| `report_withdrawn` | a report the leader raised on the task was an hour old and DevHub withdrew it ("The hour") | looking again, and raising it again only if it still needs the person | — (once) |
| `screening` | a member's escalation waits for the leader's screening (marks `!N`; gated or not, not in off) | its verdict (`escalation screen N send-back` / `answer` / `release`) | one retry, then to the person (a `devhub_bug`) |
| `question` | a member's CLI waits on a question (marks its rule, `member_question agent=A request=R`; not in off) | answering it (`agent answer`), or forwarding it (`agent forward`) | one retry, then to the person (a `member_question` prompt); no leader running to take it: the person at once |

- **The leader's one retry.** When the leader's turn ends and the
  condition still holds with the same marks, the notice is given once more,
  saying it is the second time. When that turn ends with it still holding,
  the notice **turns to the person**: its row is on the board as a
  `devhub_bug` alarm — such a failure is almost always a DevHub bug or a
  design error (a member that will not start, a stall the leader does not
  settle) — with the condition, its evidence (for an agent, the tail of
  its transcript) and the two turns, and it is given the leader no more
  while it holds with those marks. 「リトライ」 on it gives it back to the
  leader, its count started again.
- **Marks.** A notice whose marks change (another gate overdue, another
  failure) is a new condition: its count starts again.
- **Never one the leader cannot act on.** While a start of the task is in
  flight — the one fact `run_background` refuses a second start by —
  `start_member` does not hold (the task is working) and `start_failed`
  stands with its turns kept, neither given nor raised until the start is
  over. A notice turn waiting in a queue or a failed fork's hold goes only
  while every notice it gives still stands and none is underway; dropped,
  the turn counted for those still standing is given back, so they run
  out only on turns the leader had. A one-off (`direct_talk`, `report_withdrawn`) is off the
  ledger once given, so it never goes stale (`KindRule.stale`): a turn of
  it waits and goes; one dropped for what stood beside it puts it back on
  the task, given with what stands then.
- **`screening` has a turn of its own** (the loop's `screen`, a
  `custom.escalation_screening` line about the escalation's task, with
  `screen=N` in its context), never one with the task's other notices.
  Run out, it is on the board beside the report, which still waits for
  screening, unchanged; 「リトライ」 gives the same report to the leader's
  screening again, its count started again. A report withdrawn — sent
  back, its premise moved, by an override — no longer waits for screening.
- **`question` has a turn of its own** too (the loop's `question`, a
  `custom.member_question` line about the task). It comes first: a leader
  turn about the task, so the task's notices, and its events for the
  member — which would land in the member's open question — wait for it.
  It is not given while a leader turn about the task runs, nor while it
  is on the board. With no leader to take it — none assigned, or the one
  assigned was listed and is gone — it turns to the person at once,
  saying so: the member never waits on nobody. A leader assigned
  and not listed yet (DevHub just started, a new leader starting) is
  waited for: a restart or a swap of the leader sends no questions to
  the board. Answered on the board, it is marked answered on its notice:
  while its CLI still shows it (the answer on its way), nothing more is
  given or raised for it, so a request is never answered twice. A managed agent on no task that asks has no
  task to carry the notice: DevHub says it as a `devhub_bug` alarm about
  the agent (`question_untasked`), while it asks.
- **Gone.** A notice whose condition no longer holds leaves the ledger at
  the next pass. A one-off (`direct_talk`, `report_withdrawn`) leaves once given.
- **Filtering.** `[orchestrator] events` does not filter notices: they are
  the loop's own turns.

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
- **One place**: decoys are named templates (`model/decoys.ts`), each with
  its trigger (a verb or flag) and its answer text, overridable like the
  injected texts (`[orchestrator.texts]`).

The decoys:

| decoy | who is tempted, and why | its answer |
| --- | --- | --- |
| `escalation screen N release --incomplete` (`screen_incomplete`) | the screening leader cannot judge and wants the person to | send it back to the member until the report can be judged (`send-back`); raising it to the person is wrong here |
| `task done T` in a state that does not allow it (`done_not_allowed`) | the member or leader thinks the work is finished | the workflow says where work is done: the states with `done_allowed`; finish its steps (merge, close the Issue, or ask with `proceed`), and DevHub closes the task itself when the workflow completes |
| `task done T --follow-up …` (`done_follow_up`) | the member wants to hand on the rest | done means nothing is left: continue the work, or ask with `proceed`; a separate piece of work is the leader's to plan |
| `escalation new --kind question` (`kind_question`) | the member wants the person to choose | a choice that can be undone is yours to make (say it in your report); a step that cannot be undone is `proceed`; what agents cannot do is `blocked_by_mechanism` |
| `agent wait-background` (`wait_background`) | waiting looks like progress | do not wait: work on in the foreground, or raise an escalation saying what you are waiting for; DevHub tells you when something changes |
| `task link T <an Issue>` (`second_issue`) | the work seems to span two Issues, or the task seems to need its Issue after it was made | a task has exactly the Issue it was made with: make a task for the other Issue (`task new --issue`) and order the two in the plan |
| `escalation new --to-master` (`to_master`) | the member thinks only the person can help | every escalation is screened by the leader, which raises what is the person's; just raise it, with its kind |

## Events

An **event** is something DevHub observed about a task that its member has
to hear about. It is a row of the ledger about the task, of a kind said to
the member ("The ledger"), delivered by the loop when the task is not
working and counted as said once the member took it. Events
are about the work, so they go to the **member**; what the leader must act
on is a notice ("Notices to the leader").

| event                   | recorded when                                                                                      | the member is told                                         |
| ----------------------- | -------------------------------------------------------------------------------------------------- | ---------------------------------------------------------- |
| `ci_failing`            | a check run fails on the head of one of the task's pull requests                                   | which check, on which head; fix it                         |
| `review_comments`       | unresolved review threads appear or grow on a pull request of the task                             | how many, where; address them                              |
| `comment`               | a new conversation comment on the controlling Issue or one of its pull requests (not only reviews) | where, by whom, its first words; read it and act if needed |
| `conflict`              | a pull request of the task can no longer merge cleanly                                             | rebase or merge its base                                   |
| `mention`               | the viewer is mentioned, or asked for review, on a card of the task                                | where, by whom                                             |
| `pr_closed`             | a pull request of the task is closed without merging, or merged while the Issue stays open         | what happened; what the workflow asks next                 |
| `pr_under_closed_issue` | a pull request is open under the task's closed Issue                                               | reopen the Issue, or move the pull request                 |
| `workflow_check`        | the turn-end check put the card back ("Workflows")                                                 | correct the workflow state                                 |

- **Marks, not repetition.** An event is recorded once per mark: per
  failing head (`ci_failing <pr>@<sha>`), per thread count past its
  high-water mark, per comment count past the one recorded, per conflict
  seen anew. A delivered event stays on the ledger, counted as said, while
  its condition holds, so the same failing result never records a second
  event; a condition that clears and comes back does. CI still running on
  a head records nothing: the outcome will.
- **Comments.** A card's comments as first read are a baseline (recorded
  as said): only a comment after it is news. A comment DevHub's side
  wrote itself — recognisable by the bracketed marker line it starts with
  (`[devhub] …`) — moves the baseline and is said to nobody.
- **Level-triggered at turn-on.** Off records nothing for a task that is
  not pinned. Turning on reads the cards as they stand and records an event
  for each condition that holds then (a failing head, unresolved threads),
  so nothing observed while off is lost and nothing stale is replayed.
- **On a gated task** an event is delivered all the same (a gate only stops
  the nagging), with 「まだこのタスクの番ではない。前のタスク (前提) を待っ
  ているだけならエスカレーションは要らない」 first: the member decides
  whether the event changes anything (it may still escalate). With no
  member it waits until the task is due. In off it waits for the turn-on.
- **A delivery withdraws the task's open escalation** (the task is in
  progress again: "One escalation per task"); the member raises it again
  (`escalation reraise N`) if it still stands.
- **One message.** Every pending item of a task goes in one delivery,
  answer first, each event as a short paragraph: what, the subject's ids,
  what settles it. Details (a CI log, a comment's text) are fetched by the
  member with its own tools (`gh`).
- **`status`** gives any subject's whole state in one call ("`status`").

### The sources: what DevHub reads

- **The board** (`orchestratorService.ts`): the answers, the person's direct
  words; the plan (`model/plan.ts`: gates met off what the poll reads, a
  time or a command, the run queue, its states, one
  timer for its next moment); and the loop's facts, read off every projection
  and every GitHub poll.
- **GitHub** (`githubItems.ts`): read — never written — one request per
  tick. The population is asked of GitHub directly: one search,
  `is:open assignee:@me archived:false` (100 a page; one page, as a rule),
  giving each open Issue and pull request assigned to the viewer with its
  state, assignees, for an Issue the pull requests that close it, and the
  Projects it is on (`projectItems`, with `pageInfo{ hasNextPage }`, so a
  list cut short is known) with its lane (Status: the option's
  name and id) on each; an item
  is in the population when one of those is a registered Project. No
  Project is read in full, so a Project of thousands of cards (Done, closed)
  costs nothing more than a small one. The first page of a **pass** also
  carries the extras: the review decision, unresolved conversations and
  checks of the open pull requests the last pass named (`nodes`, at most
  50), the items the open tasks link that the search did not give
  (`resource(url:)`, 20 a batch, up to 5 batches a pass while at least half
  the rate limit is left, else one — so a task's merged pull request or closed
  Issue is seen), and a look at each registered Project (its title, or
  that GitHub has none). **Every capped list is read fairly** (`fairPick`):
  the ones never read first, then the least recently read, ties at random —
  the linked items, the pull requests' details and the reads while off
  alike — and what was read stays known until it is read again, so nothing
  is starved by the cap. Only when a pass found what its extras never read
  yet (at launch: the pull requests just named) does one request of
  extras alone follow it. A linked item still unread (or not read again)
  `UNREAD_PASSES` (3) passes on is a DevHub problem, never swallowed: one
  `devhub_bug` escalation (about the unread linked cards,
  on the lowest-numbered task linking one) says how many cards, the first
  URLs and their tasks, why (the cap, the rate limit with what is left and
  its reset, GitHub's error, or not read yet) and when they are expected to
  be read; once per state, and withdrawn once all are read. A card not read
  records no event and leaves the task's workflow state unread
  (「カード未読」). **A pass is about one request** — a few points of
  GitHub's 5,000 an hour, at the interval's pace — and further search pages
  (rare) follow at once, one request at a time. With no Project registered
  it does not poll at all. That is what the population and the cards' facts
  are read off (`items`); events are recorded from it ("Events"). A complete pass waits the
  interval, which starts at `[orchestrator.github] interval` and only backs
  off (slower as the rate limit runs down — mid-pass too, the pages then go
  at the interval's pace —, paused until it resets when low, doubling after
  a failure). While paused it does not poll at all. It is never silently
  unread: until the population is known, the board's GitHub card
  ("Reading") and `orchestrator status` ("the population is not known yet:
  …") say what is being read (the search and its page), and the last error
  ("Last error", `last error (since …)`) says where it came from (a Project,
  `searching`, a linked item, `pull request details`, or `GitHub` for the
  whole request) in GitHub's words. A Project GitHub answers as nothing
  without a word (an owner it does not know, a Project the token cannot
  see) is said as such,
  and a missing `read:project` scope (`projectItems` needs it) says to run
  `gh auth refresh -s read:project`. "Last poll" is when the last request
  was sent and how it went (ok, failed, in flight); "Next poll" when the
  next is to be sent — never before the last ("right after this one" while
  one is out). "Assigned to me" is the count once known, else why not: not
  polled, events paused, see Last error, or reading. Nothing is kept on
  disk: it reads state, not diffs, so a restart reads afresh (the
  `orchestrator-github.json` an earlier DevHub kept is no longer read).
  With REST's change detection (next section) a pass at the interval is
  skipped while REST says nothing moved since the last pass began, and read
  regardless after `PASS_FLOOR_MS` (10 minutes); an item REST saw move is
  read again at once (`refresh`), and a moved population wakes a pass
  (`MIN_PASS_GAP_MS`, 15 s, after the last request at the soonest). "Last
  poll" is the last GraphQL request, so it can be minutes old while REST is
  watching.
- **The Workspaces' pull requests** (the Sidebar's repository rounds): an
  agent's facts carry its Workspace's pull request — state, review decision,
  unresolved conversations, checks — as the row's tooltip has it.
- **Timers** (`timers.ts`), **the usage readout** (`usageThresholds.ts`),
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
kept answer stands). Pages (`rel="next"`) are each conditional. At most 4
requests in flight and 300 sent a minute (304s counted: GitHub's secondary
limits count requests). `retry-after` is waited out; an exhausted primary
limit waits for `x-ratelimit-reset`; a secondary limit said without either
waits a minute, doubling to 15 minutes while it recurs, and success forgets
it; while waiting, a request is refused at once with when it may go, never
sent. Writes (`write`) go through the same limits, one at a time and a
second apart (GitHub: "at least 1 second between mutative requests"),
never retried by the client and never touching what is kept for the reads.
Every answer's `x-ratelimit-*` headers, and every request's outcome, feed
the board's GitHub card (`githubHttp.ts`, `readGitHubApis`; see "The
GitHub card" below). Not persisted:
nothing derived from GitHub is kept on disk, so a restart reads afresh, and
persisted ETags would only turn a handful of `core` 200s into 304s once.

**Every read, and where it is asked:**

| reader (file)                                                                 | what                                                                                                                                                            | how often                                                                                                                                                                              | REST (conditional)                                                                                            | GraphQL, and why                                                                                                                                                                                                                                                                                                                            |
| ----------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Workspace rows, `readBranchStatus` (`shell/github.ts`, `repositoryStatus.ts`) | a branch's pull request (number, title, state, draft, merged)                                                                                                   | every `repositoryPollMs` (1 min), 16 branches a round                                                                                                                                  | `GET /repos/{o}/{r}/pulls?head={owner}:{branch}&state=all&sort=updated`                                       | —                                                                                                                                                                                                                                                                                                                                           |
| same                                                                          | the Issue the branch names (title, state, URL)                                                                                                                  | same                                                                                                                                                                                   | `GET /repos/{o}/{r}/issues/{n}`                                                                               | —                                                                                                                                                                                                                                                                                                                                           |
| same                                                                          | the pull request's review decision, unresolved conversations, CI verdict and counts                                                                             | when REST saw the pull request, its head's check runs (`GET …/commits/{sha}/check-runs`) or combined status (`GET …/commits/{sha}/status`) move, else every `GRAPHQL_FLOOR_MS` (5 min) | the change detectors                                                                                          | `reviewDecision` (required reviewers, CODEOWNERS), `reviewThreads.isResolved` (REST has no resolution), `statusCheckRollup` (GitHub's verdict, branch protection's `EXPECTED` included; never recomputed from REST, one fact in one place)                                                                                                  |
| same, `readIssueProjects`                                                     | the Issue's Projects lanes                                                                                                                                      | when the Issue's REST answer moved, else every 5 min                                                                                                                                   | —                                                                                                             | an Issue's Project items: REST lists a Project's items, not an Issue's Projects                                                                                                                                                                                                                                                             |
| assignment, `readPullRequestHead` (`appController.ts`)                        | a pull request's head branch and repository, state                                                                                                              | once, on demand                                                                                                                                                                        | `GET /repos/{o}/{r}/pulls/{n}`                                                                                | —                                                                                                                                                                                                                                                                                                                                           |
| assignment, `readIssueLinkedBranch`                                           | an Issue's linked branches (Development)                                                                                                                        | once, on demand                                                                                                                                                                        | —                                                                                                             | `linkedBranches`: not in REST                                                                                                                                                                                                                                                                                                               |
| orchestrator pass, `GitHubItemSource` (`orchestrator/githubItems.ts`)         | the population: open Issues and pull requests assigned to me, each with state, assignees, closing references, Development links, blocked-by, Projects and lanes | at the interval while REST is not quiet; else on a REST wake, or every 10 min                                                                                                          | — (detected by the watches below)                                                                             | one search carries all of it per item; REST would need several requests per item, and has no closing references (`closedByPullRequestsReferences` / `closingIssuesReferences`) and no Development connections with their subject (the REST timeline's `connected` events, as documented, do not name the other side; not checked live here) |
| same, extras                                                                  | the open pull requests' review decision, conversations, checks, head, diff size, base/head, author, first comment of each unresolved thread (workflows)         | with the pass                                                                                                                                                                          | —                                                                                                             | as for the Workspace rows; thread comments for the markers                                                                                                                                                                                                                                                                                  |
| same, linked items by URL; `readNow`; `refresh`                               | the open tasks' items outside the search; a card an operation needs; an item REST saw move                                                                      | with the pass; on demand; when REST saw it move                                                                                                                                        | —                                                                                                             | the same item fields as the search                                                                                                                                                                                                                                                                                                          |
| same, while off, `tickOff`                                                    | linked items                                                                                                                                                    | every 20 min                                                                                                                                                                           | —                                                                                                             | as above                                                                                                                                                                                                                                                                                                                                    |
| orchestrator watches, `GitHubFreshness` (`orchestrator/githubFreshness.ts`)   | which items are assigned to me                                                                                                                                  | every `FRESH_MS` (20 s), longer when its requests would pass 240 a minute                                                                                                              | `GET /issues?filter=assigned&state=open` (3 pages)                                                            | —                                                                                                                                                                                                                                                                                                                                           |
| same                                                                          | each registered Project's cards (moved: `updated_at`)                                                                                                           | same                                                                                                                                                                                   | `GET /{orgs,users}/{owner}/projectsV2/{n}/items?q=is:open assignee:@me` (5 pages)                             | —                                                                                                                                                                                                                                                                                                                                           |
| same                                                                          | each tracked item (open: every round; closed or merged: every 6th)                                                                                              | same                                                                                                                                                                                   | an Issue's `GET …/issues/{n}`; a pull request's `GET …/pulls/{n}` and, open, its head's check runs and status | —                                                                                                                                                                                                                                                                                                                                           |
| same                                                                          | notifications, as a wake-up (never marked read)                                                                                                                 | same, within `X-Poll-Interval`                                                                                                                                                         | `GET /notifications` (Last-Modified)                                                                          | —                                                                                                                                                                                                                                                                                                                                           |
| dependency sync, `writeBlockedBy`                                             | the blocker's REST id, for the write                                                                                                                            | on a sync                                                                                                                                                                              | `GET /repos/{o}/{r}/issues/{n}`                                                                               | —                                                                                                                                                                                                                                                                                                                                           |
| workflow placement, `changeWorkflowPlacement`                                 | the Issue's state, assignees, its item and lane on the Project, the owner's kind                                                                                | on a move                                                                                                                                                                              | the Status field and its options: `GET /{orgs,users}/{owner}/projectsV2/{n}/fields`                           | the verification read: an Issue's Project items are not in REST (it lists a Project's items, not an Issue's), nor is the owner's kind without a 404                                                                                                                                                                                         |
| `readGitHubLogin`, extension updates and installs                             | who I am; releases; contents                                                                                                                                    | on demand                                                                                                                                                                              | `gh api user`, `gh api repos/…` (already REST)                                                                | —                                                                                                                                                                                                                                                                                                                                           |

What a watch sees decides what is read: an item whose REST answer moved
is read again by URL (`refresh`: one GraphQL request for up to 20, its open
pull request's details included); a change in which items are assigned,
in a Project's cards, or a notification asking something of me (assigned,
review requested, mentioned) about an untracked item wakes a pass. A pass
is skipped while every watch was read without a failure in a round that
began after the last pass began and nothing woke one; any failure (no token,
a refusal, a limit, a Project REST does not know) is said in the GitHub
card's "Last error" ("REST change detection: …") and passes are read at the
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

| writer (file)                                                     | what                                | REST                                                                                                                                                                                             |
| ----------------------------------------------------------------- | ----------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| dependency sync, `writeBlockedBy` (`orchestrator/githubItems.ts`) | add a blocked-by                    | `POST /repos/{o}/{r}/issues/{n}/dependencies/blocked_by` `{issue_id}`                                                                                                                            |
| same                                                              | remove one                          | `DELETE /repos/{o}/{r}/issues/{n}/dependencies/blocked_by/{issue_id}`                                                                                                                            |
| workflow placement, `changeWorkflowPlacement`                     | put the Issue on the Project        | `POST /{orgs,users}/{owner}/projectsV2/{n}/items` `{type: "Issue", owner, repo, number}` (its answer's `id` is the item's)                                                                       |
| same                                                              | move its lane (Status), or clear it | `PATCH /{orgs,users}/{owner}/projectsV2/{n}/items/{item_id}` `{fields: [{id, value: option id or null}]}`                                                                                        |
| same                                                              | assign, unassign                    | `POST` / `DELETE /repos/{o}/{r}/issues/{n}/assignees` `{assignees: [logins]}`; GitHub silently leaves out whom it will not assign, so the answer's assignees are checked and a miss is a failure |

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
REST's client is backing off (until when, and why), or a `retry-after`
runs; **stale** once its reset went by or a request failed after it was
read; the reading otherwise. A failure, and the first success after one,
republish the board at once (at most once a second), so the card does
not wait for something else to publish. `orchestrator status` says the
same, in the same words. (The bug this replaced: the card's rate limit
was the last successful GraphQL answer's `rateLimit`, kept through every
failure after it, beside headers never marked old — so it showed budget
left while every request was being refused.)

**What it costs.** GraphQL points by GitHub's formula (each connection asks
as many requests as its `first`/`last` times its parents'; their sum over
100, at least 1), for N tasks of one Issue and one open pull request each,
all assigned (one search page), with workflows (the thread comments) and a
Workspace on each task's branch:

- A pass: the search page ≈ 9 (100 × 9 connections over the two
  fragments) + the pull details ≈ 1.02 N (`reviewThreads` 100 and its
  `comments(first:1)` 100 × 100 per pull) — 19 at N = 10, 40 at N = 30.
- A Workspace branch: 1 (pull request) + 1 (Projects) a round.
- A `refresh`: ≈ 1–2 (one item and its pull request's details).

|                                                                                        | N = 10    | N = 30             |
| -------------------------------------------------------------------------------------- | --------- | ------------------ |
| before: passes at 90 s (40 an hour)                                                    | 760       | 1,600              |
| before: Workspace rows, every minute                                                   | 1,200     | 1,920 (16 a round) |
| **before, an hour**                                                                    | **1,960** | **3,520**          |
| after: passes at the 10-min floor (6), plus woken ones (≈ 4 an hour)                   | 190       | 400                |
| after: `refresh`es, each item moving ≈ 4 times an hour, 1.5 each                       | 60        | 180                |
| after: Workspace rows at the 5-min floor (24 a branch), plus CI moving (≈ 15 a branch) | 390       | 620 (16 branches)  |
| **after, an hour**                                                                     | **≈ 640** | **≈ 1,200**        |

About a third of what it was, and what remains scales with how much
moves, not with time. The REST side costs the `core` budget only for its
200s (an item that moved, a page that changed); its 304s are free. A round
for N = 30 asks ≈ 125 URLs (3 + 1 + 1 + 30 + 90), so it runs every ≈ 31 s
within its 240 a minute; for N = 10, every 20 s.

### What goes to the leader, and how

The leader acts only in **leader turns**, each about one subject:

| leader turn | when |
| --- | --- |
| screen an escalation | the loop's `screen`: a member's escalation, or a `member_question` |
| notices | the loop's `notify`: `start_member`, `stalled`, `gate_overdue`, … ("Notices to the leader") |
| `gate.check` | external gates due (every 30 minutes on the clock's slots), all in one turn, on the gate checker |
| `agent.untasked` | a managed agent bound to no open task |
| `timer.review_plan` | every 30 minutes while a task is open and something moved ("The plan review") |
| `timer.elapsed` | one of the person's `[[orchestrator.timers]]` |
| `custom.*` | a script (`orchestrator emit`) |
| the person's words | a request from the board's +, an agent handed over (`human.manage_agent`), the person's words to the main leader |
| `devhub.init` | the orchestrator starts: to the main leader itself |

Each goes through `run_background` as one leader turn (a fork, "Forked
turns"). The person's own words go ahead of everything else waiting.
`[orchestrator] events` filters which of these reach the leader (patterns
over the type, the last match deciding); the loop's own turns (screening,
the notices) are not filtered.

## The plan

Every open task is a node of **the plan**: a directed acyclic graph of the
orchestrator's work (`model/plan.ts`), kept in `orchestrator-tasks.json`
beside the tasks (`gates`, `edges`). The leader places every task in it;
DevHub derives from it what is suppressed, what is late and what is stuck.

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
`--priority-after T`, and with none goes below the lowest. A done task
drops its priority. `timer.review_plan` has the priorities re-checked.

### Pinned tasks

The person pins a node of the graph (ピン留めする in its popover;
`Task.pinned`). A pinned task **goes as in full whatever the mode**: in off
it is not suppressed by the mode, and in every mode its runs start past
`run_background`'s limits — and count toward them. `task done` drops the
pin; the pin is the person's alone. `task plan` marks it `· ピン留め`.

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
- Commands: `task new --after A,B --before C`, `task after T A,B`,
  `task before T C` (`--remove` takes an edge away). A node is `12` (or
  `%12`, `t12`) for a task, `g3` (`gate=3`) for a gate.
- **The dependencies as one change: `task deps set T=A,B T2= T3=C …`.**
  Each word gives one task's whole set of _tasks_ it comes after (`T2=`:
  none); its gates are left as
  they are (they have their own commands). The edges to take out and the
  ones to put in are worked out from the plan as it is, applied to it as
  one edit, checked on the result as a whole — a cycle, a task not there,
  a done task, the gate rule — and written in one commit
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
`OrchestratorService.#syncDependencies`):

- **When.** On every GitHub reading (`GitHubSourcePorts.polled` →
  `githubPolled`), never on a store change (what the sync writes does not
  set it off again). Every Issue DevHub reads — the search's, and the
  open tasks' linked ones read by URL — is read with its blockers
  (`blockedBy(first: MAX_BLOCKED_BY)`: id, URL, title, state). An Issue
  whose list was cut short or not given is not judged that time.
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
  limits, one write at a time, a second apart), at most `SYNC_WRITES` (10)
  changes a sync, one sync's writes in flight at a time. Each change is
  answered on its own: one refused does not hold the others back. The provenance takes a write in
  only once GitHub answered it; an Issue written is not judged until a
  reading of it shows the write, for at most `SETTLE_MS` (30 minutes:
  `#settling`, so an answer read before the write landed never reads as
  GitHub having changed it back).
- **Failures surface, once each**: a change GitHub refused, or a request
  that could not be sent, is logged and told to the leader once, as a
  turn of its own held while off (`custom.dependency_sync`: 「[依存の
  GitHub 同期] …」), and that pair is not
  tried again for `SYNC_RETRY_MS` (an hour). A task made for a blocker and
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
devhub --tell sure 6f1c…            # an agent's gate is held for a second look first
devhub --tell task gate pass 4 --note "Slack で OK"
devhub --tell task gate wait 4 --note "Slack のスレッドを確認: まだ返事なし"
```

- **Conditions** (1 to 8, any of; `model/gateConditions.ts`):
  - `changed:<owner/repo#N|URL>` — any change to an Issue or pull request
    **outside the task's own cards** (waiting on our own change is not
    waiting), counted from when the gate is armed;
  - `cmd:'<shell>' every=10m` — run on the satisfier's machine and folder,
    met on exit 0;
  - `time:<datetime>` — met when it comes, in every mode;
  - `external:'<what>'` — what only its satisfier can say; met by
    `task gate pass G`.

  Refused at `--until`: `checks-passed:` / `checks-failed:` (checks are
  events, never waited on), `lane-left:` (the workflow says what a lane
  means), and the one-outcome kinds.

- **The satisfier** (`--by`) is required: an agent, a task (`%7`), or a
  named party outside DevHub. **Never the person** (`human`, `person`, `人`,
  `マスター` are refused): work only the person can do is an escalation. A
  gate of times alone is the clock's.
- **`--expect` is required**: past it, `gate_overdue` ("Gates in the pass").
- **A gate holds something**: `--before` at least one node; `--after` arms
  it only once those are satisfied.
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
  gate before a task no longer `waiting`/`deferred` loses its edge to it; a
  `changed:` gate on what became the task's own card loses its edge; a gate
  whose satisfier waits on what it holds is removed. Each removal is logged
  and kept for the leader as a one-off row of the ledger (`gate_removed`,
  about DevHub), said as a `custom.gate_removed` turn once a leader takes
  it, and gone once said.
- **A second look, for an agent's gate.** A gate an agent adds is checked
  in full and **not written**: the answer is a short prompt per kind (could
  an assignment or an edge say it instead?) and 「それでも進める場合は
  devhub --tell sure <confirm-id> を実行してください。」. `sure <id>` runs
  exactly the held command, checked again. The person's and DevHub's calls
  are not held.
- **The external gates' checks.** A gate DevHub cannot read itself (an
  `external:` one) is **due** every 30 minutes (`GATE_CHECK_EVERY_MS`), on
  the wall clock's slots (:00, :30). Every gate due goes in one
  `gate.check` turn on the gate checker, a line each; it answers
  `task gate pass G --note …` or `task gate wait G --note "<what it checked,
what it found>"` (the note required). Unanswered, it stays due. A gate
  past its expected time is `gate_overdue` instead.
- **Targets are links.** Each condition says where it opens (`urls` on the
  wire: an item's URL, every URL in an `external:` condition or a note),
  drawn as link chips wherever the gate is named.

### Weights, deadlines and the latest finish

- **A task's estimate** is S, M or L — ½, 1 and 2 **units**, M (one unit)
  when none is given; **a unit is two hours of an agent's work**
  (`UNIT_MS`). A **time gate weighs its real time**: the time left until
  it opens. Other gates weigh nothing: how long they take is their
  _expected_ time (below), which says when they are stalled, not how long
  the path is.
- **The remaining weight** `W(t)` of an open node is how long from `t`
  until it can be finished if every open task before it takes its
  estimate and every time gate opens when it says: the longest path
  through the open nodes before it, in ms. It is `max(a, C − t)` — `a` the
  heaviest chain of estimates, `C` the latest a chain through a time gate
  can end (`Plan.form`) — so between graph changes it is either constant
  or falls with the clock.
- **A deadline** belongs to a task: a goal (no successors) or a milestone
  (`task new --deadline`, `task deadline T <datetime>`, `--clear`). When it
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
- **Unplaced**: an open task with neither its own deadline nor a derived
  one. `task new` refuses to make one (put it before a goal with
  `--before`, or give it `--deadline`). One can still be unplaced, and is
  flagged 未配置 on the graph and in `task plan` until it is placed: the
  person's request from the board's + (a task at once, for the
  orchestrator to place), a task kept from before the refusal, and one
  whose placement went away (its goal done, the edge to it removed, its
  deadline cleared). Every task is to be in a plan.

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
  with the plan review's. It is armed again
  on every projection and every change to the store, so a change to the
  graph re-arms it. (A moment beyond setTimeout's ~24 days is armed for
  again from there.)
- **A deadline that passes** with its task open raises `deadline_passed`
  on the task, a notice to the leader ("Notices to the leader"), which
  moves the deadline (`task deadline`) or re-plans. The task's risk reads `overdue`
  until then.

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

Every **30 minutes** (`PLAN_REVIEW_EVERY_MS`), **while at least one task is open**, DevHub sends a `timer.review_plan`
(`main/orchestrator/planReview.ts`, `#announceReview`). With no open task,
nothing is sent: the time passes and the next is an interval on.

- **What it asks.** An agent does not re-plan on its own initiative, so
  the review tells it to: read the plan (`task plan`), re-check the order
  of the dependencies and the deadlines, and restructure it — `task after`
  / `task before`, `task deadline`, `task new`, `task done`, gates —
  wherever something will not make it in time, or the person's later words
  mean other work should come first. It ends by saying what changed,
  `計画: <変えたこと>`, or `計画: 変更なし — <短い理由>`.
- **What it carries: why it is due, and nothing of the plan.** One line of
  what moved since the last review (`前回から: %7 完了、gate=3
満たされた、人の行い 1 件`; `reviewChanges`, at most six, then a count),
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
  ranked above one that can, and asks to reorder (`task priority set`)
  or to say why the order stands. A task whose state moved (処理中 →
  待機 / 回答待ち and back) and a gate past its expected time count as
  changes, so the review is not skipped while one stands (`%9 待機に`,
  `gate=3 予定超過`); `gate_overdue` comes to the leader as a notice, and
  the order is the review's to keep.
- **Every open gate, asked whether it is still right.** The line also
  lists the open gates (at most 10): each one's id, its age, what it waits
  on, by whom and before which task (`開いているゲート: gate=3 (2日前から;
#9 が変わったら, by carol, %7 の前)`), and asks of each not whether it
  is met but whether waiting on it is still the right call: could the work
  go on without it, or be split so part proceeds; is the blocker right (the
  item assigned to whoever really blocks it, in a waiting workflow state for a
  real reason); has it gone stale (the plan changed, the thing came another
  way). One that is not is removed or replaced, the reason in the decision
  log; gates the orchestrator added are its own to remove. The charter
  asks the same whenever a handler looks at a task's gates.
- **The plan as data** (`devhub --tell --json task plan`): `tasks` — each
  open task's `id`, `title`, `status`, `plan`
  (its predecessors and successors, deadline, latest finish, risk:
  `behind` / `late` / `overdue` / `stalled`, `unplaced`, its priority), `agents` (id, name, live,
  status) and `questions` (each open one's `esc`, title and contact
  `agent`); `run` — the limits' counts as the header has them, and `order` (the plan
  order); `gates` — each gate's conditions, satisfier,
  expected time, `stalled`, and for an external one its `check` (every,
  last, note, next); `needsAction` — the plan's states that hold. `board`
  is the screen's data (tasks by status, the mode, the forks); `task plan`
  is what to edit from.
- **Skipped when nothing changed.** A review that would read what the last
  one read is not sent: no task's revision, completion, agents or state,
  no edge, no gate (met, added or overdue), no risk, no order moved, and
  the person did nothing (an answer,
  direct words, a request, an agent handed over) since. The log says
  `plan review skipped`. A night waiting on the person costs nothing.
- **It blocks nothing.** It is a fork of its own on its own subject (`plan
review`), run beside the others.
- **When.** Counted from the last review — `reviewedAt`, kept in
  `orchestrator-tasks.json` across launches — or from the orchestrator's
  start (its `devhub.init` has it read the board), or the last time one was due,
  whichever is latest. An orchestrator restored that was never reviewed is
  due at once. Never while off; one that came due while off goes with the
  turn-on's delivery. `board --json` (`planReview`) says when the last went
  and the next is due.

## The leader

The leader decides; it never does hands-on work. It acts in **leader
turns**, one subject each ("What goes to the leader, and how"), and in its
main session when the person talks to it.

### Forked turns

Every leader turn is a **fork of the main leader's session**, made by
DevHub at the process level (`main/orchestrator/forks.ts`,
`AppController.startOrchestratorFork`; `[orchestrator] fork_deliveries`,
default on):

- **How.** A GUI agent in the orchestrator's Workspace on Claude Code
  (`[orchestrator] model`, `effort`, `env`), `--resume <the router's
session> --fork-session`: the router's whole conversation, its charter
  and its tools, its first request read from the router's prompt cache.
  A Codex leader forks with Codex's own `thread/fork`. Its first message is
  the turn's subject exactly as the router would have been sent it — the
  person's words first, as typed — then DevHub's note: it is a fork; handle
  this itself, without subagents; end with a 1–3 line summary, and a
  `リーダーへ: …` line only for what the router itself must act on; then the
  summaries of earlier forks the router has not been told yet.
- **One subject, one fork.** A fork handles exactly one subject (a task, an
  escalation, a gate check, an agent), so it reads nothing it does not
  need. The gate checker is the exception that is not a fork: a short fresh
  session on the `gate_checker` purpose's profile, with its own small
  charter, that only says whether each gate due is met.
- **Concurrency** is `run_background`'s (`FORK_CAP` 3, saving 2; the
  person's words and screening at full's cap in saving too; a pinned
  task's past the cap, counted). One fork per subject at a time: the loop's
  `is_working()` already keeps a second one away.
- **A turn that went stale while it waited is dropped** before its fork
  starts (its subject no longer needs it: the escalation closed, the task
  started), logged as `dropped-stale`. The person's words never are.
  DevHub's own turns are read level, off the store as it is then: a
  screening only while its escalation waits for screening, a notice turn
  only while every notice it gives still stands (and none is underway:
  "Notices to the leader"), a member's question only while it is
  unanswered. A failed fork held and then sent to the router
  is checked the same way first.
- **In the window** a fork is a helper under the Orchestrator row, named
  for what it handles (「!12 の対応」, 「%7 の対応」), under 処理中 while it
  works; when its turn ends DevHub reads its last message as the summary
  and closes the row (its session stays to resume).
- **Its turn is over by its conversation** (`forkTurnOf`): once it is idle
  after it was seen at work, or with nothing left queued for it, DevHub
  reads its conversation, and the turn is over only once a turn ended
  after its last message; the summary is what it said after that message,
  never the router's conversation it was forked from. Idle with nothing
  queued is not enough: right after its message is typed the CLI is still
  idle before it starts, and a fork closed there said nothing
  (「(要約なし)」) — a screening was forked again every second, each
  closed at once. A turn too short to be seen working is still over by its
  conversation. The round that types an agent's words reports it
  `working`, not the idle it was read at before the send, so nothing —
  a fork's end, a router turn's, a nag's answer — is read off that stale
  idle. A fork idle with nothing queued and no turn over for
  `FORK_TURN_WAIT_MS` (5 minutes) has **failed**: said, held, then the
  router's, as any fork that broke. On the Orchestrator
  screen the forks are a line in the router's composer footer — `⑂ 2 forks
working · 3 queued · 1 failed` — each row its state, label, current
  activity and run time; a working fork's row opens its transcript
  filling the pane. A failed fork stays, says why, and **メインリーダーに
  渡す** sends its subject to the router now (by itself after 5 minutes,
  `FAILED_HOLD_MS`); **取り消し** drops a waiting or failed one (the person's
  words only after a confirmation). `devhub --tell orchestrator forks
[--json]` and `orchestrator forks drop <fork-N> | --all-waiting` do the
  same from the command line.
- **A router with no session yet.** A fork needs the router's session; at
  a launch it may have none. The fork's turn is put back (not failed), and
  DevHub sends `devhub.init` to the router itself; once that turn ends, what
  waited forks as usual. After `SESSION_INIT_TRIES` (2) inits that made no
  session, a turn goes to the router itself.
- **Not forked** (delivered to the router itself, which then forks in its
  own conversation as the charter's fallback says): `fork_deliveries`
  off, an orchestrator not on this Mac, no session file, a fork that could
  not start, and after its hold one that failed.
  The router's turn on them is its leader turn about their tasks (確認中)
  until the router is seen at work once its CLI took the words, and then
  not. Provisionally, until the turn is read off the router's
  conversation as a fork's is: words its CLI never takes (held back,
  cancelled, with its router still there) close the turn as a DevHub bug
  (`router_turn_lost`). A router that went (the person stopped it, or
  another was assigned) closes its turn with a log line and no bug, the
  words it had not taken with it, however many sends there were. And
  so do words a router at rest has not taken, or took and was never seen
  at, within `FORK_TURN_WAIT_MS` (`router_turn_unseen`). A turn is never
  left open for good nor closed silently; what it carried (a person's
  answer included) is in the bug.
- **The summaries go back to the router, batched** — but a gate check's
  answers are on its gates and a screening's verdict on its escalation:
  those tell the router nothing. Kept pending, carried
  in every later fork's first message, and told to the router as one
  message (`[リーダー] …`, a line each) once `SUMMARY_BATCH` (8) gather, at
  once when one carries `リーダーへ:`, and before anything else is sent to
  the router. Never on a clock. The router answers 「了解」.
- **A fork acts for the orchestrator**: what it opens is managed, and an
  answer it reads with `escalation show` is acknowledged.

**Why at the process level.** Claude Code has no host-side way to start a
subagent or a fork without a model turn (no stream-json `control_request`
runs the Agent tool, and `fork_conversation` forks into a Remote Control
session only). Measured with a ~50k-token router: a router turn plus its
fork subagent took 4 requests and 203,684 cache-read tokens; DevHub's
process fork, 1 request and 50,556. A fork's input is mostly a cache read
of the router's prefix (≈ 110k weighted tokens for a 150k router), which is
why forks run on the leader's own model and the gate check does not fork.

### The person's words

The person's words reach agents **as their own message**, exactly as
typed, never inside `event_prompt` or a template: an auto-mode classifier
treats text quoted inside a prompt conservatively and may refuse what the
person just asked for. The message starts with the ids naming where it
comes from (by id, never by title): an answer `!12 「承認する」` (words that
are not exactly an option's text name the option first: `!12 選択肢「承認する」
「…」`); a request `%3 人からの依頼 (…):` and the text from the next line;
an instruction `%N へのマスターの指示 (…):` and the words.

- **An answer** is the task's `escalation_answer`, delivered by the loop
  to its addressee ("Escalations").
- **An instruction about a task** — written in the composer at the foot
  of the task's popover ("The task popover's composer"; ⌘Return sends) —
  is the task's `instruction`, sent by the loop to the member even while it
  works ("The loop"). A done or gone task, or neither words nor a picture,
  refuse it. Its pictures go with it ("Pictures with the person's words").
- **A request** from the board's + is a task at once and a leader turn
  ("Requests: the board's +").
- **An agent handed over** (`human.manage_agent`) is a leader turn: adopt it
  (`task bind` to a matching open task, else `task new` and bind).
- **The person writing to an agent directly** goes to that agent as
  always, and, when the agent is a task's member, starts direct talk (the
  member's `directTalk`, "What is on the task"); its end gives
  the notice `direct_talk` for the leader to catch up ("Notices to the leader"). Their words go
  to the decision log as a `correction`.
- **The person writing to the main leader** is a turn of the router, as in
  any conversation; it closes nothing, even naming `!12`. Their words go to
  the decision log as an `instruction`.
- **With no orchestrator running** the person's words wait, in order, and
  go once one starts.

**A maintenance turn is not work.** A turn that only compacts the
conversation (DevHub's keep-warm `/compact`, or one the person typed), a
CLI starting again on its session (`/resume`, Restart Session, a wake from
sleep), and the past replayed after a restart of DevHub
(`restoring`) are read as maintenance (`isMaintenanceTurn`,
`model/conversation.ts`): nothing is typed into the agent meanwhile, but
none of them is work — none moves a task or a nag's fingerprint, raises
`direct_talk`, notifies "finished" or raises the unread mark.

### What reaches the main leader

Every leader turn is a fork of the main leader, so what reaches the main
leader (the router, the original session) is (`routerReach.test.ts`):

- **The forks' summaries**, batched (`routerSummaryMessage`, as above): a
  fork's summary is kept pending and told once `SUMMARY_BATCH` gather, a
  `リーダーへ:` line asks for it, or it is about to be told something else.
- **Every answer of the person's**, whoever it went to (`#copyAnswer`):
  a member's escalation answered, a CLI prompt answered, a rule's
  「リトライ」, and the person's instruction about a task. Sent at once
  as a summary line under `fork_summaries` (whose header says to answer
  only 「了解」): `[リーダー] !12: マスターが答えた (<who it went to, who acts>。中継は要らない): 「<their words>」`.
  Not when the main leader is the delivery's addressee (no fork took it:
  it was sent the answer itself), so it never has it twice. Nothing more
  goes to the decision log for it than the answer itself puts there. (A
  delivery whose fork then fails comes to the main leader as below,
  after the copy.)
- **`devhub.init`** at its start (`init_prompt`), to the main leader itself.
- **A delivery whose fork could not start or broke** (held for the person
  first, `FAILED_HOLD_MS`), and a delivery DevHub could not fork (the
  setting off, no session yet).
- **What the person types** in its own conversation.

A gate check's answers are on the gates: nothing of it goes to the main
leader. Every fork gets the same charter as the main leader (role `fork`),
so the prompt cache is shared; only the gate checker has its own (`gate`).

### The decision log

The master's decisions, and nothing else: `decisions.jsonl` beside the
task store (`main/orchestrator/decisions.ts`). A record is made when the
master answers an escalation (`answer`), talks to a member directly
(`correction`), or tells the leader something — a request from the board,
an instruction from a task's popover, or their own words to it
(`instruction`). The record is made at once, with
their words as written, so a search finds it the moment they are said
(`decisions search` marks it 「要約中」 meanwhile). A `quick_text` step
(`decisionPrompt`) then summarises the words: 「決定: …」 (what was decided)
and 「範囲: …」 (what it applies to) replace the record's text, under the
same id (the file gets the id again; the last line of an id is the record).
The words stay on the record and are searched too, so what matched before
the summary still matches. With no usable `quick_text` profile, or when the
step fails or comes back empty, the words as written stay the record and
the reason is logged; a record whose summary never came (DevHub quit
first) is kept as written, and its id logged on the next start. Sessions only search it:
`decisions search <words> [--task T] [--since 3d|2026-11-12] [--kind
answer|correction|instruction] [--last N] [--json]` (every word,
case-insensitive; `%12`, `!5` match too; newest first) and
`decisions show <id>`. `decisions add`, `decisions ng` and `decisions
revert` are refused with a hint. Nothing else is logged: no fork
summaries, plan changes, completion notes or leader answers. A record of a
kind no longer made (a log from before) is ignored on load. A fork's
memory past its own context is the current state (`task show`, `task
plan`, `escalation show`) and, for the main leader, the forks' summaries.

### Waiting on background work

**Leaders.** The router, each fork and the gate checker run one pass and
end it. The charter and the forks' first messages
say so (`NO_BACKGROUND_WAIT`, `backgroundWait.ts`): no waiting on background
shells, Monitor/until loops, `sleep` or polling, background subagents or an
agent; anything that takes over about a minute goes to an agent
(`agent send`) and the pass ends; DevHub tells you when something changes;
background work started is stopped before ending.

DevHub holds it off the agent status it already derives: `background` is a
session whose turn has ended while something it started in the background is
still listed (`Transcript.backgroundTasks`). A foreground call, however long,
is `working` and never counts (the data cannot tell a foreground call that
waits from one that works).

- `BACKGROUND_WAIT_MS` (60 s, a constant like the other timings of the
  mechanism) in `background`, with no turn between: DevHub sends the session
  one message — stop the background work now (TaskStop / kill) and end the
  pass; the work goes to an agent.
- `BACKGROUND_WAIT_MS` after that, still (or again) in `background`: DevHub
  ends the pass. A fork is closed as if its turn ended — its last message
  its summary, its slot freed; the loop's next pass does what is still
  missing. The router has its stoppable background tasks stopped and its
  turn interrupted.
- One nudge per wait: a wait ends when the session goes `idle` or away. Each
  step is logged.

**Members: illegal waiting.** A member must not wait on background work —
a dev server, a watcher, a long build, CI — neither by ending its turn with
background tasks left running, nor by sitting in a blocking `sleep` or
poll call. A member whose turn ended with only background tasks listed is
not working ("The loop"): the nag has it (and its text says not to end a
turn to wait). The watcher is for the other case: a turn in progress.

- **The watcher** (`waitWatch.ts`) judges **only a turn in progress**: a
  member whose turn has run for a whole `WAIT_CHECK_MS` (10 min), and every
  interval after while it runs (a new turn starts the count again). **An
  idle member is never judged** — an ended turn is the loop's to nag — and
  neither is a turn waiting on the person (a pending permission prompt, or
  its CLI's question, AskUserQuestion). An escalation of its task, DevHub's
  `stalled` notice included, does **not** exempt it: waiting inside a turn
  is never the member's to do. The latest 30 entries of its transcript —
  its words and each tool call compactly (command, foreground or
  background, status, how long it has run; `activityExcerpt`) — plus the
  CLI's background task list go to the `quick_text` purpose's profile (no
  usable profile: no check) with one question: BACKGROUND (the turn runs
  only to wait on background work), FOREGROUND (a running call that only
  sleeps or polls with no progress), PROGRESS or UNCLEAR. A turn whose
  transcript has not changed since its last look is not asked again; one
  that ended, or came to wait on the person, while the question was out is
  not interrupted.
- **On BACKGROUND or FOREGROUND, DevHub acts, then tells**, in this order:
  1. interrupts the member's turn, if one is running;
  2. stops its running tool call or command and every background task its
     CLI lists (TaskStop, or the process killed);
  3. sends it one message (`illegal_wait`): do not wait — raise an
     escalation saying what you are waiting for and why (a leader turn
     screens it), or go on with other work; DevHub tells
     you when something changes.

  This is the one place DevHub interrupts a member; it is the person's
  instruction that waiting is never the member's to do.

- **One outstanding at a time.** After the message, nothing is re-sent to
  that member until it has taken a turn on it and the transcript has
  changed since; then it is judged afresh. The message is a row of the
  ledger about the agent, its marks the transcript it judged, so a restart
  of DevHub does not send it again.
- **The last verdict is on the task** (`Task.waitVerdict`: verdict, agent,
  when, what was stopped), shown in `task show`, the task's popover and
  full page (「待機判定: BACKGROUND 10:12 — dev server を停止」), and logged
  (`wait check …`).
- Nothing is watched while the mode is off, except a pinned task's
  members, nor while the person is talking to the member directly.

### Purposes: `[orchestrator.purposes]`

```toml
[orchestrator]
usage_limit_percent = 90         # a provider at or over this % of a usage window is skipped
worker_guide = """
実装は通常は Sonnet、重ければ Opus。レビュー系は Codex が得意。調査は Opus。
"""

[orchestrator.purposes]
quick_text   = ["codex-luna-low", "claude-haiku"]
gate_checker = ["claude-haiku", "codex-luna-low"]
chore        = ["claude-haiku", "codex-luna-low"]
research     = ["claude-opus", "codex-sol"]
solver       = ["claude-sonnet", "codex-sol"]
review_light = ["codex-sol", "claude-sonnet"]
review_deep  = ["claude-opus", "codex-sol"]

[[agent_profiles]]
id = "codex-luna-low"
display_name = "Codex Luna (low)"
kind = "codex"
presentation = "gui"
args = ["-m", "gpt-6-luna", "-c", "model_reasoning_effort=low"]
hidden = true
description = "trivial text only: classify, pick, summarise"

[[agent_profiles]]
id = "codex-sol"
display_name = "Codex Sol"
kind = "codex"
presentation = "gui"
args = ["-m", "gpt-6-sol"]
description = "implementation and review on Codex's plan"

[[agent_profiles]]
id = "claude-haiku"
display_name = "Claude Haiku"
kind = "claude"
presentation = "gui"
args = ["--model", "haiku"]
hidden = true
description = "light bounded work with tools: checks, lookups, mechanical edits"

[[agent_profiles]]
id = "claude-sonnet"
display_name = "Claude Sonnet"
kind = "claude"
presentation = "gui"
args = ["--model", "sonnet"]
description = "normal implementation and judgement"

[[agent_profiles]]
id = "claude-opus"
display_name = "Claude Opus"
kind = "claude"
presentation = "gui"
args = ["--model", "opus"]
description = "design, hard investigation, deep review"
```

The person maps each fixed **purpose** — what a session is started for —
to an ordered list of profiles (one id is fine too); each new session of
that purpose starts on the first profile usable now. DevHub fixes which
purpose its own launches use; the orchestrator names a worker's. Each id
must be a profile shown as a GUI (Claude or Codex), refused on load
otherwise, as is a purpose DevHub does not have. A profile carries its own
kind, model, effort (Claude: `--model` / `--effort` in `args`; Codex:
`-m` or `-c model=…` / `-c model_reasoning_effort=…`) and `env`; what its
`args` leave out comes from `[agents.claude]` / `[agents.codex]`, as for
every session DevHub starts (`docs/agent-gui.md`, "Settings in the
composer"). The purposes (`PURPOSES`, `model/orchestratorSettings.ts`):

| purpose        | used for                                                                                                                                                                                | fallback when unset or exhausted (`PURPOSE_FALLBACK`)                                                        |
| -------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------ |
| `quick_text`   | DevHub's one-shot text steps, no tools, no session (`quickAsk.ts`): summarising a decision for the log, picking the open escalations a worded answer touches (below); text-only workers | that step: none, it is skipped (the words are kept as written, all are listed); a worker: `chore` → `solver` |
| `gate_checker` | the gate checker: a short fresh session (not a fork) for a delivery made of `gate.check` only, that only says whether each gate is met                                                  | `chore` → `solver`                                                                                           |
| `chore`        | workers on a simple, mechanical chore (`--purpose chore`)                                                                                                                               | `solver`                                                                                                     |
| `research`     | workers that investigate and report, changing no code (`--purpose research`)                                                                                                            | `solver`                                                                                                     |
| `solver`       | workers that implement (`--purpose solver`); a worker started with neither `--purpose` nor `--profile`                                                                                  | none: the orchestrator's own profile                                                                         |
| `review_light` | workers reviewing a change for plain mistakes (`--purpose review_light`)                                                                                                                | `review_deep` → `solver`                                                                                     |
| `review_deep`  | workers reviewing at the level of analysis and design (`--purpose review_deep`)                                                                                                         | `solver`                                                                                                     |

Every chain ends at `solver`. There is no `handler` purpose: every other
delivery is a fork of the leader (below), on `[orchestrator] model` /
`effort`. `purposes.handler` is refused on load (`retired_orchestrator_handler`),
and so is `purposes.screener`: screening is a leader turn ("Screening: the
leader's turn").

The old `[orchestrator.tiers]` (`ultralight` / `light` /
`standard` / `deep`) and `tier_limit_percent` are refused on load with the
new keys named (`retired_orchestrator_tiers`); there is no shim. As a guide
from the old ones: `ultralight` → `quick_text`, `light` → `gate_checker` and
`chore`, `standard` → `solver` (handlers: `[orchestrator] model`), `deep` → `research` and
`review_deep`.

The leader — the main session and every fork of it — runs on
`[orchestrator] model` / `effort` / `env`. The gate checker and members run
on a purpose's profile, with that profile's environment.

**The member guide: `[orchestrator] worker_guide`.** The purposes' lists are
the _recommended_ profiles per purpose; how the leader picks a member's
purpose (or, when the guide says so, `--profile`) is the person's policy in
their own words, `worker_guide`, put into the leader's charter (section 14,
`charterFor`). Unset: a short built-in default (`DEFAULT_WORKER_GUIDE`).
Settings has it as a multi-line field (Member guide).

**Every leader turn is a fork, but a gate check.** There is no
`[orchestrator] delivery`: it is refused on load
(`retired_orchestrator_delivery`), and the scratch path is gone. Each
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
its arguments end in `fork <thread>` (`codexForkArgs`, the equivalent of
Claude's `--resume <session> --fork-session`); the parent's turns are drawn
as the fork's own, and a restart resumes the fork, never forks again.
`deliveryArgs` uses it for a Codex parent.

**Usable now.** At every start (never for a running session, which is not
moved) DevHub skips a profile whose provider (its kind):

- has a usage window at or over `usage_limit_percent` (90) until it resets —
  the Task Manager's readings: Claude's 5-hour and weekly from its usage
  reader and the stream's `rate_limit_event`, Codex's primary and secondary
  from `account/rateLimits/updated` and its reader. A provider that gives no
  utilisation counts only when it stops;
- has an agent stopped at a usage limit, until the resume DevHub scheduled
  (`limitResume.ts`);
- is not installed (the reader's `cli_not_found`) or the profile cannot be
  resolved here (checked at each handler start).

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

So with `solver = ["claude-sonnet", "codex-sol"]` and Claude's plan out, a
session starts on Codex's subscription; only with Codex out too does it start
on Claude via the API key (or extra usage). Every fallback purpose's plans are
tried before any paid route. A one-profile chain keeps its order: plan, then
API, then extra usage (`pickPurposeProfile`, `purposeUsability.ts`).

Overload and 429/529 errors that do not stop an agent at a usage limit are
not seen. Every switch is logged (`[devhub] orchestrator purpose
gate_checker: a -> b`), and the Orchestrator row's tooltip has a line per
purpose with its active profile now (`solver: claude-sonnet`; a fallback's
purpose in parentheses; `via API` or `extra usage` when the paid pass
picked it; `exhausted`). When no profile of the chain is usable, the
delivery is held (nothing starts) until the earliest known reset, else
five minutes, and one `no_profile` alarm (on the board's DevHub list, while
the deliveries are held) says which profiles are exhausted and until when.

**Workers.** `agent new` / `issue assign` take `--purpose
quick_text|chore|research|solver|review_light|review_deep` (the purpose's
usable profile, with the same fallbacks) or `--profile`, the explicit
override; never both. `gate_checker` is DevHub's own, not a worker's. From the orchestrator's side a start with neither is on `solver`.
`--tier` is refused, naming `--purpose`. The charter (and `worker_guide`) says which purpose to
pick for what. `devhub --tell profiles` lists each profile's `description`,
purposes and `hidden`. A `hidden` profile is not offered in the person's
New Agent pickers and menus; the purposes and the orchestrator still use
it. In Settings, General has a list editor per purpose (add, reorder,
remove profile ids).

**The intended setup**: gate checks and chores on a Haiku profile, the
`quick_text` step on Codex Luna at low effort with Haiku behind it, the
leader on `[orchestrator] model`, the solver on Sonnet at least, Opus for research and deep
review, with a Codex profile behind each for when Claude's plan is out.

### The person's permission: `[orchestrator] permissions`

Claude Code's auto mode classifier does not take the charter or a skill as
the person's permission — they come from the system side — and refused the
charter's own work (`agent stop`, `agent new`, `escalation screen`) as
"Destructive or Unwanted Actions". So DevHub says the permission in the
person's place, from `[orchestrator] permissions` (a list of `devhub --tell`
command prefixes; the settings window's Orchestrator → Permissions shows and
edits it, and the default covers the charter's work: agents, issue assign,
escalations (screening included), tasks, gates, decisions, the board —
every leader command of `devhub --tell`'s usage, none it retired):

In the person's turn, a fixed text built only from the list
(`model/orchestratorPermissions.ts`, `grantMessage`), saying that the person
set it and DevHub puts it there for them, after the first message of every
orchestrator session DevHub starts — the router's start (`devhub.init` or
the start prompt), each fork's delivery. After,
not before, so a message that invokes a skill still starts with it.

Not as permission rules (`--allowedTools`): the devhub CLI also has dangerous
commands (driving the browser, among others), so the orchestrator still relies
on auto mode's classifier for every call, with the grant to go by.

Nothing irreversible is granted whatever the list says: an entry naming
delete, remove, rm, force, push, merge, release, deploy or publish is refused
by the settings and left out of the grant. Deleting data or branches,
force-pushing, merges, releases and deploys that reach other people, and
messages to outside services stay the person's to confirm.

### Requests: the board's +

The **+** in the board's header (or `Cmd+Q +`, "Orchestrator: New
Request…" in the palette, which shows the screen first) opens a small
composer under the header — the conversation's box — for asking the
orchestrator for something. ⌘Return (or 送信) sends it, Esc closes it and
gives the keyboard back to the +.

- **It makes a task at once**: a task whose title is the request's first
  line and which keeps the words as typed (`human.new_request`), a root of the plan
  (グラフ, 未配置) straight away until the orchestrator places it. There is
  no second kind of item to keep in step.
- **It is the person's words**: a `human.new_request` event, delivered at once as its
  own message (`%3 人からの依頼 (…):` and, on the next line, the
  text as typed) — in every mode, off included (what the person did,
  `by_person`), and never by saving's gates. One sent with no orchestrator running
  waits for one, and goes once it starts, as do the ones kept from before a
  restart (a task's request without `sentAt`).
- **The orchestrator takes it from there**: `task edit` to retitle it, `task
link`, placing it in the plan (`--before`, `task deadline`, `--scope`),
  agents bound to it, `task done`.

## Modes

The board header's **Full · Saving · Off** control (a radio group: one tab
stop, the arrows choose), the palette's **Orchestrator: Full / Saving /
Off** and `devhub --tell orchestrator mode [full|saving|off]` set one mode
(`main/orchestrator/mode.ts`; `orchestrator pause` / `resume` are `mode
off` / `mode full`). The mode is read in one place, by the loop's
`is_suppressed()` and by `run_background`'s limits:

| mode       | the loop                                                                                                                                                                                                                  | `run_background`                                               | GitHub                                                                                      |
| ---------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------- | ------------------------------------------------------------------------------------------- |
| **full**   | every task                                                                                                                                                                                                                | `max_running` (5), `FORK_CAP` (3)                              | searched at its interval                                                                    |
| **saving** | every task: saving differs from full only in concurrency                                                                                                                                                                  | `max_running` 2, forks 2 (the person's words and screening: 3) | as full                                                                                     |
| **off**    | pinned tasks only, and the person's own words (an instruction, an answer they gave); no events recorded; leader turns other than the person's held; the plan review and the timers off (a timer due while off is dropped) | as saving                                                      | not searched; the open tasks' linked items read every 20 minutes (`OFF_LINKED_INTERVAL_MS`) |

- **Turning on** needs no catch-up of its own: the next pass reads every
  task as it stands, records the events that hold then, and does what is
  missing.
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
Opus`, stops only that model and does not count), Codex's when it is read —
stands at `[orchestrator] saving_threshold` (default 80) or more in its
current period, the mode becomes **saving** by itself, and a quiet notice
says why (`Orchestrator switched to saving: Claude's 5-hour window is at 82%
(saving_threshold 80%). …`): a condition toast that hides by itself and
stays in the notice center, taken down when that saving ends.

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
  from off while a window is over is saving at once, with the notice — as
  it would have been, had it been full when the window crossed.
- **Why a setting.** The threshold is the person's to choose:
  `saving_threshold`, a whole percent from 1 to 100, in Settings ▸ General ▸
  Orchestrator, validated with every other setting; left unset it is 80
  and not written. `100` switches only on a full window.

## The row and the screen

- **The row** is the Sidebar's first, above Scratch. It ends with the number
  of open questions — escalations waiting for the person's answer, on every
  task — the one filled badge in the Sidebar.
  The orchestrator agent's status mark sits before it. The orchestrator agent is
  drawn on this row only, not under its Workspace.
- **The row is its Workspace's row**, the way Scratch's row is Scratch's
  Workspace's (`AppModel.orchestratorWorkspaceId`, `orchestratorWorkspaceId`
  on the wire). The orchestrator's folder is never an ordinary row: its other
  agents — helpers the person or the orchestrator start there — are listed
  under the Orchestrator row, in their lanes (below, "The orchestrator's
  work in the Sidebar"), and its `+` starts one there. Selecting one shows its pane as usual. The
  Workspace is labelled `Orchestrator` (the window title, `workspaces`, the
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
- **Its terminal** (the root's) is the board's **ターミナル** tab (below,
  "ターミナル: the orchestrator's terminal"); `Cmd+Q E` and the row's
  right-click **Show Editor** show it. Neither selects the Workspace on its
  own: the person stays on the Orchestrator screen, and a click on the row
  goes back to the board. **Its files** (skills, `decisions.md`):
  `devhub <file>` inside the root, a `devhub:file` link to a file there, and
  a path in a task that no open Workspace holds open in the board's
  **Editor** tab (below, "Editor: the orchestrator's files"), the row's
  Workspace's Editor (`docs/editor.md`). The orchestrator's own pane has no
  right area to show an エディタ tab in, so the board has one. Before, these
  opened in a Neovim DevHub drew in the root's terminal, which is gone.
- **Restarting it**: the row's right-click, while an orchestrator runs, has
  **メインリーダーを再起動** and **メインリーダーをクリーン再起動…**,
  and the palette has both (`orchestrator_restart`,
  `orchestrator_clean_restart`; `main/orchestrator/restart.ts`). Both first
  stop the forks at work; the loop's next pass asks again for what they
  were doing, from the restarted orchestrator: nothing is lost and nothing
  is sent to the router. 再起動 is
  Restart Session on the orchestrator agent (`orchestrator restart`): its
  CLI again with `--resume <its session>`, the same conversation. クリーン
  再起動 asks first, since the conversation goes; then Stop Agent on it and
  a new one in the same folder as the window's Start makes it, a new
  session, `devhub.init` delivered. The plan, tasks,
  escalations, gates and decision log are DevHub's and stay as they are.
- **Selecting it** shows the Orchestrator screen: the board on the left, the
  orchestrator agent's pane on the right. It is the Agents view over the whole
  content area (`NavigationContext` `orchestrator`, `SurfaceLayout`
  `orchestrator`): the page divides its own rectangle, so no new
  `WebContentsView`, z-order or keyboard rule was needed. Selecting the
  orchestrator agent any other way (a chord, `focus A`) selects the row.
- **`Cmd+Q Shift+O`** (`toggle_orchestrator`, "Navigate: Orchestrator" in the
  command palette, rebindable like every chord) goes to the screen, and
  pressed again there goes back to where you were — `Cmd+Q Shift+J`'s toggle
  for Scratch, with a way back of its own (`AppModel.togglePlace`). Both
  directions enter Back and Forward's history at once, as a click on the row
  does. With no orchestrator assigned it still opens the screen, which offers
  Start. The bare `Cmd+Q O` stays the pane step, which on this screen is
  its two halves (below, **Keys**).
- **`Cmd+Q O`** (`swap_split_focus`, "View: Focus the next pane (on the
  Orchestrator: conversation or board)" in the palette) moves the keys
  between the screen's two halves, as tmux's `prefix o` does between
  panes: the **conversation** — a GUI orchestrator's composer (in the
  Conversations view), a TUI one's terminal — and the **board**, back on
  what had them there (a question, a node, the request composer), else the
  page itself; with the **Terminal tab**
  shown, the board's half is that tab's terminal, which takes them as
  choosing the tab does (`BoardTerminalKeys`, so the tab never ends up
  shown with the keys in the board's page). From the Sidebar it is the
  other half from the one the screen has. With no orchestrator assigned
  there is no other half and it does nothing. Main knows where the keys
  are but in one case: a TUI orchestrator's pane and the board are one
  page, so main asks that page for the other half (`toggle`,
  `shell/agents/orchestratorFocus.ts`); the rule is
  `orchestratorFocusMove` in `main/shell/boardTerminalKeys.ts`.
- Start opens `root` as the row's Workspace (nothing selected), so the
  orchestrator's skills and instructions are an editor click away.
- With no orchestrator, the right half says so and offers **Start
  Orchestrator**, from `[orchestrator]` below (in `~/orchestrator` unless
  `root` says otherwise; the folder is made if it is missing).
- Back/Forward are unchanged: its helpers are Agents and its editor is a
  Workspace's, entered in the history as Scratch's are; an entry for one of them highlights the
  Orchestrator row as its own selection does.
- A restart opens on Scratch rather than on this row: the row is not written
  into `state.json`, so an older DevHub can still read the file.
- **The window title** says what the screen shows, for time trackers
  (`main/shell/shellTitle.ts`; the page reports only a task id or a
  file path, `reportOrchestratorView`, and main composes the title):

  | Showing                        | Title                                                                   |
  | ------------------------------ | ----------------------------------------------------------------------- |
  | the board, or the Terminal tab | `Orchestrator — DevHub`                                                 |
  | a task                         | `payments · 本番DBマイグレーション承認 — Orchestrator — DevHub`         |
  | a task, Workspace on an Issue  | `payments #123 · 本番DBマイグレーション承認 — Orchestrator — DevHub`    |
  | a task, Workspace on a PR      | `payments PR #130 · 本番DBマイグレーション承認 — Orchestrator — DevHub` |
  | a task with no agent           | `本番DBマイグレーション承認 — Orchestrator — DevHub`                    |
  | a helper agent under the row   | as any Agent: `helper — Orchestrator — DevHub`                          |

  The Workspace is that of the task's first open bound agent (by its usual
  label; not the Orchestrator's own), so the time lands on that project. That Workspace carries its Issue as everywhere else in the title
  — `#123`, `owner/repo#123` when the Issue is in another repository,
  `PR #130` on a pull request's branch with no Issue, nothing when none is
  known ([window-and-pages.md](window-and-pages.md#the-windows-title)). The
  task's title is put on one line and cut near 80 characters; no question or answer text is ever in the title. It follows
  every open, Back, Forward and tab, and the screen coming back as it was.

## The orchestrator's work in the Sidebar

```text
 Orchestrator        ✓ 1        (folded, as it starts:  Orchestrator   ✓ 6 1)
   ⌄ ● 回答待ち         1        (opened by the person; every lane starts folded)
       ▢ rounding-migration  #128          (folded, as it starts)
   ⌄ ● 処理中           2
       ▢ investigate-500s   #131           (opened by the person)
         └ ◌ Claude
       ▢ review-517  PR #517
   ⌄ ● 待機             2
       ✓ research          △               (a helper: its agent's row)
       ▢ docs-pass  要整理                 (done; kept: the person's agent is in it)
 Scratch
 dotfiles  main
   └ ◌ Claude                   (the person's)
 notes  main
```

Under the Orchestrator row is what the orchestrator is doing, grouped by the
status of its tasks, in the board's order (`shell/components/sidebar/orchestratorLanes.ts`). The rest of
the Sidebar is the person's places, as before.

**What is there.** Two kinds of item:

- **its helpers**: the agents in the orchestrator's own folder, the
  orchestrator agent itself apart (it is the row);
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
  - by `workspace manage W`, or the row's **Manage with Orchestrator**
    (right-click, or `Cmd+Q Shift+M` with the row selected; also in the
    palette, `Cmd+Q :`). With one of its agents selected the same key is
    that agent's Manage with Orchestrator ("Managed agents and Workspaces").

  Nothing the person does takes it out: the row offers Manage with
  Orchestrator only while it is not managed, and the key does nothing on a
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
  and works — the board, links and its right area are as before — but is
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
  other: the row's × (under the pointer), its right-click **Close
  Workspace… / Close Worktree…**, `Cmd+Q Shift+W` with it selected, the
  palette. Nothing about being managed or done holds it: the close is the
  Workspace's own (`closeWorkspaceOrWorktree`), asking first where it
  would lose something — an agent still running (the close confirmation),
  uncommitted changes in a worktree (Close Worktree's question); a
  worktree's branch, pushed or not, stays in the repository.
- **A managed Workspace holding the person's own agents is drawn in both
  places** (the person: 「オーケストレーター側にも通常のサイドにも表示されて、
  どっちのワークスペースもアクティブ状態表示」; `holdsOwnAgents` in
  `ipc/appShell.ts`): under the Orchestrator row with its managed agents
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
  **Manage with Orchestrator** moves just that agent to the Orchestrator
  row's side (its row on the person's side goes when it was their last). A Workspace with only managed agents is under the
  Orchestrator row only; one not managed is among the person's rows only.

**Which status.** The board's statuses in the board's order. An item is
under the first that holds of the tasks its agents are bound to (for a
Workspace, also the open tasks one of whose bound agents ran there):

| status   | when                                                                                                   | heading     |
| -------- | ------------------------------------------------------------------------------------------------------ | ----------- |
| 回答待ち | one of those tasks has an open escalation                                                              | accent dot  |
| 処理中   | one is 処理中, or one of its agents is at work (working, background, on a prompt, still being read)    | working dot |
| 待機     | one is 待機, or one of its agents needs action with no task (stopped, bound to nothing: the △ says so) | idle dot    |

**Done is not a lane** (the person: 「完了タスクは消して … ずっとのこって
いるので、消そう」; the 完了 lane, its 「完了をすべて閉じる」 and its fold are
gone). A managed Workspace that nothing about is open — its tasks done, or
none, and nothing about it needing action — is **closed by DevHub**
(`main/orchestrator/autoClose.ts`): once it has stayed done for a minute
(`AUTO_CLOSE_DELAY_MS`, re-read then, so a follow-up the orchestrator is
about to start keeps it), closed as the window closes it, its worktree
removed and its branch kept. What is in the worktree does not keep it (the
person: 「未コミットの変更があるといってもオーケストレーターやエージェント
が作ったものなのでいらんはず。サイドバーに出てないやつは削除して閉じよう」):
uncommitted and untracked files are the agents' leftovers and are
discarded, unsaved editors and running terminals with them; unpushed
commits stay on the branch. `orchestrator events` says each:
`[workspace.auto_closed] app_12: 完了して 60 秒、閉じた; 未コミットの変更 2
件を破棄 (a.txt, b/c.ts); ブランチ 12-fix に未 push のコミット 2 件
(ブランチは残る)` (or `workspace.auto_close_failed` with why, not tried
again while it stays done). What keeps it, drawn in 待機 with **要整理** on
its row and the reason in its tooltip (`board.tidy`), for the person to
close by hand: an agent in it at work, starting or awaiting an answer
(「エージェントが動作中」), or the person's own agents in it
(「人のエージェントあり」) — a mixed Workspace is never closed, and with no
managed agent left it leaves the orchestrator's side (unmanaged). The
person's own Workspaces are never closed this way. The orchestrator's own
`workspace close` is unchanged; one it closes first is simply gone.

**要対応 is a mark, not a place.** A task nobody moves, or an agent with no
task, wears the △ (the needs-action mark) on its row, wherever the row
stands: it is a flag on the work, not a fourth status, so a row does not
jump to another heading because it needs action — `agentStates.needsAction`,
and the clause in its tooltip. Moving rows between headings only for a
status change keeps the glide (below) for what the work is.

**What a heading is.** The board's word, its colour as a dot, and how many
items are in it. A status with nothing in it has no heading. **The group
and every lane in it start folded** (the person: 「既定で閉じて（トップだけ
でなく recursive に）」; `orchestratorGroup.ts`, `freshFolds`); **a
Workspace in a lane does not fold** — always open, its agents under it
(「オーケストレーターの下、ワークスペースまで畳まれるとは思わなんだ…そこは
たためない仕様でよいよ」). What the person folded or opened — the group,
each lane — is kept for the session (`sessionStorage`; a restart starts
afresh, folded). Nothing opens anything but the person: a new fork, a
question or a lane change shows in counts and badges, not by unfolding
it.
Folded, the Orchestrator row shows how many items it holds, quiet, before
the badge; the badge (open questions) never folds. The disclosure is the row's own
mark: under the pointer or the keyboard the orchestrator glyph turns into a
chevron, which folds the group. With nothing under it the row is exactly the
row it was: no disclosure, no count, not expandable.

**In the rail.** Compact mode's rail draws the group row for row, so every
row stands at the same y in the rail as in the Sidebar it grows into under
the pointer (and as in the docked column): a hand that went for a row in the
rail finds it under it once the rail has grown. The Orchestrator row is its
mark, carrying the badge. A heading is quiet, because it is not somewhere to
go: its lane's colour as a small dot on a hairline across the column ("the
rows below are this lane"), a ring when the lane is folded. An item is its mark, as a top-level row
is in the rail: an agent's status mark (spinner, check, unread dot), a
Workspace's icon; the orchestrator's own marks (⏳, △) are its tooltip's to
say there, as a top-level agent's are its tooltip's. Every one has the same
tooltip, the same click and the same keys as in the Sidebar (a heading folds
its lane; →/← fold and walk; a click on a heading leaves the floating
Sidebar open). Folds are the same state in both, so a folded lane or a
folded group is the one row in both, and a lane change glides in the rail as
it does expanded. `orchestratorLanes.test.tsx` ("the rail and the expanded
Sidebar") holds the rows and the stylesheets to it: the same rows in the same
boxes for every fold, and no rail-only rule that says anything vertical of a
row's boxes.

**What an item is.** A helper is its agent's row. A managed Workspace is
always the Workspace's own row, its agents under it, as anywhere in the
Sidebar — with one agent (almost every worktree the orchestrator makes) as
much as with several or none (`ManagedWorkspaceItem`). It used to be drawn
as its one agent's row; then the Workspace itself had no row, and switching
to its terminal selected nothing the Sidebar showed (the person:
「子供一つしかなくてもワークスペース自体を省略しないで」). It is always
open, as every Workspace in the Sidebar is, and no other row in the
Sidebar ever stood in for its Workspace. Items wear no managed wash: where they are says
it. They are not dragged (their place is the lane's); agents under a
Workspace still are.

**A lane change moves the row, calmly.** One rule each for the eye, the
keyboard and the pointer (`orchestratorGroup.ts`, `useSettledArrangement`):

- **It waits until it stands.** A change of lane, or a new item, is drawn
  once it has stood for 600 ms (`SETTLE_MS`): an agent that has just started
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
  use — moved within the last 1.5 s (`POINTER_IDLE_MS`), or a button held —
  what is drawn is what was drawn: each item in the lane it stood in, a new
  one not yet. The change lands when the pointer leaves the group, or rests
  there 1.5 s with no button down. So a row is never taken from under a hand
  on its way to it, and a pointer left lying there does not hide a change.
- **The keyboard follows the row.** The roving tab stop is the row's id, and
  a row drawn anew under another heading takes the keyboard with it; a row a
  fold takes away hands it to the heading (or the Orchestrator row) that
  folded. Nothing is held back for the keyboard.

**Keys.** The headings are tree items (`aria-level` 2, `aria-expanded`), the
items level 3, a Workspace's agents level 4. `↑`/`↓`/`Home`/`End` walk the
rows drawn; `→` opens a folded heading or group, and on an open one (or a
Workspace, always open) enters its first child; `←` folds an open one, and anywhere else goes to
the parent. Return on a heading folds or opens it. **Digits** (`Cmd+Q 1..9`) are
the person's Workspaces only, counted below Scratch as before: the
orchestrator's come and go, so a digit that pointed at one would point at
another a minute later. They are reached by the row, `Cmd+Q Shift+O`,
`focus`, `devhub:` links and `Cmd+Q N`/`]`, which walk them after the
Orchestrator row's helpers in the order they were opened.

## The screen: グラフ, ターミナル, Editor

The left pane has two tabs, each a page, in this order in the strip (the
arrow keys cycle between them); the orchestrator agent's own conversation
is beside them on the right, whichever is shown
(`shell/agents/OrchestratorScreen.tsx`). What opens is the tab last shown
(kept per window; one kept from when there was a 質問 tab is グラフ), else
グラフ. There is no questions tab: the diagram is where a question is
found (its node glows, the header says 回答待ち n and a click on that puts
the keys on the first such node) and answered — in its popover, or on its
task's full page:

1. **グラフ** — **the plan drawn as a diagram** (`planGraph.ts`): every
   open task and every gate, as nodes, with a line from each to what comes
   after it; done tasks are gone from it, and a met gate is deleted from
   the plan.
   - **Left to right.** The first column is the roots — what can be
     worked on now: a runnable task, a gate being waited on — and the
     unplaced tasks. Right of each node are the nodes that depend on it;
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
   - **The header**: `Needs answer N`, then the two queues, short:
     `Member: ⟳ n/limit of m` (members' runs started, of the limit, of
     all accepted) and `Leader: ⟳ h/cap of j` (forks running, of their cap,
     of all accepted) — the one place `run_background`'s limits show — then
     Waiting and Gates; each node says its state ("What the board shows")
     in its head, never a place in a queue.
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
     node's own edge in it; 遅れ気味 (behind) and 未配置 (unplaced), as warnings;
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
   - **Every node opens a popover**: a click on a task node (any state —
     処理中, 直接対話中, 確認中, 回答待ち, 待機, 予定超過) or a gate, or Enter
     on it (in the tab order like every card), opens its popover over the
     diagram; **開く** in it opens the task's full view, whose back link
     says where it goes: 「← グラフ」, back to the diagram and the popover
     it was opened from.
   - **Popovers are places in Back and Forward.** Opening one is a
     navigation: the entry is the diagram with that popover
     (`{ kind: "graph", popover: "t12" }`), so Back closes it, and from a
     popover reached through another (a 前 / 後 link) Back returns to that
     one; Forward opens it again. **Escape, a click outside, the node
     again or an answer sent close it as Back does** — Back when Back
     leads to the diagram (bare, or with the popover before), so nothing
     just dismissed comes back on a later Back; opened from elsewhere (a
     link), the entry is written over with the bare diagram. A task
     opened with 開く goes back up to the popover it was opened from. Its
     scroll is put back per entry on Back and Forward. Jumping to an agent
     from a pill leaves it open: Back from the agent comes back to it.
     The tabs keep their own history as before.
   - **Popovers over the diagram**, one at a time, anchored beside the
     node (right of it, or left when the pane shows no room; up when it
     would run past the bottom; scrolled inside when tall), absolutely
     placed so nothing moves, with the tokens' one-line edge — no ring, no
     coloured bar. Escape, a click outside or the node again closes it;
     the keys go into it, and back to the node on Escape.
     - **A gate** (a click, Enter or Space): every condition **uncut**
       (`GateWire.conditions[].full` — a node's label and a line cut a
       long `external:` or `cmd:` to 24 and 60 characters, and the popover
       used to show those cut words, with no note at all), its note, who
       satisfies it, when it is expected and whether it is past that, for
       an external one its last check and next, what is before it and
       what waits on it (each a button that moves the popover there), and
       the Issues and pull requests it names as link chips. Everything in
       a popover wraps — a long word, an unbroken URL — and the popover
       scrolls inside when tall; nothing is cut with an ellipsis.
     - **A task** (any but 回答待ち): its number and title in full, its
       state and flags, estimate,
       its deadline or latest finish and risk, 要対応,
       its agents as pills (the contact first; resume and jump as in its
       view), its card tree — the Issue's row, then its pull requests' rows —
       what is before and after it (each a way there: the popover
       moves), and its recent history (gates met, or deleted as empty).
       **Terminal**: each Workspace its agents work in, a button that goes
       to that Workspace's terminal (a deliberate move: Back returns to the
       popover); `t` goes to the first.
       **開く** opens the full view.
     - **A 回答待ち node**: its question **in full** — the whole body
       by the full view's renderer (背景, やったこと, 実行結果, 確認方法,
       決めてほしいこと, マスターに聞く理由, 推奨 …, with its pictures and code),
       the recommendation and whether it can be undone, the contact agent,
       the link chips and the Issue and pull request rows, and the task's
       own facts (as a task's popover has them, folded) — scrolled inside the
       popover (a keyboard stop of its own, where the keys go first), with
       the choices and the answer composer together in the popover's foot
       ("The task popover's composer") while the question scrolls above
       it, so it is read while one types, and an option pressed with words
       or pictures written is plainly both (the popover closes once the
       answer went); **開く**, at the end of what scrolls, opens the full
       view. The popover is up to 600px wide and as
       tall as the pane shows, placed right of the node, else left of it,
       else over it.
2. **ターミナル** — the orchestrator's folder's terminal, below.

**The task popover's composer.** Every task's popover ends in one
composer, held at its foot (`.orchestrator-popover-foot`, sticky at
`--z-sticky`; on the phone too) while the rest scrolls above it — there
is no Instruct… button to find first:

- **No pending question**: the instruction about the task — the field
  「Instruction about %N」, Send 「Send instruction about %N」. Once sent it
  says 「Sent: the loop gives it to %N's member」 and the field is empty
  for the next one; that stays said until the next is written, though the
  foot is drawn anew (the question withdrawn by it).
- **A pending question** (on the task, or a member's `proceed` /
  `blocked` that moves with it) — whatever the node's state says: a
  member's run an instruction started leaves a question the person is
  typing to, and the node reads 処理中 meanwhile — the **answer** is what
  the foot is for —
  the choices, then the field, Send 「Send answer to !N」. One row of two
  modes above the field, **回答 !N** and **指示 %M** (a radio group:
  Tab reaches the chosen one, arrows, Home and End move, the field
  follows), turns the same field into the instruction; each mode keeps
  its own draft and its own pictures, so switching loses nothing. The
  answer is first because the task waits on it; the instruction stays one
  key away because the person may want the member to go on meanwhile.
  _Why one field with two modes, not a second field_: the popover is no
  taller than the pane (a phone's is small), the question scrolls above
  the foot, and two composers would leave it no room to be read; two
  fields side by side would also make it unclear which of them Send and
  ⌘Return send. The mode says it, and the Send button names its target.
  While the instruction mode is on, its hint says what sending does to
  the question: an instruction is a change of the task's state, so it
  **withdraws the pending question** ("One escalation per task"), unless
  the person has a draft of an answer to it (`setTyping`: a question being
  typed to is never withdrawn under them; the loop withdraws it later if
  it still stands and no one types).
- **A done task** shows the answer composer only while a
  question of it is pending (its `done` question: 直してほしい goes back to
  work), and nothing otherwise: an instruction to it is refused.

Both modes take **pictures** — pasted (⌘V), dropped on the field, or, on
the phone's page, chosen with the picture button — shown as thumbnails
over the field. A thumbnail is a button (Tab, Return opens it whole) with
a remove button of its own; removing one returns the focus to the field.
What the loop or the main process refuses (a picture an agent does not
read, too large, pictures on a CLI prompt) is said in the composer's
alert, and nothing is sent.

**A task's full page.** 開く in a node's popover, or a link to a question
(`devhub:escalation/N`; a `devhub:task/N` link opens its node's popover,
and its page only when the task is done and so not drawn), opens the task
in place over the diagram: its title and status, its card tree on rows of
its own — **its Issue first** (what the work is), with
repo#n, its title, Open or Closed (· 完了, 見送り, 重複 when GitHub says why:
`stateReason`, read in the same search), its lane on the Project (「ほぼ完了」)
and its assignees; then the pull requests (title, state, CI, size) — click,
Enter and the right-click menu as a link's; its agents (a click
shows that agent, to talk to it directly; beside it, a folder and its
Workspace's name selects that Workspace), what it waits on and its deadline,
the person's request, then **each open
question** in full — drawn by the GUI conversation's own Markdown renderer
(code, tables, KaTeX math, Mermaid, SVG, Vega-Lite — whatever a chat answer
can show) — each with its own composer under it: free Markdown, ⌘Return
sends, and the question's options as quick replies, the recommendation's
first (「はい (推奨どおり)」 when it names no option). Only the open questions
are drawn: an answered or withdrawn one is not shown anywhere (each open
question stands on its own, so none needs the past to be read). Esc (in a
composer, while it is empty), its ‹ or the mouse's Back button goes back to
the diagram and the popover it was opened from; Forward opens again what Back left. A page and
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

The screen speaks one language, Japanese — the tabs, the states, the
counts, the chips (選択肢 3, 推奨, 元に戻せない) and each page's empty line —
because the status names are the CLI's own vocabulary (`--tell board`). The
header's +, mode control (Full · Saving · Off) and GitHub pill keep English
names: they name a setting and a service, not something the screen says.

The left pane is where it was left. Whichever way the Orchestrator row is
selected again — Back, its Sidebar row, `focus orchestrator` — the pane
shows the same tab, the same task over it, scrolled as it was and each
unsent answer still in its composer (per escalation)
(`shell/agents/orchestratorMemory.ts`). It is shown in place, without
sliding in again. A task that is gone lands on its page instead. A task
open is a place in Back and Forward of its own (`{ kind: "task", id }`,
`model/orchestratorView.ts`): opening one is an entry, Back from it is the
diagram as it was left — its scroll and popover included — and its ‹ is "up
to the diagram", which is Back when it was opened from the diagram
(`docs/window-and-pages.md`, Back and Forward). Each tab is a place too
(`graph`, its popover `{ kind: "graph", popover }`, `terminal` and
`editor`). This
is kept for the session only; a restart starts on グラフ.

### ターミナル: the orchestrator's terminal

The left pane's second tab, Graph | Terminal | Editor (Graph is the default;
the choice is kept for the session), is the terminal of the Orchestrator row's
Workspace — its `ws-` tmux session, the very terminal page
(`pane.html#ws:<id>`) that is the Workspace's editor area — laid by main over
the board's body, under the tabs, left of the orchestrator agent's pane
(`LayoutState.boardTerminal`, `boardTerminalRect` in
`main/shell/windowLayout.ts`; the header is 38px in both). So everything a
Workspace's terminal does it does here: tmux control mode, `devhub <file>`,
copy, links.

- **Which session.** The Workspace's, not one of its own. While no
  Workspace is the row's yet (no orchestrator has run, the folder was never
  opened), choosing the tab opens `[orchestrator] root` unselected — made if
  it is missing, as Start makes it — which is the Workspace the row is anyway;
  the tab says it is opening the folder until it is there.
- **What lands there.** Nothing is sent to the tab any more: a file in the
  orchestrator's folder opens in the Editor tab (below).
- **Keys.** Choosing the tab puts the keys in the terminal — every time it
  is chosen, the tab already shown clicked again included; a click into the
  board's header or the orchestrator's pane takes them back out, and a click
  into the terminal puts them in again. (The press on the tab is itself in
  the header, so a choice that said nothing once the tab was shown left the
  keys in the board: main puts them back whenever the tab is chosen,
  `main/shell/boardTerminalKeys.ts`.) On the tab strip, ←/→, Home and End
  move between the tabs (one tab stop, as the mode control's segments).
  `Cmd+Q E` on the row is the Terminal tab, and `Cmd+Q O` goes between
  the tab's terminal and the orchestrator's pane.
- **History.** A tab chosen is the same place showing another page: the
  entry on screen is written over, as for any tab. Back and Forward put the
  tab back as each entry had it, the board with its task over it included.
- **Lifetime.** The page is made the first time the tab (or the Workspace's
  editor) is shown and kept, attached, while DevHub runs; the tmux session
  outlives DevHub, so after a restart the tab attaches to the same session
  with its windows and scrollback where they were.

### Editor: the orchestrator's files

The third tab is the Orchestrator row's Workspace's Editor
(`docs/editor.md`): the same page (`editor.html#<id>`) that is that
Workspace's エディタ tab beside an Agent, so its buffers, windows and hot
exit are one, laid by main where the Terminal tab lays its terminal
(`LayoutState.boardEditor`, `boardTerminalRect`).

- **What lands there.** `devhub <file>` inside the root (from the Terminal
  tab's shell, the orchestrator agent, anything but a helper agent's pane),
  a `devhub:file` link to a file there, a path in a task or escalation found
  in the orchestrator's folder, and a path in one that no open Workspace
  holds (`openOrchestratorFile`, by its absolute path). Each selects the row
  on this tab as a deliberate move — a place in Back and Forward at once —
  and puts the keys in the Editor, at the line (`AppController.
showOrchestratorEditor`). `devhub --wait` works here as anywhere
  (`docs/editor.md`, "Opening a file from outside"). A helper agent's
  `devhub <file>` still opens beside that agent, in the right area, as any
  Agent's does.
- **Keys, history, the folder.** As the Terminal tab's: choosing the tab
  puts the keys in the Editor (`BoardTerminalKeys`, which keeps where the
  keys are for whichever of the two tabs is shown; a click into the Editor
  page counts as into the tab), the tab is a place of the pane's history
  (`{ kind: "editor" }`), and with no Workspace the row's yet the folder is
  opened for it.
- **Lifetime.** The page is made the first time the tab (or the
  Workspace's エディタ tab) is shown and kept while DevHub runs.

The Files tab that used to be here (a read-only tree of the folder, with a
file pushed over it and エディタで開く) is gone: the Editor has its own
file tree.

### 待機: waiting in the plan

A task is 待機 when the loop suppresses it ("The loop"): a terminal agent
bound to it (端末エージェント: nothing DevHub can read, so the loop does
nothing for it, pinned or not; "The orchestrator's side starts GUI agents
only"), a predecessor not done, a gate before it not met, its workflow
state, or off. On the screen it
is a node of the グラフ tab, below what it waits on, with its deadline or
latest finish and its flags; its own view says in full what it waits on
(short and in Japanese: 「#7 の後」, 「#123 が閉じたら」, a gate's satisfier
after it) and its 期限, its own or derived. `devhub --tell board` lists them
(`waiting (N, soonest latest finish first):`, `--json` `waiting`), each
task's `plan` carrying its state, predecessors (`after`: ref, kind,
satisfied, short, words, title, by), successors, estimate, scope,
deadline, latest finish, risk and whether it is unplaced; the board's
`plan.gates` carries every gate still holding something, and `plan.nextAt`
the plan's next moment. A waiting task's agents' rows wear an hourglass.

## Pictures, attachments and links

### Pictures

An escalation draws what a conversation draws — `svg, `mermaid,
`vega-lite, `html, Marp, and local files as `![alt](path)`, also inside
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
open Workspace that holds it, as a `devhub:file` link does (the
orchestrator's own folder in the Editor tab); one in no open Workspace
opens in the board's Editor tab, the Orchestrator row's Workspace's Editor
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

`escalation new` takes the local images (PNG, JPEG, GIF,
WebP, SVG, …) a body names into the escalation's own folder,
`<userData>/devhub/escalations/<id>/`, and point the references at the
copies, the original path kept in the alt text — so an escalation still
shows its screenshots after the worktree that made them is gone
(`main/orchestrator/escalationFiles.ts`). Only files under an open
Workspace or the orchestrator's folder are taken (symlinks followed), at most
10 MB each and 25 MB for a body; a reference that breaks a rule, or names a
file that is not there, refuses the command with the reason. Code spans and
fences are left alone.

### Attachments: screenshots from anywhere

`--attach FILE[=CAPTION]` on `escalation new` (any
number; PNG, JPEG, GIF, WebP or SVG, checked by their bytes; 10 MB each,
25 MB a command) attaches a picture **on the machine the `devhub` command
runs on** — an SSH host or a container as well as this Mac. The command
reads it there and sends its bytes with the request (the `files` round trip,
`docs/devhub-cli.md`), so nothing in the app reads another machine's disk.
Each is copied into the escalation's folder. Name one in the body by its file
name, `![画面](shot.png)`, and it is drawn there, where the sentence is (a
name two attachments share is refused); those the body does not name go under
a `## 添付` section the question ends with, each under its caption (or its
name). `escalation show` lists them, and the question's card takes its thumbnail from it. The task view
draws that section the way a conversation draws the pictures attached to a
message: a row of thumbnails under the body, each with its caption under it,
opening whole in place on a click or Return and large in the lightbox from its
right-click menu (or Shift+F10), which also copies and saves it
(`model/escalationAttachments.ts`; a section in any other shape is drawn as
Markdown).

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
2. **The main process** checks them as `--attach` is checked (PNG, JPEG,
   GIF or WebP by their bytes — no SVG, which an agent does not read as an
   image; 10 MB each, 25 MB a message) and writes each **once** into the
   folder of what it is about: an answer's into its escalation's folder,
   `<userData>/devhub/escalations/<id>/answer-<time>-<n>.<ext>`, beside the
   question's own attachments; an instruction's into its task's,
   `<userData>/devhub/tasks/<id>/instruction-<time>-<n>.<ext>`. Never over a
   file already there.
3. **The record that carries the words** holds the copies' paths, and
   nothing else does: `Task.instruction`'s words (`pictures`) and the
   answer's `human.answered` event. No bytes go into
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
5. **A terminal agent** (a TUI member) has no image blocks: it is given
   the copies' paths on this Mac (「マスターの添付画像 (このマシンのファイル。
   開いて見ること)」) to open with its own tools. One on another machine (an
   SSH host, a container) cannot open them, so the send is refused, saying
   so, and the words stay queued.

The decision log and the main leader's copy of the answer name the
pictures that came with the words (「添付画像 N 枚: <paths>」); the agent the
words went to is the one that looks at them.

**Refused, before anything is written:** pictures on an answer to a CLI
prompt (`permission`, `member_question` — what reaches the CLI is typed
words only), on 完了 to a `done` question and on a rule's 「リトライ」
(nothing reads them there); 直してほしい takes them. The composer knows
these too: with pictures attached such an option shows no 「+ 補足」, and
a press says why and sends nothing, the pictures kept. A free answer needs
words (an option may be pressed with pictures alone); an instruction may
be pictures alone.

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
(`role=worker task=12`): it is read by programs, not people.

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
Shift+F10 offers Open and Copy Link.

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

| link                                               | goes to                                                             |
| -------------------------------------------------- | ------------------------------------------------------------------- |
| `devhub:agent/<id or 4+ prefix>`                   | the agent (`select_context`)                                        |
| `devhub:workspace/<id or name>`                    | the workspace (`select_context`)                                    |
| `devhub:file/<path without its leading />[:L[:C]]` | the file, in the open workspace whose folder holds it: its Review tab followed beside one of its agents, else its editor |
| `devhub:task/<id>`                                 | the Orchestrator row, with the task open                            |
| `devhub:escalation/<id>`                           | the Orchestrator row, with its task open                            |
| `devhub:orchestrator`                              | the Orchestrator row                                                |
| `devhub:session/<session id>`                      | the agent running that session (resuming one stays `/resume`)       |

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
menu has Copy Link (the canonical `devhub:agent/<id>`,
`devhub:workspace/<id>`) and Copy Markdown Link
(`[<display name>](devhub:agent/<id>)`), and `Cmd+Q Y` / `Cmd+Q Shift+Y`
(`copy_link` / `copy_markdown_link`, also in the command palette) copy the
same for what is selected — on the Orchestrator row, the task open over the
board (`devhub:task/<id>`), else `devhub:orchestrator`; nothing on Scratch,
whose folder is today's. Main writes the clipboard and says so in a quiet
notice that takes itself down (`AppController.copyDevhubLink`).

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
them one at a time (`AppController.openDevhubUrl`): the window comes to the
front, and the link is followed by the same function a chip is
(`model/devhubLinkNavigation.ts`), so it is an explicit move Back returns
from. From outside, `devhub://agent/<id>` and a trailing `/` are read as the
canonical link (`parseExternalDevhubUrl`); inside DevHub `//` is still
refused. A link that does not read, or names nothing open, is one notice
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
  task's session (Continue in Terminal) is still that task's agent, found
  by the session, and holds the task 待機 (端末エージェント). Who a task's
  record is, is one rule (`recordTakes`, `model/tasks.ts`): the agent it
  names; or, while that one is not open, an agent going on with the
  session the record resumes (its last, never an earlier one). The store's
  reading of who works, the adoption, the terminal that holds a task and
  the agents followed all read it, and so does every reading of a task's
  agents — its member's turns and questions, the limiter's busy tasks, a
  start's lapse (`taskTaking`, `agentsTaken`): an agent going on with the
  session before a save takes the record to it is the task's already. A
  GUI agent the rule gives a record is put under management on every save
  (`adoption`, `main/shell/workAgents.ts`), and the record takes it at the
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
  **Manage with Orchestrator** (on a GUI agent not managed), where a
  Workspace's is, ahead of Copy Link; or `Cmd+Q Shift+M` with the agent
  selected (`toggle_workspace_managed`: the selected agent, else its
  Workspace, the small thing first as `Cmd+Q X`, nothing on one managed
  already; in the palette as "Manage the selected Agent or workspace with
  the Orchestrator"). Neither is ever offered on the orchestrator agent
  itself, and main refuses it too; the page cannot ask main to take one
  out (`set_agent_managed` from the page is `managed: true` only). The flag moves as `agent manage` moves it — the agent's
  Workspace goes under management with it — and the orchestrator is told
  (below).

How the orchestrator names what it starts: "Managed agents", under "Tasks".

**Handing over is a takeover, not a flag.** `agent manage` is the
orchestrator's own word and tells it nothing; a managed agent with no task
would only show up as `agent.untasked` on the next batch. So the window's
Manage with Orchestrator sends the orchestrator **`human.manage_agent`**, a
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
Manage with Orchestrator): an agent
put under management puts its Workspace there too, and that is what draws
the Workspace under the Orchestrator row ("The orchestrator's work in the
Sidebar", above). `workspaces` says `managed`.

It is kept with the agent in `state.json`, and under its CLI session in
`session-meta.json` with its metadata, so a restart, `agent resume`, Reopen
Closed and `/resume` keep it. `agents` and `sessions` say `managed`,
`agent status` (and `--json` `managed`) too.

**In the Sidebar**, a managed Agent's row outside the Orchestrator row's
group — none now: every one is drawn under it ("The orchestrator's work in
the Sidebar"); the rule stays for any that is not — wears a pale wash of the
accent —
the orchestrator's colour — over its whole width (`.agent-row.is-managed`,
`--managed-tint`, light and dark), so the agents the person started
themselves are the plain rows at a glance; hover still shows through it and a
selected row is the selection fill alone. The tooltip says it in words
("Managed by the orchestrator"). Under the Orchestrator row (above) there is
no wash: the place says it. An Agent row also carries small marks after
its words (`AgentMarks`, off the board's `agentStates`), each said in words in
the row's tooltip:

- an hourglass — bound to a 待機 task ("%12 (待機): <title>");
- a warning (△), in the waiting ink — managed and needing action: its task
  is 放置, or it is bound to no task ("Needs action:
  <clause>").

So "stopped and fine" (hourglass) and "stopped and missed" (△) look
different at a glance. The tooltip also names the task it is bound to and
its status.

## Settings: `[orchestrator]`

```toml
[orchestrator]
root = "~/orchestrator"          # the folder it runs in (this is the default): its skills are this folder's
model = "opus"                   # the orchestrator's own session (router, reviewer): its --model; absent: [agents.claude] model. It always runs Claude Code (the command of your first Claude profile, else claude); unlisted delivery kinds run on it too
effort = "high"                  # its --effort (low | medium | high | xhigh | max); absent: [agents.claude] effort
# [orchestrator.env]  CLAUDE_CODE_AUTO_COMPACT_WINDOW = "256000" — every orchestrator session's environment (router and forks)
usage_limit_percent = 90        # a provider at or over this % of a usage window is skipped by the purposes ("Purposes")
event_prompt = "/make-progress {EVENT}"   # absent: DevHub's default (below)
# init_prompt = "/start-orchestrating {EVENT}"   # absent: event_prompt with init
# events = ["*", "!timer.*"]       # which types reach it (default: all)
max_running = 5                  # members' runs at once in full (the default; 1–20); saving and off: 2 ("Concurrency: run_background")
saving_threshold = 80            # full switches to saving at this percent of any account window (not a per-model week; the default; 1–100), and back after it resets
fork_deliveries = true           # DevHub forks the orchestrator's session for each leader turn (the default); false: the orchestrator forks it itself
# worker_guide = """…"""         # your policy, in words, for choosing members' purposes / profiles; put into the leader's charter ("Purposes")
# delivery                       # retired: every delivery is a fork of the leader (refused on load)
# [orchestrator.purposes]  quick_text, gate_checker, chore, research, solver, review_light, review_deep = ["<profile id>", …] — the profiles per purpose, by priority ("Purposes"); solver is also the default of every worker the orchestrator's side starts

[orchestrator.auto_off]
enabled = false                  # true: off by itself at every hour on the hour in the window (default false); never on by itself
from = "20:00"                   # local; the first hour on the hour at or after it
until = "05:00"                  # local, not included (the last switch is 04:00); may wrap midnight

[orchestrator.github]
projects = ["my-org/7"]          # Projects (v2) boards, OWNER/NUMBER: their open items assigned to me are the population; none: it is empty
interval = "90s"                 # the base interval between passes (~1 request each; at least 30s); it only backs off
# default_workflow = "my-org/7"  # the workflow of a task whose Issue is on no Project with one (absent: none, its work free; "Workflows")
# [[orchestrator.github.workflows."my-org/7"]] — the workflow states ("Workflows")

[[orchestrator.timers]]
name = "sweep"                   # timer.elapsed carries it
interval = "30m"                 # at least 10s
```

**Lanes mean something only in a workflow.** `blocked_lanes`,
`quiet_lanes`, `blocking_lanes`, `in_progress_lane` and
`in_progress_lanes` are refused on load, naming the workflow state that
replaces each (a `waiting` state for a blocked lane, a `paused` one for a
quiet lane).

**There is no orchestrator profile.** `[orchestrator] profile` is refused
when the settings load, naming `model`, `effort` and `env`: the
orchestrator always runs Claude Code, so of a profile only the command is
still needed, and that is your first Claude profile's (`claude` with none).
Its arguments are `--model` / `--effort` from `[orchestrator]`, and its
environment is `[orchestrator.env]` — a table, not a fixed default, because
what goes there (`CLAUDE_CODE_AUTO_COMPACT_WINDOW`, a proxy) is the
person's to choose and a profile's `env` was where they had it.
The profile of the agents the orchestrator's side starts is
`[orchestrator.purposes] solver` (or `--purpose` / `--profile`).

**The orchestrator's side starts GUI agents only.** The orchestrator, its
forks, the gate checker and its managed agents read, wait on and fork agents through the GUI, so a terminal
one would be work nobody can see:

- `agent new` / `issue assign` with `--tui`, or with a profile that has no
  GUI (Cursor, a custom CLI), asked from that side, are refused, naming why
  and that `--gui` with a Claude or Codex profile works.
- `agent resume` goes on in the GUI whatever the agent was (the CLI resumes
  every session as a GUI agent), and a profile with no GUI is refused.
- `orchestrator start --tui` is refused; the orchestrator is always a GUI
  agent, and `[orchestrator] presentation` is refused on load.
- Every `[orchestrator.purposes]` profile must be shown as a GUI.
- The person's own starts are unaffected: a terminal is theirs to start —
  but never managed nor bound to a task. DevHub reads a GUI agent's
  conversation for what became of every word it gave (`model/turns.ts`,
  `turnReadable`); a terminal's screen says nothing it can hold a turn to.
  So `--tui` with `--managed` or `--task`, `agent manage` of a terminal,
  the Sidebar's Manage with Orchestrator on one (not offered) and
  `task bind` of one are refused, each naming why and that the work goes
  on as a GUI agent (which does not carry the terminal's conversation
  over). Kept from before: on launch a managed terminal no task binds is
  taken out of management, logged (`releaseTerminalAgents`); one bound to
  an open task holds the task 待機 (端末エージェント), before every state
  but 完了 — nothing goes to it nor to the leader about it, and its screen
  working is not 処理中 — until it stops or is unbound. What could never
  reach it is refused at the door, saying why: `task instruct`, the
  leader's (or a fork's) `agent send` to it, an answer that would go to
  its agent (「直してほしい」 on a done report included), and a new
  question on the task. Only the person is pointed at `agent send`, which
  interrupts the terminal's turn and types the words at once (the owner's
  decision: nobody edits at that prompt anyway); they are not the task's
  instruction. Still raised and answered: a done report
  (「完了」 closes the task, saying nothing to the agent) and a DevHub bug;
  prompts and alarms stay too. A question already open on it is
  withdrawn (端末エージェント), unless the person is typing an answer to
  it, then once they are not. An instruction kept from before stays, the
  board saying so (待機 (端末エージェント · 保留中の指示あり)).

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

Its default, `DEFAULT_EVENT_PROMPT`, says what a
batch is and to hand each line to a new background subagent and return
(「DevHub からの通知です (対象ごとに 1 行)。各行をそれぞれバックグラウンドの fork
サブエージェント (Agent ツールの subagent_type: "fork") に渡して処理し、すぐに戻ってください。」
then `{EVENT}`). The
person's words never go through it. `events` is a list of patterns over the
type — a type (`gate.check`), a family (`timer.*`) or `*`, each optionally
after `!` to take it out; the last pattern that matches decides, and `devhub.init`
always goes. The default is `["*"]`: every kind left is a signal. A pattern
naming a removed type (`task.runnable`, `task.obsolete`,
`usage.threshold`, `plan.unplaced`, `plan.scope_conflict`,
`escalation.stale`, `triage`, `needs_action`, `escalation_withdrawn`,
`task.integration`, `agent.turn_ended`, `github.lane_changed`,
`waiting.changed`, `escalation.human_direct`, `task.needs_handling`, `github.*`, `workspace.*`, …:
`RETIRED_EVENT_TYPES`) loads, is left out, and is said
once as a retired setting (`agent.*` is not retired: it holds
`agent.untasked`); so are `usage_thresholds`, `review_interval`, `needs_action_reminder`,
`wait_reminder_interval`, `reminder_interval`, `state_resend` and `review`
(`RETIRED_KEYS`).
They are in Settings ▸ General ▸ Orchestrator and validated with every other
setting.

## The command line

```sh
devhub --tell board [--json]                         # the tasks by state, and what needs action, as data
devhub --tell [--json] status %T|ITEM|A              # one subject's whole state: a task, an item (owner/repo#N or URL) or an agent
devhub --tell task new --title T [--issue URL]
                       [--after NODE,...] [--before NODE,...] [--deadline DATETIME]
                       [--estimate S|M|L] [--scope PATH]... [--priority V | --priority-before T | --priority-after T]
devhub --tell task edit T [--title T] [--estimate S|M|L] [--scope PATH]... [--no-scope]
devhub --tell task deadline T DATETIME | --clear
devhub --tell task after T NODE,... [--remove] | task before T NODE,... [--remove]   # edges; a cycle is refused
devhub --tell task deps set T=[T2,...]...            # each T after exactly these tasks, as one change
devhub --tell task priority set T1 T2 T3 ...         # every open task, highest priority first
devhub --tell task plan [--json]                     # the DAG as text: states, gates, deadlines, risk, unplaced, conflicts
devhub --tell task gate new --before T,... [--after NODE,...] --until COND... --by WHO --expect DURATION|DATETIME [--note TEXT]
devhub --tell task gate pass G [--note TEXT] | task gate wait G --note TEXT
devhub --tell task gate edit G [--by WHO] [--expect …] [--note …] | task gate remove G
devhub --tell task link T PR_URL                     # attach now a PR GitHub relates to T's Issue (DevHub attaches them by itself)
devhub --tell task bind T A... | task unbind T A     # its agents (an agent is on one open task)
devhub --tell task workflow enter T [STATE] [--project OWNER/N]
devhub --tell task done T --body -|TEXT [--title T] [--attach …] [--link …]   # the work is done: the `done` escalation (where the workflow allows it; "Completion")
devhub --tell task drop T                            # give the task up (the leader: not the person's; the main leader: any with nothing running)
devhub --tell task new … --ephemeral                 # in a custom timer's turn only: off the board
devhub --tell task show T [--json] | task list [--json]
devhub --tell agent new … --task T --name N [--branch B --worktree-name F] [--purpose P | --profile ID] [--model M]
devhub --tell issue assign URL --task T --branch B --worktree-name F --name N --action ID|none [--purpose P | --profile ID]
devhub --tell agent resume %T|AGENT [--prompt -|TEXT] [--model M]   # bring back the task's member on its conversation
devhub --tell agent answer A REQUEST --option N… [--text T] | agent forward A REQUEST [--note WHY]   # a member's CLI question
devhub --tell agent manage A | workspace manage W
devhub --tell --json agent status A | workspace status W
devhub --tell escalation new --kind proceed|blocked_by_mechanism|devhub_bug --title T --body -|TEXT [--step S]
                         [--attach FILE[=CAPTION]]... [--link URL[=LABEL]]... [--replaces N]   # a member: screened by a leader turn
devhub --tell escalation new --kind devhub_bug --title T --body -   # the leader or an outside caller: straight to the board; --task optional
devhub --tell escalation reraise ID [--title T] [--body -|TEXT]     # raise a withdrawn one again
devhub --tell escalation show ID [--json] | escalation list [--state screening|open] [--task T] [--kind K] [--cause TYPE] [--json]
devhub --tell escalation screen ID send-back|release --reason WHY   # the screening leader turn (release --incomplete is a decoy)
devhub --tell escalation screen ID answer --text T --reason WHY     # the screening leader turn settles it itself
devhub --tell escalation withdraw ID [--note TEXT]
devhub --tell escalation show ID --body > e.md; devhub --tell escalation reraise ID --body - < e.md
devhub --tell decisions search WORDS [--task T] [--since 3d] [--kind answer|correction|instruction] | decisions show ID
devhub --tell link agent A | workspace W | file PATH[:L[:C]] | task T | escalation ID | orchestrator | session S
devhub --tell orchestrator start --root PATH [--prompt -|TEXT] | orchestrator status [--json] | orchestrator stop | restart
devhub --tell orchestrator mode [full|saving|off] | orchestrator pause | resume
devhub --tell orchestrator forks [--json] | orchestrator forks drop fork-N [--words] | --all-waiting
devhub --tell orchestrator events [--last N] [--json] | orchestrator emit --type custom.NAME --text TEXT|-
devhub --tell usage [--json] | usage --by agent|task|workspace|role|model [--since …]
devhub --tell focus orchestrator                     # the only one that changes the screen
```

**Refused by name, with what to use instead**: `task status`, `task
unqueue`, `escalation recheck`, `escalation resolve`, and on `escalation
new` the flags of the old classifications — `--review`, `--secret`,
`--option`, `--recommend`, `--reversible`, `--irreversible`, `--about`,
`--scope`, `--action`, `--branch` (the member picks one of the kinds;
DevHub reads the head); `--kind done` (`task done`); `escalation release`,
`escalation return` and `escalation screen … leader|return|release --as`
(`escalation screen ID send-back|answer|release`); `escalation revise`
(`escalation reraise`); `escalation answer` (`escalation screen ID
answer`); `task done --note` (`--body`); `task link <issue>`,
`task unlink`, `--under` / `--not-under`, `task new --link`, `agent keep`, `memo …`,
`orchestrator request`, `orchestrator timer`.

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
roles (`charterFor`): `fork` — the leader, the router and every fork of it
(one system prompt, shared for the cache) — and `gate`, the gate checker's
short brief. The `fork` charter says:

1. **Its role**: drive every item assigned to the person to closed or
   merged, by deciding who acts and handing it over. DevHub's loop drives
   each task ("The loop"); the leader acts when the loop asks it: screening
   an escalation, a notice (starting a member, a stall, a gate overdue…),
   a gate check, the plan review, the person's words.
2. **No hands-on work, ever.** Reading or writing code, CI logs, review
   comments or diffs in depth is the member's, with its own tools. The
   leader reads state (`devhub --tell --json status <subject>`) only to
   route.
3. **Forks.** A fork handles its one subject itself, without subagents, and
   ends with a 1–3 line summary (and `リーダーへ:` only for what the router
   must act on). The router reads the summaries and answers 「了解」.
4. **The task model.** One task per piece of work, placed in the plan; one
   controlling Issue, pull requests under it; agents bound from the start
   (`agent new --task`, `issue assign --task`), every name given; the same
   work resumed on the same member (`agent resume %T`).
5. **Screening.** A member's escalation comes to a leader turn first,
   which judges it from the report alone (no transcript): send it back
   naming what is missing, answer it itself (searching the decision log
   first), or release it to the board as written. Never raise one for lack
   of information, never change its kind. A member's CLI question is
   answered (`agent answer`) or forwarded (`agent forward`). Notices are
   its own to act on; a notice it leaves standing comes back once, then
   goes to the person as a DevHub bug.
6. **What it decides and what it asks.** Reversible: decided, on the
   person's past decisions, the easier to undo when nothing says.
   Irreversible, destructive or outward (deleting data or branches,
   force-pushes, merges, releases and deploys that reach others, messages
   to people, spending, permissions): the member asks with `proceed`, the
   person decides.
7. **Completion is the workflow's.** A state gated by `approval` is
   entered with the person's `proceed`; the work is declared done with
   `task done` where the workflow allows it (or with no workflow), and the
   person's 「完了」 closes it; a workflow that reaches `complete` closes
   the task itself. The leader never closes a task by judgement; `task
   drop` gives work up.
8. **The plan.** Edges for order, gates for outside waits (with their
   satisfier, never the person), deadlines on goals, estimates and scopes;
   the plan review every half hour, ending 「計画: …」.
9. **DevHub's limits.** A missing DevHub feature or a DevHub misbehaviour is
   a `devhub_bug` escalation, never a change to DevHub. No waiting on
   background work: a pass ends; DevHub tells it when something changes.
10. **Team setup.** The cheapest setup that fits: one member for small,
    clear work; a reviewer member (`--purpose review_light|review_deep`)
    only when the work warrants it; research, design and implementation
    split only for large or uncertain work. Which purpose or profile a
    member gets is `worker_guide` (the person's words), else a short
    default.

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
to raise escalations (one of the four kinds, chosen by them; a report
ready for the board as written, with evidence), when to ask with
`proceed`, when `task done` is theirs, and that nagging stops only when
they move the work, escalate, or wait behind a gate.

### Ephemeral tasks: a custom timer's own work

A custom timer's turn (`timer.elapsed`) may make `task new --ephemeral`
(refused anywhere else): routine checking the person need not see. It is
off the person's board and the Sidebar's task marks, has no workflow,
and its member raises escalations like any task's (shown on the board when
they reach it). `task done` closes it at once, with no `done` escalation;
when its member stops with nothing to say, `stalled` brings the leader to
do so ("Nagging").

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
  escalations, gates, the plan, delivery and the decision log, and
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
only what cannot be undone, destroys or reaches others (`proceed`), or
what agents cannot do (`blocked_by_mechanism`) — what can be corrected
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

## 確認方法 — a URL to try, screenshots (--attach), PRs and Issues as full URLs, a diff summary

## 回答の後 — what the orchestrator will have the agents do (optional)
```

```sh
devhub --tell escalation new --kind proceed \
    --title "決済リトライのタイムアウトを 30 秒→60 秒にする修正をマージしてよいか" \
    --body - \
    --link "https://github.com/acme/pay/pull/1234=タイムアウト延長の PR" \
    --attach out/retry.png --attach out/staging.png=staging での再試行
```

The board shows the kind's buttons (「すすめてよい」 / 「直してほしい」); the
person can always answer in words, and the leader acts on them.
## Migration from the current code

Every concrete mechanism the two audits found (origin/main `c433f426`),
with its fate. `svc` is `apps/desktop/src/main/orchestrator/orchestratorService.ts`,
`tell` is `apps/desktop/src/main/cli/tell/service.ts`; other paths are
under `apps/desktop/src/`. **keep** — stays, possibly renamed; **merge** —
its job moves into the named part of this spec; **delete** — removed, with
any stored field dropped on load.

### The loop, state and concurrency

Done (phase 1): the one state function, the loop (`model/loop.ts`,
`OrchestratorService.#pass`), `run_background` (`runBackground.ts` for
members, the fork pool's cap for leader turns), the task's loop fields, and
the deletions below. Since done: the leader lines became rule kinds
(phase 2: `gate_overdue`, `wait_unrecorded`, `workflow_unmatched`),
`links_closed` the completion evaluator's (phase 3), `#watchRechecks` gone
("The hour"), `task.needs_handling` gone (phase 6). Still as before:
the events `conflict`, `mention` and `pr_closed` (not read yet). `ForkPool.holds` holds only the
turns about a task whose member the person is talking with; a leader turn
about a task may run beside its member's ("Concurrency").

| Mechanism (where) | Fate | In this spec |
| --- | --- | --- |
| `#sweep` (`svc`) | merge | the loop: one pass over the plan order, mode-aware |
| `#observe`'s ~20 watchers (`svc` 5951-5998) | merge | each becomes a field writer (events, escalation, instruction) or a leader turn; only the loop delivers to members |
| `taskStateOf` (`model/taskState.ts`) | keep, one caller | "What the board shows": inputs are `is_working`, `is_suppressed`, the escalation |
| `queueBookOf`, `QueueBook`, `runQueue` (`model/queueBook.ts`) | delete | `run_background`'s counters; no queue, no `scheduled`, no turn |
| `admitOf`, `admit` | merge | `run_background`'s limit (a counter); no run-queue turn |
| `readInvariant`'s own facts, `handlingOther`/`orderOther` (`invariant.ts`) | delete | one state function; the loop's facts |
| `#processing`, `processingNow`, `#heldByOff` (`svc`) | delete | `is_working()`, `is_suppressed()` |
| `TaskStatus`, `taskStatus`, `statusOf`, `#factStatus`, `TASK_STATUS_WORDS` (`model/tasks.ts`, `svc`) | delete | `TaskWire` carries the state |
| `plan.taskState` "waiting", `requireRunnable`, `waitingProblem` | merge | `is_suppressed()`; a start on a suppressed task is refused by the same predicate |
| `Task.queuedStart`, `queueStart`, `#startQueued`, `ports.startQueued`, `TellService.runQueued`, `task unqueue` | delete | the leader's command runs through `run_background` at once; accepted-not-started is `is_working()`; `task unqueue` refused by name |
| `#reserved`/`ADMIT_GRACE_MS`, `#starting`, `#starts`/`beginStart`, `#madeIn` | merge | `run_background`'s accepted runs; `beginStart` only as the bind-first hint for a new agent's id |
| `startFailure`, `#startFailures` | merge | a count on the task's last start; twice in a row raises `start_failed` |
| `#queueHandling`, `#validHandlingStart`, `#deliverQueuedHandling`, `lastNeedsHandling`, `#handlingFingerprint` | merge | `nag(task)` and `task.nag` (fingerprint without `rev` bookkeeping) |
| `InvariantWatch.ladder`, `#ladder`, `#climb`, `LadderStep`, `#forkFingerprint`'s retry | delete | the loop asks again; the second nag raises `stalled` |
| `#leaderHandles`, `#leaderStarts`, `workflowNeedsLeader` | delete | the loop's branches decide who acts |
| `task.needs_handling` and its reasons (`not_blocked`, `ci_failing`, `unresolved_comments`, `links_closed`, `gate_overdue`, `blocked_no_gate`, `cards_closed`, `pr_under_closed_issue`) | merge | `not_blocked` → the nag; `ci_failing`, `unresolved_comments`, `pr_under_closed_issue` → events; `links_closed`, `cards_closed` → the completion evaluator; `gate_overdue` → rule kind; `blocked_no_gate` → `wait_unrecorded` |
| `Breach.inFlight` | merge | no event is recorded while CI runs on the head |
| `ForkPool.holds` | merge | `is_working()` |
| `FORK_CAP`, `SAVING_FORK_CAP`, `#forkCap` | keep | `run_background`'s leader-turn limit |
| `max_running` | keep | `run_background`'s member limit |
| `EventDispatcher.#mode` copy; the seven off/pinned tests (`#heldByOff`, `#ladder`, `#watchWaiting`, `#modeOf`, `ForkPool.#pinned`, `admitOf`'s pinned, `#pinnedEvents`) | merge | `is_suppressed()` and `run_background`, reading `OrchestratorModeControl` only |
| `#deliver` / `ports.deliver` call sites (audit 1 §13, rows 1-23) | merge | the loop's `send`/`deliver` for members; `run_background` for leader turns; direct mode holds, never drops |
| `screen()`'s `ports.deliver` of a verdict | merge | the leader's answer becomes `escalation_answer`, delivered by the loop |
| `#checkWorkflowTurn` correction | merge | the `workflow_check` event |
| `#watchWaiting`, `waitWatch.ts`, `illegal_wait_background` / `illegal_wait_foreground` | change | judges only a turn in progress a whole interval, never an idle member nor a turn waiting on the person, escalated or not; on BACKGROUND/FOREGROUND interrupts the member, stops its running call and background tasks, then sends `illegal_wait` (raise an escalation instead); one outstanding per member; `Task.waitVerdict` shown on the task ("Waiting on background work") |
| `backgroundWait.ts`, `#watchBackground` | keep | leaders only ("Waiting on background work") |
| `agentWorks` counting `background` | change | background tasks alone are not `is_working()` |
| `pickTaskAgent` vs `#handlingMember` | merge | one picker ("The task's member") |
| "member not idle → the leader starts another" (`#leaderStarts`) | delete | a member in error is still the member |
| `#watchRechecks`, `RECHECK_MS`, `Escalation.recheck`, `escalation recheck`, `RECHECK_EVENT` | delete | "The hour": withdraw and re-pass |
| `#chaseScreening`, `SCREENING_TRIES` | merge | the loop screens an unscreened escalation on every pass where nothing runs for the task |
| `#forwardQuestion`, `#answerQuestion`, `QUESTION_TRIES` | merge | `member_question` kind (coexists); the question a `question` notice on its task, given by the loop |
| `#answerPermission`, permission rules | keep | `permission` kind (coexists) |
| `#sayOfSync` dependency sync notices | keep | a leader turn (`custom.dependency_sync`), held in off |
| `#resetToPrimaryEntry` | change | runs at the first full reading after the mode turns on, not in off |
| retired-type comments (`task.idle`, `task.obsolete` in `events.ts`, `mode.ts`, `svc`) | delete | — |

### Escalations

Done (phase 5, with the screener and the kinds of phase 2): the footprint
and its order (`footprintOf`, `after`, `activatedAt`, the `waiting` state,
`autoAfter`, `escalationDependencies`, `EscalationAction` and
`applyAction`, the property test), an escalation releasing and refusing
gates (`releaseGates`, `refuseGatesOnAsked`, `gatesReleased`),
`withdrawMoved` and the late-answer path, `withdrawn.returned`, the
raise-time brief (`briefProblems`, `briefWarnings`,
`reviewEvidenceProblem`; `escalationBrief.ts` holds the release checks
alone), and `review` / `secret` beside `class`: a stored escalation is
read once with `review` as `class = "approval"`, `secret` as `"secret"`,
an old approval's 完了 as 承認, and its dropped fields go at the next
write. The premise is an approval's alone, taken at release. A DevHub bug
stands beside the task's report (it no longer withdraws it); the person's
direct conversation no longer takes the place of what is pending.

Done (phase 6): `origin` (member, leader, devhub) and DevHub's own `kind`
(`permission`, `member_question`, `devhub_bug`, `no_profile` and the rule
kinds), with `prompt` and `subject`, replace `byDevhub` and the `rule`
string; a stored escalation is read once with its `rule` as its kind (the
older `unmanage`, `ladder`, `task-needs-handling` and a deadline's
`byDevhub` with no rule included; an unknown rule refuses the file), and
the predicates are `kind` comparisons (`coexists`, `kindKey` for one per
kind). Direct talk is the member's `directTalk` ("What is on the task"):
no escalation, 直接対話中 on the board, the loop idle for the task while
it holds, `direct_talk` to the leader at its end; a stored `direct-mode`
escalation becomes the fact once on load, and `supersede`,
`DIRECT_PERSON_ONLY` and 「もう終わった」 are gone. `task.needs_handling`
is gone: the invariant reads a task's rule-kind conditions
(`InvariantReading.leader`) for the rule kinds, the delivery class
"both" with it, and a setting naming it is a retired type.

Done (phase 7): the four kinds a member or `task done` raises
(`proceed`, `blocked_by_mechanism`, `devhub_bug`, `done`) chosen with
`--kind`, and `class` gone (a stored one read once as its kind); the
screening is a leader turn (`screen=` in `DEVHUB_CONTEXT`, no transcript
verb), its verdicts `release`, `send-back`, `answer`, with `release
--incomplete` a decoy, and `role=screener`, `purposes.screener` and
`escalation answer` refused by name; `escalation reraise` in place of
revise; one escalation per task, withdrawn by the task moving, its
workflow state changing (`workflowState`), the hour (every kind, read off
the stored time on every pass) or a DevHub bug; the rule kinds became
notices to the leader (`model/notices.ts`, `Task.notices`): a leader turn
each, the retrying ones twice, then `devhub_bug` on the board; `task done`
raises the `done` escalation (「完了」 closes the task at once), allowed
with no workflow or in a `done_allowed` state, refused while the Issue is
unread; no built-in workflow (`default_workflow` names one); a leader's
`proceed` straight to the board takes its kind's buttons and its premise
at raise, as a release does; whether a task has escalated is one predicate
(any pending escalation, screening included, or a member's CLI question).

| Mechanism (where) | Fate | In this spec |
| --- | --- | --- |
| `Escalation.review`, `.secret`, `.byDevhub`, `rule` prefixes, `REQUEST_PREFIX`, "byDevhub with no rule" (deadline) | merge | `origin`; a member's report has no kind; the screener sets `class` at release; DevHub's own `kind`s |
| `isBugRule`/`isBugRuleOf`, `isDirectModeRule`/`isDirectRule`, `isPermissionRule`, `isQuestionRule` | merge | one `kind` comparison |
| `escalationDependencies`, `autoAfter`, `after`, `activatedAt`, `waiting` state | delete | one ordinary escalation per task; rule kinds raised when the place is free |
| `supersedes` (direct mode, DevHub bug) | delete | `devhub_*` coexist; `direct_talk` is a leader rule kind |
| footprint, `--scope`, `--about`, cross-task overlap, `escalationRules.test.ts` property test | delete | — |
| `EscalationAction` (`deadline`, `after`, `done`), `applyAction`, `--action` | delete | `deadline_passed` is the leader's; it moves the deadline itself |
| premise, `premiseRev` | keep | approvals only: `premiseRev` and the PR head DevHub reads at release |
| `--branch NAME@SHA` | delete | DevHub records the head |
| `releaseGates`, `refuseGatesOnAsked`, `gatesReleased`, `holdsGatesOff` | delete | an escalation touches no gate |
| screening by a leader fork, `returnEscalation`, revise, `releaseScreened`, `escalation return` / `release` | change | the screener role (`role=screener`, `[orchestrator.purposes] screener`, its own charter, no transcript access) and `escalation screen ID <verdict>`; release checks per class |
| `withdrawn.returned` | delete | — |
| `briefProblems` at raise (required sections, `(a)`/`(b)` matching, number refs), `hasEvidence` as a warning (`briefWarnings`), `escalationBrief.ts` | change | nothing checked at raise but an empty body; the checks move to release, per class (evidence for an approval, attachments counted) |
| `handlerAnswerRefusal` | merge | "What only the person answers": anything released to the board |
| `answer()` per-kind branches (`svc` 4341-5100), `#answerNow`, `answerFor`, `#copyAnswer` | merge | validate, record `escalation_answer`, close; the loop delivers; the copy to the main leader stays |
| member-side `--kind`, `--step`, `--option`, `--recommend*`, `--reversible`/`--irreversible` on `escalation new` | delete | the screener names class, step, options and recommendation at release |
| `REVIEW_OPTIONS` 完了 / 直してほしい, `withDefaultOption` 完了, `acceptsReview`, `lastReview`, `approvedByButton` | merge | `approval` kind: 承認 / 直してほしい; `approvals[step]` |
| typed 完了 refusal in workflow tasks | delete | approval is a button on an approval escalation, in every task |
| rule escalations `unmanage`, `task-needs-handling`, `purposes-exhausted`, deadline | merge | `unmanaged`, `stalled`/`start_failed`, `no_profile`, `deadline_passed` |
| direct-mode escalation, `DIRECT_PERSON_ONLY` | merge | `direct_talk`, the leader's |
| `devhub-bug` rules, `#retryRule` | keep | `devhub_bug` kind, リトライ |
| tracking task for a request with no `--task` (`tell:3117`) | keep | its task follows the default workflow without approval |
| `withdrawMoved`, `withdrawnMoved`, `#answeredLate`, v1 no-recommendation branches | delete | — |
| `escalationBrief.ts` header, `svc:3755` comment, `escalations.ts:177`, `:218-221` comments | delete or rewrite | — |
| `answerInFile` silently un-screening | delete | answering a screening escalation is the leader's `escalation answer` |
| help text "escalation takes: new, show, list, edit, withdraw." (`command.ts:2814`) | rewrite | "The command line" |
| (new) decoys | add | `model/decoys.ts`: named wrong turns with their answers ("Named wrong turns"): `escalation screen … release --as incomplete`, `task done` with an open card, a wait-for-background verb, `task link <issue>`, `escalation new --to-master` |

### Tasks, workflows and completion

Done (phase 3): the built-in default workflow (`DEFAULT_WORKFLOW`,
`readDefaultWorkflow` in `model/projectWorkflow.ts`; without the approval
step for an ephemeral task and a request's tracking task, `Task.tracking`);
`approval = "<step>"` on a state, read by `readWorkflow` and
`workflowEntries` and `task workflow enter`; the fact `approved` (a
step not approved yet, for two states in one lane); `Task.approvals` (step →
escalation, `premiseRev`, the pull request's head), recorded on the 承認
button only, the head DevHub read at release kept in the escalation's
premise by the pull request's key and checked again at the answer;
`requires_review` and `report.accepted` refused by name, `lastReview`
dropped on load; the buttons 承認 / 直してほしい; one evaluator
(`evaluateCompletion`) at every pass, on `task done` and on 承認, over one
predicate (`openLinks` on the current reading), then the cleanup
(`finishTaskWork`) on every path, workflow auto-close and `task drop`
included; `task drop` async with the cleanup, the main leader's
close-without-review gone; `links_closed` gone (the evaluator's);
「ステップ未確定」 (`CardsState` `undecided`) not a hold. One divergence:
the cleanup still refuses, listing it, while a worktree holds uncommitted
or unpushed work (raised as 「DevHub の不具合:」 on the task, not retried
by the pass until that is answered), rather than discarding it.

Done (phase 4): one controlling Issue per task. `Task.issue` (set at
creation: `task new --issue`, the person's request and DevHub's tracking
tasks have none) and `Task.pulls` (the pull requests GitHub relates to it,
attached and detached by DevHub on a full reading, `#syncPulls`; `task
link T <pr>` for one already related, `linkPull`); `links`, `linkLabels`
and `relations` gone, `linkTask` / `unlinkTask` / `checkOneIssue` /
`checkControllingIssue` deleted, the refusals by name in the parser and
the second-Issue decoy's answer saying `--issue`; `issue assign --task T`
only for T's Issue or its pull requests, never linking; `cardTreeOf` the
Issue and its pull requests (`tree.cards`, the Issue the one judged
card), so the completion evaluator's predicate, the gate rule, the
events and the by-URL reads cover those alone; an Issue-less task has no
cards and reads nothing; `TaskWire.issue` (one row) and `pulls` nested
under it on the board, the extra-Issue anomaly and task link chips gone;
one `controllingIssue()`. The one-time migration on load
(`model/oneIssuePerTask.ts`): a task with several Issues split as before,
non-GitHub links and labels dropped, its pull requests kept waiting for
GitHub (`TasksFile.linkChecks`, read by URL meanwhile, kept across a
restart) — once read in full, a task with an Issue keeps those either side
relates to it, a PR-only task gets its pull requests' single closing
Issue (not one another open task has), else they are dropped — each change
a line to the main leader (a one-off row of the ledger, `links_changed`,
said in one `custom.links_changed` turn, `links_migrated`), told once a
leader takes it. Adoption makes no task in the
code (the leader's `task new --issue` from `custom.untracked_issues`);
`autoLinkTask` was already gone.

| Mechanism (where)                                                                                                                                                                                    | Fate                                              | In this spec                                                                                                                                                                                                                                                                                                                    |
| ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `Task.links`, `linkLabels`, `Task.relations` (`model/tasks.ts`)                                                                                                                                      | change                                            | `Task.issue` (set at creation, never changed) and the pull requests GitHub relates to it (`Task.pulls`, attached by DevHub); non-GitHub links and labels dropped on load and told to the main leader once                                                                                                                       |
| `task link` (Issues, any URL, labels), `--under`, `--not-under`, `task unlink`, `linkTask`, `unlinkTask` (`model/tasks.ts`, `tell`)                                                                  | delete / change                                   | `task link T <pr>` stays for a PR GitHub relates to the task's controlling Issue; the rest refused by name after migration                                                                                                                                                                                                      |
| `task new --link`                                                                                                                                                                                    | change                                            | `task new --issue URL`                                                                                                                                                                                                                                                                                                          |
| `issue assign --task T` linking the Issue to T                                                                                                                                                       | change                                            | allowed only when T's controlling Issue is that Issue                                                                                                                                                                                                                                                                           |
| `checkOneIssue`, `checkControllingIssue` (`model/tasks.ts`)                                                                                                                                          | merge                                             | nothing can add an Issue after creation, so the check is the creation's; existing tasks migrated once: a task with several Issues split as `oneIssuePerTask.ts` does, a PR-only task given its pull requests' single closing Issue, else they are dropped, unrelated pull requests dropped, each change told to the main leader |
| `autoLinkTask`, `#autoLinked`                                                                                                                                                                        | removed                                           | members link PRs explicitly                                                                                                                                                                                                                                                                                                     |
| `cardNeeds` (`tell:8361`), `readCards`, `GitHubItemSource.readNow`                                                                                                                                   | keep, change the list                             | read on demand for `task new --issue`, `issue assign`, `task link <pr>`, gates, `task show`, `task done`, an approval                                                                                                                                                                                                           |
| `controllingIssue` (`svc`), `issueOf` (`#syncDependencies`), `taskIssue` (`tell`)                                                                                                                    | merge                                             | one `controllingIssue()`                                                                                                                                                                                                                                                                                                        |
| `cardTreeOf` transitive Issues, roots with reached Issues, top-level PRs, `tree.issues` on the board, adoption "covered" by the lane set                                                             | change                                            | the tree is the controlling Issue and its PRs only; other Issues are never on the task and get their own tasks                                                                                                                                                                                                                  |
| `openLinks`, `laneSet` all closed, `cardsStateOf` roots                                                                                                                                              | merge                                             | the completion evaluator's one predicate over the cards, read on demand                                                                                                                                                                                                                                                         |
| `finishTask`, `completeTask`, `#completionRefusal`, the 完了 path in `answer()`, `#finishObservedWorkflows`, `#finishByRule`, `finishTaskWork`                                                       | merge                                             | `evaluateCompletion` plus the cleanup, always                                                                                                                                                                                                                                                                                   |
| `#completionReportRefusal` (Issue closed before the report)                                                                                                                                          | delete                                            | the workflow orders approval and merge                                                                                                                                                                                                                                                                                          |
| `report.accepted` fact                                                                                                                                                                               | merge                                             | `approval = "<step>"` on the state                                                                                                                                                                                                                                                                                              |
| `requires_review = true` on a workflow state (`model/projectWorkflow.ts`, `#reviewRequired`): the task leaves the state — entered elsewhere by DevHub, or closed in it — only with `report.accepted` | merge                                             | interim, ahead of the rest: `approval = "<step>"` on the next state                                                                                                                                                                                                                                                             |
| non-workflow tasks hard-wired to need a review                                                                                                                                                       | merge                                             | the built-in default workflow. Done ahead of the rest: `task done` needs no review unless the workflow's state has `requires_review` (a last review answered 直してほしい still holds it)                                                                                                                                       |
| `#workflowCardsState` mapping ambiguous/unmatched to `parked`                                                                                                                                        | change                                            | 「ステップ未確定」, not suppressed                                                                                                                                                                                                                                                                                              |
| `enterWorkflow`, turn-end rollback, `#resolveAmbiguousWorkflows` (quick_text)                                                                                                                        | keep                                              | "Reading and entering"                                                                                                                                                                                                                                                                                                          |
| `laneId` plumbing (`githubItems.ts`, `invariant.ts:157`, `cardTree.ts:171`)                                                                                                                          | delete                                            | lanes match by name                                                                                                                                                                                                                                                                                                             |
| `HeldWhy "parked"`, `HELD_WORDS`                                                                                                                                                                     | rename                                            | the workflow's `paused`                                                                                                                                                                                                                                                                                                         |
| `lane-left:` loader (`taskStore.ts`)                                                                                                                                                                 | delete once old files are gone; the refusal stays | —                                                                                                                                                                                                                                                                                                                               |
| "lane set" naming                                                                                                                                                                                    | rename                                            | "cards"                                                                                                                                                                                                                                                                                                                         |
| `task drop` rules; the main leader's close-without-review                                                                                                                                            | change                                            | `task drop` only; no close without the workflow                                                                                                                                                                                                                                                                                 |
| naming rules (`--branch`, `--worktree-name`, `--name`)                                                                                                                                               | keep                                              | "Managed agents"                                                                                                                                                                                                                                                                                                                |
| ephemeral tasks closable only by `task done`                                                                                                                                                         | keep                                              | default workflow without approval; `stalled` brings the leader                                                                                                                                                                                                                                                                  |

### Texts

| Text | Fate |
| --- | --- |
| charter (`orchestratorCharter.ts`) lines on completion order (67, 137, 158), "止まるのは催促だけ" (102), rule escalations (86, 96), plan review's "blocking レーン" (168) | rewrite to "The charter" |
| `/devhub` skill (`devhubSkill.ts` 502-504, 556): completion order | rewrite: approval at the workflow's step, then the workflow's own steps |
| `tell` `raised()` "on 完了, task done" (`tell:3254`) | delete |
| `missing_escalation`, `task_pr_handling`, `workflow_handling` (`injectedTexts.ts`) | merge into the nag's texts and the events' texts |
| docs elsewhere linking `#the-tasks-cards-a-tree-and-its-lane-set` (`docs/research/issue-workflow-models.md`) | now "One controlling Issue" |

### Phase 7: the four kinds, the leader's screening, notices, free work

| Mechanism (where) | Fate | In this spec |
| --- | --- | --- |
| `Escalation.class` (`question`, `approval`, `secret`, `devhub_request`), set by the screener | merge | `Escalation.kind`, chosen by the member: `proceed`, `blocked_by_mechanism`, `devhub_bug`; `done` by `task done` |
| the screener (`role=screener`, its fresh session, `[orchestrator.purposes] screener`, its charter, `screenerMessage`) | change | a leader turn (`esc=N`) screens; no transcript verbs while it does; `purposes.screener` refused on load |
| `escalation screen … release --as C`, `--option`, `--recommend-option`, `--reversible`, `--step`, `leader`, `return`, `withdraw` | change | `escalation screen N send-back|answer|release`; `release --incomplete` the decoy |
| the `returned` state, `escalation revise`, `returnEscalation`, `reviseEscalation` | merge | send-back withdraws; `escalation reraise N` raises any withdrawn one again |
| `escalation answer` (the leader's) | merge | `escalation screen N answer` |
| rule kinds held for the leader (`stalled`, `wait_unrecorded`, `gate_overdue`, `deadline_passed`, `workflow_unmatched`, `unmanaged`, `direct_talk`, `start_failed`), `heldForLeader`, `#ruleQueue`, `#ruleSettled`, `leader_rule` | change | notices (`Task.notices`, `model/notices.ts`); the leader's one retry, then `devhub_bug`; `start_member` bounds the start ask |
| `hourExempt` (approvals and secrets on the board) | delete | the hour withdraws every kind |
| "an escalation exempts only from nagging" and deliveries beside it | change | a delivery to the member withdraws it; so does a change of workflow state, and a `devhub_bug` |
| `is_suppressed()` for a gate, a predecessor or the workflow state | change | `is_gated()`: no nag and no start ask; events, the person's words and answers, screening and notices still go; the event message says it is not the task's turn yet; off unchanged |
| `DEFAULT_WORKFLOW`, `readDefaultWorkflow`, `DEFAULT_APPROVAL_STEP`, `Task.tracking`'s no-approval variant | delete | no workflow: work is free; `[orchestrator.github] default_workflow` names one to use |
| `approval = "<step>"` read off the premise at every reading | change | entering is gated; staying is not; leaving consumes the proceed (`TaskApproval.entered`) |
| `task done` as "evaluate now" | change | `task done` raises `done` (allowed by `done_allowed`, or with no workflow); 「完了」 closes it; an ephemeral or tracking task closes at once |
| `decoy_done_open_cards` | change | `done_not_allowed`, `done_follow_up`, `kind_question` |
| direct-mode identifiers (`isDirect`, `setDirect`, `#heldByDirect`, …) | rename | direct talk (`isDirectTalk`, `setDirectTalk`, …) |
| plan review skipped while a task's state or an overdue gate moved; no word of inversions | change | states and overdue gates are changes; the review names the inversions |

**Migration on load** (once, in the tasks file's reader): `class =
"approval"` → `kind = "proceed"` (its 承認 → 「すすめてよい」); `"secret"` →
`blocked_by_mechanism`; `"devhub_request"` → `devhub_bug`; a `question`,
a member's report with no class still with the screener, and a rule kind
held for the leader are withdrawn with a note (「種類が変わったので取り下げ:
escalation reraise N で上げ直す」 for a member's; a rule's condition is
noticed again by the next pass); a `returned` one is withdrawn. Stored
`approvals` keep their name and meaning (the proceeded steps).
