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
│ Orchestrator 3│ グラフ ターミナル        │                        │
│    research ● │ 実行中 1/5 · 回答待ち 2  │  the orchestrator      │
│ Scratch       │ ┌#1 回答待ち┐→┌#4 待機┐  │  agent's own pane      │
│ ▼ payments    │ └──────────┘ └───────┘  │  (an ordinary GUI or   │
│    Claude ●   │ ┌gate 2 ┐               │   terminal Agent)      │
│ ▼ web-console │                          │                        │
│    Claude ○   │                          │                        │
└───────────────┴──────────────────────────┴────────────────────────┘
```

## 用語

What the person and the agents read — the charter, the UI, notices — names
who by role, never by how a delivery is sent:

| 呼び名 | Who | In this document and the code |
| --- | --- | --- |
| マスター | the person using DevHub | the person |
| リーダー | the main leader and every session DevHub forks from it for a delivery | `handler` (a fork) or `router` |
| メインリーダー | the Orchestrator row's own session | the orchestrator, the router |
| メンバー | an agent that does a task's work | worker |

"fork" names the delivery mechanism only: it stays in explanations of it,
and in identifiers (`fork-N`, `orchestrator forks`, `ForkPool`).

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
  stop the handlers at work and put their deliveries back in their place in
  the queue (`ForkPool.requeueRunning`, as a fork refused for want of a
  session is): not a failure, no ladder step, nothing sent to the router,
  each handled again once from the restarted orchestrator. 再起動 is
  Restart Session on the orchestrator agent (`orchestrator restart`): its
  CLI again with `--resume <its session>`, the same conversation. クリーン
  再起動 asks first, since the conversation goes; then Stop Agent on it and
  a new one in the same folder as the window's Start makes it, a new
  session, `devhub.init` delivered. What waited for a handler is kept across
  the gap (`carryAcrossRestart`) and goes to the new one. The plan, tasks,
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

- **The person's rows list only what the person opened.** A Workspace is
  among them when the person opened it explicitly — the Workspace picker
  (`Cmd+Q F`) or Assign Issue (`Cmd+Q I`) — a fact kept with the Workspace
  in `state.json` (`pinned`, `Workspace.pinned`) and set by those paths
  only. A Workspace the orchestrator's side opened by itself (`workspace
  open`, `issue assign`, a queued start, a member's or fork's open) exists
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
  (`agent unmanage` leaves the Workspace as it is), and when the person
  starts an agent of their own in it. It leaves when it is closed (the
  orchestrator's `workspace close`, or the person's) or when it is
  unmanaged, or when DevHub closes it once its work is done (below).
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
  no agents, and among the person's
  rows with theirs. Management reads as before on either row — it is the
  Workspace's: **Stop Managing** on either takes the Workspace and its
  agents out, so it is then only among the person's rows, every agent with
  it; an agent's own **Manage with Orchestrator** moves just that agent to
  the Orchestrator row's side (its row on the person's side goes when it was
  their last). A Workspace with only managed agents is under the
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

## Tasks

A **task** is DevHub's internal ticket for one piece of the orchestrator's
work (`model/tasks.ts`). It has no thread and no body: it says what the work
is, what it is about, who works on it and what is next.

```text
{ id, title, rev, estimate?: S|M|L, scope?: [paths], deadline?: { at, setAt, weight0, escalated? },
  links: [urls], linkLabels?: {url: label},
  agents: [{ agentId, name, profileId, kind, presentation, machine, folder,
             branch?, sessions: [ids, newest last], startedAt, seenAt, stoppedAt? }],
  request?: { text, at, sentAt? }, createdAt, updatedAt, done?: { at, note? } }
```

- **Links** are 0..n URLs: Issues and pull requests (what the invariant and
  staleness read), or anything else (a Notion page, a Slack thread), each
  with an optional label (`--link URL=LABEL`). A task with no link is fine:
  work with no Issue yet (investigating to write one), or a request.
- **Agents** are the ones bound to it, with the CLI sessions they ran, so
  `agent resume %12` brings the same agent back on the same
  conversation (below). This absorbs what the work records were. **An agent
  is bound to at most one open task**: binding it moves it off any other.
  A done task keeps its agents, as history.
- **Done** on the person's explicit OK only: its member raises the completion report (`escalation new --review`), the person answers 完了, the member merges as the repository does, and the leader's `task done T [--note]` closes it. `task done` is refused without an accepted completion report (the task's latest answered review) and while a linked Issue or pull request is open. **The main leader is the one exception to the first** ("The main leader's housekeeping", below): it closes a task without a review; open links refuse it too. A refusal that rests on a card's cached state (an open link, a lane, an assignee) is judged again once after DevHub reads the task's cards from GitHub, so a reading lagging behind GitHub never refuses what GitHub allows; the same holds for `task drop` and the gate rule. Nothing is read for a command that is not refused, and a card that cannot be read fails the command with GitHub's reason. A lagging reading letting through what GitHub no longer allows is not covered. An ephemeral task (below) is the exception; an
  open question on it is withdrawn with it (`タスク完了で取り下げ`).
  **Refused while it links an open Issue or pull request** — or one whose
  state DevHub has not read yet: worked out from the links' states each
  time, in the one place a task is completed, and the refusal names each
  such link. Work given up (a duplicate, merged into another, not done) is
  unlinked first (`task unlink T <URL>`) or its Issue closed, never
  completed silently.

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

**`rev`** records plan changes internally: its title, links,
estimate, scope, deadline, edges in or out, a gate before it met, and its
completion — not its agents or request.

**`premiseRev`** counts only the changes to the task's **substance**: its
title, its scope, its links (one added or taken away) and its completion.
An escalation's premise records it ("Escalations: yes in any order"), so a
question is withdrawn only when what it is about moved. **Plan bookkeeping
never moves it**: the deadline (set or cleared) and the latest finish and
risk derived from it, the priority and the queue position, the estimate,
the edges in or out, gates (met, released by a question, removed) — a
question about what the task is does not change when its schedule does.
Edges are bookkeeping, all of them: an edge says when work happens, not
what it is; a question that rests on another task's work names it with
`--about` (its substance is then watched too). A file
from before the split starts each task's `premiseRev` at its `rev`, so the
premises recorded then still hold.

**要対応** is not a status: it is a flag the invariant puts on a task that
nobody moves (below), drawn as the △ on its card and its agents' rows.

**Who makes them.** The orchestrator, freely (`task new`, `task done`):
the charter asks it for one task per piece of work, before it starts the
agents. `agent new --task T` and `issue assign --task T` bind from the
start; `issue assign` without `--task` binds to the open task that links the
item, else makes one linked to it (and says so). From the orchestrator's
side there is one way to start a worker per task: a task that links an
Issue goes through `issue assign <url> --task T` (which links the Issue and
makes its worktree in a clone of the code repository: `--repo` (a GitHub
repository URL), else the task's Workspace's repository, else the Issue's
own — which may be another repository than the Issue's: an
Issue in a tracker repository is worked on in the code repository, its
branch `feature/<n>-<tracker>-<title>`, and the worker is told the pull
request goes there and references the Issue as `owner/repo#n`; an Issue and
a pull request in different repositories are still one unit), and
`agent new --task T` is refused for it, its refusal naming that command
(or saying a code repository is needed when `--workspace` is none).
`issue assign` takes no defaults: besides the branch, profile (or
`--purpose`), `--gui` and `--managed`, it needs `--action <id>|none`,
the Issue action whose wording is the new agent's first message
(`devhub --tell issue actions` lists them: `issue_assignment`, "read this
Issue and implement it", is what DevHub ships; `none` sends nothing, and
`--prompt` says what to do). A call without it, or with an unknown id, is
refused with every action's id, label and wording.
A task with no Issue uses `agent new --task T`; given a clone's main
checkout as `--workspace`, DevHub opens a worktree of it instead, so no
worker writes into the person's checkout — of the `--branch` and in the
folder `--worktree-name` the orchestrator's side names ("Managed agents:
the orchestrator names everything"). Queued starts are the same command
carried out later, so they keep all of this.

**What a session is for (`DEVHUB_CONTEXT`).** Every session DevHub starts
for the orchestrator's work carries its role and subject in
`DEVHUB_CONTEXT`, space-separated `key=value` words
(`orchestrator/sessionContext.ts`): `role=router`; `role=handler task=3
esc=5 delivery=fork-2` (each subject only when the delivery names exactly
one); `role=gate-check gate=4 delivery=fork-3`; `role=worker task=12
item=<Issue URL>` (set at the start of `agent new --task`, `issue assign`,
a queued start or a resume, and at a restart). `devhub` sends it with its
words. It is the start-time hint: the service reads the live state first —
the router's id, a running handler's delivery, the open task an agent is
bound to now — so an agent bound to another task since its start is that
task's. A caller with no context (the person's terminal, an outside
caller) is not limited.

Arguments that name the subject default from the context: `--task` (`agent
new`, `issue assign`, `escalation new`), the Issue of
`issue assign`, `escalation new --agent` (a worker's own id), the id of
`escalation withdraw|edit`, the gate of `task gate pass|wait|edit`; `issue
assign`'s `--repo` defaults to the repository (its GitHub URL) of the
repository Workspace the task's agents are in. One given is kept: a different `--task` acts on
that task as well.

The rule table (`ROLE_RULES`, `judge`), refused before anything runs:

| role       | may                                                                                                                                                                                                                                                                                                                                                 |
| ---------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| worker     | its own task only: link, escalation new, its own agents; no other task, no plan upkeep (order, gates, deadlines, bind, done), no escalation edit / withdraw, no orchestrator controls                                                                                                                                                               |
| gate-check | its own gate(s): task gate pass / wait / edit; escalation new; otherwise read-only                                                                                                                                                                                                                                                                  |
| handler    | anything: its delivery's subject is a focus (the default for what is left out, and what it must see handled), not a limit; acting on other tasks and escalations its answer or findings settle is encouraged, answering for the person everything but the irreversible, accepting a review as complete and DevHub bug reports (`escalation answer`) |
| router     | anything; recorded                                                                                                                                                                                                                                                                                                                                  |

An agent started by a session with a context carries its `context` (and
`also` when it acted on another subject as well) in its `started_by`
meta, read with `contextWords` (`handler %3 !5 (fork-2), also acted on %7`).
A handler's act on a task or escalation (its own or another's; an agent
sent to, resumed or stopped counts for the task it is bound to) also
marks that subject handled: a delivery still waiting about it, queued
before the act, is dropped at dequeue (a `task.needs_handling` of that
task, a `human.answered` of that escalation) instead of being handled
twice; an agent it starts carries
meta `started-by=<agent> <context>`.

The person makes one with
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
their agent is on), else a task of their own; the memos are not read; a request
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
⏸ %14 待機 「リリース」 ⏰ 11/28 18:00 (あと 11日)
  ▶ %12 処理中 「API」 [L] (遅くとも 11/24 10:00 (あと 7日))
  ⏸ %13 待機 「UI」 (遅くとも 11/26 14:00 (あと 9日))
    ↑ %12 (上に)
    ◇ gate=3 open 「#130 の checks が通ったら」 by %12 (予定 11/17 13:00)
```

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
  invariant, the run queue, the board, the forks' deliveries) sees the
  graph before and after, never a step between: a task is not unblocked
  and blocked again by a re-wiring done in two commands. Refused whole.
  The charter asks for it whenever more than one edge changes.
- **One commit, one telling** (`TaskStore.transaction`): a change made of
  several store edits (a task made and its edges, an import of GitHub's
  blocked-by) runs inside a transaction: each edit is checked and applied
  as it is made, the listeners are told once at its end, and a refusal
  puts the file back as it was.

### Dependencies and GitHub's blocked-by: one graph

A task links one Issue at most ("One Issue per task"), so an edge between
two tasks that each link an Issue _is_ a pair of Issues, and GitHub's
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
  edge; or, for a blocker no open task links, **a task made for it**:
  its Issue linked, its title GitHub's, before the task it blocks, its
  priority just above). DevHub's alone → written to GitHub
  (`addBlockedBy`, cross-repository too). A pair once on both and now on
  one side only was **removed** there, and is removed on the other
  (`removeBlockedBy`, or the edge taken out); a pair never on both is
  never removed. So nothing DevHub wrote comes back to it as a change of
  GitHub's, and no edge bounces between them.
- **Not imported**: a closed blocker (it blocks nothing: no edge, no
  task); a pair that would close a cycle in the plan (said, left). A
  blocker whose task is done or dropped left the plan with its edges —
  that is not a removal, and GitHub keeps the pair; nor is it imported
  again (kept as `left` in the provenance until GitHub drops it), so a
  task dropped by hand is not made again on the next reading. Gates are
  not part of it.
- **One change.** The plan's side of a sync — edges out, tasks made,
  edges in, the provenance — is one store transaction (as `task deps
set`): the invariant and the forks see before and after only.
- **GitHub's side** is one request of aliased mutations
  (`GitHubItemSource.writeBlockedBy`, the ids as variables, through the
  same token and client as the reads), at most `SYNC_WRITES` (10) changes
  a sync, never two requests in flight. The provenance takes a write in
  only once GitHub answered it; an Issue written is not judged until a
  reading of it shows the write, for at most `SETTLE_MS` (30 minutes:
  `#settling`, so an answer read before the write landed never reads as
  GitHub having changed it back).
- **Failures surface, once each**: a change GitHub refused, or a request
  that could not be sent, is logged and told to the main leader once
  (`dependency_sync`: 「[依存の GitHub 同期] …」), and that pair is not
  tried again for `SYNC_RETRY_MS` (an hour). A task made for a blocker and
  a cycle left out are told the same way. Never an escalation.
- **An API without them**: an answer refusing `blockedBy` (an undefined
  field fails the whole request) turns the field off for the session
  (`GitHubItemSource.blockedByProblem`): the next request reads everything
  else again, and the main leader is told once that the sync is off.
- The GraphQL names (`Issue.blockedBy`, `addBlockedBy`, `removeBlockedBy`
  with `issueId` / `blockingIssueId`) are GitHub's issue-dependencies API;
  the REST form is `/repos/{owner}/{repo}/issues/{n}/dependencies/blocked_by`.

### Waiting is derived, never set

- An open task with an **unsatisfied predecessor is waiting** (待機); one
  whose predecessors are all satisfied is **runnable** (処理中 on the
  board). Nothing stores a task's status: `taskStatus` reads it off the
  plan (and 回答待ち off its open escalations, which go first).
