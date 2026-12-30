# The Orchestrator: decision records

Why `docs/orchestrator.md` is as it is, and what it replaced. How a record is kept: [README](../README.md#decision-records).

## Leader turns are forked by DevHub, at the process level

Recorded 2026-12-03 (`7f8b6df0`), with the specification's rewrite.

Every leader turn is a fork of the main leader's session that DevHub
starts itself (`--resume <session> --fork-session`), not a subagent the
main leader starts in a turn of its own.

Claude Code has no host-side way to start a
subagent or a fork without a model turn (no stream-json `control_request`
runs the Agent tool, and `fork_conversation` forks into a Remote Control
session only). Measured with a ~50k-token main leader: a turn of the main leader plus its
fork subagent took 4 requests and 203,684 cache-read tokens; DevHub's
process fork, 1 request and 50,556. A fork's input is mostly a cache read
of the main leader's prefix (≈ 110k weighted tokens for a 150k main leader), which is
why forks run on the leader's own model and the gate check does not fork.

## The migration from the code of `c433f426`

2026-12-03 (`7f8b6df0`), with the specification's rewrite, in seven phases.
Two audits had listed every mechanism the orchestrator had grown: some twenty
watchers that each told an agent something by a rule of its own, and several
places that said what state a task was in. Each went into one of a few parts,
or away: one pass over the plan, one state function, one count of what runs in
the background, one evaluator of completion, one controlling Issue per task,
and, for what a member asks the master, a kind it chooses itself, read by a
leader turn before it is shown. The table of each mechanism and where it went
is that commit's appendix.

## A fork's turn is over by its conversation, not by its idleness

Recorded 2026-12-04 (`b3206032`).

A fork was taken to be over once its CLI was idle with nothing queued. Right
after its message is typed the CLI is still idle before it starts, so a fork
closed there had said nothing (「(要約なし)」): a screening was forked again
every second, each closed at once. So the turn is over only once one ended after
its last message (`docs/orchestrator.md`, "Forked turns").

## Everything that asks the person is one escalation

_Since changed: DevHub being wrong is a report of its own, no kind of escalation ("Events: one first responder, one ladder, one event at a time"), and a button pressed on a CLI's prompt goes to that CLI at once, since a leader's turn decided nothing and kept the member waiting: only words are the leader's._

Recorded 2026-12-06, with tasks file version 7.

The board held three things — escalations (an agent's report, in
`TasksFile.escalations`), prompts (a CLI's permission prompt or a
forwarded question) and DevHub's own (a failure, a silent member, no
profile, unread cards), the last two rows of the ledger to the person —
each with its own store, numbering, ending and answer path, and its own
name in the window, `status` and the leader's charter. The requirement:

> 「エスカレ・警報・不具合３つの区別いるんだろうか。すべてマスターに追加の判断を仰ぐものという認識。エスカレと呼称して良いと思うし、内部的にも扱いを区別したいことはない気がする（まあdevhubの不具合は見直さない、くらいか）」

So there is one: an escalation, in one store, under one number space, with one
lifecycle and one answer path (`docs/orchestrator.md`, "Escalations"). DevHub's
own carries the condition it was raised on.

**Drafts, and no escalation while the member runs.** An agent that raised
and went on working had the person judge what it was about to change; and
an escalation stood while the member, woken by news, already acted on
something else. The requirement:

> 「回答待ちの間にメンバーがお知らせを受けて動き出したのであればエスカレは取り下げてください。…その上げ直しは一貫して下書きからスタートなので、つまり、メンバーが動いているときにエスカレが上がっているという状況を不整合として排除します。」

> 「毎回ゼロから書かせるのはトークンの無駄」

So an agent's raise is the task's draft, shown once nothing of the member runs,
and a shown one whose member runs is withdrawn, its raiser told to raise it
again with only what changed. The running member and the hour (_the hour is gone
since: "Nothing withdraws an escalation by its age"_) are the only automatic
removals: the withdrawals on a workflow move, a prompt gone or a condition read
false are gone. Adding a raise of DevHub's to an escalation that stands was
tried and removed: a permission answered on a leader's proceed passed as the
prompt's, and a 「リトライ」 on one ran another's condition.

## Every escalation is on a task

The cut above kept the escalations about no task — DevHub's own, an agent
on no task asking, DevHub's raise past a taken slot — in a list over the
plan (`untasked` on the wire, `counts.untasked`). The requirement:

> 「devhubの不具合報告のうち自分自身を指定されなかったものは例外的に追跡用のタスクという建前で一つタスクを自動生成してその上にエスカレを置くっていう話だったはず。タスクのないエスカレなんてないです。」

So the rule the leader's `escalation new` without `--task` already followed
holds for every raiser: an escalation that names no task is on a tracking task
made for it (`docs/orchestrator.md`, "Tracking tasks"). One per escalation,
since a task shows one escalation. An escalation on no task is a DevHub bug,
thrown where it is made or stored.

## `task done`: the leader's contact, and a step that is not confirmed

_`done_allowed` and `done_confirm` are one key since the next record._

The leader could not declare a task done once it had an agent: `task done` went
through the escalation's contact check, which asked for `--agent`, which
`task done` did not take and its help did not show. The leader is never asked
now (`docs/orchestrator.md`, "Completion"), and tests hold the help and the
parser together.

Wanted, beside `done_allowed`: a choice of whether `task done` there asks the
master, the default staying as it was. `done_confirm = false` closed the task at
once, with no `done` escalation.

## How a task is done in a state: one key, `done`

`work = "complete"` was the one state DevHub closed by itself, and it carried a
condition no state could say: every card closed. Nothing made it special when a
state the person defines, with its own conditions, could say where the work
ends. Removing it outright would have lost the close by rule (no agent's turn; a
task whose Issue the person closed is closed with nobody running), so the rule
stays and the special case goes: how a task is done is said once per state, by
its `done`, and when by the state's own `when`, with the new fact
`cards.all_closed` for what `complete` used to hard-code
(`docs/orchestrator.md`, "States"). `done_allowed` and `done_confirm` were two
keys for that one fact (`done_confirm` meant nothing without `done_allowed`).

