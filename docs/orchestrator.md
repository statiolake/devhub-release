# The Orchestrator row: tasks, escalations and events

One agent can coordinate the others through `devhub --tell` (see the README,
"Orchestrating"). The Orchestrator row gives that agent a place in the window
and gives the person a screen of what it needs from them. DevHub supplies the
**mechanism** — the row, the questions, the plan's diagram, escalations, events, the
invariant it reports — and its own short **charter** (what the orchestrator is for, that
it never does hands-on work, that it routes each line to a subagent, and
DevHub's conventions; see "The charter"). Everything else — what the
orchestrator does for the team, how it decides what to escalate and how it
writes — is the person's own, in skills and instructions in the
orchestrator's folder.

```text
┌───────────────┬──────────────────────────┬────────────────────────┐
│ Orchestrator 3│ 質問 ターミナル グラフ   │                        │
│    research ● │ #1 本番 invoices …    1m │  the orchestrator      │
│ Scratch       │  ? 列を追加してよいか    │  agent's own pane      │
│ ▼ payments    │ #4 ログの保存期間    20m │  (an ordinary GUI or   │
│    Claude ●   │  ? 30 日か 90 日か       │   terminal Agent)      │
│ ▼ web-console │                          │                        │
│    Claude ○   │                          │                        │
└───────────────┴──────────────────────────┴────────────────────────┘
```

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
- **Its editor** (the root's terminal, and the Neovim in its `devhub-nvim`
  window, for skills and `decisions.md`) is the board's **ターミナル** tab
  (below, "ターミナル: the orchestrator's terminal"): `devhub <file>` inside
  the root, a `devhub:file` link to a file there, and a path in a task that
  no open Workspace holds all open there, and `Cmd+Q E` and the row's
  right-click **Show Editor** show it. Neither selects the Workspace on its
  own: the person stays on the Orchestrator screen, and a click on the row
  goes back to the board.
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
  page itself, where Enter on 質問 opens the oldest question; with the **Terminal tab**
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
 Orchestrator        ✓ 1        (folded:  Orchestrator   ✓ 6 1)
   ⌄ ● 回答待ち         1
       ✓ rounding-migration
   ⌄ ● 処理中           2
       ◌ investigate-500s
       ◌ review-517  PR #517
   ⌄ ● 待機             2
       ✓ research          △
       ✓ docs-pass
   › ● 完了             1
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
    that agent's Manage with Orchestrator ("Managed agents").

  `workspace unmanage W` and **Stop Managing** (the same right-click and
  key on a managed Workspace) take it out, **and its agents with it**: a
  Workspace holding a managed agent is managed, so leaving them managed would
  leave it where it was. Scratch and the Orchestrator row's own Workspace are
  rows of their own and never managed. The flag is kept with the Workspace in
  `state.json` (`managed`; an older DevHub ignores the key). A file written
  before Workspaces had the flag needs no migration: a Workspace in it
  holding a managed agent is read as managed (`hydrateModel`), so the
  orchestrator's existing worktrees are under the row at once. The
  `opened_by` key a short-lived DevHub wrote is dropped on load.

What that means:

- **A Workspace nobody put under management stays where it is**, among the
  person's rows: opening a folder that is already open marks nothing. Only
  Scratch's managed agents stay outside the group, with their wash
  (`.agent-row.is-managed`, "Managed agents" below).
- **A managed Workspace stays under the Orchestrator row while it is open**
  — when its last managed agent closes or is taken out of management
  (`agent unmanage` leaves the Workspace as it is), and when the person
  starts an agent of their own in it. It is the orchestrator's piece of work,
  which the person has stepped into; it leaves when it is closed (the
  orchestrator's `workspace close`, or the person's) or when it is
  unmanaged. With no agents left it is in 完了 (below).

**Which status.** The board's statuses in the board's order. An item is
under the first that holds of the tasks its agents are bound to (for a
Workspace, also the open tasks one of whose bound agents ran there):

| status   | when                                                                                                   | heading      |
| -------- | ------------------------------------------------------------------------------------------------------ | ------------ |
| 回答待ち | one of those tasks has an open escalation                                                              | accent dot   |
| 処理中   | one is 処理中, or one of its agents is at work (working, background, on a prompt, still being read)    | working dot  |
| 待機     | one is 待機, or one of its agents needs action with no task (stopped, bound to nothing: the △ says so) | idle dot     |
| 完了     | nothing about it is open: its tasks are done, or it has none and nothing about it needs action         | tertiary dot |

**要対応 is a mark, not a place.** A task nobody moves, or an agent with no
task, wears the △ (the needs-action mark) on its row, wherever the row
stands: it is a flag on the work, not a fourth status, so a row does not
jump to another heading because it needs action — `agentStates.needsAction`,
and the clause in its tooltip. Moving rows between headings only for a
status change keeps the glide (below) for what the work is.

**What a heading is.** The board's word, its colour as a dot, and how many
items are in it. A status with nothing in it has no heading. 完了 starts
folded, as on the board; what is folded — each lane, and the group as a
whole — is kept for the session (`sessionStorage`; a restart starts afresh).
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

**What an item is.** A helper is its agent's row. A Workspace with one agent
— almost every worktree the orchestrator makes — is drawn as that agent's
row, with what the Workspace is about (`#128`, `PR #517`) quiet after its
words, the Workspace's tooltip lines after the agent's, and its right-click
adding **Show Editor** and **Close Worktree…**; one with none, or several,
is the Workspace's own row with its agents under it, as anywhere in the
Sidebar. Items wear no managed wash: where they are says it. They are not
dragged (their place is the lane's); agents under a Workspace still are.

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
rows drawn; `→` opens a folded heading or group, and on an open one enters
its first child; `←` folds an open one, and anywhere else goes to the
parent. Return on a heading folds or opens it. **Digits** (`Cmd+Q 1..9`) are
the person's Workspaces only, counted below Scratch as before: the
orchestrator's come and go, so a digit that pointed at one would point at
another a minute later. They are reached by the row, `Cmd+Q Shift+O`,
`focus`, `devhub:` links and `Cmd+Q N`/`]`, which walk them after the
Orchestrator row's helpers in the order they were opened.

## Tasks

A **task** is DevHub's internal ticket for one piece of the orchestrator's
work (`model/tasks.ts`). It has no thread and no body: it says what the work
is, what it is about, who works on it and what is next.

```text
{ id, title, rev, estimate?: S|M|L, scope?: [paths], deadline?: { at, setAt, weight0, escalated? },
  integrates?: [task ids], owner?: agentId,
  links: [urls], linkLabels?: {url: label},
  agents: [{ agentId, name, profileId, kind, presentation, machine, folder,
             branch?, sessions: [ids, newest last], startedAt, seenAt, stoppedAt? }],
  memo?: { text, at }, request?: { text, at, sentAt? }, createdAt, updatedAt, done?: { at, note? } }
```

- **Links** are 0..n URLs: Issues and pull requests (what the invariant and
  staleness read), or anything else (a Notion page, a Slack thread), each
  with an optional label (`--link URL=LABEL`). A task with no link is fine:
  work with no Issue yet (investigating to write one), or a request.
- **Agents** are the ones bound to it, with the CLI sessions they ran, so
  `agent resume task=12` brings the same agent back on the same
  conversation (below). This absorbs what the work records were. **An agent
  is bound to at most one open task**: binding it moves it off any other.
  A done task keeps its agents, as history.
- **One memo** (500 characters at most): what the orchestrator will do next
  with it. `task edit T --memo` replaces it.
- **Done** once the orchestrator completes it (`task done T [--note]`); an
  open question on it is withdrawn with it (`タスク完了で取り下げ`).

**Its status is derived, never stored** — one of three while it is open,
plus done:

| status   | read off              | when                                                                                            |
| -------- | --------------------- | ----------------------------------------------------------------------------------------------- |
| 回答待ち | its open escalations  | an escalation on it is open. It goes first: a waiting task with an open question is 回答待ち    |
| 待機     | the plan ("The plan") | a predecessor in the plan is not satisfied: a task before it not done, a gate before it not met |
| 処理中   | the plan              | runnable: everything before it is satisfied. Only a runnable task is dispatched                 |
| 完了     | `done`                | completed                                                                                       |

Nothing sets a status: there is no `task status` (refused by name), and
neither the person's answer nor an agent going to work moves one. What a
task waits for is the plan's — an edge or a gate. **Nothing ever proceeds
by a time limit**: an open question waits for the person however long it
takes, and a deadline passing is a question to the person, never a
decision.

**`rev`** counts the changes to what a decision about the task rests on:
its title, links, estimate, scope, deadline, edges in or out, a gate before
it met, and its completion — not its memo, agents or request. An
escalation's premise records it ("Escalations: yes in any order").

**要対応** is not a status: it is a flag the invariant puts on a task that
nobody moves (below), drawn as the △ on its card and its agents' rows.

**Who makes them.** The orchestrator, freely (`task new`, `task done`):
the charter asks it for one task per piece of work, before it starts the
agents. `agent new --task T` and `issue assign --task T` bind from the
start; `issue assign` without `--task` binds to the open task that links the
item, else makes one linked to it (and says so). The person makes one with
the board's **+** (a task holding their words: "Requests" below). Every
task is placed in the plan: before a goal with a deadline, or a goal
itself ("The plan").

**Kept** per profile in `<userData>/devhub/orchestrator-tasks.json`, tasks,
escalations and the plan's gates and edges together (version 2), written
whole and atomically on every change; a file that does not read is moved
to `.corrupt` and said, and the board starts empty. A version-1 file (the
design with a stored status and waits) is converted once ("The plan: from
待機").

**From the design before tasks** — `escalations.json`,
`orchestrator-work.json`, `orchestrator-memos.json`,
`orchestrator-priorities.json`, `orchestrator-requests.json` and
`orchestrator-kept.json` — the first load with no tasks file converts them
once (`model/taskMigration.ts`) and renames each to `*.migrated`; there is
no shim, and nothing reads the old files again. Each escalation becomes a
task under its own number: 要回答 → 回答待ち (its latest question open, under
the same number), 対応中 → 処理中, 待機中 → 待機 (the trigger as the wait's
note, `dueAt` as its time: a gate before it, once converted to the plan),
closed → done. An answered question is kept
answered, an unanswered one that is no longer asked is withdrawn; an earlier
question of a thread asked again is a past escalation of its own on the
task (numbered after every old one), with the answer given before the next
question — a follow-up is a new escalation, and that is what it was.
The result goes through the version-1 conversion like any version-1 file. The
notes of a thread (held, resumed, direct) are not carried over.
Each work record's agents join the task that links their item (or the task
their agent is on), else a task of their own; a memo lands on its
subject's task (one with none makes a 待機 task for its item); a request
becomes a task, done once it was filed. An agent ends on one open task at
most. Tasks have no priority: an escalation's rank and
`orchestrator-priorities.json` are not read (the file is moved aside with
the rest), and neither is `agent keep`'s file, which has no counterpart.

## The plan

Every task is a node of **the plan**: a directed acyclic graph of the
orchestrator's work (`model/plan.ts`), kept in `orchestrator-tasks.json`
beside the tasks (`gates`, `edges`). The orchestrator places every task in
it; DevHub derives from it what is waiting and what is runnable, what is
late, and what is stuck, and nudges the node that can move.

```text
⏸ task=14 待機 「リリース」 ⏰ 11/28 18:00 (あと 11日)
  ▶ task=12 処理中 「API」 [L] (遅くとも 11/24 10:00 (あと 7日))
  ⏸ task=13 待機 「UI」 (遅くとも 11/26 14:00 (あと 9日))
    ↑ task=12 (上に)
    ◇ gate=3 open 「#130 の checks が通ったら」 by task=12 (予定 11/17 13:00)
```

### Nodes and edges

- **Nodes** are tasks (work someone does) and **gates** (something the
  work after it waits for). **An edge `A → B` means "B after A"**: B may
  not start until A is satisfied — a task done, a gate met.
- A node may have **several predecessors** (a join: 「リリース」 after both
  「API」 and 「UI」) and several successors; the graph may be
  **disconnected** (a forest of unrelated work).
- **A cycle is refused when an edge is registered** (`checkEdge`), naming
  it: `task=1 after task=3 makes a cycle: task=1 → task=2 → task=3 →
task=1`. A `task new` whose `--after`/`--before` would close one is
  refused whole.
- Commands: `task new --after A,B --before C`, `task after T A,B`,
  `task before T C` (`--remove` takes an edge away). A node is `12` (or
  `task=12`, `t12`) for a task, `g3` (`gate=3`) for a gate.

### Waiting is derived, never set

- An open task with an **unsatisfied predecessor is waiting** (待機); one
  whose predecessors are all satisfied is **runnable** (処理中 on the
  board). Nothing stores a task's status: `taskStatus` reads it off the
  plan (and 回答待ち off its open escalations, which go first).
- There is no `task status`, no `--until` on a task, no `--check-at`, no
  `waitNote` (refused by name: "a task's status is derived from the
  plan"). What a wait waited on is a gate or an edge.
- **The orchestrator dispatches only runnable tasks**: `agent new --task
T`, `issue assign --task T` and `agent resume task=T` refuse a waiting
  T, naming what it waits on (`waitingProblem`; `requireRunnable` in the
  service). A waiting task is settled for the invariant: it is never the
  subject nudged.
- When the last predecessor of a waiting task is satisfied, it is said
  once: `[task.runnable] task=13「UI」 — 実行できる: task=12 完了` (batched,
  held while off). `task.obsolete` still says when a task's linked Issue
  closed: completing it is the orchestrator's (`task done`), and that frees
  what waits on it. An `issue-closed:` gate is met by a done task that links
  the Issue as well — the task and its Issue are one piece of work.

### Gates: every one names who satisfies it

```text
devhub --tell task gate new --before 13 --until checks-passed:acme/web#130 --by task=12
devhub --tell task gate new --before 15 --until "external:'Bob の Slack の返事'" --by "human: Bob" --expect 2d
devhub --tell task gate new --before 9 --until time:2026-11-20T10:00
devhub --tell task gate pass 4 --note "Slack で OK"
```

- A gate holds 1 to 8 conditions (`model/gateConditions.ts`), **any of**:
  the first met satisfies it, once — it is latched, never unmet again (an
  Issue reopened after its gate was met does not un-meet it).
  - `issue-closed:` / `issue-reopened:` / `pr-merged:` / `pr-closed:` /
    `pr-approved:` / `checks-passed:` / `checks-failed:` on `owner/repo#N`
    or its URL: read off the GitHub poll, which reads every unmet gate's
    item by URL like a task's links (`taskItemLinks`).
  - `cmd:'<shell>' every=10m`: run on the machine and in the folder of the
    gate's satisfier (an agent, or a task's last agent), else here, every
    `every` (at least 1m, each run at most 60 s) while an orchestrator is
    assigned; met on exit 0. Stopped when the gate is met or removed.
  - `time:<datetime>`: met when it comes — in every mode, since time
    passes whatever the mode; what it frees waits as state does.
  - `external:'<what>'`: what only its satisfier can say (a reply on
    Slack). Met when the orchestrator says so: `task gate pass G`.
- **The satisfier** (`--by`) is required at registration — a gate with
  none is refused: _nobody driving it is what leaves work waiting for
  ever_. It is an agent (`agent=<id>`), a task (`task=7`), or a named party
  outside DevHub (`human: review`, `upstream maintainer`; a party starting
  with `human`/`person`/`人` is the person). A gate of times alone is the
  clock's (`clock`, given by itself).
- A gate **holds something**: `--before` at least one node (refused
  otherwise); `--after` makes it armed only once those are satisfied.
- **Armed**: a gate with all its predecessors satisfied is _open_, and its
  conditions are read; before that it is _waiting_ (a `checks-passed:`
  after the task that opens the PR is not read before the PR exists).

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
  `R0 / W0`: the calendar time allowed per unit of estimated work.
- **The latest finish** of every open node before a deadline is derived
  by a **backward pass along the longest path**: the deadline minus the
  pace times the estimated work after the node on the way to it
  (`latestFinish`). **The time left is split between the remaining nodes
  in proportion to their estimates**, at the pace fixed when the deadline
  was set: a task twice as big gets twice the time, and the first nodes of
  a long chain get the earliest latest finishes. A time gate's own wait is
  absolute, so it adds nothing to the pass; a time gate whose latest
  finish is before it opens makes the deadline infeasible (`late`). A node
  before several deadlines takes the earliest.
- **Unplaced**: an open task with neither its own deadline nor a derived
  one. It is nudged (`needs_action … — unplaced`): put it before a goal, or
  give it one. Every task is to be in a plan.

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
  opening (`planNextAt`) — together with the review's. It is armed again
  on every projection and every change to the store, so a change to the
  graph re-arms it. (A moment beyond setTimeout's ~24 days is armed for
  again from there.)
- **A deadline that passes** with its task open is an **escalation to the
  person**, raised by DevHub once per deadline (`byDevhub`): its
  recommendation moves the deadline to now plus the work left at the pace
  it was set with (at least an hour), reversible (it can be moved again),
  carried out by DevHub on "yes" (`--action deadline:`); it waits after any
  pending escalation it overlaps. The task's line is `overdue` until then.

### Stalls: nudge the root cause, never the waiter

- When a chain of waiting is stuck, DevHub follows it from each waiting
  task through its unsatisfied predecessors to the **deepest unsatisfied
  nodes** — runnable tasks and open gates — and, for a gate whose
  satisfier is an open task, on into that task. Only those are nudged
  (`needs_action … — stalled`, naming the waiters it holds up); the
  waiters never are.
- **Stalled** means:
  - a runnable task with **no agent at work on it and nothing moving on it
    for two hours** (`STALL_TASK_MS`; "moving": an edit, an agent bound to
    it seen at work, an agent of it stopping) that holds up at least one
    waiting task. Two hours is one unit of work: an agent that does
    nothing for as long as a medium task takes is not about to. A task
    with no agent and nothing waiting on it is the invariant's `no_agent`
    already (immediately). A task with an open question is the person's
    move, and not a stall.
  - an open gate **past its expected time** (`expectAt`): from when it was
    armed, `--expect` (a duration, or a datetime) when given, else by kind
    — checks 2 hours (a CI run or two), an Issue or pull request 3 days
    (someone's review), a command 1 day, a party's word 2 days — and a time
    gate when it opens, plus 10 minutes' grace. Its line names the
    satisfier and what to do (drive that task, ask that agent, chase the
    party — for the person, an escalation "yes" can answer —, or
    `task gate pass` if it came).
- One timer covers stalls too: the next moment a node becomes stalled is
  part of `planNextAt`.

### Scopes and conflicts

- A task declares its **scope**: the paths or areas it changes (`--scope
apps/desktop/src/main/orchestrator/ --scope docs/orchestrator.md`;
  `task edit --scope … | --no-scope`). Leading `./` and trailing slashes
  are not part of it; two scopes **overlap** when one is the other or lies
  inside it (`apps/x` and `apps/x/y.ts`, not `apps/xy`).
- **Checked at registration**: two open tasks that are **unordered**
  (neither reaches the other, so they may run in parallel) with
  overlapping scopes are a **scope conflict**, flagged by the command that
  made it (`flagged: scope_conflict: …`) and nudged (`needs_action … —
scope_conflict`) until the orchestrator either **adds an edge** or **adds
  an integration task** (`task new --integrates A,B`: a node whose job is
  to bring their changes together).
- **An unexpected merge conflict**, reported by any agent or found by the
  orchestrator (`task conflict A B [--scope …] [--by <agent>]`), becomes
  an **integration task with an owner**, made by DevHub
  (`TaskStore.integrate`): titled 「統合: #A と #B のマージ衝突」, integrating
  both, after whichever side is done (its change landed) and before
  whichever is open (it cannot land until the conflict is resolved),
  owned by the agent named — else the open side's live agent — and bound
  to it. The orchestrator is told (`task.integration`) to hand the work to
  its owner. **The person never resolves merges.**
- Only a genuine policy contradiction goes to the person, as one
  self-contained question (the charter, section 8).

### From 待機 (version 1)

A tasks file of version 1 is converted once on load (`migrateTasksV1`,
the store's convention: the new file written, the old one moved aside as
`orchestrator-tasks.json.v1.migrated`, and said). The stored status is
dropped; every task starts at `rev` 1. Each open 待機 task's wait becomes
nodes before it: each `task-done:T` an edge `T → it` (one that would close
a cycle or names no task is left out); the rest — its item and `cmd:`
conditions, its `--check-at` as a `time:`, or, with neither, its note as
an `external:` — **one gate, any of, as the wait was**, its note kept. The
gate's satisfier is the clock for a time alone; for an item, the open task
that links it, else `owner of <ref>`; otherwise `unknown`. Every such gate
is `migrated`: past its expected time, its line says its satisfier was not
known (`task gate edit G --by …`). A wait already met (`wakeMet`), a
処理中 task and a done one get none; a 待機 task with nothing to wait on
becomes runnable. A wait that mixed `task-done:` with other conditions now
needs both (edges are all of). Escalations are kept as they were.

## Escalations

An escalation is **one question and its answer**, on one task (`model/escalations.ts`):

```text
{ id, taskId, title, question: { markdown, at, options? },
  links: [urls], linkLabels?: {url: label}, createdAt,
  recommendation: { text, option?, reversible, undo?, action? },
  footprint: { tasks, scopes, branches }, after?: [esc ids], activatedAt?,
  premise: { tasks: {id: rev}, branches: {name: sha}, at }, byDevhub?,
  answer?: { markdown, at, option?, accepted?, executed?, direct?: { agentId, sentAt, note? } },
  withdrawn?: { at, note?, stale? } }
```

It is `open` until the person answers it (`answered`: in the window, or by
talking directly to an agent of its task, which DevHub records as
`answer.direct` — below) or the orchestrator takes it back
(`withdrawn`, `escalation withdraw ID [--note]`, or the task done). An answered or withdrawn one is never asked again: **a follow-up is a
new escalation** on the same task. Answered and withdrawn ones are kept, in
`orchestrator-tasks.json`, for the orchestrator (`escalation show` /
`escalation list`, `task show`) and for what it learns from the person's
past decisions — but the window draws only the open ones: the person is
never shown past questions. While one is open its task is 回答待ち. Two
open on one task overlap, so the second waits after the first
(`--after`), below; each is answered on its own.

### Escalations: yes in any order

**If the person answers "yes" to every open escalation, in any order,
nothing breaks** (`model/escalationRules.ts`). Five rules hold it:

- **The recommendation.** Every escalation carries one: `--recommend`
  (what "yes" does), and `--reversible [--undo <how>]` or `--irreversible`
  — both required, the refusal saying why. **"Yes" means take the
  recommendation**: the person's answer `はい`, `yes`, `ok` (and the like),
  the quick reply 「はい (推奨どおり)」 the composer offers, or the option
  named `--recommend-option`. The recommendation must be **safe to carry
  out on its own**. With no safe one the question is not ready: it is not
  asked, and goes back to the plan as an investigation or a split (`task
new --title '調査: …' --before T`). What DevHub carries out itself on
  "yes" is its **action** (`--action deadline:T=<datetime>` moves a
  deadline, `--action after:T=<node>` adds an edge); the rest is the
  orchestrator's, told `推奨どおりに進める (前提は変わっていない): …` with the
  answer.
- **Independence of open escalations.** Each has a **footprint**: the
  tasks it touches — its own, `--about T`, those its action writes, and
  for a deadline every task before it, whose work the deadline rests on —
  the scopes (`--scope`, and its tasks' scopes) and the branches
  (`--branch NAME@SHA`). When it is created it is checked against every
  pending one; **two open escalations never share any of it**:
  - two **incompatible alternatives** are one escalation, with each as an
    `--option` — an overlap is refused, saying so;
  - **"ask Y depending on X's answer"** is Y registered with `--after
esc=X`: Y is `waiting`, not shown and not answerable (a "yes" that
    reaches it early changes nothing), until X is answered and nothing open
    overlaps it; then it is shown, its premise taken then. If X is
    withdrawn, Y is withdrawn with it (its question rested on that answer);
  - their actions must be carried out together: an edge that, with the
    pending ones', would close a cycle is refused as an incompatible
    alternative.
- **Revalidation on apply.** An escalation records its **premise** when it
  is shown: each footprint task's `rev`, and each `--branch` head. When
  "yes" arrives the premise is checked again (`premiseProblems`; the
  branches read with `git rev-parse` in the folder of the task's last
  agent). **If it moved, nothing is carried out**: DevHub withdraws it
  (`withdrawn.stale`: `task=7 が変わった (rev 3 → 5)`, `branch main が動いた`,
  `branch main の先頭を読めない`) and tells the orchestrator at once
  (`escalation_withdrawn`), which asks again on the state as it is if it
  still needs to. An action that cannot be carried out on the state now is
  the same.
- **Idempotent apply.** An answer to an escalation already closed, or not
  shown yet, changes nothing and tells nothing: a duplicate or reordered
  delivery of the same answer is a no-op (`AnswerOutcome.unchanged`).
- **Reversibility.** What "yes" does and whether it can be undone are on
  the escalation; the composer's "yes" carries it in its tooltip. **An
  irreversible one** (force-push, delete, publish) is drawn prominently and
  **may not overlap any other pending escalation at all** — not even
  waiting after one: it stands alone.

Because the footprints of the open escalations are disjoint, and an action
writes only inside its own footprint, the "yes" of one cannot move
another's premise: **the end state is the same in every order**. A
property test holds it (`escalationRules.test.ts`): 300 seeded plans with
up to seven escalations each — some refused, some waiting, some on a
premise moved after asking — each answered "yes" in six random orders,
duplicates and early answers included, checking at every step that no two
open ones overlap, nothing is carried out on a stale premise, the plan
stays acyclic and the file reads back, that nothing is left pending, and
that every order ends in the same state; a failing case is shrunk to the
requests, edges and edits that still fail.

An escalation from before recommendations (version 1) has none: its
answer goes to the orchestrator as words, as it always did.

**The person answers in DevHub's window only.** The board's composer is the
one door (`answerEscalation` on the Agents page's bridge); no `devhub --tell`
command and no `TellPorts` member can write an answer, and
`escalation answer` is refused by name. `service.test.ts` holds both. The
only other way a question closes as answered is DevHub's own, with the
person's words to an agent of its task (below): no command reaches it
(`escalation resolve` is refused by name too).

**When the person writes to an agent directly.** When the person's own
composer sets working an agent the orchestrator is responsible for — a
**managed** one, or one **bound to an open task**, whether or not a question
is open — the orchestrator is told (`task.human_direct`, with what they
wrote). It is the person's decision, given past the orchestrator, and the
message says what to tidy up (`directTidyLines`):

- **The escalations: DevHub closes them.** Every open escalation of the
  agent's task is closed at once (when the burst below is told), without
  waiting for the orchestrator: the person talked past it, so it is taken
  as stale. The message says which (`- esc=12, esc=15 は人の直接の会話で閉じた
(古くなった前提。…)。まだ人に決めてもらうことがあれば、… 新しい escalation
new --task 7 で聞き直す`): a question that still needs the person is a new,
  self-contained escalation.
- **The task.** Its memo (the next step) and status follow the instruction;
  if the direction changed, its title and links too.
- **An agent with no task** (a managed one) is bound to the open task it
  belongs to, or given a new one.
- **The other agents of the task**: stopped or redirected where the
  instruction conflicts with what they are doing.
- **The record.** It is noted as an escalation answer is (the memo's
  決めたこと, `decisions.md` when it reaches other work).
- **Not twice.** The agent has it already: the orchestrator does not send it
  again.

Which agents: the orchestrator itself, an agent that is neither managed nor
bound to an open task, and a maintenance turn (below) tell nothing. **A
burst is one message**: the person's messages to one agent are gathered
until 10 seconds pass with no more (`DIRECT_QUIET_MS`), at most 30 seconds
after the first (`DIRECT_BURST_MS`), and go as one `task.human_direct` with
every text in the order sent (`personMessages`: the person's messages from
the one that started the burst on, so messages queued into one turn are
all there; each is told once). Then it goes as the person's words always
do: at once, as its own message, never held — off and saving included.

**Settled by the person directly.** Such an escalation is closed as
**answered** — by the person, with their own words — never as withdrawn
(`resolveEscalation`, `OrchestratorService.#closeDirectly`):
`answer.markdown` is what they told the agent, as DevHub read it off that
agent's conversation (when it could not be read, where to read it:
`agent read A --since E`), and `answer.direct` says so (`agentId`, its
`sentAt`, `note: 人の直接の会話で閉じた (古くなった前提)`). An agent is on one
open task (binding moves it), so the questions closed are that task's only.
Its task goes 処理中, as an answer leaves it, and the escalations leave the
board as answered ones do (state `answered`); `escalation show` heads one
`settled by the person directly … what they told agent=…`. The
orchestrator's `agent wait --any` does not owe them: the message says it. An
answer kept before `direct` existed reads exactly as it did, so the decision
memory (`escalation list --state answered`, decisions.md) reads both alike.

**The person writing to the orchestrator itself** closes only the
escalations their words name explicitly — `esc=12` or `devhub:escalation/12`
(`escalationsNamed`; a bare `#12` is as likely an Issue) — the same way,
with `agentId` the orchestrator's, and tells nothing (it has their words
already). Anything else written to it closes nothing: there is no clear set
of related questions.

**A maintenance turn is not work.** A turn that only compacts the
conversation — DevHub's keep-warm `/compact` just before the prompt cache
goes cold (`CacheKeeper`, sent with origin `auto-compact`), or a `/compact`
the person typed — tells no `task.human_direct`, does not move a 待機 task
to 処理中, does not count as working for the invariant, and does not notify
"finished". It is recognised by what started the turn, never by how long it
ran: one predicate, `isMaintenanceTurn` (`model/conversation.ts`), reads the
last top-level message since the last turn's end (a `/compact` command
entry, echoed or drawn at the turn's end), else the oldest message written
and not yet taken (Claude prints no echo of `/compact`, and the turn runs
from its write). The round carries it as the agent's `maintenance`, and
every watcher of work reads the agent at the status it had before such a
turn (`workStatus`). A real turn right after one still counts, with or
without an idle seen between. A compaction the CLI does by itself inside a
turn (Claude's `compacting` / `compact_boundary`, Codex's
`contextCompaction`) is part of that turn: whatever started the turn
decides. DevHub's resume after a usage limit (`after-limit`) is work.

**Neither is a restore or a resume.** Two working spells look like work and
are not, and are read as maintenance too (`maintenance` on the round):

- **The CLI started again on its session** — `/resume`, Restart Session,
  `agent resume` and Reopen Closed on a session, a wake from sleep, the
  start-up of a rewind — runs a `rewinding` turn until the new CLI answers
  its greeting (`conversationStatus` says `working`, for the spinner).
  `isMaintenanceTurn` is true for it.
- **The past read again after a restart of DevHub.** Attaching again, a GUI
  agent's conversation replays its journal from 0 (`AgentConversation`),
  and its old turns run again on the way: working, then idle. Until it has
  read as far as the journal was long when it attached (`journalSize`, an
  `in.log` already there being what says it is a re-attach), its reading
  is `restoring`, and that is maintenance.

So none of them moves a task, counts as working for the invariant or
notifies "finished" — and none raises the unread mark: `setAgentStatus`
raises it only when a working spell that was work ends (`AppModel`), so an
agent's read or unread state, kept in `state.json` with it, is what it was
before the restart or the resume. An agent first seen during one has no
status to go back to: it is read as `unknown`, and going on from there is
not going back to work either.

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
orchestrator's own folder in the Terminal tab); one in no open Workspace
opens in the Orchestrator's own Neovim — the `devhub-nvim` window of the
Orchestrator row's Workspace — in the Terminal tab (`openOrchestratorFile`). Its right-click menu, and
every other link's, is the conversation's (`docs/agent-gui.md`, "A link's
right-click menu"), the task's and question's URL chips included.

**Typesetting.** The task view is typeset as a GUI conversation is: the
small space between Japanese and Latin letters or digits (`text-autospace`)
and trimmed full-width punctuation (`text-spacing-trim`), on the thread, the
memo, the request, the quick replies and the answer box —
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
Each is copied into the escalation's folder and the question ends with a
`## 添付` section: each picture under its caption (or its name); `escalation
show` lists them, and the question's card takes its thumbnail from it. The task view
draws that section the way a conversation draws the pictures attached to a
message: a row of thumbnails under the body, each with its caption under it,
opening whole in place on a click or Return and large in the lightbox from its
right-click menu (or Shift+F10), which also copies and saves it
(`model/escalationAttachments.ts`; a section in any other shape is drawn as
Markdown).

**From a worker.** The orchestrator never does hands-on work, so the
screenshot is a worker's. `devhub --tell attachment add FILE[=CAPTION]...`
keeps it in a shared store, `<userData>/devhub/attachments/<id>/`, and
prints an id (`att-1a2b3c4d`, kept 14 days); the worker puts the id in its
report, and the orchestrator attaches it with `--attach att-1a2b3c4d` (a
caption given there replaces the stored one)
(`main/orchestrator/attachments.ts`). _Why a store by id, not workers
attaching to escalations_: the worker usually takes the screenshot before
the escalation exists, and the orchestrator is the one writing it, so a
handle that outlives the worker's turn (and its worktree) and that any
`--tell` can name is the simplest thing that works in both orders; the
escalation stays one author's, written whole. _Why the bytes go over the
socket_: a worker on a host has its file on the host; the command is the
one thing that runs there and can read it. The `/devhub` skill tells every
agent how.

### Links: `devhub:`

A `--link` can say what it is: `--link URL=LABEL` (or `'URL LABEL'`, needed
when the URL has a `?`: a query's `=` is the URL's). The label is kept by
the link (`linkLabels`) and drawn on its chip, with the short form
(`PR pay#1234`) beside it. `task link` takes labels too, and relabels
a link already there.

A task or an escalation (and any agent, in chat) links to places inside DevHub the way
it links to a web page: in `--link`, or as a Markdown link in a body or an
answer. The syntax is `model/devhubLink.ts`'s, each segment percent-encoded
as a URI component (`/` in a path excepted, `:` in a path as `%3A`):

| link                                               | goes to                                                             |
| -------------------------------------------------- | ------------------------------------------------------------------- |
| `devhub:agent/<id or 4+ prefix>`                   | the agent (`select_context`)                                        |
| `devhub:workspace/<id or name>`                    | the workspace (`select_context`)                                    |
| `devhub:file/<path without its leading />[:L[:C]]` | the file, in the editor of the open workspace whose folder holds it |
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

`escalation new`, `task new` and `task link` check every `devhub:` link, in
`--link` and in the body: one that does not parse, or names nothing open (a
file outside every open workspace, or not there), refuses the command with
the forms that are valid. A `--link` is stored canonically.

They are drawn as compact chips — a glyph per kind and the place's live name
from the snapshot: the agent's display name and status mark, the workspace's
name, the file's basename and `:line`, `#12` and the task's title — on
a hairline pill, unlike an underlined link out. A click is an explicit move
(`reason: "explicit"`, a place in Back and Forward at once) through the
intents the window has — `select_context`, the open-file routing
(`openLinkedFile`, which opens only a file inside the workspace named), the
board's reading view, as one move that selects the row with the task
open (`show_orchestrator_view`), so the link is one entry — and never reaches the system browser (main's
`openExternalUrl` refuses a `devhub:` URL). A link whose target is gone is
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

### Writing an escalation: it stands on its own

The person reads escalations, not the orchestrator's chat (the charter's 8),
and reads each one cold and alone: they may not know the task, its history
or where it stands, and the window shows them no past question or answer.
So each escalation says, in itself, what is to be decided with the
background needed for it (restated, even what an earlier question or the
task already said), the options and what each leads to, and the
orchestrator's recommendation — and never points outside itself as if the
reader had been there (「前回の件」, 「先ほどの」, 「上記タスクで」). "Can I
merge PR 1234?" assumes every bit of context it leaves out. So the body has named sections
(`model/escalationBrief.ts`):

| section               | what                                                                      | required |
| --------------------- | ------------------------------------------------------------------------- | -------- |
| `## 背景`             | what this is about, all a newcomer needs (warned of when absent)          |          |
| `## やったこと`       | what was done and found                                                   |          |
| `## 決めてほしいこと` | the one decision, as a question, its options and what each leads to       | yes      |
| `## 人に聞く理由`     | why it is not the orchestrator's: what cannot be undone or reaches others | yes      |
| `## 推奨`             | the recommended choice, and why (warned of when absent)                   |          |
| `## 確認方法`         | a URL to try, screenshots (`--attach`), PR and Issue URLs, a diff summary |          |

**It is enforced, not only stated.** `escalation new` refuses, with every problem at once
and the template: a body without `## 決めてほしいこと` (also read as
確認してほしいこと, 判断してほしいこと, Decision needed; any heading level,
not inside code); a body without `## 人に聞く理由` (自分で決めない
理由, Why I'm asking), or one whose reason names nothing — empty, a few
characters, or a stock phrase such as 念のため, 確認のため, 人の判断が必要,
just in case (`genericReason`) — the refusal saying what a reason names:
what cannot be undone, destroys or reaches others, or why the decision is
the person's own, and that a choice which can be corrected later is not
asked at all (the charter's 7); a `#12`, `PR 1234` or `Issue 56` in the body that no
URL in it or in `--link` points at (`/pull/1234`, `/issues/56`,
`devhub:escalation/12`, `devhub:task/12`); and a title that refers to anything by number —
the title says the decision in words, the number is a chip.

**And warned of, where it cannot be sure** (`briefWarnings`): the
escalation is raised, and the command's answer ends with a `Warning:` for
a body with no `## 背景` (Background) or no `## 推奨` (おすすめ,
Recommendation), and for words that point outside the brief — 前回, 先ほど,
先程, さっき, 例の件, 上記のタスク / 上記の件 / 上記の質問, 以前の質問 /
前の回答, as discussed earlier, previous escalation (not inside code; 上記
alone is not, since 「上記の案 A」 points inside). The orchestrator withdraws it
and asks again in full, or leaves it. The question's card on 質問 shows
the decision's first line in place of the body's first line.

### The screen: 質問, ターミナル, グラフ

The left pane has three tabs, each a page; the orchestrator agent's own
conversation is beside them on the right, whichever is shown
(`shell/agents/OrchestratorScreen.tsx`):

1. **質問** (the default) — **the open questions to the person, and nothing
   else**: one card per open escalation, the oldest first, each with its
   task's number and title, how long it has waited, the decision it asks
   (the first line of `## 決めてほしいこと`), its first picture as a
   thumbnail, its recommendation (`推奨: …`, the whole of what "yes" does in
   the tooltip), its choices count, and — for one whose "yes" cannot be
   undone — 元に戻せない, drawn prominently (the danger's hairline down its
   edge). With none open it says so. The work in progress is the
   orchestrator's, and the グラフ tab shows it: there are no lanes of
   tasks.
2. **ターミナル** — the orchestrator's folder's terminal, below.
3. **グラフ** — **the plan drawn as a diagram** (`planGraph.ts`): every
   open task and every gate not met, as nodes, with a line from each to
   what comes after it; done tasks and met gates are gone from it.
   - **Layers.** The top row is the roots — what can be worked on now: a
     runnable task, a gate being waited on — and the unplaced tasks,
     after them. Below each node are the nodes that depend on it; each node
     sits at the layer of its **longest path from a root**, so a join sits
     below the deeper of what it waits on. In a layer the nodes are ordered
     by the **barycenter** of what they hang from (a sweep down, one up,
     one down again), which keeps lines from crossing needlessly. A plan
     wider than the pane is drawn smaller to fit it, down to 55%; past
     that, and deeper than the pane, it scrolls.
   - **A node at a glance.** Its number and title; its state, as a word and
     the ink of its left edge — 回答待ち (an open question, the accent),
     作業中 (an agent at work, the working colour), 実行可 (runnable,
     nobody on it), 待機 (something before it is not satisfied); its flags
     — 停滞 (the deepest stalled node of a chain: "The plan"), 間に合わない
     or 期限超過 (late or overdue, in the danger's colour, with a danger
     outline), 遅れ気味 (behind) and 未配置 (unplaced, as warnings); and its
     deadline or latest finish with how far off. **A gate** is a pill on no
     ground (it is not work): its conditions, `by` its satisfier, when it
     is expected, 停滞 past that.
   - **A task node is a button**: clicking it (or Enter on it, in the tab
     order like every card) opens its task as a question card does. A gate
     is not a place to go, and is not a button.

**A task, opened.** Clicking a question, or a task node, opens the task in
place over the page: its title and status, its links and agents (a click
shows that agent, to talk to it directly; beside it, a folder and its
Workspace's name selects that Workspace), what it waits on and its deadline,
its memo, the person's request, whether it may be stale, then **each open
question** in full — drawn by the GUI conversation's own Markdown renderer
(code, tables, KaTeX math, Mermaid, SVG, Vega-Lite — whatever a chat answer
can show) — each with its own composer under it: free Markdown, ⌘Return
sends, and the question's options as quick replies, the recommendation's
first (「はい (推奨どおり)」 when it names no option). Only the open questions
are drawn: an answered or withdrawn one is not shown anywhere (each open
question stands on its own, so none needs the past to be read). Esc (in a
composer, while it is empty), its ‹ or the mouse's Back button goes back to
the page it was opened from; Forward opens again what Back left. A page and
a task are two pages of one stack: opening one pushes it in from the right
and going back reverses it (220 ms, transform and opacity only; under Reduce
Motion an instant swap). The left pane's width is the layout's and never
changes with what it shows — a wide code block or diagram scrolls or scales
inside it. Focus goes to the first composer (or the task) on open and back
to what opened it on return. Sending an answer (⌘Return, the send button or
a quick reply) goes back the same way when no question is left open on the
task — on 質問, with focus on the next question, or, with none left, where
this one was; a send that fails stays, with the error and the draft. Enter
on 質問 with nothing focused opens the oldest question. Jumping to an agent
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
open is a place in Back and Forward of its own (`{ kind: "task", id, from?:
"graph" }`, `model/orchestratorView.ts`): opening one is an entry, Back from
it is the page as it was left — its scroll included — and its ‹ is "up to
the page", which is Back when it was opened from that page
(`docs/window-and-pages.md`, Back and Forward). Each tab is a place too
(`board`, `terminal`, `graph`). This is kept for the session only; a restart
starts on 質問.

### ターミナル: the orchestrator's terminal

The left pane's second tab, 質問 | ターミナル | グラフ (質問 is the default; the
choice is kept for the session), is the terminal of the Orchestrator row's
Workspace — its `ws-` tmux session, the very terminal page
(`pane.html#ws:<id>`) that is the Workspace's editor area — laid by main over
the board's body, under the tabs, left of the orchestrator agent's pane
(`LayoutState.boardTerminal`, `boardTerminalRect` in
`main/shell/windowLayout.ts`; the header is 38px in both). So everything a
Workspace's terminal does it does here: tmux control mode, the Neovim GUI
drawn over its panes, `devhub <file>`, copy, links.

- **Which session.** The Workspace's, not one of its own: that session's
  `devhub-nvim` window is where `devhub <file>` opens a file in the
  orchestrator's folder, so a file sent to the tab is in the tab. While no
  Workspace is the row's yet (no orchestrator has run, the folder was never
  opened), choosing the tab opens `[orchestrator] root` unselected — made if
  it is missing, as Start makes it — which is the Workspace the row is anyway;
  the tab says it is opening the folder until it is there.
- **What lands there.** `devhub <file>` inside the root (from the tab's own
  shell, the orchestrator agent, anything), a `devhub:file` link to a file
  there, a path in a task or escalation found in the orchestrator's folder,
  and a path in one that no open Workspace holds (the Orchestrator's own
  Neovim opens it by its absolute path). Each selects the row on this tab as
  a deliberate move — a place in Back and Forward at once — and puts the keys
  in the Neovim. A helper agent's `devhub <file>` still opens beside that
  agent, as any Agent's does.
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
  with its windows, scrollback and `devhub-nvim` Neovim where they were.

The Files tab that used to be here (a read-only tree of the folder, with a
file pushed over it and エディタで開く) is gone: the folder is a terminal
away, and its files open in the one Neovim there is.

### 待機: waiting in the plan

A task is 待機 when the plan says so ("The plan"): a predecessor not done,
or a gate before it not met. Nothing parks a task by hand. On the screen it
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

### May be stale: DevHub's own re-check

DevHub marks an open task **may be stale** by itself, with no tokens, from
what it already reads (`main/orchestrator/staleness.ts`, worked out on every
reading of the invariant and before each review):

| reason                                 | read off                                                                                                                                      |
| -------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------- |
| a linked pull request merged or closed | a link of the task is a pull request DevHub has read — GitHub's items, or a bound agent's Workspace pull request — and it is merged or closed |
| a linked Issue closed                  | the same, for an Issue                                                                                                                        |

- **Where the items come from.** The GitHub poll reads by URL the Issues and
  pull requests the open tasks link (`taskItemLinks`, in the same request
  as the population), so a merged one is seen within a poll.
- **Shown quietly.** The reasons under the title in the task's own view; `mayBeStale` (since
  when, the reasons) on its `TaskWire`; `may be stale: …` under it in
  `devhub --tell board` and `task show`. It only marks: the task is not
  changed.
- **Said once, as one event** (`task.obsolete`): the mark and the event are
  one thing. When an item a task links was seen open and is now closed or
  merged, the orchestrator is told at once in every mode — off too, where
  the linked items are still read every 20 minutes — to verify, then
  `task done T --note` (its open questions are withdrawn with it), withdraw
  only the question that no longer stands, or write in the memo why the
  task is still needed. Once per item closing; `allDone` when every item it
  links is closed now. One already closed when DevHub first read it (a
  link to a closed item, or its first reading) is told once too,
  `firstRead`, with the next batch (held while off: it says nothing new, so
  it is not worth a turn of its own). What was told — task, item and the
  closed state — is kept in `orchestrator-tasks.json` (`obsoleteTold`, next
  to `reviewedAt`), so a restart does not tell it again, whatever the
  orchestrator decided (a task kept open is not re-asked). An item seen
  open again is forgotten, so a reopen and a close again is told; an entry
  goes with its task when it is done, and with its link when unlinked. Nothing re-checks it on a clock: the mark stays on the
  board, and the daily review lists it.
- **What else is read locally, and where it goes.** An agent that stopped,
  or a task left with none, is `needs_action` (`idle`, `no_agent`), said on
  its edge and once more after `needs_action_reminder`; a gate whose
  condition is met frees what waits on it, said as `task.runnable`; the
  plan's own nudges are `needs_action` too ("The plan"). None of it waits
  for a review.
- **The review re-checks the rest.** The `triage` line is followed by one
  indented line per open task — `task=12「…」 処理中 — 古いかも: PR acme/pay#12
はマージ済み` — and asks the orchestrator to confirm each still holds,
  and to complete it, relink it, or keep it with a reason in its memo
  (charter section 8). One already marked when the last review went says
  `(前回の triage から: この triage で解決する)` and is to be resolved in that
  review.

## Managed agents

Every agent carries one flag: **managed by the orchestrator** or not
(`Agent.managed`, a field of its own, not a metadata pair). Only a managed
agent is held to the invariant and said as `needs_action`; the orchestrator
agent itself never is. The flag is set where the agent starts:

- `devhub --tell agent new` and `devhub --tell issue assign` take
  `--managed` or `--unmanaged`, required: a call with neither does nothing
  and says both (`--editor-only` starts no agent and takes neither).
- `agent manage A` / `agent unmanage A` change it later (`agent manage`
  refuses the orchestrator).
- What a person starts in the window — New Agent (`Cmd+Q c`), the Assign
  Issue sheet — is not managed.
- **The person hands an existing agent over** from its row's menu,
  **Manage with Orchestrator** (**Stop Managing** on a managed one), where
  a Workspace's is, ahead of Copy Link; or `Cmd+Q Shift+M` with the agent
  selected (`toggle_workspace_managed`: the selected agent, else its
  Workspace, the small thing first as `Cmd+Q X`; in the palette as "Manage
  the selected Agent or workspace with the Orchestrator, or stop managing
  it"). Neither is ever offered on the orchestrator agent itself, and main
  refuses it too. The flag moves as `agent manage` moves it — the agent's
  Workspace goes under management with it — and the orchestrator is told
  (below).

**Handing over is a takeover, not a flag.** `agent manage` is the
orchestrator's own word and tells it nothing; a managed agent with no task
would only show up as `no_task` on the next batch. So the window's
Manage with Orchestrator sends the orchestrator **`agent_managed`**, a
message of its own, at once — the person's act, delivered like their words
(not inside `event_prompt`, not held by saving or by a turn):

    人がエージェント agent=a1b2c3d4 (API fix, ws=web, branch=fix/login) をあなたの管理下に移しました。devhub:agent/a1b2c3d4-…
    状態: idle。人からの最後の依頼:「ログインの 500 を直して」。どのタスクにも紐づいていません。
    引き取ってください: 中身を devhub --tell agent read a1b2c3d4 で確かめ、合う開いたタスクがあれば devhub --tell task bind <タスク> a1b2c3d4、なければ devhub --tell task new --title … --status in_progress で作って task bind a1b2c3d4 し、次の一手を決める。

— its name, Workspace and branch, its link, its status, the person's last
message to it (`agent read`'s, cut at 200 characters) and the task it is
bound to, if any. Off, or with no orchestrator, it is dropped: the agent is
`no_task` on the board, and said so when the mode goes on or one starts.

**Stop Managing** sends **`agent_unmanaged`** the same way: the agent is the
person's again — not to be sent to or resumed — and, when it is bound to a
task, `task unbind T A` and a decision about the task (another agent,
待機, or done). A task's bound agents count for `idle` whether or not they
are managed, so this one is never dropped: it goes at once in every mode,
off included (what the person did, `by_person`); with no orchestrator it
waits until one runs, and is dropped as stale if the agent was handed over
again meanwhile (`OrchestratorService.handedOver`,
`AppController.handAgentOver`).

The same flag is said of Workspaces (`workspace manage W` / `workspace
unmanage W`, the row's Manage with Orchestrator / Stop Managing): an agent
put under management puts its Workspace there too, and that is what draws
the Workspace under the Orchestrator row ("The orchestrator's work in the
Sidebar", above). `workspaces` says `managed`.

It is kept with the agent in `state.json`, and under its CLI session in
`session-meta.json` with its metadata, so a restart, `agent resume`, Reopen
Closed and `/resume` keep it. `agents` and `sessions` say `managed`,
`agent status` (and `--json` `managed`) too.

**In the Sidebar**, a managed Agent's row outside the Orchestrator row's
group — in Scratch, which is never managed itself — wears a pale wash of the
accent —
the orchestrator's colour — over its whole width (`.agent-row.is-managed`,
`--managed-tint`, light and dark), so the agents the person started
themselves are the plain rows at a glance; hover still shows through it and a
selected row is the selection fill alone. The tooltip says it in words
("Managed by the orchestrator"). Under the Orchestrator row (above) there is
no wash: the place says it. An Agent row also carries small marks after
its words (`AgentMarks`, off the board's `agentStates`), each said in words in
the row's tooltip:

- an hourglass — bound to a 待機 task ("Task #12 (待機): <title>");
- a warning (△), in the waiting ink — managed and needing action: its task
  is 処理中 with nobody moving it, or it is bound to no task ("Needs action:
  <clause>").

So "stopped and fine" (hourglass) and "stopped and missed" (△) look
different at a glance. The tooltip also names the task it is bound to and
its status.

## The invariant

DevHub states one invariant, about tasks, and reports what breaks it
(`main/orchestrator/invariant.ts`); what the orchestrator does about it is
the orchestrator's.

**Every open task** is settled in exactly one way:

- **回答待ち** — an escalation on it is open: it waits for the person;
- **待機** — parked by the orchestrator on purpose, with what it waits for;
- **処理中**, and one of its bound agents is at work (`working` or
  `background`, not stopping; a maintenance turn is not work).

Otherwise it **needs action** (要対応, the flag on the task): `no_agent` (処理中
with no bound agent open) or `idle` (its bound agents all stopped).

**Work outside tasks** is said so that it gets one:

- **a managed agent** (the orchestrator is never one) bound to no open task:
  `no_task`, whatever it is doing. The charter asks the orchestrator to give
  it a task (`task new`, `task bind`), or to stop it once it has asked the
  agent about unpushed work;
- **an item of the population** that no open task links: `no_task`. The
  population is every open **item** of the registered Projects
  (`[orchestrator.github] projects`) assigned to the viewer — an Issue card
  or a pull request card, one thing here (another person's pull request the
  viewer is assigned to review included); an item on several Projects is one
  item, with a lane on each. **With no Project registered the population is
  empty** (`orchestrator status` says so). An item an unmanaged agent was
  started on (its meta `issue=` names it: the window's Assign Issue writes
  it) is the person's own, and left out. A task links an item by its URL,
  whatever follows the number (`/pull/9/files` is `/pull/9`).

While the population is not known — GitHub not polled, or its search not
read in full yet — no item is said; tasks and agents still are.

There is nothing to keep: a managed agent the orchestrator means to leave
as it is gets a task, placed in the plan behind what it waits for (a gate
with its satisfier). `agent keep` is gone, and refused by name.

What breaks it now is in `devhub --tell board` (`needs action (N):`,
`--json` `needsAction`: each subject's line, the clause, since when), on
the screen (the △ on a task's view and its agents' rows), and each agent's standing in
`agent status` (`invariant`: settled, or the clause it or its task fails;
the task it is bound to).

### Work with no Issue yet

Some work comes before its Issue: reading error logs to find out what to
write in one. It is a task with no link yet, with a worktree and an agent
bound to it like any other, and the Issue is linked once there is one.

```sh
devhub --tell workspace open ~/src/app --worktree investigate-api-500s
devhub --tell task new --title "API 500 エラーの調査" --status in_progress   # task=12
devhub --tell agent new --workspace ~/src/app_investigate-api-500s --profile claude --gui \
    --managed --task 12 --meta parent=<orchestrator> --prompt -
# … the agent investigates, and files the Issue (gh issue create) …
devhub --tell task link 12 https://github.com/acme/app/issues/130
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
- **The folder is `<repo>_<branch>`** (`branchWorktreeDirectory`, `/` and
  other awkward characters as `-`), beside the Issues' `<repo>_<N>`. A
  branch whose name carries an Issue number (`feature/123-x`, `#123`) is
  that Issue's work and goes in `<repo>_123`, as before.
- **A task with no link is settled like any other** — its agent working, or
  the task parked or asking — so investigating is never a stray to be
  closed. _Why a task and not a marker on the agent_ (the `issue=pending`
  of before): the task is where the work is tracked anyway; linking the
  Issue later is `task link`, and the agent, its sessions and its memo stay
  where they were.
- **Linked later**, the Issue just filed and not on a registered Project yet
  is simply not in the population; the task is settled by its status, as
  before.
- **The branch is not renamed when the Issue is linked.** _Why_: the agent
  is working in it — its shell, its CLI session's folder, maybe a pushed
  branch with a pull request — and the folder cannot follow a rename
  without moving the agent; the Orchestrator links by the task, never by
  the branch. If the team names branches by Issue, the agent renames it
  itself (`git branch -m 130-api-500s`) before pushing.

### `status`: one subject's whole state, in one call

A line never carries state. What a subject is now is one call, `devhub
--tell [--json] status <subject>`, the subject being what a line names it
by: a task (`task=12`, or `#12`), an item (`acme/app#123` — an Issue's or a
pull request's number alike — or its URL) or an agent (its id, a 4+ prefix,
or its name). Built from the reading the invariant was just made from
(`OrchestratorService.status`), never fetched for the call:

- **a task**: the task as the board has it (status, links, agents, memo,
  wait, questions and answers, may be stale), the clause it fails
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
$ devhub --tell --json status task=12
{ "subject": "task",
  "task": { "id": 12, "title": "設定画面のレビュー対応", "status": "in_progress",
            "links": ["https://github.com/acme/app/pull/9"], "agents": [{ "agentId": "a1b2c3d4-…", … }],
            "memo": { "text": "CI が通ったらレビュー依頼", "at": … }, "escalations": [], … },
  "needsAction": { "clause": "idle", "line": "task=12「設定画面のレビュー対応」 ws=web — idle",
                   "since": … },
  "items": [{ "kind": "pr", "ref": "pr=acme/app#9", "state": "open", "assigned": true, "inPopulation": true,
              "projects": [{ "project": "acme/7", "lane": "Review" }],
              "pull": { "number": 9, "state": "open", "review": "changes_requested", "unresolved": 2, "checks": "failing" } }],
  "agents": [{ "id": "a1b2c3d4-…", "name": "PR 9 review", "ws": "web", "status": "idle", "managed": true,
               "needsAction": "idle" }] }
```

An item DevHub has not read (on no registered Project, linked by no task)
is refused with what it does read.

## Events

Events are how DevHub tells the orchestrator something needs it. Every
source calls one dispatcher (`main/orchestrator/events.ts`), which filters
and batches them, renders `[orchestrator] event_prompt` around them and
queues the message for the orchestrator agent as an ordinary message from the
person — the same queue `devhub --tell agent send` uses. **The person's
words are the exception**: they go at once, as they were typed (below).

A line says **why a subject needs the orchestrator now**, not what happened
to it and not its state: the subject (the ids the next command takes) and a
short code — the invariant's clause it fails, which wait may be ready —
never facts, contents or a suggestion. A subject's state is one call,
`devhub --tell status` (above); details (which check failed and why, what a
review comment says, a CI log) are fetched by the agent responsible for the
work, with its own tools (`gh`), not by the orchestrator.

### The event types

| type                   | when                                                                                                                                                                                                                                                                                                              | example                                                                                                                                                                                   |
| ---------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `init`                 | the orchestrator has just started (or restarted)                                                                                                                                                                                                                                                                  | `[init] — オーケストレーターが起動しました。devhub --tell board で現状を確認`                                                                                                             |
| `escalation_answered`  | the person answered an escalation ("yes" on a premise that holds: `推奨どおりに進める …` after their words, with what DevHub carried out). Sent at once, as its own message: the person's words — to a fork of the orchestrator's session, which handles it, the router getting its summary ("Forked deliveries") | `esc=12 「承認する」`: the id and the words, nothing else (the task and the question: `escalation show 12`)                                                                               |
| `task.human_direct`    | the person wrote from its own composer to a managed agent, or one bound to an open task, and it went working. A burst is one; sent as its own message, with what to tidy up                                                                                                                                       | `task=7 agent=a1b2c3d4 に人が直接送ったメッセージ:`, what they wrote, then `整理してください (人の判断です。…):` and its lines                                                            |
| `needs_action`         | a task, a managed agent, an item of the population or a node of the plan (unplaced, behind, scope_conflict, stalled: "The plan") starts breaking the invariant, or its clause changes: once per edge, and once more after `needs_action_reminder` (6h) of standing as told — never on every delivery              | `[needs_action] task=7「本番DB移行」 ws=web — idle`, `[needs_action] agent=ab12cd34 (API fix) ws=web — no_task`, `[needs_action] issue=acme/web#123 — no_task`                            |
| `task.runnable`        | a task waiting in the plan is runnable: the last of its predecessors was satisfied (a task done, a gate met). Once per crossing; dropped if it is not runnable when it goes                                                                                                                                       | `[task.runnable] task=13「UI」 — 実行できる: task=12 完了。担当を付けて進める (agent new --task 13 / agent resume task=13)`                                                               |
| `escalation_withdrawn` | the person answered "yes" on a premise that had moved: nothing was carried out, DevHub withdrew it. Sent at once, as its own message                                                                                                                                                                              | `esc=12 に人が「はい」と答えましたが、聞いたときから前提が変わっていたので実行せず DevHub が取り下げました: task=7 が変わった (rev 3 → 5)。…`                                             |
| `task.integration`     | DevHub made an integration task for a reported merge conflict (`task conflict`), owned by an agent                                                                                                                                                                                                                | `[task.integration] task=15「統合: #12 と #13 のマージ衝突」 agent=a1b2c3d4 — task=12 と task=13 のマージ衝突を統合するタスクを作りました …`                                              |
| `task.obsolete`        | an Issue an open task links closed, or a pull request it links merged or closed (once per item closing, also for one closed when first read, `firstRead`). Seen happen it is never held: off included, alone                                                                                                      | `[task.obsolete] task=7「ログイン修正」 — もう要らないかもしれません: Issue acme/web#123 がクローズされた (リンクしたものはすべて閉じた)。devhub --tell --json status task=7 で確かめ、…` |
| `usage.threshold`      | a plan window's use crossed one of `usage_thresholds` upward (once per threshold per window period; dropped if the window reset first)                                                                                                                                                                            | `[usage.threshold] cli=claude window=5-hour pct=82 resets=19:20 — 5時間枠が80%を超えました`                                                                                               |
| `triage`               | the review: re-check the open tasks (listed under it, the maybe-stale ones with why), at most once per `review_interval` (a day; `off`: never) — see "Review"                                                                                                                                                     | `[triage] — 見直し: …` and, on the lines under it, `  task=12「…」 処理中 — 古いかも: PR acme/pay#12 はマージ済み`                                                                        |
| `request`              | the person sent a request from the board's + (it is a task already, for the orchestrator to place in the plan). Sent at once, as its own message: the person's words                                                                                                                                              | `task=3 人からの依頼 (…):` and, on the next line, what they wrote                                                                                                                         |
| `agent_managed`        | the person handed an existing agent to the orchestrator from the window (Manage with Orchestrator, `Cmd+Q Shift+M`). Sent at once, as its own message, in every mode (off too)                                                                                                                                    | `人がエージェント agent=a1b2c3d4 (API fix, ws=web, branch=fix/login) をあなたの管理下に移しました。devhub:agent/…` and its status, last request, task, what to do                         |
| `agent_unmanaged`      | the person took it back (Stop Managing). Sent at once, as its own message, in every mode; waits with no orchestrator                                                                                                                                                                                              | `人がエージェント agent=a1b2c3d4 (…) をあなたの管理から外しました。人が自分で進めます。…` and `task unbind` for its task                                                                  |
| `timer.elapsed`        | a `[[orchestrator.timers]]` timer, or one `orchestrator timer set` made                                                                                                                                                                                                                                           | `[timer.elapsed] sweep`                                                                                                                                                                   |
| `custom.*`             | `devhub --tell orchestrator emit --type custom.NAME --text …`                                                                                                                                                                                                                                                     | `[custom.deploy] — staging に deploy 完了`                                                                                                                                                |

The `needs_action` codes: a task's `no_agent` or `idle` (`task=` names it
by its number and title, `ws=` its first agent's Workspace); a managed
agent's `no_task` (`agent=` names it by its id's first block and name); an
item's `no_task` (`issue=` or `pr=`). Every subject is keyed on its task
where it has one: the dispatcher coalesces, logs and drops stale lines per
task.

**Why this set.** The person asked for lane changes and turn ends not to be
told, and for state over diffs. Everything the invariant covers is said as
`needs_action` (with the clause it fails; the state is `status`) or not at
all, so `github.*`, `agent.*` and `workspace.*` are emptied families: a
managed agent that stops is its task's `idle`, an item left with nobody is
`no_task`, a merged pull request meets a gate (its waiter's
`task.runnable`) or is a mark of may-be-stale. `escalation.human_direct`
is now `task.human_direct`, and the waits' `task.changed` is gone with the
waits: a task freed in the plan is `task.runnable`. What stays is what no
state shows: the person's words, a task freed, the plan's use, timers and
`custom.*`. An `[orchestrator] events` pattern that names a
removed type (`waiting.changed`, `task.changed`, `escalation.human_direct`, `agent.*`,
`github.*`, `workspace.*`, `unsettled`, …: `RETIRED_EVENT_TYPES`) loads, is
left out, and is reported once as a retired setting, the way a retired key
is.

### The person's words

`escalation_answered`, `task.human_direct` and `request` carry what the
person wrote, and are delivered **at once and as their own message** — not
batched, not inside an event line, not inside `event_prompt` — which starts
with the ids naming where it comes from and holds the person's text exactly
as typed, uncut, with no DevHub prose or template around it. The
orchestrator reads it as the person's own input: an auto-mode approval
classifier treats text quoted inside a prompt template conservatively and
may refuse the external writes the person just asked for.

The source is named by id only, never by title, to keep the message short.
An answer is one line, the escalation and the words in 「」 —
`esc=12 「承認する」` (a multi-line answer keeps its lines inside the
brackets). A quick reply picked is its own text, so it is not named again;
only words that are not the option's text exactly name it first
(`esc=12 選択肢「承認する」 「…」`), so the option and the words cannot be
confused. The task, the question and its agents are not in it:
`escalation show 12` has them, and the charter says to read them there. A
direct message names the task and the agent (`task=7 agent=a1b2c3d4 に人が直接送ったメッセージ:`;
the agent is the one that already has the words, and the tidy-up's commands
name the task), its words from the next line. Its tidy-up keeps the open
questions' titles (`esc=12「…」`): whether the words answer one is judged
from them. A request names its task (`task=3 人からの依頼 (…):`) — its title
is the request's first line, which follows anyway. Several answers are several messages; a burst of direct
messages to one agent is one message, every text in order, and after the
words, past a blank line, the tidy-up it asks for (`整理してください …`). Nothing holds them, off
included: someone answered, and the work they unblock goes on. With no
orchestrator running they wait, in order, until one starts (as a request
does). A busy orchestrator does not hold them either: the message is queued
and taken when its turn ends, like the person's composer. With
`fork_deliveries` each goes to a fork of the orchestrator's session
instead, as its first message, word for word ("Forked deliveries"). Delivering an answer is the orchestrator's reading of it
(`acknowledged`: `agent wait --any` no longer reports it).
A message whose text could not be read says so and where to read it
(`agent read A --since …`).

The person's acts on an agent — `agent_managed` and `agent_unmanaged`
("Managed agents") — go the same way: at once, as a message of their own,
in full and saving alike. Off is the difference: an agent handed over is
dropped (the board says `no_task`), one taken back waits, as a request does.

### Forked deliveries: DevHub forks the router, per delivery

`[orchestrator] fork_deliveries` (default **on**). The router rule had the
orchestrator hand each delivery to a background fork subagent (the Agent
tool's `subagent_type: "fork"`) and return. That costs a whole router turn
only to decide to fork, the subagent's completion wakes the router for a
second turn to read its summary, and both queue behind whatever the router
is doing. So DevHub forks the router's session itself, at the process
level (`main/orchestrator/forks.ts`, `AppController.startOrchestratorFork`):

- **What is forked: every delivery** — an event batch (`needs_action`,
  `task.runnable`, `task.integration`, `task.obsolete`, `triage`,
  `usage.threshold`, timers, `custom.*`), a time's line alone, the
  person's words (`escalation_answered`, `escalation_withdrawn`,
  `task.human_direct`, `request`)
  and an agent handed over or taken back (`agent_managed`,
  `agent_unmanaged`). Only `init` goes to the router itself: there is no
  conversation to fork before it.
- **How**: a GUI agent in the orchestrator's Workspace, on its profile and
  model, with `--resume <its session> --fork-session` — a new session id,
  the router's whole conversation — and the orchestrator's charter and
  `--add-dir` (`withOrchestratorSkill` is given to forks too), so its
  tools and system prompt are the router's and its first request reads the
  router's prompt cache. `--fork-session` comes last (`forkArgs`), so
  nothing takes the fork for a launch that resumed the original
  (`resumedSession`), and a fork's restart goes on with its own session
  (`withSession` drops it). Its first message is the delivery exactly as the
  router would have been sent it — the person's words first, as typed — then
  DevHub's note: it is the fork; handle this itself, without subagents
  (even when the template or the skill says to fork); `--meta parent=` is
  the router; end with a 1–3 line summary of what it decided and handed to
  whom, and a `ルーターへ: …` line only for what the router itself must act
  on; and the summaries of earlier forks the router has not been told.
- **One fork per delivery, not per line.** A batch's lines are handled
  together in one forked turn. Each fork reads the router's whole context
  once (from the cache); a fork per line would read it once per line, and
  the lines of one batch are seldom about the same task anyway.
- **Concurrency**: at most `FORK_CAP` (3) run at once, the rest wait in
  order. **One fork per subject at a time**: a delivery about a task (or an
  agent, an item) a running fork is on waits for it, and nothing later
  about it passes it; different tasks go in parallel; a triage is about
  every task, so it waits for all and holds the rest behind it. A fork
  starts only while the router is not in a turn, from a settled
  conversation.
- **In the Sidebar** the fork is a helper under the Orchestrator row (an
  agent in the orchestrator's folder), named for what it handles —
  「esc=12 の対応」, 「task=7 への直接の指示の対応」, 「イベント 3 件の対応」 —
  under 処理中 while it works, so the person can open it and watch. It is
  not managed and bound to no task, so the invariant never counts it. When
  its turn ends (seen working, then idle) DevHub reads its last message as
  the summary and **closes the row** (`stop_agent`), as a finished subagent
  leaves the router's conversation: the summary is in the router's
  context, and the session stays in the folder's past sessions to resume.
  A fork that broke before it summarised keeps its row, its transcript
  saying what happened.
- **On the Orchestrator screen** the forks are the orchestrator's
  background work, drawn as its background tasks are: a line in its
  composer's footer, above the CLI's background tasks — `⑂ 2 forks working ·
1 failed` — open while one works, folding into the line with the labels
  (`shell/agents/OrchestratorForks.tsx`, off the board's `forks`,
  `OrchestratorForkWire`). Each fork is a row in the order its delivery
  came: a tool call's glyph for its state (waiting, starting, working,
  done, failed), `⑂` and its label, what it is doing — the call it runs or
  the last line it wrote, read off its transcript at most every 2 s
  (`forkActivity`) — and how long it has run, ticking. They are pinned by
  the composer rather than put in the timeline because the router's
  conversation never has the delivery: a fork is work beside it, as a
  background subagent is, and its result comes into the timeline later, as
  a `[fork]` summary. A working fork's row opens its transcript — its own
  conversation, live, in the conversation renderer — **filling the pane**,
  as a maximized subagent does, under a header with the way back
  (← Orchestrator, or Escape; the header takes the keys); leaving the
  Orchestrator row goes back to its conversation too. A done fork's row
  opens into its summary; the last 10 that ended stay listed. A failed one
  says why, and **オーケストレーターに渡す** sends its delivery to the router
  now; untouched, it goes there by itself after 5 minutes
  (`FAILED_HOLD_MS`), so nothing waits on the person. The rows are buttons,
  in the tab order with the footer's others. The Sidebar's helper row stays:
  it is how any agent is reached and stopped, and the screen shows the
  forks beside the conversation they come from.
- **The summaries go back to the router, batched**: kept pending, carried
  in every later fork's first message (so no fork misses what another just
  decided), and told to the router as one message —
  `[fork] DevHub が fork で処理した結果の要約です …` and a
  `[fork] esc=12: …` line each — once `SUMMARY_BATCH` (8) gather, at once
  when one carries `ルーターへ:`, before anything else is sent to the
  router (so it reads them first), and when the router is seen in a turn
  of its own (the person talking to it in its composer: they are queued
  for right after it). **Never on a clock**: there was a 10-minute quiet
  flush, and it is gone — no correctness rests on it, since every later
  fork carries the pending summaries in its first message and the router
  is told before it is sent anything. The router answers 「了解」: a cheap
  turn now and then, its context growing by the summaries only.
- **A fork acts for the orchestrator**: what it opens is managed, as the
  orchestrator's own (`callerIsOrchestratorSide`), and an answer it reads
  with `escalation show` is acknowledged.
- **Not forked, delivered to the router as before** (and the router then
  forks in its conversation, as the charter's fallback says): the setting
  off; a Codex orchestrator (no `--fork-session`); one not on this Mac; no
  session yet (before its first turn); its session file missing; a fork
  that could not start; and, after its hold or at the person's word, one
  whose agent failed, or went, before it summarised. A terminal orchestrator is forked too: its session is found
  from its processes (`terminalSession`) and the fork runs headless beside
  it — but a terminal's system prompt is not stream-json's, so its fork's
  first request re-caches the conversation instead of reading it.
- **Every mode**: a delivery forks whenever it goes — the person's words in
  off too, as before; the modes decide what goes, not how.

**Why not from inside the CLI.** Claude Code has no host-side way to start
a subagent or a fork without a model turn: none of the stream-json
`control_request`s a `-p` process takes runs the Agent tool
(`side_question` cannot use tools; `send_task_message`, `stop_task` and
`start_shell_task` act on tasks that exist or run a shell), and
`fork_conversation` forks into a new Remote Control session — a local
process answers `{"forked": false, "error": "unsupported"}`.

**What it saves** (measured with `claude-haiku`, a router with a ~50k-token
context, a live stream-json router as a GUI orchestrator is, one answer):

| path                                    | requests | cache read | cache write | output |
| --------------------------------------- | -------- | ---------- | ----------- | ------ |
| router turn + its fork subagent (today) | 4        | 203,684    | 2,744       | 871    |
| DevHub's process fork                   | 1        | 50,556     | 445         | 358    |

The fork's first request read the router's whole prefix from the cache
(50,556 of 51,003 tokens): the fork keeps the prefix. A fork of a session whose
last turn came from a `-p "<prompt>"` argument (not stream-json) re-cached
the conversation, and so would a terminal orchestrator's.

### Delivery: batches, the interval, pause

- **One line per subject**, the latest statement about it replacing the
  older one (a timer is pending once). A subject is a task, an agent with
  no task, an item with no task, a timer, a usage window, a custom type and
  text.
- **At most once per `[orchestrator] delivery_interval`** (default `5m`) a
  batch goes, as one message: `{EVENT}` the lines (at most
  `MAX_DELIVERY_LINES`, 50, and a last line counting the rest),
  `{EVENT_JSON}` the same as JSON when the template has it; `init_prompt`
  for a batch carrying `init`. The first batch after a quiet spell goes at
  once (after a 300 ms window).
- **Timers go on time** (`[[orchestrator.timers]]`, a
  `timer set` timer): each as a message of its own when it comes, not with a
  batch and not held by the interval (see "The delivery classes"). Off turns them off: one that comes due while off is dropped.
- **Held only by a foreground turn**: the orchestrator `working`, or a
  message of ours still queued for it (`busy` in the controller). Its own
  background work — shells, tasks, subagents it started (`background`) — does
  not hold a delivery: the router is never blocked by the subagents it
  started. After a delivery the next waits up to a minute to see it taken.
- **Re-read before it goes** (`relevant`): a task no longer 待機 (or waiting
  anew), a window reset below its threshold — dropped as `dropped-stale`.
- **`needs_action` is edge-triggered** (`standing`, `edgeKey`):
  `needs_action` is never pending. Every delivery reads the invariant as it
  stands then (`InvariantWatch.due`) and carries the line of a subject only
  on an **edge**: it has just started needing action, or its clause changed
  (`no_agent` → `idle`) — read off since when it has needed action and the
  clause (`InvariantWatch.edge`), so settling and coming back between two
  looks is an edge too. A subject standing as it was told is not said
  again: what goes on under it (its checks failing, its agent erroring) is
  `status`'s. After `[orchestrator] needs_action_reminder` (`6h`; `off`:
  never) of standing unchanged it is said **once more**, `(再通知: 09:12
に伝えたまま変わっていません)` after its code — one reminder per edge, never
  every batch. An edge held by a turn, the interval, off or the line cap
  stays due until it goes: every subject that enters gets at least one
  line, and the board shows its △ flag all along, at no cost. A subject
  that settled is forgotten, so its next breach is new. A delivery with
  nothing to carry is not sent. `orchestrator events` logs each line as it
  goes (`delivered`).
- **Paused** (the mode **off**: `orchestrator mode off` or `pause`, the board's Off): everything
  is held but the person's answers, their requests too, and GitHub is not
  polled; pausing sends nothing. The timers are off with it: a timer that
  comes due while off is dropped (`dropped`, reason
  `off`), never sent later. **Turning on delivers at once** (full or saving: `orchestrator
mode full`, `resume`, the board's Full or Saving): the person's held requests, each alone, then what is pending and the
  `needs_action` edges not told yet as one message — also when nothing
  was pending but a subject started needing action while off — whatever the interval, the
  orchestrator's turn or the pickup wait; the interval then counts from
  that delivery. GitHub polls again at once (the rate limit permitting),
  alongside rather than before: the standing lines are read off the last
  reading, and what the catch-up poll finds goes with the next delivery.
- **The preview** (hover or focus the mode control, or the pending count):
  a card with exactly what the next delivery would send now — the person's
  held words, each as its own message, then the batch as `event_prompt`
  renders it (pending lines, stale ones left out, then the `needs_action`
  edges not told yet) — and when it goes: now, at the
  interval's end, when the orchestrator's turn ends, or not while off;
  "Nothing to send" when nothing would. Main composes it with the delivery's
  own `composeDelivery` (`EventDispatcher.preview`, on the board as
  `nextDelivery`), reading only: nothing is marked delivered, logged or
  scheduled.
- **Kept in a log**: `orchestrator events` lists the last ones and what came
  of each (`delivered`, `pending`, `filtered`, `coalesced` into which,
  `dropped-stale`, `overflow`, `dropped` with no orchestrator, or with
  reason `off` for a timer that came due while off).

### Modes: full, saving, off

The board header's **Full · Saving · Off** control (a radio group: one tab
stop, the arrows choose), the command palette's **Orchestrator: Full**,
**Orchestrator: Saving (coalesced deliveries)** and **Orchestrator: Off**
(`orchestrator_full`, `orchestrator_saving`, `orchestrator_off`; palette only,
rebindable like every command) and `devhub --tell orchestrator mode
[full|saving|off]` all set the same mode (`main/orchestrator/mode.ts`).
`orchestrator pause` and `resume` are kept: they are `mode off` and `mode
full`. The Sidebar row's tooltip names the mode; the header shows `auto`
beside it when saving came by itself, and its card says why.

**Nothing is periodic.** Every line the orchestrator is sent is an edge —
something happened, or a subject started needing action — or a time
somebody set (a timer). The plan's own moments — a deadline falling
behind, a stall, a time gate — are computed and armed for once, never
polled ("The plan: urgency"). Each delivery costs a fork
of the orchestrator's whole context ("Forked deliveries"), so a clock that
wakes it with nothing new is the most expensive thing it can do; DevHub
reads what changed itself, at no token cost, and wakes it only then. The
modes are left to decide how bursts are coalesced and what goes while
off:

| mode       | what is delivered                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                               |
| ---------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **full**   | everything, as described above: a batch at most every `delivery_interval`, carrying what came up since the last one                                                                                                                                                                                                                                                                                                                                                                                                                             |
| **saving** | the same lines, coalesced over **3 ×** `delivery_interval` (`SAVING_INTERVAL_FACTOR`): a burst of edges is one turn. Nothing is held beyond that and nothing is dropped. What the person did goes at once, alone (`by_person`); timers and waits' times go on time, alone                                                                                                                                                                                                                                                                       |
| **off**    | **what the person did** (`by_person`: `escalation_answered`, `task.human_direct`, `request`, `agent_managed`, `agent_unmanaged`) at once, as in full; **a task seen to be no longer needed** (`task.obsolete`) at once, alone; everything else is held. GitHub is not searched; only the items the open tasks link are read, every 20 minutes (`OFF_LINKED_INTERVAL_MS`), so `task.obsolete` can fire. Timers are off: one that comes due is dropped, not sent on turning on (a time gate is the plan's: met when it comes, what it frees held) |

- **A batch** is the pending lines and the `needs_action` edges, the
  message that has the orchestrator act on its agents (or itself). The
  person's words are not batches and go at once in saving too.
- **Why 3 ×.** Saving used to hold "nudges" (the nag, items with no task)
  for an hourly triage; with `needs_action` said on its
  edges and no triage on a clock there is no nudge left to hold, so saving
  is only a longer coalescing window. Three times the interval still says
  what happened to the work within a quarter of an hour at the default 5m:
  an agent that stopped is picked up within that, and a flood (CI failing
  on every pull request at once, every agent stopping together) is one
  turn instead of three.
- **What the person did is one class, `by_person`**, never held or dropped
  in any mode: their answer, their words to an agent directly, their
  request from the board's +, an agent they handed over or took back —
  every event the window's own acts cause (the person closes no task from
  the window; a Workspace's agents are handed over one by one, as
  `agent_managed` each). They go at once, each as a message of its own.
  Only with no orchestrator running do they wait (an answer, an agent taken
  back) or go to the next start's board (an agent handed over: `no_task`;
  a request is kept on its task).
- **A task seen to be no longer needed is one class, `obsolete`**
  (`task.obsolete`, "May be stale"): with the next batch in full and
  saving, at once and alone while off. Closing a finished task costs one
  turn; leaving it open costs every later delivery.
- **GitHub is polled at its own interval** in full and saving alike (it
  costs GitHub quota, not tokens), timers fire as set, and no line is
  dropped.
- **Off at every launch.** The mode is not written anywhere — not
  `state.json`, not `orchestrator-tasks.json` — so DevHub always starts off: an
  orchestrator agent restored with its session costs nothing until the
  person turns it on. The pause was never persisted either, so nothing kept
  across launches had to stay. **Start Orchestrator** (the window's, or
  `orchestrator start`) turns an off one to full — starting one is asking it
  to work — and leaves full or saving as they are. The control works with no
  orchestrator running.

### The delivery classes

Every kind of line the dispatcher handles, explicitly
(`main/orchestrator/mode.ts`: `DELIVERY_CLASSES`, `deliveryClassOf`):

- **On time** — an explicit timer: the person's
  `[[orchestrator.timers]]` (what they have the orchestrator do on a clock,
  such as reading Slack) and a timer the orchestrator set (`orchestrator timer
set`, "re-read the thread in 30 minutes"). **Sent at its time, alone** —
  its one line in `event_prompt` as a message of its own, like the person's
  words: never batched, never held by the interval or the pickup wait, in
  full and saving alike (`onTime`). These are the only clocks left, and
  each is one somebody set on purpose. Off drops it (below).
- **By the person** — their answers, their words to an agent directly,
  their requests, an agent handed over or taken back: at once, as messages
  of their own, in every mode (`by_person`).
- **Obsolete** — a task seen to be no longer needed (`task.obsolete`):
  with the next batch; alone at once while off.
- **Batched** — everything else: with the next batch at the mode's
  interval, held while off.

| kind                               | class     | what it is                                                                                                                                 |
| ---------------------------------- | --------- | ------------------------------------------------------------------------------------------------------------------------------------------ |
| `escalation_answered`              | by person | the person's answer                                                                                                                        |
| `escalation_withdrawn`             | by person | the person's "yes" on a premise that had moved: withdrawn, nothing carried out                                                             |
| `task.human_direct`                | by person | the person wrote to a managed agent, or one bound to an open task                                                                          |
| `request`                          | by person | the person's request from the board's +                                                                                                    |
| `agent_managed`, `agent_unmanaged` | by person | the person handed an agent over, or took it back                                                                                           |
| `task.obsolete`                    | obsolete  | an item an open task links, seen open, closed or merged: the task may be done                                                              |
| `task.obsolete` `firstRead`        | batched   | an item an open task links, closed already when DevHub first read it: the may-be-stale mark, said once (kept across launches)              |
| `init`                             | batched   | the orchestrator started                                                                                                                   |
| `triage`                           | batched   | the review, at most once per `review_interval`                                                                                             |
| `needs_action`                     | batched   | a subject that has just started breaking the invariant, or whose clause changed; or its one reminder after `needs_action_reminder`         |
| `task.runnable`                    | batched   | a task waiting in the plan is runnable: its last predecessor was satisfied (said once per crossing; held while off, never dropped)         |
| `task.integration`                 | batched   | DevHub planned the integration of a reported merge conflict, owned by an agent                                                             |
| `timer.elapsed` from `timer set`   | on time   | a timer the orchestrator set itself (`source: "session"`): its own wake-up                                                                 |
| `timer.elapsed` from the settings  | on time   | one of the person's `[[orchestrator.timers]]`: what they set the orchestrator to do on a clock (reading Slack, which affects other people) |
| `usage.threshold`                  | batched   | the plan's use crossed a threshold: once per threshold per window                                                                          |
| `custom.*`                         | batched   | what a script says: not DevHub's to judge                                                                                                  |

- **Off turns the timers off.** A timer keeps its schedule while off, but
  each firing is dropped (`orchestrator events`: `dropped`, reason `off`),
  and turning on sends nothing about the ones missed: the next firing goes
  on its time — the settings' timers and `timer set`'s alike, which repeat.
  A wake-up for something outside DevHub (a Slack thread at 15:00) is
  worth little hours late, and the person turned the orchestrator off. A
  time gate is not a timer: it is met when its time comes in every mode,
  and the `task.runnable` it causes waits like everything else.
- **What the person did goes while off**, as in full (`by_person`): their
  answers and direct words, their requests, an agent handed over or taken
  back. The person is at the window, and acted; holding it would leave the
  orchestrator a step behind them.
- **A task seen to be no longer needed goes while off**, alone
  (`task.obsolete`). To see one while off, the GitHub source reads only the
  items the open tasks link (by URL, `MAX_LINKED_ITEMS` a request, the next
  ones the time after) every **20 minutes** (`OFF_LINKED_INTERVAL_MS`):
  within the half hour, at one request where full makes about thirteen
  (every 90 s). No search, no Project, no pull request details; a low rate
  limit is waited out. What it reads stands over the last search's word on
  the same item until the next complete pass. Agents' Workspace pull
  requests come from the Workspace watcher as always.

**The automatic switch.** While the mode is **full** and any plan window of
the usage readout — Claude's 5-hour or weekly, Codex's when it is read —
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
- **Why a setting.** The other percents the orchestrator reads off the
  readout are settings (`usage_thresholds`), so this one is too:
  `saving_threshold`, a whole percent from 1 to 100, in Settings ▸ General ▸
  Orchestrator, validated with every other setting; left unset it is 80
  and not written. `100` switches only on a full window.

### Review: the re-check

DevHub asks the orchestrator to re-check its open tasks — still true, still
worth doing — the ones that may be stale with why, as a `triage` event (`main/orchestrator/triage.ts`)
— **at most once per `[orchestrator] review_interval`** (default `24h`;
`off`: never), not every half hour.

- **Why rarely.** What makes a task need another look is read by DevHub,
  with no tokens, and said when it happens: a linked Issue or pull request
  closing (`task.obsolete`), an agent stopping or a task with none
  (`needs_action` edges), a gate met (`task.runnable`), a deadline behind
  or a node stalled (the plan's `needs_action`). The
  review is the catch-all for what DevHub cannot see — work made moot
  elsewhere, a plan that drifted, a Slack decision — so once a day is
  enough, at one forked turn a day against the 16 (an 8-hour day) to 48 the
  half-hourly triage cost. `off` is for a person who would rather look over the
  board by hand: the marks still stand on the board, and `task.obsolete` still
  comes.
- **When.** Counted from the last review — `reviewedAt`, kept in
  `orchestrator-tasks.json` across launches — or from the orchestrator's
  start (its `init` has it read the board), whichever is later. An
  orchestrator restored that was never reviewed is due at once. Never while
  off; one that came due while off goes with the turn-on's delivery.
  `board --json` (`triage`) says when the last went and the next is due.
- **The re-check.** Under the `triage` line, one line per open task with
  its status, the ones DevHub marks as maybe stale with why: the
  orchestrator confirms each, and completes, relinks or keeps it (see "May
  be stale"). Agents and items with no task (`board`'s needs action) are to
  be given one.

### What still wakes on a clock, and what it costs

| clock                                                                                                           | how often                                         | tokens                                                               |
| --------------------------------------------------------------------------------------------------------------- | ------------------------------------------------- | -------------------------------------------------------------------- |
| `[[orchestrator.timers]]`, `timer set`                                                                          | as the person or orchestrator set it              | one fork each: explicit, kept                                        |
| the plan's next moment (a deadline's crossing or passing, a stall, a time gate)                                 | once, at the moment computed; re-armed on change  | none of its own: what it finds is a line of the next batch           |
| the review (`triage`)                                                                                           | at most once per `review_interval` (a day)        | one fork a day; `off`: none                                          |
| a `needs_action` reminder                                                                                       | once per edge, after `needs_action_reminder` (6h) | one line, in a batch that goes anyway or alone                       |
| a fork that broke, handed to the router                                                                         | once, 5 minutes after it broke (`FAILED_HOLD_MS`) | one router turn: correctness                                         |
| the GitHub poll, `OFF_LINKED_INTERVAL_MS`, `cmd:` waits, the usage readers, the service's own look at due times | seconds to minutes                                | none: DevHub's own reads; they wake the orchestrator only on an edge |

### Requests: the board's +

The **+** in the board's header (or `Cmd+Q +`, "Orchestrator: New
Request…" in the palette, which shows the screen first) opens a small
composer under the header — the conversation's box — for asking the
orchestrator for something. ⌘Return (or 送信) sends it, Esc closes it and
gives the keyboard back to the +.

- **It makes a task at once**: a task whose title is the request's first
  line and which keeps the words as typed (`request`), a root of the plan
  (グラフ, 未配置) straight away until the orchestrator places it. There is
  no second kind of item to keep in step.
- **It is the person's words**: a `request` event, delivered at once as its
  own message (`task=3 人からの依頼 (…):` and, on the next line, the
  text as typed) — in every mode, off included (what the person did,
  `by_person`), and never by saving's gates. One sent with no orchestrator running
  waits for one, and goes once it starts, as do the ones kept from before a
  restart (a task's request without `sentAt`).
- **The orchestrator takes it from there**: `task edit` to retitle it, `task
link`, placing it in the plan (`--before`, `task deadline`, `--scope`),
  agents bound to it, `task done`.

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

**The verb.** `devhub --tell agent resume task=<T>|<agent> [--prompt
TEXT|-]` brings back the task's latest bound agent — or one of a task's
stopped agents by its id, a 4+ prefix or its name — on its latest session,
in its own folder on its own machine (an SSH host's included; a worktree
that is gone is checked out again, as for a session), through the existing
resume path: a GUI agent, its name, metadata and management given back,
bound to the task again. `--prompt` is its first message, the task's memo
after it. A session id still works as before. When it cannot, it says so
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
which start the snapshot again, keep it. It is also written down under the
agent's CLI session in `session-meta.json` (beside its metadata and
management) whenever it differs from the profile's own, and a launch that
resumes that session — `agent resume` (by session or `task=T`), the picker's
earlier sessions, Reopen Closed, Continue in GUI / in terminal — is started
on it again; the task keeps it too (`TaskAgent.model`). `agent resume
--model` is the one way to change it: a stronger model for an agent that
failed or looped on a cheaper one.

It is shown where the agent is: `agents` (`model <m>`), `agent status` (its
model, and whether it is the profile's or chosen over it; `--json`
`model` and `profileModel`), `profiles` (each Claude profile's own
`model`). In the window a quiet badge follows an agent row's words — and a
word after the agent's chip in a task's view — only when its model differs from
its profile's; the row's tooltip says `Model: <m>`. The charter (10, below)
says which model fits which work.

### Memos

Each task has one short memo: what the orchestrator means to do next with
it. It is there because, busy with everything else, the orchestrator tends
to forget what it meant to have an agent do next; it writes the memo when it
sets the work aside or hands it off, and the memo comes back to it wherever
it lists or shows that task.

```sh
devhub --tell task edit 12 --memo "CI が通ったら、人にレビュー依頼を出させる"
devhub --tell task edit 12 --clear-memo
```

- **One memo, plain text** (light Markdown at most), up to 500 characters:
  the refusal says to keep it to the next step. Setting it replaces it (`-`
  reads it from stdin); it keeps only when it was last set.
- **It flows in where the orchestrator lists or shows the task:** `board`
  puts it under the task's line, `board --json` carries it on each task,
  `task show`, `task list`, `status task=T` and `agent status` of a bound
  agent each end with it.
- **Not on every delivered line**: the charter has the subagent that
  handles a line read the task first (`status`), which carries it.
- **Passed to the agent that picks the work up.** `agent resume`, `agent new
--task` and `issue assign` with `--prompt` put the task's memo after the
  prompt, whole.
- **The person reads it on the board**, read-only, as light Markdown: on the
  card and in the task's view.
- `memo set` / `memo list` / `memo clear` are gone, and refused by name with
  `task edit`'s form.

### The sources

- **The board** (`orchestratorService.ts`): the answers, the person's direct
  words; the plan (`model/plan.ts`: gates met off what the poll reads, a
  time or a command, `task.runnable` on each crossing, its nudges, one
  timer for its next moment); and the invariant, read off every projection
  and every GitHub poll (`InvariantWatch`); a delivery carries the
  subjects that started needing action since the last (above: edges).
- **GitHub** (`githubItems.ts`): read — never written — one request per
  tick. The population is asked of GitHub directly: one search,
  `is:open assignee:@me archived:false` (100 a page; one page, as a rule),
  giving each open Issue and pull request assigned to the viewer with its
  state, assignees, for an Issue the pull requests that close it, and the
  Projects it is on (`projectItems`) with its lane (Status) on each; an item
  is in the population when one of those is a registered Project. No
  Project is read in full, so a Project of thousands of cards (Done, closed)
  costs nothing more than a small one. The first page of a **pass** also
  carries the extras: the review decision, unresolved conversations and
  checks of the open pull requests the last pass named (`nodes`, at most
  50), the items the open tasks link that the search did not give
  (`resource(url:)`, at most 20 — so a task's merged pull request or closed
  Issue is seen), and a look at each registered Project (its title, or
  that GitHub has none). Only when a pass found what its extras did not
  cover yet (at launch: the pull requests just named) does one request of
  extras alone follow it. **A pass is about one request** — a few points of
  GitHub's 5,000 an hour, at the interval's pace — and further search pages
  (rare) follow at once, one request at a time. With no Project registered
  it does not poll at all. That is what the invariant's population and facts
  are read off (`items`); it says no event itself. A complete pass waits the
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
- **The Workspaces' pull requests** (the Sidebar's repository rounds): an
  agent's facts carry its Workspace's pull request — state, review decision,
  unresolved conversations, checks — as the row's tooltip has it.
- **Timers** (`timers.ts`), **the usage readout** (`usageThresholds.ts`),
  `orchestrator emit`.

### The seam, for new events

A new event is a variant of `OrchestratorEvent`, its line in `linePartsOf`,
its subject in `subjectOf`, and a `dispatch` where it happens; add it to
`EVENT_TYPES` and to the skill's table. State a subject's facts, not a
reason.

### `agent wait --any`

Called by the orchestrator, `agent wait --any` also returns for:

- an escalation the person answered that it has not read — acknowledged by
  `escalation show ID` or `task show T`, or by the answer's delivery.

## Settings: `[orchestrator]`

```toml
[orchestrator]
root = "~/orchestrator"          # the folder it runs in (this is the default): its skills are this folder's
profile = "claude"               # the window's Start; absent: the window's default
presentation = "gui"             # gui | tui; absent: the profile's default
event_prompt = "/make-progress {EVENT}"   # absent: DevHub's default (below)
# init_prompt = "/start-orchestrating {EVENT}"   # absent: event_prompt with init
# events = ["*", "!timer.*"]       # which types reach it (default: all)
usage_thresholds = [80, 95]      # usage.threshold at these percents of a plan window (the default); [] never
delivery_interval = "5m"         # a batch at most this often (the default; at least 10s): what came up since the last; the person's words go at once
needs_action_reminder = "6h"     # a needs_action subject standing as told is said once more after this (the default; 1h–7d), off: never
review_interval = "24h"          # the review (triage) at most this often, across launches (the default; 1h–7d), off: never
saving_threshold = 80            # full switches to saving at this percent of any plan window (the default; 1–100), and back after it resets
fork_deliveries = true           # DevHub forks the orchestrator's session for each delivery (the default); false: the orchestrator forks it itself

[orchestrator.github]
projects = ["my-org/7"]          # Projects (v2) boards, OWNER/NUMBER: their open items assigned to me are the population; none: it is empty
interval = "90s"                 # the base interval between passes (~1 request each; at least 30s); it only backs off

[[orchestrator.timers]]
name = "sweep"                   # timer.elapsed carries it
interval = "30m"                 # at least 10s
```

`root` defaults to `~/orchestrator`. The window's **Start** makes the folder
(and its parents) when it is missing; `orchestrator start --root` on a command
line never does, and refuses a folder that is not there.

`event_prompt` can invoke a skill: `"/make-progress {EVENT}"`; `{EVENT_JSON}`
may be added for a script.

**A skill goes once per context — in saving.** The CLI expands a skill's
whole SKILL.md into the conversation every time it is invoked — Claude Code
writes it in full on each `/name`, and a Codex orchestrator, told by its
`AGENTS.md`, reads the file again — so a template that invokes one puts the
person's whole make-progress into the context with every delivery, several
thousand tokens each. What that buys depends on the mode:

- **full**: every delivery invokes it, every time. Given only a pointer, the
  model forgets the skill's instructions; full is the mode that pays for
  getting them right.
- **saving**, and whatever goes **while off** (the person's acts, a
  `task.obsolete`): a template that starts with an invocation (`/name` or
  `$name`, `invokedSkill`) is sent with it only on the first delivery in a
  context — after the orchestrator starts, after each compaction, after a
  move to another session — and on one carrying `init`. Every other one has
  a one-line pointer in its place, the lines unchanged (`skillPointer`):

```text
(DevHub: /make-progress スキルはこの文脈に展開済みなので、今回は呼び出していません。その手順どおりに次の行を処理してください。手順が文脈に見当たらなければ /make-progress の SKILL.md を読み直してください。)
[needs_action] task=7「ログイン修正」 ws=web — idle
```

Every delivery is tracked whatever the mode, so a switch from full to
saving mid-context points to the skill full already invoked there, and a
switch back to full invokes it again at once.

**A forked delivery** (`forks.ts`) has the same text as its first message,
DevHub's note after it (`forkMessage`), so it follows the same rule: in full
it invokes the skill; in saving the context it lands in is the router's,
which the fork resumes (`--resume <session> --fork-session`), so it gets the
pointer only when the skill was invoked in the router's own context — by
`init`, which goes to the router, or by a delivery that could not be forked
— since the last compaction there. A fork's own invocation lands in the
fork, not in the router, and is not counted.

Which context a delivery lands in is read off the orchestrator's conversation
(`contextKey` in `model/conversation.ts`, through the round's reading to
`LiveAgent.contextKey`): its session id and how many times it was
compacted. A `/compact` — the person's, or DevHub's keep-warm one
(`CacheKeeper`, origin `auto-compact`) — counts from the moment its turn
runs (`isMaintenanceTurn`), since whatever is queued during it is taken
after it, and not again when its compaction entry is written, so the
maintenance turn neither uses up the first batch after it nor earns a
second one. The CLI's own compaction inside a turn of work (Claude's auto
compact, Codex's `contextCompaction`) counts once its entry is written; a
subagent's does not. What DevHub remembers is in memory only: after a
restart of DevHub the first batch invokes the skill again (once more than
needed at worst, never once too few). A terminal orchestrator's context
cannot be read, and every batch invokes the skill as before. A line sent
at its time alone (a timer) goes by the same rule; the
person's words never go through `event_prompt`, and the default
`event_prompt` invokes nothing and is sent as it is.

The charter is not affected: it rides in the system prompt
(`--append-system-prompt`), sent with every request but cached, and kept
across a compaction; it is not expanded into the conversation.

Its default, `DEFAULT_EVENT_PROMPT`, says what a
batch is and to hand each line to a new background subagent and return
(「DevHub からの通知です (対象ごとに 1 行)。各行をそれぞれバックグラウンドの fork
サブエージェント (Agent ツールの subagent_type: "fork") に渡して処理し、すぐに戻ってください。」
then `{EVENT}`). The
person's words never go through it. `events` is a list of patterns over the
type — a type (`needs_action`), a family (`task.*`) or `*`, each optionally
after `!` to take it out; the last pattern that matches decides, and `init`
always goes. The default is `["*"]`: every kind left is a signal. A pattern
naming a removed type (`agent.turn_ended`, `github.lane_changed`,
`waiting.changed`, `escalation.human_direct`, `agent.*`, `github.*`,
`workspace.*`, …:
`RETIRED_EVENT_TYPES`) loads, is left out, and is said
once as a retired setting; so are `wait_reminder_interval` and
`reminder_interval` (`RETIRED_KEYS`: a `needs_action` subject is said on its
edges, and once more after `needs_action_reminder`). `needs_action_reminder`
and `review_interval` take `off` or an interval from 1h to 7 days. There is
no triage setting to retire: the half-hourly and hourly triage were
constants (`TRIAGE_INTERVAL_MS`, `SAVING_TRIAGE_INTERVAL_MS`), now gone.
They are in Settings ▸ General ▸ Orchestrator and validated with every other
setting.

## The command line

```sh
devhub --tell board [--json]                         # 回答待ち (the open question first), 処理中, 待機, and what needs action now, as data
devhub --tell [--json] status task=T|ITEM|A          # one subject's whole state: a task, an item (owner/repo#N or URL) or an agent
devhub --tell task new --title T [--link URL[=LABEL]]... [--memo TEXT]
                       [--after NODE,...] [--before NODE,...] [--deadline DATETIME]
                       [--estimate S|M|L] [--scope PATH]... [--integrates T,T]   # a node of the plan; 待機 while something before it is unsatisfied
devhub --tell task edit T [--title T] [--memo -|TEXT | --clear-memo] [--estimate S|M|L] [--scope PATH]... [--no-scope]
devhub --tell task deadline T DATETIME | --clear     # its own deadline; W0 and R0 frozen now
devhub --tell task after T NODE,... [--remove] | task before T NODE,... [--remove]   # edges; a cycle is refused
devhub --tell task plan [--all]                     # the DAG as text: ▶ runnable, ⏸ waiting, ◇ gate, deadlines, risk, unplaced, conflicts, stalls
devhub --tell task gate new --before T,... [--after NODE,...] --until COND... --by WHO [--expect DURATION|DATETIME] [--note TEXT]
devhub --tell task gate pass G [--note TEXT] | task gate edit G [--by WHO] [--expect …] | task gate remove G
devhub --tell task conflict T T [--scope PATH]... [--by A] [--note TEXT]   # a merge conflict: DevHub plans an owned integration task
devhub --tell task link T URL[=LABEL]... | task unlink T URL...   # what it is about
devhub --tell task bind T A... | task unbind T A    # its agents (an agent is on one open task)
devhub --tell task done T [--note TEXT]             # completed; an open question on it is withdrawn
devhub --tell task show T [--json]                  # the task, its agents, memo and every question with its answer
devhub --tell task list [--all] [--json]            # the open tasks (--all: done ones too)
devhub --tell agent new … --managed --task T        # an agent bound to a task from the start (memo after --prompt)
devhub --tell issue assign URL … --managed [--task T]   # bound to T, else the open task linking the item, else a new one
devhub --tell agent manage A | agent unmanage A     # under the orchestrator's management, or not
devhub --tell workspace manage W | workspace unmanage W   # a workspace, the same flag (unmanage: its agents too)
devhub --tell --json agent status A                 # managed, its task, invariant (settled or the clause)
devhub --tell --json workspace status W             # branch, Issue (state, lanes), PR (state, draft, review decision), conversations, checks
devhub --tell escalation new --task T --title T --body -|TEXT [--link URL[=LABEL]]... [--option TEXT]... [--review]
                         [--attach FILE|att-ID[=CAPTION]]...   # one question; its task is 回答待ち until answered
devhub --tell escalation show ID [--json]           # the question and its answer (acknowledges the answer)
devhub --tell escalation list [--state open|answered|withdrawn] [--task T] [--json]
devhub --tell escalation withdraw ID [--note TEXT]  # the question no longer stands
devhub --tell attachment add FILE[=CAPTION]...      # a worker hands pictures over: an id each, for --attach
devhub --tell link agent A | workspace W | file PATH[:L[:C]] | task T | escalation ID | orchestrator | session S   # a devhub: link
devhub --tell agent resume task=T|AGENT [--prompt -|TEXT] [--model M]   # bring back the task's agent, on its conversation (see "Resuming")
devhub --tell agent new … --model haiku|sonnet|opus|ID   # the agent's model over the profile's (Claude only; see "Choosing the model")
devhub --tell orchestrator start --root PATH --profile P --gui|--tui [--prompt -|TEXT]
devhub --tell orchestrator status [--json]          # its agent, state, task counts, mode, GitHub polling
devhub --tell orchestrator stop | restart           # Stop Agent / Restart Session on it
devhub --tell orchestrator mode [full|saving|off]   # the mode, or choose one (off at every launch; see "Modes")
devhub --tell orchestrator pause | resume          # mode off (GitHub search suspended; linked items every 20m) / mode full (delivers at once, as one message)
devhub --tell orchestrator events [--last N] [--json]   # recent events and what came of them
devhub --tell orchestrator emit --type custom.NAME --text TEXT|-
devhub --tell orchestrator timer list | set NAME INTERVAL | clear NAME   # for this session
devhub --tell usage [--json]                        # each CLI's plan windows (%, reset), as the Sidebar has them, with their age
devhub --tell usage --by agent|task|workspace|role|model [--since window|today|week|7d|12h|DATE] [--cache raw|weighted] [--json]
                                                    # who used how many tokens (the Task Manager's Tokens tab, docs/task-manager.md)
devhub --tell focus orchestrator                    # the only one that changes the screen
```

**Gone, and refused by name with what to use instead**: `escalation ask`,
`hold`, `wait`, `resume`, `close`, `link` (a follow-up is a new
escalation; waiting and links are the task's), `escalation answer` (the
person answers in DevHub only), `agent keep` (bind it to a task and park
the task), `memo set|list|clear` (`task edit --memo`) and `orchestrator
request` (the + makes a task). Tasks have no priority: `--priority` is an
unknown option like any other.

`orchestrator start` takes every choice as an argument, `--root` included
(the refusal names `orchestrator.root`); it opens the folder as the
Orchestrator row's Workspace unselected (never as an ordinary row), starts
the agent there unfocused, marks it `role=orchestrator`, and sends it `init`
(or `--prompt`). One orchestrator at a time.

That Workspace is addressed as **`orchestrator`**, as Scratch is `scratch`,
wherever a `<w>` is taken: `workspaces` lists it as `Orchestrator`
(`"orchestrator": true` in `--json`), and `workspace status orchestrator`,
`agent new --workspace orchestrator`, `agents --workspace orchestrator` and
`link workspace orchestrator` reach it; its id and folder work too, and
`issue assign --repo <root> --root` works in it when the root is a clone.
`workspace close orchestrator` is refused, as Scratch's is — the row has no
close, and neither do `Cmd+Q W`, File ▸ Close Workspace or Vim's `:q` in its
editor (`ORCHESTRATOR_CANNOT_CLOSE` in the model).

## The charter: what DevHub asks of the orchestrator

DevHub provides the mechanism and leaves the person's workflow to their
make-progress skill — but a few things are DevHub's own, and DevHub states
them itself, to the orchestrator agent at every start, whatever the person's
skill says (`main/orchestrator/orchestratorCharter.ts`, in Japanese):

1. **Its role**: drive every item (Issue or pull request) assigned to the
   person to closed or merged — another's pull request they are assigned to
   review included; do
   whatever moves their workflow forward, nudging the person included (asking
   them for a review, an answer).
2. **No hands-on work, ever** — the orchestrator and its subagents alike.
   Reading or writing code, fixing, implementing, reading CI logs, review
   comments or diffs in depth, finding why a check failed: that is the
   responsible worker agent's, fetched by it with its own tools (`gh`). The
   lines DevHub delivers and the facts the CLI gives (`status`: lane, PR state,
   review decision, unresolved count, checks, an agent's status) are for
   routing only. A subagent decides who should act and what to ask them, and
   hands it over — `agent send`, `issue assign`, `agent resume`, an
   escalation — and that is all it does.
3. **The router rule**: DevHub forks the router's session for each delivery
   itself ("Forked deliveries", below): the router does not get the
   delivery, a fork does and ends with a 1–3 line summary, and the router
   is sent the summaries a few at a time (`[fork] …`), already handled —
   to read and answer 「了解」, acting only on a line marked `ルーターへ:`.
   A fork knows it is one (DevHub's note after the delivery) and handles
   the delivery itself, never through another subagent. Only what DevHub
   delivered unforked (a Codex orchestrator, no session yet, a fork that
   could not start, `fork_deliveries = false`) keeps the old rule: for each
   line delivered, start a background **fork** subagent (the Agent tool's
   `subagent_type: "fork"`) to handle it (an escalation, a look at the
   state, the next step) and return at once. A fork inherits the router's whole conversation, so past decisions carry
   over without being copied into its prompt, and its tool output stays out
   of the router's context: only its final message comes back, a short
   summary of what it decided and handed to whom — what accumulates in the
   router. Decisions meant to outlast a compaction still go to files
   (`decisions.md` in the root). A Codex orchestrator has no fork: an
   ordinary subagent given the relevant past decisions. The router never
   blocks, or every item's progress waits on it. DevHub delivers while those
   subagents run (only a foreground turn holds a batch). The person's words
   arrive as their own messages and are their instructions. So does an
   agent the person handed over (`agent_managed`: adopt it — `task bind` to
   a matching open task, else `task new` and `task bind`, then decide its
   next step) or took back (`agent_unmanaged`: never send to or resume it
   again, `task unbind` it and decide about its task). `DEFAULT_EVENT_PROMPT`
   says the same in one line.
4. **The invariant** (see "The invariant"), as what the orchestrator
   maintains — every open task 回答待ち, 待機 (derived from the plan) or
   処理中 with an agent at work — and how to answer a `needs_action`
   subject: a subagent first reads its whole state with one `devhub --tell
--json status <subject>`, then has an agent go on (`agent send`, `agent
resume`), changes the plan (`task after`, `task gate new`), asks the
   person (`escalation new`), or completes it. The plan's subjects —
   unplaced, behind / late / overdue, scope_conflict, stalled — each say
   what to do; a stalled one is the root cause, and it is the root that is
   moved, never the waiters. An agent or an item with no task
   (`no_task`) is given one (`task new`, `task bind`); one not worth going on
   with is closed: a subagent first asks the agent about unpushed work or an
   open pull request, then `agent stop` (and `workspace close` with its
   flags named). `task.runnable` is a waiting task freed: only a runnable
   task is given an agent. A time is never a reason to decide.
5. **DevHub's conventions**: a task before the work (`task new`, linked to
   its Issue or pull request), agents bound from the start (`agent new
--task`, `issue assign --task`; `task bind` for one already running);
   work with no Issue yet is a task with no link, linked once the Issue is
   filed; `--managed` (and `--meta parent=<its id>`) on every agent it
   starts, never approving a permission prompt, never writing the person's
   answer, never taking the screen (`focus` only when asked), and holding
   back on new agents when a plan window runs high (`usage.threshold`,
   `devhub --tell usage`).
6. **The plan: every task in a DAG** — one task per piece of work, placed
   in the plan: edges for "after" (`--after`, `--before`, `task after`;
   staged work is tasks chained by edges), gates for what it waits on
   outside (`task gate new … --by <satisfier>`, the satisfier required;
   a date only when what is waited for is a date, never as polling), a
   deadline on each goal (`--deadline`), an estimate (`--estimate`) and a
   scope (`--scope`) on each task, a scope conflict resolved by an edge or
   an integration task, a merge conflict reported (`task conflict`) so
   DevHub plans its integration; its status never set (it is the plan's),
   its memo kept (what is next, set
   whenever the work is set aside or handed off; it shows in board, task
   show and status, and is carried after a `--prompt`), the same work
   resumed on the same agent (`agent resume task=T --prompt …`; a new agent
   only for new work or when `agent resume` says it cannot), and `task done`
   with the result.
7. **What it decides itself, and what it asks** — two kinds of decision:
   - **Reversible: decided, not asked.** Which design or implementation,
     naming, the order of work, which agent does what, how tests or commits
     are split, an internal value. It decides on the person's past
     decisions (`decisions.md`, their past answers, their skill), the
     easier one to undo when nothing says; notes what it chose and why in a
     line or two in the task's memo (「決めたこと: … (…)」, kept when the memo
     is rewritten; `decisions.md` too when it holds beyond the task); and
     shows the result in the task's review (below).
   - **Irreversible, destructive or outward: asked, and waited for.**
     Deleting data or branches, force-pushes and rewritten history, merges,
     releases, deploys or production changes that reach others, messages to
     people, spending money, permissions or visibility, anything not easily
     undone — and what only the person knows or may allow. What the person
     explicitly handed over beforehand (their skill, a past answer) it may
     do within that.
   - **Work with a deliverable ends in a review** — anything the person
     would look at: code, UI, docs, a release candidate, a report. Its
     task closes only through an escalation raised with `--review`,
     「この成果物で完了としてよいか」, answered 完了 or 直してほしい (the
     details in the answer). 完了: `task done`. 直してほしい: the fixes, then
     a new review — one question, one answer, each time. A task with no
     deliverable may still close with `task done --note`. See "How the
     person sees what was decided".
8. **The person reads escalations, not the chat; one question each, and
   wait for the answer**: only what the 7 says to ask, one escalation
   per question, on its task; **never proceed on something the person is
   to decide without their answer — no deadline or time is a reason to**;
   the answer arrives as their words; a
   follow-up is a new escalation, one that no longer stands is withdrawn.
   **"Yes" in any order breaks nothing**: every escalation has a
   recommendation safe on its own (`--recommend`) and says whether it can
   be undone (`--reversible`/`--irreversible`); with no safe one it is not
   asked but planned as an investigation; open ones never overlap (one
   escalation for alternatives, `--after esc=X` for a dependent question,
   an irreversible one alone); a "yes" on a moved premise is withdrawn by
   DevHub and asked again if needed; only a genuine policy contradiction
   goes to the person.
   Each is answerable alone, by someone who may not know the task, its
   history or its progress and is shown no past question: the decision
   with its background restated, the options and what each leads to, the
   recommendation, and no 「前回の件」 or 「上記タスクで」 pointing outside it — the sections of
   "Writing an escalation", full URLs with a line of what each is,
   screenshots by `--attach` (a worker's by `attachment add` and its id),
   the title reviewed before raising (specific, understandable without
   context, the decision in words), and a short bad and good example.
   `## 人に聞く理由` names what cannot be undone or whom it reaches, and
   `## やったこと` carries what was decided along the way.
9. **The review and requests** (see "Review: the re-check" and
   "Requests"): nothing periodic — what needs a look is said once, when it
   happens; the daily review re-checks each open task, the maybe-stale ones
   resolved, tasks given to the work that has none; saving only coalesces,
   and what off drops; the person's request is a task to retitle, place in
   the plan and take forward.
10. **Choosing each agent's model** (see "Choosing the model"): `--model
haiku` for mechanical, well-specified, low-risk work (lookups, reading
    and summarising logs or CI output, small renames, format or lint fixes,
    simple doc edits, checking a status); `sonnet` for ordinary
    implementation with a clear spec (a bug with a known cause, tests,
    routine features, docs, straightforward reviews); `opus` for design and
    ambiguous work (hard debugging with an unknown cause, cross-cutting
    refactors, UI and taste, security-sensitive changes, the final review of
    a deliverable). The stronger one when unsure; a cheaper agent that fails
    or loops is resumed or restarted on a stronger `--model`; the choice is
    noted in a line of the memo only when it is not obvious; and it is a
    reversible decision (7), never asked.

How it is given: Claude (terminal and GUI) gets it appended to the system
prompt — `--append-system-prompt`, after the profile's own, which is kept
(Claude honours only the last one, so the two are joined) — on the
orchestrator agent's argv only (`withOrchestratorSkill`); a Codex GUI thread
gets it as a paragraph of `developerInstructions`
(`codexOrchestratorInstructions`). A Codex terminal orchestrator gets
neither (DevHub has no channel into it), nor does one DevHub did not start.
The person's make-progress need not repeat any of it: `/devhub-orchestrator`
leaves these to the charter and is about the team's own rules.

### How the person sees what was decided

**Through a review that ends the task.** Work with a deliverable — code,
UI, docs, a release candidate, a report, anything the person would look
at — is not done until the person says so: the orchestrator raises a
review, an ordinary escalation asking 「この成果物で完了としてよいか」, with
`--review`. It stays one question and one answer: 完了 closes the task
(`task done`); 直してほしい (what to fix in the answer) sends the fixes to
the task's agent, and the fixed result is a **new** review. There is no
informational kind that is closed by "seen": the review is a real
question, the task 回答待ち until it is answered.

A review stands on its own like any escalation, and is written so that
someone who knows nothing of the task can judge the deliverable from it
alone:

```markdown
## 背景 — what was made, and why (restated)

## やったこと — what the orchestrator decided on the way, a line each with why

## 実行結果 — test results, real output or an excerpt (screenshots: --attach)

## 確認方法 — how to try it; the PR and commits as full URLs

## 既知の制限 — what it does not do, known issues

## 決めてほしいこと — この成果物で完了としてよいか (完了 / 直してほしい)

## 人に聞く理由 — 成果物のレビュー: whether it is done is the person's

## 推奨
```

`--review` is read by the command line only and is not stored (the
escalation is an ordinary one in `orchestrator-tasks.json`): its
`## 人に聞く理由` may simply name the review (成果物のレビュー, review — not
refused as generic), its options are 完了 / 直してほしい when none are
given, and it is warned of — not refused — when it carries no evidence: no
`--attach`, no picture or code block in the body, no `## 実行結果`
(テスト結果, 出力, 動作確認, Evidence, Results) section.

**A task with no deliverable** (an investigation that ends in an answer, a
clean-up) may close with `task done T --note "<結果>。決めたこと: …"`:
`task list --all` and `task show` keep the note.

The memo (`task edit T --memo`) holds 「決めたこと」 while the work is under
way, so the task's view shows it before the review.

## `/devhub-orchestrator`: writing the person's make-progress skill

What the orchestrator does on each event is the person's own skill in
`root` (say `/make-progress`, invoked by `event_prompt = "/make-progress
{EVENT}"`). DevHub does not ship one — workflows differ — but it gives
the orchestrator agent, and no other agent, a skill for **writing** one:
`/devhub-orchestrator` (`main/orchestrator/orchestratorSkill.ts`).

- **What it says** (in Japanese): what a delivery carries (the person's
  words at once and alone; the rest as one batch per `delivery_interval`,
  one line per subject, the subject and a code (the state is `status`); `{EVENT}` and the optional
  `{EVENT_JSON}`; held only by a foreground turn and a pause; the `events`
  filter), the event types (its table is tested against `EVENT_TYPES`), the
  invariant as DevHub reports it, what each task status asks of the
  orchestrator (回答待ち waits for the person, 処理中 is relayed to its
  agents and completed, 待機 is the plan's: an edge or a gate with its
  satisfier, freed as `task.runnable`), planning every task (the DAG,
  gates with `--by`, deadlines, estimates, scopes, `task conflict`), the
  escalation principles and
  template below, the CLI it uses, and an interview: the team's lanes,
  existing skills, review and "done", what it may decide alone beyond the charter's 7 (and where
  decisions are recorded), events, timers, naming and meta. Then it drafts
  make-progress — a dispatcher on each line's `[type]`, a playbook per
  event, escalation rules, a reconcile on `init` — shows it, and writes it to
  `<root>/.claude/skills/<name>/SKILL.md` (plus an `AGENTS.md` pointer for
  Codex). It never writes `settings.toml`: it gives the person the
  `[orchestrator]` lines to add, or to set in Settings. It says that the
  invocation goes once per context (see `[orchestrator]`, "A skill goes
  once per context"), so make-progress is written to work from the
  pointer line too, with a short SKILL.md and its long playbook in files
  beside it, read when needed.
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
「/devhub-orchestrator で make-progress を作りたい」. It interviews, drafts,
writes the skill into `root`, and tells you the settings lines.

## A recommended escalation template

The sections are DevHub's (see "Writing an escalation"; two are required);
the rest is a starting point for the orchestrator's own skill. Escalate
only what cannot be undone, destroys or reaches others, or is the person's
own (the charter's 7: what can be corrected later is decided, not asked),
after the read-only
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

## 人に聞く理由 — what about it cannot be undone, destroys or reaches others, or why it is the person's own

## 推奨 — the recommended option, and why

## 確認方法 — a URL to try, screenshots (--attach), PRs and Issues as full URLs, a diff summary

## 回答の後 — what the orchestrator will have the agents do (optional)
```

```sh
devhub --tell escalation new --task 12 \
    --title "決済リトライのタイムアウトを 30 秒→60 秒にする修正をマージしてよいか" \
    --body - --option "マージする" --option "見送る" \
    --link "https://github.com/acme/pay/pull/1234=タイムアウト延長の PR" \
    --attach att-1a2b3c4d --attach out/staging.png=staging での再試行
```

Add `--option` for each choice so the person can answer with one click; free
text is always allowed.