- There is no `task status`, no `--until` on a task, no `--check-at`, no
  `waitNote` (refused by name: "a task's status is derived from the
  plan"). What a wait waited on is a gate or an edge.
- **The orchestrator dispatches only scheduled tasks**: `agent new --task
T`, `issue assign --task T` and `agent resume %T` refuse a waiting
  T, naming what it waits on (`waitingProblem`; `requireRunnable` in the
  service), and a runnable one whose turn in the run queue has not come
  (below). A waiting task is settled for the invariant: it is never the
  subject nudged.
- A task joins the run queue when its last predecessor is satisfied.
  Its status includes the task or gate that freed it.


### The run queue

The open tasks have **one order, the plan order** (`TaskStore.planOrder`,
`model/priority.ts`): every open task has a **priority** (`Task.priority`),
a real number unique among the open tasks, and the plan order is the open
tasks by descending priority. It is the only order: the run queue (whose
agent starts next), the checks that walk the tasks (the sweep, the plan
review, card reads) and every view (the board's lists, the graph's roots,
`task plan`) read it. Use `task priority set T1 T2 T3 ...` to submit every
open task once, highest priority first. DevHub checks membership and saves
the whole order in one operation. `task new` takes `--priority V`,
`--priority-before T` or `--priority-after T` (named apart from the
dependency `--after` / `--before`); with none, it goes below the lowest
open task (`floor(lowest) - 1`; 0 with none open). A done task drops its
priority. An older `tasks.json` kept the order as a list (`queue`): on
reading, the open tasks without a priority get descending integers in that
list's order (then by id), below any that have one, and the list is not
kept. `task show` and `task plan` show each priority (`優先度`), and
`task plan` adds the whole order (`優先度順`).
The **run queue** is that order
filtered to the runnable tasks with nobody on them and no question open.
Like Linux's run queue, it shares a fixed number of slots:

- **`max_running`** (default **5** in full; **2** in saving and off) is how
  many tasks run at once (a pinned task starts past it, and counts:
  "Pinned tasks"). **Only work holds a slot**: a task an agent of
  which is at work (working, or with work of its own in the background;
  not on its way out, and not upkeep such as `/compact` or the past
  replayed after a restart). A child agent that ended its turn is idle
  until it receives its next instruction, so an idle task holds no slot.
  An automatic reminder takes a slot when it is dispatched. A task
  awaiting the person's answer also takes no slot.
- **One gate for every start** (project-items#50;
  `OrchestratorService.admit`, `admitOf` in `model/queueBook.ts`). Every
  path that sets an agent to work on a task goes through it: `agent new
--task`, `issue assign --task`, `agent resume` with a prompt (the
  person's own too), `agent send` to an agent whose task holds no slot,
  and a queued start carried out. The slots count agents running a turn,
  so only starting a turn waits: a resume with no prompt (the person
  opening a stopped agent, from the escalation view or the board) is
  never held, and a held resume's prompt is queued as an `agent send`
  while the conversation opens now. A task already 処理中 always passes (the next instruction
  takes no new slot); a pinned task passes past the slots, and counts; any
  other needs a free slot and its turn in the run queue. Held, the command
  is kept whole (`agent-send` is a kept verb too; the task is 処理中 as
  if admitted: "The queue is transparent"). Admitted,
  it **holds its slot at once** (`reserved`: 処理中) until its agent is at
  work, the start fails, or `ADMIT_GRACE_MS` (2 min) passes — so starts
  asked together cannot all see the same free slot.
- **Over the limit** (`QueueBook.over`) can come only from a path with no
  gate (the person typing to an agent in the window, an answer reaching
  its contact agent), pinned tasks, or the limit lowered (saving). It is
  reported once per episode as `[run.overrun] 実行枠 N/L`, with each
  task's path (the gate's `via`, or that it started past the gate).
- **Scheduling.** The available slots go to tasks in run-queue order.
  Once a start is submitted, DevHub carries it out when its task can run.
- **A start beyond the free slots is queued, not refused** (the person:
  「実行枠が埋まってる場合に実行された場合はエラーではなくキューイング」).
  `agent new --task T`, `issue assign --task T` or `agent resume %T`
  for a task that is not scheduled succeeds with `queued: %T starts as
soon as a run slot frees. DevHub carries it out as given (あなたの対応は
不要)。%T is 処理中 from now on, as with a slot free. …`, after every check the
  command makes (a refusal still refuses). The whole command is kept with
  the task (`Task.queuedStart`, in `tasks.json`: every flag, and who asked
  it, so it runs as theirs): **one per task** — asking again replaces it;
  `task unqueue T` drops it, and so does `task done`. From then on the
  task is **処理中**, as with a slot free (no number, no queue state: "The
  queue is transparent"), and takes **no slot** — it could never start if
  it did. The kept starts launch in the plan order. When a slot frees and it is its turn, DevHub carries out the
  command itself, through the same path the CLI takes
  (`OrchestratorService.#startQueued` → `TellService.runQueued`), and
  logs it (`[run.start]`). **The queue waits for the agent's process
  and nothing before it.** The command's arguments are checked, the clone
  resolved, `origin` fetched, the branch's worktree made, and the task (the
  one given, else the one linking the item, else a new one) settled and
  linked to the item when it is typed, a slot free or not (`prepareIssue`, the worktree of `agent new`),
  so a wrong argument is refused to the one who typed it, as the same
  error either way; what that settled is kept with the held start
  (`QueuedStart.prepared`). One that fails when carried out can only be the
  process failing to come up, or the outside having changed meanwhile (the
  Workspace closed): it is logged (`[run.start_failed]`), no bug of DevHub's
  is raised. The failure is visible on the task until a new start is held,
  an agent is bound, or the task is done. It waits **for the one
  admission** (a slot and its turn, `admitOf`) and while the mode is off
  (but a pinned task's): not for an escalation opened on its task, not for a gate or a task put
  before it meanwhile — a start typed with a slot free would have gone
  past both, and the plan was checked when it was typed
  ("The queue is transparent"). To call it off, `task unqueue T`.
- **Nothing caps the questions.** The person, answering or not, never
  holds the work back: work that does not need them goes on.
- **Where it shows.** Every view says the task's state ("Task states"),
  by the one function; no state says a task waits in a queue. `task plan`
  starts with the global count `実行枠 n/m · 枠待ちの起動 k · 配信待ち j
(実行中 %…) · 待ち行列: …`, marks each task's state whole, and shows a
  kept start's command (`起動: agent-new (claude)「…」 — DevHub が実行する`,
  and `task unqueue T`); `--json` carries `place` (the state: `{kind}`),
  `queuedStart`, and `run.running`, `run.queued`, `run.pending`,
  `run.idle` (the global counts). The グラフ header counts the queues
  (`Member: n/m of k · Leader: h/cap of j`; the members' are the slots of
  all 処理中, the leader's handlers and deliveries, not tasks) and `Needs
  answer`: the one place how full the slots are shows. A node says its
  state in its head; the popover says it whole, with the kept start's
  command (`Start`), never whether it waits for a slot. The plan order shows in
  the graph's roots, top to bottom. `timer.review_plan` has the priorities re-checked.

### The queue book: one record, every count

Every state and every count is derived from **one record read off one
moment** (`model/queueBook.ts`, `queueBookOf`; `OrchestratorService.book`):
the run queue (`runQueue` is the book), the task states (`taskStates`),
the header (`実行枠 n/m · 枠待ちの起動 k · 配信待ち j · 放置 x`), `task plan` /
`--json`, `orchestrator status`, the invariant's `slots`, and the gate
(`admit`). Nothing counts on its own, so no two views can disagree
(before: `orchestrator status` counted every in-progress task as 処理中 —
「処理中 3」 — while `task plan` said 「処理中 0/5」).

- **A slot is held by exactly the tasks with an agent at work or a start
  admitted** (`QueueBook.running`) — whatever else holds (an open
  question too: a task awaiting an answer whose agent works holds a
  slot). They are all 処理中; the other 処理中 tasks are those whose start
  is kept for a slot (`startQueue`), holding none.
- **The start queue** is the kept starts (`Task.queuedStart`), in the plan
  order they launch in. **The check queue** is the event queue (the
  handlers' queue, then what the dispatcher holds and the standing lines
  due). Neither is a task state: a task in either is 処理中 / 確認中 as
  with room free; their sizes are the header's global counts.
- **The mode** only sets the limit (`max_running`; saving and off: at most 2) and what the check queue lets out (off holds); it never changes how a task is counted or laddered.

### The queue is transparent

**Decision** (the person: the queue exists only to limit concurrent
execution for resource reasons; whether something went through it must
make no difference to how a task is handled or shown). The run slots
(`max_running`) and the handlers' cap (`FORK_CAP`) only delay **when**
something happens. The same input ends in the same outcome with the
slots free or full — only later. One function decides each thing, at one
logical moment, on both paths: a start is decided when it is typed (the
command's checks, the plan's `waitingProblem`, the rule table) and
admitted by `admitOf` whenever it goes; a reminder is decided by the
loop when it is given and checked again when it is sent; the queue in
between only waits for a slot.

- **No queue state.** 処理待ち N and 確認待ち N (`queued`, `pending`;
  on screen `Queued N`, `Pending check N`) are gone. A start given past
  the slots is 処理中, as an admitted one (`reserved`) is; a delivery
  waiting for a handler is 確認中, as one a handler took is
  (`taskStateOf`: `startGiven`, `delivery`). No number, no per-task
  label: the popover's `Queued … — DevHub starts it as soon as a run
  slot frees up. Waiting: …` row is `Start …` (the command), and the
  wire's `queuedStart.held` is gone. How full the slots are is said
  once, globally: the グラフ header (`Member: n/m of k`, `Leader: h/cap
  of j`) and `task plan`'s first line (`実行枠 n/m · 枠待ちの起動 k ·
  配信待ち j`; `処理中 n/m` there, in `[run.admit]` and in
  `[run.overrun]` is `実行枠 n/m`, since 処理中 is no longer the slots).
- **An open escalation exempts a task from nagging only.** Before, a
  start kept for a slot on a task with an escalation open never went:
  `#startHeld` held it while `#factStatus` was not `in_progress`
  ("answer"), while `admitOf` admits the same start typed with a slot
  free (an answer task is outside the run queue: only the slot counts).
  Now a kept `agent new` / `issue assign` / `agent resume` / `agent send`
  goes when a slot frees, escalation or not. DevHub's reminders
  (`needsHandling`: "continue or escalate") stay exempt while an
  escalation is open — tested where the loop gives one (`#sweep`) and
  again when it is sent (`#validHandlingStart`), with a slot free or not.
- **Off still holds a kept start — the one difference left, on
  purpose.** Off is the person's stop, not a slot: DevHub launches off,
  and a start kept in `tasks.json` must not fire before the person turns
  the orchestrator on. So a kept start (a pinned task's aside) waits while
  off, though one typed in off with a slot free goes at once (`admitOf`
  does not read the mode). Closing it would mean one off rule in the
  admission for both paths (exempting the person's own starts), which
  holds the leader's direct starts in off too; not done here.
- **The plan is checked once, when typed.** Before, a kept start was
  held while a gate or a task put before it meanwhile made its task wait,
  though a start typed with a slot free would have gone. Now it goes
  when its slot frees; `TellService.runQueued` does not run
  `waitingProblem` again (as it already skipped the rule table and
  direct mode's refusal). `task unqueue T` calls it off.
- **The leader's line is one line.** `task.needs_handling`'s onset said
  「実行枠は埋まっている … 起動を預ければ … (処理待ち)」 or 「実行枠が空いていて、
  待ち行列でこのタスクの番になった」 by the slots; it says one thing now
  (start a member: `agent new --task T` / `issue assign … --task T`),
  and `task new` no longer answers 「It is N in the run queue」.
- **The fork pump holds a kept start as an admitted one** (the person:
  「スロットが空いているかどうかで何かが変わるのはおかしい」). Deliveries
  about a task — the person's words to the leader included — wait while
  its member has the work (`#processing`): an agent at work, a start
  admitted, **or a start kept for a slot**. So they reach a handler at
  the same logical moment, the end of the member's turn, whether the
  start went at once or waited for a slot. Before, a kept start held
  nothing: with the slots full the words reached a handler first, which
  could replace or drop the start. **The rule for off**: a start held by
  off alone (the mode off, the task not pinned: `#heldByOff`) holds no
  delivery — off holds it for as long as off lasts, and a start typed in
  off is held too, not admitted, so the words go at once on both paths.
  What the slots decide is only when; what off decides is the same
  whether the slots are free or full.

What is not the queue and stays: one handler per subject, the hold while
a member works, the turn order of the run queue (the plan order), and
`TellService.runQueued`'s re-run of the command's own checks of the
outside (a Workspace closed meanwhile fails the launch, `start_failed`).
**Where the queue may show** (the person): the queue is transparent
*inside* the Orchestrator's world — how tasks are handled, what the
agents receive, the task states the board shows. A view that exists for
the person to inspect the internals may show it: the Leaders row
(`OrchestratorForks`) lists each waiting delivery with why it waits
(`Queued: …`), and `orchestrator forks` does the same; the header's
global counts say how full the slots are.

### Pinned tasks

A node of the graph can be **pinned** by the person (ピン留めする in its
popover; `Task.pinned`, kept in `orchestrator-tasks.json`; the node says
ピン留め). The task's full page has no pin of its own. A pinned task **goes as in full whatever the mode**
— one rule, read in one place (`OrchestratorService.#pinnedEvents`, the
dispatcher's `modeOf`):

- **Off + a pin** drives that one task to its end while everything else
  stays held: its kept start and reminders are carried out, and its
  leader deliveries go as in full. A line that went while off is not said again
  on turning on.
- **Saving or full + a pin**: its
  handler starts past `FORK_CAP` / `SAVING_FORK_CAP`, and its start past
  `max_running` — the person: 「起動を妨げないが別のキューにいるとか
  占有しないとかではない」. **It still counts.** With a limit of 2 and two
  running, the pinned task's start makes it 3/2; when one ordinary task
  ends it is 2/2 and nothing ordinary starts; when another ends, 1/2, one
  does. The same holds for the handlers.
- **A pinned task takes its place first.** A pinned task in the run
  queue holds a run slot while it waits — also while it is 確認中, its
  leader not having started it yet (`queueBookOf`) — so a free slot goes
  to it before the ordinary work. A handler: the pump starts the pinned deliveries first
  (past the cap), then the rest (the person's own words, which otherwise
  go ahead of everything waiting, included). A pinned delivery held by
  anything but the cap — its subject, its task 処理中, no session to fork
  — holds **no** handler place: it could not use one, and holding it
  could starve every other delivery (in saving, two such fill both places
  and nothing runs with handlers free).
- What is **not** a cap is kept: one handler per subject at a time, the
  hold while the task is 処理中, and there being a session to fork at all
  (a router with none is asked for its init first; no profile usable holds
  every start). The router's turn holds no fork.
- **Not about the task, not pinned**: `gate.check` (the checks of every
  gate, grouped) still waits in off, and GitHub is read as off reads it
  (the linked items every `OFF_LINKED_INTERVAL_MS`). The plan review and
  the timers stay off.
- `task done` drops the pin; the pin is the person's alone (the window,
  `setOrchestratorTaskPinned`). `task plan` marks the node `· ピン留め`,
  `task show` says it (`ピン留め (by the person)…`), and `task plan --json`
  and `task show --json` carry `pinned`.

### The loop: one pass decides every task

**Decision** (the person: 「`neglected` になること自体ありえないはず」, with
the loop below). DevHub's periodic pass (`OrchestratorService.#sweep`, on
every projection and at least every `SWEEP_INTERVAL_MS`) is the one place
that decides, for every open task in the plan order, whether a member is
started or told to go on. Nothing else starts a member per pattern; the
leader's own starts (`agent new --task`, `issue assign --task`, `agent
resume %T`) are what its handler does when the pass hands it a task.

```
for task in plan order:
    if task is 処理中, 確認中, 回答待ち or 待機:
        continue            # running, waiting on something, or escalated
    if task has a member:   # bound, live, idle, has worked on it
        remind the member   # continue your part, or escalate (the completion report when all is ready)
    else:
        hand it to the leader, who starts a member
```

- **Skipped**: 処理中 (an agent at work, a start or a reminder given —
  admitted, or kept for a slot), 確認中 (a line about it with the leader —
  a handler on it, or waiting for one), 回答待ち (an escalation open), 待機
  (a gate, a predecessor, its cards). Also while CI runs on its own pull request
  (`Breach.inFlight`: the outcome decides) and while DevHub checks a
  workflow turn of it.
  A member stopped on a permission prompt makes its task 回答待ち: the
  pass raises the prompt on the board first ("A managed agent's permission
  prompt").
- **A member** is an agent bound to the task, live, idle, that has worked
  on it (`#handlingMember`, `pickTaskAgent`). DevHub queues the reminder
  (`task_pr_handling`, `workflow_handling` or `missing_escalation`): it
  enters the start queue (the task is 処理中 at once), goes through the
  one admission (`admit`) and takes a slot when it is sent. It is nagging:
  when it is sent its condition is tested again (`#validHandlingStart`:
  no escalation open, the member idle and unchanged, nothing moved), and
  dropped if it no longer holds — the same test with a slot free or not. A member holding a draft the
  leader returned is reminded like any other (the reminder asks it to go
  on or escalate, which is resubmitting the draft).
- **No member** — none bound, the bound ones gone, or the live ones not
  idle (`error`, `unknown`, `waiting`) or never at work on it: the task's
  `task.needs_handling` goes to the leader (`#leaderHandles`), whose
  handler starts one. DevHub cannot start one itself: `agent new` takes the
  Workspace, the profile, the agent's name and, in a clone's main checkout,
  the branch and the worktree's folder, and DevHub derives none of them
  ("Managed agents"). A workflow task with no live agent goes to the
  leader as before (`workflowNeedsLeader`).
- **The gates stay**: every start and every reminder goes through
  `admit` (the slots, `max_running`, a pinned task past them); the mode
  holds what it holds (off holds the kept starts, DevHub's reminders and
  the leader's lines but a pinned task's — the task shows 処理中 or 確認中,
  never 放置);
  a member is never reminded while it works (処理中 is skipped), and is
  woken again and again while the task stays 放置 and has no open
  escalation, with no delay: as soon as it is idle again after a turn of its
  own since the last wake (`lastNeedsHandling`: the condition's fingerprint
  and the member's `workedAt` then). One wake is outstanding at a time: no
  second one before the member has taken a turn, so the loop never spins
  without an Agent turn in between. The reminder names the three ways out: continue the work;
  if stuck, `escalation new --task T …` for the master; if DevHub itself
  misbehaves, a 「DevHub への要望:」 report; and says not to end a turn just
  to wait for a background task.
- **Nothing stays 放置.** 放置 is what a pass finds before it acts, never
  what it leaves (with no waits between wakes, it reads 放置 only within
  one projection, before the sweep that queues the wake or offers the
  leader the task):
  - a member reminded for a condition, idle again with the condition
    unchanged: reminded again once the wait is over, with no rule-based
    escalation from the reminders (only a start that failed twice in a row
    raises `task-needs-handling %T`, 回答待ち);
  - a leader's line said, its handler's pass over and the task still 放置
    (whether the pass moved something else or not): the ladder climbs from
    the pass — a retry to a fresh handler at once, and again each time a
    pass ends without a start, without limit and without delay (a delivery
    outstanding keeps the task 確認中, so none is sent over it), until a
    member starts or an escalation is raised. DevHub raises no escalation
    for inactivity, a task with no member and an ephemeral one included;
  - a queued start that fails is the leader's (`start_failed`); a second
    failure in a row raises `task-needs-handling` (回答待ち), so a launch
    that keeps failing never loops through the leader.

  放置 that lasts: nobody can act on it (`task.needs_handling` filtered out
  of `[orchestrator] events`, no orchestrator running, the
  leader's next offer not yet read), or a wait the states do not name yet — CI running on
  its own pull request with nothing else to act on (`Breach.inFlight`),
  and DevHub's check of a workflow turn while it runs. Both end by
  themselves, and the pass takes the task out on the next look.
- **Done** (完了): the person accepts the task's completion report
  (`escalation new --review`, 完了): DevHub closes it; or `task done`
  (`finishTask`: the latest review accepted, the main leader's
  housekeeping, an ephemeral task, a Project workflow's completion).
  Either is refused while a linked Issue or pull request is open.

Before this (since "route task work to its member"), the pass reminded an
idle member and sent the leader only a task whose agents were gone
(`lostAssignment`) or that had a workflow. A task that never had an agent,
or whose agent was live but not idle, stayed 放置 for good (「A task
needing assignment stays visible on the board」); a member reminder
escalated once left the task 放置 after the escalation closed; and in off
the pass skipped every task but a pinned one.

### Task states

One model, internal and on screen (`model/taskState.ts`). A task's state
is **derived**, exactly one at a time, by **one function**
(`taskStateOf`) from DevHub's two queues (the agent start queue and the
event queue), the agents' status, the gates and edges, and the open
escalations. The invariant, the graph, `task plan` / `--json` and the
header all read it; nothing else decides.

| State      | When                                                                                                                                            |
| ---------- | ----------------------------------------------------------------------------------------------------------------------------------------------- |
| 処理中     | its member has the work: an agent of the task is working (working or background, not stopping, not upkeep), or a start or an instruction is given for it and its agent is not at work yet — admitted, or kept for a run slot alike |
| 確認中     | the leader has it: an orchestrator handler (a fork) is handling a delivery about the task, or a delivery about it waits for one (the handlers' queue, what the dispatcher holds, the state lines due) |
| 回答待ち   | an escalation of the task awaits the person's answer                                                                                            |
| 待機       | behind a gate or a predecessor task, or held by its cards (ブロック中 / 寝かせ中 / 担当が他の人)                                                |
| 放置       | runnable, with no work or start pending: what the pass (above) finds and acts on in the same step, never a state that lasts |
| 完了       | internal only, not drawn                                                                                                                        |

On screen (board, Sidebar, popover, task page) waiting is the one word
"Waiting", whatever holds it: the reason (blocked, parked, not mine, cards
unread) is the CLI's (`task plan`, `task show`), not a second label. The
task's popover (in its head) and task page add a **Step** line when its Issue is
on a workflow Project: the workflow state it matches, with the Project's
name. A task matching none shows "in no step" as an anomaly (the primary
entry point reset guarantees one); a task with no workflow has no line.

No state says a task waits in a queue ("The queue is transparent"): a
start kept for a slot is 処理中, a delivery waiting for a handler 確認中,
as when there is room. **放置** is a runnable
task with no work or start pending, and the pass ("The loop", above)
takes it out at once: a reminder for its member (処理中), or its line to
the leader to start one (確認中). The member continues their work or
raises an escalation with their results and what remains. When the whole
task is ready, they file a completion report. The leader screens the
member's escalation before it reaches the person.

**Precedence**, when several hold: 処理中 > 確認中 > 回答待ち > 待機 >
放置. A start kept for a slot on a task that has an escalation open, or
that later gets a gate, shows 処理中 and launches when its slot frees, as
it would have with a slot free.
Deadline risk (遅れ気味 / 間に合わない / 期限超過) is a flag beside the
state, never a state.

- **放置** appears as `not_blocked` in the task's diagnostics. A reminder
  enters the start queue, respects the plan and the execution slots, and is
  sent once for the same unresolved condition. If the condition remains,
  DevHub raises a rule-based escalation. A task with no member goes to the
  leader instead ("The loop"). Other deliveries about the task still show
  as 確認中. An agent with a message still to send is counted as
  working.

- **Deliveries are held while the task's member is at work** (`ForkPool.pump`,
  `holds`): a delivery about a task whose agent works, or whose start is
  admitted or kept for a slot, stays in the event queue and goes to a
  handler only once its agents stop, so a member's turn and a handler
  never overlap. A start held by off alone holds nothing ("The queue is
  transparent"). Nothing bypasses it, the person's words to the
  orchestrator included; their words to an agent go to the agent directly
  anyway.
- **No graces.** The answer windows (`HANDLED_SETTLE_MS`,
  `STALL_GRACE_MS`, `#settling`) and `beginStart`'s task exemption are
  gone: the states say what they approximated. `beginStart` remains
  only so a new agent is never read as `agent.untasked` between its
  creation and its bind.
  `timer.review_plan` has the priorities re-checked.

### Gates: every one names who satisfies it

```text
devhub --tell task gate new --before 13 --until changed:upstream/lib#130 --by 'upstream maintainer' --expect 3d
devhub --tell task gate new --before 15 --until "external:'Bob の Slack の返事'" --by Bob --expect 2d
devhub --tell task gate new --before 9 --until time:2026-11-20T10:00 --expect 2026-11-20T10:10
devhub --tell sure 6f1c…            # an agent's gate is held for a second look first
devhub --tell task gate pass 4 --note "Slack で OK"
devhub --tell task gate wait 4 --note "Slack のスレッドを確認: まだ返事なし"
```

- A gate holds 1 to 8 conditions (`model/gateConditions.ts`), **any of**:
  the first met satisfies it. **A met gate is deleted from the plan at
  once** (`withGateMet`) — a condition read true, `task gate pass`, a time
  come: its edges go, and a task it alone held is a root, runnable, and
  joins the run queue by its order. Nothing waits on a gate that has
  nothing left to say (an Issue reopened after its gate was met changes
  nothing). Only the file keeps a short record (`emptiedGates`, with what
  met it), so a later `task gate pass` or gate made on a closed item says
  it was met and deleted; tasks keep no history of it. To wait again, the
  orchestrator adds a new gate.
  A gate's check pending when it is met simply goes with it; `task gate
pass` on it says it was met and deleted. A file from when met gates
  stayed has them deleted on load. It is
  plan bookkeeping: it moves the tasks' `rev`, never a question's premise.
  - `changed:<owner/repo#N|URL>`: met by any change to the Issue or pull
    request as read (its state, a comment, a review, a thread, a label, an
    assignee, a push, its lane), counted from the first reading once the
    gate is armed; the met record says what changed. **Only on an item
    outside the held tasks' own lane sets** (waiting on our own change is
    not waiting): someone else's Issue or pull request. The one-outcome kinds (`issue-closed:` …
    `pr-approved:`) stay refused at `--until`; a stored one is read as
    `changed:`.
  - `checks-passed:` / `checks-failed:` are gone (the person:
    「IssueやPR変更のゲートは削除…ゲートの有無にかかわらず普通に通知して
    ほしい」): a pull request's checks are notified as they settle, never
    waited on. They are refused at `--until`; a gate stored with one is
    removed ("Kept consistent" below).
  - `cmd:'<shell>' every=10m`: run on the machine and in the folder of the
    gate's satisfier (an agent, or a task's last agent), else here, every
    `every` (at least 1m, each run at most 60 s) while an orchestrator is
    assigned; met on exit 0. Stopped when the gate is met or removed.
  - `time:<datetime>`: met when it comes — in every mode, since time
    passes whatever the mode; what it frees waits as state does.
  - `external:'<what>'`: what only its satisfier can say (a reply on
    Slack). Met when the orchestrator says so: `task gate pass G`.
  - `lane-left:` is gone: a parked card holds its task by itself ("The
    task's cards"), with no gate. It is refused at `--until`, and a stored
    lane gate is deleted on load (logged, with a notice).
- **When a gate may be added** (`Plan.gateRefusal`). Every task it holds
  must be **blocked** by its cards — its Issue's Project workflow state is
  `work = "waiting"` or `"deferred"` ("Project workflows") — or have **no
  card** at all (a plain task). A card not read
  yet refuses (whether the task is blocked is not known). The kinds are
  `cmd:`, `time:`, `external:` and `changed:` (outside the task's own
  cards); `checks-*:`, `lane-left:` and the one-outcome kinds stay refused.
  **`--expect` is required** on every gate: past it, the gate is on the
  ladder (`gate_overdue`). It is checked when a gate is added or put
  before more work (`task gate new`, `task after T g` / `task before`,
  `task new --after g`), and refused while a question is open on the task.
  **Task-to-task edges are free** whatever the lanes, refused only on a
  cycle.
- **Kept consistent** (`OrchestratorService.#keepGatesConsistent`): on
  startup, on every plan change and on every reading. No gate the rule
  would not allow stays, however it was made:
  - blocked with no open gate before it: `task.needs_handling`
    (`blocked_no_gate`, 「カードがブロックされたレーンにあるのに、何を待っているかが記録されていない」),
    through the ladder as any reason, except while an agent of the task is
    at work (it is 処理中 then, and the line waits until the agent stops).
    The handler records what is waited on as a gate, or, if the task is
    really not blocked, tells the worker to change the lane on GitHub;
  - a gate before a task no longer blocked (its Issue left the waiting
    workflow state): the gate's edge to the task is taken off (the gate
    with it when that was all it held);
  - a `changed:` gate on what has become the task's own card: its edge to
    that task is taken off;
  - a gate with `checks-*:`, or whose `--by %X` waits, through other
    gates' satisfiers, on what it holds: removed whole. (One whose `--by` is a
    task it holds, or after it, stays and holds nothing: `Plan.selfHeld`.) These need no card, so they do not wait for GitHub's
    first complete pass; the card rules above do, and a card not read yet
    removes nothing;
  - each removal is logged and goes to the orchestrator with its reason
    (`custom.gate_removed`, naming the tasks it was before); with none
    assigned the notice is kept in the task store, across restarts, until
    one is. The decision log holds only the master's decisions;
  - every gate met while the cards are still blocked: no lane moves — the
    task is blocked with no gate (above); forgotten, it is said again.
- **A second look, for an agent's gate** (`main/cli/tell/confirmations.ts`).
  A gate an agent adds (`task gate new`, or one put before work by `task
after` / `task before` / `task new --after g`; a caller with an agent's
  `DEVHUB_ORIGIN`) is checked in full and then **not written**: the answer
  is a short prompt per condition kind (`GATE_RECONSIDER`: for `external:`
  and `cmd:`, assign the item to whoever blocks it or make it an edge; for
  `time:`, use `external:` when it is someone's word; for `changed:`, can
  an assignment say it) and 「それでも進める場合は devhub --tell sure
  <confirm-id> を実行してください。」. `sure <id>` runs exactly the held
  command (its arguments, caller and context), checked again then, and
  answers as a gate made. Only the agent given the id may use it, once;
  ids live in memory, cleared when that agent's turn ends or it stops, and
  on restart. Another, used or cleared id: 「confirm id … は見つからないか期限
  切れです」. The person's own calls and DevHub's are not held.

- **DevHub moves no card, and a blocked task starts as any other.**
  DevHub only reads lanes; it never writes one (a lane is changed on
  GitHub, by a person or a worker). A task whose Issue's workflow state
  is waiting may have agents started or resumed on every path (`agent
new --task`, `issue assign --task`, `agent resume`, `agent send`, the
  person's own resume), and a queued start of it is carried out as for any
  task, through the one admission (`admit`). While an agent of it is at
  work it is 処理中 (as for any state), and `blocked_no_gate` is not said;
  once the agent stops it is 待機 (ブロック中) again, and the line comes
  back if no gate records what it waits on.
- **A gate DevHub cannot check is asked about** (`checkedGate`): one with
  an `external:` condition — what only a party outside DevHub can say.
  Every other kind DevHub reads itself, whoever its satisfier is (a
  `changed:` by `upstream maintainer` is read off GitHub, not asked
  about), so a party's name alone does not make a gate asked about; its
  word does.
  - **One cadence for every such gate**: every **30 minutes**
    (`GATE_CHECK_EVERY_MS`) its check is **due** (`Plan.checkDueAt`), **on
    the wall clock's slots** — :00 and :30 — the first slot at least half
    an interval after it was armed or last answered "still not". No gate
    sets its own: how often the person's world is asked about is not the
    orchestrator's to choose, so there is no `--check-every` (a flag
    given is refused as unknown; an interval a gate kept in the tasks file
    from before is ignored on load). So every gate due falls due in the
    same slot. A constant, not a setting: the pure plan reads it without
    the settings threaded through. A timer is armed for the next slot
    (`planNextAt`); nothing polls.
  - **`gate.check`: every gate due at once, in one event.** It is said
    when they fall due — 「満たされていますか？」, one line each, whole:
    `gate=5 「Bob の承認」 by human: Bob — 待っているもの: %19。前回の確認:
10:12「Slack: まだ返事なし」。30分ごとに聞く。task gate pass 5 / task gate
wait 5 --note "…"`. It is **the one deliberate exception to one event per
    fork**: a single look — one Slack search, one mailbox — often answers
    several, and a fork per gate would search again for each. Grouping is
    not by satisfier or source: everything due goes together, which with
    the slots is usually what one search answers anyway.
  - **The orchestrator answers** either `task gate pass G --note "…"` (met)
    or **`task gate wait G --note "<what it checked, what it found>"`**: not
    met yet. The wait records the check (`checked: { at, note }`), and the
    next check is the next slot. `--note` is required: the
    evidence is the point. It is refused on a gate DevHub reads itself, on
    one met, and on one not armed yet.
  - **Unanswered**, a check stays due: it is in the next `gate.check`
    again, every 30 minutes until it
    is answered. It is never stalled for want of an answer: a stall is
    the expected time's (`task.needs_handling` (`gate_overdue`), below); a gate past its expected
    time is asked by its `task.needs_handling` (`gate_overdue`) line instead of `gate.check`, so
    the two never go for one gate at one moment.
  - The graph shows such a gate's last check and its next (`確認 10:12 →
次 10:42`; the note, who and when it is expected on hover); `task
plan` and `task show` say `checked every 30m, last …`.
- **The satisfier** (`--by`) is required at registration — a gate with
  none is refused: _nobody driving it is what leaves work waiting for
  ever_. It is an agent (`agent=<id>`), a task (`%7`), or a named party
  outside DevHub (`upstream maintainer`). **Never the person**: `--by` a
  party starting with `human`/`person`/`人` is refused. The orchestrator is
  the person's stand-in, nobody gates their own work on themselves, and a
  gate is not on the person's board, so they would be waited on without
  knowing (project-items#49). Work only the person can do is asked for with
  an escalation. A gate of times alone is the
  clock's (`clock`, given by itself).
- A gate **holds something**: `--before` at least one node (refused
  otherwise); `--after` makes it armed only once those are satisfied.
- **An empty gate is deleted the moment it is empty** (`withoutEmptyGates`,
  on every change to the tasks file and on load). Empty: it holds nothing
  — no open task after it, and no gate after it that holds something
  (its tasks done, its edges out removed with `task after` / `task before
--remove` or `task gate` edits, a question releasing it, its successors
  gone) — or it has no condition left. A gate whose only successor was an
  empty gate is empty in turn. One rule for every path: the escalation
  release (`releaseGates`) only takes the gate→task edge off and leaves the
  rest to it, so its `whole` is whether the gate went. It is recorded —
  `gate 5 「…」 空になったので削除` on the last task it held (`history`,
  marked `emptied`, so it is not read as met: no `task.needs_handling` (`not_blocked`) onset, no
  plan review's 「満たされた」) and on the file (`emptiedGates`, the last 30)
  — and nothing else: no event, no state, no task's `rev` (it held
  nothing). `task gate … G` on one says it was deleted as empty. A gate
  voided by its satisfier (`Plan.selfHeld`) is not empty: it keeps its edges and stays, holding
  nothing, as said above. A stored gate whose conditions do not read is
  left out on load, its edges with it.
- **A question on a task takes the gates off it**: once an escalation on
  T is shown, the unmet gates directly before T no longer hold it — their
  edges to T go, and a gate that held nothing else goes with them. T waits
  on the answer instead; the orchestrator puts back what is still needed
  ("Escalations: yes in any order").
- **A gate never watches a closed item** (the person: 「もうクローズされて
  るのに changed ゲートとかがつけられた場合、即座に resolve して。closed
  なものを監視することはないです、ほかのも」). One of its items read as
  closed or merged meets it at once, whatever its condition (`changed:`, a
  pull request's checks) and whether it is armed or not —
  made on one (`task gate new` says so: "met it at once … Nothing is waited
  for"), kept from before (met on the first reading after a restart), or
  closing while it waits (`changed:` says what changed). Its record reads
  `#123 は既にクローズ済み (closed) のためゲートを即座に解除`, and so does the
  freed task's `task.needs_handling` (`not_blocked`) onset. An item not read yet is accepted, and
  the first reading that finds it closed meets it. With the gate gone its
  item is no longer read for it (`taskItemLinks` reads the items of unmet
  gates only).
- **A gate's targets are links** (the person: 「待つものの対象とか url に
  できるのはして」). `conditionUrls` says where each condition opens: a
  `changed:` item at its Issue or pull request (one named
  the short way resolves to `/pull/N` once read), a `checks-*:` item at its
  pull request's `/checks`, and every URL `findUrls` finds in an
  `external:` condition or a gate's note; `cmd:` and `time:` open nothing.
  The wire carries them as `urls` on each condition, each gate node and
  each released gate, and every place that names a target shows them with
  the link chip (click, Enter, the right-click menu): the gate's popover
  (the graph node is itself a button, so its links live there), the task
  popover's 前 list and the full task page, an escalation's 外したゲート, and
  the history records and `task.needs_handling` (`not_blocked`) onset lines, whose URLs are links
  in the text. Task predecessors stay the node links that move the
  popover. The CLI prints the full URL beside the short ref: `task plan`,
  `task show`'s `after:` and the delivered "met" lines.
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
- **A deadline that passes** with its task open is an **escalation to the
  person**, raised by DevHub once per deadline (`byDevhub`): its
  recommendation moves the deadline to now plus the work left at the pace
  it was set with (at least an hour), reversible (it can be moved again),
  carried out by DevHub on "yes" (`--action deadline:`); it waits after any
  pending escalation it overlaps. The task's line is `overdue` until then.

### Stalls: nudge the root cause, never the waiter

- **A task nobody is moving** is in no queue for an instant ("Task states"), said at once as
  `task.needs_handling` (`not_blocked`) and again while it stands ("The invariant"). There is no
  second, slower stall for a task: one concept, one line. A task with an
  open question is the person's move (回答待ち). An answer has no window
  of its own any more: while it is queued or being handled the task is
  確認中, and once handled with nothing moving it is enqueued again at
  once.
- **A gate** is the plan's: when a chain of waiting is stuck on one,
  DevHub follows it from each waiting task through its unsatisfied
  predecessors to the **deepest open gates**, and only those are nudged
  (`task.needs_handling` (`gate_overdue`), naming the waiters it holds up); the waiters never are.
  A gate is **stalled**:
  - **past its expected time** (`expectAt`): from when it was armed,
    `--expect` (a duration, or a datetime) when given, else by kind —
    checks 2 hours (a CI run or two), an Issue or pull request 3 days
    (someone's review), a command 1 day, a party's word 2 days — and a
    time gate when it opens, plus 10 minutes' grace.
    Its line names the satisfier and what to do (drive that task, ask that
    agent, chase the party — for the person, an escalation "yes" can answer
    —, check and `task gate pass` / `task gate wait`, or move `--expect`),
    and what settles it. An external gate left unanswered is not a stall:
    `gate.check` asks it again.
- One timer covers stalls too: the next moment a gate becomes stalled is
  part of `planNextAt`.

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
  orchestrator sees the task through `task.needs_handling` (`not_blocked`) when its turn comes).
  **The person never resolves merges.**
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
  premise: { tasks: {id: premiseRev}, branches: {name: sha}, at }, byDevhub?,
  gatesReleased?: [{ id, words, until, by, whole }],
  cause?: { kinds: [types], words, fork?, followUp? },
  answer?: { markdown, at, option?, accepted?, executed?, direct?: { agentId, sentAt, note? } },
  withdrawn?: { at, note?, stale? } }
```

It is `open` until the person answers it (`answered`: in the window, or by
talking directly to an agent of its task, which DevHub records as
`answer.direct` — below) or the orchestrator takes it back
(`withdrawn`, `escalation withdraw ID [--note]`, or the task done). An answered or withdrawn one is never asked again: **a follow-up is a
new escalation** on the same task. `orchestrator-tasks.json` keeps only
the pending ones: one that closes (answered by the person or a handler,
withdrawn, stale, or closed by DevHub) is removed from the store at once,
and nothing of it is kept elsewhere — a completion report's verdict stays
on its task (`lastReview`: accepted or not), what `task done` reads. Ids
are given in order (`nextEscalation`), so an id below the counter the store
no longer holds is closed: a late answer or `escalation show` of it is
refused as closed. The window draws only the open ones. While one is open its task is 回答待ち. Two
open on one task overlap, so the second waits after the first
(`--after`), below; each is answered on its own.

**Done tasks leave the store the same way, at once** (the person:
「完了タスクは消して」). `orchestrator-tasks.json` holds exactly the open
tasks, what the board shows: a done task is removed in the change that
completes it, with its edges and its place in the queue. A done
predecessor is satisfied, so the edge just goes; nothing keeps a done task
(no gate, satisfier or question holds it). Ids are given in order
(`nextTask`), so an id below the counter the store no longer holds is
finished: `task show N` says so, an `--after` on it adds nothing and one
into it is refused. `task list --all` and `task plan --all` are refused.

**The leader drops a task that is not the person's**, by its judgement:
`task drop T` (the router and its forks only). Refused unless the task
has root cards and every one is someone else's (`not_mine`, all read) —
a task with no card ends by completion — and while an agent of it is
running or a start of it is queued, in flight or reserved (nothing is
stopped). Not done (no master OK): its pending questions withdrawn,
logged, nothing said. DevHub never drops a task by itself. Assigned to
the person later, its item is picked up as a new task (Ownership, below).

**The main leader's housekeeping.** The master lets the main leader —
the router itself, and the subagents of its own CLI — close (`task done`)
and drop (`task drop`) a task without their OK: no accepted review for a
close, no card condition for a drop (a live agent or a start still
refuses a drop, open links still refuse a close, and an open item of the
person's on a dropped task comes back as a new task unless it is
unlinked or closed first). Forks keep the rules above and ask the main
leader with a `リーダーへ:` line; a member, the gate checker and a
person's terminal are as before. What it is for is said once, in the
/devhub skill: changes that keep the work the same (consolidating
duplicate tasks or Issues, splitting or merging tasks, retitling,
reordering, fixing dependencies), never deciding that work is finished.

_Who is the main leader_ (`TellService.callerIsOrchestrator`): the caller
whose agent id is the live orchestrator's (`board().orchestratorAgentId`).
A caller's agent id is the last field of the `DEVHUB_ORIGIN` DevHub puts
on the agent's process when it starts it (the tmux session's environment,
or the SDK bridge's); every process the agent's CLI starts inherits it —
its tools and the subagents of its CLI, which run inside it — so they are
the main leader too. A fork is another agent DevHub starts (its own
process, its own id: `isFork`), so it is not. A role a caller states —
`DEVHUB_CONTEXT=role=router`, an argument — is never read for this. The
limit: `DEVHUB_ORIGIN` is an environment variable, so a process that
rewrites its own environment to another agent's id is taken for it;
DevHub does not check the asking process's lineage on the socket.

### Escalations: yes in any order

**If the person answers "yes" to every open escalation, in any order,
nothing breaks** (`model/escalationRules.ts`). These rules hold it:

- **The recommendation.** Every escalation carries one: `--recommend`
  (what "yes" does), and `--reversible [--undo <how>]` or `--irreversible`
  — both required, the refusal saying why. **"Yes" means take the
  recommendation**: the person's answer `はい`, `yes`, `ok` (and the like),
  or the option named `--recommend-option`. **With options, the
  recommendation is one of them**: `--option` without `--recommend-option`
  is refused, naming the options — except a review, whose recommended
  option is 完了, and a request for a secret, 済ませた, when they name none.
  The person then sees one button per option, the recommended one marked
  「推奨」, and no separate yes beside them: "this is done" is the 完了
  button, never a choice between 推奨 and 完了. With no options, the
  composer's yes button is labelled by what it does (「推奨: <the
    recommendation>」) and answers 「はい (推奨どおり)」. The recommendation must be **safe to carry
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
  (`--branch NAME@SHA`). Registration checks the footprint against other
  pending escalations. Combine competing options into one question. If a
  question depends on an answer, ask it when that answer arrives.
  - their actions must be carried out together: an edge that, with the
    pending ones', would close a cycle is refused as an incompatible
    alternative.
- **Revalidation, before the person sees it move.** An escalation records
  its **premise** when it is shown: each footprint task's `premiseRev` (its
  substance, above — never the plan's bookkeeping, so a `timer.review_plan`
  re-sort or a deadline moved does not withdraw it), and each `--branch`
  head. **DevHub never withdraws it**: a re-raise costs tokens and the
  person's view stays stable. The premise is checked when the answer
  arrives (below); withdrawing a moot question is the orchestrator's
  (`escalation withdraw`), prompted by the standing block on every
  delivery.
- **An answer on a moved premise** —
  is checked again as it arrives (`premiseProblems`). **Nothing is carried
  out**; the question is withdrawn; and the person's words go to the
  orchestrator as an ordinary `human.answered`, with a note: `前提が変わっていた
(%7 が変わった (rev 3 → 5)): 何も実行していない。…`. There is no
  separate kind: the person answered, so their answer is told. An action
  that cannot be carried out on the state now is the same.
- **Idempotent apply.** An answer to an escalation already closed, or not
  shown yet, changes nothing and tells nothing: a duplicate or reordered
  delivery of the same answer is a no-op (`AnswerOutcome.unchanged`). A
  closed one is no longer in the store: an answer to its id is answered
  "already closed" from the counter, and changes nothing.
- **Reversibility.** What "yes" does and whether it can be undone are on
  the escalation; the composer's "yes" carries it in its tooltip. **An
  irreversible one** (force-push, deletion, contacting another person,
  or deploying to production) cannot overlap another request to the person.
- **What it was raised in is recorded** (`cause`, `EscalationCause`),
  by DevHub when `escalation new` runs — never declared by the
  orchestrator: raised inside a fork, the delivery that fork was
  handling (its event or state types — `kinds`, e.g. `gate.check`,
  `task.needs_handling` (`not_blocked`), `timer.review_plan`, `human.answered` — and each with
  its subject: `gate.check (gate 5 「Bob の承認」)`, `task.needs_handling %7`,
  `人の言葉 (request %4)`), the fork (`fork-12`), and whether in a
  ladder's retry; raised by the router itself, what
  was last delivered to it (`リーダー: …`), else `リーダー (マスターとの会話)`;
  DevHub's own deadline question, `DevHub (期限が過ぎた)`; anything else,
  `unknown` — never a guess. Shown as a small line in the question's
  view and popover (`起票のきっかけ: gate.check (gate 5 「Bob の承認」) —
fork-12`), in `escalation show`, `escalation list`, and `--json`; and
  `escalation list --cause <kind>` lists those raised in that kind of
  delivery, in every state unless `--state` says — which triggers produce
  questions (on tasks behind gates, say) is read, not guessed.
- **Asking takes the gates off the task** (`releaseGates`). Raising a
  question on task T means the situation changed: T now waits on the
  person's answer, not on its gates — otherwise it waits twice, and
  `gate.check` keeps asking about a gate the question has superseded. So
  once the question is shown (at once, or a `waiting` one when its turn
  comes), **every unmet gate directly before T stops holding it**: the
  gate→T edge goes, and the gate itself (with its edges in) when T was all
  it held. **Task edges stay**: real work order is not "the situation".
  **While the question is shown, no gate goes before T**
  (`refuseGatesOnAsked`; the person: 「エスカレ出してるのにはゲートつけれて
  欲しくないなあ。逆にエスカレ出したらゲート外そうぜ」): `task gate new
  --before T` and `task after T gN` are refused — T waits on
  the answer, not on a gate. Once the question is answered or withdrawn,
  a gate can be added again if it is still needed. A `waiting` question
  refuses nothing until it is shown; then it releases and refuses.
  What went is on the escalation (`gatesReleased`), shown in its view and
  popover (`このエスカレーションで外したゲート: gate 5 「Bob の承認」`), said
  in `escalation new`'s reply and `escalation show`, and delivered with
  `human.answered` — each with the command that puts it back (`task
after T g5`, or `task gate new --before T --until … --by …` for one
  out of the plan), for the orchestrator to re-add only what the answer
  leaves needed. **Nothing is restored on its own**: a question withdrawn
  by the orchestrator leaves them for it to decide. DevHub's rule-based
  questions (`rule`) release and refuse as the orchestrator's do. Its
  deadline question takes nothing off and refuses nothing: the plan, its
  gates included, still stands; only its deadline is asked. It is part of asking, not of answering, and plan bookkeeping: it
  moves T's `rev`, never a `premiseRev` (a gate that goes leaves its
  predecessors' `rev`s alone: it held nothing else), so no question's
  premise moves, and the order of the answers is unaffected.

Because the footprints of the open escalations are disjoint, and an action
writes only inside its own footprint, the "yes" of one cannot move
another's premise: **the end state is the same in every order**. A
property test holds it (`escalationRules.test.ts`): 300 seeded plans with
up to seven escalations each, with gates before some tasks (shared or
not, which the questions take off) — some refused, some waiting, some on a
premise moved after asking, some with the plan's bookkeeping done after
asking (a deadline, an estimate, an edge taken out), which must withdraw
nothing — each answered "yes" in six random orders,
duplicates and early answers included, checking at every step that no two
open ones overlap, nothing is carried out on a stale premise, the plan
stays acyclic and the file reads back, that nothing is left pending, and
that every order ends in the same state; a failing case is shrunk to the
requests, edges and edits that still fail.

An escalation from before recommendations (version 1) has none: its
answer goes to the orchestrator as words, as it always did.

**The person answers in DevHub's window.** The board's composer is their
door (`answerEscalation` on the Agents page's bridge).

**What reaches the person.** The leader can release irreversible
decisions, completion reviews, and requests for credentials or secrets
only the person has. The leader resolves reversible questions. 「DevHub への要望:」 goes directly to the person.

**A request for a credential or secret** (`escalation new --secret`) is
for what an agent cannot go on without and only the person has: a CLI login
(`cursor-agent login`), an API key or token, an OAuth approval — neither a
test one nor one they explicitly allowed the agent to handle beforehand.
It says what is needed, where (which machine, which command) they do what,
and what goes on once done; the secret itself is never written in the
answer, which is logged. Its options are 済ませた / できない when none are
given; the router can only return it or pass it on, and the person's answer
goes to the worker, which checks that it works and goes on. It is on the
board, unlike a gate, which may not wait on the person
(`--by` `human`, `person`, `人`, `マスター` are refused).

**DevHub's handler or router answers for the person everything else**
(the orchestrator's job is the judgement a single agent cannot make —
consistency across tasks — made on the person's behalf).
`escalation answer <id> --yes|--option <text> --reason "<why>"
[--decision <id>]` (`OrchestratorService.answerFor`). What stays the
person's is **DevHub's rule, in the service** (`handlerAnswerRefusal` in
`model/escalations.ts`), refused for any command caller:

- an `--irreversible` one (force-push, delete, publish…);
- a `--secret` one: only the person can provide it, whatever the answer;
- accepting a review as complete: 完了, "yes", or the option of a
  recommendation whose action is `done`. Sending a review back
  (`--option 直してほしい` with the reason) **is** the handler's: when the
  person sent review A back and the same reason applies to review B, the
  handler sends B back in the same pass and has it fixed;
- a 「DevHub の不具合:」 bug report (rule `devhub-bug …`) and a
  「DevHub への要望:」 request: reports about DevHub itself;
- one with no recommendation (from before them: its reversibility is
  unknown), and one not open (waiting, closed).

DevHub's rule-based questions (the person talking to an
agent directly, taking one back, a deadline) are the handler's to resolve
and close: their text asks the orchestrator to act, and tells the person
that seeing one only means the orchestrator has not.

**The person's decisions are learned** from the decision log (above):
their answers, their words to a member (corrections) and their
instructions, each summarised with its scope. The charter tells every
handler to search it before deciding and to apply a decision to the other
open items its scope covers.

Only the router or a fork may run it (a worker's or a
gate-check's is refused; `--reason` is required). It goes the way the
person's answer does — "yes" checked against its premise and its action
carried out, a moved premise withdrawing it, an answer to a closed one a
no-op, so "yes in any order" holds — and the contact agent is told
(「DevHub (リーダー …) が人の代わりに答えました (理由: …)」); no
`human.answered` is dispatched, since the session that answered acts on it.
It is recorded on the answer (`answer.by`: `handler` or `router`, the
agent, the reason, the decision cited, the undo) until the question leaves
the store — at once, as every closed one; it is not a decision of the
master's, so nothing of it goes to the decision log. DevHub closes no
question as answered on its own (`escalation resolve` is refused by name).

**When the person writes to an agent directly.** When the person's own
composer sets working an agent bound to an open task, DevHub raises a
**rule-based escalation** ("Rule-based escalations", (a)) on that task,
one per agent while open: 「会話が終わったら内容に追いつき、決定や判断意思を抽出して計画・決定ログに反映すること。会話が完了したらこのエスカレーションを閉じてください」.
It is not an event: nothing goes to the orchestrator as the person's
words, and the task's open questions stay open — DevHub closes none. The
person's messages go to the decision log as a `correction`. Which
agents: the orchestrator itself, an agent on no task, and a maintenance
turn (below) raise nothing. A burst to one agent is gathered as before
(`DIRECT_QUIET_MS`, at most `DIRECT_BURST_MS`).

**The person writing to the orchestrator itself** closes nothing, even
naming `!12`: a question about it is not an answer, and what the session
reads as the person's words may be a fork's summary naming it. A question
ends by an answer or a withdrawal (`escalation answer` / `withdraw`).
Their words go to the decision log as an `instruction`.

**A maintenance turn is not work.** A turn that only compacts the
conversation — DevHub's keep-warm `/compact` just before the prompt cache
goes cold (`CacheKeeper`, sent with origin `auto-compact`), or a `/compact`
the person typed — raises no escalation, does not move a 待機 task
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

### One escalation per task

At most one escalation can be pending on a task, including while
the leader screens it. To combine questions, use `--replaces N` to
withdraw the old question and raise the new one in the same operation.
Only the person can close an escalation representing their direct
conversation.

- **DevHub's direct conversation and 「DevHub の不具合:」 ones** take the
  place of what is pending on their task: those are withdrawn as stale
  (「superseded by !M」, in `withdrawn.stale`) —
  something is off, so they are asked again once it is settled — and
  what waited after them goes with them. A direct conversation withdraws
  every one; a DevHub bug every one but a direct conversation or another
  DevHub bug, behind which it waits.
- **DevHub's other ones** (`unmanage`, a deadline, a
  completion report) **wait behind** the one pending on their task
  (`waiting`, after it): shown once it is closed, never replacing the
  person's question. One per rule while pending: a waiting one counts.
- **A managed agent's permission prompt** (`permission agent=… request=…`)
  stands beside them: it neither waits after another nor makes one wait,
  and nothing supersedes it — the prompt holds the agent now, and it
  closes by itself once the prompt is answered or gone ("A managed
  agent's permission prompt").
- **Existing state.** A file from before the rule may hold several on a
  task: they are kept as they are (nothing is withdrawn or raised for it
  on load); what is raised on such a task next follows the rule.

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
or, on the Orchestrator screen, of the task's linked Issues and pull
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

| section                 | what                                                                      | required |
| ----------------------- | ------------------------------------------------------------------------- | -------- |
| `## 背景`               | what this is about, all a newcomer needs (warned of when absent)          |          |
| `## やったこと`         | what was done and found                                                   |          |
| `## 決めてほしいこと`   | the one decision, as a question, its options and what each leads to       | yes      |
| `## マスターに聞く理由` | why it is not the orchestrator's: what cannot be undone or reaches others | yes      |
| `## 推奨`               | the recommended choice, and why (warned of when absent)                   |          |
| `## 確認方法`           | a URL to try, screenshots (`--attach`), PR and Issue URLs, a diff summary |          |

`escalation new` validates the brief and refuses
a body without `## 決めてほしいこと` (also read as
確認してほしいこと, 判断してほしいこと, Decision needed; any heading level,
not inside code); a body without `## マスターに聞く理由` (自分で決めない
理由, Why I'm asking), or with an empty reason section; a `#12`, `PR 1234`
or `Issue 56` in the body that no
URL in it or in `--link` points at (`/pull/1234`, `/issues/56`,
`devhub:escalation/12`, `devhub:task/12`); and a title that refers to anything by number —
the title says the decision in words, the number is a chip.

Background, a recommendation section and verification evidence help the
person judge the request. Fill in missing evidence before releasing a
completion review. References to an earlier conversation and body
options without matching buttons are refused at intake.

### A member writes it, and the leader screens it

A member finishes the work they can, then raises an escalation to the
leader using the same format for every question. The leader answers
directly when they can decide. If the person needs to decide, release
shows the original title and body. The release check verifies that the
reason justifies involving the person.

A 「DevHub への要望:」 is anyone's — the
leader, a fork, a member, an outside caller, on an ephemeral task too — and
goes straight to the person (no screening); `--recommend` and
`--reversible` may be left out, and its option defaults to 「DevHub を更新し
たので読み直してほしい」 (`REQUEST_UPDATED`).
**It alone may leave `--task` out**: DevHub then makes a task to track it
— 「DevHub の不具合/要望: <the title's rest> を追跡」 (`trackingTitle`), placed
as any new task (the default deadline, the lowest priority) — and raises
it there, its contact the member who raised it (so the answer, the
default 「読み直してほしい」 included, comes back to it; a leader's has none)
though it is not that task's agent; the caller stays on its own task, whose
one open escalation is still free for its completion report. A refused
one leaves no task behind; `--replaces` and `--agent` need
`--task`. A worker's context does not fill `--task` or `--agent` in for
it (`withContextDefaults`); any other escalation still requires `--task`.
Report DevHub problems even if work can proceed. A problem that blocks
the task or keeps notifying without end goes on that task (`--task T`); one that only makes the work less efficient leaves
`--task` out. The default option and the upgrade's withdrawal (below) are
as before.
DevHub's rule-based escalations are its own and unaffected.

A worker's escalation is born `screening`: it is **not on the person's
board** and does not make its task 回答待ち. It goes to the router (the
orchestrator, as a `custom.escalation_screening` delivery), who reads it as
someone who knows nothing of the work, and judges it if it can; when it
cannot, it says why (the `screening` text words this): information
missing → send it back (never investigate itself); its own recommendation
but not its decision (irreversible, a deliverable to accept, or a secret
only they have) → pass it on.
The line is in the one event queue the handlers read, about its task: while it
waits there, or the router has read it and not decided, the task is
**確認中** (never 放置, never read as stuck by the invariant), as while
the router is on it, and 回答待ち only once it is passed to the person:

| verdict               | command                                            | what happens                                                                                                                                                                                                                                                                                                             |
| --------------------- | -------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| send it back | `escalation return N --reason …` | The brief stays available to its member for revision. Name the evidence or sections that need work. |
| answer for the person | `escalation answer N --yes\|--option … --reason …` | what can be undone, or follows from the person's decisions (`decisions search`): recorded with its reason on the answer.                                                                                                                                                                                                 |
| pass it to the person | `escalation release N --reason …`                  | only an irreversible decision, a deliverable to accept or a request for a secret, and only one that passes the checks again (`release` refuses what does not stand alone, or a reversible one that is neither a completion review nor a request for a secret): it turns `open` and its gates and premise are taken then. |

Use the escalation itself as the evidence for screening. If it lacks
information, return it with the exact gaps. The member can edit the
Markdown in a file and resubmit without re-entering the recommendation,
options or links:

```sh
devhub --tell escalation show 12 --body > escalation.md
devhub --tell escalation revise 12 --body - < escalation.md
```

The revision goes to screening as a new escalation. If recommendation,
options or links need to change, use `escalation new --replaces 12`.

### Answers go to the worker

The person and the worker talk directly: a person's answer in words to a
worker's escalation (one the router passed on) goes to that worker **as
typed**, with no handler or router between (`workerAnswerMessage`). Nothing
relays it. The router is only told what was said, in the form of a fork's
summary (`[リーダー] !N: マスターが X に直接答えた…`, a record: nothing to
relay, it answers 「了解」); the answer is also in the decision log
(`decisions search`). An
answer goes only to whoever acts on it: the leader's own question
(「DevHub への要望:」) to the leader; a rule's リトライ is DevHub's own,
and the rest of a rule's reach the leader only to act on. Reviews, DevHub's own rule questions and a
"yes" to the recommendation keep their own paths.

DevHub's own `custom.escalation_screening` line is delivered whole (its
instructions are the point); a script's custom line is cut to 200
characters.

The router never rewrites it: if it is not enough, it is returned. So the
author of what the person reads is always the worker, and the one who wrote
the body is the one who receives the answer. Returns and releases are
logged, the board's card carries who passed it and why, and `escalation list`
shows every escalation DevHub keeps with its state — `screening` ones
included, since no board shows them yet (`--state screening`: only what is
waiting for the router).

**A screening escalation never sits unseen.** Its line is sent once when it
is raised, but the line can be lost while the escalation stays `screening`:
DevHub restarted (the queues are not kept, the escalation is), the line was
dropped, or a leader read it and ended its pass with no verdict. So every
projection checks (`#chaseScreening`): each `screening` escalation whose line
is in no queue — the dispatcher's, a handler's waiting, running or failed and
held, or the router's turn on it — is sent again, logged. After
`SCREENING_TRIES` (3) sends with no verdict, DevHub passes it to the person
itself only if it passes the release checks. Otherwise it stays with the
leader. DevHub records a `screening_stalled` bug note in either case. With no orchestrator assigned it waits for one. Before this, a
lost line left the task 確認待ち (then a state) at a place past the
queue's end (the master: two tasks sat at 確認待ち 5 and 7 for almost a
day; past the end is where the board numbered a screening task whose line
is in no queue). A
pinned task's screening line goes as the task's own lines do (past off's
hold, pinned first).

The command refuses, beside the missing sections, a title with a number, a
bare `#12` or `PR 12`, and: words that point outside the body (前回, 先ほど,
上記のタスク, as discussed…), and lettered choices — `(a)`, `(b)`, `(c)` in
the decision — that the `--option`s do not match one for one, each naming its
letter, so the recommended choice is a button.

### The contact agent, and the pull requests

**One agent per question.** A task can have several agents (one wrote the
code, one reviewed it, one was resumed); a question showed every one of
their pills, and the person had to guess whom to talk to. So a question
names its **contact agent**: `escalation new --agent <a>` — required when
the task has agents, refused when the agent is not one of the task's — is
the agent the question is from and the answer is for. The question's view
shows that agent's pill alone, and `human.answered` names it
(`agent send <a>` to pass the answer on, or `agent resume` when it has
stopped). `escalation edit <id> --agent <b>` changes it while the
question is open; its words are fixed once asked. DevHub's own questions
(a deadline passed) take the task's most recently active agent, and so do
questions kept from before the contact agent existed (read back at
launch: the agent seen, stopped or bound last).

**Why a pull request was sometimes missing.** The view showed the task's
links, and only the orchestrator put links on a task (`task link`). An
agent that opened a pull request said so in its report, or did not; the
orchestrator linked it, or forgot; and an Issue's closing pull request was
read (for `task.needs_handling` (`links_closed`)) but never shown. The fix is at the source:
DevHub links, itself, what is plainly the task's —

- the pull request out of one of its agents' branches (its Workspace's,
  as the Sidebar reads it from the branch, not from closing keywords);