## Guarded moves are put back whenever they are seen

_The putting back is reversed by "Guarded moves are said, never put back" below._

A move into a state that needs approval was taken to be undone. What existed was
narrower: such a state did not match without its `proceed`, and only a member's
turn end (the turn-end check) put the card back — to where the turn began. A
move outside a member's turn (a fork, the leader, a script's `gh`, the person in
GitHub's UI) gave the leader `workflow_unmatched` and nothing was written; a
leave was never guarded at all. So every reading of GitHub judges the task
against the state it was last read in legitimately, and a state can guard its
leaving too. The person's own move is no approval: DevHub cannot tell it from an
agent's `gh` on the same token, so the safe reading takes both alike and the
person approves in DevHub.

## Off pauses acting, never reading

Off used to suspend GitHub, but for the open tasks' linked items every 20
minutes. So while off the board, the tasks' states and their workflow steps went
stale, and the turn-on acted on old facts until the first pass came in. Off is
about what DevHub does, not what it knows: GitHub is read on its cadence
whatever the mode, and the mode is one gate on acting (`docs/orchestrator.md`,
"Modes").

## Guarded moves are said, never put back

DevHub wrote GitHub back in two places: the turn-end check put an unmatched card
back to the lane and assignees of the turn's start, and a guarded move was put
back to the state last read legitimately (`Task.placed`), once per move. Forcing
the card back was too much: DevHub should only press whoever must fix it. Now
neither writes; detection stays, and so does what an unapproved move means: it
is not in the step (`docs/orchestrator.md`, "Guarded moves").

## A task's pull request's details are read through

Tasks showed 「ステップ未確定 (not read yet)」 for good with every card read.
The workflow's `pull.*` facts come from a pull request's details, and the passes
read those for open pull requests only and let the rest go after each pass: a
task's merged or closed pull request had none, and nothing treated that as a
miss, so nothing read it and nothing failed loudly. The rule: what DevHub keeps
of GitHub is a cache, and a miss is read right then, so "not read" means only
that a read is in flight, and a failed one is a failure that is said. Removing
the three-valued "not read" state itself (readers awaiting the read) is a
separate design question, not taken here.

## Events: one first responder, one ladder, one event at a time

Drafted 2026-12-09, and built the same month in one change, with no scaffolding.
How it works is `docs/orchestrator.md`, "Events, notifications and escalation";
what the drawing and the buttons of a bug report became is in the records below.

What DevHub observed about a task reached its agents by two mechanisms
with different rules: news for the member (said once per marks, every
item in one delivery, never raised) and notices to the leader (one turn
and one retry, then a `devhub_bug`). A member that ignored its news was
never escalated; a notice was sent twice with the same words; an hour
withdrew most escalations whether their premise held or not; each
cross-cutting hold (direct talk, an open escalation, a start in
flight) was a check of its own, missed in places; and DevHub's
own failures were escalations on tracking tasks.

**Settled**:

- Each event kind has one first responder — work the member, management
  the leader — and the ladder past it is fixed, member → leader → master.
  「これは単に同じ通知をメンバーじゃなくてリーダーにすればよいわけでもありません」:
  the leader's rung is an audit of why the member ignored a routine
  notification, and the master's is a rule-raised `devhub_bug`, because a
  leader that cannot recover the task almost always means DevHub is wrong.
- Escalations are not told apart for holding (「エスカレを区別しないで」).
- Nothing arrives while the master talks with the member.
- DevHub being wrong is a **bug report**, separate from escalations
  (「bug_reportっていうのをエスカレと分離しましょう。あくまで表示とかは
  今まで通りタスクに重ねる形にして、別のタスクに退避する経路も用意した
  うえで。かつエスカレより気軽に上げてほしい」), drawn glowing red. One the
  system raises by rule is on the task that has the problem and is its
  error state; an agent's that leaves the work able to go on is on
  a separate task (「作業自体は続行できるというケースがあるので、これは
  別タスクにしてほしい」). Never withdrawn in silence. `devhub_bug`
  is no escalation kind any more.
- A separate bug report's task is 回答待ち, not 待機: only the master can handle
  it.
