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

| Mechanism (where)                                                                                                                                                                      | Fate             | In this spec                                                                                                                                                                                                                                                                                                                                                                    |
| -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `#sweep` (`svc`)                                                                                                                                                                       | merge            | the loop: one pass over the plan order, mode-aware                                                                                                                                                                                                                                                                                                                              |
| `#observe`'s ~20 watchers (`svc` 5951-5998)                                                                                                                                            | merge            | each becomes a field writer (events, escalation, instruction) or a leader turn; only the loop delivers to members                                                                                                                                                                                                                                                               |
| `taskStateOf` (`model/taskState.ts`)                                                                                                                                                   | keep, one caller | "What the board shows": inputs are `is_working`, `is_waiting`, the escalation                                                                                                                                                                                                                                                                                                   |
| `queueBookOf`, `QueueBook`, `runQueue` (`model/queueBook.ts`)                                                                                                                          | delete           | `run_background`'s counters; no queue, no `scheduled`, no turn                                                                                                                                                                                                                                                                                                                  |
| `admitOf`, `admit`                                                                                                                                                                     | merge            | `run_background`'s limit (a counter); no run-queue turn                                                                                                                                                                                                                                                                                                                         |
| `readInvariant`'s own facts, `handlingOther`/`orderOther` (`invariant.ts`)                                                                                                             | delete           | one state function; the loop's facts                                                                                                                                                                                                                                                                                                                                            |
| `#processing`, `processingNow`, `#heldByOff` (`svc`)                                                                                                                                   | delete           | `is_working()`, `is_waiting()`                                                                                                                                                                                                                                                                                                                                                  |
| `TaskStatus`, `taskStatus`, `statusOf`, `#factStatus`, `TASK_STATUS_WORDS` (`model/tasks.ts`, `svc`)                                                                                   | delete           | `TaskWire` carries the state                                                                                                                                                                                                                                                                                                                                                    |
| `plan.taskState` "waiting", `requireRunnable`, `waitingProblem`                                                                                                                        | merge            | `is_waiting()`; a start on a waiting task is refused by the same predicate                                                                                                                                                                                                                                                                                                      |
| `Task.queuedStart`, `queueStart`, `#startQueued`, `ports.startQueued`, `TellService.runQueued`, `task unqueue`                                                                         | delete           | the leader's command runs through `run_background` at once; accepted-not-started is `is_working()`; `task unqueue` refused by name                                                                                                                                                                                                                                              |
| `#reserved`/`ADMIT_GRACE_MS`, `#starting`, `#starts`/`beginStart`, `#madeIn`                                                                                                           | merge            | `run_background`'s accepted runs; `beginStart` only as the bind-first hint for a new agent's id                                                                                                                                                                                                                                                                                 |
| `startFailure`, `#startFailures`                                                                                                                                                       | merge            | a count on the task's last start; twice in a row raises `start_failed`                                                                                                                                                                                                                                                                                                          |
| `#queueHandling`, `#validHandlingStart`, `#deliverQueuedHandling`, `lastNeedsHandling`, `#handlingFingerprint`                                                                         | merge            | `nag(task)` and `task.nag` (fingerprint without `rev` bookkeeping)                                                                                                                                                                                                                                                                                                              |
| `InvariantWatch.ladder`, `#ladder`, `#climb`, `LadderStep`, `#forkFingerprint`'s retry                                                                                                 | delete           | the loop asks again; the second nag raises `stalled`                                                                                                                                                                                                                                                                                                                            |
| `#leaderHandles`, `#leaderStarts`, `workflowNeedsLeader`                                                                                                                               | delete           | the loop's branches decide who acts                                                                                                                                                                                                                                                                                                                                             |
| `task.needs_handling` and its reasons (`not_blocked`, `ci_failing`, `unresolved_comments`, `links_closed`, `gate_overdue`, `blocked_no_gate`, `cards_closed`, `pr_under_closed_issue`) | merge            | `not_blocked` → the nag; `ci_failing`, `unresolved_comments`, `pr_under_closed_issue` → events; `links_closed`, `cards_closed` → the completion evaluator; `gate_overdue` → rule kind; `blocked_no_gate` → `wait_unrecorded`                                                                                                                                                    |
| `Breach.inFlight`                                                                                                                                                                      | merge            | no event is recorded while CI runs on the head                                                                                                                                                                                                                                                                                                                                  |
| `ForkPool.holds`                                                                                                                                                                       | merge            | `is_working()`                                                                                                                                                                                                                                                                                                                                                                  |
| `FORK_CAP`, `SAVING_FORK_CAP`, `#forkCap`                                                                                                                                              | keep             | `run_background`'s leader-turn limit                                                                                                                                                                                                                                                                                                                                            |
| `max_running`                                                                                                                                                                          | keep             | `run_background`'s member limit                                                                                                                                                                                                                                                                                                                                                 |
| `EventDispatcher.#mode` copy; the seven off/pinned tests (`#heldByOff`, `#ladder`, `#watchWaiting`, `#modeOf`, `ForkPool.#pinned`, `admitOf`'s pinned, `#pinnedEvents`)                | merge            | `is_waiting()` and `run_background`, reading `OrchestratorModeControl` only                                                                                                                                                                                                                                                                                                     |
| `#deliver` / `ports.deliver` call sites (audit 1 §13, rows 1-23)                                                                                                                       | merge            | the loop's `send`/`deliver` for members; `run_background` for leader turns; direct mode holds, never drops                                                                                                                                                                                                                                                                      |
| `screen()`'s `ports.deliver` of a verdict                                                                                                                                              | merge            | the leader's answer becomes `escalation_answer`, delivered by the loop                                                                                                                                                                                                                                                                                                          |
| `#checkWorkflowTurn` correction                                                                                                                                                        | merge            | the `workflow_check` event                                                                                                                                                                                                                                                                                                                                                      |
| `#watchWaiting`, `waitWatch.ts`, `illegal_wait_background` / `illegal_wait_foreground`                                                                                                 | change           | judges only a turn in progress a whole interval, never an idle member nor a turn waiting on the person, escalated or not; on BACKGROUND/FOREGROUND interrupts the member, stops its running call and background tasks, then sends `illegal_wait` (raise an escalation instead); one outstanding per member; `Task.waitVerdict` shown on the task ("Waiting on background work") |
| `backgroundWait.ts`, `#watchBackground`                                                                                                                                                | keep             | leaders only ("Waiting on background work")                                                                                                                                                                                                                                                                                                                                     |
| `agentWorks` counting `background`                                                                                                                                                     | change           | background tasks alone are not `is_working()`                                                                                                                                                                                                                                                                                                                                   |
| `pickTaskAgent` vs `#handlingMember`                                                                                                                                                   | merge            | one picker ("The task's member")                                                                                                                                                                                                                                                                                                                                                |
| "member not idle → the leader starts another" (`#leaderStarts`)                                                                                                                        | delete           | a member in error is still the member                                                                                                                                                                                                                                                                                                                                           |
| `#watchRechecks`, `RECHECK_MS`, `Escalation.recheck`, `escalation recheck`, `RECHECK_EVENT`                                                                                            | delete           | "The hour": withdraw and re-pass                                                                                                                                                                                                                                                                                                                                                |
| `#chaseScreening`, `SCREENING_TRIES`                                                                                                                                                   | merge            | the loop screens an unscreened escalation on every pass where nothing runs for the task                                                                                                                                                                                                                                                                                         |
| `#forwardQuestion`, `#answerQuestion`, `QUESTION_TRIES`                                                                                                                                | merge            | `member_question` kind (coexists); the question a `question` notice on its task, given by the loop                                                                                                                                                                                                                                                                              |
| `#answerPermission`, permission rules                                                                                                                                                  | keep             | `permission` kind (coexists)                                                                                                                                                                                                                                                                                                                                                    |
| `#sayOfSync` dependency sync notices                                                                                                                                                   | keep             | a leader turn (`devhub.dependency_sync`), not dispatched in off (its row stays due)                                                                                                                                                                                                                                                                                             |
| `#resetToPrimaryEntry`                                                                                                                                                                 | change           | runs at the first full reading after the mode turns on, not in off                                                                                                                                                                                                                                                                                                              |
| retired-type comments (`task.idle`, `task.obsolete` in `events.ts`, `mode.ts`, `svc`)                                                                                                  | delete           | —                                                                                                                                                                                                                                                                                                                                                                               |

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
no escalation, 直接会話中 on the board, the loop idle for the task while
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

| Mechanism (where)                                                                                                                                   | Fate              | In this spec                                                                                                                                                                                                                               |
| --------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `Escalation.review`, `.secret`, `.byDevhub`, `rule` prefixes, `REQUEST_PREFIX`, "byDevhub with no rule" (deadline)                                  | merge             | `origin`; a member's report has no kind; the screener sets `class` at release; DevHub's own `kind`s                                                                                                                                        |
| `isBugRule`/`isBugRuleOf`, `isDirectModeRule`/`isDirectRule`, `isPermissionRule`, `isQuestionRule`                                                  | merge             | one `kind` comparison                                                                                                                                                                                                                      |
| `escalationDependencies`, `autoAfter`, `after`, `activatedAt`, `waiting` state                                                                      | delete            | one ordinary escalation per task; rule kinds raised when the place is free                                                                                                                                                                 |
| `supersedes` (direct mode, DevHub bug)                                                                                                              | delete            | `devhub_*` coexist; `direct_talk` is a leader rule kind                                                                                                                                                                                    |
| footprint, `--scope`, `--about`, cross-task overlap, `escalationRules.test.ts` property test                                                        | delete            | —                                                                                                                                                                                                                                          |
| `EscalationAction` (`deadline`, `after`, `done`), `applyAction`, `--action`                                                                         | delete            | `deadline_passed` is the leader's; it moves the deadline itself                                                                                                                                                                            |
| premise, `premiseRev`                                                                                                                               | keep              | approvals only: `premiseRev` and the PR head DevHub reads at release                                                                                                                                                                       |
| `--branch NAME@SHA`                                                                                                                                 | delete            | DevHub records the head                                                                                                                                                                                                                    |
| `releaseGates`, `refuseGatesOnAsked`, `gatesReleased`, `holdsGatesOff`                                                                              | delete            | an escalation touches no gate                                                                                                                                                                                                              |
| screening by a leader fork, `returnEscalation`, revise, `releaseScreened`, `escalation return` / `release`                                          | change            | the screener role (`role=screener`, `[orchestrator.purposes] screener`, its own charter, no transcript access) and `escalation screen ID <verdict>`; release checks per class                                                              |
| `withdrawn.returned`                                                                                                                                | delete            | —                                                                                                                                                                                                                                          |
| `briefProblems` at raise (required sections, `(a)`/`(b)` matching, number refs), `hasEvidence` as a warning (`briefWarnings`), `escalationBrief.ts` | change            | nothing checked at raise but an empty body; the checks move to release, per class (evidence for an approval, attachments counted)                                                                                                          |
| `handlerAnswerRefusal`                                                                                                                              | merge             | "What only the person answers": anything released to the board                                                                                                                                                                             |
| `answer()` per-kind branches (`svc` 4341-5100), `#answerNow`, `answerFor`, `#copyAnswer`                                                            | merge             | validate, record `escalation_answer`, close; the loop delivers; the copy to the main leader stays                                                                                                                                          |
| member-side `--kind`, `--step`, `--option`, `--recommend*`, `--reversible`/`--irreversible` on `escalation new`                                     | delete            | the screener names class, step, options and recommendation at release                                                                                                                                                                      |
| `REVIEW_OPTIONS` 完了 / 直してほしい, `withDefaultOption` 完了, `acceptsReview`, `lastReview`, `approvedByButton`                                   | merge             | `approval` kind: 承認 / 直してほしい; `approvals[step]`                                                                                                                                                                                    |
| typed 完了 refusal in workflow tasks                                                                                                                | delete            | approval is a button on an approval escalation, in every task                                                                                                                                                                              |
| rule escalations `unmanage`, `task-needs-handling`, `purposes-exhausted`, deadline                                                                  | merge             | `unmanaged`, `stalled`/`start_failed`, `no_profile`, `deadline_passed`                                                                                                                                                                     |
| direct-mode escalation, `DIRECT_PERSON_ONLY`                                                                                                        | merge             | `direct_talk`, the leader's                                                                                                                                                                                                                |
| `devhub-bug` rules, `#retryRule`                                                                                                                    | keep              | `devhub_bug` kind, リトライ                                                                                                                                                                                                                |
| tracking task for a request with no `--task` (`tell:3117`)                                                                                          | keep              | its task follows the default workflow without approval                                                                                                                                                                                     |
| `withdrawMoved`, `withdrawnMoved`, `#answeredLate`, v1 no-recommendation branches                                                                   | delete            | —                                                                                                                                                                                                                                          |
| `escalationBrief.ts` header, `svc:3755` comment, `escalations.ts:177`, `:218-221` comments                                                          | delete or rewrite | —                                                                                                                                                                                                                                          |
| `answerInFile` silently un-screening                                                                                                                | delete            | answering a screening escalation is the leader's `escalation answer`                                                                                                                                                                       |
| help text "escalation takes: new, show, list, edit, withdraw." (`command.ts:2814`)                                                                  | rewrite           | "The command line"                                                                                                                                                                                                                         |
| (new) decoys                                                                                                                                        | add               | `model/decoys.ts`: named wrong turns with their answers ("Named wrong turns"): `escalation screen … release --as incomplete`, `task done` with an open card, a wait-for-background verb, `task link <issue>`, `escalation new --to-master` |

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
| `#workflowCardsState` mapping ambiguous/unmatched to `parked`                                                                                                                                        | change                                            | 「ステップ未確定」, not waiting                                                                                                                                                                                                                                                                                                 |
| `enterWorkflow`, turn-end rollback, `#resolveAmbiguousWorkflows` (quick_text)                                                                                                                        | keep                                              | "Reading and entering"                                                                                                                                                                                                                                                                                                          |
| `laneId` plumbing (`githubItems.ts`, `invariant.ts:157`, `cardTree.ts:171`)                                                                                                                          | delete                                            | lanes match by name                                                                                                                                                                                                                                                                                                             |
| `HeldWhy "parked"`, `HELD_WORDS`                                                                                                                                                                     | rename                                            | the workflow's `paused`                                                                                                                                                                                                                                                                                                         |
| `lane-left:` loader (`taskStore.ts`)                                                                                                                                                                 | delete once old files are gone; the refusal stays | —                                                                                                                                                                                                                                                                                                                               |
| "lane set" naming                                                                                                                                                                                    | rename                                            | "cards"                                                                                                                                                                                                                                                                                                                         |
| `task drop` rules; the main leader's close-without-review                                                                                                                                            | change                                            | `task drop` only; no close without the workflow                                                                                                                                                                                                                                                                                 |
| naming rules (`--branch`, `--worktree-name`, `--name`)                                                                                                                                               | keep                                              | "Managed agents"                                                                                                                                                                                                                                                                                                                |
| ephemeral tasks closable only by `task done`                                                                                                                                                         | keep                                              | default workflow without approval; `stalled` brings the leader                                                                                                                                                                                                                                                                  |

### Texts

| Text                                                                                                                                                                      | Fate                                                                    |
| ------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------- |
| charter (`orchestratorCharter.ts`) lines on completion order (67, 137, 158), "止まるのは催促だけ" (102), rule escalations (86, 96), plan review's "blocking レーン" (168) | rewrite to "The charter"                                                |
| `/devhub` skill (`devhubSkill.ts` 502-504, 556): completion order                                                                                                         | rewrite: approval at the workflow's step, then the workflow's own steps |
| `tell` `raised()` "on 完了, task done" (`tell:3254`)                                                                                                                      | delete                                                                  |
| `missing_escalation`, `task_pr_handling`, `workflow_handling` (`injectedTexts.ts`)                                                                                        | merge into the nag's texts and the events' texts                        |
| docs elsewhere linking `#the-tasks-cards-a-tree-and-its-lane-set` (`docs/research/issue-workflow-models.md`)                                                              | now "One controlling Issue"                                             |

### Phase 7: the four kinds, the leader's screening, notices, free work

| Mechanism (where)                                                                                                                                                                                                                | Fate   | In this spec                                                                                                                                                                       |
| -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------ | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------ | ------------------------------------------ |
| `Escalation.class` (`question`, `approval`, `secret`, `devhub_request`), set by the screener                                                                                                                                     | merge  | `Escalation.kind`, chosen by the member: `proceed`, `blocked_by_mechanism`, `devhub_bug`; `done` by `task done`                                                                    |
| the screener (`role=screener`, its fresh session, `[orchestrator.purposes] screener`, its charter, `screenerMessage`)                                                                                                            | change | a leader turn (`esc=N`) screens; no transcript verbs while it does; `purposes.screener` refused on load                                                                            |
| `escalation screen … release --as C`, `--option`, `--recommend-option`, `--reversible`, `--step`, `leader`, `return`, `withdraw`                                                                                                 | change | `escalation screen N send-back                                                                                                                                                     | answer | release`; `release --incomplete` the decoy |
| the `returned` state, `escalation revise`, `returnEscalation`, `reviseEscalation`                                                                                                                                                | merge  | send-back withdraws; `escalation reraise N` raises any withdrawn one again                                                                                                         |
| `escalation answer` (the leader's)                                                                                                                                                                                               | merge  | `escalation screen N answer`                                                                                                                                                       |
| rule kinds held for the leader (`stalled`, `wait_unrecorded`, `gate_overdue`, `deadline_passed`, `workflow_unmatched`, `unmanaged`, `direct_talk`, `start_failed`), `heldForLeader`, `#ruleQueue`, `#ruleSettled`, `leader_rule` | change | notices (`Task.notices`, `model/notices.ts`); the leader's one retry, then `devhub_bug`; `start_member` bounds the start ask                                                       |
| `hourExempt` (approvals and secrets on the board)                                                                                                                                                                                | delete | the hour withdraws every kind                                                                                                                                                      |
| "an escalation exempts only from nagging" and deliveries beside it                                                                                                                                                               | change | a delivery to the member withdraws it; so does a change of workflow state, and a `devhub_bug`                                                                                      |
| `is_waiting()` for a gate, a predecessor or the workflow state                                                                                                                                                                   | change | `is_gated()`: no nag and no start ask; events, the person's words and answers, screening and notices still go; the event message says it is not the task's turn yet; off unchanged |
| `DEFAULT_WORKFLOW`, `readDefaultWorkflow`, `DEFAULT_APPROVAL_STEP`, `Task.tracking`'s no-approval variant                                                                                                                        | delete | no workflow: work is free; `[orchestrator.github] default_workflow` names one to use                                                                                               |
| `approval = "<step>"` read off the premise at every reading                                                                                                                                                                      | change | entering is gated; staying is not; leaving consumes the proceed (`TaskApproval.entered`)                                                                                           |
| `task done` as "evaluate now"                                                                                                                                                                                                    | change | `task done` raises `done` (allowed by `done_allowed`, or with no workflow); 「完了」 closes it; an ephemeral or tracking task closes at once                                       |
| `decoy_done_open_cards`                                                                                                                                                                                                          | change | `done_not_allowed`, `done_follow_up`, `kind_question`                                                                                                                              |
| direct-mode identifiers (`isDirect`, `setDirect`, `#heldByDirect`, …)                                                                                                                                                            | rename | direct talk (`isDirectTalk`, `setDirectTalk`, …)                                                                                                                                   |
| plan review skipped while a task's state or an overdue gate moved; no word of inversions                                                                                                                                         | change | states and overdue gates are changes; the review names the inversions                                                                                                              |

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

| Mechanism (where)                                                                                                                                                      | Fate   | In this spec                                                                                                                                                 |
| ---------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| prompts and DevHub's own as rows of the ledger to the person (`Standing.board`, `answered`, `note`; `numberedRows`, `toBoard`, `onBoard`, `turnedOnBoard`, `BoardRow`) | merge  | escalations with a `condition`; `observed` / `devhub_bug`                                                                                                    |
| the past ones (`PastAlarm`, `pastAlarms`, `PAST_ALARMS_KEPT`, `atTheHour`, the chain: `raisedAs`, `chainNote`)                                                         | merge  | withdrawn escalations, the last `CLOSED_KEPT` (50) closed ones kept; no chain                                                                                |
| `KindRule.premise` / `retry`                                                                                                                                           | change | `KIND_CARDS`: `hour`, `special`                                                                                                                              |
| `permission`, `member_question` kinds (`escalation list --kind`)                                                                                                       | rename | `observed` (refused by the old name, pointing to it)                                                                                                         |
| `--replaces N`; the `devhub_bug` override; `task done` withdrawing what is pending                                                                                     | delete | one draft per task, amended; one shown per task, its raise waiting                                                                                           |
| `Escalation.workflowState`, withdrawal on a workflow move, a prompt gone, a condition read false, a task closed                                                        | delete | the hour, and the running member                                                                                                                             |
| the board wire's `devhub`, `devhubPast`; `EscalationWire.source`; `status` `counts.alarms`                                                                             | rename | `untasked`; `kind` / `subject`; `counts.untasked`                                                                                                            |
| `EscalationWire.addenda`, `withdrawn.stale` (and the store's `addenda`, `withAddenda`, the carried re-raise of a member-moved escalation)                              | delete | DevHub's raise about no task beside the task's slot; a `devhub_bug` goes off the task in place, its number kept                                              |
| answering a CLI's prompt from the board directly (the service's `answerRequest` port; pictures refused on such an answer)                                              | change | the answer goes to the leader, which passes it on (`agent answer`, only the person's own answer to the escalation raised for that request); the port is gone |
| a terminal-held task: questions refused at the door, an open one withdrawn (端末エージェント), answers refused                                                         | change | escalations as on any task; the person's answer goes to a leader turn (the loop gives only that to a terminal-held task)                                     |
| the person's draft answer keeping a question against an instruction; an answer to a withdrawn escalation taken as "unchanged"                                          | change | a running member withdraws it regardless; the answer is refused, saying it was withdrawn and not sent                                                        |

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

| Mechanism (where)                                                                                                                                                                            | Fate   | In this spec                                                |
| -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------ | ----------------------------------------------------------- |
| the board wire's `untasked`, `status` `counts.untasked`; the screen's section of escalations about no task; the CLI's `(no task)` in `escalation list` and `task: none` in `escalation show` | delete | the tracking task, on the graph and the board like any task |
| an escalation with no `taskId` (`Escalation.taskId?`, `AnsweredOther.taskId?`)                                                                                                               | delete | `taskId` required; `requireEscalationTask` throws           |
| a `devhub_bug` taken off its task in place (`detach`)                                                                                                                                        | change | moved onto a tracking task (`toTracking`)                   |
| an escalation left open on a task closed or dropped                                                                                                                                          | change | withdrawn with the task (「タスクが閉じたので取り下げ」)    |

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

| Mechanism (where)                                              | Fate   | In this spec                                                          |
| -------------------------------------------------------------- | ------ | --------------------------------------------------------------------- |
| the contact check asking `task done` for `--agent`             | change | `task done [--agent A]`; left out: the caller, else the task's member |
| `done_allowed = true` as the only per-state word on completion | change | `done_confirm = false` beside it: closed at once, unconfirmed         |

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

| Mechanism (where)                                                     | Fate   | In this spec                                                                     |
| --------------------------------------------------------------------- | ------ | -------------------------------------------------------------------------------- |
| `work = "complete"`, and the evaluator's built-in "every card closed" | change | `done = "auto"` on a state; when is its `when`, with the fact `cards.all_closed` |
| `done_allowed = true`, `done_confirm = false`                         | merge  | `done = "confirm"`, `done = "self"`                                              |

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

| Mechanism (where)                                                 | Fate   | In this spec                                                             |
| ----------------------------------------------------------------- | ------ | ------------------------------------------------------------------------ |
| the turn-end check putting an unmatched card back                 | keep   | "Reading and entering"; a guard's put-back runs at every reading besides |
| `workflow_unmatched` for a move into a gated state outside a turn | change | "Guarded moves": put back, the leader told by `devhub.workflow_guard`    |
| "the gate is on entering, never on leaving"                       | change | `exit_approval = "<step>"`                                               |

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

| Mechanism (where)                                               | Fate   | In this spec                                                     |
| --------------------------------------------------------------- | ------ | ---------------------------------------------------------------- |
| `suspended` GitHub polling, `tickOff`, `OFF_LINKED_INTERVAL_MS` | drop   | "Modes": GitHub read as in full                                  |
| `githubPaused`, the `paused` port                               | drop   | "Pinned tasks": cards current in every mode                      |
| a guard's put-back while off                                    | change | "Guarded moves": not while off, acted on at the turn-on          |
| the blocked-by sync's writes while off                          | change | "Dependencies and GitHub's blocked-by": held but a pinned task's |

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

| Mechanism (where)                                                                   | Fate | In this spec                                                                                    |
| ----------------------------------------------------------------------------------- | ---- | ----------------------------------------------------------------------------------------------- |
| the turn-end check putting an unmatched card back (`restore`)                       | drop | "Reading and entering": the member told, nothing written                                        |
| a guard's put-back (`#putBack`, its "never fought" bookkeeping)                     | drop | "Guarded moves": said once per move                                                             |
| `WorkflowPlacementChange`'s `restore`, the unassigning in `changeWorkflowPlacement` | drop | `entry` is DevHub's only placement write                                                        |
| `Task.placed`                                                                       | keep | "Guarded moves": what a move is judged against, and where the member is told to move it back to |
| the `workflow_guarded` notice's "not put back" summaries                            | drop | one summary: an unapproved move was seen                                                        |

## A task's pull request's details are read through

Tasks showed 「ステップ未確定 (not read yet)」 for good with every card read
(statiolake/project-items#171). The workflow's `pull.*` facts come from a
pull request's details, and the passes read those for open pull requests
only and let the rest go after each pass: a task's merged or closed pull
request had none, and nothing treated that as a miss, so nothing read it
and nothing failed loudly. The owner's ruling: what DevHub keeps of GitHub
is a cache, and a miss is read right then. Now a task's pull request
without details is due a read on demand like an unread card (`due`), its
details are kept while a task links it whatever its state, and details
older than a reading of the item in another state are a miss, never laid
over it. "Not read" means only that a read is in flight; a failed one is
`github_unread`. Removing the three-valued "not read" state itself (readers
awaiting the read) is a separate design question, not taken here.

| Mechanism (where)                                          | Fate   | In this spec                                                           |
| ---------------------------------------------------------- | ------ | ---------------------------------------------------------------------- |
| `#pulls` pruned to the open pull requests the passes watch | change | "Read on demand, as the loop sweeps": kept while a task links it       |
| `due` counting only unread items                           | change | a task's pull request with no details is due too                       |
| `#pullFacts`' `details.state ?? item.state`                | change | details older than the item in another state are a miss (`#detailsOf`) |
| `readNow` reading details only with workflows configured   | change | a pull request is read with its details, always                        |

Then the rest of the silent cases, so that "not read" is never a resting
state of a fact: every path where a step stayed undecided with no read in
flight was closed, and a step not read is the task's 未読 with its why.

| Mechanism (where)                                                               | Fate   | In this spec                                                                                             |
| ------------------------------------------------------------------------------- | ------ | -------------------------------------------------------------------------------------------------------- |
| `workflowPulls`: details without head branch, author, comments unless workflows | drop   | details are read in one shape by every reader                                                            |
| review threads past the first page leaving `pull.comments` unread for good      | change | not whole is a miss (`threadsAfter`); `readNow` pages through                                            |
| a deleted author leaving `pull.authored_by_me` unread for good                  | change | not the viewer: `false`                                                                                  |
| no pull request leaving `pull.base`, `pull.review`, … unread for good           | change | each `pull.*` fact's absence                                                                             |
| a step not read as `CardsState` `undecided` (driven, a gate taken off on it)    | change | `unknown`, as a card not read: 未読, nothing acts on it                                                  |
| the step line's own words (「まだ読めていない」, `ステップ未確定 (unread)`)     | change | one function (`workflowStepWords`) with the task's `CardsUnread`: reading, failed (GitHub's words), held |

## Events: one first responder, one ladder, one event at a time

Drafted 2026-12-09 (statiolake/project-items#172–#174, after #175), and
built the same month in one change, with no scaffolding (stored data
version 9, migrated from 8). Each point is marked **settled** (the
owner's ruling) or **settled by the coordinator** (proposed in the
draft, built as proposed); what changed on the way in is at the end.

What DevHub observed about a task reached its agents by two mechanisms
with different rules: news for the member (said once per marks, every
item in one delivery, never raised) and notices to the leader (one turn
and one retry, then a `devhub_bug`). A member that ignored its news was
never escalated; a notice was sent twice with the same words; an hour
withdrew most escalations whether their premise held or not; each
cross-cutting hold (direct talk, an open escalation for #175, a start in
flight) was a check of its own, missed in places (#173); and DevHub's
own failures were escalations on tracking tasks.

**Settled** (the owner):

- Each event kind has one first responder — work the member, management
  the leader — and the ladder past it is fixed, member → leader → master.
  「これは単に同じ通知をメンバーじゃなくてリーダーにすればよいわけでもありません」:
  the leader's rung is an audit of why the member ignored a routine
  notification, and the master's is a rule-raised `devhub_bug`, because a
  leader that cannot recover the task almost always means DevHub is wrong.
- Escalations are not told apart for holding (「エスカレを区別しないで」).
- Nothing arrives while the master talks with the member (#173).
- DevHub being wrong is a **bug report**, separate from escalations
  (「bug_reportっていうのをエスカレと分離しましょう。あくまで表示とかは
  今まで通りタスクに重ねる形にして、別のタスクに退避する経路も用意した
  うえで。かつエスカレより気軽に上げてほしい」), drawn glowing red. One the
  system raises by rule is on the task that has the problem and is its
  error state (#174); an agent's that leaves the work able to go on is on
  a separate task (「作業自体は続行できるというケースがあるので、これは
  別タスクにしてほしい」). Never withdrawn in silence (#172). `devhub_bug`
  is no escalation kind any more.
- A separate bug report's task is 回答待ち, not 待機: only the master can
  handle it (the owner's ruling, #174). One fact decides it for both
  kinds (`bugsAwaitMaster`: an open report on the task), read by the
  task's state and the judgment alike.
- The hour stays, for every kind: some gates cannot be checked by the
  system, and as a polling interval it does no harm
  (「1時間で自動取り下げは…エスカレの種類に関係ないしポーリング間隔として
  みれば問題もないです」).
- Stored GitHub facts are a cache read through on a miss (#171), a
  property of every read; there is no re-read step of its own before
  raising a bug — refined later: what reprimands reads fresh, as one
  general rule (below).
- The member handles events one at a time
  (「メンバーは一個ずつイベントを処理してほしいので、別件のCI failing」).
- The earlier ruling stands: an agent's escalation is withdrawn when its
  member starts running (「メンバーが動いているときにエスカレが上がっている
  という状況を不整合として排除します」). It no longer loops (#175): no
  notification goes while an escalation is open, so only the master's
  answer or words set the member running. A bug report is no escalation,
  and a running member never touches it.
- DevHub's own failures are no event and no escalation, but the in-app
  error notice (「devhub自身の失敗ってなんでイベント扱いなの？これは右下に
  出てくるアプリ内エラー通知で良い気がするが。」), with a retry on it
  (「アプリ内エラー通知でも「リトライ」系のボタンは用意しておいて」).

- デスクトップ通知 (the OS notification, on `done` and the like) and
  アプリ内通知 (the bottom-right notices and their history) are two things
  (「デスクトップ通知とアプリ内通知は別ものです」).
- No per-case mechanism for how a member misreads a notification
  (「個別の例をモグラ叩きしようとするんじゃなくて、そういう状況を一手に
  解決する俯瞰的な設計をしろ」): DevHub observes only the condition; the
  leader's audit covers every variation; members change GitHub
  themselves. `task reassign` and refusing waits an assignment could
  express were dropped from the draft.

- The execution model: a task is active while anyone works on it (its
  member, a leader turn about it even with the member idle, the master's
  words being carried) and quiescent while nobody touches it; nothing is
  notified about an active task, and the stretch from the master's answer
  to quiescence is atomic (「何か作業していたら…通知はされるべきではない
  です。そしてエスカレを挙げずに誰も触ってない時間帯になったらそれを
  ルールベースで咎め、次のエスカレが上がる」). No time window holds a
  condition after an answer (「このタイミングで治らなければ１時間後まで
  直るはずはないので待つのは無意味です」).
- Freshness is one asymmetric read rule: a stale cache may allow or stay
  silent; what denies, urges or reprimands reads GitHub again first.
- The master's answers and instructions are not events: control-plane
  chat, delivered at once, interrupting.
- A long turn is the audit's (`#watchWaiting`): interrupted and corrected,
  never escalated; the interrupt failing is a DevHub bug, with no hour.

**Settled by the coordinator** (proposed in the draft):

- The glossary's Notice stays お知らせ: it is the app's bottom-right
  notice (アプリ内通知), which DevHub's own failures now use; 不具合報告
  and デスクトップ通知 are added.
- Every condition is "the ball with its responder"; `review_comments`
  becomes the unresolved threads whose last comment is not the viewer's
  (DevHub reads only each thread's first comment today).
- `deadline_passed` is no event: nobody on the ladder may make it untrue
  (a deadline moves only when a new one is given); it is the board's
  期限超過 flag and the plan review's.
- Where a separate bug report lives: a separate task (recommended, the
  owner's words) or a record with an optional "blocks task T".
- A card moved into a holding or dropping state is a one-off told to the
  leader, which audits it; nothing defers or refuses it.
- A mute (「既知」, `suppress_event`) may name any event and lasts until its
  condition is read false once; `SUPPRESSIBLE_EVENTS` goes.
- `member_silent` folds into the audit (a silent turn is one thing it
  sees; words never taken are DevHub's delivery failing, a bug report).
- The ladder is fixed for every event (`gate_overdue` included: the
  leader may pass, edit or remove a gate); the master rung is a bug
  report titled 「誰も解消できなかった: …」.
- A bug report has no hour (it is no escalation).
- The bug verb: `devhub --tell bug new "…" [--blocking]`, separate by
  default, returning at once; its numbers `bug N`; 「別タスクに移す」 the
  master's, `bug separate N` the raiser's (its own) and the leader's.
- A task shows one escalation; the member's live requests (a permission
  prompt, a forwarded question, a usage limit, a `browser_handover`)
  stand beside it.
- Task-less events (an untracked Issue, an agent on no task, a gate) run
  their own ladders per subject; their master rung is a separate bug
  report. No escalation on a task retreats to a tracking task.

| Mechanism (where)                                                                                                                                                                                                                               | Fate   | In this spec                                                                                                                                |
| ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------ | ------------------------------------------------------------------------------------------------------------------------------------------- |
| news for the member and notices to the leader as two mechanisms (`via: "member"` / `"notice"`)                                                                                                                                                  | change | "Events, notifications and escalation": one table, the first responder per kind                                                             |
| `limit`, `then`, `notice_again` on the kinds                                                                                                                                                                                                    | drop   | the rung on the ledger row; one notification per rung                                                                                       |
| member news never escalating                                                                                                                                                                                                                    | change | the ladder: member → leader (audit) → master                                                                                                |
| the nag and `stalled`                                                                                                                                                                                                                           | change | the event `no_progress`, member first                                                                                                       |
| every pending news item in one delivery                                                                                                                                                                                                         | drop   | "One event at a time": a queue, management before work, then oldest                                                                         |
| `workflow_check`, `devhub.workflow_guard`, the `workflow_guarded` toast, `#guards`                                                                                                                                                              | drop   | one event, `workflow_unmatched`, leader first                                                                                               |
| `#workflowInHand`, `#escalationOpenOn`, `#tellGuard`'s hold, `cleanup_leftovers`' exclusion, `#underway`'s list, `#escalated(turned = false)`, `#raisedOn` as a hold, `loopTells`, the pool's direct-talk `holds`, `eventMutes` for open drafts | drop   | "What stops the clock: one predicate"                                                                                                       |
| `#recordEvents` skipping a task while off (`leftAlone`)                                                                                                                                                                                         | drop   | off stops telling; observing goes on                                                                                                        |
| `#watchRunning`, `withdrawn_moved`                                                                                                                                                                                                              | keep   | "One escalation per task, and running members"                                                                                              |
| `#withdrawRunning`'s move to a tracking task                                                                                                                                                                                                    | drop   | a bug report is no escalation                                                                                                               |
| `standsWhileRunning`                                                                                                                                                                                                                            | drop   | derived (#194 follow-up): what stands for a condition (`standsForCondition`) is ruled by it alone, so a run withdraws only an agent's words |
| `report_withdrawn`, `withdrawn_recheck`                                                                                                                                                                                                         | keep   | the running member (a run the leader did not start), the re-check                                                                           |
| `#promoteDrafts`' `#wordsDue` events half                                                                                                                                                                                                       | drop   | `#memberBusy`, the instruction half of `#wordsDue`, `#answerInFlight` and `#promptUnraised` stay (the request shown first)                  |
| `devhub_bug` as an escalation kind, its 「リトライ」                                                                                                                                                                                            | drop   | "Bug reports": `TasksFile.bugReports`, `devhub --tell bug new`                                                                              |
| `toTracking`, `#raiseDevhub`'s elsewhere branch                                                                                                                                                                                                 | drop   | "Events with no task"                                                                                                                       |
| a tracking task closing under its `devhub_bug` (#172)                                                                                                                                                                                           | drop   | a separate report's task closes only when the report is handled                                                                             |
| the card's `hour` flag                                                                                                                                                                                                                          | drop   | "The hour": every kind                                                                                                                      |
| `#answeredLately`, `#answerInFlight`'s hour cap                                                                                                                                                                                                 | drop   | "Active and quiescent": an answer in flight is active                                                                                       |
| the notification paths reading the last poll (`#recordEvents`, `#noticeConditions`, the nag, `#raiseExhausted`, `#guardWorkflow`)                                                                                                               | change | "Reading GitHub": through `readCards({ fresh: true })` before any reprimand                                                                 |
| `member_silent` (`#observeSilent`) as an escalation                                                                                                                                                                                             | drop   | "Long turns: the audit"                                                                                                                     |
| a failed wait check or interrupt only logged                                                                                                                                                                                                    | change | a bug report on the task                                                                                                                    |
| 「リトライ」 counting a notice afresh for the leader                                                                                                                                                                                            | change | the ladder starts again from the first responder                                                                                            |
| `github_unread`, `no_profile`, a failed step as escalations; `sync_refused` as a notice                                                                                                                                                         | change | "DevHub's own failures": a notice-board entry (`report` / `resolve` by key) with 「再試行」                                                 |
| `suppress_event`, `SUPPRESSIBLE_EVENTS` (`ci_failing`)                                                                                                                                                                                          | change | the same mute as the master's 「既知: 通知しない」; any event, until its condition clears                                                   |
| a notification's "what to do" (the news lines' 「直す」, the nag's ways out, `start_member`'s list of verbs)                                                                                                                                    | drop   | "A notification is a fact": the fact, where and when read                                                                                   |
| `deadline_passed` as a notice                                                                                                                                                                                                                   | drop   | the board's 期限超過 flag and the plan review                                                                                               |
| "not read yet" as a resting state of a fact (#171)                                                                                                                                                                                              | change | "Reading GitHub: a cache, read through"                                                                                                     |

**What changed against the draft on the way in:**

- **`#promptUnraised` stays.** A CLI's prompt not raised yet still holds
  a member's draft back, so the live request is shown first and the
  draft is not withdrawn by the member's answer to it.
- **A mute holds no rows.** The draft's `suppress_event` held the event's
  rows while it waited; built, the task waits on the open escalation like
  any other, and rows are recorded meanwhile, so nothing observed is lost.
  `ciMuted` on the wire is `{by}`: there is no "held" state any more.
- **The audit of a member's event reads every part of the task's rows.**
  A leader rung judged stale on the read part alone dropped every audit of
  an observed event as "no longer so": the relevance check reads all of
  the task's rows.
- **`no_progress` is not judged while the cards are not read.** Its
  fingerprint is unknown then, so its row stands, neither added nor
  dropped, like the observed rows (`TaskObservations.factsNotRead`).
- **A screening or question turn that ends without its verdict** climbs
  to the master as a bug report, like any rung, rather than a second
  leader turn.
- **The direct-talk catch-up** (`direct_talk`) waits behind the event in
  flight, like any other event of the task.
- **A rung whose leader turn failed** is recorded as failed, not told: the
  ladder waits on it until the person's 「再試行」, so DevHub's own failure
  never climbs as if the leader had ignored the event.
- **The re-read before telling adds reads.** Every tell re-reads the
  task's cards first (`#freshBefore`): one more read of a card per tell.
- **An empty tracking task** left by the migration dropping its
  `github_unread` escalation is closed at runtime (`#closeTracking`), not
  by the migration.
- **A guarded move** (a move a workflow guard forbids) is the condition
  `workflow_unmatched`, leader first, read on GitHub, with the state DevHub
  last read correctly; its memory-only record is gone.

## The master's words with no member go to the leader

The master's instruction about a task (the popover's composer) was the
task's `instruction` whatever the task held. With no member it waited on
the task: the main leader had a copy, the leader met the words only as a
line of the `start_member` notification — an event, told when the task
was quiescent, on its rung — and a member bound later was sent them then
(statiolake/project-items#180). The owner: an instruction to a task with
no member goes to the leader. One decision says who receives the master's
words for a task (`OrchestratorService.#wordsRecipient`): its member when
one is bound, else the leader, who owns the task. The composer names that
recipient (`TaskWire.instructTo`), as it is. To the leader the words go at
once as their own message (`person.instructed`, a leader turn of the
task: active until it is over), naming the task (`instruction_leader`);
they are not kept, and a member bound later is not sent them. No leader
running either: DevHub's own failure on the アプリ内通知, with the words.

| Mechanism (where)                                                                  | Fate   | In this spec                                                                             |
| ---------------------------------------------------------------------------------- | ------ | ---------------------------------------------------------------------------------------- |
| the master's words kept on a task with no member, replayed to a member bound later | drop   | "The master's words are not events": to the leader at once                               |
| `start_member`'s line for a waiting instruction of the master's                    | keep   | only words kept for a member (the leader's, or the master's held for a member that went) |
| the composer's fixed 「メンバーに指示」                                            | change | the recipient `#wordsRecipient` decides                                                  |

## Bug reports: the master's words by the task's bar, and 「再試行」

statiolake/project-items#182, 2026-12-10. A bug report had a field of its
own, 「リーダーへの言葉」: the master's words went to a leader turn about the
report's task (`bug_words`, a `task.notice` carrying `bug`), the report
stayed open with the words on their way (`BugReport.answer`, the wire's
`answering`) and closed once that turn was over (`handled: words`).

**Settled** (the owner: 「不具合へのメッセージは不具合を起こした場所に送る
べきで、下のバーだけでよい。なぜならエスカレがあるので、メンバーで解決でき
ないことは基本リーダーまでは上がってくるはず。メンバーのハンドリングの一時
的な不具合で動かなかったものはメンバーにかえるでいいし。あとリトライボタン
がない。」):

- The master's words about a report go where the bug happened, by the
  task's own bar — the ordinary instruction, to whoever receives the
  master's words for that task (`#wordsRecipient`, #180's one decision:
  the member when bound, else the leader); no second routing. A report has no words of its own, and
  the words do not handle it.
- A report can be tried again: 「再試行」.

**Settled by the coordinator:**

- 「再試行」 is the ladder's own re-observation, one path: the report
  closes, its event's rungs are cleared, and the event, read fresh at
  quiescence, is told again from its first responder. It is shown on a
  report raised on an event (`bugRetries`: a `condition`), in place of
  「直した・読み直して」, which did the same on such a report — two buttons
  for one act. 「直した・読み直して」 stays on the reports with nothing DevHub
  can try again: an agent's (its own act failed), and DevHub's own
  (`words_untaken`, `interrupt`, `wait_check`, an anomaly), whose
  observation the pass runs again by itself.
- The stored words are dropped on load as what an older build wrote
  (`readTasksFile`, no version of their own: version 9 is the version
  that wrote them): an open report's words said with their text, the
  report open; a report handled by them leaves the kept handled reports,
  said. The reader refuses a report with words or a handling it does not
  read, rather than read it as open.

| Mechanism (where)                                                                                                 | Fate   | In this spec                         |
| ----------------------------------------------------------------------------------------------------------------- | ------ | ------------------------------------ |
| 「リーダーへの言葉」 and 送る on a report (`OrchestratorBugReports.tsx`), `handleBugReport(…, "words", markdown)` | drop   | the task's bar (`instruct`)          |
| `BugReport.answer`, `handled: words`, `BugReportWire.answering`                                                   | drop   | "Bug reports": dropped on load, said |
| `#sayBugWords`, `bug_words`, `task.notice`'s `bug`, its relevance and turn-end cases                              | drop   | —                                    |
| `reread` on a report raised on an event                                                                           | change | `retry` 「再試行」                   |

## Bug reports: the escalation's format, and closed quietly by a special action

_What 「閉じる」 leaves of a rule-raised report's ladder is reversed by
"「閉じる」 is as if the report had never been raised (#392)" below._

statiolake/project-items#189, 2026-12-10. A bug report was drawn by a
component of its own (`OrchestratorBugReports.tsx`: its body in a `<pre>`,
its facts in red, its buttons in a row of their own), apart from the
escalation drawn beside it. Its buttons were 「再試行」 or 「直した・読み直して」,
「既知: 通知しない」 and 「別タスクに移す」; nothing said "close it and spend
nothing".

**Settled** (the owner: 「エージェントとかのトークンを使わずに閉じれる特殊ア
クションボタンとして扱ってほしい」, 「不具合報告をエスカレと同じフォーマットに
して&特殊アクションで閉じれるようにしてほしい」):

- A bug report is drawn in the escalation's format, by one component for
  both (`ReportCard`, its `kind`), in the popover and on the task's page.
  What marks a bug report is attributes of it: its kind, its label
  「不具合報告」, the danger's edge, its own numbering, the node's red glow.
- Its buttons are **special actions**, as an escalation's special buttons
  are acts by rule — but none goes on to an agent: done in main, no turn,
  nothing injected, no tokens. 「閉じる」 closes a report quietly in one
  click; 「再試行」 is one of them too.

**Settled by the coordinator:**

- 「閉じる」 replaces 「直した・読み直して」 (on a report with nothing to try
  again it was already a plain close; on an event's report 「再試行」 had
  taken it). A rule-raised report closed so leaves its event told on the
  master's rung (`RungTold.to: "master"`): the ladder is over for that
  event while it stands as it is, so it is not raised again on the next
  pass — closing it is not a retry in disguise. A separate report's task
  closes as for any handled report (`#closeTracking`).
- Every special action is recorded in the decision log (`bug_report`: the
  button as written, never summarised: summarising would run a profile).
- 「既知: 通知しない」 stays: it is `suppress_event`'s answer, the same mute,
  and reaches past this one event. 「別タスクに移す」 stays: it lets the work
  go on while a blocking report stands.
- Stored `handled: reread` is converted on load to what it did (`retry`
  on an event's report, else `close`), a line each, within version 9 as
  #182's words were.

| Mechanism (where)                                                                        | Fate   | In this spec                                         |
| ---------------------------------------------------------------------------------------- | ------ | ---------------------------------------------------- |
| `BugReportEntry`'s own layout, `.orchestrator-bug-facts`, `-body`, `-actions`, `-failed` | drop   | `ReportCard` (`OrchestratorReport.tsx`)              |
| 「直した・読み直して」, `handled: reread`                                                | change | 「閉じる」, `close` (converted on load)              |
| `RungTold.to`                                                                            | change | adds `master`: the ladder over, closed by the master |
| `DECISION_KINDS`                                                                         | change | adds `bug_report`                                    |

## quick_text steps are GUI sessions, on a bare profile

_Reversed for bare profiles by "A bare quick step is its CLI's one-shot run, not a GUI session (#361)" below._

2026-12-10. DevHub's `quick_text` steps (a decision summarised for the log,
the escalations a worded answer touches, the wait audit's judgment of a
long turn) ran as a one-shot CLI subprocess outside everything else
(`quickAsk.ts`: `claude -p <prompt>`, `codex exec --skip-git-repo-check
<prompt>`), with the CLI's tools available and only the prompt asking not
to use them. The owner: 「それにしてもcodex execってなんなんだ？全部codex app
serverのguiセッションだと思っていたが？」

**Settled** (the owner: 「そういったquicktext系もguiセッションとしてdevhubが
管理できる形で管理してください。また、guiでの起動でもツールを渡さない素の超軽
量な設定で起動できるようにし（そのような素の状態で起動するっていうプロファイル
の設定を足せば良い）きちんとguiの中で判定するようにしてください。システムプロ
ンプトとかも最小限にして最高速・最安で。」; 「10分監査は単に無限に待つっていう
「フローとして間違っている」ものを矯正するための仕組みなのでハーネスの範疇で
す。」):

- Each `quick_text` question is a GUI session DevHub manages — the same
  adapters, host, billing and accounting as every agent — read off its
  conversation (`docs/orchestrator.md`, "quick_text steps").
- A profile option, `bare = true`, starts any GUI Claude or Codex session
  with no tools and a one-line system prompt, through each CLI's public
  surface (`docs/agent-gui.md`, "Bare profiles").
- The 10-minute wait audit stays, as the harness's; only how its judgment
  is run changed.

**Settled by the coordinator:**

- One fresh session per question, closed once it answered: no context is
  carried between questions, and with a one-line prompt a kept-warm
  session would save little while its context grew.
- The sessions are helpers under the Orchestrator row while they run (as
  the gate checker is), and found afterwards by their metadata
  (`purpose=quick_text`); no window of their own.
- "Bare" only takes away: the model and effort stay the profile's. DevHub
  ships no `quick_text` profile, so nothing is made bare by default; an
  existing `quick_text` profile keeps working as a GUI session, and the
  documentation's example marks its profiles bare.
- A bare profile is GUI only, Claude or Codex only: refused on load
  otherwise, and a terminal launch of one is refused.

| Mechanism (where)                                                                           | Fate   | In this spec                                                 |
| ------------------------------------------------------------------------------------------- | ------ | ------------------------------------------------------------ |
| `quickArgs`, `execFile`, `-p`, `exec --skip-git-repo-check`, `QuickProfile` (`quickAsk.ts`) | drop   | a session per question (`QuickSessionPorts`)                 |
| `AppController.quickText`'s `profileProcess` / `withSecretReader` subprocess                | change | `startQuickSession`: `create_agent` on the purpose's profile |
| `QUICK_ASK_TIMEOUT_MS` (60 s)                                                               | keep   | the session's start included                                 |
| `wait_check <agent>` bug report on a failed check                                           | keep   | "A check that fails is loud"                                 |

## A bug report overrides an escalation on its task: never both

statiolake/project-items#189's follow-up, 2026-12-10. A task could show an
escalation and a bug report together: a report was "overlaid beside" the
task's one escalation, and the member's live requests (a CLI's prompt, a
`browser_handover`) were raised beside a standing report too.

**Settled** (the owner: 「そういえばエスカレと不具合報告両方出てることもあった
な。不具合はエスカレより強いんでエスカレ踏み潰して出していい。そのへんは今まで
のルールと同じ。２つ出る状況はおかしい。」):

- A task never shows both. A bug report is the stronger: raised on a task,
  it overrides the escalation shown there.
- By the rule DevHub already had for something stronger than the
  escalation on its task — its member running (「メンバーが動いているとき
  にエスカレが上がっているという状況を不整合として排除します」): what is
  shown is withdrawn at once into its past, its note saying why; its
  raiser is told to raise it again if it still needs the master (DevHub's
  own: its rule raises it again); a draft waits; nothing comes back by
  itself.

**Settled by the coordinator:**

- One function says what stands on a task for the master (`forMaster`,
  `model/forMaster.ts`): its open bug reports, else its escalations. The
  judgment, the task's state, the wire (board, popover, page), the
  Sidebar's count and `escalation list` read it; `bugsAwaitMaster` goes.
  The precedence itself is one function (`overrideOf`), read in one place
  (`#watchOverridden`, was `#watchRunning`): running overrides what it
  did; a bug report on the task overrides every escalation shown to the
  master.
- What is raised under a standing report waits, as a raise against a
  shown escalation already did: an agent's is the task's draft, not shown
  until the report is handled; DevHub's is held (its condition read again
  each pass, raised then); the leader's `agent forward` is refused, naming
  the report. A member's escalation in the leader's screening is not
  before the master yet: it waits (its screening is not given while the
  report stands), so a report about that very screening (the ladder's
  master rung) loses nothing — its 「再試行」 screens it again.
- The member's live requests are escalations in the ruling's sense (a card
  on the task for the master): overridden, not an exception. The request
  itself is not lost — the CLI's prompt stays in its conversation, where
  the person may answer it, the `browser ask` under the browser's toolbar
  — and its rule raises it again once the report is handled.
- Which reports count: those on the task. A separate report is on its own
  tracking task (`about` names the task it came from) and does not touch
  that task's escalation; on its own task the same rule holds.
- Stored files with both are normalised once on load (`withPrecedence`),
  a line each; the stored shape is unchanged, so version 9 stays.

| Mechanism (where)                                                                             | Fate   | In this spec                                                             |
| --------------------------------------------------------------------------------------------- | ------ | ------------------------------------------------------------------------ |
| a bug report "overlaid beside" the task's escalation; DevHub's raise beside a standing report | change | "What stands on a task: one, the strongest"                              |
| `bugsAwaitMaster`                                                                             | change | `forMaster`, `awaitsMaster`                                              |
| `#watchRunning`, `#withdrawRunning`                                                           | rename | `#watchOverridden`, `#withdrawOverridden` (`overrideOf`, `overrideNote`) |
| —                                                                                             | add    | `withdrawn_bug` (the raiser told), `withPrecedence` (on load)            |

## A bug report holds an escalation back to its draft: never withdrawn

statiolake/project-items#189's second follow-up, 2026-12-10. Changes "A bug
report overrides an escalation on its task: never both" above: a report
raised on a task withdrew the escalation shown there into its past
(「不具合報告 bug N が立ったので取り下げ」), told its raiser to raise it again
(`withdrawn_bug`), and a file stored with both was normalised the same way
on load.

**Settled** (the owner: 「今まで不具合についてエスカレの枠組みの中で扱ってたと
きは「下書きとして上から...」みたいなこと言ってたじゃん。エスカレ外を明確化しつ
つこれと同じ扱いをやってほしいってだけ。ちなみに権限プロンプトがあるからエスカ
レの下書きの構造は維持してね。取り下げ通知をまとめて伝えるも何も、(エスカレ(含
む権限プロンプト)+不具合)<=1が常に成り立つはずです。もっと良い設計があるなら
それでもいいけど。」):

- A bug report standing on a task puts the escalation the task shows —
  any kind, a permission prompt included — back to the task's draft. It
  is not withdrawn and nobody is told; once the report is handled the
  draft is shown again by the draft's own promotion.
- The escalations' draft structure stays.
- Per task, (escalations shown) + (bug reports standing) ≤ 1 while a
  report stands.

**What history shows** (looked up for this record): while DevHub's bugs
were an escalation kind (`devhub_bug`, tasks files 7 and 8,
`6c66c673`…`5ed2b14f`), no rule put a shown escalation back to a draft.
A bug took the task's slot as every escalation did: one shown, one draft;
an agent's `devhub_bug` raised on a task already showing one became the
task's draft and waited (a second draft refused), DevHub's own went on a
tracking task, and its member running moved a shown `devhub_bug` onto a
tracking task (`toTracking`) instead of withdrawing it. Before that
(file 6, `6c66c673^`) the leader's `devhub_bug` withdrew what was pending
(「DevHub の不具合が上がったので取り下げ」), which file 7 deleted. The draft
the ruling remembers is that waiting draft; this record applies it the
other way round, the report being the stronger.

**Settled by the coordinator:**

- Held is a draft with a mark (`Escalation.draft.held`: the report and
  when), so every draft rule applies and nothing new decides when it is
  shown: `#promoteDrafts`. It keeps its screening, its release, its
  premise and its condition: a member's goes back to the leader's
  screening, a released one to the board.
- What a running member withdraws shown it withdraws held (its premise
  moved all the same); a `browser_handover` held is not kept back by its
  member's running turn, which is the wait itself, and closes when the
  ask is over, as shown.
- The hour runs for none: a draft has none; shown again, its hour starts
  then.
- A held DevHub request stands for its condition (`standsFor` reads a
  draft too), so its rule never raises it twice; a new DevHub raise under
  a report is still not made, and the leader's `agent forward` still
  refused, both read again once the report is handled.
- A held draft is not amended (the person may have read it) and a second
  raise is refused naming it. Held beside a draft raised behind it before
  the report, the task holds two drafts for that while: shown one at a
  time, in number order, by the one promotion — the one-draft rule is a
  rule of raising, unchanged.
- Two open reports on one task could both stand. Now the oldest stands
  and a later one waits, open and kept, until it is handled
  (`forMaster`), as the later of two escalations waited.
- Stored files with both are held once on load (`withPrecedence`), a
  line each; the field is optional, so version 9 stays.
- Not settled here: without a report, the member's live requests (a
  CLI's prompt or question) still stand beside the task's one escalation
  ("Escalations and running members"), so escalations alone may be two;
  the walk shows it (a proceed and a forwarded question, two questions
  of one member). Put to the owner.

| Mechanism (where)                                                                          | Fate   | In this spec                                                    |
| ------------------------------------------------------------------------------------------ | ------ | --------------------------------------------------------------- |
| the withdrawal by a bug report, `overrideNote`'s 「不具合報告 bug N が立ったので取り下げ」 | change | `TaskStore.hold`, `holdEscalation`: back to the task's draft    |
| `withdrawn_bug` (the raiser told)                                                          | drop   | —                                                               |
| `#withdrawOverridden`                                                                      | rename | `#withdrawRunning`, the running member's alone (`RUNNING_NOTE`) |
| `withPrecedence`'s withdrawal on load                                                      | change | held on load, said                                              |
| the screening not given while a report stands                                              | drop   | held, the escalation is not in screening                        |
| every open report on a task standing                                                       | change | the oldest stands, a later one waits                            |

## A member's live request takes the task's slot: one thing stands, always

The record before this one left one case open: without a bug report, a
member's live request (a CLI's permission prompt or question, a usage
limit, a `browser_handover`, a question the leader forwards) stood
beside the task's one escalation, so a task could show two. The owner's
ruling already covers it — 「(エスカレ(含む権限プロンプト)+不具合)<=1が常に
成り立つはずです」, and 「権限プロンプトがあるからエスカレの下書きの構造は維持
してね」: the draft is what keeps a task's other escalation while a prompt
stands. The coordinator asked for it to hold at all times, by the same
hold.

- **One order, said once** (`PRECEDENCE`, `precedes`, `forMaster` in
  `model/forMaster.ts`): a bug report, then a member's live request, then
  any other escalation; of one rank, the older. Why this order: a report
  says DevHub is wrong about the task, so nothing it would show there is
  trusted; a live request is the member stopped now, which nothing moves
  but the person's answer, and which cannot wait as a draft; an ask was
  raised as a draft and can wait as one. A live request is told apart by
  its DevHub condition (`isLiveRequest`: `Escalation.condition`), not
  by kind.
- **The store keeps it on every write** (`applyPrecedence` in
  `TaskStore`'s `#settled`, and on load): whatever a write leaves
  outranked goes back to its task's draft in that write, by the same
  `holdEscalation`, so nothing reads two between a raise and the next
  pass. `#watchOverridden` keeps only its member running (withdrawn) and
  logs what the store held.
- **Held under a live request** is held as under a report:
  `draft.held` names what it waits on (`{ bug }` or `{ escalation }`),
  nobody is told, no hour, not amended, a second raise refused naming
  it; it comes back by the draft's promotion once nothing stands. A live
  request raised where an older one stands is held at once and still
  stands for its condition, so it is not raised twice.
- **Several drafts**: a held ask and a draft raised behind it, or a held
  live request and a held ask, may wait on one task together. They are
  shown one at a time in the same order (`#promoteDrafts` sorts by
  `precedes`): a held live request before an ask, then by number. The
  one-draft rule stays a rule of raising.
- What a running member withdraws is unchanged: a held ask whose member
  answered its prompt and runs is withdrawn, as it was when it stood
  beside the prompt (the owner's scenario 7: both withdrawn).
- Under a bug report DevHub's raise is still not made (read again each
  pass), the leader's `agent forward` still refused.

| Mechanism (where)                                                                                | Fate   | In this spec                                                                   |
| ------------------------------------------------------------------------------------------------ | ------ | ------------------------------------------------------------------------------ |
| a live request beside the task's escalation (`raiseByDevhub`, "Escalations and running members") | change | it takes the slot; the escalation is held back to its draft                    |
| `TaskStore.hold`, the hold applied by `#watchOverridden` each pass                               | change | `applyPrecedence` on every write of the store                                  |
| `withPrecedence` (on load)                                                                       | rename | `applyPrecedence`, which also holds an escalation stored beside a live request |
| `draft.held = { at, bug }`                                                                       | change | `{ at, bug }` or `{ at, escalation }` (`HeldUnder`)                            |
| `whatStands` passing every escalation through                                                    | change | the first (strongest) alone                                                    |
| drafts promoted in number order                                                                  | change | in `precedes` order                                                            |
| the walk asserting one thing only while a report stands                                          | change | unconditional, in the store and on the wire, every step                        |

## The screener comes back, in front of the leader

Recorded 2026-12-15 (statiolake/project-items#271).

The leader spent most of its tokens screening members' escalations. The
owner: 「エスカレがself-containedかつエスカレ対象かどうかはscreenerという軽量モデル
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

Its profile is a purpose again, `[orchestrator.purposes] screener` (unset:
`quick_text`'s list), picked as every purpose is. The owner rejected a
first cut that had `[orchestrator] screener_model` override the model of
the `quick_text` profile (Claude's only): which profile runs is chosen per
purpose; what a profile is (its model, tools, `bare`) is the profile's
own, and no purpose changes it. `screener_model` is gone with no alias (an
old key is reported as unknown); a bare profile is fine for the screener,
as for the quick questions — only purposes for members that work skip
bare ones.

| Mechanism (where)                                                       | Fate   | In this spec                                                                                                                     |
| ----------------------------------------------------------------------- | ------ | -------------------------------------------------------------------------------------------------------------------------------- |
| every member's escalation to a leader turn (`screening` notice at once) | change | the screener first (`#runScreeners`); the notice only once it handed it on (`leader`, `failed`, a `master` it could not release) |
| the leader's release criteria, written in the charter                   | change | `SCREENER_CRITERIA` in `model/ruleCards.ts`, read by the screener's prompt, the charter, the member skill and this spec          |
| `purposes.screener` refused as "screening is a leader turn"             | change | a purpose again: the screener's profiles (unset: `quick_text`'s)                                                                 |

## The main leader is told the master's answers, and nothing else

The owner, once the screener read members' escalations first:
「screenerが入ったのでリーダーへの報告を削る」 — the reports to the leader are
removed, not hidden. Every leader turn is a fork of the main leader's
conversation, so what DevHub writes there is what every later fork
carries; it was mostly records of the forks' own work. What stays is what
the main leader cannot read back for itself: the master's decisions. When
the master answers an escalation, the main leader gets a `quick_text`
summary of the escalation (a fresh session, the escalation's own text) and
the master's words as written, in one message (the owner, #293:
「2つに分かれているので質問文の部分だけ見てメインリーダーが誤解する。結合して渡して」
— two messages let the main leader read the question without its answer):
the summary first, then the words under a heading that says they are the
master's own, verbatim. A summary that cannot be made is replaced by
the escalation's own title and body, said so — never dropped.

Not when the main leader carries the delivery itself (#314:
「回答がリーダーに二回届くことがあるらしい」): the copy was sent then too, as
the record, and the words reached it twice; and a copy already sent went
again when the answer, not yet consumed, was said again (a restart, a
turn let go). The one rule now: each agent gets the master's answer once.
The main leader carrying the delivery has it there (its escalation answer
names the escalation and quotes the words, so the question is not read
without its answer either); the escalation records that the main leader
has it (`Escalation.leaderTold`), and no copy goes after that.

The screener's 「リーダーへ」 stays, and is the default: the owner wants the
leader's judgment on the master's behalf promoted (「代理判断は促進したい」).
「あなたへ」 is for what only the master can decide (criterion 3); the
leader decides everything else and raises only what it must. The
screener's reason is one fact (`Escalation.screener.reason`), carried in
the leader's screening message, on the board's row, in `escalation show`
and the log; a release by the screener names whose it was, not the reason
again.

| Mechanism (where)                                                                                  | Fate   | In this spec                                                                                                    |
| -------------------------------------------------------------------------------------------------- | ------ | --------------------------------------------------------------------------------------------------------------- |
| the forks' summaries batched to the main leader (`fork_summaries`, `SUMMARY_BATCH`, `リーダーへ:`) | drop   | "Forked turns": a fork's summary goes to the log and the forks' list only                                       |
| earlier forks' summaries in a fork's first message (`fork_pending`)                                | drop   | "Forked turns": a fork reads the state as it is now                                                             |
| the master's answer copied as a summary line (`#copyAnswer`)                                       | change | "What reaches the main leader": one message, the escalation's summary then the words verbatim (`#tellAnswered`) |
| the master's instruction copied to the main leader (`instruction_copy`)                            | drop   | the decision log has it                                                                                         |
| a task closed by `done = "self"` or dropped, told to the main leader                               | drop   | the log (`[task.done]`, `[task.drop]`); no anomaly was carried by either                                        |
| the screener's criterion 3, "straight to the master"                                               | change | "only the master can decide it"; everything else, and whatever is in doubt, the leader decides                  |

## A member's profile is the leader's choice at every start (#287)

A member's profile was DevHub's pick: the first usable profile of a
purpose's ordered list (`chore`, `research`, `solver`, `review_light`,
`review_deep`, with fixed fallbacks ending at `solver`), the leader naming
only the purpose (`--purpose`, `solver` when it named neither). The owner
(#287): 「順番通りで選ぶんじゃなくて都度リーダーが得意さによって選ぶのがいい」
— the leader chooses each time, by what each profile is good at.

So the leader names `--profile` at every start, from `profile list`: each
profile's `description` (its strengths and weaknesses) and what its plan
has left, and whether a member may run on it now (`member: yes / no`, one
rule: not bare, has a GUI, not at its limit). DevHub checks the choice and
refuses a start without one, or on a profile a member cannot run on now,
with the profiles that can, each with what the choice needs. It never picks
silently: a default would be the old order again, under another name. The
purposes stay where no leader is there to choose: DevHub's quick
questions, the screener and the gate checker. 「閉じて開き直す」 no longer
starts a member itself: it closes the stopped agent and takes it off the
task, and the leader, told by `start_member`, chooses the next member's
profile.

| Mechanism (where)                                                                          | Fate   | In this spec                                                                                                |
| ------------------------------------------------------------------------------------------ | ------ | ----------------------------------------------------------------------------------------------------------- |
| `[orchestrator.purposes]` `chore` / `research` / `solver` / `review_light` / `review_deep` | drop   | refused on load (`retired_key`): strengths go in each profile's `description`                               |
| `--purpose`, and `solver` as the default of a start from the orchestrator's side           | drop   | "Choosing a member's profile": `--profile`, always; refused without it, with the candidates                 |
| `PURPOSE_FALLBACK`'s chains to `chore` / `solver`                                          | change | only the screener falls (to `quick_text`); the gate checker, unset, runs on the orchestrator's own profile  |
| 「閉じて開き直す」's start on the old profile's purpose (`reopenProfile`)                  | change | "Usage limits": the agent closed and unbound, the handover waiting on the task, the leader's `start_member` |

## The master's decisions are kept: the leader's memory (#329)

The criteria the main leader drew from the master's answers (「基準: …」)
lived only in its conversation: the owner found that restarting the
leader lost them all (「今のだとリーダーを再起動したら全部消える」), and a
compaction could summarise them away. The owner asked to model it on
Claude Code's memory, and to keep the escalations and their answers,
which DevHub already had, in the store the tasks use.

DevHub now keeps a record of each answered escalation — who answered (the
master, or a leader turn for the master), what was asked, the answer, and
the master's criterion — in the tasks file (`TasksFile.memory`; there is
no SQLite: the store is `orchestrator-tasks.json`), recorded in the same
change as the answer. The criterion is recorded by the leader with a verb
(`escalation criterion N --text …`), not scraped from its reply: a line in
a reply is not a fact DevHub can read back. The record goes back to the
main leader the way Claude Code gives back `MEMORY.md` — when a context
starts (a new session) and again after a compaction — with DevHub's first
message in each, as an index bounded by the same limits (200 lines,
25KB), the detail behind `!N`. It goes in a message, never in the
charter: the charter is the forks' shared system prompt, kept byte for
byte for their prompt cache.

| Mechanism (where)                                                       | Fate   | In this spec                                                                                   |
| ----------------------------------------------------------------------- | ------ | ---------------------------------------------------------------------------------------------- |
| the 「基準: …」 line in the main leader's reply (`answered_next`)       | change | "What reaches the main leader": `escalation criterion N --text …`, kept by DevHub              |
| "DevHub keeps no log of the master's decisions"                         | drop   | "The leader's memory": `TasksFile.memory`                                                      |
| the leader reading its criteria from its own conversation (the charter) | change | the memory's 「基準: …」 lines, given back with each new context (`memoryCheck`, `memoryText`) |

## DevHub's own reports are read by quick_text before the person is told (#342)

2026-12-17. statiolake/project-items#342: 「devhubの不具合が上がった時、
メンバーとは別に、エラー内容を確認してなぜNGだったのかを伝えるquick_textを
噛ませてもいいかもね（それすら失敗したらそのまま上げる）」. The owner made it
clear that this is about what DevHub raises by itself, not a member's
`trouble new`.

**Settled.** Every report DevHub raises by itself goes through
`#raiseTrouble` (`origin: "devhub"` and `"rule"`). There it stands at once,
as before, and one `quick_text` step reads it (`#readThenAlert`,
`model/troubleReading.ts`, the question `trouble_reading`). The step's
answer is added under 「なぜうまくいかなかったか (quick_text の見立て)」,
marked as a guess, and then the person's alert goes. A reading that fails,
says nothing, or misses `TROUBLE_READING_MS` is logged, and the alert goes
with the report as raised. The failure raises nothing, so a reading never
starts another report or another reading. Readings run one at a time, and
the question carries no secret (`scrubSecrets`).

Two things are not read. An agent's report is the member's words, and the
leader reviews it. DevHub's failures on the アプリ内通知 are level
conditions said again each pass, with nothing raised once.

| Mechanism (where)                                             | Fate   | In this spec                                                                       |
| ------------------------------------------------------------- | ------ | ---------------------------------------------------------------------------------- |
| `#raiseTrouble` alerting the person at once (`troubleRaised`) | change | "困りごと", "A reading before the person is told": after the reading, or its bound |

## The leader's memory keeps only what parted the leader from the master (#329, second version)

2026-12-17. The first version kept every answered escalation — the
master's, the leader's proxy answers, each 「完了」 — and a criterion the
leader wrote with `escalation criterion`, up to 300 entries and 200 lines.
The owner: quality matters most, keep what is needed as small as
possible. Like Claude Code's auto memory, keep only what will be useful in
future: chiefly where the leader and the master parted (the leader went on
by itself and the master judged the other way; the leader's stance — a
proxy answer, a release reason — against the master's answer). Agreement
and common sense are not kept.

**Settled.** A `quick_text` step (the one-shot step the trouble reading
uses) reads each master's answer that is not routine, with the leader's
stance DevHub has and the list as it is, and replies `NONE`, `ADD:` or
`REPLACE n:` — one generalised line, merged with an existing one rather
than repeated. At most 30 lines of 150 characters, read whole. The memory
goes to a new session with its first message, and after a compaction or a
change as a message of its own. The person reads and edits it as text on
the Orchestrator screen; no agent writes it.

| Mechanism (where)                                                      | Fate   | In this spec                                                                       |
| ---------------------------------------------------------------------- | ------ | ---------------------------------------------------------------------------------- |
| every answered escalation kept (`TaskStore.answer`, `memoryEntryOf`)   | drop   | "The leader's memory": only the `quick_text` step's lessons (`#learnFrom`)         |
| `escalation criterion N --text`, its charter and `answered_next` lines | drop   | the step draws the lesson; the charter says the leader does not write the memory   |
| `MEMORY_KEPT` (300), 200 lines / 25KB, `memoryRanked`                  | change | `MEMORY_LINES` (30) × `LESSON_CHARS` (150), read whole                             |
| the memory with DevHub's next message after a compaction               | change | a message of its own at the next pass (`memory_notice`), also after a change       |
| no view for the person                                                 | change | 「リーダーの記憶…」: the list as text, edited and saved on the Orchestrator screen |
| `TasksFile.memory`                                                     | drop   | discarded on load, said once; `TasksFile.lessons`                                  |

## A bare quick step is its CLI's one-shot run, not a GUI session (#361)

2026-12-19. statiolake/project-items#361 (「quick_textが安定しない」): each
`quick_text` question was a GUI session (the decision "quick_text steps are
GUI sessions, on a bare profile" above), so its 60 s held a whole session's
start — host, CLI, Codex's app-server handshake, the injection queue — and
it failed whenever any of those was slow, left rows when a close failed
(#358), and needed the orchestrator's Workspace open.

**Settled** (the owner: 「(a)でいいかもな。ephemeral && bareのやつは
short-runningだしcodex exec or claude -p or ...の各CLIのone shotでよくて、
tmuxだのサーバーだののオーバーヘッドが帰って邪魔かも」): the earlier decision
is reversed for DevHub's own short steps on a bare profile.

**Settled by the coordinator:**

- "Ephemeral" is DevHub's own short steps (`QuickStep`: `quick_text`, the
  screener), every use of which goes through one call
  (`AppController.quickText`): on a bare profile it is the CLI's one-shot
  mode (`orchestrator/oneShot.ts`), on any other the GUI session as before.
  No profile flag is added: bare already says "words only".
- The argv and the reading of each CLI's output live beside what a bare
  session is told (`bare.ts`: `oneShotArgs`, `oneShotReply`), derived from
  the same `CLAUDE_BARE_FLAGS` and `codexBareThread()`; no second CLI table.
  Only Claude and Codex can be bare, so only they have a one-shot mode.
- The launch is the profile's (resolution, `profileProcess` for its
  environment and secrets, the Claude account it would start on); the
  question is on stdin. Claude's API route, the SDK backend's, is not
  taken by a one-shot run: refused with the reason.
- What the GUI session gave is kept where it can be: the CLI keeps the
  session and DevHub writes `purpose=<step>` / `parent` for it in
  `session-meta.json` (session list, Token Manager). It is never a row.

| Mechanism (where)                                                            | Fate | In this spec                                             |
| ---------------------------------------------------------------------------- | ---- | -------------------------------------------------------- |
| `startQuickSession` for a bare profile (`create_agent`, rename, meta, queue) | drop | `oneShotText`: one process per question (`runOneShot`)   |
| `QuickSessionPorts.start` answering undefined for no profile                 | drop | the pick is made once in `quickText`, before either path |
| `quickAsk` / `quickReplyOf` / own-session lifecycle                          | keep | for a profile that is not bare                           |
| `QUICK_ASK_TIMEOUT_MS` (60 s)                                                | keep | a one-shot run whole; a GUI session's start and answer   |

## 「閉じる」 is as if the report had never been raised (#392)

statiolake/project-items#392, 2026-12-21. A trouble's 「閉じる」 on a
rule-raised report left its event told on the master's rung
(`RungTold.to: "master"`, #189 above): the ledger kept the ladder over, so
the event was not told again while it stood.

**Settled** (the owner: 「閉じるを押したあとはそのエスカレがなかったかのように
通常のフローに従って急かしを入れる、でいいです。いまだとledgerをキープしている
みたいだから。エスカレそのものが「出てなかった」ことにするのが「閉じる」です。」):
「閉じる」 makes the report as if it had never been raised.

**Settled by the coordinator:**

- Nothing the report did stays in what drives the work. A blocking report
  stops holding its task, as before; a rule-raised one's ladder is cleared,
  as 「再試行」 clears it, so the event, still holding, is told again from
  its first responder by the usual flow (one helper, `#ladderAgain`). On
  such a report the two buttons now do the same to the event.
- The handled report stays as history, inert; nobody is told of the close,
  its raiser neither.
- No rung of the master's is recorded any more: `RungTold.to` is the member
  or the leader. A stored row with one is converted on read, its rungs
  dropped and said (`readTasksFile`), within version 11.
- Not telling an event any more is what `suppress_event` asks the master
  for; 「閉じる」 no longer stands in for it.

| Mechanism (where)                              | Fate   | In this spec                          |
| ---------------------------------------------- | ------ | ------------------------------------- |
| `RungTold.to: "master"`, written by 「閉じる」 | drop   | the ladder cleared (`#ladderAgain`)   |
| a stored master rung                           | change | its row's rungs dropped on read, said |