- the pull request that closes an Issue the task links.

Each once per launch (an unlink stands until the next), without a `rev`
— it is the same work found, not new work, so no open question is
withdrawn for it — and logged (`linked %N to …`).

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

### The screen: グラフ, ターミナル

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
     `Member: ⟳ n/limit of m` (the run slots taken of the limit, of all
     処理中 — a start kept for a slot is 処理中 too) and `Leader: ⟳ h/cap of j` (handlers running of their cap, of
     all running and deliveries waiting; with `fork_deliveries` off, tasks,
     and no cap), then Waiting and Gates; each node says its state (`TaskPlanWire.place`, "Task
     states") in its head — never a place in a queue.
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
     処理中, 確認中, 回答待ち, 待機, 予定超過) or a gate, or Enter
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
       state and flags, its state (処理中, 確認中, 回答待ち, 待機) and
       its kept start (`Start`: the command, its profile and prompt — never
       whether it waits for a slot), estimate,
       its deadline or latest finish and risk, 要対応,
       its agents as pills (the contact first; resume and jump as in its
       view), its links — Issue rows, then pull request rows, the rest as
       chips — what is before and after it (each a way there: the popover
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
       the choices and the answer composer pinned under it, so it is
       answered after reading (the popover closes once the answer went);
       **開く** opens the full view. The popover is up to 600px wide and as
       tall as the pane shows, placed right of the node, else left of it,
       else over it.
2. **ターミナル** — the orchestrator's folder's terminal, below.

**A task's full page.** 開く in a node's popover, or a link to a question
(`devhub:escalation/N`; a `devhub:task/N` link opens its node's popover,
and its page only when the task is done and so not drawn), opens the task
in place over the diagram: its title and status, its Issues and pull requests on
rows of their own — **the Issues first** (what the work is), each with
repo#n, its title, Open or Closed (· 完了, 見送り, 重複 when GitHub says why:
`stateReason`, read in the same search), its lane on the Project (「ほぼ完了」)
and its assignees; then the pull requests (title, state, CI, size) — click,
Enter and the right-click menu as a link's; the other links as chips; its agents (a click
shows that agent, to talk to it directly; beside it, a folder and its
Workspace's name selects that Workspace), what it waits on and its deadline,
the person's request, whether it may be stale, then **each open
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
- **Said as a state** (`task.needs_handling` (`links_closed`), both): when every item a task
  links is closed, the onset says which closed (`PR acme/app#130 がマージ
された`), and the line is re-sent on its onset only until the task is
  done or gets an open link. The action is `task done T --note`, or —
  the pull request closed but work remains — have the rest filed as an
  Issue and `task link` it. Nothing is kept across launches: it is read off
  the items as they are.