- The hour stays, for every kind (_since changed: "Nothing withdraws an
  escalation by its age"_): some gates cannot be checked by the
  system, and as a polling interval it does no harm
  (「1時間で自動取り下げは…エスカレの種類に関係ないしポーリング間隔として
  みれば問題もないです」).
- The member handles events one at a time
  (「メンバーは一個ずつイベントを処理してほしいので、別件のCI failing」).
- The earlier rule stands: an agent's escalation is withdrawn when its member
  starts running (「メンバーが動いているときにエスカレが上がっているという状況を
  不整合として排除します」). It no longer loops: no notification goes while an
  escalation is open, so only the master's answer or words set the member
  running.
- DevHub's own failures are no event and no escalation, but the in-app error
  notice (「devhub自身の失敗ってなんでイベント扱いなの？これは右下に出てくるアプ
  リ内エラー通知で良い気がするが。」), with a retry on it.

- デスクトップ通知 (the OS notification, on `done` and the like) and
  アプリ内通知 (the bottom-right notices and their history) are two things
  (「デスクトップ通知とアプリ内通知は別ものです」).
- No per-case mechanism for how a member misreads a notification (「個別の例をモ
  グラ叩きしようとするんじゃなくて、そういう状況を一手に解決する俯瞰的な設計をし
  ろ」): DevHub observes only the condition, and the leader's audit covers every
  variation. `task reassign` and refusing waits an assignment could express were
  dropped from the draft.

- Nothing is notified about an active task, and the stretch from the master's
  answer to quiescence is atomic (「何か作業していたら…通知はされるべきではない
  です。そしてエスカレを挙げずに誰も触ってない時間帯になったらそれをルールベース
  で咎め、次のエスカレが上がる」). No time window holds a condition after an
  answer (「このタイミングで治らなければ１時間後まで直るはずはないので待つのは無
  意味です」).
- Freshness is one asymmetric read rule: a stale cache may allow or stay
  silent; what denies, urges or reprimands reads GitHub again first.
- The master's answers and instructions are not events.
- A long turn is interrupted and corrected, never escalated.

**Settled in the draft** (proposed there, built as proposed):

- Every condition is "the ball with its responder".
- `deadline_passed` is no event: nobody on the ladder may make it untrue (a
  deadline moves only when a new one is given).
- A separate bug report lives on a separate task, and not in a record with an
  optional "blocks task T".
- A card moved into a holding or dropping state is told to the leader, which
  audits it; nothing defers or refuses it.
- A mute may name any event, where a list of the suppressible ones stood.
- A silent member folds into the audit: a silent turn is one thing it sees, and
  words never taken are DevHub's delivery failing.
- The ladder is fixed for every event (`gate_overdue` included: the leader may
  pass, edit or remove a gate).
- A bug report has no hour (it is no escalation).
- No escalation on a task retreats to a tracking task.

**What changed against the draft on the way in:**

- **A CLI's prompt not raised yet still holds a member's draft back**, so the
  live request is shown first and the draft is not withdrawn by the member's
  answer to it.
- **A mute holds no rows.** The draft's `suppress_event` held the event's rows
  while it waited; built, rows are recorded meanwhile, so nothing observed is
  lost.
- **The audit of a member's event reads every part of the task's rows.** Judged
  stale on the read part alone, every audit of an observed event was dropped as
  "no longer so".
- **`no_progress` is not judged while the cards are not read**: its fingerprint
  is unknown then.
- **A screening or question turn that ends without its verdict** climbs to the
  master, rather than to a second leader turn.
- **A rung whose leader turn failed** is recorded as failed, not told, so that
  DevHub's own failure never climbs as if the leader had ignored the event.
- **The re-read before telling adds reads**, one more of a card per tell. It
  stands in the one way out all tells share, not in each rule, so that a new one
  cannot leave it out.

## The master's words with no member go to the leader

The master's instruction about a task (the popover's composer) was the task's
`instruction` whatever the task held. With no member it waited on the task: the
main leader had a copy, the leader met the words only as a line of the
`start_member` notification — an event, told when the task was quiescent, on its
rung — and a member bound later was sent them then. An instruction to a task
with no member goes to the leader, who owns the task, at once and as no event
(`docs/orchestrator.md`, "The master's words go to whoever owns the task").

Changed 2026-12-22: they are kept on the task until that turn is over. Kept only
in the pool of leader turns, they were lost when DevHub or the orchestrator
went, or the turn failed, before the leader had acted on them.

## Bug reports: the master's words by the task's bar, and 「再試行」

2026-12-10. A bug report had a field of its own, 「リーダーへの言葉」: the
master's words went to a leader turn about the report's task, and the report
closed once that turn was over.

**Settled**:

- The master's words about a report go where the bug happened, by the task's own
  bar; no second routing. A report has no words of its own, and the words do not
  handle it.
- A report can be tried again: 「再試行」, the ladder's own re-observation and
  no second path. It takes the place of 「直した・読み直して」 on a report
  raised on an event, where both did the same.

## Bug reports: the escalation's format, and closed quietly by a special action

_What 「閉じる」 leaves of a rule-raised report's ladder is reversed by
"「閉じる」 is as if the report had never been raised" below._

2026-12-10. A bug report was drawn by a
component of its own (`OrchestratorBugReports.tsx`: its body in a `<pre>`,
its facts in red, its buttons in a row of their own), apart from the
escalation drawn beside it. Its buttons were 「再試行」 or 「直した・読み直して」,
「既知: 通知しない」 and 「別タスクに移す」; nothing said "close it and spend
nothing".

**Settled**:

- A bug report is drawn in the escalation's format, by one component for both,
  what marks it being attributes of it.
- Its buttons are special actions, as an escalation's special buttons are acts
  by rule, but none goes on to an agent: no turn, no tokens. 「閉じる」 closes a
  report quietly in one click.

**Settled in the draft:**

- 「閉じる」 replaces 「直した・読み直して」, which on a report with nothing to
  try again was already a plain close. A rule-raised report closed so was not
  raised again while its event stood as it was.
- 「既知: 通知しない」 stays: it reaches past this one event. 「別タスクに移す」
  stays: it lets the work go on while a blocking report stands.

## quick_text steps are GUI sessions, on a bare profile

_Reversed for bare profiles by "A bare quick step is its CLI's one-shot run, not a GUI session" below._

2026-12-10. DevHub's `quick_text` steps (a decision summarised for the log,
the escalations a worded answer touches, the wait audit's judgment of a
long turn) ran as a one-shot CLI subprocess outside everything else
(`quickAsk.ts`: `claude -p <prompt>`, `codex exec --skip-git-repo-check
<prompt>`), with the CLI's tools available and only the prompt asking not
to use them, where every other step was a Codex app-server GUI
session.

**Settled** (「10分監査は単に無限に待つっていう
「フローとして間違っている」ものを矯正するための仕組みなのでハーネスの範疇で
す。」):

- Each `quick_text` question is a GUI session DevHub manages, read off its
  conversation.
- A profile option, `bare = true`, starts a session with no tools and a one-line
  system prompt (`docs/agent-gui.md`, "Bare profiles").
- The 10-minute wait audit stays, as the harness's.

**Settled in the draft:**

- One fresh session per question, closed once it answered: no context is
  carried between questions, and with a one-line prompt a kept-warm
  session would save little while its context grew.
- "Bare" only takes away: the model and effort stay the profile's. DevHub ships
  no `quick_text` profile, so nothing is made bare by default.

## A bug report overrides an escalation on its task: never both

_The withdrawal is reversed by "A bug report holds an escalation back to its draft: never withdrawn" below._

A follow-up of the record above, 2026-12-10. A task could show an
escalation and a bug report together: a report was "overlaid beside" the
task's one escalation, and the member's live requests (a CLI's prompt, a
`browser_handover`) were raised beside a standing report too.

**Settled**:

- A task never shows both. A bug report is the stronger: raised on a task,
  it overrides the escalation shown there.
- By the rule DevHub already had for something stronger than the escalation on
  its task, its member running: what is shown is withdrawn at once, and its
  raiser is told to raise it again if it still needs the master.

**Settled in the draft:**

