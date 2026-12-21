# The window, its document, and what each part of it may say

DevHub is one window with **one document** in it (`index.html`,
`shell/window/ShellDocument.tsx`): the title bar, the Sidebar, the Agents
and their conversations, every terminal, the Orchestrator's board and the
task pages, the Workspaces' trees and their panes, the Editor (Monaco), the browsers'
pages, the notices, the tooltip, the questions, every popover, sheet and
divider. Settings, Task Manager and Token Manager are windows of their own,
an extension's frames are frames, and the phone's page is the phone's; none
of that changed.

It used to be eleven web contents laid into the window as views, each
page its own renderer. That was the shape VS Code's workbench forced on
DevHub (a view for the workbench, then views for everything that had to be
drawn over it), and it stayed after VS Code went: a popup could not be
drawn over another view, so popups lifted their page's view; a divider
between two views needed a grab layer of its own; the toasts, the tooltip
and the picker each needed a view that knew its own size; focus had to be
moved between web contents. The owner's ruling
(`docs/decisions/window.md`): render it plainly, in one document, move
the heavy work off its thread, and lose nothing to the browser.

## One document, laid out by CSS

`model/windowLayout.ts` is still the one function from the window's size
and the arrangement to each region's rectangle; the document runs it
(`shell/window/arrangement.tsx`) against its own size and the `LayoutState`
main pushes, and draws each region as an absolutely positioned element at
its rectangle (`ShellDocument.tsx`). A region not on screen is kept, laid
out where it was, and skipped (`content-visibility: hidden`, `inert`),
while its Workspace was shown recently; every other Workspace's are
discarded ([Pages of Workspaces not shown recently](#pages-of-workspaces-not-shown-recently)).
No region makes a stacking context but the Sidebar, so a popover, a menu,
a sheet, a toast and the tooltip sit in **one stacking order**, the z tiers
of `tokens.css` (`--z-*`); `window/stacking.test.ts` holds `document.css`
and every popup class to it. The order is in layers — the panes, then the
status bar, then the Sidebar, then the window's sheet, toasts and tooltip —
and a popup is in the layer of what opened it: a pane's menu is under the
status bar, the status bar's card under the Sidebar. Nothing lifts a popup;
its layer places it.

**A divider is its line, in the DOM.** Each seam — between two panes of
a tree (`PANE_SEAM`), the Orchestrator's board against its conversation —
takes one pixel of the layout, so what is either side is flush against the
line (project-items#178, #190). Its grab area is an element over the line
and a few pixels past it either side, over the neighbours, and a drag holds
the pointer (`setPointerCapture`), so it goes on over a browser's page or a
conversation without either seeing it.

**A browser's page is a `<webview>`** of this document, one per tab, in a
layer of its own (`#webviews`, `shell/pageHost/webviewLayer.ts`), placed by CSS
over the page slot of the pane that shows its tab. The rules a webview is held to — never
moved in the document, never `display: none` or transparent (a kept one
not drawn unless an Agent works on it), preferences
DevHub's or refused, keys to the chord router, everything done to its guest,
popups — are in one place (`main/browser/webviews.ts`) and in
[browser.md](browser.md), "A tab is a webview". The Agent's cursor and the
comment pins are plain DOM over the slot (`BrowserOverlay.tsx`), taking no
input.

## One bridge, typed from the contract

One preload (`preload/shell.ts`) builds one `ShellBridge`
(`ipc/contract.ts`): the members every part of the document shares, and
namespaces for what is per instance — `side(instance)`, `editor(instance)`,
the notices, the picker — each keyed by the instance id main gave the region
(`main/shell/regionInstances.ts`), never by which renderer asked.

Only main ends an instance, and only when it decides that the region goes:
its Workspace closed, its pages were discarded (`livePages.ts`), or the
document started over. Starting over means that a new document committed
in the main frame (`did-navigate`: a reload, or the renderer reloaded after
a crash). The document's own webviews and frames loading are not a restart
(statiolake/project-items#197). A request or message that names an instance
main ended arrives late but is not wrong (`RegionGone`): it is not served
and is logged. An id that main never made is a failure.

No page's message can take main down. A `send` has nobody to answer it, so
when its listener throws, the failure goes to the log and to the person as
a notice (`pageIpc.ts`, `reportMessageFailures`). It never becomes an
uncaught exception in main. A member
the contract does not name is not there; `preload/standIns.test.ts` holds
every test's stand-in bridge to spelling only real members.

The document runs sandboxed (`sandbox: true`), with a policy of its own
(`index.html`): its scripts and workers only (Monaco's, the conversation's),
frames only for extensions (`devhub-frame:`), the diagrams frame
(`devhub-app://diagrams`) and the navigations main's rule keeps
(`window/documentPolicy.test.ts`).

**And main answers DevHub's pages only.** Electron's `ipcMain` is global,
and any renderer with `ipcRenderer` reaches every handler on it by name — a
browser tab's zoom preload once had one (measured: code run in that preload's
world invoked a handler on `ipcMain` and was answered), and a tab's
preload world has it still (`preload/tabPage.ts`, which uses none). So no main-process
file registers on `ipcMain`: every handler goes through `pageIpc()`
(`main/pageIpc.ts`), one guard that answers only the main frame of a web
contents in the default session showing `devhub-app://shell/…`. A browser
tab, the diagrams frame, a frame inside a page are refused: an `invoke`
rejects, a `send` is dropped, a `sendSync` answers `null`.

**The document runs after the runtimes.** It is loaded once, by
`ShellWindow.openPage`, after `startRuntimes` registered what it will ask
for; nothing loads later (the old 1.5 s second wave of views is gone with
the views).

**An Agent pane that comes on screen disconnected reconnects once, on its
own.** Being shown is a request to use it, so `TerminalSurface` retries the
attach on the hidden-to-shown transition when the pane is disconnected — one
activation, one try.

## Nothing heavy on the document's thread

One document is one thread for every key the person types, so what is heavy
runs elsewhere ([process-model.md](process-model.md)):

- a conversation's Markdown (with KaTeX and DevHub's links) and Shiki's
  colouring run in a pool of two workers (`conversation/render/`), per
  settled block while an answer streams, and the result is drawn in a React
  transition;
- Mermaid lays a diagram out in a hidden frame at an origin of its own, so
  a process of its own (`conversation/mermaid.ts`);
- terminals parse in their own workers as before; Monaco's language work is
  in its workers.

Measured with the spike (three conversations streaming, a terminal and
Monaco typed into): the terminal's key→paint was p50/p90/max 117/149/168 ms
with the parse on the thread and 46/58/100 ms with it in workers; Monaco
30/43/49 ms (`docs/decisions/window.md`). The latency guard (`test/latency`)
holds that bound.

What was slow on the person's own machine is kept as it happens, always on
and never in the way (`model/perfRecord.ts`): the document records each
interaction slower than 40 ms from its input to the next paint (the
browser's Event Timing: waiting, handlers, rendering) and each long
animation frame split into script, style and layout, and the rest of
rendering (`shell/perfRecorder.ts`); main times every request it answers
and how late its event loop runs (`main/perfRecorder.ts`). Fixed rings, no
I/O per event. `devhub --tell perf` prints the slowest recent interactions
with that breakdown, the requests main answered and its lateness during
each.

## When the document's renderer goes

A crash of the document's renderer reloads the document; main keeps what is
main's — every Editor buffer, every conversation's transcript, every
terminal's tmux session — so the reloaded document attaches its terminals
again, folds the conversations from main's transcripts and opens the Editor
on its buffers (`ShellWindow.onDocumentRestarted`). The browsers' tabs are
made again on the pages they had (`WorkspaceBrowser.documentRestarted`).

## A close asks once, then acts

Closing a Workspace asks every question it has before it does anything, and
then asks nothing. What it would lose — busy Agents and running programs in its terminals (never a split or a tab at its prompt, nor a pane that is not a terminal) — is
one confirmation on the picker (`close-confirmation`); a dirty worktree is the
three-way sheet before it, because whether the folder survives decides whether
there is anything left to close. When the close removes a worktree, the
confirmation carries that disposition and the sheet says so in a "Worktree"
row. The Editor's unsaved buffers are kept through a close (`docs/editor.md`,
hot exit); a program in the terminal asks about its own.

Once the person has chosen to close, the close carries the answer out. Every
step has a deadline, and a step that fails reaches the person down the one
failure path below.

**A close lands on the next row of what held it, and on the previous one
when there is no next.** An Agent is held by its Workspace, so closing one
never leaves that Workspace: it lands on the Agent under it, on the Agent
above it when it was the Workspace's last, and on the Workspace's own row
when it was the only one — the row stays, and it is the one row above. The
last row on screen is only another last Agent, and Scratch's Agents are the
same. So are the Orchestrator row's: that row is its Workspace's row (the
orchestrator's folder, `docs/orchestrator.md`), so closing its last helper
lands on the row itself — the board, not the orchestrator agent drawn as a
pane. A Workspace is held by the Sidebar, so closing one lands on the next
row as drawn — the Orchestrator row's Workspace, the Workspaces the
orchestrator opened, Scratch, each Workspace followed by its Agents
(`sidebarOrder`), the same list `Cmd+Q N` and `]` walk — which is the next Workspace's row, because its
own Agents are removed first by the Agent rule; when it was drawn last, the
row above it. The rule is one method, `AppModel.repairSelection`, handed the
rows of what held the removed row and run by every removal: an Agent stopped
from its row, from `Cmd+Q X` or from the confirmation sheet, an Agent that
exited on its own, a Workspace closed any way it can be. A close that asks
moves nothing until it is answered; Cancel leaves the selection where it was.

Closing an Agent used to land on the next row of the whole Sidebar, which
after a Workspace's last Agent was the next Workspace: stopping an Agent took
you out of the folder you were working in.

The Workspace order is not the model's to work out: the Sidebar groups
worktrees under their repository, which is git's answer, and the model does
not know git (`AppSnapshot.workspaceOrder`). So the coordinator is handed the
drawn order (`DrawnOrder`), read by the projection's own function
(`drawnWorkspaceOrder` in `model/wire.ts`) with main's repository status —
the same order every page and chord reads. The model used to choose on its
own, from the order folders happened to be opened in, and a Workspace's
successor was its neighbour in opening order, which could be anywhere on
screen.

## What holds a Workspace open

The rule (the person: 「人側のサイドバーに表示されているなら残し、もうされてな
いなら閉じる」): once the last Agent in a Workspace has gone, it stays if it
is among the person's rows of the Sidebar, and is closed if it is not.
"Among the person's rows" is the Sidebar's own fact
(`sidebarWorkspaces(...).rows` in `ipc/appShell.ts`), read by the rule and
never restated: the person opened it (`pinned`: `Cmd+Q F`, `Cmd+Q I`,
`devhub --tell` from their side), or an Agent of theirs is in it
(`holdsOwnAgents`). So a Workspace stays open while one of these holds it,
and only these (`main/shell/unheldWorkspaces.ts`):

| what holds it                                | until                                                                           |
| -------------------------------------------- | ------------------------------------------------------------------------------- |
| it is Scratch, or the Orchestrator row's own | always                                                                          |
| it is among the person's rows                | the person closes it; its last Agent closing leaves its row where it is (above) |
| an Agent is in it                            | its last Agent has gone                                                         |

Being the orchestrator's (`managed`) does not hold it. A Workspace drawn
only under the Orchestrator row is closed like any other once its last
Agent has gone — one whose task is still open (a stopped member's, 再開可)
included: resuming that member opens its folder again
(`model/resumeObstacle.ts`). One whose work is done is the done sweep's
(`docs/orchestrator.md`, "Done is not a lane"), which closes it its own way,
its worktree removed; the done sweep never closes one among the person's
rows, it only leaves it to them. One closer for each Workspace: the very
last step (what becomes of the worktree) differs, the rule does not.

What decorates a Workspace does not hold it: its terminals, its Editor and
the buffers it keeps over a restart, its browser tabs (shown or kept), its
tree and the window's region instances for it, comments and pins.
They go with it.

A Workspace nothing holds is closed once it has stayed so for a minute (read
again then, so an Agent being started in it keeps it), as
`devhub --tell workspace close --worktree keep --terminals close` closes it
— its folder, a worktree included, kept: nobody asked for it to go. Unsaved
Editor buffers are not discarded: that close is refused, said on the notice
(`[workspace.unheld_close_failed]` with why), and not tried again while it
stays so. The rule is read off the projection at every change
(`projectionChanged`), not at one close path, so every way the last Agent
goes — the person, the orchestrator, a crash — and every way a Workspace
leaves the person's rows reaches it: the person closing one the orchestrator
holds too only unpins it, and once no Agent is left in it the same rule
closes it. The orchestrator's done sweep is read the same way.

## What was closed comes back: `Cmd+Q Shift+T`

`Cmd+Q Shift+T` (`reopen_closed`, "Reopen Closed Agent or Workspace" in the
command line) is the browser's Reopen Closed Tab: it brings back the most
recently closed Agent or Workspace, and pressed again it goes further back.
`Recently Closed…` (command line only, `open_recently_closed`) is the same list as
a picker, for the one that is not on top. The rules are in
`model/recentlyClosed.ts`; main keeps the stack (`AppController`, region
"recently closed").

- **The stack** is newest first and holds 20. It is written to `state.json`
  as `recently_closed` with the rest of the state, so it survives a restart;
  a file from before it loads as the empty stack, and an entry that does not
  read is left out rather than refusing the file. A Workspace closed again
  replaces its older entry; every closed Agent is an entry of its own. With
  nothing on it the chord is a no-op.
- **What is remembered.** Only a person's close: an Agent stopped from its
  row, `Cmd+Q X` or its sheet, and a Workspace closed any way it can be. Not
  an Agent whose CLI ended by itself, not the Agent a Continue in
  Terminal/GUI replaced (its session goes on in the new one; the coordinator
  marks that stop `replaced`), not a worktree its close deleted (there is no
  folder to come back to), and never Scratch. A Workspace entry is its place —
  the machine (this Mac or an ssh host) and the canonical folder — and the dev
  container its editor was attached to, with the Agents running in it. An
  Agent entry is its Workspace's place, its profile, its name and whether a
  person gave it (`Agent.named`), GUI or terminal, and the session id its CLI
  named (Claude's session, Codex's thread). The session is asked for while
  the CLI is still running — the GUI conversation knows it, a terminal
  Agent's is read from its processes — for at most 3 s; one that cannot be
  told is still closed, it is only not resumable.
- **Reopening an Agent is resuming it.** It is started again in its
  Workspace — opened again first if it was closed too — from the same
  profile and presentation, resuming its session through the same
  `create_agent` … `resume` path the agent picker's past sessions take, and
  renamed if a person had named it. An Agent with no session, of a CLI DevHub
  cannot resume, whose profile is no longer configured, or whose Claude
  session file is gone is **not** started afresh: a notice
  (`closed_not_reopened`) says why and the entry is dropped, so the next
  press goes further back.
- **Reopening a Workspace** opens its folder again on its machine, attaches
  its editor to its dev container again, and starts again every one of its
  Agents that can be resumed; the ones that cannot are named in the notice.
  If the folder is open already it is focused instead, and its Agents are put
  back on the stack to be brought back one press at a time. A folder that is
  gone is said, and the entry dropped.
- **A `devhub:agent` link to a closed Agent** reopens it the same way, and
  the reopened Agent's new id is kept beside the old one (`agent_aliases`)
  so the link still leads to it. See `docs/orchestrator.md` (Links).
- **A failure before anything was opened** — the machine did not answer —
  puts the entry back where it was, and the notice says another press tries
  again. Once something has been opened, a failure is said and the entry is
  gone.

## Failures go one way: `report` and `resolve`

Everything DevHub says to the person — a failure, a standing condition, a
link copied — is one entry in main's notice board
(`main/shell/noticeBoard.ts`), and there are two calls to learn:

    report({ key?, summary, detail?, actions? }) → id
    resolve(key)

- **A `key` is a fact, for as long as it holds.** A report under a key that is
  open raises no new toast: it updates the words and the buttons of the entry
  in place, so a sweep that fails on every pass is one toast while it fails
  (level-triggered). `resolve(key)` closes it; the next report under that key
  is a new toast — it recurred. `sweep:<machine>`, `settings_refused`,
  `state_not_saved`, `inject:<agent>`,
  `tailscale-sign-in-…:<machine>` and the rest are keys.
- **No `key` is an event**: always a new toast, closed once it leaves the
  screen or its action was pressed.
- **An action is a closure, held in main.** `{ label, run }`: pressing it on a
  toast or in the history runs it there. A 再試行 is only an action — the
  closure that asks the same thing again — so there are no retry tokens and
  nothing for a page to carry back. An action that fails is said in its turn;
  one whose retry fails again reports under the same key, still open, so
  nothing flickers. Every failure of an operation main can run again as it
  was carries one (the owner: 「再試行は失敗系に可能な限り出してください。」):
  the place that fails passes the closure that failed (`noticeOf`'s
  `retry`, `retryAction`; the orchestrator's `#failure`), so the button is
  never drawn on its own. An operation whose second run could do something
  else (a toggle, a message sent, an extension's or a task's command, an
  unknown effect) offers none, nor does a fact that holds (a condition under
  its key, resolved when it ends) or a refusal at startup the store already
  fell back from.

A page reports only what began on it, and once (`raiseFailure`): its root
handler's `error` and `unhandledrejection`, the intents it started, and what
it was given to say and could not say itself — a terminal's own failures
(a binding it does not draw, a popup it could not start: `ControlToPage`
`failure`, while tmux's own `%message` stays at the bottom of the terminal),
the Editor's failures (a read of a file that failed, a language server's or
an extension's error, a command that could not run). Main reports it as an
event. The Editor reports a fact that holds for every Editor (the person's
bindings it cannot use) under a key it names: `EditorPagePorts.report` /
`resolve`, which main namespaces (`editor:<key>`) and resolves when the
page is gone; a button on one is a closure kept in the page, which main
runs back by the notice's handle (`editorNoticeAction`). The states of a
buffer's file that hold (a conflict with the disk, a file deleted under it,
a read or a write that failed) are not DevHub's: they are the page notices
of the window showing the buffer (`docs/editor.md`, Feedback).
What the person typed and the Editor answers where it was typed (the
search field's count, the command line's note, a float at the cursor) is
not a notice at all (`docs/editor.md`, Feedback). **What arrived is drawn and never raised again; what
began here is raised and never drawn here.**

A failure about one Agent is the Agent's own state (`AgentWire.failure`),
the trouble of that Agent's page: its page notice, with its 再試行 and its
way out to a terminal, carried out in main (`model/agentFailureNotice.ts`,
`answerAgentFailure`); its Sidebar row marks it too. A message DevHub
queued for an Agent that it could not send is main's toast
(`inject:<agent>`, `main/shell/agentFailureNotices.ts`), while the corner of
the pane says what still waits.

What is wrong with one page — not with DevHub — is that page's **page
notice** (`shell/pageNotices/`, `docs/page-notices.md`): the page declares
its whole set by key (`usePageNotices`), and the document tells it to main
(`ShellBridge.tellPageNotices`), where each is a notice on the board like
any other, naming its page, with 「そのページを表示」 first
(`main/shell/pageNoticeRelay.ts`); nothing is drawn in the pane. A
conversation's API billing, its 5-hour limit's question and its resume
after a usage limit, a browser's Agent asking and its downloads, an
extension page that could not start or binds keys it cannot use, a
terminal's answer that a link will not open: page notices, never a band
of the page's own.

What is dragged onto a page — files from the OS, rows of the file tree —
is that page's to take, by the same shape: the page declares how under its
key (`usePageDrop`, `shell/pageDrops/`), the document's one router hands
it the drop under the pointer, and what could not be done is its page
notice ([page-drops.md](page-drops.md)).

The toasts are main's notice board (`main/shell/noticeBoard.ts`), sent whole
to the window's document whenever they change (`notices`, `ToastWire`) and
when it (re)starts listening. `toasts/ToastsApp.tsx` draws them at the
window's corner over every region (`--z-toast`) — over a browser's page too,
which is under the document's ground — and says back only what the person
did: a button pressed (`noticeAct`), a toast put away or its time up
(`noticeHide`), a toast seen (`noticeSeen`). It holds no model and no
snapshot, and its own `PageBoundary`, so nothing else in the document that
failed can take down the thing telling you something failed.

The Settings, Task Manager and Token Manager windows are their own windows,
and the toasts are in the shell window behind them: a report about the window
the person is looking at, drawn on a window they are not, is a report nobody
reads. So they do not raise what their root handler catches — a request of
theirs that was refused and that nothing answered in place, a listener that
threw. They draw it themselves, as their page notices
(`PageNoticesHere`): a stack of the window's own at its top right, the
toast's parts on the float's ground — and main sends nothing back to them. Only a crash of one of their pages (`PageBoundary`) is
raised, and it is drawn on the window's toasts like any other failure.

## The notices hide themselves into the notification history

A toast stays up for `general.notice_seconds` (default 8, Settings > General >
Notifications; `0` never hides one) and then hides itself
(`shell/toasts/autoHide.ts`); one that `stays` (a sign-in waiting on the
person) never does. The clock stops while the pointer is on the toast, while
the keyboard is in it, and while words in it are selected; when the person
moves away it runs on from where it stopped, with at least two seconds left.
Hiding is not resolving: a keyed entry stays open in the history with its
actions, so its 再試行 still works after the toast faded, and a report under
its key while it stands does not bring it back. Main's journal hears an event
leave with reason `timeout` or `person`, and a keyed entry close with
`resolved`.

## The notification history

What reached the screen as a toast is kept in the **notification history**
(the person: 「通知履歴は macOS に送る完了通知ではなく、右下に出るエラー履歴
にして」), so one that hid before it was read can be found again. The OS
notifications DevHub sends (an Agent finished or waits, an escalation,
`devhub notify`) are not in it: the system keeps those.

**One list, one keeper: main's board.** The last 100 entries, in memory for
this run, newest first (the oldest closed ones go first; one that still
stands is kept) — a keyed entry whose words moved while it stood is the same
entry. Each is open while what it reports holds and unread until the person
has seen it (the pointer or the keyboard on its toast, its ×, or opening the
history).

**What a row says** (`model/notificationHistory.ts`,
`shell/picker/NotificationHistory.tsx`): what the toast said (the row's
name); when, and its detail if it had one (under it); and, at the row's right
end while the entry is open, its first action's label. Nothing above the
rows: the title and the rows say what the list is. An empty history says
通知はありません。

**Choosing a row** presses that first action, in main, as the toast's button
would; an entry that has closed offers nothing, and choosing it only closes
the history.

It drops from the title bar's bell as a popover on the questions page
(`notification-history`): from the bell, and from `Cmd+Q M`
(`open_notification_history`, 通知履歴… on the command line) all the same — the
popover points at the bell however it was opened. Opening it marks every
entry seen, so the bell's count goes. The window's own page says where the bell is whenever it moves
(`reportBellArea`, a rectangle in window coordinates, or `null` while the bar
is not drawn), main keeps it and hands it over as the request's `anchor` (and
moves a standing popover with it: the count beside the bell goes and the bell
moves under the arrow), and the picker draws itself under it as a bubble: the
popover's radius and elevation, its arrow on the bell's middle, as wide as
fits between the window's leading edge and just past the bell. It is the
picker control all the same (the field, the arrows, Return, Escape), and the
layer under it is not dimmed (`isPopover` in `ipc/contract.ts`): it covers
the window clear, so a click anywhere outside the popover — the bell
included — closes it. A window made without the title bar has no bell, and
there the history is a sheet like every other list. The phone's page
(`docs/web-ui.md`) has no title bar and does not list the history.

It is named once (`NOTIFICATION_HISTORY` in `model/notificationHistory.ts`):
the command line's command, the bell's tooltip and the popover's title all read
it.

The bell is the one count outside the list: the snapshot carries how many
entries the person has not seen (`unreadNotifications`, added by main in
`projected` from the board), and the bell is lit as Keep awake is when on,
with the number beside it.

## The palette is a third audience

There are three kinds of thing main says, not two. A _projection_ describes the
model and goes to every page that draws from it. A _failure_ is an event and
goes to the one page that draws failures. A _palette_ is neither: it is how
everything in the window is painted, and it goes to every page DevHub draws
chrome on — which is all ten (every terminal pane among them, and the
Settings and Task Manager windows, which are told by their own windows'
`apply…Palette`).

That last one used to go out on the projection audience, which coincided with
"every page that draws chrome" until the `toasts` page arrived: it has `onTheme`
on its bridge, no model behind it, and had therefore never been recoloured at
runtime. Nobody noticed, because a stale palette is only visible after a theme
change. The tooltip would have been the second page with the same silent gap —
the Sidebar _is_ in the projection audience, so the tooltip it used to draw
recoloured correctly, and one on its own page would not have. `chromeAudience`
states the rule instead of it being a coincidence, and the test on it is that
every page with `onTheme` is in it.

The palette is DevHub's own answer. `[appearance] theme`
selects a colour theme — one name, or `light:<name>,dark:<name>` as Ghostty
spells it — among DevHub's built-in themes and the file's own
`[themes.<name>]` tables, and the appearance the process is in
(`appearance.mode`, the OS under `auto`) picks the half
(`main/shell/shellTheme.ts`). A theme is a terminal palette: sixteen ANSI
colours, the background and foreground, the cursor, the selection. The
shell's anchors, its accent, the terminals' colours and the Editor's are all
derived from it (`model/themes/theme.ts`); see
[themes.md](themes.md) for the themes, the settings and the derivation. A
name no theme has is said once (`color_theme_unavailable`) and DevHub's own
theme for that half is worn instead.

### Theme: Preview…

The command line's **Theme: Preview…** (`preview_color_theme`, command line
only) and Settings' Preview Themes… open a picker of every theme that can be
worn (`themePreview.ts`), the one worn now first. The row under the cursor is
worn at once — `ShellTheme.wearTemporarily(name, "preview")`, which is the
same change as any other: the window and its pages, the terminals, the
Editor, and the programs in the terminals through the
publication below. Return keeps it
for the session; Escape puts back what was worn before the picker opened.
Nothing is written: the settings still name what they named, and the next
time they are applied — a save, Reload in Settings (even when the file did not
change), a restart — `ShellTheme.configure` drops the temporary theme. While
one is worn, the published theme says `temporary: true`.

### Terminal programs

DevHub tells the programs in its own terminals — every PTY of its PTY
server, the Workspaces' panes and the Agents' — which theme it wears, so that an
fzf, a prompt or a Neovim can follow it. The value is `model/publishedTheme.ts`'s and its delivery
`main/shell/themePublication.ts`'s; it is the theme worn now (a temporary one
included) with the palette DevHub's own terminals are given under it.

**Environment**, for every new pane. Stated in each DevHub tmux server's
_global_ environment: a new server is started with it (so Scratch's very first
pane has it), a server an earlier DevHub left running is told on bring-up, and
every running server is told again with `set-environment -g` when the theme
changes. Panes already running keep the environment they started with.

| Variable                  | Value                                                                                      |
| ------------------------- | ------------------------------------------------------------------------------------------ |
| `DEVHUB_THEME`            | the theme's name, as `[appearance] theme` says it (`Nord`, `DevHub Dark`)                  |
| `DEVHUB_THEME_KIND`       | `dark` or `light`, by the theme's background                                               |
| `DEVHUB_THEME_BACKGROUND` | `dark` or `light`: what a program that knows only two should take                          |
| `DEVHUB_THEME_COLORS`     | `bg=#rrggbb fg=… cursor=… cursor_text=… selection=… [selection_fg=…] color0=… … color15=…` |
| `DEVHUB_FZF_COLORS`       | a ready `fzf --color=` value: `fg:…,bg:…,hl:…,fg+:…,bg+:…,…`                               |
| `DEVHUB_THEME_FILE`       | the file below (on this Mac only; a host's panes get the rest)                             |

**The file**, for programs already running: `$XDG_STATE_HOME/devhub/theme.json`
(`~/.local/state/devhub/theme.json` when `XDG_STATE_HOME` is unset;
`devhub-<profile>/` for another profile). Written before the first terminal
starts — synchronously, so a Neovim colouring its first frame from it never
finds it missing — and again a moment after every change (one write per pause
while the preview moves), always whole: written beside and renamed into place,
so a watcher (`fs_event`, `inotify`, kqueue) sees only complete files. Its
object, `version: 2` (version 1 also carried a `neovim` field, the
colorscheme DevHub put on the Neovim it hosted; it went with that Neovim, so
a reader that wants it should check `version`):

```json
{
  "version": 2,
  "name": "Nord",
  "kind": "dark",
  "background": "dark",
  "temporary": false,
  "colors": {
    "background": "#2e3440",
    "foreground": "#d8dee9",
    "cursor": "…",
    "cursorText": "…",
    "selectionBackground": "…",
    "selectionForeground": "…",
    "ansi": ["#3b4252", "… sixteen …"]
  },
  "fzf": "fg:#d8dee9,bg:#2e3440,…"
}
```

Every colour is `#rrggbb`.

A Neovim in a terminal follows the theme from these alone: the variables,
or the file watched ([themes.md](themes.md), "Programs in the terminal
follow the theme").

Three scopes survive underneath this, and they are about _subject_ rather than
about routing: an Agent's own failure is drawn over that Agent's pane, a
Workspace's over its surface, and the failure that stopped a page from starting
fills that page, because there is nothing behind it to draw instead.

## The keyboard

`keyboardChild(layoutInput())` (`model/windowLayout.ts`) is the only answer
to "which region do the keys go to", and main holds it. Focus is a function
of the same state the arrangement is a function of — all of it, not only the
arrangement: whenever that answer changes (`ShellWindow.placeKeyboardIfMoved`:
a region arriving, a modal standing, the window resized) main tells the
document the region (`CHANNELS.placeKeyboard`), so an editor that was chosen
before it existed (a folder just opened, one on another machine) gets the
keys when it arrives rather than leaving them wherever they went while there
was nothing else.

The document puts its focus there (`shell/window/keyboard.ts`). Where in the
region: the element the person last had there, while it is still there and
drawn — what Chromium did for each page when every region was a page of its
own — else the region's home, the first drawn element marked
`data-focus-home` (a terminal's input, the Agent's composer), else the region
itself. A browser tab's page is a `<webview>`, focused like any element, and
its keys then go to its guest. A region that was placed while it was hidden
(a hidden element takes no focus) takes the keys when it comes on screen
(`regionShown`), and nothing takes the focus by itself from another region
(`mayTakeFocus`): a terminal mounting, or a field appearing, may take it only
inside the region it already is in, or in the region main placed. An Editor
is one more such taker (`EditorController.mayTakeKeys`): its own steps — a
window made current, a write or a read landing, a file changed on disk —
move the focus among its own windows, its chrome and its command line, and
never out of another pane. Its current window is not where the keys are
(it stays on its window while a terminal beside it has them); the tree's
focused pane is. Before, a `:w` landing just after a click into a terminal
beside the Editor could put the focus back in the Editor, and the tree followed
it there as if the person had pressed the Editor.

Every move of the focus from one region to another is told back to main
(`CHANNELS.contentFocused`), which is where the keys' surface comes from
(`main/shell/keySurface.ts`). A move the document made because main placed
it is marked `placed`, and is not read as the person's choice.

`ShellWindow.placeKeyboardIn` is the only `webContents.focus()` call in
DevHub. It declines while any other window is in front — another app, the
Settings window, an undocked Web Inspector — because seven callers reach it
that are not a person asking DevHub to come forward. The one place DevHub
comes to the front is `raise`, called only from paths that carry a person's
intent.

**The Sidebar holds the keys only when it was asked for.** Whether the
keyboard is in the Sidebar is one fact of the model (`keyboardInSidebar`,
set by `focus_sidebar` alone and cleared by `focusSurface`), and the window
keeps the keys where that fact and the selection say — level, not on an
edge one handler has to remember to send. A press in the Sidebar focuses
what it lands on, as a press in any document does; so every click in the
Sidebar used to move the keyboard into it, and a click beside a row, on a
heading, a disclosure or the empty column left the keys in a column nobody
was walking, and what was typed next went nowhere
(statiolake/project-items#160). So once a press in the Sidebar is released,
the document puts the keys back where main placed them (`choseInSidebar`):
on the surface, or in the Sidebar while it was asked for. A field of the
Sidebar's own (a rename, the filter) keeps them. In short:

| In the Sidebar                                      | Where the keys are after it                          |
| --------------------------------------------------- | ---------------------------------------------------- |
| a click on a row (expanded or the rail)             | the place it selected: its editor, terminal or Agent |
| a click anywhere else in it (not asked for)         | the surface on screen, unchanged                     |
| `focus_sidebar`, then ↑/↓/Home/End, Return on a row | the Sidebar, on the row (the walk goes on)           |
| a click while it was asked for, not on a row        | the Sidebar                                          |
| Escape in it                                        | the surface                                          |

**The tree's own region holds the keys only until the subject's is
there.** The tree's region — its strip — is where main puts the keys while
the region of the place with them is not in the window yet: a Workspace's
Editor being made for the file `devhub FILE` opens (`keyboardChild` gives
the place's keys to the Editor only once `editors` holds it). A focus
there that main placed is `placed` and is not the person's choice; a click
into it while the keys are anywhere else is. When the Editor arrives the
keys move to it, so what is typed next never goes to the strip's tab
buttons (statiolake/project-items#184): `devhub FILE` from a terminal pane
that had the keys lands them in the Editor once its page is there, whether
or not the page existed before.

Selecting a row in the Sidebar is the one thing that means two different things,
and which it means is on the event. **A pointer selection hands the keyboard
over**: somebody clicked a row — expanded or on the rail — and what they want
next is the thing they clicked, so the Sidebar asks for the surface and
`keyboardChild` answers with the editor or with the Agent's terminal. **A
keyboard selection stays**: somebody is standing in the Sidebar after
`focus_sidebar` (the command line; it was `Cmd+Q S`, which is unbound now),
and Return there
chooses a row without leaving the list, because the
next ↓ has to still be a ↓. It is read off the activation — a click raised by a
pointer carries a `detail` of at least one, and a focused button activated from
the keyboard carries zero — rather than kept as a flag one handler sets and
another clears. Both go through `focusSurface`, the same door Escape uses, and
the ask is sent after the selection has been applied, because which child the
keys belong to is a function of the selection.

**A move made from the keyboard lands the keyboard in what it chose.** Every
chord that goes somewhere — a digit, `N`/`P`, `n`/`p`, `]`/`[`, `}`/`{`, `e`,
`z`, `o`, `Cmd+J`, `Shift+J`, `Shift+O` — goes through one door, `AppController.arrive`: the
move is made, and the keyboard is placed on the new selection, out of the
Sidebar too if that is where the chord was typed. A chord typed in the Sidebar
is not the Sidebar's own Return, and the Sidebar keeping the keys after one
used to leave them on a row that was no longer selected while the screen had
moved on. The arrival is placed even when the move changed nothing (`Cmd+Q 0`
from the Sidebar with Scratch already selected is still somebody asking to be
in Scratch). An answer to a question is the same kind of move: a row chosen in
Go to, and every way of opening a folder (`openFolder`), land in what was
chosen rather than back in the Sidebar the question was asked from.

A close typed from the keyboard (`X`, `Shift+W`) is a move too, and it lands
where the close repairs the selection to. The keyboard leaves the Sidebar
when the chord is typed rather than when the close lands, because a close is
not over in one call: one that asks is answered on the sheet, which already
put the keys on the surface, and one that does not ask used to leave them on
a row that had gone, so the same close ended in two places depending on
whether it had asked.

Opening a folder is choosing it, new or not — the model's `open_folder`
selects the Workspace it adds exactly as it selects one that was already open.
It did not use to: a new folder was added and left unselected, and what put
somebody in it was the editor reporting its own folder back as a second
`open_folder`.

Where a DevHub change lost the focus, the change puts it back itself. Notices
never take the keys (`ToastsView.place`); the notification history is a
popover on the questions page, which hands them back as every question does.

**`]` and `[` step from the tab you are on.** Every tab stands on its own row
of the tab order — the list `N`/`P` walk and a Workspace's close lands by,
built by one function (`tabOrder` in `ipc/appShell.ts`, found in by
`tabPosition`) — and
`]` (`[`) walks forward (back) from there to the first Agent, wrapping. From
an Agent that is the next Agent; from an editor, Scratch or a Workspace with
no Agents it is the first Agent under that row, so alpha's editor `]` is
alpha's first Agent and `[` the last Agent above alpha. An editor used to
step from its `Cmd+J` partner (`pairedAgentId`) instead, which skipped the
Workspace's own first Agents whenever the partner was further down; before
that it stepped from nowhere, which is Scratch's first Agent.

## Chords are answered in main

A chord is a binding of the one key table (`keybindings.md`) whose keys
are a sequence: `Cmd+Q` is no prefix setting but the first key of the
`<D-q>…` bindings, and changing or removing one is changing a binding.

`keyboard.ts` installs `before-input-event` on every WebContents DevHub owns,
through `app.on("web-contents-created")`. That is the only place a chord can
work: it sits in front of every surface, and a completed chord is
`preventDefault`ed there so its keys never reach the surface underneath.

So after the prefix the keyboard has to be in a WebContents. It always is:
the window's one document holds it, or a browser tab's guest does, and the
guest's `before-input-event` feeds the same router (`main/browser/webviews.ts`
rule (d)). A move of the keyboard while a chord is armed is a move of the
document's own focus, or between the document and a guest, and neither
takes the chord's keys anywhere the router does not see. A key in no
WebContents goes to the menu bar; there is no second road for chords through
menu accelerators.

It is not in front of an input method. On macOS Chromium hands a key to the
input method first (`interpretKeyEvents:`), and a key the input method takes
comes back as a process key that is never raised as `before-input-event` — with
Japanese input on, the second stroke of a chord would become preedit and DevHub
would never see it. The prefix is Command-modified, which input methods leave
alone, so it always arrives; what DevHub does with that moment is take the
input method out of the way. While a chord is armed the input source is an
ASCII-capable one, and when the chord is over — run, cancelled, timed out, the
table changed, or DevHub left for another application — the source that was
there before is selected again, unless the person has switched to another one
in the meantime (`chordInputSource.ts`).

The switch is done by `devhub-input-source`, a small C program on Carbon's Text
Input Sources API (`main/native/inputSource.c`), compiled by the desktop build
into `out/native` and shipped there inside the bundle. It is started once and
kept, and each switch is a line on its stdin. It needs no accessibility
permission. If it cannot be started or stops, that is said once as
`input_source_unavailable`, and chords go on working for anyone whose input
source is already ASCII-capable.

The switch is not instant: `TISSelectInputSource` took 2–27 ms, median about
15 ms, measured on an Apple Silicon Mac (the pipe to the helper adds hundredths
of a millisecond). A second key pressed within that window after the prefix
still goes to the input method, and the chord then stays armed until the next key. That is accepted
— the gap between releasing Cmd+Q and the next key is several times longer —
and there is no guessing the key back from its physical position. Nor is a key
that arrives with no character (`Process`, `Dead`) read from its position: it
completes nothing and cancels the chord.

Because the handler is per WebContents and installed for all of them, arming a
chord in the document and completing it in a browser's page is one chord.
`focus_agent_pane` and `focus_sidebar` are plain placements of the keyboard
in main, and `dismiss_alert` is delivered to the document, which answers with
nothing when it has nothing to put away.

## The Workspace's pages: panes of its tree

A Workspace's pages are **panes of its one layout tree**
([decisions/layout.md](decisions/layout.md)): its terminals, its Agents,
each of its browser's tabs ([browser.md](browser.md)), its Editor, its
file tree, its group chat and extensions' pages (レビュー is the Review
extension's, [review.md](review.md)). There is one strip of tabs — the
tree's — and one set of pane commands; there is no second area beside an
Agent, and no fixed area for the file tree. Selecting the Workspace shows
its tree; nothing needs an Agent to show a page.

**A new page is made one way**: the new-page picker (`pane split --choose`,
`pane tab new --choose`; `<D-q>v`, `<D-q>s`, `<D-q>c`), a row for each
thing a kind can make (`PageKindPort.variants`: a terminal, an Agent of
each profile, an Editor window, the file tree — ファイルツリー, a window on
the Editor's `files` buffer — a browser tab, …) and then the Workspace's
pages a pane may show again. What is made lands where the picker was asked
for, and is placed, moved, closed and kept across a restart as any pane is.

**Each subject is a region of its own, at its live place.** The tree's
own region (`tree`, `shell/pane/PaneApp.tsx`) draws only the tree's UI —
its strip, its seams, a dimmed place's placeholder, the mark on the place
with the keys — and paints nothing under its places. Every subject is a
`page` region (`PageApp.tsx`) laid at the rectangle of its place
(`treePlaces`, `windowRegions`); a subject shown at several places is drawn
at its one live place, and every other is a placeholder that takes the
rendering back when pressed. The Workspace's Editor is its own `editor`
region, laid at its place the same way. A browser pane's region is the
pane's, not a tab's (`regionPage`): it draws the pane's tab strip and
toolbar, which stay as the pane shows another tab, and leaves its page slot
transparent: the tab's `<webview>`, in the layer under every region, is
placed over that slot (`webviewLayer.ts`), and
the tree's region and the browser pane's region take no pointer there
(`window/document.css`), so a press on the page reaches the page.

**Where a page goes** is the tree's one rule (`TreeLayout.show`): where it
is shown already, its rendering taken if that place was dimmed; else a new
place right of the pane with the keys, or a new tab when nothing is laid
out. It never goes in place of a pane's page: a page mounted in a pane is
never replaced (only a browser view shows another of its own web tabs;
[decisions/layout.md](decisions/layout.md), "A pane's page is never
replaced"). Every way of showing one asks it (`AppController.showWorkspacePage`:
a file opened by `devhub <file>` or `--wait`, a link, an extension's
`editor.open` with `reveal` or `pages.show`, `show_terminal`,
`show_browser`, `show_editor` and `show_page:<owner/repo>`). The
Orchestrator row's Workspace is shown the same way, in its ordinary tabs
beside its locked one.

**A seam is a line, in the DOM** (`PaneSeam.tsx`): one pixel at the place
the layout leaves it, its grab reaching past it either side. Dragging it
previews (`previewLayout({ dividing })`) and commits `pane divide`; while
it is dragged the browsers' pages take no pointer (`dragShield.ts`), so a
page it passes over never hears the drag.

**The keyboard.** `LayoutState.keyboard` is the Sidebar, the focused
page or the picker (`KeyboardHalf`); `keyboardChild` gives the keys to
the region of the place with them, and to the tree's own region while that
subject's region is not in the window yet (the Editor made on demand).
Moving between panes is `pane go` by direction; in the tree, `Cmd+Q X`
closes the focused pane, `Cmd+Q ,` renames the tab and `Cmd+Q N`/`P` walk
the tabs, while the keys are not in the Sidebar.

**For an Agent** (`devhub --tell pane …`, `devhub --tell term …`): the
asker's Workspace's terminal (another with `--workspace`), through the same
`pane` and `term` commands the `:` line and key bindings run
(`model/paneCommands.ts`; the decisions in
[decisions/layout.md](decisions/layout.md)). `pane show terminal
[--focus]` brings the Workspace's terminal to its pane, and `pane close`
closes a pane, ending what it owns. `pane list` gives every pane of
every tab with its id (`r…`), where it is in its tab (`top-left`,
`bottom-right`, … — so "the bottom-right pane" is a lookup, and a selector
itself), what runs in it and whose it is. `term run -- CMD` runs a command
in a tab of the Agent's own and answers its output and exit status; `term
type|keys|paste|capture|wait|signal` act on one pane. Nothing in an answer
names the backend: no socket, session or backend pane id. In a pane the
person opened, what would run or stop something asks the person first, in
a question the CLI also answers (`pane asks`, `pane answer`); running
something (`term run`, a new pane's command, Return) asks in an Agent's own
pane too, unless the person let it have that pane. The browser's
verbs are in [browser.md](browser.md). The bundled `/devhub-terminal` skill
says when and how.

## Pages of Workspaces not shown recently

Every open Workspace's tree used to be in the document, its pages with it
(each terminal, Agent, browser pane and group chat at its pane), and its
page host and Editor once it had been shown: the DOM, the pty host's views
and the document's idle work grew with every Workspace open and visited
(project-items#40 item 6, #275). Now there is **one rule for every
per-Workspace page** (`main/shell/livePages.ts`): the pages live for the
Workspace on screen and the others shown most recently, `LIVE_WORKSPACES`
(4) in all; every other Workspace's are discarded, and made again when it
is shown.

- **What is discarded**: its tree's regions (`TreeEntry.discarded`:
  `windowRegions` lays neither the tree's own UI nor its pages), its page
  host's instance (`RegionInstances`) and its Editor page. A terminal's
  region going detaches its view, so the pty host's `PtyView` (its engine
  and history copy) goes too.
- **What is kept, and where**: what the pages draw was never theirs. A
  terminal's screen and history are the pty host's, which gives a view made
  again its snapshot; a conversation, its transcript and its draft are
  main's (the composer sends its draft as it goes); the browser's tabs are
  main's views (`tabViews.ts`), and the page host asks for its chrome as it
  mounts; the group chat is main's and draws nothing while hidden; the
  board keeps its scroll per entry (`orchestratorHistory.ts`). The Editor
  page sends everything before it goes (`EditorHost.retire`): its session,
  its modified buffers, each window's view and the file tree — its folders
  open, its cursor and its scroll (`FileTree.kept`,
  `EditorStartWire.fileTree`) — and a page that cannot (a command running,
  no answer) keeps its whole Workspace live, its windows being panes of
  that tree ([editor.md](editor.md), "Pages kept").
- **What only the document held** is how a page was looked at: where a
  conversation was scrolled to (by entry, as a parked one is) and where a
  terminal was scrolled back into its history (by its first row among the
  engine's, `VtFrame.top` and `back`). It is kept in the document, which
  outlives every region in it, under the page's name, written as the region
  goes and taken back as it is made again (`shell/window/keptViews.ts`); a
  view at its default (following the end, at the bottom) is not kept. A
  document started over has only main's facts, as before.
- **An extension's page is not discarded** with its Workspace
  (`DISCARD_KEEPS`): its frames hold what only the extension knows, and the
  extension API has no way to save and restore it (`Storage` is the
  extension's, not a page's view). Its region and its Workspace's page host
  stay while its pane does; everything else of the Workspace goes. A
  contract for it (a page saying its state as it goes and given it back as
  it opens) would be the extension API's next step if these pages are
  found to cost.
- **Coming back** to a discarded Workspace lays its tree in the same frame
  the document foresees the move in (`#foresee`: a tree on screen is laid
  whatever `discarded` says); its terminals attach again, its Editor is made
  again as `:restart` makes it. The Editor that went stopped hearing the
  tree and its slots as its region went (`mountEditor`'s stop), so the
  slots laid again are the new one's alone.

Measured with `test/perf/navigation.mjs --busy` (Xvfb, 4 CPUs, the window
at rest on alpha after every Workspace was shown once):

| Workspaces besides alpha | DOM nodes before | after | idle thread before | after |
| ------------------------ | ---------------- | ----- | ------------------ | ----- |
| 0                        | 1693             | 1693  | 2.9%               | 3.0%  |
| 8                        | 2595             | 2222  | 2.7%               | 2.6%  |
| 24                       | 4393             | 3374  | 3.6%               | 3.2%  |

With 8 more, the hidden trees went from 12 regions (417 elements) to 3 (127)
and the hidden pages from 16 (433) to 5 (136); what still grows with the
Workspaces is their Sidebar rows (510 of the 1540 elements at 24). The idle
thread is noise-level either way: hidden regions were already skipped by
`content-visibility`, so the gain is in the document's size (nodes, heap,
what a style recalculation walks), not in idle CPU. Switching to a
Workspace shown recently is unchanged (its tree is still there); to one
whose pages were discarded took 67 ms to settle (its first frame 17 ms,
the page's own 87 ms), its regions made again. The compositing cost
of the hidden regions on macOS's GPU is not measured here.

## Every command, by name: `Cmd+Q :`

`Cmd+Q :` opens the command line (`open_command_line`), described with its
grammar in [keybindings.md](keybindings.md) "The command line". It names the
command registry (`model/commands.ts`): every command there has an id, a
label, a category (`Navigate`, `View`, `Workspace`, `Agent`, `DevHub`) and
what it `needs`, and the line's completion shows each by its id with
`Category: Label` and the keys actually in effect, so a rebound key reads as
the person's own. A command may be command line only — no default key — when
it already has a gesture elsewhere or is rare:
`focus_sidebar`, `open_log`, `open_files_privacy_settings`, `open_full_disk_access_settings` (macOS's privacy panes, [mac-privacy.md](mac-privacy.md)), `open_recently_closed`, `attach_container`, `detach_container`, `open_container_terminal`, `preview_color_theme`,
`open_task_manager`, `open_token_manager`, `import_from_browser` (**Import
Cookies and Passwords from Chrome or Edge…**, `docs/browser.md`),
`save_clipboard_as_secret` and `migrate_secrets` (`docs/secrets.md`) and `install_cli` (**DevHub: Install 'devhub' command in
PATH**, the launcher from `main/cli/install.ts`, whichever editor the Workspace
has) are today (`LINE_ONLY_COMMANDS`).
`navigate_back` and `navigate_forward` are `Cmd+Q ,` / `Cmd+Q .` (the keys
under `<` and `>`) and nothing else: Back is DevHub's, not the page's, so it
takes no key without the prefix (`docs/keybindings.md`, "Only the prefix");
`Cmd+Q Cmd+[` / `Cmd+Q Cmd+]` are the Agent cycle.

The stroke is the character `:`, not a physical key, so it is Shift+; on a US
layout and the unshifted key beside L on a JIS one (`model/vimKeys.ts`).

Main builds the entries (`model/commandLineEntries.ts`) whenever a line
opens: `forward_prefix` and the line itself are left out, and a command is
named only if `resolveChord` would give it something to do against the
current snapshot — an Agent's commands are not offered with a workspace
selected, Back is not offered with nowhere to go back to. Main keeps the
lines typed (`editor/page/commandHistory.ts`), and they are the lines above
the one typed.

`<D-q>:` is not a sheet: main tells the document to open the one command
line in what has the keys (`editor/page/lineLayer.ts`; in an Editor as its
`:` opens it), drawn where every line is (`docs/keybindings.md` "Where it
is typed"). A line naming DevHub's command comes to main
(`CommandLineBridge.runCommandLine`), which reads it with the interpreter
(`readLine`) and runs the command through `runCommand` in `keyboard.ts` —
the same path a completed chord takes — so the line and the keys cannot
disagree about what a command does.

## The terminal zoom keys

`Cmd+-`, `Cmd+Shift+-` and `Cmd+Shift+0` (and `Cmd+0`, below) zoom the Agent
panes: one step smaller, one step larger, and back to the size the settings
name. They are bindings of the one table (`keybindings.md`) like any other:
`terminal_zoom_out`, `terminal_zoom_in` and `terminal_zoom_reset`, bound in
the regions that draw the Agent panes (`agents`, `conversations`,
`terminal`) and nowhere else, so they take nothing from any other surface.

A modal is not an exception to that, it is an instance of it — a question
that is up holds the keyboard, so the keystroke arrives from the picker's
region and matches nothing. Main asks its own picker once more before
acting, because whether a question is up is main's fact and not one to
infer from a URL, and a key it declines is left alone rather than swallowed.

**Matched by the character**, as every binding is. Shift and the key
printed `-` is `_` on a US keyboard and `=` on a JIS one, so "larger" is
bound on `<D-_>`, `<D-=>` and `<D-+>`, and "back" on `<D-0>` and `<D-)>`:
the key the person is looking at, on either layout.

Plain `Cmd+0` is a reset too. It was left unbound because an unbound chord
over a terminal is one the terminal gets — but a tmux pane sends nothing for
a chord with Command in it (`controlKeys.ts`) and neither does a composer, so
it takes nothing from them.

**The zoom is a scale, and it lives in main.** It is a percentage on a
ladder — 67, 75, 80, 90, 100, 110, 125, 150, 175, 200 — kept in DevHub's own
state file (`terminal.zoom_percent`, schema version 13; version 9's
`zoom_offset` in pixels is moved to the nearest step) because `settings.toml`
is the person's file and DevHub does not write it. Editing the setting
therefore moves the zoomed size with it, and reset is `100` — there is no copy
of the base anywhere to go stale. The ends of the ladder are the clamp: at the
default 13 px it reaches 8.7 to 26 px, the 9–24 px the offset allowed and a
little more each way. `model/terminalZoom.ts` holds the ladder.

**Applied as each page's own zoom.** The pages that draw the Agent panes —
every terminal page (an Agent's terminal and each Workspace's terminal) and
the conversations — are zoomed as pages: their bridge asks main for the
factor as it starts (`getPageZoom`) and follows it (`pageZoomChanged`) with
`webFrame.setZoomFactor`. Not main's `webContents.setZoomFactor`: that is
Chromium's zoom per origin, every DevHub page is one origin, and measured, it
zoomed the Sidebar along with the pane. A page zoom is uniform scaling for
free — the font stays its CSS size and every length is the unzoomed one, laid
out on `zoom` times the device pixels — where growing the font alone (what the
zoom used to do) grew the text inside rows, paddings, badges and frames that
kept their pixel sizes, which is what made a zoomed grid look cramped. The
canvases follow because they already drew at
`devicePixelRatio`, which is the screen's times the zoom; the terminal grids
measure their cell again when it moves, as on a move to a denser screen, and
refit, so tmux is told the cells the region now holds. The region keeps its place in the window
(the zoom is on an inner element, `.region-zoomed`, so the region's own box is not scaled); what crosses between the page
and main in its own coordinates is scaled at the boundary (a context menu's
point, the size a settle waits for). The Agents page, the Sidebar and every
other page stay at 100 %. A badge says the new percentage for a moment
(`shell/zoomIndicator.ts`). The appearance projection carries the factor as
`terminalZoom` beside the unzoomed `terminalFontSize`.

## The window's title

The window's name says what is being worked on, for anyone — or any time
tracker — reading window titles: the element, the Workspace, then DevHub
(`ipc/windowTitles.ts` is the rule, `main/shell/shellTitle.ts` collects its
facts). The Workspace part carries the Issue its branch names, the one the
Sidebar's row shows, right after the Workspace's name:

| The Workspace is on                         | Title                                           |
| ------------------------------------------- | ----------------------------------------------- |
| a branch whose Issue is known               | `reconciler.ts — widget #123 — DevHub`          |
| an Issue that lives in another repository   | `reconciler.ts — widget acme/plan#123 — DevHub` |
| a pull request's branch that names no Issue | `reconciler.ts — widget PR #130 — DevHub`       |
| neither                                     | `reconciler.ts — widget — DevHub`               |
| (an Agent selected)                         | `Reading the reconciler — widget #123 — DevHub` |
| (nothing open in the Editor)                | `widget #123 — DevHub`                          |

- **`#N` is always an Issue, `PR #N` always a pull request.** GitHub numbers
  both in one sequence and writes both `#N`, so the pull request carries the
  `PR ` prefix to stay unambiguous. A branch with both shows the Issue.
- **`owner/repo#N`** only when the Issue (or pull request) is not in the
  Workspace's own repository (`origin`): an upstream's Issue in a fork, or one
  whose URL names another repository — the case the row's tooltip says as
  _Issue in `owner/name`_. Otherwise the number is bare.
- **No Issue known, no number:** a branch that names none, an Issue still
  being read (_Reading #N_) or unavailable, and a Workspace that is not a
  GitHub repository are titled exactly as before.
- It is read off the same projection as the row
  (`WorkspaceRepositoryWire`), and the title is recomposed whenever that
  projection is published, so switching branches renames the window as soon
  as the row changes. The Orchestrator screen names the Workspace of the
  task at work first in the plan the same way, whatever its pane shows
  ([orchestrator.md](orchestrator.md)).

## Back and Forward

The window keeps a browser's history of the places it has shown, and the title
bar draws Back and Forward beside the Sidebar button. What the person asked
for: links and escalations should be in it, and going back from an escalation
should feel as it does in a browser.

**An entry is a place**: the selection (`AppModel.selection`) — a Workspace,
an Agent, or the two side by side, with the presentation it was shown in —
and, on the Orchestrator row, what the board shows: the diagram, or a
task read over it
(`model/orchestratorView.ts`). Opening an escalation is going somewhere, as
following a link is, so it is an entry of its own, and Back from it is the
board it was opened from.

**History is per window**, as a browser's is per tab. DevHub has one main
window; Settings, the Task Manager and the Token Manager are windows of their own with no places
in them, and are not in it. It is per session: the state file says where the
window opens, and Back starts there.

**A place enters it when the person goes there on purpose, or does something
there** — not when the selection only passes over it:

| What happened                                                                                                                                                                                                                                                                                                                                                                                   | Recorded?                                                |
| ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------- |
| going there on purpose: a click on a `devhub:` link's chip (in a conversation, an escalation's thread, the board), a click on a Sidebar row, `Cmd+Q F`'s picker, the Go to picker (`Cmd+Q G`), `Cmd+Q 0`–`9`, a command chosen in the command line, `Cmd+Q Shift+J` and `Cmd+Q Shift+O` (both ways), a new Agent, `devhub --tell focus`, Enter or a click on a not-running editor's placeholder | yes, at once                                             |
| on the Orchestrator pane: an escalation opened (a card clicked, Enter on the board, a `devhub:escalation` link), a file opened in the row's Workspace's Editor (a path in a task or an escalation that no open Workspace holds)                                                                                                                                                                 | yes, at once                                             |
| a key typed into the place (not a chord's strokes, not a modifier alone, not Back or Forward's own keys), a press or a scroll in it                                                                                                                                                                                                                                                             | yes, at the first one                                    |
| `Cmd+Q N`/`P` (stepping past places), the Sidebar walked from the keyboard (its Return included), a selection repaired after a close or an exit, a command line that does not take focus, an Agent finishing                                                                                                                                                                                    | no                                                       |
| a tab chosen on the Orchestrator pane, an escalation that left the board while it was read                                                                                                                                                                                                                                                                                                      | written over the entry on screen, as `replaceState` does |
| Back and Forward themselves (the arrows, keys, side buttons, swipes)                                                                                                                                                                                                                                                                                                                            | no                                                       |
| a node's popover opened, moved or closed on the diagram — the state of the entry on screen, not a place (`placeView`): written into that entry (`NavigationHistory.keep`), so Back and Forward bring the entry back with it open, and Back with one open closes it and moves nothing else (statiolake/project-items#166, #188)                                                                  | no — the entry on screen is written, Forward kept        |

"In it" means its regions: the Agents (a GUI conversation, a TUI's
terminal, the board) and a terminal pane — `isDestinationSurface` in `historyKeys.ts`. The Sidebar is choosing
where to go, not being somewhere, and the window's own page holds the arrows,
so neither counts; nor do the modals, the notices, the tooltip, Settings or a
Web Inspector. Main sees it all without the pages' help: keys in the chord
layer's `before-input-event` (`ChordHost.interacted`), presses and scrolls in
each contents' `input-event` (`isPointerInteraction`). `AppModel.interactionIsNew`
is asked first, so a thousand keystrokes dispatch one `note_interaction`. From
a place with no entry, Back goes to the cursor's own entry — the last place
recorded — and Forward is what it was: passing on cuts nothing off.

`Cmd+Q N`/`P` stay out on purpose: stepping through five Agents to reach the
sixth is walking past five places, and five entries would make Back a walk
through them again. A digit names its place, as a link does, so it is in.

Going there on purpose is said by the move itself, never inferred: a
selection or a folder open that carries `reason: "explicit"`
(`NavigationReason` in `model/intents.ts`). The Sidebar tells a click from
Return by the click's `detail` (`useSelectRow`); the command line runs its command
with the reason (`runCommand(…, "explicit")`), so the same command from its
chord is still stepping.

### The rules, a browser's

`model/navigationHistory.ts`:

- **A new navigation after Back cuts Forward off.**
- **Back and Forward do not record themselves.**
- **The same place twice in a row is one entry**: the row you are on clicked
  again, the escalation open opened again. The two halves of one split are one
  place (swapping the keyboard between them updates the entry).
- **A place that has gone is skipped**, not removed and not refused: a closed
  Agent or Workspace, an escalation deleted from the board (main tells the
  model which still exist: `AppModel.setOrchestratorViewExists`). That is a
  closed tab's answer rather than a 404's — the person's position never jumps
  under them, and each arrow is enabled only when there is somewhere it would
  go, answered by the same rule the move obeys. An escalation that was
  _closed_ is still on the board (完了) and is still a place.
- **Only the newest 100 entries are kept.**

### Back restores the place as it was

What an entry names is its identity; how the place looked is kept **per
entry**, as a browser keeps scroll and form state per entry
(`NavigationHistory.currentId`, the snapshot's `historyEntry`):

- **the page and the view**: the Orchestrator pane is put back on the entry's
  board, tree, escalation or file, on its tab;
- **the selection on it**: which escalation was open, or none;
- **the board's scroll and its folded lanes** (`useEntryState` in
  `shell/agents/orchestratorHistory.ts`): written under the entry while it is
  on screen, put back when Back or Forward returns to it; a new entry starts
  from the board as it is;
- **an escalation's thread and a file's scroll** are kept per escalation and
  per file (`orchestratorMemory.ts`), which is the same thing for them;
- **a conversation's transcript and a terminal** keep their own: every
  Agent's pane stays mounted while another is shown, so it is where it was
  left; one whose Workspace's pages were discarded is put back where it was
  from the document's kept views ([Pages of Workspaces not shown
  recently](#pages-of-workspaces-not-shown-recently)). A terminal's
  scrollback is the pty host's.

### The Orchestrator pane and the model

The model holds the history; the pane draws first. A card clicked opens in
the frame of the click and _then_ tells the model
(`show_orchestrator_view`, `reason: "explicit"`, `drawn: true`), so no input
waits for a round trip. The other way, the pane follows the snapshot's
`orchestratorView.seq`, which moves only when the model moved the pane — Back,
Forward, a `devhub:escalation` link — so what the pane said never comes back to
it as an order. A `devhub:escalation` link is one intent: the Orchestrator row
selected with the escalation open, one entry, so Back from it is where the
link was clicked.

**An escalation's own ‹ (and Esc, and an answer sent) means "up to the
board".** When Back leads to exactly that board — it was opened from it — it
_is_ Back: Forward opens it again and no board is in the history twice. When
the escalation came from elsewhere — a link in an Agent's conversation, or the
pane was left on it — it is a navigation to the board, recorded, so Back from
the board returns to the escalation and Back again to the Agent. That is the
navigation-stack meaning the ‹ already draws (an iOS back button, Gmail's
"back to inbox"), and it never leaves the person somewhere the control did not
name (`AppModel.leaveOrchestratorView`). A file's ‹ is the same, to the tree.

### What is not a place

- **The lightbox** (a picture, a page or a deck opened large) is over the
  place, not a place: Esc closes it, and Back or Forward leave the place it is
  over, taking it with them.
- **tmux windows and panes** are the terminal's own arrangement inside one
  place, with their own last-window keys; they are not in DevHub's history.
- **Settings, the Task Manager and the Token Manager** are windows, not pages of this one.

### Keys, buttons, gestures and motion

- `Cmd+Q ,`/`Cmd+Q .`, the chords, from anywhere — the only keys. A key of
  DevHub's that is not the page's own is after the prefix, so `Cmd+[`/`Cmd+]`
  and `Alt+Left`/`Alt+Right` are the page's: a terminal program's, the
  Editor's, a browser tab's own Back (`docs/browser.md`), a shell's word
  motion (`docs/keybindings.md`, "Only the prefix").
- The mouse's buttons 4 and 5 (`shell/historyButtons.ts`; `app-command` on
  Linux and Windows), the trackpad's three-finger swipe on macOS (`swipe`, when
  the system is set to it), and the title bar's arrows. Over the board they are
  the window's Back and Forward too, which walk the pane's places — there is no
  second, board-local history any more.
- Keys and gestures raised in main are declined while a question is up; the
  window-level gestures are decided by where the keyboard is
  (`ShellWindow.focusTarget`). With the title bar hidden there are no arrows,
  and everything else still works.

**Motion**: on the Orchestrator pane the move is the stack's own slide
(`orchestrator.css`, [`motion.md`](motion.md)), run by direction: opening and
Forward onto an escalation push it in from the trailing edge; Back and the ‹
pop it off to the trailing edge; Back _onto_ an escalation (the board was
reached from it) pushes it in from the leading edge, and Forward onto the
board pops it off to the leading edge (`data-arrived`). Transform and opacity
only, the same 220 ms, nothing under Reduce Motion. A move between Agents and
Workspaces is the document showing another region, which is not animated
([`motion.md`](motion.md)).

## Attention is the Dock

There is no ring drawn around the window: an unread Agent is announced by
the _window_: a Dock
badge (on Linux, the launcher's count where the desktop shows one), and only
that. The Dock does not bounce and the window does not flash, in front or
not: the person found a bounce for every finished turn too noisy. See
`main/shell/windowAttention.ts`.

## Drag regions are the document's

A drag region is not a CSS hit test. Electron collects its rectangles from
the window's document's layout and hands them to macOS, which takes the
mouse before the document sees it. With `title_bar = shown` the handle is
`.title-bar`; with `hidden` it is `.window-drag-strip`. Both are in the
window's one document, and in both chromes the band above the Sidebar's
column is left uncovered (`sidebarRect`). The Sidebar declares no drag
region in either, which also retires the opt-out list every new control had
to remember and the "a scrollbar inside a drag rectangle moves the window"
gotcha. Nothing else in the document declares one: a control inside a drag
rectangle is a control nobody can press, because the region takes the mouse
first.

Where a region is shown over the strip, the region opts out (`no-drag`) —
by an empty element of its own at `inset: 0` (`.region-no-drag`,
`window/Region.tsx`), never on the region itself. `-webkit-app-region` is
inherited, and since Electron 44 a descendant's unclipped box counts where
an `overflow` clips it ([electron/electron#55476](https://github.com/electron/electron/issues/55476)):
a region that said `no-drag` had every row of its scrolled lists say it over
the title bar above it, and the window could not be moved by the bar (the
owner saw it after moving the window to another display, which lays the page
out again). `test/titleBar/drag-band-under-electron.mjs` reads Electron's own
hit-test region (`ELECTRON_DEBUG_DRAGGABLE_REGIONS`) with every region
scrolled. To see the regions on a Mac, run DevHub from source with that
variable set: Electron paints them over the window (red) and logs every
change; a packaged app ignores it. Whether a browser page's `<webview>` under the band keeps the band a
handle on macOS is on the must-check list (`docs/decisions/window.md`): the
synthetic input the tests have is injected after the hit test the question
is about.

## A row's tooltip

The Sidebar's `title=` is retired: a native tooltip is drawn by the system
from an attribute and cannot hold a link or a copy button, and the row that
most needs one is on the collapsed rail. `RowTooltip.tsx` says what to show
and where — as soon as the pointer is on a row (`HOVER_DELAY_MS` is nothing
now) and as soon as the keyboard reaches one, one tooltip for the whole tree
— by the row's rectangle in the window (`tooltipState.ts`). The box is
`tooltip/TooltipApp.tsx`, drawn over everything (`--z-tooltip`) and against
the _window_, not the Sidebar's column, so the sentence runs out over the
editor the way a tooltip is supposed to — over a browser's page too, which
is a `<webview>` under the document's ground (`docs/browser.md`).

Where it then goes is `windowLayout.ts`'s `tooltipRect`: the side the row
prefers, flipped to the other side of the anchor when that one has no room,
and clamped to the window last. It flips rather than narrows — one rectangle
with one width, because narrowing to fit is how an earlier version's
sentence wrapped into a ribbon. The box measures its border box on every
change (a `ResizeObserver` on it, a `MutationObserver` on what is in it)
into `tooltipState`, which `tooltipRect` places from. It wraps to the room
`tooltipRoom` leaves and stops at that height — what is past it cut at the
box's edge under a fade, never a scrollbar — so the clamp never has to cut a
box short. The pointer on the box holds the row's tooltip: the row's leave
is only a release (`releaseTooltip`), and arriving on the box keeps it up.

What has a hover is a whole row, and the usage limits — nothing smaller:

- **A Workspace row** — on the rail as in the expanded column: its name, with
  where it is beside it as a subdued qualifier (_· SSH: host_, _· dev container:
  name_) rather than lines of their own; the repository (a link to it on
  GitHub); then **one** path line — the folder written with `~`, and for a
  worktree what it was cut from on the same line, subdued and with `~` too
  (_~/src/widget-tooltips (worktree of ~/src/widget)_) — each path with a quiet
  copy button **inline right after it**, in the text like a character: sized
  in `em`, it follows the path's last character (held to it with `nowrap`, so a
  wrap never leaves it alone at the start of a line) and wraps with the words,
  the worktree's inside the bracket (`qualifierCopyAfter`). It copies the
  absolute path through main (`writeClipboard`) and shows a check for a
  second; the branch; the Issue
  (number and title as a link to it, Projects behind their own mark, and
  _Issue in `owner/name`_ when it is numbered in another repository); the pull
  request (a link to it) with its conversations and CI; _Reading #N_ while the
  Issue is being read; _Unavailable: …_ when it could not be; and _Retry close:
  …_ with why the last close stopped. One line per fact. What × would do is
  not described: its accessible name says it.
- **An Agent row** — its leading text behind its status mark, what a named
  Agent is doing, _Retry stop: …_ with why once a stop failed, and its prompt
  cache (warm or cold, time left, hit rate, the auto-compact due; see
  [agent-gui.md](agent-gui.md)).
- **The usage limits** — every window per CLI as a bar, its reset (_Resets in
  2h 10m · 16:40_), when it was read (_Updated_ / _Not refreshed_), and notes.

What has none: every mark, glyph and button inside a row — the Issue and pull
request marks, the unavailable and dev-container marks, the reading spinner,
the status marks, +, × and stop — and the controls outside rows (Assign issue,
the picker). The pointer on anything inside a row is the pointer on the row,
and raises the row's tooltip. New Agent's reason for being off or needing
attention is in its accessible name (_Create agent in widget, unavailable: no
enabled agent profiles_ / _…, agent profiles need attention_) and on no hover.
The folder glyph at a Workspace row's start is an inert mark under the select
button's hit area, not a link; a click on it selects the row, and the
repository is followed from the row's tooltip.

## The title bar is one number, and it is main's

The bar is as tall as a plain titled macOS window's: **32pt** on macOS 26,
measured off an `NSWindow` with `.titled` (it was 28pt before Tahoe; the lights
there are 14pt frames, 9pt from the top and 9pt from the leading edge). It is
`TITLE_BAR_HEIGHT` in `windowLayout.ts`, and it is said there only.

Two things follow from it, and neither is a number of its own:

- **The traffic lights.** The window is `hiddenInset`, which on its own leaves
  them at Electron's fixed (12, 11) — centred in a 36pt band that the page's
  bar did not match. `shellWindowOptions` passes `trafficLightPosition()`
  instead, which is the inset that puts a light's middle on the bar's middle
  line, used for `x` as well because that is where a plain window keeps them.
  Change the height and the lights follow.
- **The pages.** `tokens.css` reads `--titlebar-height` and
  `--traffic-light-span` and declares neither. `shellPageProtocol.ts` writes
  them into every page's `<head>` as the page is served (`chromeVariables`),
  palette or not, and refuses a page it cannot write into — a page without
  them would draw a bar of no height.

The band is the same in both chromes: with `shown` it is the bar, with `hidden`
the Sidebar's region starts under it and `.window-drag-strip` fills it. Full
screen changes nothing here; macOS hides the lights and the bar stays drawn.

On Linux a window also carries Electron's menu bar, which GTK paints in its
own theme's colours whatever DevHub's appearance is (a white bar over a Dark
window; `nativeTheme.themeSource` does not reach it). So the main, Settings
and Task Manager windows hide it until Alt is pressed (`autoHideMenuBar`,
`main/shell/menuBar.ts`): the keyboard still reaches every menu, and every
command in it is in the command line as well. macOS has no bar in the
window, and nothing is set there.

## What it costs

One main process, one renderer for the window's document, a GPU process and
a network service; then one renderer per browser tab's site (a `<webview>`
guest), the Settings, Task Manager and Token Manager windows only while they
are open, one renderer for the diagrams frame once a conversation has drawn
a Mermaid diagram, and the extension hosts. The terminal panes, the
Agents, the Workspaces' trees, the Editors, the notices, the tooltip and the
questions are no longer a renderer each: they are regions of the one
document. At idle with one Workspace and its terminal, an isolated
instance went from 23 processes (13 renderers, 2.9 GB page) to 11 (one
renderer, 1.1 GB); with a GUI Agent on screen, from 23 to 12
(`docs/process-model.md`, phase 8).