- **What else is read locally, and where it goes.** An agent that stopped,
  or a task left with none, is `task.needs_handling` (`not_blocked`); a gate
  past its time is `task.needs_handling` (`gate_overdue`) ("The plan") — states, said when they
  start and again on its onset only while they hold. A gate whose
  condition is met frees what waits on it, said when its turn comes as
  `task.needs_handling` (`not_blocked`).

## Managed agents

Every agent carries one flag: **managed by the orchestrator** or not
(`Agent.managed`, a field of its own, not a metadata pair). Only a managed
agent is held to the invariant and said as `agent.untasked`; the orchestrator
agent itself never is. The flag is set where the agent starts:

- **By who started it, not by a flag someone must remember.** An agent
  started from the orchestrator's side — by the orchestrator agent, a
  fork of it, any managed agent, or DevHub carrying out a start it held
  for a slot — is managed: `agent new`, `issue assign` and `agent resume`
  from there make it so whatever was asked. `--unmanaged` from there is
  refused, as are `agent unmanage` and `workspace unmanage`: the
  orchestrator's side does not hand an agent to the person; the person
  takes one back (Stop Managing). From the person's own terminal (no agent
  asking), `--managed` or `--unmanaged` is required as before, and is what
  it says (`--editor-only` starts no agent and takes neither).
- On launch, an agent bound to an open task that is not managed — kept
  from before this rule, when `--unmanaged` was accepted from the
  orchestrator's side — is put under management once (`adoptTaskAgents`):
  a task's agent is the orchestrator's work. Nothing else records who
  started an agent, so one the person started and no task binds stays
  theirs.
- `agent manage A` / `agent unmanage A` change it later (`agent manage`
  refuses the orchestrator; `agent unmanage` is the person's).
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

**The orchestrator names everything (decided).** For work the
orchestrator's side starts (the orchestrator, a fork, a managed agent, a
start DevHub carries out from the queue), DevHub derives no name: each is
a required argument, and a call without it is refused, naming the flag.

- `issue assign`: `--branch <branch>`, `--worktree-name <folder>` and
  `--name <agent name>` (with `--root`: `--branch` and `--name`, and
  `--worktree-name` is refused — there is no worktree).
- `agent new`: `--name`; and in a clone's main checkout, `--branch` and
  `--worktree-name` for the worktree it starts in (in any other Workspace
  both are refused: it is already the worktree).
- `workspace open <path> --worktree <branch>`: `--worktree-name`.

`--worktree-name` is the folder's name, beside the clone
(`<clone's parent>/<folder>`): one path segment (no `/`, not `.` or
`..`). It is taken exactly: a folder already there, or the branch checked
out in a worktree elsewhere, is refused with what is there — never moved
to another name. Nothing is read out of a branch's name any more for this
work: no `<repo>_<N>` from an Issue number in it, no `task-<T>-<title>`.
_Why_: a name DevHub made up is one the orchestrator did not choose and
cannot predict; with every name given, what it asked is what exists. The
person's own starts (the window, a terminal) keep the derived names.

**One Issue per task, and it is the workflow's.** A task links at most
one Issue, open or closed (`checkOneIssue`); linking another — `task new
--link`, `task link`, `--under`, `issue assign --task` — is refused naming
the Issue it already links. That Issue is the controlling Issue: its
state and Project facts are what the task's workflow state is read from
("Project workflows"). Pull requests are linked as before, any number.

**Handing over is a takeover, not a flag.** `agent manage` is the
orchestrator's own word and tells it nothing; a managed agent with no task
would only show up as `agent.untasked` on the next batch. So the window's
Manage with Orchestrator sends the orchestrator **`human.manage_agent`**, a
message of its own, at once — the person's act, delivered like their words
(not inside `event_prompt`, not held by saving or by a turn):

    人がエージェント agent=a1b2c3d4 (API fix, ws=web, branch=fix/login) をあなたの管理下に移しました。devhub:agent/a1b2c3d4-…
    状態: idle。人からの最後の依頼:「ログインの 500 を直して」。どのタスクにも紐づいていません。
    引き取ってください: 中身を devhub --tell agent read a1b2c3d4 で確かめ、合う開いたタスクがあれば devhub --tell task bind <タスク> a1b2c3d4、なければ devhub --tell task new --title … --status in_progress で作って task bind a1b2c3d4 し、次の一手を決める。

— its name, Workspace and branch, its link, its status, the person's last
message to it (`agent read`'s, cut at 200 characters) and the task it is
bound to, if any. Off, or with no orchestrator, it is dropped: the agent is
`agent.untasked` on the board, and said so when the mode goes on or one starts.

**Stop Managing** sends **`human.unmanage_agent`** the same way: the agent is the
person's again — not to be sent to or resumed — and, when it is bound to a
task, `task unbind T A` and a decision about the task (another agent,
待機, or done). A task's bound agents count for `task.needs_handling` (`not_blocked`) whether or not they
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
  is 処理中 with nobody moving it, or it is bound to no task ("Needs action:
  <clause>").

So "stopped and fine" (hourglass) and "stopped and missed" (△) look
different at a glance. The tooltip also names the task it is bound to and
its status.

## The invariant

DevHub states one invariant, about tasks, and reports what breaks it
(`main/orchestrator/invariant.ts`); what the orchestrator does about it is
the orchestrator's.

**Every open task** is in exactly one state ("Task states"). **A task in
no queue needs action** (要対応, the flag on the task, clause `idle`): it is said as
`task.needs_handling` (`not_blocked`), one kind whatever the cause — no agent open, or its agents
all stopped. That is the only notion of a task nobody moves; the plan has
no slower one of its own ("Stalls").

**Work outside tasks** is said so that it gets one:

- **a managed agent** (the orchestrator is never one) bound to no open task:
  `agent.untasked`, whatever it is doing. The charter asks the orchestrator to give
  it a task (`task new`, `task bind`), or to stop it once it has asked the
  agent about unpushed work. **A start with a task is never untasked, not
  for one reading** (the person: 「agent new task で起動したら untasked にな
  るらしい？」): `agent new --task`, `issue assign` (`--task`, or the task
  linking the item), `agent resume %T`, a queued start DevHub carries
  out and the person's own all run inside `beginStart(task)`, which reads
  an agent that appeared since it began, bound to no open task, as that
  task's (with no task yet, not at all) until it ends; and each binds the
  agent first thing once its id is known, before naming, making managed
  or tagging it. Before, the bind came last, after those saves, and a
  reading in between (a poll, a timer, a store change) saw a managed agent
  with no task: the onset was said;
- **an Issue of the population** (every open Issue of the registered
  Projects, `[orchestrator.github] projects`, assigned to the viewer; a pull
  request is tracked under its Issue, never made a task alone) that is in
  no open task's lane set is **made a task by DevHub**
  (`OrchestratorService.#adoptItems`): its title, the item linked, logged. There is no `item.unowned` any more (its event, its
  ladder, its charter text are gone). Unassigned later, the task stays and
  keeps tracking it: its card is then "not mine", so it waits and is not
  nudged by `not_blocked` ("The task's cards"). **With no Project
  registered the population is empty**.

While the population is not known — GitHub not polled, or its search not
read in full yet — no task is made for an item; tasks and agents still are.

There is nothing to keep: a managed agent the orchestrator means to leave
as it is gets a task, placed in the plan behind what it waits for (a gate
with its satisfier). `agent keep` is gone, and refused by name.

What breaks it now is in `devhub --tell board` (`needs action (N):`,
`--json` `needsAction`: each subject's line, the clause, since when), on
the screen (the △ on a task's view and its agents' rows), and each agent's standing in
`agent status` (`invariant`: settled, or the clause it or its task fails;
the task it is bound to).

### The task's cards: a tree, and its lane set

A task owns a **tree of cards** (`model/cardTree.ts`): its Issue with
its pull requests under it (0 or more). A pull request is never alone in a
task: see "The controlling Issue" below.

- **The controlling Issue** (decision): a task links at most one Issue,
  open or closed — its controlling Issue — and any number of pull requests.
  A task with no Issue is **not tracked**: no workflow, no lane or state
  rules, no review tracking. Whatever needs tracking or review requires the
  Issue first: linking a pull request (`task link T <pr>`, `task new
  --link <pr>`) is refused, saying to link the Issue first (`task link T
  <issue>`), and so are workflow entry and `issue assign`; DevHub's own
  linking of an agent's pull request skips a task with no Issue, and its
  adoption (Ownership) makes tasks of assigned Issues only — a pull request
  is tracked under its Issue. A task with no link at all (work before its
  Issue) is still fine.

- **One Issue per task** (`checkOneIssue`, at the one place a task is
  made and the one place it is linked): a second Issue — `task new --link`,
  `task link`, `--under` an Issue the task does not have, `issue assign
--task T` — is refused, naming the Issue the task already links and
  saying to split the work into one task per Issue and order them in the
  plan (`task deps set`). Pull requests are linked
  as before, as many as there are. (An Issue a linked pull request also
  closes is still in the lane set, read from GitHub; it is not a link.)
- **The split, once** (`model/oneIssuePerTask.ts`): a tasks file from
  before the rule is converted on load. A task T linking Issues I1 … In
  keeps I1, its agents, escalations, queued start, pin, request, scope and
  the pull requests at the top or under I1; each further Ik becomes a new
  task 「<T's title> (owner/repo#n)」 with Ik and the pull requests put under
  it by hand (their labels and relations move with them), T's estimate and
  deadline, no scope (two copies would only conflict) and nobody on it. It
  takes **T's place in the plan**: after everything T is after (tasks and
  gates), before everything after T; T and the new tasks are not ordered
  between themselves. Its **priority is just below T's** (in Issue order,
  above the next task down; with no number left between, below every open
  task). The load says so (`migrated`), and the main leader is sent one
  message listing them when it next starts (`issues_split`, held on the
  file as `issueSplits` until then), asking it to fix the titles, the
  dependencies, where pull requests and agents belong and the state. A
  file with no such task is left as it is, so the split runs once.

- **Detected relations**: DevHub reads Issue→pull request relations off
  GitHub, in the poll it makes anyway (`githubItems.ts`): closing
  references (`closedByPullRequestsReferences`, `closingIssuesReferences`)
  and the Development box's `ConnectedEvent`s **and `DisconnectedEvent`s**
  (the last event about a subject wins, so a disconnected link drops). They
  are followed transitively: an Issue's pull requests, and the other Issues
  those close.
- **Manual relations**, stored on the task (`Task.relations`), win over
  detected ones:

  ```sh
  devhub --tell task link 7 https://github.com/acme/app/issues/12          # an Issue
  devhub --tell task link 7 https://github.com/acme/app/pull/30 --under https://github.com/acme/app/issues/12
  devhub --tell task link 7 https://github.com/acme/app/pull/31            # a top-level PR
  devhub --tell task link 7 https://github.com/acme/app/pull/30 --not-under https://github.com/acme/app/issues/12
  devhub --tell task unlink 7 https://github.com/acme/app/pull/31
  ```

  `--under` puts the pull request under that Issue only (its detected
  relations no longer count) and links both; `--not-under` takes one
  detected relation off; `unlink` drops the link and the manual relations
  naming it.

- **The lane set** is every Issue and pull request of the tree: the task's
  links and what the relations reach. It is the one set every rule reads:
  the task's state, assignment, the start-time lane move, the gate rule,
  the nudges (`ci_failing`, `unresolved_comments`, `links_closed`), and
  what is read by URL (`taskItemLinks`).
- **The roots** are what is judged: each Issue and each top-level pull
  request. A pull request under an Issue is only linked to it: its lane,
  state and assignees never make the task blocked, parked, not mine or
  closed, never refuse a start, and it never starts a task of its own.
  `ci_failing` and `unresolved_comments` still read it. A pull request is
  mine by its own assignees only, never its author.
- **Card classes** (of the roots), exactly one each: **closed** (closed or merged);
  **not mine** (open, not assigned to the person — assignment is per
  card); **workable** (open, assigned). A card not read yet has no class:
  it is unknown (「カード未読」), never workable. No lane makes a card
  blocked or parked any more: a task is held by its lane only through its
  Project workflow ("Project workflows": `work = "waiting"` is blocked,
  `"paused"` is parked).
- **Read on demand**: an operation that needs a card's facts and finds it
  unread reads **that one card** from GitHub first, then and there
  (`GitHubItemSource.readNow`, `OrchestratorService.readCards`): the same
  fields as the read by URL, kept like it, one request per card however
  many ask at once, at most 20 s, refused without asking while the rate
  limit is exhausted ("rate limit … resets at …"). It is a read of its
  own with the same token, independent of the poll: it works before the
  first complete pass, while off, or with the poll not started (what it
  reads is known at once: `onDemandItems`). The CLI may wait a moment
  for it rather than refuse. It is done before a gate is made or
  put before work (`task gate new`, `task after` / `task before`, and
  again at `sure`), before `task link` and its
  `--under` / `--not-under` (the tree and lane set), before `task new
--link`, and for `task show`. `task unlink` is the exception: removing a
  link needs no facts of its card, so a card DevHub cannot read
  (transferred to another repository, deleted, access lost) is unlinked all
  the same — nothing is raised as a problem; the answer and an event
  (`task.unlinked_unreadable`) say why it could not be read. `task plan` does not read (it would read
  every task's unread cards; it shows 「カード未読」). The observe loop
  never reads on demand: it uses what is known, and the background reads
  keep their fair rotation. Tasks DevHub makes itself (Ownership) come
  from cards already read. **A card that cannot be read is fatal**: the
  operation answers with the reason (`describeFailure`, secrets
  scrubbed), and DevHub raises 「DevHub の不具合:」 for it on each open task
  linking it (`devhub-bug card-read <card> <reason> %N`, one per card
  and reason — rate-limit, timeout, not-found, no-access, github-error —
  a repeat counted on it), superseding what is pending on that task. It
  names the card, the operation and GitHub's error, and says to check the
  token's scopes, its access to the repository and the Project, and the
  URL. While it stays unread the card is unknown: no `not_blocked` from
  it. Unexpected problems always raise a DevHub bug that overrides, so a
  broken card is never nudged forever.
- **Before the first complete pass** (the population not known yet), the
  observe loop makes nothing from cards: no `not_blocked`,
  `blocked_no_gate`, `links_closed` or `ci_failing` from them, no task
  made or pull request linked by DevHub, no `devhub-bug github-unread`;
  a task with cards reads as unknown (「カード未読」). Gates are still
  watched, and tasks with no card behave as usual. `orchestrator status`
  and the board's GitHub header say so (「the first full pass is not done:
  card events wait for it」). Once the pass lands, everything runs.
- **The task's state from its cards** (`cardsStateOf`, read by
  `taskStateOf` / `queueBookOf`; for a task whose Issue follows a Project
  workflow, the workflow state decides it instead — "Project workflows"):
  - **blocked**: the workflow state is `waiting` or `deferred` — 待機, waiting
    on its gates ("Gates");
  - **workable**: a workable card — as any task;
  - **no cards**: a plain task, exactly as before;
  - **closed**: every card closed — not a hold: runnable work toward Done,
    so 放置 and `not_blocked` as any task, whose line says to have the
    member (or one the leader picks) raise the completion report
    (`cards_closed`); no gate may be added. Not while a pull request is
    open under a closed Issue: then `pr_under_closed_issue` stands instead
    of `not_blocked`, and no completion report is asked;
  - **otherwise** (only not mine, closed ones aside, or a workflow state
    `paused`): 待機, shown with the reason (「寝かせ中」「担当が他の人」).
    Behind its cards, as behind a gate or a predecessor, **only `not_blocked`
    is silenced**: `ci_failing`, `unresolved_comments`, `links_closed`,
    `gate_overdue`, `blocked_no_gate`, `gate.check` and their ladder still
    come.