- One function says what stands on a task for the master, and everything that
  asks reads it.
- The member's live requests are escalations in the ruling's sense, not an
  exception. The request itself is not lost: the CLI's prompt stays in its
  conversation, where the person may answer it.
- Only a report on the task counts. A separate one is on a task of its own.

## A bug report holds an escalation back to its draft: never withdrawn

A second follow-up, 2026-12-10. Changes "A bug report overrides an escalation on
its task: never both" above, by which a report withdrew the escalation shown
there and told its raiser to raise it again: words for an agent and a new number
for the person, for something nobody had answered.

**Settled**:

- A bug report standing on a task puts the escalation the task shows, any kind,
  a permission prompt included, back to the task's draft
  (`docs/orchestrator.md`, "What stands on a task: one, the strongest").

**What history shows** (looked up for this record): while DevHub's bugs were an
escalation kind, no rule put a shown escalation back to a draft. A bug took the
task's slot as every escalation did, one shown, one draft. The draft the ruling
remembers is that waiting draft; this record applies it the other way round, the
report being the stronger.

**Settled in the draft:**

- Held is a draft with a mark, so every draft rule applies and nothing new
  decides when it is shown.
- A `browser_handover` held is not kept back by its member's running turn, which
  is the wait itself.
- A held draft is not amended: the person may have read it.
- Two open reports on one task could both stand. Now the oldest stands and a
  later one waits, as the later of two escalations waited.

## A member's live request takes the task's slot: one thing stands, always

The record before this one left one case open: without a bug report, a member's
live request (a CLI's permission prompt or question, a usage limit, a
`browser_handover`, a question the leader forwards) stood beside the task's one
escalation, so a task could show two. The rule covers it too: 「(エスカレ(含む権
限プロンプト)+不具合)<=1が常に成り立つはずです」, and 「権限プロンプトがあるから
エスカレの下書きの構造は維持してね」: the draft is what keeps a task's other
escalation while a prompt stands.

- **One order, said once**: a bug report, then a member's live request, then any
  other escalation; of one rank, the older. A report says DevHub is wrong about
  the task, so nothing it would show there is trusted; a live request is the
  member stopped now, which nothing moves but the person's answer, and which
  cannot wait as a draft; an ask can.
- **The store keeps it on every write**, so nothing reads two between a raise
  and the next pass.

## The screener comes back, in front of the leader

Recorded 2026-12-15.

