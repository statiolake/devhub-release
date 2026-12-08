# The Orchestrator: decision records

Why `docs/orchestrator.md` is as it is, and what it replaced. Append-only, the oldest first:
a record is never edited to match a later change; a later decision is a new
record that names the one it changes. The specification says only what is,
and names no record.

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

Recorded 2026-12-03 (`7f8b6df0`), with the specification's rewrite, as
its appendix; the "Done (phase N)" notes were added as each step landed.
Moved here, unchanged, on 2026-12-05.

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
| `taskStateOf` (`model/taskState.ts`) | keep, one caller | "What the board shows": inputs are `is_working`, `is_waiting`, the escalation |
| `queueBookOf`, `QueueBook`, `runQueue` (`model/queueBook.ts`) | delete | `run_background`'s counters; no queue, no `scheduled`, no turn |
| `admitOf`, `admit` | merge | `run_background`'s limit (a counter); no run-queue turn |
| `readInvariant`'s own facts, `handlingOther`/`orderOther` (`invariant.ts`) | delete | one state function; the loop's facts |
| `#processing`, `processingNow`, `#heldByOff` (`svc`) | delete | `is_working()`, `is_waiting()` |
| `TaskStatus`, `taskStatus`, `statusOf`, `#factStatus`, `TASK_STATUS_WORDS` (`model/tasks.ts`, `svc`) | delete | `TaskWire` carries the state |
| `plan.taskState` "waiting", `requireRunnable`, `waitingProblem` | merge | `is_waiting()`; a start on a waiting task is refused by the same predicate |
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
| `EventDispatcher.#mode` copy; the seven off/pinned tests (`#heldByOff`, `#ladder`, `#watchWaiting`, `#modeOf`, `ForkPool.#pinned`, `admitOf`'s pinned, `#pinnedEvents`) | merge | `is_waiting()` and `run_background`, reading `OrchestratorModeControl` only |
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
| `#sayOfSync` dependency sync notices | keep | a leader turn (`devhub.dependency_sync`), not dispatched in off (its row stays due) |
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
escalation becomes the fact once, converting the file to version 6, and `supersede`,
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
non-GitHub links and labels dropped; a task with an Issue keeps its pull
requests, settled against GitHub by the ordinary pull-request sync (which
detaches, and says, one GitHub relates to the Issue on neither side, or
answers is not there or not readable); a PR-only task's pull requests,
which would need GitHub to be placed, are dropped and it starts with none
(the pending `TasksFile.linkChecks` of an earlier build are dropped the
same way by the loader, `model/taskMigration.ts`) — each change a line of
the log and a line to the main leader (a one-off row of the ledger,
`links_changed`, said in one `devhub.links_changed` turn, `links_migrated`),
told once a leader takes it. Adoption makes no task in the
code (the leader's `task new --issue` from `devhub.untracked_issues`);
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
| `#workflowCardsState` mapping ambiguous/unmatched to `parked`                                                                                                                                        | change                                            | 「ステップ未確定」, not waiting                                                                                                                                                                                                                                                                                              |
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
| `is_waiting()` for a gate, a predecessor or the workflow state | change | `is_gated()`: no nag and no start ask; events, the person's words and answers, screening and notices still go; the event message says it is not the task's turn yet; off unchanged |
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

## A fork's turn is over by its conversation, not by its idleness

Recorded 2026-12-04 (`b3206032`).

A fork was taken to be over once its CLI was idle with nothing queued.
Right after its message is typed the CLI is still idle before it starts,
so a fork closed there had said nothing (「(要約なし)」): a screening was
forked again every second, each closed at once (`b3206032`). Since then
the turn is over only once a turn ended after its last message
(`forkTurnOf`), as "Forked turns" says.

## Everything that asks the person is one escalation

Recorded 2026-12-06, with tasks file version 7.

The board held three things — escalations (an agent's report, in
`TasksFile.escalations`), prompts (a CLI's permission prompt or a
forwarded question) and DevHub's own (a failure, a silent member, no
profile, unread cards), the last two rows of the ledger to the person —
each with its own store, numbering, ending and answer path, and its own
name in the window, `status` and the leader's charter. The owner:

> 「エスカレ・警報・不具合３つの区別いるんだろうか。すべてマスターに追加の判断を仰ぐものという認識。エスカレと呼称して良いと思うし、内部的にも扱いを区別したいことはない気がする（まあdevhubの不具合は見直さない、くらいか）」

So there is one: an escalation, in one store, under one number space, one
lifecycle, one answer path (every answer to a leader turn — the task's
`escalation_answer`, else the main leader). A kind differs from another by
two things only (`KIND_CARDS`): whether the hour withdraws it (all but
`devhub_bug`), and its special button (「完了」 closes the task,
「すすめてよい」 records `Task.approvals`, 「リトライ」 has DevHub run again
what failed). DevHub's own is the new kind `observed`, or a `devhub_bug`,
carrying the condition it was raised on.

**Drafts, and no escalation while the member runs.** An agent that raised
and went on working had the person judge what it was about to change; and
an escalation stood while the member, woken by news, already acted on
something else. The owner:

> 「回答待ちの間にメンバーがお知らせを受けて動き出したのであればエスカレは取り下げてください。…その上げ直しは一貫して下書きからスタートなので、つまり、メンバーが動いているときにエスカレが上がっているという状況を不整合として排除します。」

> 「毎回ゼロから書かせるのはトークンの無駄」

So an agent's raise is the task's draft, amended by `escalation edit`,
shown only once its raiser has stopped and the member is neither running
nor about to (a run of DevHub's on its way, words due this pass); a shown
one whose member runs is withdrawn, level, read off the member running,
never at a delivery; its raiser told to `escalation reraise N` with only
what changed, durably (a member by its task's instruction); a re-raise is
a draft again. DevHub's own raises are shown at once: on the task when its
slot is free and its member not busy, else about no task, its condition
naming the task — never added to another escalation (the addenda of the
first cut are gone: a permission answered on a leader's proceed passed as
the prompt's, and a 「リトライ」 on one ran another's condition). The hour and the running member are the only
automatic removals: the withdrawals on a workflow move, a prompt gone or a
condition read false are gone.

| Mechanism (where) | Fate | In this spec |
| --- | --- | --- |
| prompts and DevHub's own as rows of the ledger to the person (`Standing.board`, `answered`, `note`; `numberedRows`, `toBoard`, `onBoard`, `turnedOnBoard`, `BoardRow`) | merge | escalations with a `condition`; `observed` / `devhub_bug` |
| the past ones (`PastAlarm`, `pastAlarms`, `PAST_ALARMS_KEPT`, `atTheHour`, the chain: `raisedAs`, `chainNote`) | merge | withdrawn escalations, the last `CLOSED_KEPT` (50) closed ones kept; no chain |
| `KindRule.premise` / `retry` | change | `KIND_CARDS`: `hour`, `special` |
| `permission`, `member_question` kinds (`escalation list --kind`) | rename | `observed` (refused by the old name, pointing to it) |
| `--replaces N`; the `devhub_bug` override; `task done` withdrawing what is pending | delete | one draft per task, amended; one shown per task, its raise waiting |
| `Escalation.workflowState`, withdrawal on a workflow move, a prompt gone, a condition read false, a task closed | delete | the hour, and the running member |
| the board wire's `devhub`, `devhubPast`; `EscalationWire.source`; `status` `counts.alarms` | rename | `untasked`; `kind` / `subject`; `counts.untasked` |
| `EscalationWire.addenda`, `withdrawn.stale` (and the store's `addenda`, `withAddenda`, the carried re-raise of a member-moved escalation) | delete | DevHub's raise about no task beside the task's slot; a `devhub_bug` goes off the task in place, its number kept |
| answering a CLI's prompt from the board directly (the service's `answerRequest` port; pictures refused on such an answer) | change | the answer goes to the leader, which passes it on (`agent answer`, only the person's own answer to the escalation raised for that request); the port is gone |
| a terminal-held task: questions refused at the door, an open one withdrawn (端末エージェント), answers refused | change | escalations as on any task; the person's answer goes to a leader turn (the loop gives only that to a terminal-held task) |
| the person's draft answer keeping a question against an instruction; an answer to a withdrawn escalation taken as "unchanged" | change | a running member withdraws it regardless; the answer is refused, saying it was withdrawn and not sent |

**Migration on load** (once, version 6 → 7, the old file copied aside as
`orchestrator-tasks.json.v6.migrated`): each row on the board becomes an
escalation under its number, its condition kept (unread cards' marks as
the one `cards`); each past one a withdrawn escalation; a notice the
person answered goes back to the leader; of one task's pending
escalations an agent's keeps the slot (else the lowest-numbered), DevHub's
others go on about no task (their condition naming the task) and a second
agent's is withdrawn, each said; a row that does not make an escalation is
left out, said, never losing the file.

## Every escalation is on a task

The cut above kept the escalations about no task — DevHub's own, an agent
on no task asking, DevHub's raise past a taken slot — in a list over the
plan (`untasked` on the wire, `counts.untasked`). The owner:

> 「devhubの不具合報告のうち自分自身を指定されなかったものは例外的に追跡用のタスクという建前で一つタスクを自動生成してその上にエスカレを置くっていう話だったはず。タスクのないエスカレなんてないです。」

So the rule the leader's `escalation new` without `--task` already
followed holds for every raiser: an escalation that names no task is on a
tracking task made for it (docs/orchestrator.md, "Tracking tasks"), one
per escalation — a task shows one escalation, so the tracking task lives
exactly as long as its escalation and closes when it closes. An
escalation on no task is a DevHub bug, thrown where it is made or stored.
An escalation on a task that closes or is dropped is withdrawn with it.

| Mechanism (where) | Fate | In this spec |
| --- | --- | --- |
| the board wire's `untasked`, `status` `counts.untasked`; the screen's section of escalations about no task; the CLI's `(no task)` in `escalation list` and `task: none` in `escalation show` | delete | the tracking task, on the graph and the board like any task |
| an escalation with no `taskId` (`Escalation.taskId?`, `AnsweredOther.taskId?`) | delete | `taskId` required; `requireEscalationTask` throws |
| a `devhub_bug` taken off its task in place (`detach`) | change | moved onto a tracking task (`toTracking`) |
| an escalation left open on a task closed or dropped | change | withdrawn with the task (「タスクが閉じたので取り下げ」) |

**Migration on load** (once, version 7 → 8, the old file copied aside as
`orchestrator-tasks.json.v7.migrated`): an open escalation about no task
gets a tracking task; a closed one is dropped; an open one on a task not
open is withdrawn; each said.

## `task done`: the leader's contact, and a step that is not confirmed

The leader could not declare a task done once it had an agent: `task done`
went through the escalation's contact check, which asked for `--agent`,
which `task done` did not take and its help did not show. The done
escalation's contact is now `--agent` when given (`task done` takes it),
else the caller when it is one of the task's agents, else the task's
member (the agent `%T` names): the leader is never asked. Tests hold the
help and the parser together: every option a help line shows is taken,
and every command whose refusal asks for `--agent` takes and shows it.

The owner asked, beside `done_allowed`, for a choice of whether `task
done` there asks the master, the default staying as it was:
`done_confirm = false` on a `done_allowed` state closes the task at once
on `task done`, doing what 「完了」 does (the decision log, the main
leader told, the cleanup), with no `done` escalation.

| Mechanism (where) | Fate | In this spec |
| --- | --- | --- |
| the contact check asking `task done` for `--agent` | change | `task done [--agent A]`; left out: the caller, else the task's member |
| `done_allowed = true` as the only per-state word on completion | change | `done_confirm = false` beside it: closed at once, unconfirmed |

## How a task is done in a state: one key, `done`

`work = "complete"` was the one state DevHub closed by itself, and it
carried a condition no state could say: every card closed. The owner asked
why it was special when a state the person defines, with its own
conditions, could say where the work ends. Removing it outright would have
lost the close by rule (no agent's turn; a task whose Issue the person
closed is closed with nobody running), so the rule stays and the special
case goes: how a task is done is said once per state, `done = "confirm"`
(`task done` asks the master), `"self"` (`task done` closes it at once)
or `"auto"` (DevHub closes it as soon as it is in the state), and when is
said by the state's own `when`, with the new fact `cards.all_closed` for
what `complete` used to hard-code. `done_allowed` and `done_confirm` were
two keys for that one fact (`done_confirm` meant nothing without
`done_allowed`). The old keys are refused on load, each saying what to
write.

| Mechanism (where) | Fate | In this spec |
| --- | --- | --- |
| `work = "complete"`, and the evaluator's built-in "every card closed" | change | `done = "auto"` on a state; when is its `when`, with the fact `cards.all_closed` |
| `done_allowed = true`, `done_confirm = false` | merge | `done = "confirm"`, `done = "self"` |

## Guarded moves are put back whenever they are seen

The owner believed a move into a state that needs approval was undone.
What existed was narrower: such a state did not match without its
`proceed`, and only a member's turn end (the turn-end check) put the card
back — to where the turn began. A move outside a member's turn (a fork, the
leader, a script's `gh`, the person in GitHub's UI) gave the leader
`workflow_unmatched` and nothing was written; a leave was never guarded at
all ("the gate is on entering, never on leaving"). Now every reading of
GitHub judges the task against the state it was last read in legitimately
(`Task.placed`, kept across a restart), a state can guard its leaving with
`exit_approval`, and a breach is put back once per move, said to the
member, the leader and the person. The person's own move is no approval:
DevHub cannot tell it from an agent's `gh` on the same token, so the safe
reading puts both back and the person approves in DevHub.

| Mechanism (where) | Fate | In this spec |
| --- | --- | --- |
| the turn-end check putting an unmatched card back | keep | "Reading and entering"; a guard's put-back runs at every reading besides |
| `workflow_unmatched` for a move into a gated state outside a turn | change | "Guarded moves": put back, the leader told by `devhub.workflow_guard` |
| "the gate is on entering, never on leaving" | change | `exit_approval = "<step>"` |

## Off pauses acting, never reading

Off used to suspend GitHub: no search, only the open tasks' linked items
every 20 minutes (`OFF_LINKED_INTERVAL_MS`), and the full reading back only
while a task was pinned (`githubPaused`). So while off the board, the
tasks' states and their workflow steps went stale, and the turn-on acted on
old facts until the first pass came in. The owner asked that off keep
fetching (statiolake/project-items#176): off is about what DevHub does,
not what it knows. Now GitHub is read on its cadence while an orchestrator
runs, whatever the mode, and the mode is one gate on acting
(`#modeHolds`, read by `is_waiting()`): what a reading would have DevHub do
while off — a notice, news, an escalation, a member started or nudged, a
write to GitHub — is held as the condition it is, level, for the turn-on.
A guarded move put back is a write, so it waits too; so do the blocked-by
sync's writes. A pinned task goes as in full, writes included.

| Mechanism (where) | Fate | In this spec |
| --- | --- | --- |
| `suspended` GitHub polling, `tickOff`, `OFF_LINKED_INTERVAL_MS` | drop | "Modes": GitHub read as in full |
| `githubPaused`, the `paused` port | drop | "Pinned tasks": cards current in every mode |
| a guard's put-back while off | change | "Guarded moves": not while off, acted on at the turn-on |
| the blocked-by sync's writes while off | change | "Dependencies and GitHub's blocked-by": held but a pinned task's |

## Guarded moves are said, never put back

DevHub wrote GitHub back in two places: the turn-end check put an
unmatched card back to the lane and assignees of the turn's start, and a
guarded move was put back to the state last read legitimately
(`Task.placed`), once per move. The owner judged forcing the card back
too much (statiolake/project-items#177): DevHub should only press whoever
must fix it. Now neither writes. Detection stays, and so does what an
unapproved move means — it is not in the step: no proceed consumed, not
entered, not closed by `done = "auto"`, not dropped. The member is told
(`workflow_check`: move it back to the recorded state, or ask with
`proceed`), the main leader (`devhub.workflow_guard`, and
`workflow_unmatched` with its retry and `devhub_bug` where the reading is
no state) and the person (the `workflow_guarded` error notice, once per
move). An open escalation of the task still keeps the member untold
(#175); it is told once none is open, if the move still stands. A move
standing when 「すすめてよい」 is given is let through then.

| Mechanism (where) | Fate | In this spec |
| --- | --- | --- |
| the turn-end check putting an unmatched card back (`restore`) | drop | "Reading and entering": the member told, nothing written |
| a guard's put-back (`#putBack`, its "never fought" bookkeeping) | drop | "Guarded moves": said once per move |
| `WorkflowPlacementChange`'s `restore`, the unassigning in `changeWorkflowPlacement` | drop | `entry` is DevHub's only placement write |
| `Task.placed` | keep | "Guarded moves": what a move is judged against, and where the member is told to move it back to |
| the `workflow_guarded` notice's "not put back" summaries | drop | one summary: an unapproved move was seen |