- **An open pull request under a closed Issue** (`openPrsUnderClosedIssues`)
  is `pr_under_closed_issue`, whatever the task's state: fix it promptly —
  reopen the Issue if the work goes on, or open or pick another Issue and
  relink the pull request (`task link T <pr> --under <issue>`). The Issue
  stays a closed card for every other rule (gates included).
- **On the board** the task's details show the tree: Issue rows with their
  pull requests nested, then the top-level pull requests; `task link` and
  `task unlink` print it (`cards:`).

### Project workflows

Define workflow states under a registered Project in
`[orchestrator.github.workflows]`. A task's linked Issue determines the
Project. If it is on more than one Project with a workflow, DevHub uses the
first of those Projects in `orchestrator.github.projects`.

```toml
[orchestrator.github]
projects = ["example/42"]

[[orchestrator.github.workflows."example/42"]]
name = "finished"
work = "complete"
when = [{ fact = "issue.state", equals = "closed" }]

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
```

All conditions in `when` must hold. Use multiple states for different
combinations. An optional final state with `when = []` matches when no other
state does. With incomplete facts the state is unread. If several states
fully match, the configured `quick_text` profile can choose among those
states using the same snapshot. `task show T` prints the observed state and
its instruction. A `complete` state finishes the task once its Issue and
related PRs are observed closed or merged.

| Facts | Meaning |
| --- | --- |
| `issue.state`, `issue.lane` | State and Project Status of the linked Issue. |
| `issue.assigned`, `issue.assigned_to_me` | Whether anyone or the authenticated account is assigned. |
| `pull.exists`, `pull.state`, `pull.base`, `pull.head_branch`, `pull.authored_by_me` | The Issue's associated PR and its observed state, source, destination, and author. |
| `pull.review`, `pull.checks` | The observed GitHub review decision and check rollup. |
| `pull.comments` | Bracketed markers at the start of lines in the opening comments of unresolved inline review threads. Use `contains` for exact membership. |
| `report.accepted` | The master selected the approval button on a review escalation (`escalation new --review`) for this task's current premise. When there is a PR, the review must record its current head with `--branch NAME@SHA`. Typing the same words or answering on the master's behalf does not satisfy this fact. |
| `wait.met` | Recorded descriptions of conditions whose gates were satisfied for the task. Use `contains` for exact membership. |

Use `equals` for strings and booleans, `starts_with` for string prefixes
and `not = true` to negate a condition. An unread fact stays unread even
when negated. `work = "active"` asks the assignee to act, `"waiting"`
expects a gate to record what is being waited on, `"deferred"` permits a
gate without asking for one, and `"paused"` suppresses the idle reminder.

To require Master approval for a state, add
`{ fact = "report.accepted", equals = true }` to its `when` conditions.
Its configured entry still requires that fact. If a member moves a card
into the state's lane before approval and the observations match no
other state, the turn-end workflow check can restore the prior placement.

`devhub --tell task workflow enter T [STATE] [--project OWNER/NUMBER]`
is for the person or leader. A state already matched by the facts needs no
write. Otherwise only states with an `entry` table are eligible, and the
resulting facts must match the entire state. The entry may set the Status
lane and add the authenticated account as an assignee. It cannot take over
another person's assignment. On a newly discovered, assigned Issue with no
matching state, DevHub can apply an eligible entry, using `quick_text` if
there is more than one. For an Issue not on a configured Project, pass
`--project` to place it there.

#### The primary entry point (decided)

Each workflow marks exactly one state `primary_entry_point = true`: where
work outside the workflow is put back in. It is validated on load: none,
or more than one, in a Project's workflow is refused, and the state must
have an `entry` (so DevHub can put an Issue there) — which also rules out
`complete` and the final `when = []` state.

**At DevHub's start** — once per launch, at GitHub's first complete pass,
in every mode (a launch starts off, and the reset is about where the work
is, not about acting on it) — every open task whose Issue's facts match
none of its workflow's states (`unmatched`) is entered into the primary
entry point (`task workflow enter T <primary>`: the entry's lane and
assignment written on GitHub, then read back). Each one is logged and the
main leader is told the list (`custom.workflow_reset`): which tasks were
moved, and which could not be and why (a closed Issue, an Issue assigned
to someone else, GitHub refusing) — never silent. The members then pick
the tasks up from that state and advance them.

_Why_: before, such a task read held (「寝かせ中」), and `workflow_unmatched`
was said only when the Issue was the person's — one assigned to nobody
sat with nobody moving it, which is 放置 in all but name. A task whose
Issue is on no workflow Project, or that has no Issue, has no workflow
state to be outside of and is left as it is; one still unmatched after
the start (changed on GitHub later) is said as `workflow_unmatched`, as
before.

DevHub reads the controlling Issue when its member finishes a turn. For
Project workflows the read also refreshes the associated PR details.
If no state matches, DevHub compares the Issue's lane and assignees to
those observed at the start of the turn, restores them when it can
verify both placements, and prompts the member to correct the workflow
state. An incomplete read or a choice between matching states does not
trigger a rollback.
GitHub changes are independently observable, including those made directly
by a person or by repository automation.

#### From the lane lists (decided)

`blocked_lanes` and `quiet_lanes` are removed; a Project workflow is the
one place a lane means something. _Why_: two mechanisms said what a lane
does, and a task on a workflow Project already ignored the lists. What
each list did, as workflow states (on the same Project):

| Was | Now |
| --- | --- |
| `blocked_lanes = [{ project = "P", status = "X" }]`: blocked, waits on its gates, `blocked_no_gate` | a state `work = "waiting"`, `when = [{ fact = "issue.state", equals = "open" }, { fact = "issue.lane", equals = "X" }]` |
| `quiet_lanes = [{ project = "P", status = "Y" }]`: parked, never nudged | a state `work = "paused"`, `when` as above with `"Y"` |
| any other open lane: workable | a state `work = "active"`, excluding X and Y with `not = true` (states must not overlap: several full matches are a choice, not first-wins) |

```toml
[[orchestrator.github.workflows."P"]]
name = "work"
work = "active"
primary_entry_point = true
entry = { assign_to_me = true }
when = [
  { fact = "issue.state", equals = "open" },
  { fact = "issue.assigned_to_me", equals = true },
  { fact = "issue.lane", equals = "X", not = true },
  { fact = "issue.lane", equals = "Y", not = true },
]

[[orchestrator.github.workflows."P"]]
name = "blocked"
work = "waiting"
when = [{ fact = "issue.state", equals = "open" }, { fact = "issue.lane", equals = "X" }]

[[orchestrator.github.workflows."P"]]
name = "parked"
work = "paused"
when = [{ fact = "issue.state", equals = "open" }, { fact = "issue.lane", equals = "Y" }]

[[orchestrator.github.workflows."P"]]
name = "done"
work = "complete"
when = [{ fact = "issue.state", equals = "closed" }]
```

What changes with it, decided rather than kept:

- A workflow reads the task's Issue only. A task with no Issue has no
  workflow and no lane rule (it is not tracked: "The controlling Issue").
- A lane matches by name (`issue.lane`), not by the option id the lists
  could carry.
- Assignment is the workflow's own: a `waiting` state whose Issue is not
  assigned to the person reads not mine, as any state does.

### Work with no Issue yet

Some work comes before its Issue: reading error logs to find out what to
write in one. It is a task with no link yet, with a worktree and an agent
bound to it like any other, and the Issue is linked once there is one (a
pull request only after that: it needs the task's Issue).

```sh
devhub --tell workspace open ~/src/app --worktree investigate-api-500s --worktree-name app_investigate-api-500s
devhub --tell task new --title "API 500 エラーの調査" --status in_progress   # %12
devhub --tell agent new --workspace ~/src/app_investigate-api-500s --profile claude --gui \
    --managed --task 12 --name "API 500 investigation" --meta parent=<orchestrator> --prompt -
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
- **The folder is named by whoever starts the work too**: from the
  orchestrator's side `--worktree-name` is required and taken exactly
  ("Managed agents"). The person's own `workspace open --worktree` and the
  picker keep `<repo>_<branch>` (`branchWorktreeDirectory`, `/` and other
  awkward characters as `-`).
- **A task with no link is settled like any other** — its agent working, or
  the task parked or asking — so investigating is never a stray to be
  closed. _Why a task and not a marker on the agent_ (the `issue=pending`
  of before): the task is where the work is tracked anyway; linking the
  Issue later is `task link`, and the agent and its sessions stay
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
by: a task (`%12`, or `#12`), an item (`acme/app#123` — an Issue's or a
pull request's number alike — or its URL) or an agent (its id, a 4+ prefix,
or its name). Built from the reading the invariant was just made from
(`OrchestratorService.status`), never fetched for the call:

- **a task**: the task as the board has it (status, links, agents,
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
$ devhub --tell --json status %12
{ "subject": "task",
  "task": { "id": 12, "title": "設定画面のレビュー対応", "status": "in_progress",
            "links": ["https://github.com/acme/app/pull/9"], "agents": [{ "agentId": "a1b2c3d4-…", … }],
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

## Events

### Principles

- **Find neglect, and fall back to an escalation.** The orchestrator can
  never quietly neglect something — a task behind a gate forever, a state
  ignored: when it does not act, that surfaces to the person as an
  escalation.
- **No repeated notifications.** `state_resend` (retired) and every periodic re-send
  are gone: they cost tokens. A state is said once, on its onset; neglect
  is caught by one immediate retry and then an escalation, not by
  repetition. (`gate.check` keeps its own cadence: the checks due.)
- **DevHub never closes an escalation.** It does not withdraw one whose
  premise moved, nor close one when the person talks to an agent: a
  re-raise costs tokens, and the person's view stays stable. The premise is
  still checked when the person answers — a "yes" on a moved premise is not
  carried out, and the answer is delivered with that note. Closing is the
  orchestrator's: `escalation withdraw`, freely, for its own questions.
- **Every delivery reviews the open escalations** (the charter's principles,
  which every fork inherits with the main leader's session; no block is
  repeated on each message): withdraw what is moot, apply what was just
  learned to the others.
- **Every line says exactly what must be resolved**, and what counts as
  resolved.
- **Never swallow** (the person: 「なんかおかしいことあったら握り潰さずルール
  ベースのエスカレとして挙げて」). What DevHub finds wrong in itself — a runnable
  handler that could not start or ended abnormally, a
  queued start that failed to launch, a rule-based escalation that could
  not be raised — is never only logged: it is a rule-based escalation
  titled 「DevHub の不具合: …」 (rule `devhub-bug <kind> <subject>`): what
  happened with its evidence (the subject, the error, the times), what
  DevHub already did (「再キューイング済み」), reversible, its contact the
  task's agent if any. One open per kind and subject: a repeat counts on it (`repeats`:
  the count and the last time) instead of a new one. With no task to ask
  on, or when raising fails, it is a `devhub.bug` note on the board and a
  log line. Expected misses — a read that a retry answers, an escalation
  closed meanwhile — are not bugs.
- **One shape for every rule's escalation** (`model/devhubEscalation.ts`,
  built by `#ruleEscalation`): a DevHub bug, direct talk, an agent taken back, a deadline past, cards
  GitHub could not be read for, no usable profile. Each is 「## 問題」 (what
  went wrong and its evidence), then — read after it is raised and appended
  — 「## 直前のトランスクリプト」 (the tail of the agent or leader it is about,
  `TRANSCRIPT_EXCERPT_CHARS`, `transcriptExcerpt`: the words of the
  conversation only — `[user]` (an answer to a question too) and
  `[assistant]` (its text blocks, never its thinking); tool calls are noise
  there and left out, line by line; a failed or denied call, an error notice
  or a failed turn stays as one line (`[tool error]`, `[error]`,
  `[turn failed]`) only where it is the cause — no word of the agent after
  it; a subagent's entries are its own), and the default option 「リトライ」, whose
  answer (the person's, or the leader's `--option リトライ`) has DevHub run
  again what failed (`#retryRule`: the task's ladder back at its onset and
  its standing state delivered afresh; the GitHub read or the held
  deliveries tried again). Direct talk and a deadline keep their own options.
- **DevHub feature gaps go to the person**: an escalation titled
  「DevHub への要望: …」, never a change to DevHub itself (the charter's hard
  rule). When DevHub's version changes (`product.json`, against
  `devhubVersion` in the tasks file), the main leader's start says so
  (`upgraded`: from, to) and asks it to withdraw the requests the new version
  settled.

Events are how DevHub tells the orchestrator something needs it. Every
source calls one dispatcher (`main/orchestrator/events.ts`), which filters
them, renders `[orchestrator] event_prompt` around each line on its own and
queues the message for the orchestrator agent as an ordinary message from the
person — the same queue `devhub --tell agent send` uses. **The person's
words are the exception**: they go at once, as they were typed (below).