The leader spent most of its tokens screening members' escalations. The
requirement: 「エスカレがself-containedかつエスカレ対象かどうかはscreenerという軽量モデル
で決めさせる。過去経緯がなくても判断できるかどうかとかはむしろコンテキストを持って
ないほうが得なので。」 A light model now reads each member's escalation first
and sends it back, straight to the master, or to the leader ("Screening:
the screener, then the leader").

The first screener (phase 2, `67aad143`) was a role of its own: a fresh
agent session per escalation on `[orchestrator.purposes] screener`, with
its own charter, the `devhub` CLI and read access to the task's Issue and
pull requests, which classified each report (question, approval, secret,
DevHub request, the leader's, return, withdraw) and ran per-class release
checks. Phase 7 (`98341c0f`, `ec5beb48`) folded it into a leader turn when
the classes went (the member names what it asks, a kind is never chosen
afterwards): a second agent with a CLI, a charter and verbs of its own did
what a leader fork could, at the cost of another full session per report.
What is kept from it is what worked: it cannot read the transcript, it
never rewrites the report, the release checks are DevHub's. What is not
repeated: no classification (the kind is what the escalation carries),
no agent session, CLI, charter or role of its own — it is one one-shot
text step, like `quick_text`'s, that sees the text alone and answers a
word and a sentence; and its criteria are rule cards, not a charter of
its own.

Its profile is a purpose again. A first cut had `[orchestrator] screener_model`
override the model of the `quick_text` profile (Claude's only): which profile
runs is chosen per purpose, and what a profile is (its model, tools, `bare`) is
the profile's own.

## What does not exist yet has no URL

2026-12-22. An escalation asking leave to file an Issue was sent back for not
having that Issue's URL, which could only exist once the answer was yes.

No rule in code did it: none asks for a link, and none sends an escalation
back. The screener did, following its criteria as written: "every Issue or
pull request as its URL", and an order that named "no URL or name" as the
first reason to send one back. The leader's `release` and the member's skill
said the same.

**Settled**: a rule in code judges only what is a fact DevHub can know (a form
that cannot be read, a field that is empty). Whether an escalation should have
something is a judgement about its meaning, and belongs to the screening,
which has to see what is asked for and why a thing cannot exist yet.

**Settled in the draft:**

- The criterion says what identifies a subject, for what exists and for what
  is to be made, and not "unless it asks to file an Issue". A pull request to
  open, a branch to cut and a repository to make meet the same wall.
- A send-back may ask only for what the raiser can write now. That is the
  general form of the fault: a request that cannot be met sends the raiser
  round in a circle, as asking for `--step` on a task with no steps did.
- The screener and the leader's screening turn are told which Issue and pull
  requests the task has, as they are told its steps. The criteria alone leave
  "is there one?" to a guess.
- The refusal of a body that shows nothing stays in code. That a body has no
  picture is a fact, and the raiser, not DevHub, says when none would help
  (`--no-visual-appropriate`).

## The main leader is told the master's answers, and nothing else

Once the screener read members' escalations first: 「screenerが入ったのでリー
ダーへの報告を削る」 — the reports to the leader are removed, not hidden. Every
leader turn is a fork of the main leader's conversation, so what DevHub writes
there is what every later fork carries; it was mostly records of the forks' own
work. What stays is what the main leader cannot read back for itself: the
master's decisions (`docs/orchestrator.md`, "What reaches the main leader").

- **The question and its answer are one message** (「2つに分かれているので質問文
  の部分だけ見てメインリーダーが誤解する。結合して渡して」): of two, the main
  leader read the question without its answer. A summary that cannot be made is
  replaced by the escalation's own text, never dropped. (The summary was a
  `quick_text` step's; the screener writes it since.)
- **Each agent gets the master's answer once** (「回答がリーダーに二回届くことが
  あるらしい」): the copy was sent also when the main leader carried the
  delivery itself, and again when the answer, not yet consumed, was said again.
- **The screener's 「リーダーへ」 stays, and is the default**: the leader's
  judgment on the master's behalf is to be promoted (「代理判断は促進したい」).
  「あなたへ」 is for what only the master can decide.

## Nothing withdraws an escalation by its age

2026-12-15. An escalation was withdrawn an hour after it was shown, whatever
its kind, and its raiser told to look again. What it asks is most often
settled outside DevHub while the person is away, which DevHub cannot see: when
to look again is the person's to say. So the hour is gone: 「一括再確認」 withdraws,
in one press, what Agents raised in their own words, each told to look again.

## No draft blocks a raise

2026-12-16. While a task held a draft, a second raise on it was refused,
naming the first. A rule about a task's state may leave no agent stuck,
and the draft could be another's. So a second raise is another
draft, and the drafts are shown one at a time, the strongest first.

## A member's profile is the leader's choice at every start

A member's profile was DevHub's pick: the first usable profile of a
purpose's ordered list (`chore`, `research`, `solver`, `review_light`,
`review_deep`, with fixed fallbacks ending at `solver`), the leader naming
only the purpose (`--purpose`, `solver` when it named neither). The requirement:
「順番通りで選ぶんじゃなくて都度リーダーが得意さによって選ぶのがいい」
— the leader chooses each time, by what each profile is good at.

So the leader names `--profile` at every start, from what `profile list` says of
each. DevHub checks the choice and refuses a start without one. It never picks
silently: a default would be the old order again, under another name. The
purposes stay where no leader is there to choose: DevHub's quick questions, the
screener and the gate checker.

## The master's decisions are kept: the leader's memory

_What is kept, and who writes it, is changed by the second version, "The leader's memory keeps only what parted the leader from the master", below._

The criteria the main leader drew from the master's answers (「基準: …」)
lived only in its conversation: restarting the
leader lost them all (「今のだとリーダーを再起動したら全部消える」), and a
compaction could summarise them away. It is modelled on
Claude Code's memory, and to keep the escalations and their answers,
which DevHub already had, in the store the tasks use.

DevHub kept a record of each answered escalation, with the master's criterion,
recorded by the leader with a verb and not scraped from its reply: a line in a
reply is not a fact DevHub can read back. The record goes back to the main
leader when a context starts and after a compaction, in a message, never in the
charter: the charter is the forks' shared system prompt, kept byte for byte for
their prompt cache.

## DevHub's own reports are read by quick_text before the person is told

2026-12-17. 「devhubの不具合が上がった時、
メンバーとは別に、エラー内容を確認してなぜNGだったのかを伝えるquick_textを
噛ませてもいいかもね（それすら失敗したらそのまま上げる）」. This is about what DevHub raises by itself, not a member's
`trouble new`.

**Settled.** One `quick_text` step reads each, and its answer is added, marked
as a guess, before the person's alert goes (`docs/orchestrator.md`, "困りごと").
The report stands at once, as before, and a reading that fails raises nothing,
so it never starts another report or another reading.

Two things are not read. An agent's report is the member's words, and the
leader reviews it. DevHub's failures on the アプリ内通知 are level
conditions said again each pass, with nothing raised once.

## The leader's memory keeps only what parted the leader from the master (second version)

2026-12-17. The first version kept every answered escalation — the
master's, the leader's proxy answers, each 「完了」 — and a criterion the
leader wrote with `escalation criterion`, up to 300 entries and 200 lines.
The requirement: quality matters most, keep what is needed as small as
possible. Like Claude Code's auto memory, keep only what will be useful in
future: chiefly where the leader and the master parted (the leader went on
by itself and the master judged the other way; the leader's stance — a
proxy answer, a release reason — against the master's answer). Agreement
and common sense are not kept.

**Settled.** A `quick_text` step reads each master's answer that is not routine
and writes at most one generalised line, merged with one there already rather
than repeated (`docs/orchestrator.md`, "The leader's memory"). The person reads
and edits it as text; no agent writes it.

## A bare quick step is its CLI's one-shot run, not a GUI session

2026-12-19. quick_text was unstable: each
`quick_text` question was a GUI session (the decision "quick_text steps are
GUI sessions, on a bare profile" above), so its 60 s held a whole session's
start — host, CLI, Codex's app-server handshake, the injection queue — and
it failed whenever any of those was slow, left rows when a close failed,
and needed the orchestrator's Workspace open.

**Settled**: the earlier decision
is reversed for DevHub's own short steps on a bare profile.

**Settled in the draft:**

- On a bare profile a short step is the CLI's one-shot mode, on any other the
  GUI session as before (`docs/orchestrator.md`, "quick_text steps"). No profile
  flag is added: bare already says "words only".
- The argv of each CLI is derived from what a bare session is told; no second
  CLI table. Only Claude and Codex can be bare, so only they have a one-shot
  mode.

## 「閉じる」 is as if the report had never been raised

2026-12-21. A trouble's 「閉じる」 on a
rule-raised report left its event told on the master's rung
(`RungTold.to: "master"`, above): the ledger kept the ladder over, so
the event was not told again while it stood.

**Settled**:
「閉じる」 makes the report as if it had never been raised.

**Settled in the draft:**

- Nothing the report did stays in what drives the work: the event, still
  holding, is told again from its first responder. On such a report the two
  buttons now do the same to the event.
- Not telling an event any more is what `suppress_event` asks the master
  for; 「閉じる」 no longer stands in for it.

## 放置 is said with what acts next

2026-12-22. Tasks stayed 放置 for good, with nothing told about them and no
report open. The state was the fallthrough of the others and the pass's
judgment read other facts, so whatever neither covered rested there. Found
in the code: a re-read before telling that failed once was never made again;
a leader turn that failed left its rung waiting on a notice kept in memory
alone, which a restart forgets; an ended turn's background work whose
transcript no longer changed was never judged again; no leader running; a
card whose details could not be read; a cleanup that failed; a draft whose
raiser never stopped; a pinned task's screening in off; a send to the member
that failed at every pass.

**Settled**: 放置 is never a resting state. DevHub nudges along the ladder,
and where the ladder cannot go on a bug report goes up to the master.

**Settled in the draft:**

- What acts next is one answer, which the state carries (`docs/orchestrator.md`,
  "放置 is said with what acts next"). Which facts stall a task is not listed
  anywhere: every step has a bound, so a wait nobody thought of ends in a report
  as well. A fix per cause was rejected, since the next cause would rest again.
- The bounds are on DevHub's own steps. The ladder keeps having no clock: an
  agent told something is judged when its turn ends, as before.
- They are counted by the passes, in memory. Written on the task, a count
  would go on through a sleep or a restart, in which nothing was tried.
- The report holds nothing. A blocking report stops the loop on its task,
  and here that would keep the very step it reports from ever being done.
- An escalation that stands still is shown to the master itself, with a note
  when nobody judged it. A report saying that an escalation waits would be a
  second thing to handle about the same question.
- Background work behind an ended turn is the watch's until a look finds nothing
  new since the last.
- An event the master muted is their word: the task is 待機, not 放置.

## A step that failed is tried again, and says so on its task

2026-12-22. A task whose clean-up failed stayed 放置: nothing ran the
clean-up again until someone pressed 「再試行」 on a notice in the window's
corner, or DevHub restarted. The failure was reported apart from the task it
held.

**Settled**: what nothing open holds is picked up by the next pass, one way
or another. A step that failed is tried any number of times. When the master
is needed, the report is the task's and blocks it, never a separate one.

**Settled in the draft:**

- One record per act on the task, for every act DevHub does for a task and
  not for the clean-up alone. A rule for one act would leave the next one that
  fails waiting on a notice again.
- There is no limit on the tries: after a limit the task would rest. They are
  spaced out instead, to half an hour, so a step that cannot work costs
  little, and one that was in the way for an hour is done soon after.
- The master is told after three failures in a row, or on the second when
  ten minutes have passed. The first failure is often a file still open or a
  network that dropped, and a report for each would teach the master to
  close them unread.
- Before the report the task reads 待機 with the time of the next try, not 放置:
  something acts on it at a time that is known.
- The report does not stop the tries, unlike other blocking reports: the cause
  is often removed outside DevHub, and the task should then go on by itself.
- The record is written with the task. In memory, a restart would take the
  report away and raise it again under another number.
- What concerns no one task stays on the アプリ内通知.
- A half-done clean-up goes on with what is left.

## A disposable task ends when its Agent has nothing outstanding

2026-12-22. An ephemeral task was closed right after a subagent of its Agent
ended: the result had reached the Agent's CLI and the turn on it had not
begun, so the Agent read idle with its last turn completed. The same gap was
open to the sleep of idle Agents and to a fork's end.

**Settled**: background work goes on, and the task lives while there is any.
Forbidding it everywhere was the alternative. It is forbidden only on a CLI
that does not say when it ends.

**Settled in the draft:**

- The fact is the conversation's list of background tasks, which the sleep of
  idle Agents, the forks, the watch and the ephemeral task's end already read.
  A task that ended and is still to be told stays in it. A wait of the
  ephemeral task's own would have left the others in the gap.
- That all has been told is the CLI's own word (`session_state_changed`), not
  a delay after the last end: the gap is as long as the model takes to
  answer. It is asked for by an environment variable, because the CLI does
  not say it otherwise.
- A turn is not opened at a task's end. No turn runs then, and one that never
  came would leave the conversation working for good.
- A CLI that cannot say it: the leader's words to the member carry the rule
  and its reason. The start is not refused, since such a member can do the
  work in its turn.

## One cause is one report, and the network away is no failure

2026-12-22. "A step that failed is tried again on its task" left two gaps. A
cause that stopped several tasks rang once for each (no leader running), or
was said beside them on the アプリ内通知 while the tasks stood still (no usable
profile, an unread card). And a computer without a network failed every step
of every task three times in a minute and a half.

**Settled**: a failure shows as a report that blocks the task, never as a
separate notice; one cause does not ring once per task.

**Settled in the draft:**

- The report is one trouble with several tasks (`Trouble.tasks`), not a copy
  on each that points at a first one: one number, one alert, one pair of
  buttons, and nothing to keep in step.
- Its tasks are read by each pass, not added and removed by what fails. What
  is on the report is then what stands still for that cause now, and it ends
  when nothing does.
- Which causes are shared is one function over the stalls that existed
  (`causeOf`), so a new way to stand still has to say which it is.
- GitHub answering that a card is not there is that card's cause; anything
  else that keeps cards unread is GitHub's. The first is mended at the link
  or the token, the second by waiting.
- A cause no task stands on stays on the アプリ内通知. A report blocks a task;
  with none to block it would have nothing to stand on.
- Without a network the passes hold still rather than clear what they know.
  Clearing it would close the reports that stood and raise them again after.
- A minute after the return is not counted either. A request sent before the
  network went ends in an error only then, and it would be the first failure
  of a step that works.
- A sleep is known by the wake, not by a gap in the clock. The steps' bounds
  already ignore such gaps.
- A member that stopped with the network is got going again once per return.
  Without a bound, one that stops for another reason would be restarted for
  as long as the network comes and goes.

**Settled after it**: a report ends only on evidence that its cause is gone,
and one cause alerts once for as long as it stands.

- What a pass does not find is no evidence. A report that closed for it rang
  again after each restart, each launch being in off, and each time the mode
  went off or the one task on it was set to work.
- A read whose failure was let go because nothing needed it shows no cause gone:
  GitHub has to have answered.
- A task at work is taken off the report but remembered on it. Left on it, the
  report would hold back what its member asks meanwhile. Forgotten, the same
  cause would ring again at the end of its turn.
- 「閉じる」 could keep neither of its meanings here. As if never raised, the
  report is raised again by the next pass. Closed for good, its tasks stand
  still without a word. So the button is another one, 「知らせを止める」, and it
  is the report that goes quiet, not the task.
- A report the person knows of outranks nothing: an escalation held back for
  it would wait, unseen, on something they put aside.

## An answer is given to what stands now, and is never thrown away

Decided 2026-12-22. Changes "Everything that asks the person is one
escalation", where an `approval` kept a premise.

「すすめてよい」 on an `approval` was checked against what stood when the
question was asked: the task's `premiseRev` and the head of its pull
request. When either had moved, or the head could not be read, nothing was
recorded and the leader was told 「前提が変わっていた」, to ask again.

- **What it was for**: an approval should not cover commits the person had
  not seen.
- **What it did**: it threw away answers for harmless things — the leader
  rewording the title or the scope, a pull request linked by the sync, a
  branch updated from its base, GitHub not answering — and made every
  approval wait for GitHub before it was recorded. A raise was refused
  while the head was unread, for the check alone.
- **What it did not do**: hold later. The gate on entering a state reads
  only that the step was approved (`Task.approvals`); it never compared the
  head or `premiseRev`, so a commit pushed a second after the answer was
  always covered by it. What the member pushes after asking is covered by
  another rule: its running withdraws its question.

So the answer is recorded as it arrives, on what stands then.

What this leaves uncovered is one case: someone other than the task's member
(the person, a teammate, a bot) pushes to the pull request between the
question and the answer. Nothing says so on the question.

## An approval says that its pull request was updated after it was asked

Decided 2026-12-22. Closes the case "An answer is given to what stands now,
and is never thrown away" left unsaid: somebody other than the task's member
pushing between the question and the answer.

- **A line, not a check** (`docs/orchestrator.md`, "The person's answer, and the
  leader's"): the person reads it and decides.
- **No number of commits.** A count needs one more field of GitHub, and a
  rebase makes it wrong. That the head is another is always true.
- **From the first showing, not from the raise.** What the member pushes in
  the turn it asked in is part of what it asks about.
- **The member's worktree's `HEAD` counts as the pull request's.** The head
  last read when the question is shown can be older than the member's last
  push, which would then be told as somebody else's a moment later, in the
  commonest case of all: push, then ask. Git reads that `HEAD` at every
  turn's end already.
- **The question waits for nothing.** It is what the task stands still for, and
  the line is an extra: neither GitHub nor git, on a machine that may be slow or
  gone, holds it back.
- **An approval keeps no head.** The gate compares none, so nothing would
  read it.

## The done sweep removes only what was made for the orchestrator's work

Decided 2026-12-22. The sweep removed the worktree of every done Workspace on
the orchestrator's side, with what was in it. Being on that side says who
manages the Workspace, not whose folder it is: `workspace open` on a worktree
the person made, or an Issue assigned on a branch they already had checked
out, put their files under it.

- **The fact is who made the worktree**, not who opened it, not whose agents
  are in it. A worktree found is never one that was made.
- **It is written on the worktree**, in the reason of the lock DevHub puts on
  each one it makes. Git keeps it exactly as long as the worktree, wherever it
  is and whatever closes or opens on it; a list in DevHub's state would be a
  second record that can be lost or outlive it.
- **And an agent of a task ran there**: a worktree made with no task was asked
  for as a place, not as somebody's work.
- **Not known is kept.** Every worktree made before this is one, so are those
  git could not lock. A folder kept costs disk; one removed cannot be had back.
- **Kept is said**, in a notice with the folder: with the row gone, nothing on
  screen says that it is there.

## A figure shows what words do not, and none is better than a filler

Decided 2026-12-22. The rule asked for at least one visual and named Mermaid
first; the way out was for a question no picture of any kind could help. The
cheapest body that passed was a list with boxes round it: the master looked at
it and understood nothing the words had not said.

- **What is asked for is what the figure does**, with a test its writer can
  apply (take it away: is anything lost? could its boxes be a list?), and a form
  chosen by the question.
- **Mermaid is drawn and does not count.** It places the boxes and arrows
  itself, so it is the one form that is filled in without deciding what to
  show. Its sequence diagrams and Gantt charts can be real figures; telling
  its kinds apart would be a rule by case, and what they show is drawn better
  on a time axis of one's own. An SVG can be a list in boxes too. Code cannot
  tell, and does not try: that is a judgement about meaning.
- **Nothing else was added to what counts.** A table and a quoted output serve
  some questions better than any figure. Counting them would let any table or
  any block of code pass, so the rule would hold nothing. They are words, and
  the raiser says that words are enough.
- **So none is a choice, not a confession.** While the way out read as nearly
  forbidden, the rule itself asked for the filler. The master reads 「図なし
  (出した側が、文や表で足りると判断)」 and can judge that choice.
- **The refusal says all of it, the texts before it little.** An Agent adds
  the filler when it is refused, so that is where it is taught.

Tried with fresh Agents that had only the texts and a case, one run each. The
refusal tried is the one that stands. The skill tried was longer: it had every
form and the example too.

- **The refusal made the filler.** A body that words answer whole (may this
  version be published?), refused by the text from before, came back with a
  Mermaid chart that said the body over again, which counted. Refused by this
  text, it came back unchanged, with the raiser's word that words are enough.
- **Where the case had a figure in it, the skill's words made no difference to
  a strong model**: under both texts it drew a race as lanes on one time axis.
  So what is read in advance was cut down to the rule.
- **They may to a weaker one.** Under the texts from before it wrote the race as
  a Mermaid sequence of the same steps as its list, the overlap not to be seen;
  under the longer ones, as lanes on a time axis with the overlap shaded. The
  words and the rule on Mermaid changed together, so which of them did it is
  not known; the skill keeps the words on the time axis.
- One placed its attachments by their whole path, which is refused: the texts
  now say by file name alone.

## One answer to what a task waits on

2026-12-23. Why nothing happens on a task was told by five types: why it is
待機, which step it stands at, why its cards are not read, what several tasks
stand on together, and a try or a mute beside them. The rate limit was in three
of them, the network in two, GitHub's answer in three, each with its own words,
and rules turned one into another. The rules themselves (its state, what acts
next, whether anything may be told, what the pass does) each took a list of
facts of its own, copied off the task in a different place.

**Settled:**

- **One type** (`Wait`), with one table of what is known of a step: its bound,
  its words, what the person can do, the causes it may stand behind. A task's
  state, a report's marks and a shared cause are all of it.
- **One object** (`TaskMoment`) that every rule takes, and that holds the task
  itself and what is of it, not copies of the fields a rule needs.
- **The board and the loop rank direct talk differently, and both are meant.**
  The board says what the person sees: a member at work in direct talk is
  処理中, then 直接会話中. The loop asks whether anything may be told: no, in
  either case. So direct talk is `active` to the loop, not an answer beside it.
- **A task whose leader turn no profile can run** says in its state what the
  pass does about it, 進められないことを報告する, where it named another step
  that would not have been taken.
- **A report on the task that stands on another task is counted by the pass
  too.** A step that stood its whole bound under one raises no second report:
  the state said so already, and the pass raised one all the same.
- **What is answered over every two facts of a task is kept as a table**
  (`model/taskAnswers.pin.txt`), so a change of an answer is seen as one.

## One condition, and one table of how each is read

2026-12-23. What an escalation, a trouble and a row of the ledger stand for was
three types with an open `kind`, and a trouble had a second name for it beside
(`key`). A kind was raised in one place and read as over in another, a `switch`
in the service of escalations that reached into every other part; the two could
differ, and a kind nobody had listed was read as a row of the ledger that never
was.

**Settled:**

- **One type, one closed list of kinds, one table.** The compiler says when a
  kind has no reading. What reads a kind and what raises it stand in one row, in
  the part that has its source.
- **A kind may be read by nothing** (`once`): that words could not be checked is
  something that happened. It is over when someone handles it, and closing it is
  never refused as "still so".
- **What a pass raises, it raises in one place**, before the task's own rules
  read: what stops a member before what it asks.
- **A stored condition of a kind DevHub reads no more is dropped on reading the
  file**, and what stood for it stays, open, for the person to handle. A file is
  never refused for one.
- **What the loop keeps is a row or a named act, never a field anyone sets.** A
  start that failed was a field of the task and, each pass, a row made from it;
  a wait on a usage limit was a field and an escalation with other marks. Each
  is its row alone. A failed start is not a failed act (`failedActs`): DevHub
  tries those again itself, and a start is the leader's to choose again. What is
  left on the task (words, answers owed, approvals, mutes, the end decided) is
  changed by an operation of the store that says what happened.
- **A usage limit's row is marked by the stop, not by the reset**: the reset may
  be learned later, and would then read as another event. Nobody is told by the
  row: no one settles a reset, so its kind has no first responder.

## One check by the leader, for escalations and troubles

2026-12-23. The leader checked an escalation and a trouble with two records
(`screening` and `screened`; `review` with `passed`), two pairs of verbs
(`escalation screen … answer|release`; `trouble resolve|pass`) and two lists
of who raises (`member | leader | devhub`; `rule | agent | devhub`).

**Settled:**

- **One record, one pair of verdicts, one origin** (`model/screening.ts`). The
  verbs keep the escalation's words, so a trouble's answer carries words for the
  member and a reason to keep: they were one text, and the member got the
  leader's reason. The old verbs are refused with the new ones named.
- **What waits stays two.** A question waits for its release and a trouble does
  not (`docs/orchestrator.md`, "困りごと"). A trouble says that DevHub is wrong, and
  the leader works through DevHub: a report must not depend on the thing it
  reports.
- **Who raised it is said once** (`raisedBy`), for as long as it is kept: it was
  on the draft, then on the screening, then gone.
- **That a ladder ran out is read off the condition** (`ranOut`), not a fourth
  origin. A cleanup held at leftovers climbs the same ladder, but its report is
  raised again rather than its event told again: its rule says so
  (`KindRule.reportAgain`).
- **The agent a report of DevHub's is about is named by its condition**, not
  beside it.

## What a rule reads of a task is read off its objects

2026-12-23. The member's state was worked out of a record of seven facts, which
the count of busy tasks filled with four made up; a task's requests to the
leader were two lists chosen by two filters, each a copy of the one that chose
its event; how a member waits was kept in the task's file.

**Settled:**

- **The member's state takes its Agents and who holds the task**
  (`memberStateOf`), and beside them only what no Agent shows. Whether an Agent
  is at work is a question of its own (`workOf`), so nobody answers it with
  facts made up for the rest.
- **Which of a task's rows can go on now is asked once** (`TaskTelling`): not one
  that cannot be read, that a turn carries, or that a report stands for. Its
  event, and its requests given and spent, are read off those rows.
- **How a member waits is a reading, not the task's**: it holds of a turn, and
  after a restart the turn is judged again. A stored one is not read.
- **`moment` is the task as it stands, `now` the clock.** They were one word.

## What needs the leader's action is one record, named by its kind

2026-12-23. An agent on no task, and the gates due a check, were each a
subject of the invariant, an event, a view of the board and a part of that view
for `status`, and named three ways (`agent_untasked`, `agent.untasked`,
`untasked`), with a switch between them.

**Settled:**

- **The invariant reads the event itself** (`StateEvent`), and the board says
  that one (`NeedsActionWire`), by its row's kind. The event types, which the
  settings name, map to the kinds in one table (`STATE_KINDS`).
- **Only an agent is said to need action by `status`.** A task and an item said
  「needs action: no」 whatever their state: nothing of a task is a subject of
  the invariant any more, its state says what it needs.
- **That an agent could not be put under management is a field of its own**, not
  words in place of a kind.

## Ids travel beside words, and the ledger writes its own rows

2026-12-23. A gate check's gates were read out of its printed lines in one
place and off its first gate in another, a task out of `task N` by hand; the
ledger's rows were written by six modules through the store; and `Standing`
named both the ledger's record and what a conversation stands on.

**Settled:**

- **What an event is about is read off its rows' subjects** (`gatesAsked`,
  `parseSubject`), never off its line. So a gate check about several gates has
  each of them as its own: an act on any but the first was recorded as one on
  another subject. None was refused.
- **How a row changes is the Ledger's to say.** One stays in the store: an Agent
  bound to a task takes its failed start off in the write that binds it.
- **The ledger's record is a `Row`**, and `Standing` is a conversation's. The
  tasks file keeps its key, `standings`.