An `agent send` made by the leader (the orchestrator or one of its forks) is
the other exception: its words are nobody's to edit, so they do not queue
behind the turn they are about. The running turn is interrupted and the words
go in (`interrupts` on the injection intent; Escape for a terminal agent, the
conversation's interrupt for a GUI one). A question on screen or an unreadable
screen is still never typed into.

A line says **why a subject needs the orchestrator now**, not what happened
to it and not its state: the subject (the ids the next command takes) and a
short code — the invariant's clause it fails, which wait may be ready —
never facts, contents or a suggestion. A subject's state is one call,
`devhub --tell status` (above); details (which check failed and why, what a
review comment says, a CI log) are fetched by the agent responsible for the
work, with its own tools (`gh`), not by the orchestrator.

### The event types

Three classes (`events.ts`: `STATE_TYPES`, `BOTH_TYPES`; `mode.ts`:
`DELIVERY_CLASSES`). A fork has no memory, so **every line stands alone,
as a short paragraph**: what it is, why it matters, the facts, what to do
with the commands to do it, and what settles it (`解決: …`).

- **Events (通知)** are said once: something happened — the person's
  acts (`human.*`), `devhub.init`, `timer.elapsed`, `custom.*`,
  `timer.review_plan`.
- **States (状態)** are said **once, on their onset**, and again only on a
  real change of the state (below). Nothing is re-sent on a clock; only
  `gate.check` keeps its own slots (the checks due, every 30 minutes).
- **Both (両方)**: a state whose onset line carries its causes
  (`Breach.onset`): `task.needs_handling`.

| type                           | class             | when it fires                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                     | what resolves it                                                |
| ------------------------------ | ----------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------- |
| `devhub.init`                  | event             | the orchestrator started (or restarted): take stock                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                               | —                                                               |
| `human.answered`               | event (by person) | the person answered an escalation: their words, at once; "yes" on a premise that holds is carried out, "yes" on a moved premise is not (the answer says so); the gates the question took off are named. Ends with 「この判断が他の開いているエスカレーションにも当てはまらないか確認し、当てはまるなら対応・取り下げすること」                                                                                                                                                                                                                                                                                                    | the answer reaches the contact agent, the task moves            |
| `human.new_request`            | event (by person) | the person's request from the board's +, a task already. Adds 「既存のタスクへの指示として統合できるなら、そのエージェントに伝えたうえでこのタスクはすぐ完了にしてよい」                                                                                                                                                                                                                                                                                                                                                                                                                                                          | placed in the plan, or folded into a task and done              |
| `human.instruction`            | event (by person) | the person's instruction about an open task, from its popover: their decision, at once, logged; the main leader gets a copy to acknowledge (see "An instruction about a task")                                                                                                                                                                                                                                                                                                                                                                                                                                                    | done as they said, the member told or the task closed           |
| `human.manage_agent`           | event (by person) | the person handed an agent to the orchestrator                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                    | bound to a task                                                 |
| `human.unmanage_agent`         | event (by person) | the person took an agent back; with a task, DevHub also raises rule-based escalation (b)                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                          | the orchestrator lets go, unbinds, adjusts the plan, closes (b) |
| `timer.elapsed`                | event (on time)   | one of the person's `[[orchestrator.timers]]` came due (the orchestrator sets none: `orchestrator timer set` is gone)                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                             | the job of the person's skill for it                            |
| `custom.*`                     | event             | a script sent it (`orchestrator emit`)                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                            | —                                                               |
| `timer.review_plan`            | event             | every 30 minutes (`PLAN_REVIEW_EVERY_MS`) while a task is open and something changed                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                              | 「計画: …」 with the queue's order                              |
| `task.needs_handling[reasons]` | task diagnostic   | a task needs a recipient or work on an unresolved condition, such as failing checks, closed links, or a failed start. DevHub reminds its member through the execution queue; a task with no member goes to the leader to start one ("The loop") | the task progresses, reports, waits on a recorded condition, or is completed |
| `gate.check`                   | state             | the external gates due for a check, a line each, on the clock's slots (past their expected time too)                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                              | `task gate pass` / `task gate wait --note` per gate             |
| `agent.untasked`               | state             | a managed agent bound to no open task; exempt while it is an open escalation's contact                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                            | bound to an open task, or stopped                               |

"Own pull request" is one assigned to the person that the task links, or
one of the task's agents' branches (auto-linked). The onset line names
the causes: what freed the task, which gate was met and deleted, which
check failed on which head, how many threads are unresolved.

**A real change** (`InvariantWatch.observe`, `refires`): each state keeps
marks — one per reason, per failing head (`ci_failing <pr>@<sha>`), per
overdue gate, per gate due, a count for unresolved threads. It is said
again when a mark appears that was not there (a new reason; a failing
result on a new head; a new run that fails — the run in progress clears
the mark first), or a count passes its high-water mark (more unresolved
threads). The same failing result never re-fires; a reason that clears
and comes back does.

**In flight** (`Breach.inFlight`): while CI runs on an own pull request's
head, the ladder waits — the outcome decides. No other reason has an
in-flight condition (a gate, a closed link, a thread, a task in no queue are not being
worked on mechanically).

### The ladder

For leader deliveries such as `agent.untasked` or an unanswered `gate.check`: a handler's pass that ends with the
state still holding and nothing moved — its subjects' fingerprint
unchanged: no agent run or start queued, no escalation raised
(`#forkFingerprint`) — climbs one step (`InvariantWatch.ladder`):

1. **Onset**, once.
2. **One immediate retry**, to a fresh handler, the line led by
   「前回の処理で何も起動・キューイングされなかった。止まっている理由を読み、どう進めるかを自分で決めて動かすこと (人に中継しない。人に聞くのは取り返しのつかない判断だけ)」.
   Skipped while an escalation is open on the task: the person has it.
   Skipped while in flight.
3. **The retry again and again**, each time a pass ends moving nothing,
   with no delay, each one a new edge said again, without limit. No
   rule-based escalation comes of it.

So one onset gets the onset and a retry per fruitless pass until a member
starts or an escalation is raised; an open escalation stops the retries. With `fork_deliveries` off (the
router handles the line itself) there is no handler pass to judge, and
no ladder.

### A managed agent's permission prompt: answered on the board

**Decision** (the master: 「マスターはエスカレーションボードしか見ない。すべてそこで解決できること」).
A managed agent on a task (a member, or a fork of one bound to the task)
whose CLI stops on a **permission prompt** — Claude Code's tool permission request, Codex's approval,
OpenCode's — waits for someone to allow or deny it. Before this the loop
read the agent as live but not idle (`waiting`) and handed the task to the
leader, and the person had to go into that agent's conversation to answer.
Now the prompt is an escalation on the board, answered there:

- **Raised by DevHub, one per pending prompt.** The round reads a GUI
  agent's conversation (`observeConversation`): its first open request
  about a tool call, a command or a file change (`PermissionAsk`, never a
  question or an MCP form) rides on the agent (`LiveAgent.permission`). The
  pass (`#sweep`), before it walks the plan, raises one escalation per
  prompt on the agent's task (`Escalation.rule` = `permission
  agent=<id> request=<request id>`, 「権限の確認: …」): what is asked —
  the tool, the command and its folder, the files and their diff, the
  CLI's reason, as the CLI gives them (long ones cut) — which agent and
  which task. Its options are the CLI's own choices, in its words (allow
  once, allow always when the CLI offers it, deny…). DevHub cannot judge
  the call, so its recommendation is the safe one, deny (the agent can
  look for another way or ask again). It stands beside the task's other
  questions (an exception to "One escalation per task"): a prompt holds
  the agent, so it is never put `--after` another, and nothing supersedes
  it.
- **Answered on the board, delivered to the prompt.** A quick reply is
  that choice; words with no quick reply are the deny that takes a
  message, with the words as the message (refused when the CLI offers no
  such deny). The answer goes through the same path as the person's
  answer in the conversation (`ConversationCommand` `answer`); only once
  the CLI has it is the escalation closed (answered). It is not handed to
  the orchestrator (no `human.answered`): the agent goes on by itself.
  **Never swallowed**: an answer that cannot be delivered — the agent
  gone, the prompt no longer open — is refused with why, which the
  composer shows (the draft stays).
- **Closed by DevHub when the prompt goes.** The one rule escalation DevHub
  closes itself: answered elsewhere (in the conversation), or withdrawn (the
  agent stopped, the turn ended or was interrupted), the pass withdraws it
  with a note saying which. A later prompt is a new escalation.
- **The loop skips the task meanwhile**: it is 回答待ち like any task with
  an open escalation, and the pass raises it before it decides, so the task
  never goes to the leader on the prompt. The leaders do not answer
  permission prompts: `agent answer` takes questions only, and `escalation
  answer` / `escalation withdraw` refuse a permission escalation (the
  person's only).
- **Unchanged**: agents the person runs themselves (not managed, or on no
  task); the orchestrator and its delivery forks, which are on no task
  (they are the leader: a prompt of theirs stays in their conversation);
  and a terminal (TUI) agent, whose prompt is a screen with no
  request DevHub can read or answer — as before, it reads `waiting`.

### A member's question: its leader answers it, never left waiting

**Decision** (the master). A managed member that asks through its CLI's
question tool — Claude Code's AskUserQuestion (a `can_use_tool` request
for that tool), Codex's requestUserInput; any CLI's request whose subject
is a `question` — waits like a permission prompt, but it is **the
leader's** to answer, as a worker's escalation is the leader's to screen.
It is never a permission prompt (`questionAsk` and `permissionAsk` read
different requests).

- **To the leader.** The round reads the question (`QuestionAsk`, on
  `LiveAgent.question`); the pass sends the leader a line
  (`custom.member_question`, `[member.question] …`): the task, the member,
  the questions with their options numbered as `agent answer` takes them,
  and the two ways out.
- **The leader answers** with `devhub --tell agent answer <agent>
  <request> --option N… [--text T]` (`--q` per question for several) —
  the existing answer path; the member reads it as the person's — or,
  only when the master alone can decide, **forwards** it: `devhub --tell
  agent forward <agent> <request> [--note WHY]` puts it on the board
  (`question agent=… request=…`), its options the question's (one
  single-select question; otherwise words), and the master's answer goes
  to the member's pending question through the same path (refused with
  why when it cannot be delivered). The leaders cannot answer or withdraw
  that escalation: it is the master's.
- **Never left waiting.** While the member asks, its task is skipped by
  the loop (with the leader, or on the board: never 放置, never a
  reminder to a member that cannot take one). A line not in any queue —
  its handler's turn, or the router's, ended without an answer, or DevHub
  restarted — is sent again; after `QUESTION_TRIES` (3) sends DevHub
  forwards it to the board itself, saying so. The question answered or
  gone anywhere (the conversation, the turn interrupted): its board
  escalation is withdrawn.
- Agents the person runs themselves, and terminal (TUI) agents, are
  unchanged.

### Re-checked every hour

**Decision** (the master). An open escalation the person has not answered
for an hour (`RECHECK_MS`) — counted from its raise (its showing, for one
that waited; the router passing it on, for a worker's) or its last
re-check — is re-checked, and again every further
hour: whoever raised it says whether it still stands. Kept on the
escalation (`Escalation.recheck`: `checkedAt`, `asked`, `missedAt`, in
`orchestrator-tasks.json`), so a restart of DevHub counts on and never
starts the hour again.

- **Who is asked**: a worker's own question (the router passed it on,
  `screened`) is asked of that member (`agentId`) while it is live; else —
  the member gone, or the leader or DevHub raised it — of the leader,
  by a line (`custom.escalation_recheck`). A permission prompt's
  ("A managed agent's permission prompt") is checked against the agent's
  live prompt, with no turn: still open, it is checked now. A direct
  conversation's and a 「DevHub の不具合:」 one are the person's and are not
  re-checked.
- **The answer** (`devhub --tell escalation recheck ID`, from the agent
  asked, the question's agent or a leader):
  - `--still`: kept as it is; its check time is shown on the board
    (「Checked still standing at …」);
  - `--changed --body <Markdown>|- [--title T]`: its words replaced by the
    question as it stands now, whole; checked now;
  - `--gone --reason WHY`: withdrawn, the reason its note
    (「再確認で不要になった: …」) and a line in the board's log.
- **No answer is never a silent drop**: an ask unanswered for an hour
  leaves the escalation as it is, marked on the board (「Not re-checked:
  the ask at … went unanswered」, `missedAt`), and it is asked again.
- **The gates hold an ask**: none while the mode is off (but a pinned
  task's); a member's waits while no slot is free (`max_running`, the
  task's own slot or a pinned task excepted; each ask in a pass takes one); the leader's line goes
  through the delivery classes like any other.
- The members are told how to answer in the /devhub skill, the leaders in
  the charter.

### Completion: by rule, carried out by DevHub

**Decision** (the master: completion is rule-based and enforced by the
flow, never left to an agent's judgement).

- **No completion report while the task's Issue is open.** `escalation new
  --review` is refused, with what to do, while the task's controlling
  Issue (its first Issue link) is open or not read yet — "close the Issue
  first". DevHub checks it from GitHub's state as it read it
  (`#completionReportRefusal`); the member's word is not taken. A task in
  a Project workflow is the exception: there a report is a step's approval
  (`report.accepted`), and the task closes by the workflow's completion
  state, which `task done` and 完了 already require (`#completionRefusal`).
  The members are told in the /devhub skill and the leaders in the
  charter to close the Issue (or reach the workflow's completion state)
  before the report.
- **完了 on the board finishes the task, by DevHub** (`#finishByRule`, the
  port `finishTaskWork`), before the task is marked done — every step
  logged, and a step that fails is shown on the composer (the answer is
  refused, the report stays open) and the task is not marked done
  half-way:
  1. what refuses `task done` refuses it now (an open link, the workflow
     not complete): the verdict is kept as before and nothing is stopped;
  2. the task's worktrees are looked at — the managed Workspaces that are
     a worktree and hold only the task's managed agents (never the
     person's own folders, never one another task's agent is in): one with
     uncommitted files or commits its upstream lacks refuses it, saying
     which and what;
  3. the task's agents are stopped (members and their forks bound to it);
  4. those worktrees are removed (their Workspaces closed; the branches
     stay);
  5. the task is closed (`complete`), as before.
  `task done` and the main leader's housekeeping close as before; what
  they leave the done-Workspace sweep ("autoClose") puts away.

### Rule-based escalations

DevHub raises these itself (`Escalation.byDevhub`, `Escalation.rule`;
the escalation view shows 「DevHub が起票 (ルール)」). Each has a
recommendation, is reversible and keeps yes-in-any-order (one that
overlaps an open question waits after it) and one escalation per task (a
direct conversation or a DevHub bug replaces the one pending on its task;
the others wait behind it: "One escalation per task"). One per rule while
pending: a second is not raised. **DevHub never closes one**: the orchestrator or
the person does — but for a permission prompt's, which is the person's
alone and closes with its prompt ("A managed agent's permission
prompt"). They are a safety net, not a channel to the person: each
is addressed to the orchestrator (「## オーケストレーターが決めて実行すること」,
and its recommendation says to act and close it with `escalation answer`),
and tells the person that seeing it only means the orchestrator has not
acted yet. The charter expects the orchestrator to decide and act when an
agent stops — never to relay the stop. A 「DevHub の不具合:」 one alone is
for the person (「## 人に見せる理由」), and the handler may not answer it.

- **(a) The person talks to a task's agent directly** (replaces
  `task.human_direct`): one per agent — 「会話が終わったら内容に追いつき、決定や判断意思を抽出して計画・決定ログに反映すること。会話が完了したらこのエスカレーションを閉じてください」.
  An agent on no task has none (it is `agent.untasked`).
- **(b) `human.unmanage_agent`** on an agent with a task: catch up on
  what it was doing, adjust the plan, close.
- **(c) A standing task still needs attention**: no rule escalation
  for it. Its member is reminded again and again, and a task with no
  member is offered to the leader again and again ("The loop"); only a
  start that failed twice in a row raises `task-needs-handling`.
  「リトライ」 reevaluates the task's current state.

While open they exempt `not_blocked` (any open escalation does) and
`agent.untasked` for their contact agent.

### Exemptions, in one place

| reason / state                                                      | exempt while                                                                                                |
| ------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------- |
| `not_blocked`                                                       | 待機 (a gate or predecessor), or any open escalation on the task                                            |
| `ci_failing`, `unresolved_comments`, `links_closed`, `gate_overdue` | never (behind gates and with escalations too; fixing them may touch an escalation: the orchestrator's call) |
| `agent.untasked`                                                    | the agent is an open escalation's contact                                                                   |
| the ladder's retry                                                  | an escalation open on the task; CI in flight                                                                |
| any delivery                                                        | held while the task is 処理中 (`ForkPool.holds`)                                                            |

A fork's message carries only what its delivery asks (`fork_note`: it is a
fork, of which main leader, and the earlier forks' summaries still pending):
everything else — review every open escalation, a missing DevHub feature
goes to the person as 「DevHub への要望:」, no waiting on background work,
how a fork ends — is the charter's, which the fork inherits.

Saving and off treat states like any line: saving delivers them as full
does (the same retry, below); off holds, and a subject held goes once on turning
on.

**What became of the rest.** `task.idle`, `task.maybe_done` and
`gate.stalled` are reasons of `task.needs_handling` (`not_blocked`,
`links_closed`, `gate_overdue`); `task.human_direct` is rule-based
escalation (a); `escalation.withdrawn` is gone with DevHub's own
withdrawals (it never closes a question); the orchestrator's own timers
(`orchestrator timer set`) are gone — a wait is a gate. `init`,
`escalation_answered`, `request`, `agent_managed`, `agent_unmanaged` and
`plan.review` are renamed `devhub.init`, `human.answered`,
`human.new_request`, `human.manage_agent`, `human.unmanage_agent` and
`timer.review_plan`. Earlier: `task.runnable`, `task.unowned`,
`task.stalled`, `task.obsolete`, `plan.behind`, `plan.unplaced`,
`plan.scope_conflict`, `escalation.stale`, `usage.threshold`, `triage`.

An `[orchestrator] events` pattern that names a removed type
(`task.runnable`, `task.obsolete`, `usage.threshold`, `plan.unplaced`,
`plan.scope_conflict`, `escalation.stale`, `triage`, `needs_action`,
`escalation_withdrawn`, `task.integration`, `waiting.changed`,
`github.*`, `workspace.*`, …: `RETIRED_EVENT_TYPES`) loads, is left out,
and is reported once as a retired setting, the way a retired key
(`usage_thresholds`, `review_interval`, `needs_action_reminder`) is.

### The person's permission: `[orchestrator] permissions`

Claude Code's auto mode classifier does not take the charter or a skill as
the person's permission — they come from the system side — and refused the
charter's own work (`agent stop`, `agent new`, `escalation answer`) as
"Destructive or Unwanted Actions". So DevHub says the permission in the
person's place, from `[orchestrator] permissions` (a list of `devhub --tell`
command prefixes; the settings window's Orchestrator → Permissions shows and
edits it, and the default covers the charter's work: agents, issue assign,
escalations, tasks, gates, decisions):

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

### The person's words

`human.answered` and `human.new_request` carry what the
person wrote, and are delivered **at once and as their own message** — not
batched, not inside an event line, not inside `event_prompt` — which starts
with the ids naming where it comes from and holds the person's text exactly
as typed, uncut, with no DevHub prose or template around it. The
orchestrator reads it as the person's own input: an auto-mode approval
classifier treats text quoted inside a prompt template conservatively and
may refuse the external writes the person just asked for.

The source is named by id only, never by title, to keep the message short.
An answer is one line, the escalation and the words in 「」 —
`!12 「承認する」` (a multi-line answer keeps its lines inside the
brackets). A quick reply picked is its own text, so it is not named again;
only words that are not the option's text exactly name it first
(`!12 選択肢「承認する」 「…」`), so the option and the words cannot be
confused. The task, the question and its agents are not in it:
`escalation show 12` has them, and the charter says to read them there. A
direct message names the task and the agent (`%7 agent=a1b2c3d4 に人が直接送ったメッセージ:`;
the agent is the one that already has the words, and the tidy-up's commands
name the task), its words from the next line. Its tidy-up keeps the open
questions' titles (`!12「…」`): whether the words answer one is judged
from them. A request names its task (`%3 人からの依頼 (…):`) — its title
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

The person's acts on an agent — `human.manage_agent` and `human.unmanage_agent`
("Managed agents") — go the same way: at once, as a message of their own,
in full and saving alike. Off is the difference: an agent handed over is
dropped (the board says `agent.untasked`), one taken back waits, as a request does.

### Forked deliveries: DevHub forks the router, per delivery

`[orchestrator] fork_deliveries` (default **on**). The router rule had the
orchestrator hand each delivery to a background fork subagent (the Agent
tool's `subagent_type: "fork"`) and return. That costs a whole router turn
only to decide to fork, the subagent's completion wakes the router for a
second turn to read its summary, and both queue behind whatever the router
is doing. So DevHub forks the router's session itself, at the process
level (`main/orchestrator/forks.ts`, `AppController.startOrchestratorFork`):

- **What is forked: every delivery** — in full **each event line alone**
  (a state, `timer.review_plan`, a
  timer, `custom.*`;
  `gate.check` is one event for every gate due, a line each — the one
  exception, since one look answers many), in full and saving alike; the person's words (`human.answered`,
  `human.new_request`, `human.instruction`)
  and an agent handed over or taken back (`human.manage_agent`,
  `human.unmanage_agent`). Only `devhub.init` goes to the router itself: there is no
  conversation to fork before it.
- **How**: a GUI agent in the orchestrator's Workspace, on its Claude Code
  (`[orchestrator] model`, `effort`, `env`), with `--resume <its session> --fork-session` — a new session id,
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
  whom, and a `リーダーへ: …` line only for what the router itself must act
  on; and the summaries of earlier forks the router has not been told.
- **One event, one fork** (in full and saving). The working assumption is that the
  orchestrator remembers nothing of earlier deliveries: each line says
  what it is and what to do on its own, and a fork handles exactly one, so
  nothing in its turn is about anything else (`events.ts`, `#send`). Each
  fork reads the router's whole context first, but from the prompt cache:
  the forks share the router's prefix, so most of a fork's input is cache
  reads (a tenth of the price of fresh input), and what a fork adds is its
  one line, its own turn and its summary.
  A line no fork takes (forks off, `devhub.init`, a Codex router) goes to the
  router itself, with the rest of such lines, as one message.
- **The queue**: at most `FORK_CAP` (3) run at once, the rest wait,
  **first come, first served — except that the person's words go ahead**
  of everything else waiting (their answers, their direct words, their
  requests, an agent handed over or taken back). **One fork per subject at
  a time**: a delivery about a task (or a gate, an agent, an item) a
  running fork is on waits for it, and nothing later about it passes it —
  the person's words included —; different tasks go in parallel. **A
  state is said once while it waits**: a newer line of the same state
  (`task.needs_handling` of the same task, say, after a real change of it)
  takes the waiting one's place instead of queueing behind it, so its
  handler reads it as it stands when it starts. **A task whose agent the
  person is talking with (direct mode) holds its deliveries** until they
  are done: nothing about it is handled while they talk, and what stood
  meanwhile is said once afterwards — after the person's own 「もう終わった」,
  which goes first and may settle it (a handler that acted on the task
  since makes the waiting line stale, and it is dropped). The hold is in the
  fork queue, not at the dispatcher, so a line already said is not said
  again when the talk ends. The plan
  review is a subject of its own (`plan review`) and **holds nothing
  back**. Read the current plan before editing it. A
  fork starts whether or not the router is in a turn: it forks the
  router's conversation as far as it is recorded. **A delivery that went stale while it waited is dropped**
  before its fork starts (`ForkPorts.stale`: a state line whose subject is no
  longer in that state, a line `relevant` would drop; the person's words
  never are), logged as `dropped-stale` in `orchestrator events`.
- **A state still holding when its handler's pass ended climbs the
  ladder** ("The ladder"): no follow-up into the same session any more.
  When the pass ends DevHub reads whether anything moved its subjects since
  it started (`fingerprint`: each task's whole record — an edit, an agent
  bound, a start queued —, its escalations, the gates — a `task gate wait`
  moves its `checked` —, an agent's task, the tasks linking an item). When
  nothing moved and the state still stands, `InvariantWatch.ladder` gives
  a retry for a fresh handler, and again after each fruitless pass, never an
  escalation. None while off, while CI is in flight, or while an escalation
  is open on the task.
- **In the Sidebar** the fork is a helper under the Orchestrator row (an
  agent in the orchestrator's folder), named for what it handles —
  「!12 の対応」, 「%7 [task.needs_handling] の対応」, 「イベント 3 件の対応」 —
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
3 queued · 1 failed`, each count apart (a waiting delivery is never counted
  as working) — open while one works, folding into the line with the labels
  (`shell/agents/OrchestratorForks.tsx`, off the board's `forks`,
  `OrchestratorForkWire`). It lists what waits, starts or works, and what
  failed and waits on the person; with nothing listed the line goes. Each
  fork is a row in the order its delivery came: a tool call's glyph for
  its state (waiting, starting, working, failed), `⑂` and its label, what it is doing — the call it runs or
  the last line it wrote, read off its transcript at most every 2 s
  (`forkActivity`) — and how long it has run, ticking. They are pinned by
  the composer rather than put in the timeline because the router's
  conversation never has the delivery: a fork is work beside it, as a
  background subagent is, and its result comes into the timeline later, as
  a `[リーダー]` summary. A working fork's row opens its transcript — its own
  conversation, live, in the conversation renderer — **filling the pane**,
  as a maximized subagent does, under a header with the way back
  (← Orchestrator, or Escape; the header takes the keys); leaving the
  Orchestrator row goes back to its conversation too. **A fork that is
  done leaves the list** as it ends, as a CLI background task does: its
  summary reaches the router as `[リーダー]`, and its session stays to resume.
  A failed one stays, says why, and **メインリーダーに渡す** sends its
  delivery to the router now; untouched, it goes there by itself after 5
  minutes (`FAILED_HOLD_MS`), so nothing waits on the person — then it
  leaves the list. **取り消し**, on a waiting row or a failed one, drops
  that delivery: it goes nowhere, and `orchestrator events` logs it as
  `dropped` (reason `person`). The person's own words (an answer, direct
  words, a request) are dropped only after a native confirmation; on the
  command line, `devhub --tell orchestrator forks [--json]` lists the
  forks and `orchestrator forks drop <fork-N> [--words] | --all-waiting`
  drops (`--all-waiting` never drops the person's words). The rows are buttons,
  in the tab order with the footer's others. The Sidebar's helper row stays:
  it is how any agent is reached and stopped, and the screen shows the
  forks beside the conversation they come from.
- **A router with no session yet.** A fork is `--resume <router's
session> --fork-session`, and at a launch the router has none to give:
  the CLI names its session only once it is sent something
  (`orchestratorSession` refuses with `NoRouterSession`, as it does when
  the session's file is gone). So a fork refused for that is not failed:
  its delivery goes back to its place in the queue, held, and DevHub sends
  `devhub.init` to the router itself (`EventDispatcher.initRouter`: at once, not
  forked, its skill invoked; while off it is held and goes first on
  turning on). Everything that comes meanwhile — the person's words
  included — waits in the queue. When the router's turn on it ends (seen
  working, then idle), what waited is tried again and forks as usual; a
  session lost later is handled the same way. Only after
  `SESSION_INIT_TRIES` (2) inits in a row that made no session does a
  delivery go to the router itself, as any fork that could not start.
  Before this, each such fork failed at once and its delivery went to the
  router's message queue, and while that queue held anything the router
  counted as busy, so every later fork waited behind it.
- **The summaries go back to the router, batched**: kept pending, carried
  in every later fork's first message (so no fork misses what another just
  decided), and told to the router as one message —
  `[リーダー] DevHub が配信ごとのリーダーで処理した結果の要約です …` and a
  `[リーダー] !12: …` line each — once `SUMMARY_BATCH` (8) gather, at once
  when one carries `リーダーへ:`, before anything else is sent to the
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

### What reaches the main leader

Every delivery is a fork of the leader (there is no scratch delivery any
more), so what reaches the main leader (the router, the original session)
is what fork mode always sent (`routerReach.test.ts`):

- **The forks' summaries**, batched (`routerSummaryMessage`, as above): a
  fork's summary is kept pending and told once `SUMMARY_BATCH` gather, a
  `リーダーへ:` line asks for it, or it is about to be told something else.
- **Every answer of the person's**, whoever it went to (`#copyAnswer`):
  a fork's delivery, a member's own question answered in words, a
  recommendation taken and carried out, a rule's 「リトライ」. Sent at once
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

### No waiting on background work

The router, each fork, the gate checker and the reviewer run one pass and
end it. The charter, the handlers' first messages and the reviewer's message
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
  ends the pass. A handler is closed as if its turn ended — its last message
  its summary, its slot freed, and [the ladder](#the-ladder) (one retry,
  then the rule-based escalation) when nothing moved. The router or reviewer
  has its stoppable background tasks stopped and its turn interrupted.
- One nudge per wait: a wait ends when the session goes `idle` or away. Each
  step is logged.

### A member waiting on background work

A member (a task's agent) whose turn ended with only background tasks
listed is still 処理中 — sleeping is a separate rule — yet many park like
that, or sit in a blocking `sleep`/poll call. Every `WAIT_CHECK_MS`
(10 min, a constant, `waitWatch.ts`) each member counted as working is
looked at (`#watchWaiting`): the latest 30 entries of its transcript — its
words and each tool call compactly (command, foreground or background,
status, how long it has run; long fields cut: `activityExcerpt`) plus the
CLI's background task list — go to the `quick_text` purpose's profile
(`[orchestrator.purposes]`, the one-shot step of `quickAsk.ts`; no usable
profile: no check) with one question: BACKGROUND (turn ended only to wait
on background work), FOREGROUND (a running call that only sleeps or polls
with no progress), PROGRESS or UNCLEAR. A member whose transcript has not
changed since its last look is not asked again. For BACKGROUND and
FOREGROUND the member gets one message (`illegal_wait_background`,
`illegal_wait_foreground`): stop waiting; wait in the foreground for what it
needs, or continue other work, or escalate / report a DevHub bug. Each check
and each message is logged (`wait check …`). Nothing is watched while the
mode is off, except a pinned task's members, nor in direct mode. The
charter's and skill's rule: never end a turn just to wait for a background
task (a dev server, a watcher, a long build).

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
`effort`. `purposes.handler` is refused on load (`retired_orchestrator_handler`).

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

**Every delivery is a fork, but a gate check.** There is no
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
five minutes, and one rule-based escalation (`purposes-exhausted`, kept
while open) says which profiles are exhausted and until when.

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

### The person's answer: straight to the agent, or to a handler

- **"Yes" to the recommendation, no words of their own** (`isYes`), its
  premise unchanged and its contact agent (`--agent`) running: DevHub
  carries the recommendation out as before, logs the answer in the decision
  log, and sends the answer straight to the contact agent. No
  `human.answered` is dispatched and no handler session runs. A gate the
  question took off its task (`gatesReleased`) is said in the next plan
  review's line, so one still wanted is put back there, as the answer's
  handler did before.
- **Any other answer** (another option, words, a stale "yes", no running
  contact): `human.answered` to a handler as before. Its message lists the
  other open escalations and the handler, in the same session, answers (`escalation answer`) or withdraws those it can
  decide, leaving irreversible ones and reviews to the person. Never
  another session for it.
- **The answer waits for no model.** Closing the escalation, recording the
  decision and sending it (either way above) are one synchronous step and one
  change of the task store: a restart cannot lose the answer, and no
  `task.needs_handling` is read from a question closed with no answer yet.
- **Which others it lists.** Up to 5 (`LISTED_WITHOUT_NARROWING`), or with
  `quick_text` unset: all of them, in the message. More than that with
  `quick_text` set: the message goes without the list, saying it follows;
  the `quick_text` step then picks the related ones without being waited
  for, and they are sent to the answer's handler (added to its delivery if
  it still waits; to the router if it has ended). None related: nothing
  more is sent. The step failing: all of them follow. A restart meanwhile
  loses only this follow-up, never the answer. The limit is where a listed
  line (about 31 tokens, read again on every call of the handler) comes to
  cost more than one `quick_text` run (about 16,000 input tokens on a cheap
  model): about 4 to 6 on Opus or Sonnet handlers.

### What adds or removes gates and dependency edges

- `timer.review_plan`: the plan review re-orders and re-plans (`task after`
  / `before`, `task gate new`, deadlines) and puts back gates a directly
  answered question took off (above).
- `task.needs_handling`: its handler may add or remove edges and gates
  (`waits_on_done`, `gate_*` reasons) and restore gates.
- `gate.check`: its handler records a check (`task gate check`), meets or
  re-arms a gate; DevHub deletes a met gate.
- `human.answered` (worded): its handler acts on the answer, may restore the
  question's released gates and re-plan.
- `human.new_request`: its handler makes or binds tasks and their edges.
- DevHub itself: raising a question releases its task's gates
  (`releaseGates`); a "yes" whose recommendation is an edge or a deadline
  applies it (`applyAction`) — direct or not; a met gate is deleted;
  `task done` removes the task's edges.

### No reviewer

`[orchestrator] review` is gone and refused on load
(`retired_orchestrator_review`): every fork returns its summary to the main
leader, batched as above, and nothing reviews it.

### What a delivery costs

Estimates, not measurements — in input tokens weighted as the API bills
them (a cache read 0.1×, a cache write 1.25×, fresh input 1×): a fork of a
150k router reads the 150k prefix from cache on each of ~6 calls (≈ 900k
cache reads) and writes ~15k of its own, **≈ 110k weighted**; it grows with
the router. A fork on another model would share no cache, which is why
forks run on the leader's own model, and why a gate check is not a fork: a
short fresh session on a lightweight `gate_checker` profile reads only the
small `gate` charter and its brief. `usage --by role` measures what this
machine actually spent.

### Delivery: each line on its own, pause

- **One line per subject**, the latest statement about it replacing the
  older one (a timer is pending once). A subject is a task, an agent with
  no task, an item with no task, a timer, a usage window, a custom type and
  text.
- **Full: at once, every time** (the person: 「その60秒のやつをなくして
  ほしい」). Each
  delivery goes the moment it is queued — an event,
  a state's edge (`task.needs_handling` (`not_blocked`) on finding it in no queue, and its one retry in full), a
  re-send when it falls due, `devhub.init` — **each as a delivery of its own**,
  never gathered with another, with no batch window, no interval, no wait
  to see the last one taken and no wait for the router's turn (the
  reviewer's included). Each line goes to a handler of its own. The only
  limits are the handlers' (`FORK_CAP`, 3 in full and `SAVING_FORK_CAP`, 2
  in saving; one at a time per subject for forks; and the hold while the
  task is 処理中). `delivery_interval` is retired.
- **Saving: exactly as full**, with lower caps (`SAVING_FORK_CAP` 2,
  `max_running` at most 2). There is no queue, no interval and no batching
  in any mode: `saving_interval` is removed (refused as an unknown key with
  a hint), and a delivery waiting in the check queue
  (`EventDispatcher.queued`) leaves its task 確認中 as in full.
- **Timers go on time** (the person's `[[orchestrator.timers]]`): each as a message of its own when it comes (see "The delivery classes"). Off turns them off: one that comes due while off is dropped.
- **Re-read before it goes** (`relevant`): a task no longer 待機 (or waiting
  anew), a window reset below its threshold — dropped as `dropped-stale`.
- **States: once, on their edge** (`standing`, `edgeKey`): a state line
  is never pending. Every delivery reads the invariant as it stands then
  (`InvariantWatch.due`) and carries the line of a subject on an **edge** —
  its onset, a real change (`refires`: a new mark, a count past its
  high-water mark), or the ladder's retry (`InvariantWatch.edge`). Nothing
  is re-sent on a clock but `gate.check` (30 minutes, on the slots). What
  goes on under it (its agent erroring) is `status`'s, not a new line.
  Held by off or the line cap, a line stays due
  until it goes — once per subject. A subject that settled is forgotten,
  so its next onset is new. A delivery with nothing to carry is not sent.
  `orchestrator events` logs each line as it goes (`delivered`).
- **Paused** (the mode **off**: `orchestrator mode off` or `pause`, the board's Off): everything
  is held but the person's answers, their requests too, and GitHub is not
  polled; pausing sends nothing. The timers are off with it: a timer that
  comes due while off is dropped (`dropped`, reason
  `off`), never sent later. **Turning on delivers at once** (full or saving: `orchestrator
mode full`, `resume`, the board's Full or Saving): the person's held requests, each alone, then what is pending and the
  state lines due, each as a delivery of its own — also when nothing
  was pending but a subject started needing action while off — at once. GitHub polls again at once (the rate limit permitting),
  alongside rather than before: the standing lines are read off the last
  reading, and what the catch-up poll finds goes with the next delivery.
- **The preview** (hover or focus the mode control, or the pending count):
  a card with exactly what the next delivery would send now — the person's
  held words, each as its own message, then each line as its own message
  as `event_prompt` renders it (pending lines, stale ones left out, then the
  state lines due) — and when it goes: now, or not while off;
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
**Orchestrator: Saving (fewer at once)** and **Orchestrator: Off**
(`orchestrator_full`, `orchestrator_saving`, `orchestrator_off`; palette only,
rebindable like every command) and `devhub --tell orchestrator mode
[full|saving|off]` all set the same mode (`main/orchestrator/mode.ts`).
`orchestrator pause` and `resume` are kept: they are `mode off` and `mode
full`. The Sidebar row's tooltip names the mode; the header shows `auto`
beside it when saving came by itself, and its card says why.

**What comes on a clock, and why.** A line the orchestrator is sent is an
edge — something happened, or a subject started needing action — a time
somebody set (a timer), or one of DevHub's two kept clocks: **a subject
that still needs action is said again on its onset only**, because a
line said once can be lost on an orchestrator that remembers nothing, and
**the plan review** (`timer.review_plan`, at the same interval while a task is
open), because an agent does not re-plan by itself. An external gate's
check comes on its own interval for the same reason as a re-send: DevHub
cannot see it happen. The plan's own moments — a deadline falling behind,
a stall, a time gate, a check due — are computed and armed for once, never
polled ("The plan: urgency"). Each delivery costs a fork of the
orchestrator's whole context ("Forked deliveries"), so what comes on a
clock comes only while something stands or a task is open: with nothing
wrong and no task open, nothing is sent. The modes are left to decide
how much runs at once, and what goes while off:

| mode       | what is delivered                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                         |
| ---------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **full**   | everything, as described above: each delivery the moment it is queued, each line to a fork of its own                                                                                                                                                                                                                                                                                                                                                                                                                     |
| **saving** | **full with lower concurrency**, and nothing else: at most `SAVING_FORK_CAP` (2) handlers and `max_running` 2 tasks at once — but what the master waits on (the person's words, a worker's escalation to screen) gets full's `FORK_CAP` handlers. Every line, interval and retry is full's — each line a delivery of its own as soon as it is due, the ladder's retry, the plan review and `gate.check` every 30 minutes |
| **off**    | **what the person did** (`by_person`: `human.answered`, `human.new_request`, `human.instruction`, `human.manage_agent`, `human.unmanage_agent`) at once, as in full; everything else is held — a state held through several re-sends goes once, on turning on. GitHub is not searched; only the items the open tasks link are read, every 20 minutes (`OFF_LINKED_INTERVAL_MS`). Timers are off: one that comes due is dropped, not sent on turning on (a time gate is the plan's: met when it comes, what it frees held) |

- **A delivery** is the pending lines and the state lines due, each to a
  handler of its own, in full and saving alike. The person's words go at
  once, alone, in every mode.
- **A pinned task goes as in full, in every mode** (see "Pinned tasks"
  below): its lines past off's hold, its handlers
  past the cap, its start past `max_running` — and they count toward the
  caps.
- **Saving cuts new work, never what the master waits on.** The cap
  gates only starting a turn, and saving's lower one applies to the
  handlers of ordinary lines: the person's own words and a worker's
  escalation to screen (on no board until a leader passes it) start under
  full's `FORK_CAP` in saving too (`#forkCap`), and a pinned task's
  screening line is pinned with it. The master once saw saving with
  capacity free and nothing running (the board read `0/2 of 3`); the
  mechanisms that can produce it, now fixed or shown: pinned deliveries
  that could not start took saving's handler places (below, "Pinned
  tasks"); a screening escalation's line, once lost, was never sent again
  ("A screening escalation never sits unseen"); every profile unusable
  holds the whole pump until a time; and free run slots are the turn of
  tasks ahead in the plan order that nobody starts yet (unchanged, now
  named by the admission).
- **The board says why each thing waits.** A queued handler carries why
  it does not start (`ForkView.held`, the pump's own test `#holdOf`: no
  profile usable until a time, every slot taken `n/cap`, its task 処理中,
  a delivery about the same subject ahead, no session to fork yet),
  shown on the Leaders row (`Queued: …`) and in `orchestrator forks`. A
  start kept for a slot says no reason on its task (the queue is
  transparent); `[run.admit]` logs the admission's reason — which names
  the tasks the free slots are for when it is not its turn — and the
  header says how full the slots are.
- **Why saving differs only in concurrency.** Saving once queued
  deliveries by priority, paced them (`saving_interval`), skipped the
  ladder's retry and stretched the plan review and `gate.check` to 2 hours.
  The person: 「full savingの違いは同時実行数だけにしよう。まとめてとかも廃止」.
  Now saving is full with fewer handlers and tasks at once, and no mode
  gathers several lines into one delivery.
- **What the person did is one class, `by_person`**, never held or dropped
  in any mode: their answer, their words to an agent directly, their
  request from the board's +, an agent they handed over or took back —
  every event the window's own acts cause (the person closes no task from
  the window; a Workspace's agents are handed over one by one, as
  `human.manage_agent` each). They go at once, each as a message of its own.
  Only with no orchestrator running do they wait (an answer, an agent taken
  back) or go to the next start's board (an agent handed over: `agent.untasked`;
  a request is kept on its task).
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
- **Off by itself at night** (`[orchestrator.auto_off]`, off by default;
  window 20:00–05:00 local). The person turns it off for the night and may
  forget; so at **every hour on the hour** in the window (20:00, 21:00, …,
  04:00), a mode that is not off goes off, by the same path as choosing
  Off — held deliveries, dropped timers, GitHub not searched. Each hour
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

### The delivery classes

Every kind of line the dispatcher handles, explicitly
(`main/orchestrator/mode.ts`: `DELIVERY_CLASSES`, `deliveryClassOf`):

- **By the person** (`by_person`) — their answers, their requests, an
  agent handed over or taken back: at once, as messages of their own, in
  every mode.
- **On time** (`on_time`) — the person's `[[orchestrator.timers]]`: sent
  at its time, alone, in full and saving alike; off drops it.
- **Event** (`event`) — the other events: at once, each as a delivery of
  its own, in full and saving alike; held while off.
- **State** and **both** — the states (above): at once, each as a
  delivery of its own, said once on their onset and again only on a real change; off holds
  them, and a held subject goes once on turning on.

| kind                                         | class     | what it is                                                                                                                                       |
| -------------------------------------------- | --------- | ------------------------------------------------------------------------------------------------------------------------------------------------ |
| `human.answered`                             | by person | the person's answer, for the question's contact agent                                                                                            |
| `human.new_request`                          | by person | the person's request from the board's +                                                                                                          |
| `human.instruction`                          | by person | the person's instruction about a task, from its popover                                                                                          |
| `human.manage_agent`, `human.unmanage_agent` | by person | the person handed an agent over, or took it back                                                                                                 |
| `timer.elapsed`                              | on time   | one of the person's `[[orchestrator.timers]]`                                                                                                    |
| `devhub.init`                                | event     | the orchestrator started                                                                                                                         |
| `custom.*`                                   | event     | what a script says: not DevHub's to judge                                                                                                        |
| `timer.review_plan`                          | event     | the plan review, every 30 minutes while a task is open and something changed — a fork of its own that holds nothing back                         |
| `gate.check`                                 | state     | the external gates whose check is due, all in one event, a line each — again on the next slot while one is unanswered                            |
| `agent.untasked`                             | state     | a managed agent that no open task has                                                                                                            |
| `task.needs_handling`                        | both      | a task with one or more reasons (`not_blocked`, `ci_failing`, `unresolved_comments`, `links_closed`, `gate_overdue`): the onset names the causes |

- **Why the states are not urgent to the minute.** None is the person's
  act, none a timer somebody set (an on-time line goes alone even in
  saving, and these are what costs a turn each time): a check due at 10:30
  asked at 10:35 loses nothing. So **full** sends each at the next
  delivery on a fork of its own (`gate.check` one fork for every gate due);
  **saving** exactly the same; **off** holds them: a held subject goes once on turning on, a gate check once with every gate due, and the
  plan review is not run while off (`nextReviewAt`) — one that came due
  goes once on turning on. Off and on again floods nothing.
- **Off turns the timers off.** A timer keeps its schedule while off, but
  each firing is dropped (`orchestrator events`: `dropped`, reason `off`),
  and turning on sends nothing about the ones missed. A time gate is not a
  timer: it is met when its time comes in every mode, and the
  `task.needs_handling` (`not_blocked`) it causes waits like everything else.
- **What the person did goes while off**, as in full (`by_person`). The
  person is at the window, and acted; holding it would leave the
  orchestrator a step behind them.
- **The linked items are read while off** every **20 minutes**
  (`OFF_LINKED_INTERVAL_MS`, `MAX_LINKED_ITEMS` a request, the least
  recently read first): no search, no
  Project, no pull request details, so `task.needs_handling` (`links_closed`) is current when
  the mode turns on.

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
- **Why a setting.** The threshold is the person's to choose:
  `saving_threshold`, a whole percent from 1 to 100, in Settings ▸ General ▸
  Orchestrator, validated with every other setting; left unset it is 80
  and not written. `100` switches only on a full window.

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
  rather than carried because a queued delivery can run minutes later (an
  embedded plan would be stale). The states are said by
  their own lines — small, each with its subject's key facts — and the
  external gates' checks by `gate.check`.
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
  `behind` / `late` / `overdue` / `stalled`, `unplaced`, its place in the
  run queue `queue: { position, scheduled }`), `agents` (id, name, live,
  status) and `questions` (each open one's `esc`, title and contact
  `agent`); `run` — `running`, `queue`, `order` (the plan order), `limit`
  and `words` (`実行中 n/m`); `gates` — each gate's conditions, satisfier,
  expected time, `stalled`, and for an external one its `check` (every,
  last, note, next); `needsAction` — the plan's states that hold. `board`
  is the screen's data (tasks by status, the mode, the forks); `task plan`
  is what to edit from.
- **Skipped when nothing changed.** A review that would read what the last
  one read is not sent: no task's revision, completion or agents, no edge,
  no gate, no risk, no order moved, and the person did nothing (an answer,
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

### What still wakes on a clock, and what it costs

| clock                                                                                                                                                               | how often                                                                                                                                 | tokens                                                               |
| ------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------- |
| `[[orchestrator.timers]]`                                                                                                                                           | as the person set it                                                                                                                      | one fork each: explicit, kept                                        |
| the plan's next moment (a deadline's crossing or passing, a gate past its time, a time gate, an external gate's check due)                                          | once, at the moment computed; re-armed on change                                                                                          | none of its own: what it finds is a line of the next delivery        |
| a state                                                                                                                                                             | once on its onset, again on a real change                                                                                                 | one fork per onset, plus at most one retry                           |
| `gate.check`                                                                                                                                                        | every 30m, on the wall clock's slots (:00, :30), while a gate is due and unanswered                                                       | one fork for every gate due at once                                  |
| the ladder                                                                                                                                                          | at most one retry and one rule-based escalation per onset, after fruitless passes (none while off, in flight, or with an escalation open) | at most one extra fork per onset                                     |
| the plan review (`timer.review_plan`)                                                                                                                               | every 30m while a task is open and something changed; none otherwise                                                                      | one fork per review (at most 2 an hour in full)                      |
| a fork that broke, handed to the router                                                                                                                             | once, 5 minutes after it broke (`FAILED_HOLD_MS`)                                                                                         | one router turn: correctness                                         |
| the GitHub poll, `OFF_LINKED_INTERVAL_MS`, `cmd:` waits, the usage readers, branch heads of open questions (`PREMISE_READ_MS`), the service's own look at due times | seconds to minutes                                                                                                                        | none: DevHub's own reads; they wake the orchestrator only on an edge |

**In steady state** (full; a fork's input is mostly a cache read of the
router's context, so a fork is counted as one turn):

- **Nothing wrong**: **0–2 forks an hour** — the plan reviews, and only
  when something moved since the last (work done, a task changed, the
  person acted). A plan that sits still costs nothing; no task open,
  nothing.
- **One task in no queue**: 2 (`task.needs_handling` (`not_blocked`), when it starts and again every
  30 minutes) + the reviews (0–2) = **2–4 forks an hour**, until it is
  moved.
- **One external gate**: 2 (`gate.check` at :00 and :30, answered "still
  not" each time) + the reviews (0–2) = **2–4 forks an hour**; more
  external gates on the same interval add none — they share the check.
- **Each further state** adds 2 an hour while it holds.
- **Saving**: the same lines, at most one fork every 15 minutes for what
  goes together: at most 4 an hour, however many subjects.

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

### An instruction about a task: from its popover

The person can say what to do about any open task without waiting for a
question on it — 「このタスクはもう要らない」, 「先にテストを足して」.
The task's popover (graph or list) has **Instruct…** in its facts: a
button (Tab reaches it, Return opens it) that opens a composer in place.
⌘Return (or 送信) sends, Esc closes the composer only (the popover stays)
and gives the keyboard back to the button, which then says 「Sent to the
leader」.

- **It is the person's decision, as an answer is**: a `human.instruction`
  event, delivered at once as its own message — `%N「題名」へのマスターの指示
(…):` and, on the next line, their words as typed (`instruction` in
  `[orchestrator.texts]`) — in every mode, off included (`by_person`). Sent
  with no orchestrator running, it waits for one, as an answer does.
- **It goes to the leader, with the task named** (not to the task's
  member: what to do about it — tell the member, stop it and close the
  task, re-plan — is the leader's to decide, as with an answer). A fork
  handles it as one delivery about the task (it waits behind a fork already
  on the task, and a held task holds it); the main leader is sent a copy
  among the fork summaries — `[リーダー] %N: マスターが %N に指示した (別のリーダーが処理する。中継は要らない): 「…」`
  (`instruction_copy`) — which it acknowledges 「了解」, as the copy of an
  answer. When no fork takes it, it goes to the main leader itself, once.
- **It is in the decision log at once**, as an `instruction` on the task,
  summarised like any decision ("The decision log").
- A task that is done or gone refuses it; so do empty words.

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
now), the folder an escalation's branch heads are read in, a gate's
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
which start the snapshot again, keep it. It is also written down under the
agent's CLI session in `session-meta.json` (beside its metadata and
management) whenever it differs from the profile's own, and a launch that
resumes that session — `agent resume` (by session or `%T`), the picker's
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
and `worker_guide` say which member fits which work.

### No memos

Tasks have no memo: what is next lives in the leader's conversation, the
task's state and the prompt it gives the member.
`task new --memo`, `task edit --memo` / `--clear-memo` and `memo …` are
refused, saying so; a stored task's old `memo` field is ignored.

### The sources

- **The board** (`orchestratorService.ts`): the answers, the person's direct
  words; the plan (`model/plan.ts`: gates met off what the poll reads, a
  time or a command, the run queue, its states, one
  timer for its next moment); and the invariant, read off every projection
  and every GitHub poll (`InvariantWatch`); a delivery carries the
  subjects that started needing action since the last (above: edges).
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
  「DevHub の不具合:」 escalation (`devhub-bug github-unread linked-cards`,
  on the lowest-numbered task linking one) says how many cards, the first
  URLs and their tasks, why (the cap, the rate limit with what is left and
  its reset, GitHub's error, or not read yet) and when they are expected to
  be read; once per state, and withdrawn once all are read. A card not read
  is neither workable nor blocked: a task with no workable card and an
  unread one waits (「カード未読」), never nudged as 放置. **A pass is about one request** — a few points of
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
model = "opus"                   # the orchestrator's own session (router, reviewer): its --model; absent: [agents.claude] model. It always runs Claude Code (the command of your first Claude profile, else claude); unlisted delivery kinds run on it too
effort = "high"                  # its --effort (low | medium | high | xhigh | max); absent: [agents.claude] effort
# [orchestrator.env]  CLAUDE_CODE_AUTO_COMPACT_WINDOW = "256000" — every orchestrator session's environment (router and forks)
usage_limit_percent = 90        # a provider at or over this % of a usage window is skipped by the purposes ("Purposes")
event_prompt = "/make-progress {EVENT}"   # absent: DevHub's default (below)
# init_prompt = "/start-orchestrating {EVENT}"   # absent: event_prompt with init
# events = ["*", "!timer.*"]       # which types reach it (default: all)
# state_resend                     # retired: nothing is re-sent on a clock (loads, is left out, and is said once); the plan review goes every 30 minutes
max_running = 5                  # tasks running at once in full (the default; 1–20); saving and off: at most 2. A task awaiting an answer takes no slot
saving_threshold = 80            # full switches to saving at this percent of any plan window (the default; 1–100), and back after it resets
fork_deliveries = true           # DevHub forks the orchestrator's session for each delivery (the default); false: the orchestrator forks it itself
review = "off"                   # "on": the main leader reviews each fork's decisions against your intent, OK or NG and a correction ("The reviewer")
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
# [[orchestrator.github.workflows."my-org/7"]] — the workflow states ("Project workflows"); they replace the lane lists

[[orchestrator.timers]]
name = "sweep"                   # timer.elapsed carries it
interval = "30m"                 # at least 10s
```

**The lane lists are gone; workflows say what they said.**
`[orchestrator.github] blocked_lanes` and `quiet_lanes` (and before them
`[orchestrator] blocked_lanes` and `[orchestrator.github] blocking_lanes`)
are refused on load, each refusal naming the workflow state that replaces
it ("Project workflows": "From the lane lists"). `in_progress_lane`, and
`[orchestrator.github] in_progress_lanes` after it, are refused as
removed: DevHub no longer moves cards, so there is no lane to move one to.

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
forks, the gate checker, its managed agents and DevHub's
queued starts read, wait on and fork agents through the GUI, so a terminal
one would be work nobody can see:

- `agent new` / `issue assign` with `--tui`, or with a profile that has no
  GUI (Cursor, a custom CLI), asked from that side, are refused, naming why
  and that `--gui` with a Claude or Codex profile works; so is a queued
  start DevHub carries out (`TellService.runQueued`), checked again then.
- `agent resume` goes on in the GUI whatever the agent was (the CLI resumes
  every session as a GUI agent), and a profile with no GUI is refused.
- `orchestrator start --tui` is refused; the orchestrator is always a GUI
  agent, and `[orchestrator] presentation` is refused on load.
- Every `[orchestrator.purposes]` profile must be shown as a GUI.
- The person's own starts are unaffected: a terminal is theirs to start.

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
(`--append-system-prompt`), sent with every request but cached, and kept
across a compaction; it is not expanded into the conversation.

Its default, `DEFAULT_EVENT_PROMPT`, says what a
batch is and to hand each line to a new background subagent and return
(「DevHub からの通知です (対象ごとに 1 行)。各行をそれぞれバックグラウンドの fork
サブエージェント (Agent ツールの subagent_type: "fork") に渡して処理し、すぐに戻ってください。」
then `{EVENT}`). The
person's words never go through it. `events` is a list of patterns over the
type — a type (`task.needs_handling` (`not_blocked`)), a family (`task.*`, `plan.*`) or `*`, each optionally
after `!` to take it out; the last pattern that matches decides, and `devhub.init`
always goes. The default is `["*"]`: every kind left is a signal. A pattern
naming a removed type (`task.runnable`, `task.obsolete`,
`usage.threshold`, `plan.unplaced`, `plan.scope_conflict`,
`escalation.stale`, `triage`, `needs_action`, `escalation_withdrawn`,
`task.integration`, `agent.turn_ended`, `github.lane_changed`,
`waiting.changed`, `escalation.human_direct`, `github.*`, `workspace.*`, …:
`RETIRED_EVENT_TYPES`) loads, is left out, and is said
once as a retired setting (`agent.*` is not retired: it holds
`agent.untasked`); so are `usage_thresholds`, `review_interval`, `needs_action_reminder`,
`wait_reminder_interval` and `reminder_interval` (`RETIRED_KEYS`: what
a state is said once on its onset, the plan review goes every 30
minutes, and saving switches at `saving_threshold`); `state_resend` is
retired too.
They are in Settings ▸ General ▸ Orchestrator and validated with every other
setting.

## The command line

```sh
devhub --tell board [--json]                         # 回答待ち (the open question first), 処理中, 待機, and what needs action now, as data
devhub --tell [--json] status %T|ITEM|A          # one subject's whole state: a task, an item (owner/repo#N or URL) or an agent
devhub --tell task new --title T [--link URL[=LABEL]]...
                       [--after NODE,...] [--before NODE,...] [--deadline DATETIME]
                       [--estimate S|M|L] [--scope PATH]...   # a node of the plan; 待機 while something before it is unsatisfied (an integration: --after A --before B)
devhub --tell task edit T [--title T] [--estimate S|M|L] [--scope PATH]... [--no-scope]
devhub --tell task deadline T DATETIME | --clear   # its own deadline; W0 and R0 frozen now
devhub --tell task after T NODE,... [--remove] | task before T NODE,... [--remove]   # edges; a cycle is refused
devhub --tell task deps set T=[T2,...]...    # each T after exactly these tasks (gates untouched), as one change: checked whole, written and told once
devhub --tell task priority set T1 T2 T3 ...      # every open task, highest priority first
devhub --tell task plan                     # the DAG as text: ▶ runnable, ⏸ waiting, ◇ gate, deadlines, risk, unplaced, conflicts, stalls
devhub --tell task gate new --before T,... [--after NODE,...] --until COND... --by WHO [--expect DURATION|DATETIME] [--note TEXT]
devhub --tell task gate pass G [--note TEXT]        # met (an external: one: checked)
devhub --tell task gate wait G --note TEXT          # an external: gate checked and not met yet: recorded, next check the next slot
devhub --tell task gate edit G [--by WHO] [--expect …] [--note …] | task gate remove G
devhub --tell task link T URL[=LABEL]... | task unlink T URL...   # what it is about: one Issue at most (a second is refused: split the task), its pull requests
devhub --tell task bind T A... | task unbind T A    # its agents (an agent is on one open task)
devhub --tell task done T [--note TEXT]   # closes it: only after the person's 完了 to its completion report (an ephemeral task, or the main leader's housekeeping: at once)
devhub --tell task drop T   # the leader only: removes a task whose every root card is someone else's (the main leader: any task with nothing running; not done, nothing said)
devhub --tell task new … --ephemeral                # in a custom timer's delivery only: off the board
devhub --tell task show T [--json]                  # the task, its agents and every question with its answer
devhub --tell task list [--all] [--json]            # the open tasks (--all: done ones too)
devhub --tell agent new … --managed --task T        # an agent bound to a task from the start
devhub --tell issue assign URL … --managed [--task T]   # bound to T, else the open task linking the item, else a new one
devhub --tell agent manage A | agent unmanage A     # under the orchestrator's management, or not
devhub --tell workspace manage W | workspace unmanage W   # a workspace, the same flag (unmanage: its agents too)
devhub --tell --json agent status A                 # managed, its task, invariant (settled or the clause)
devhub --tell --json workspace status W             # branch, Issue (state, lanes), PR (state, draft, review decision), conversations, checks
devhub --tell escalation new --task T --title T --body -|TEXT [--link URL[=LABEL]]... [--option TEXT]... [--review | --secret]
                         [--attach FILE[=CAPTION]]...   # one question; its task is 回答待ち until answered
devhub --tell escalation new --title 'DevHub への要望: …' --body -   # no --task: on a task DevHub makes to track it (this kind only)
devhub --tell escalation show ID [--json]           # the question and its answer (acknowledges the answer)
devhub --tell escalation list [--state screening|waiting|open] [--task T] [--cause KIND] [--json]   # every one kept, with its state
devhub --tell escalation withdraw ID [--note TEXT]  # the question no longer stands
devhub --tell link agent A | workspace W | file PATH[:L[:C]] | task T | escalation ID | orchestrator | session S   # a devhub: link
devhub --tell agent resume %T|AGENT [--prompt -|TEXT] [--model M]   # bring back the task's agent, on its conversation (see "Resuming")
devhub --tell agent new … --model haiku|sonnet|opus|ID   # the agent's model over the profile's (Claude only; see "Choosing the model")
devhub --tell orchestrator start --root PATH [--gui] [--prompt -|TEXT]   # always Claude Code as a GUI agent, on [orchestrator] model / effort / env (--profile and --tui are refused)
devhub --tell orchestrator status [--json]          # its agent, state, task counts, mode, GitHub polling
devhub --tell orchestrator stop | restart           # Stop Agent / Restart Session on it
devhub --tell orchestrator mode [full|saving|off]   # the mode, or choose one (off at every launch; see "Modes")
devhub --tell orchestrator pause | resume          # mode off (GitHub search suspended; linked items every 20m) / mode full (delivers at once, as one message)
devhub --tell orchestrator events [--last N] [--json]   # recent events and what came of them
devhub --tell orchestrator emit --type custom.NAME --text TEXT|-
devhub --tell orchestrator timer list | set NAME INTERVAL | clear NAME   # for this session
devhub --tell usage [--json]                        # each CLI's plan windows (%, reset), as the Sidebar has them, with their age
devhub --tell usage --by agent|task|workspace|role|model [--since window|today|week|7d|12h|DATE] [--cache raw|weighted] [--json]
                                                    # who used how many tokens (the Token Manager, docs/token-manager.md)
devhub --tell focus orchestrator                    # the only one that changes the screen
```

**Gone, and refused by name with what to use instead**: `escalation ask`,
`hold`, `wait`, `resume`, `close`, `link` (a follow-up is a new
escalation; waiting and links are the task's), `escalation answer` (the
person answers in DevHub only), `agent keep` (bind it to a task and park
the task), `memo …` and `task edit --memo` (tasks have no memo) and `orchestrator
request` (the + makes a task). Tasks have no priority: `--priority` is an
unknown option like any other.

`orchestrator start` takes every choice as an argument, `--root` included
(the refusal names `orchestrator.root`); it opens the folder as the
Orchestrator row's Workspace unselected (never as an ordinary row), starts
the agent there unfocused, marks it `role=orchestrator`, and sends it `devhub.init`
(or `--prompt`). One orchestrator at a time.

That Workspace is addressed as **`orchestrator`**, as Scratch is `scratch`,
wherever a `<w>` is taken: `workspaces` lists it as `Orchestrator`
(`"orchestrator": true` in `--json`), and `workspace status orchestrator`,
`agent new --workspace orchestrator`, `agents --workspace orchestrator` and
`link workspace orchestrator` reach it; its id and folder work too, and
`issue assign --workspace orchestrator --root` works in it when the root is
a clone of the code repository.
`workspace close orchestrator` is refused, as Scratch's is — the row has no
close, and neither do `Cmd+Q W`, File ▸ Close Workspace or Vim's `:q` in its
editor (`ORCHESTRATOR_CANNOT_CLOSE` in the model).

## The charter: what DevHub asks of the orchestrator

DevHub owns how the orchestrator works: handling events, escalations,
gates, the plan, delivery and the decision log. It states this itself, to the
orchestrator agent at every start; the team's skill (make-progress) only
adds domain knowledge and never restates or overrides it (`main/orchestrator/orchestratorCharter.ts`, in Japanese):

**Two roles** (`charterFor`): `fork` — the leader: the router and every
fork of it (which must share its system prompt for the cache), and a Codex
orchestrator. `gate` — the gate checker: a short brief that it only says
whether each gate is met. The default `event_prompt` no longer names a fork subagent. The
numbered list below describes the `fork` role's charter.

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
   is sent the summaries a few at a time (`[リーダー] …`), already handled —
   to read and answer only 「了解」 when nothing is wrong, acting (and
   writing more) only on a line marked `リーダーへ:` or a mistake.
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
   agent the person handed over (`human.manage_agent`: adopt it — `task bind` to
   a matching open task, else `task new` and `task bind`, then decide its
   next step) or took back (`human.unmanage_agent`: never send to or resume it
   again, `task unbind` it and decide about its task). `DEFAULT_EVENT_PROMPT`
   says the same in one line.
4. **The invariant** (see "The invariant"), as what the orchestrator
   maintains — every open task 回答待ち, 待機 (derived from the plan) or
   処理中 with an agent at work — and the three classes of what is
   delivered (events said once; states said when they start and again
   on its onset only until settled, with no way to silence one; both:
   the onset with its cause, then the state), each line saying what it is,
   what to do and what settles it: a subagent first reads its whole state with one `devhub --tell
--json status <subject>`, then has an agent go on (`agent send`, `agent
resume`), changes the plan (`task after`, `task gate new`), asks the
   person (`escalation new`), or completes it. A stalled gate
   (`task.needs_handling` (`gate_overdue`)) is the root cause, and it is the root that is moved,
   never the waiters; `task.needs_handling` (`links_closed`) is a task
   whose links all closed — done, or the rest filed as an Issue and
   linked; `gate.check` asks the external gates due, a line each,
   each answered `task gate pass` or `task gate wait --note`. An agent
   with no task (`agent.untasked`) is given one (`task new`, `task bind`); one not worth going on
   with is closed: a subagent first asks the agent about unpushed work or an
   open pull request, then `agent stop` (and `workspace close` with its
   flags named); an item is always given a task, never left on purpose.
   The run queue (descending `task priority`, `max_running`; a task awaiting an answer
   takes no slot): only a scheduled task is given an agent, and
   `timer.review_plan` re-checks the priorities and answers 「計画: …」. A time
   is never a reason to decide.
5. **DevHub's conventions**: a task before the work (`task new`, linked to
   its Issue or pull request), agents bound from the start (`agent new
--task`, `issue assign --task`; `task bind` for one already running);
   work with no Issue yet is a task with no link, linked once the Issue is
   filed; `--managed` (and `--meta parent=<its id>`) on every agent it
   starts, never approving a permission prompt, never writing the person's
   answer, never taking the screen (`focus` only when asked), and holding
   back on new agents when a plan window runs high (`devhub --tell
   usage`; saving comes by itself at `saving_threshold`).
6. **The plan: every task in a DAG** — one task per piece of work, placed
   in the plan: edges for "after" (`--after`, `--before`, `task after`;
   staged work is tasks chained by edges), gates for what it waits on
   outside (`task gate new … --by <satisfier>`, the satisfier required;
   a date only when what is waited for is a date, never as polling), a
   deadline on each goal (`--deadline`), an estimate (`--estimate`) and a
   scope (`--scope`) on each task, a scope conflict resolved by an edge, a
   merge conflict fixed by an ordinary task between the two sides (`--after
A --before B`) owned by an agent; a gate DevHub cannot check answered at
   each review (`task gate pass`, `task gate wait --note`); a plan review
   every half hour, saying what changed; its status never set (it is the plan's),
   the same work
   resumed on the same agent (`agent resume %T --prompt …`; a new agent
   only for new work or when `agent resume` says it cannot), and `task done`
   with the result.
7. **What it decides itself, and what it asks** — two kinds of decision:
   - **Reversible: decided, not asked.** Which design or implementation,
     naming, the order of work, which agent does what, how tests or commits
     are split, an internal value. It decides on the person's past
     decisions (`decisions.md`, their past answers, their skill), the
     easier one to undo when nothing says; and
     shows the result in the task's review (below).
   - **Irreversible, destructive or outward: asked, and waited for.**
     Deleting data or branches, force-pushes and rewritten history, merges,
     releases, deploys or production changes that reach others, messages to
     people, spending money, permissions or visibility, anything not easily
     undone — and what only the person knows or may allow (a credential or
     secret only they have: `--secret`). What the person
     explicitly handed over beforehand (their skill, a past answer) it may
     do within that.
   - **Work with a deliverable ends in a review** — anything the person
     would look at: code, UI, docs, a release candidate, a report. Its
     task closes only through an escalation raised with `--review`,
     「この成果物で完了としてよいか」, answered 完了 or 直してほしい (the
     details in the answer). 完了: merge, then `task done`. 直してほしい: the
     fixes, then a new review — one question, one answer, each time. See
     "How the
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
   escalation for alternatives, an irreversible one alone); a "yes" on a moved premise is withdrawn by
   DevHub and asked again if needed; only a genuine policy contradiction
   goes to the person.
   Each is answerable alone, by someone who may not know the task, its
   history or its progress and is shown no past question: the decision
   with its background restated, the options and what each leads to, the
   recommendation, and no 「前回の件」 or 「上記タスクで」 pointing outside it — the sections of
   "Writing an escalation", full URLs with a line of what each is,
   screenshots by `--attach`,
   the title reviewed before raising (specific, understandable without
   context, the decision in words), and a short bad and good example.
   `## マスターに聞く理由` names what cannot be undone or whom it reaches, and
   `## やったこと` carries what was decided along the way.
9. **The plan review and requests** (see "The plan review" and
   "Requests"): every half hour while a task is open, the plan re-checked
   and restructured where something will not make it or the person's later
   words put other work first, ending in `計画: …` or `計画: 変更なし — …`; what needs action
   comes on its own lines, again until settled; saving is full with lower concurrency, and
   what off drops; the person's request is a task to retitle, place in the
   plan and take forward.
10. **Team setup, completion and lanes** (section 14): the leader picks
    each task's setup, cheapest first — one member and done for trivial
    work (small, low-risk, mechanical, docs, a clear one-file change, a
    known-cause bug); a reviewer member (`agent new --purpose
review_light|review_deep`) only when the work warrants it; research,
    design and implementation split only for large or uncertain work — and
    raises it only when the work proves harder. Members say in their reply
    when they are finished; the leader decides whether a reviewer is needed
    and tells the member to wait for or address it; the member raises its
    completion report (`escalation new --review`) when the deliverable is
    ready. Lane rules the leader follows and has members follow: no work
    while its Issue's workflow state is waiting (move it first, or record the wait as
    a gate), and cards moved to the right lane when work starts or ends.
    DevHub only pushes toward Done (the state nudges and the ladder); there
    is no review loop. Which purpose or profile a member gets is
    `worker_guide` (the person's words), else a short default.

How it is given: Claude (terminal and GUI) gets it appended to the system
prompt — `--append-system-prompt`, after the profile's own, which is kept
(Claude honours only the last one, so the two are joined) — on the
orchestrator agent's argv only (`withOrchestratorSkill`); a Codex GUI thread
gets it as a paragraph of `developerInstructions`
(`codexOrchestratorInstructions`). A Codex terminal orchestrator gets
neither (DevHub has no channel into it), nor does one DevHub did not start.
The team's make-progress must not repeat any of it: `/devhub-orchestrator`
leaves all of it to the charter.

### How the person sees what was decided

**Through a review that ends the task.** Work with a deliverable — code,
UI, docs, a release candidate, a report, anything the person would look
at — is not done until the person says so: its member raises a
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

## マスターに聞く理由 — 成果物のレビュー: whether it is done is the person's

## 推奨
```

`--review` is read by the command line only and is not stored (the
escalation is an ordinary one in `orchestrator-tasks.json`): its
`## マスターに聞く理由` may simply name the review (成果物のレビュー, review — not
refused as generic), its options are 完了 / 直してほしい when none are
given, and it is warned of — not refused — when it carries no evidence: no
`--attach`, no picture or code block in the body, no `## 実行結果`
(テスト結果, 出力, 動作確認, Evidence, Results) section.

**A task with no deliverable** (an investigation that ends in an answer, a
clean-up, work folded into another task) closes the same way: its member's
completion report says the result, and after the person's 完了 `task done
T --note "<結果>"` closes it (it leaves the store at once).

### Ephemeral tasks: a custom timer's own work

A custom timer (`[[orchestrator.timers]]`, `timer.elapsed`) often starts
routine checking that the person need not see. While that delivery is
being handled, and only then, its handler may make `task new --ephemeral`.
The handler is the timer's fork; when the delivery could not be forked
(forks off, a router that cannot be forked, a fork that failed and whose
delivery went to the main leader) it is the main leader, for the turn it
was sent the timer itself — from that send until it is seen working and
then idle. The ephemeral task is off the person's board and
the Sidebar's task marks, it escalates like any task (its member raises; only the deadline
escalation skips it), the escalation then showing on the person's list. The leader
closes it itself with `task done`, with no completion report, but not while
an escalation on it is open: the person's answer is waited for, or the
escalation withdrawn first, so none is left pointing at a deleted task.
Once closed it is pruned like any done task. Inside an ephemeral task,
`task new` still makes only normal tasks (drop `--ephemeral`).
`--ephemeral` anywhere else is refused, saying so.

**A task a handler makes is its own until its pass ends.** A fork (by its
delivery, `fork-N`) or the main leader (for its turn) that makes a task —
an ephemeral one included — handles it: the task is 確認中 under that
handler from the store change that makes it (one transaction: nothing
reads the task without its handler), so no `task.needs_handling`
(`not_blocked`) about the new, still ownerless task goes to another
handler while the maker is about to give it its owner (`agent new --task
T`, which queues the start, or `task bind`). Once the pass ends, the
board shows a task still without an owner as 放置. No separate
"create and assign" command is needed: the owner during the pass is the
handler that made it.

### A member's missing escalation

DevHub's reminder follows the task's execution order. See
[Task states](#task-states) for who receives it and what to report.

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

## マスターに聞く理由 — what about it cannot be undone, destroys or reaches others, or why it is the person's own

## 推奨 — the recommended option, and why

## 確認方法 — a URL to try, screenshots (--attach), PRs and Issues as full URLs, a diff summary

## 回答の後 — what the orchestrator will have the agents do (optional)
```

```sh
devhub --tell escalation new --task 12 \
    --title "決済リトライのタイムアウトを 30 秒→60 秒にする修正をマージしてよいか" \
    --body - --option "マージする" --option "見送る" \
    --link "https://github.com/acme/pay/pull/1234=タイムアウト延長の PR" \
    --attach out/retry.png --attach out/staging.png=staging での再試行
```

Add `--option` for each choice so the person can answer with one click; free
text is always allowed.
