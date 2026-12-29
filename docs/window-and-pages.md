# The window, its document, and what each part of it may say

DevHub is one window with **one document** in it (`index.html`,
`shell/window/ShellDocument.tsx`): the title bar, the Sidebar, the Agents
and their conversations, every terminal, the Orchestrator's board and the
task pages, the Workspaces' trees and their panes, the Editor (Monaco), the browsers'
pages, the notices, the tooltip, the questions, every popover, sheet and
divider. Settings, Task Manager and Token Manager are windows of their own,
an extension's frames are frames, and the phone's page is the phone's. One
document is what lets a popup be drawn over anything, a divider be one line, and
the focus be the document's own ([decisions/window.md](decisions/window.md)):
it is rendered plainly, the heavy work is off its thread, and nothing is lost to
the browser.

## One document, laid out by CSS

`model/windowLayout.ts` is the one function from the window's size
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

**A divider is the gap, in the DOM.** What is dragged to resize what lies
either side of it — the gap between two panes of a tree (`PANE_SEAM`), the
Sidebar's edge, the subagents' column and the panes in it — is one element
over the gap (`shell/components/Divider.tsx`). Its press takes the pointer
(`setPointerCapture`) and only the pointer ends the drag: the release, a
`pointercancel`, a lost capture, or a move with no button held, for a release
the window never heard (`shell/window/pointerDrag.ts`). So it goes on over a
browser's page, an iframe or outside the window, with none of them hearing
it, and through a change of the focus: a press beside a browser's page that
has the keys gives them to the document and back to the page within
milliseconds. A pane dragged by its grip follows the pointer the same way.

**A browser's page is a view of main's**, one `WebContentsView` per tab, over
the document at the page slot of the pane that shows its tab. The document says
where each page is seen and main lays it there (`main/browser/tabViews.ts`). A
native view is over everything the document draws, so while anything floats (a
menu, a sheet, the tooltip: the float layer, `#floats`, `shell/window/floats.ts`)
every page is a still of itself in the document. The rules are one list:
[browser.md](browser.md), "A tab is a view" and "What is over a page".

## One bridge, typed from the contract

One preload (`preload/shell.ts`) builds one `ShellBridge`
(`ipc/contract.ts`): the members every part of the document shares, and
namespaces for what is per instance — `pageHost(instance)`, `editor(instance)`,
the notices, the picker — each keyed by the instance id main gave the region
(`main/shell/regionInstances.ts`), never by which renderer asked.

Only main ends an instance, and only when it decides that the region goes:
its Workspace closed, its pages were discarded (`livePages.ts`), or the
document started over. Starting over means that a new document committed
in the main frame (`did-navigate`: a reload, or the renderer reloaded after
a crash). The document's own frames loading are not a restart.
A request or message that names an instance
main ended arrives late but is not wrong (`RegionGone`): it is not served
and is logged. An id that main never made is a failure.

No page's message can take main down. A `send` has nobody to answer it, so
when its listener throws, the failure goes to the log and to the person as
a notice (`pageIpc.ts`, `reportMessageFailures`). It never becomes an
uncaught exception in main. A member
the contract does not name is not there; `preload/standIns.test.ts` holds
every test's stand-in bridge to spelling only real members.

**What a page and main say to each other is declared once.** A family
(`ipc/calls.ts`) is what one part of a page says, declared beside the types it
carries. It holds four kinds of member: a `call` (the page asks, main
answers), a `send` (the page tells main, nobody answers), a `push` (main
tells the page, which listens) and a `state` (something that stands: the page
listens, and is told it as it is then and at each change). A call or a send is
declared by its signature as the page spells it and how what it is given is
checked (`heard`); a push or a state by what it carries. The Task Manager's six calls are `TASK_MANAGER_CALLS`
(`ipc/taskManager.ts`), the notices' pushes and gestures `NOTICE_CALLS`
(`ipc/notices.ts`). Each side derives the rest from the family, so one more is
one entry there and its answer in main:

- the page's type is `Bridge<typeof TASK_MANAGER_CALLS>`, and its preload
  makes its half with `familyBridge` (`preload/bridge.ts`). A preload names
  the families its page has; one it does not name is absent from the page
  (`preload/pageContracts.test.ts` runs each preload and reads what it gave);
- main answers with `answerCalls` (`main/pageIpc.ts`), one answer for each
  call, send and state: one nobody answers, or an answer of another type, does not
  compile;
- main pushes on the member's channel, what it carries typed by it (`Pushed`);
- the channel is the family's name and the member's, written by nobody.

A state crosses on one channel, both ways: the page says it listens, main
answers at once with how it stands, and says each change after it. In the
order main says them, then, a page misses no change, never hears an older
value after a newer one, and is told it anew when it starts over; a call for
the value beside a push of its changes has no such order. The document asks
once however many of its parts listen: a later one is told the newest it has
(`HeardState`, `ipc/heardState.ts`).

What a state is now is said in one place, its answer in `answerCalls`. Whoever
moves it says only that it changed, `changed(NOTICE_CALLS.onNotices)`
(`main/pageStates.ts`), and hands no value along: as main's turn ends the
answer is asked again, once however often the state moved, and told to every
page that listens and a phone, but to none that heard the same last. A
`revision` in it is no difference: it moves with changes the state does not
show. Where saying the same again means something, what is said counts it
(`KeyboardPlacedWire`: the same placement again puts back a focus the document
lost). What
main has to read from elsewhere, for a page's alone, is answered as a promise
(the settings' file and the programs it names, the store of secrets): one
reading at a time, made again when the state changed meanwhile, so that none is
told that a change overtook. Why it could not be read is told as the state too
(`Readout`), and the page offers to read it again. A call that changes a state
answers no copy of it. Settings is the exception, because it draws a change
over what it heard until the change is answered: its calls answer the state as
it is after them, and the state counts its readings (`SettingsRead.revision`),
so that the page takes none older than the one it has. A page listens until it is gone or its document starts over; the one
that comes asks, and is told how it stands by then. What only happens, and
stands nowhere, is a push (`Pushes.tell`). A state may be a region's, each
instance's its own: whoever moves one names the instance
(`changed(PAGE_HOST_CALLS.onPageHost, host)`), and only that one is told.

A call reads what a state also says only where what was read is compared with
the answer to another call: `getSnapshot`, the window's document's alone, is
asked after an answer because what main tells is in no order with one.

`heard` is where arguments are checked: main answers with what it returns,
and one that throws refuses what was asked before anything is done. Every
member that is given anything has one, and it names what it is given:
`heard: takes(["agentId", agent], ["on", flag])` (`ipc/takes.ts`). A shape is
declared once, as a take, and its type is `Taken<typeof …>`; what the model has
already (an id, a file of a Workspace, a view of the board) is taken by the
model's own reader. So an answer is given the model's own values, and checks
only what depends on how things stand (the Task Manager ends only a process its
last snapshot offered). What a page asks of the model is the model's own intent,
of those a page may raise (`pageIntent`, `ipc/appShell.ts`).
`ipc/takes.test.ts` gives every member of every family what none is for, and
each has to refuse it.

**A family says who may ask it, and whether its answers are told.** Most say
nothing: every page that has them is answered the same. One of the `window`'s own, or
of the `settings` window's, is refused to every other page of DevHub's before
anything is heard: the call rejects, the send is dropped and said on the log.
One several web contents share (each
browser page's overlay) is a `page`'s: its answers are told which asked. A
region's family (`PAGE_HOST_CALLS`, `EDITOR_CALLS`) is made for one instance of
it (`familyBridge(PAGE_HOST_CALLS, instance)`): what it asks names the
instance, and its answers are given that instance (`RegionInstance`), which
says the Workspace and is pushed to (`tell`). A late one is not served, as
above. And what a phone's page asks of the stream it has open is a `stream`'s
(`PHONE_STREAM_CALLS`, `ipc/webWire.ts`): its answers are told which. What is
held for a phone past its stream is a `phone`'s (`PHONE_EDIT_CALLS`,
`ipc/conversation.ts`): its answers are told the sign-in.
Members that differ in this are two families.

A message that carries a port (`TERMINAL_PORT_CHANNEL`,
`EXTENSION_HOST_PORT_CHANNEL`, `CONVERSATION_PORT_CHANNEL`) is in no family:
the port crosses beside the message, which a `push` does not hand on, and the
preload keeps it or posts it into the page's world.

Nobody else spells a channel: `ipc/channels.test.ts` finds one that is, and
names each that is in no family, with why. In the phone's page and what
answers it, which no `ipc` joins, it finds a request by any name of its own. The suites under Electron answer
their pages in plain JavaScript, which no typecheck reads:
`scripts/suite_channels_test.py` looks for each call they name in the
families, and in what a suite's main answers its stand-in preload with.

**A member says whether it is a phone's too** (`phone`): a call that only
`reads` or that `acts`, a state it `hears`. A push is never a phone's: one that
came while the phone was out of touch would be lost, and a state is said
as it stands when the phone is back. One that does not say is refused to
a phone, or not told it; and none in a family that says who may ask, since a
phone is nobody of the desktop's, but for its own stream's and its own. What the document asks alone and a phone asks
too is therefore two families of the same members (`CONVERSATION_CALLS`,
`PHONE_CONVERSATION_CALLS`): the phone's names each it has, and is answered
where only the phone's server reaches it (`phoneIpc`, `main/pageIpc.ts`), so
no other page of DevHub's gains it. What the phone's page asks and no other
does is a family of the same kind (`PHONE_PAGE_CALLS`). The server's table
(`PHONE_CALLS`) and the phone's half (`PhonePart`) derive from it, for the
families `ipc/phone.ts` names, and the page asks by the declaration
(`Transport`, `web/calls.ts`), so there is no name to spell;
`main/web/webCalls.test.ts` spells out all a phone may reach.

**What a page is sent is named, field by field.** The model declares its
shapes once (`model/agent.ts`, `model/workspace.ts`, `model/appModel.ts`); the wire's types
(`ipc/appShell.ts`) derive from them. Beside each is a list of the fields that
leave main (`AGENT_FAILURE_FIELDS`, `CLOSE_FIELDS`…), and that one
list makes both the type a page reads (`Sent`) and the value it is sent
(`sent`, `model/sent.ts`). A field added to the model stays in main until
somebody lists it, for the window and for a phone alike; a new variant or
status needs no second declaration. Only what the page is told in another way
than the model has it (a path written from home, the rows in their drawn
order, a flag absent instead of false) is written out in `main/shell/snapshotWire.ts`.

The document runs sandboxed (`sandbox: true`), with a policy of its own
(`index.html`): its scripts and workers only (Monaco's, the conversation's),
frames only for extensions (`devhub-frame:`), the diagrams frame
(`devhub-app://diagrams`) and the navigations main's rule keeps
(`window/documentPolicy.test.ts`).

**And main answers DevHub's pages only.** Electron's `ipcMain` is global,
and any renderer with `ipcRenderer` reaches every handler on it by name: a
browser tab's preload world has one (`preload/tabPage.ts`, which uses none). So no main-process
file registers on `ipcMain`: every handler goes through `pageIpc()`
(`main/pageIpc.ts`), one guard that answers only the main frame of a web
contents in the default session showing `devhub-app://shell/…`. A browser
tab, the diagrams frame, a frame inside a page are refused: an `invoke`
rejects, a `send` is dropped, a `sendSync` answers `null`.

**The document is read while DevHub starts, and is drawn before the login
shell has answered.** It is loaded once, by `ShellWindow.openPage`, as soon as
there is a controller, while the login shell is asked for its environment,
which may take seconds. Main serves the page its files, so the start goes on only once
the page is read, or after two seconds (`ShellWindow.pageRead`): what has main's
thread at the same time would hold it back. Its entry (`shell/start.ts`) brings the
theme's ground and nothing else, and the window appears with that frame
(`main/shell/firstPaint.ts`). `shell/main.tsx`, read after it, waits in one
place, before it subscribes to or asks
for anything: `WINDOW_CALLS.started`, which main answers at the step the
window is drawn at (`AppController.openWindow`), once everything that does
DevHub's work is made. So no part of the page
ever asks for something that is not there. Nothing loads later.

**What starts a program waits for the login shell; nothing else does.** Every
program DevHub starts gets the environment the login shell gave
(`childEnvironment`, `main/shell/loginEnvironment.ts`), so none is started
before it is there. The start is one list of named steps (`bootstrapShell.ts`,
[process-model.md](process-model.md)): what does DevHub's work is _made_ with
the controller, whole (`lateServices.ts`), and _started_ by the steps after the
login shell's, which has answered or has failed to within 10 s. In between, the window is drawn
from what main has read: the Workspaces, the tabs and panes, the Editors'
files, what was written and not sent. What the person does there acts on it: a
pane is gone to, laid out or closed, a file written, the command line and
Settings opened. What may start a program waits, in order, for the end of the
start (`main/startGate.ts`), in two places: at the door the pages ask through
(`pageIpc.ts`), where every ask waits that the window's step does not
open (`opensWithoutPrograms`), and where the model's effects are carried out (`AppController.perform`).
What is reached without either (a key's command, the terminal of a pane laid
out) takes the environment as a value handed over once it is made
(`childEnvironmentMade`). A pane whose program is still to come says so in its
own place once that has lasted (`--wait-after`), and keeps the keys typed into
it, which arrive in order. A conversation is read before the login shell has
answered: that is reading its host's files, by scripts that call only the
system's programs and run in an environment of their own
(`SYSTEM_ENVIRONMENT`, `main/runtime/machineScript.ts`). What is said to it waits at the
door, as what starts its CLI does. A shell that answers at once is ahead of the
document: nothing of this is seen
(`test/app/slow-login-shell.mjs`).

**Every window opens where it was** (`main/shell/windowPlace.ts`): its
rectangle, whether it was maximised or in full screen, and the display it was
on, kept as one value. While that display is there it opens exactly there; with
it gone, or changed, whole on the nearest one. The main window's place outlives
the run (`window.json`, [state-files.md](state-files.md)), read before the
window is made; one that is not there or does not read is the first start's
1440 × 900, or as much of it as the display has. Settings', the Task Manager's
and the Token Manager's last for the run. A window fills its display again as it
appears.

**The window comes up without the keyboard**, since there is nothing to type
into, and takes it when the document first asks where the keyboard is
(`ShellWindow.keyboardAsked`), or as it appears if the document had asked by
then. Not if the person has gone to another app
since: macOS says so of the app, and elsewhere the window manager is asked,
which decides it as for any window that comes up. Nor while another of
DevHub's windows has the keys.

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
- terminals parse in their own workers; Monaco's language work is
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
terminal's PTY — so the reloaded document attaches its terminals
again, folds the conversations from main's transcripts and opens the Editor
on its buffers (`ShellWindow.onDocumentRestarted`). The browsers' tabs are
made again on the pages they had (`WorkspaceBrowser.documentRestarted`).

## A close asks once, then acts

**Closing asks one question, the same whatever closes**: a pane, several, an
Agent or a Workspace (`model/closing.ts`). It is headed by what closes
(「alpha」を閉じますか？), says what comes back and what cannot be saved, and
lists, a line each and by the name on screen, all that is lost (失われるもの:
unsaved changes), all that stops (止まるもの: a turn, a loop, a running
program) and, of a Workspace, what else closes (ほかに閉じるもの: idle Agents,
terminals at their prompt). Its answers are 閉じる, or 保存せずに閉じる with
保存して閉じる where the changes can be written, and キャンセル.

Closing a Workspace asks every question it has before it does anything, and
then asks nothing. What it would lose — busy Agents and running programs in its terminals (never a split or a tab at its prompt, nor a pane that is not a terminal) — is
that one question (`close-confirmation`); a dirty worktree is the
three-way sheet before it, because whether the folder survives decides whether
there is anything left to close. When the close removes a worktree, the
confirmation carries that disposition and says so among what is lost. The Editor's modified buffers are listed in the same question
(`docs/editor.md`, "Closing with unsaved buffers"): 保存して閉じる writes them
first, and one not written stops the close there with everything still open;
保存せずに閉じる drops them. Return takes 保存して閉じる where they are all there
is to lose, else Cancel.
So are, counted, the commits no branch has that would go with the worktree
(made with HEAD detached, as in the middle of a rebase), read from git before
the question, a clean worktree's too: nothing brings them back.

Once the person has chosen to close, the close carries the answer out. Every
step has a deadline, and a step that fails reaches the person down the one
failure path below. **Commits no branch has go only by the person's answer to
that question.** They are counted again before the first step, and at the
removal: more than were asked about, and the worktree stays, with the
`git branch` command that keeps them (`refuseUntoldCommits`). The person
deleting a task with its worktrees is asked the same (`docs/orchestrator.md`,
"Deleting a task"). Nobody else can give the answer: `devhub --tell workspace
close`, the sweeps and the leader's cleanup of a task are refused before
anything is stopped (`docs/orchestrator.md`, "Completion").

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
(`sidebarOrder`), the same list `Cmd+Q N` from the Sidebar and `Cmd+Q Cmd+]` walk — which is the next Workspace's row, because its
own Agents are removed first by the Agent rule; when it was drawn last, the
row above it. The row landed on is arrived at as if it had been selected
(`AppModel.arriveAt`): an Agent's tab is on screen and its pane has the
keys, whichever tab or pane stood beside the one that went. The rule is one
function, `landingTab` (`model/sidebarOrder.ts`), handed the
rows of what held the removed row and run by every removal: an Agent stopped
from its row, from `Cmd+Q X` or from the confirmation sheet, an Agent that
exited on its own, a Workspace closed any way it can be. A start of DevHub
lands by it too: an Agent that was selected and does not come back is an
Agent removed. A Workspace that does not come back is no row the saved state
knows the neighbours of, so that start opens on Scratch. A close that asks
moves nothing until it is answered; Cancel leaves the selection where it was.

The Workspace order is not the model's to work out: the Sidebar groups
worktrees under their repository, which is git's answer, and the model does
not know git (`AppSnapshot.workspaceOrder`). So the coordinator is handed the
drawn order (`DrawnOrder`), read by the projection's own function
(`drawnWorkspaceOrder` in `model/drawnOrder.ts`) with main's repository status —
the same order every page and chord reads.

## What holds a Workspace open

The rule: once the last Agent in a Workspace has gone, it stays if it
is among the person's rows of the Sidebar, and is closed if it is not.
"Among the person's rows" is the Sidebar's own fact
(`sidebarWorkspaces(...).rows` in `model/sidebarOrder.ts`), read by the rule and
never restated: the person opened it (`pinned`: `Cmd+Q F`, `Cmd+Q I`,
`devhub --tell` from their side), or an Agent of theirs is in it
(`holdsOwnAgents`). So a Workspace stays open while one of these holds it,
and only these (`model/unheldWorkspaces.ts`):

| what holds it                                | until                                                                           |
| -------------------------------------------- | ------------------------------------------------------------------------------- |
| it is Scratch, or the Orchestrator row's own | always                                                                          |
| it is among the person's rows                | the person closes it; its last Agent closing leaves its row where it is (above) |
| an Agent is in it                            | its last Agent has gone                                                         |
| a start prepared in it has not come up yet   | the Agent is in it, the start fails or its task ends                            |

Being the orchestrator's (`managed`) does not hold it. A Workspace drawn
only under the Orchestrator row is closed like any other once its last
Agent has gone — one whose task is still open (a stopped member's, 再開可)
included: resuming that member opens its folder again
(`model/resumeObstacle.ts`). One whose work is done is the done sweep's
(`docs/orchestrator.md`, "Done is not a lane"), which closes it its own way,
a worktree made for the orchestrator's side removed; the done sweep never closes one among the person's
rows, it only leaves it to them. One closer for each Workspace: the very
last step (what becomes of the worktree) differs, the rule does not.

What of the person's stands in it is waited for, by this rule and by the done
sweep alike: text not saved in its Editor, and a program running in a terminal
they opened. Saved, dropped or ended, the Workspace is closed a minute later.

What decorates a Workspace does not hold it: its terminals at their prompt, what
runs in one an Agent opened, its Editor and the buffers it keeps over a restart, its browser tabs (shown or kept), its
tree and the window's region instances for it, comments and pins.
They go with it.

A Workspace nothing holds is closed once it has stayed so for a minute (read
again then, so an Agent being started in it keeps it), as
`devhub --tell workspace close … --worktree keep --terminals close` closes it
— its folder, a worktree included, kept: nobody asked for it to go. A close
refused is said on the notice (`[workspace.unheld_close_failed]` with why), and
not tried again while it stays so. The rule is read off the projection at every change
(`projectionChanged`), not at one close path, so every way the last Agent
goes — the person, the orchestrator, a `custom` one's exit — and every way a Workspace
leaves the person's rows reaches it: the person closing one the orchestrator
holds too only unpins it, and once no Agent is left in it the same rule
closes it. The orchestrator's done sweep is read the same way.

### What runs in a terminal

One rule, for every close: a pane's by hand, a Workspace's, and DevHub's own
closers (`programRunning`, `main/terminal/paneActivity.ts`). Whatever is in front
of the terminal is a program a close would end, however quiet, but a shell at
its prompt. Which shell does not matter, nor what started it: the terminal's own,
one started inside another, the one of a container's terminal
([container-workspaces.md](container-workspaces.md)). A shell that runs a script
or a command given it (`./deploy.sh`, `bash -c …`) is not at a prompt: it is that
script. A job stopped with Ctrl-Z behind the prompt is a program too, and is said as
stopped: a suspended `vim` holds what was typed in it. One that runs on in the
background is not counted: a prompt's own helpers do that. What DevHub cannot see
into (`ssh`, a container started by hand) is a program.

## What was closed comes back: `Cmd+Q Cmd+Shift+T`

`Cmd+Q Cmd+Shift+T` (`reopen_closed`, "Reopen Closed Tab, Agent or Workspace" in
the command line) is the browser's Reopen Closed Tab: it brings back the most
recently closed tab, Agent or Workspace, and pressed again it goes further back.
`最近閉じた項目…` (Recently Closed…, `open_recently_closed`: the menu bar's ファイル
menu, or the command line) is the same list as a picker, for the one that is
not on top. The rules are in `model/recentlyClosed.ts`; main keeps the stack
and brings an entry back (`RecentlyClosed`, `main/shell/recentlyClosed.ts`).

- **The stack** is newest first and holds 50. It is written to `state.json`
  as `recently_closed` with the rest of the state, so it survives a restart; an
  entry that does not read is left out rather than refusing the file. A Workspace closed again
  replaces its older entry; every closed Agent is an entry of its own. With
  nothing on it the edge of the pane with the keys answers (the design
  language's "A locked tab").
- **A page the person closed** (a key, a press, the Editor's `:q`, a web tab's
  close) is an entry too, with its Workspace's place, its name and where its
  tab was: a file by its path (its buffer keeps the cursor), the file tree, a
  web page by its address and its Back and Forward, an extension's page, and a terminal by its folder,
  which comes back as a new shell there and is listed as 「新しいターミナル」.
  An Agent's or a script's close, a program that ended by itself, an unnamed
  buffer, a container's file and a secret browser tab are not remembered. A
  file that is gone is said, and the entry dropped.
- **What is remembered.** An Agent stopped from its row, `Cmd+Q X` or its
  sheet, and a Workspace closed any way it can be. An Agent whose program is
  gone was not closed: it is still there, asleep (`docs/agent-gui.md`, "Its
  program gone"). Not a worktree its close deleted (there is no
  folder to come back to), and never Scratch. A Workspace entry is its place —
  the machine (this Mac or an ssh host) and the canonical folder — and the dev
  container its editor was attached to, with the Agents running in it. An
  Agent entry is its Workspace's place, its profile, its name and whether a
  person gave it (`Agent.named`), where it was among the Workspace's rows and
  tabs (it comes back there), and the session id its CLI
  named (Claude's session, Codex's thread). The session is asked of its
  conversation while the CLI is still running, for at most 3 s; one that
  cannot be told is still closed, it is only not resumable. The person's own
  command in a terminal has none.
- **Reopening an Agent is resuming it.** It is started again in its
  Workspace — opened again first if it was closed too — from the same
  profile, resuming its session through the same
  `create_agent` … `resume` path the agent picker's past sessions take, and
  renamed if a person had named it. An Agent with no session, of a CLI DevHub
  cannot resume, whose profile is no longer configured, or whose Claude
  session file is gone is **not** started afresh: a notice
  (`closed_not_reopened`) says why and the entry is dropped, so the next
  press goes further back.
- **What was typed to it and not sent comes back with it**, in each of its
  fields (`docs/drafts.md`), as does what was being written in a Workspace's
  group chat. Closing asks nothing about it.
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
(`main/shell/noticeBoard.ts`). Whatever raises one raises it through
`Notices` (`main/shell/notices.ts`), and there are two calls to learn:

    report({ key?, summary, detail?, actions? }) → id
    resolve(key)

`answer(notice)` is `report` for what the person's own act came to: the
window comes forward with it (**What the person asked for is in front of
them**, below). `answerFailure(failure, what)` is that for a key or a command
that did not run, and draws nothing where main has drawn the failure already
(`reported`): one failure is one notice.

- **A `key` is a fact, for as long as it holds.** A report under a key that is
  open raises no new toast: it updates the words and the buttons of the entry
  in place, so a sweep that fails on every pass is one toast while it fails
  (level-triggered). `resolve(key)` closes it; the next report under that key
  is a new toast — it recurred. `sweep:<machine>`, `settings_refused`,
  `settings-file-unread:<file>` (a settings file by a name no longer read),
  `settings_pending:<file>` (a settings file changed outside DevHub, its
  diff and 「再読み込み」: `docs/decisions/settings-reload.md`),
  `state_not_saved`, `inject:<agent>`,
  `tailscale-sign-in-…:<machine>` and the rest are keys.
- **Facts of one source are said whole** (`standing(source, notices)`): what
  can be more than one at a time (each Agent's message that was not sent, each
  page's notices, each package that failed) is declared as the set that holds
  now. One not in it any more is resolved; one said again unchanged says
  nothing, and one the person cleared from the history stays away until its
  words change or it ends and comes again.
- **A standing note is said once for each state of its cause** (`once`).
  Something that waits for nothing and may stand for good (an entry of
  `settings.toml` DevHub does not use, a settings file by an old name, a
  folder's own settings files not read, or its repository's own programs not
  used by DevHub's git, for want of trust) also stands where it
  belongs: Settings ▸ 詳細, Settings ▸ 信頼, the Editor's status bar. Its notice
  comes on screen once, and not again at the next start: a hash of the cause's
  state is kept in `said-notices.json` (`main/shell/saidNotices.ts`). Another
  state is said anew, and so is the same one after `resolve`. `withdraw` takes
  the note down where the cause stands but nobody is to be told here (the
  folder was closed). A fact with no such place is no standing note.
- **No `key` is an event**: a new toast, closed once its action was pressed.
  One said again as it is on screen (the same refused key pressed again: the
  same words, the same buttons) is that toast: it moves once, so that the
  press is seen answered, and its time starts anew. A 再試行 is of the one
  operation that failed, so two failures that each offer one are two toasts.
- **An action is a closure, held in main.** `{ label, run }`: pressing it on a
  toast or in the history runs it there. A 再試行 is only an action — the
  closure that asks the same thing again — so there are no retry tokens and
  nothing for a page to carry back. An action that fails is said in its turn;
  one whose retry fails again reports under the same key, still open, so
  nothing flickers. Every failure of an operation main can run again as it
  was carries one:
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
(a key it cannot send: `ControlToPage` `failure`),
the Editor's failures (a read of a file that failed, a language server's or
an extension's error, a command that could not run). Main reports it as an
event. The Editor reports a fact that holds for every Editor (the person's
bindings it cannot use) under a key it names: `EditorPagePorts.report` /
`resolve`, which main namespaces (`editor:<key>`) and resolves when the
page is gone; a button on one is a closure kept in the page, which main
runs back by the notice's handle (`onEditorNoticeAction`). The states of a
buffer's file that hold (a conflict with the disk, a file deleted under it,
a read or a write that failed) are not DevHub's: they stand over the text of
the window showing the buffer (`docs/editor.md`, Feedback).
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
(`PAGE_NOTICE_CALLS`), where each is a notice on the board like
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
which is under the document's ground — and under a dialog or a picker, while
which the time of each waits, and says back only what the person
did: a button pressed (`act`), a toast put away or its time up
(`hide`), a toast seen (`seen`). It holds no model and no
snapshot, and its own `PageBoundary`, so nothing else in the document that
failed can take down the thing telling you something failed.

The Settings, Task Manager and Token Manager windows are their own windows
(one part's, `main/shell/pageWindow.ts`: how one is opened, brought forward,
closed by its own command, put back where it was, coloured and loaded again),
and the toasts are in the shell window behind them: a report about the window
the person is looking at, drawn on a window they are not, is a report nobody
reads. So they do not raise what their root handler catches — a request of
theirs that was refused and that nothing answered in place, a listener that
threw. They draw it themselves, as their page notices
(`PageNoticesHere`): the toast's parts in a row of the window's own under
its page, which covers nothing (`docs/page-notices.md`) — and main sends nothing back to them. Only a crash of one of their pages (`PageBoundary`) is
raised, and it is drawn on the window's toasts like any other failure.

Settings has one search over every setting (its field under the tabs, ⌘F).
It has no list of its own: the forms are drawn, and a row without the words
draws nothing (`settings/controls.tsx`, `SettingsSearch`), so what is found
is there to be changed. A row's name, or Return for the first, goes to it on
its screen with the keyboard; `:lsp add` goes to its row the same way. Every
screen is found by its name as well, first, and the lists of the screens that
are collections (secrets, trust, actions) by their titles; what is in such a
list is looked for there.

A change made in Settings is saved as it is made, with no delay: a switch, a
choice and a list are whole at the click, and a text field gives its value
only when it is committed, so there is no burst of half-typed values to wait
out. What is sent is the change itself (`model/settingsChange.ts`): this key to
this value, this entry of this list, by its name and never by its place, added,
changed, moved or removed. Main makes it to the newest settings there are, one
write after another and DevHub's own among them (`RunningSettings.take`), so it
undoes nothing else that changed meanwhile. The page keeps the changes that are
not answered yet, in order, and draws them over what it heard
(`settings/changes.ts`); each goes with its own answer. A window closed before
that stays until all is saved and goes then, or stays to say what was refused; a
quit waits for the same, but asks nothing. Text typed and not committed is a
change too: it is committed when the window closes or shows another screen, and
where it is no value the window asks. While the file cannot be written at all (a change
made outside DevHub waits, or it does not read) a change made here is not
refused: it stays on screen, its row and a notice say that it is not saved,
and it is saved once the file can be, unless the person takes it back. Closing the window over it asks. A refusal stays in
its row until that row is changed again; its notice goes when
the next change is answered, not when it is made, and is drawn under the
notices that stand: a field is left by pressing a button, which must not move
from under the pointer.

### Whose words a failure is

A failure holds words of two kinds: a sentence somebody wrote for the
person, and what the program said (an exception's message, an id, a
command's form, a path of DevHub's own). Only the first is drawn.

- **Words for the person travel in one kind of error**, `Refusal`
  (`model/refusal.ts`), on a page as in main. It is said twice where the two
  readers differ: `message` to whoever asked (a CLI's caller, an Agent), and
  `shown` to the person. What is wrong with a setting names its key in both,
  except at the setting's own row (`atRow`), which says which it is. A failure that has a code of its own, and so a title
  and buttons, is a `NamedFailure` (`model/failure.ts`); a page makes one with
  `operationFailed` (`shell/failure.ts`).
- **Any other error is the program's.** Its message is never drawn: the
  person reads one sentence, 「DevHub の中で問題が起きたため、処理を完了できません
  でした。」, or, where the caller names the operation, that it failed. A
  `Refusal`'s `message` and what caused it, where they say more than `shown`,
  are the program's too.
- **The program's words are kept**, as the notice's technical detail: copied
  by 「詳細をコピー」 with the sentences drawn (`copiedDetail`,
  `model/notice.ts`), in the journal and in the log. Every notice of a
  failure has it: the window's, the phone's and those the Settings, Task
  Manager and Token Manager windows draw themselves, whose page in place of
  the content (`Failure`) offers it beside 「再試行」. A page that shows a
  failure in place, under a field or in a list, has only the sentence.
- **A tool's own words the person needs are a sentence for them**: git's
  complaint about an address, ssh's, Docker's. Whoever ran the tool says so,
  by putting them in the `Refusal` or in a code whose detail is not `raw`
  (`APP_ERROR_NOTICE`).

One module decides this, `model/failure.ts`, for the desktop and the phone:
`errorWire` makes any failure an `AppError`, and `drawnFailure` says which
of a wire's words are the person's; nothing that draws reads a wire's
`detail` itself. Every boundary goes through it: a page's call to main
(`requestFailure`, `main/pageIpc.ts`), the conversations' calls, the phone's
server (`main/web/webServer.ts`), a command line, the notices (`noticeOf`),
and each page's own failures (`shell/failure.ts`).

**A cancelled request is no fault.** What ended because whoever asked, or
DevHub, stopped it is `operation_cancelled` (`isCancellation`), and is
neither logged as an error nor told: main answers a page's call with it
rather than rejecting it, which Electron would log
(`ipc/cancelledAnswer.ts`), and the page's bridge rejects the page's promise
with the same failure.

A reason that is kept and not thrown is written down for each of its readers
(`Reason`, `model/refusal.ts`: what a `Refusal` carries), made of the failure
by `reasonOf` (`model/failure.ts`) while it is in hand: an Agent's failed
start or stop, a task's step that failed. The row, the page, the phone and a
report draw `shown`; `devhub --tell`, what an Agent is told and the log have
`message`, whole. Where nobody worded the failure `shown` is what is drawn of
any such: a file system's in plain Japanese, else the one sentence. One
written before there were two is a single text: it is `message`, and `shown`
is made of it by the same rule (`reasonFrom`). A reason only the person reads
(a row that could not be read, a page's problem in Settings, a message that
waits) is `failureReason` (`main/failureReason.ts`): `shown`, with the
program's words logged.

A CLI's or a tool's own words inside a sentence of DevHub's are quoted as
they are and named as its own: 「（Claude: …）」. What is shaped as a secret is
cut out of them as they are put in (`programSaid`, `model/programSaid.ts`),
the key's name kept; DevHub's own sentence is never scrubbed as a whole, since
the word after a key's name may be all it has to say. Where one line of them is
quoted it is the one that says why, which `programWhy` (by `saidWhy`) picks
for every program: git's and Docker's reason comes first, marked
(`fatal:`, `error:`), with what to try after it, and ssh's comes last.

A command (`devhub`, `devhub --tell`) has no 「詳細をコピー」 and its reader no
log: `failureAnswer` answers a refusal in its `message`, and says of an error
nobody worded the same one sentence, with the program's words after it.

`model/refusal.guard.test.ts` refuses a plain error made with a sentence in
Japanese. It reads the source alone, so a sentence that comes from a call or
a variable is its writer's to throw as a `Refusal`.

## The notices hide themselves into the notification history

A toast stays up for `general.notice_seconds` (Settings ▸ 一般 ▸ 通知; `0` never
hides one) and then hides itself (`shell/toasts/autoHide.ts`); one that `stays`
(a sign-in waiting on the person) never does. The clock stops while the pointer
is on the toast, while the keyboard is in it, and while words in it are
selected; when the person moves away it runs on from where it stopped, with at
least two seconds left. Hiding is not resolving: a keyed entry stays open in the
history with its actions, so its 再試行 still works after the toast faded, and a
report under its key while it stands does not bring it back. Main's journal
hears an event leave with reason `timeout` or `person`, and a keyed entry close
with `resolved`.

## The notification history

What reached the screen as a toast is kept in the **notification history**
so one that hid before it was read can be found again. The OS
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
(`notification-history`): from the bell, and from `Cmd+Q Cmd+M`
(`open_notification_history`, 通知履歴… on the command line) all the same — the
popover points at the bell however it was opened. Opening it marks every
entry seen, so the bell's count goes. The request says `atBell`, and the picker,
in the same document as the title bar, draws itself under the bell
(`bellAnchor`) as a bubble: the popover's radius and elevation, its arrow on the
bell's middle, as wide as fits between the window's leading edge and just past
the bell. It is the
picker control all the same (the field, the arrows, Return, Escape), and the
layer under it is not dimmed (`isPopover` in `ipc/modals.ts`): it covers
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
model and goes to what draws from it. A _failure_ is an event and goes to the
one part of the document that draws failures. A _palette_ is neither: it is how
everything is painted, and it goes to all of DevHub's own pages, whether or not
there is a model behind them (`onTheme`, `ipc/page.ts`): the window's document,
and the Settings, Task Manager and Token Manager windows. A page left out of it
looks right until the theme changes, and only then stale.

Whether a page's window is the key one is told the same way, to each window's
own page (`onWindowKey`, `ipc/page.ts`; `main/shell/windowKey.ts`), and stands
as one attribute of its root (`data-window-not-key`, `shell/windowKey.ts`). It
is the window's focus and not the page's, which a built-in browser's page in
the same window also takes.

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

### テーマ: プレビュー…

The command line's **テーマ: プレビュー…** (`preview_color_theme`, command line only)
and Settings' 「テーマをプレビュー…」 open a picker of every theme that can be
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

**Environment**, for every new pane. Stated in the _global_ environment of the
tmux server that keeps each machine's PTYs: a new server is started with it (so
Scratch's very first pane has it), one an earlier DevHub left running is told
on bring-up, and every running server is told again with `set-environment -g`
when the theme changes. Panes already running keep the environment they started with.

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
object:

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
document the region (`WINDOW_CALLS.onPlaceKeyboard`), so an editor that was chosen
before it existed (a folder just opened, one on another machine) gets the
keys when it arrives rather than leaving them wherever they went while there
was nothing else.

The document puts its focus there (`shell/window/keyboard.ts`). Where in the
region: the element the person last had there, while it is still there and
drawn — what Chromium did for each page when every region was a page of its
own — else the region's home, the first drawn element marked
`data-focus-home` (a terminal's input, the Agent's composer) that is not
disabled, else the region itself: an Agent whose CLI did not start takes no
words, so its pane holds the keys and nothing is missed, from the moment its
composer is disabled with the keys in it, and its composer has
them once it takes words again. A surface that shows a failure, or that there is nothing yet, where its
content would be has its one answer as its home, ahead of both
(`data-focus-home="answer"`, `SurfaceState`): what was typed into under it takes
no key while it stands. So has an extension's page whose current region is a
web frame: the keys it is given are the frame's (`data-focus-home="frame"`,
`docs/extensions.md`). A browser tab's page is main's view, which the
document cannot focus: it asks main (`focusBrowserPage`). A region that was placed while it
was hidden (a hidden element takes no focus) takes the keys when it comes on
screen (`regionShown`).

**What is opened over a pane has its keys.** A picker, a dialog, a menu or the
command line takes the focus into the float layer, and no pane is expected to
have the keys while they are there: the check of a landed placement
(`keysHeld`, `shell/window/keyboard.ts`) misses nothing then. A picker, a
dialog and the command line keep them until they are answered, also when main
places the keyboard on the same region again (the window coming to the front);
placed on another region, the keys go there.

**A press in a frame.** What an `<iframe>` holds is a document of its own,
and a press in it is not the window's document's to hear: no `mousedown`, no
`focusin`. So the frame that has taken the focus is said as its element's
`focusin` (`frameFocused`), and the pane it is in becomes the focused one, and
main hears where the keys are, as after a press on anything else. One rule for
every frame DevHub draws: an extension's web frame, in a pane, in the Editor or
in a status item's card, and an HTML preview, in a conversation, its enlarged
view, a question, the Editor's Markdown preview or its hovers. (The diagrams
frame, `mermaid.ts`, is not shown and takes no press.) It is read when a
document says the focus moved: the window's own, as it loses it (`blur`), and
an extension's frame, as it gains or loses it, because the window hears nothing
of a move from one frame to another. An HTML preview runs no script and so says
nothing: a press that goes from one preview straight into another, with nothing
else pressed between, leaves the first one's pane the focused one.

A frame has the keys only by such a press, or as its page's home
(`data-focus-home="frame"`). A preview pressed once is not where the keyboard
goes when the person comes back to the conversation: that is the composer.

**Nothing takes the keyboard by appearing.** A conversation becoming able to
take input, an extension's page coming to the front, a failure's button, words
coming back to a composer, a question drawn after the last one was answered:
each asks one question first (`mayTakeFocus`), and
takes the focus only inside the region it already is in, or, when nothing has
it, in the region main placed. (A terminal's input says that it is drawn,
`homeShown`, and the placement lands in it or not.) Never from
another region, and never from a field someone is typing in, in its own region
either (a tab's address, while the page under it fails): the Space or Return
they were about to type would press what appeared. On a touch screen a field
never takes it by itself: its focus is the on-screen keyboard, over half the
page. What did not take the
keyboard is its region's home, so it has it as soon as the person comes there.
A question asks for more: the keys are nowhere at all, since the composer it
is drawn above may be being written in (`RequestCard.tsx`).

**A question that comes up by itself takes nothing the person was already
doing.** The folders an Agent waits to have trusted, a message an automatic
action is about to send, what an Agent, an extension or a language server asks,
a question that waited its turn behind another: the person did not put it up
just now, so the keys and the press they are in the middle of are for what was
there. It is drawn at once and has neither:

- **The keys** are its only once 500 ms have passed without one since it was
  drawn (`model/quiet.ts`, the one clock). Until then they go where they went
  (the composer, a terminal, a field), so the words are there too. A composition
  under way is a key that has not ended, and a person who is in another window
  is waited for. Three cases cannot leave the keys where they were, and drop
  them: a browser's page, which is a picture under a sheet; a question drawn on
  the answer of the one before it, whose keys were that one's; and keys on their
  way to what the person's act leads to (an Agent just started), which the
  question stands before.
- **A press** on it does nothing in its first 500 ms (`usePressGuard`), and one
  after that gives it the keys at once.

Main decides it in one place (`Modals`, `main/shell/modals.ts`), from the act
of the person's a question is of (`PersonsAct`, `main/questions/personsAct.ts`).
An act is taken where it is answered (a command, a button, a key), before
anything is waited for (`Questions.act`, `Modals.act`), and is theirs as long as
they pressed no key since. What is asked of it may come after a wait (what is in
the folder a close would delete, the containers that run, the profiles there are
to import from): theirs still, it has the keys at once; typed past, it waits as
anything else does, since what they typed was not for it. Answering a question
is an act too, so the next one of the same act is theirs again. Every question
says its act (`PersonQuestion.act`), or that it is nobody's; the types refuse one that
says neither, and the linter one that takes its act only as it asks. The document is told which one waits (`OpenModal.waits`), and what is in
it asks `useWaits`. What a page draws in itself is under the same clock
(`onceQuiet`): a conversation's card that takes the keys from the card before
it, and a failure's button. No question starts the keys on something a stray one
would answer with: the trust question starts on its list, where Space and
Return do nothing.

**One question per thing**, and none of what is gone. The person's own asked
again while it stands (`PersonQuestion.about`; a sheet's Agent or Workspace,
`subjectOf`) is that one: brought up to date in place, the window forward with
it and the keyboard its, and who asked second is told that it stands, so
nothing is done twice. What an Agent asks is each its own, since a command
waits for each. A question about panes goes with the last of them
(`Questions.panesLeft`), and one about an Agent or in a Workspace with it.

**No key acts behind one.** While a question has the keyboard
(`Modals.standsBefore`: not a list or a field the person opened) a key bound at
main's layer runs nothing: a sequence is taken, and a binding of one key is the
question's. The question moves once (`OpenModal.again`). One that waits for the
keyboard holds back nothing: the keys are still what they were.

A person who comes to a pane from another one is a different case: what waits
there was there first. `arrivingKeyboard` says it while the keyboard is placed
(not for a picker or a dialog in between, nor for a press in the Sidebar), and a
conversation then hands it to the card that waits (`agent-gui.md`, "Arriving at
an Agent that waits").

An Editor is one more such taker (`EditorController.mayTakeKeys`): its own steps — a
window made current, a write or a read landing, a file changed on disk —
move the focus among its own windows, its chrome and its command line, and
never out of another pane. Its current window is not where the keys are
(it stays on its window while a terminal beside it has them); the tree's
focused pane is.

Every move of the focus from one region to another is told back to main
(`WINDOW_CALLS.contentFocused`), which is where the keys' surface comes from
(`main/shell/keySurface.ts`). A move the document made because main placed
it is marked `placed`, and is not read as the person's choice.

`ShellWindow.placeKeyboardIn` is the only `webContents.focus()` call in
DevHub. It declines while any other window is in front — another app, the
Settings window, an undocked Web Inspector — because seven callers reach it
that are not a person asking DevHub to come forward. The one place DevHub
comes to the front is `raise`, called only from paths that carry a person's
intent (**What the person asked for is in front of them**, below).

**A press on nothing that takes keys moves none.** A press on a
conversation's empty ground, on the title bar, on a button there or on a
notice's × leaves the focus on something no word can be typed into. So once
it is released (a drag, a Sidebar row's say, ends it too), the keys go back where main placed them (`pressReleased`,
`shell/window/keyboard.ts`): the composer, the terminal, the web page, the
Editor. They go to the pane's home even where a button had them last there,
one pressed just now included, since a button takes no word; another field
that had them (a search) has them again. A walk by the keyboard is not
touched by this: a pane left on a button by keys comes back to it. Words the
press selected stay selected, and `Cmd+C` copies them; what it opened (a
menu, a card, a dialog) keeps the keys: its trigger carries `aria-haspopup`,
as every such trigger must, and a disclosure, which opens words in place,
carries `aria-expanded` alone and gives them up. It is not done at
the first key typed instead, which would leave the press alone altogether:
with no field focused the system's input method is off, so the first key of
a word in Japanese would arrive as a bare letter.

**The Sidebar holds the keys only when it was asked for.** Whether the
keyboard is in the Sidebar is one fact (`KeyboardPlace.inSidebar`,
`main/shell/keyboardPlace.ts`, set by `focus_sidebar` alone and cleared by
`focusSurface`), and the window
keeps the keys where that fact and the selection say — level, not on an
edge one handler has to remember to send. A press in the Sidebar focuses
what it lands on, as a press in any document does, and a click beside a row,
on a heading or in the empty column would leave the keys in a column nobody is
walking. So once a press in the Sidebar is released,
the document puts the keys back where main placed them (`pressReleased`):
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
buttons: `devhub FILE` from a terminal pane
that had the keys lands them in the Editor once its page is there, whether
or not the page existed before.

Selecting a row in the Sidebar is the one thing that means two different things,
and which it means is on the event. **A pointer selection hands the keyboard
over**: somebody clicked a row — expanded or on the rail — and what they want
next is the thing they clicked, so the Sidebar asks for the surface and
`keyboardChild` answers with the editor or with the Agent's terminal. **A
keyboard selection stays**: somebody is standing in the Sidebar after
`focus_sidebar` (the command line), and Return there
chooses a row without leaving the list, because the
next ↓ has to still be a ↓. It is read off the activation — a click raised by a
pointer carries a `detail` of at least one, and a focused button activated from
the keyboard carries zero — rather than kept as a flag one handler sets and
another clears. Both go through `focusSurface`, the same door Escape uses, and
the ask is sent after the selection has been applied, because which child the
keys belong to is a function of the selection.

**A move made from the keyboard lands the keyboard in what it chose.** Every
chord that goes somewhere — a digit, `n`/`p`, `Cmd+]`/`Cmd+[`, `}`/`{`,
`)`/`(`, `e`, `Cmd+J`, `Cmd+Shift+J`, `Shift+O` — goes through one door,
`KeyboardPlace.arrive`: the
move is made, and the keyboard is placed on the new selection, out of the
Sidebar too if that is where the chord was typed. A chord typed in the Sidebar
is not the Sidebar's own Return: were the keys kept there, they would be on a
row no longer selected. The arrival is placed even when the move changed nothing (`Cmd+Q 0`
from the Sidebar with Scratch already selected is still somebody asking to be
in Scratch). An answer to a question is the same kind of move: a row chosen in
Go to, and every way of opening a folder (`openFolder`), land in what was
chosen rather than back in the Sidebar the question was asked from.

Go to opens on where the person most likely wants to be: the Agents that wait
for them (one that asks, then one that finished unseen), then the places they
were in, the latest first (`ModelSnapshot.visited`, read from the history Back
and Forward go through), then the rest in the Sidebar's order, and last the
place they are in. The order is the one it opened with, so no row moves while
the list is up; typed words rank by how well a row matches, as in any list.

A close typed from the keyboard (`X`, `Shift+W`) is a move too, and it lands
where the close repairs the selection to. The keyboard leaves the Sidebar
when the chord is typed rather than when the close lands, because a close is
not over in one call: one that asks is answered on the sheet, which puts the
keys on the surface, and one that does not must end in the same place.

Opening a folder is choosing it, new or not — the model's `open_folder`
selects the Workspace it adds exactly as it selects one that was already open.

Where a DevHub change lost the focus, the change puts it back itself. Notices
never take the keys; the notification history is a question like the others,
which hands them back as every question does.

**`Cmd+]` and `Cmd+[` (after the prefix) step from the tab you are on.** Every
tab stands on its own row of the tab order — the list `n`/`p` walk from the Sidebar and a Workspace's close lands by,
built by one function (`tabOrder` in `model/sidebarOrder.ts`, found in by
`tabPosition`) — and
`Cmd+]` (`Cmd+[`) walks forward (back) from there to the first Agent, wrapping. From
an Agent that is the next Agent; from an editor, Scratch or a Workspace with
no Agents it is the first Agent under that row, so from alpha's
editor `Cmd+]` is alpha's first Agent and `Cmd+[` the last Agent above alpha.

A place on screen that is no row of the list walked (the Orchestrator row and
the other tabs of its Workspace, a Workspace that is the orchestrator's alone
for `)`/`(`, one drawn nowhere until it is closed) stands outside
it, between its last row and its first: a step forward is the first row, a
step back the last. There is a step from everywhere, because whether each
command would do something now is asked of all of them whenever a command line
runs or opens, and the title bar's buttons are command lines: a step refused
there would refuse every one of them, Back included.

## What the person asked for is in front of them

A command can be given with this window out of sight: a key works in the
Settings window, the Task Manager and the Token Manager too, those have buttons
of their own, and the menu bar is there with this window behind another,
minimised or put away. What it then asks or answers is in this window.

**The window comes forward where such a thing is put up**
(`ShellWindow.comeForward`), and no command says so itself:

- **A sheet** (`Modals.openModal`): `SHEETS` (`main/shell/modals.ts`) says
  of every kind whether a press opens it there and then, or it asks something
  and is given the act it is of.
- **A question** (`Questions`), by the act it is of, whoever asks: the person's,
  still theirs, or nobody's.
- **A notice that is the answer** (`Notices.answer`): what a command came to
  when nothing else shows it (`'devhub'` is on the PATH), or why it did not run.
- **The command line** a key opens, which the document draws.

**Nothing else does.** What DevHub or an Agent puts up by itself waits in the
window and notifies as it does (`systemNotifications.ts`): the act was not the
person's, and the keys they are typing are for something else.

**Only while DevHub is the app in front.** An answer may take its time — a
folder on another machine is looked at before the question — and the person may
be in another app by then. The window stays where it is, and **the system tells
them of it, as it does of an Agent's question** (`comeForward`'s `away`,
`systemNotifications.ts`): under the same setting (`[general]
notify_on_idle`), after the same 1.5 s, and a click on it brings the window
forward.

- **A question or a sheet that asks something** is told by its heading
  (「答えを待っています: 「alpha」を閉じますか？」). It stands in the window until it is
  answered.
- **A failure of their act** (`Notices.answer`) is told in the notice's own
  words, masked as the notice is. A notice leaves the screen when its time is
  up, so the click puts it back.
- **Nothing is told of the rest**: a list or a field a key opened, an answer
  that something came about, and any other notice (`Notices.report`). Those
  wait in the window or in the notification history.

A dialog of the system's own (the keychain's) is another app in front for as
long as it stands, and what is asked behind it comes up as it closes. So the
window is looked at once more after the 1.5 s: in front by then, nothing is
told; another of DevHub's windows in front, this one comes forward.

## Chords are answered in main

A chord is a binding of the one key table (`keybindings.md`) whose keys
are a sequence: `Cmd+Q` is no prefix setting but the first key of the
`<D-q>…` bindings, and changing or removing one is changing a binding.

`keyboard.ts` installs `before-input-event` on every WebContents DevHub owns,
through `app.on("web-contents-created")`. That is the only place a chord can
work: it sits in front of every surface, and a completed chord is
`preventDefault`ed there so its keys never reach the surface underneath.

So after the prefix the keyboard has to be in a WebContents. It always is:
the window's one document holds it, or a browser tab's page does, and the
page's `before-input-event` feeds the same router. A move of the keyboard while a chord is armed is a move of the
document's own focus, or between the document and a page, and neither
takes the chord's keys anywhere the router does not see. A key in no
WebContents goes to the menu bar; there is no second road for chords through
menu accelerators. The one accelerator the menu registers is no chord: full
screen's own, F11 on Linux. It is only for a key no surface has taken: in the
Editor and in a terminal F11 is theirs, as every key but a chord's is, and the
menu's item is the way to full screen there.

It is not in front of an input method. On macOS Chromium hands a key to the
input method first (`interpretKeyEvents:`), and a key the input method takes
comes back as a process key that is never raised as `before-input-event` — with
Japanese input on, the second stroke of a chord would become preedit and DevHub
would never see it. The prefix is Command-modified, which input methods leave
alone, so it always arrives; what DevHub does with that moment is take the
input method out of the way. While a chord is armed the input source is an
ASCII-capable one (`chordInputSource.ts`). It is not put back when the chord is
over: that would turn the input method on again at moments the person did not
ask for (after a chord that moved the focus somewhere else), and they turn it on
themselves when they want it, as after any other shortcut.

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
`focus_sidebar` is a plain placement of the keyboard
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
pages a pane may show again. Once something is typed the Workspace's files
are in the list too, beneath those rows: the Editor's file list, listed at
the first letter and ranked as there (`QuickPickRequestWire.files`), and one
taken opens in an Editor window. What is made lands where the picker was asked
for, and is placed, moved, closed and kept across a restart as any pane is.

**Each subject is a region of its own, at its live place.** The tree's
own region (`tree`, `shell/pane/PaneApp.tsx`) draws only the tree's UI —
its strip, its seams, a dimmed place's placeholder, the mark on the place
with the keys — and paints nothing under its places. Every subject is a
`page` region (`PageApp.tsx`) laid at the rectangle of its place
(`pageRegions`, `windowRegions`); a subject shown at several places is drawn
at its one live place, and every other is a placeholder that takes the
rendering back when pressed. The Workspace's Editor is its own `editor`
region, laid at its place the same way. A browser pane's region is the
pane's, not a tab's (`regionPage`): it draws the pane's tab strip and
toolbar, which stay as the pane shows another tab, and leaves its page slot
empty: main lays the tab's view over that slot. While the page is a still, the
still is drawn in the layer under every region, and the tree's region and the
browser pane's region take no pointer there (`window/document.css`).

**Where a page goes** is the tree's one rule (`TreeLayout.show`): where it is
shown already, its rendering taken if that place was dimmed; else a new place
right of the pane with the keys, or a new tab when nothing is laid out (the
group chat takes a tab of its own instead, `ownTab`). It never
goes in place of a pane's page: a page mounted in a pane is never replaced
(only a browser view shows another of its own web tabs;
[decisions/layout.md](decisions/layout.md), "A pane's page is never
replaced"). Every way of showing one asks it
(`PagesShown.showWorkspacePage`: a file opened by `devhub <file>` or
`--wait`, a link, an extension's `editor.open` with `reveal` or `pages.show`,
`show_terminal`, `show_browser`, `show_editor`, `show_group` and
`show_page:<owner/repo>`). The Orchestrator row's Workspace is shown the same
way, in its ordinary tabs beside its locked one.

**A seam is a divider** (`PaneSeam.tsx`): the whole gap the layout leaves
between two panes. Dragging it says the sizes the pointer asks for
(`previewLayout({ dividing })`), laid by the rule that lays the committed
tree (`layoutShares.ts`, `sized`), and letting go tells main the sizes as they
were drawn (`paneDivide`): what is let go is what was on screen. The preview
stays until the frame main's own arrangement is drawn in (`previewUntil`),
the Sidebar's width likewise, so no frame shows the size from before the
drag.

**The keyboard.** `LayoutState.keyboard` is the Sidebar, the focused
page or the picker (`KeyboardHalf`); `keyboardChild` gives the keys to
the region of the place with them, and to the tree's own region while that
subject's region is not in the window yet (the Editor made on demand).
Moving between panes is `pane go` by direction; in the tree, `Cmd+Q X`
closes the focused pane, `Cmd+Q R` renames the tab and `Cmd+Q N`/`P` walk
the tabs, whatever the tab holds, an Agent too; with the keys in the Sidebar
they are the selected row's.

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

A tree in the document has its pages with it (each terminal, Agent, browser pane
and group chat at its pane, the page host, the Editor), so the DOM and the pty
host's views would grow with every Workspace open. **One rule holds for every
per-Workspace page** (`main/shell/livePages.ts`): the pages live for the
Workspace on screen and the others shown most recently, `LIVE_WORKSPACES` in
all; every other Workspace's are discarded, and made again when it is shown.
`PagePublication` (`main/shell/pagePublication.ts`) follows the rule as it tells
the window the arrangement.

- **What is discarded**: its tree's regions (`WorkspaceTree.discarded`:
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
  document started over has only main's facts.
- **An extension's page is not discarded** with its Workspace
  (`DISCARD_KEEPS`): its frames hold what only the extension knows, and the
  extension API has no way to save and restore it (`Storage` is the
  extension's, not a page's view). Its region and its Workspace's page host
  stay while its pane does, what it draws hidden in the document since it was
  first shown; everything else of the Workspace goes. A
  contract for it (a page saying its state as it goes and given it back as
  it opens) would be the extension API's next step if these pages are
  found to cost.
- **Coming back** to a discarded Workspace lays its tree in the same frame
  the document foresees the move in (`#foresee`: a tree on screen is laid
  whatever `discarded` says); its terminals attach again, its Editor is made
  again as `:restart` makes it. The Editor that went stopped hearing the
  tree and its slots as its region went (`mountEditor`'s stop), so the
  slots laid again are the new one's alone.

Measured with `test/perf/navigation.mjs --busy` (Xvfb, 4 CPUs, the window at
rest after every Workspace was shown once): 1693 DOM nodes with one Workspace,
2222 with 8 more and 3374 with 24 more, most of what still grows being their
Sidebar rows. Switching to a Workspace shown recently costs nothing extra (its
tree is still there); to one whose pages were discarded takes 67 ms to settle,
its first frame 17 ms. The compositing cost of the hidden regions on macOS's GPU
is not measured.

## Every command, by name: `Cmd+Q :`

`Cmd+Q :` opens the command line (`open_command_line`), described with its
grammar in [keybindings.md](keybindings.md) "The command line". It names the
command registry (`model/commands.ts`): every command there has an id, a
label, a category (`Navigate`, `View`, `Workspace`, `Agent`, `DevHub`) and
what it `needs`, and the line's completion shows each by its id with
`Category: Label` and the keys actually in effect, so a rebound key reads as
the person's own. A command may be command line only — no default key — when
it already has a gesture elsewhere or is rare; those are named in one list
(`LINE_ONLY_COMMANDS`): `focus_sidebar`, `open_log`, `open_recently_closed`,
`preview_color_theme`, `install_cli` and the like. Of those, what a person
looks for by sight has a row in the menu bar (`main/shell/menu.ts`):
最近閉じた項目… and the import from Chrome or Edge in ファイル, Task Manager and
Token Manager in ウインドウ, the install of the `devhub` command in DevHub. A
rare act has only the line.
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
(`COMMAND_RUN_CALLS`), which reads it with the interpreter
(`readLine`) and runs the command by its name (`runNamedCommand` in
`keyboard.ts`) — the same path a completed chord takes, to the one table of what
each command does (`chordHost.ts`) — so the line and the keys cannot disagree
about what a command does.

## The terminal zoom keys

`Cmd+-`, `Cmd+Shift+-` and `Cmd+Shift+0` (and `Cmd+0`, below) zoom the Agent
panes: one step smaller, one step larger, and back to the size the settings
name. They are bindings of the one table (`keybindings.md`) like any other:
`terminal_zoom_out`, `terminal_zoom_in` and `terminal_zoom_reset`, bound in
the places that are the Agents' and the terminals' (`agents`, `terminal`) and nowhere else, so they take nothing from any other surface.

A modal is not an exception to that, it is an instance of it — a question
that has the keyboard (`Modals.isAsking`) holds it, so the keystroke arrives from the picker's
region and matches nothing. Main asks its own picker once more before
acting, because whether a question is up is main's fact and not one to
infer from a URL, and a key it declines is left alone rather than swallowed.

**Matched by the character**, as every binding is. Shift and the key
printed `-` is `_` on a US keyboard and `=` on a JIS one, so "larger" is
bound on `<D-_>`, `<D-=>` and `<D-+>`, and "back" on `<D-0>` and `<D-)>`:
the key the person is looking at, on either layout.

Plain `Cmd+0` is a reset too: a terminal sends nothing for a chord with Command
in it (`controlKeys.ts`) and neither does a composer, so it takes nothing from
them.

**The zoom is a scale, and it lives in main.** It is a percentage on a
ladder — 67, 75, 80, 90, 100, 110, 125, 150, 175, 200 — kept in DevHub's own
state file (`terminal.zoom_percent`) because `settings.toml`
is the person's file and DevHub does not write it. Editing the setting
therefore moves the zoomed size with it, and reset is `100` — there is no copy
of the base anywhere to go stale. The ends of the ladder are the clamp: at the
default 13 px it reaches 8.7 to 26 px. `model/terminalZoom.ts` holds the ladder.

**Applied as CSS `zoom` on the regions that draw the Agent panes**, every
terminal's and the conversations' (`.region-zoomed` in `window/document.css`,
`window/Region.tsx`), from the appearance's `terminalZoom`. Not
`webContents.setZoomFactor`: that would zoom the whole document. A scale is
uniform: the font stays its CSS size and every length is the unzoomed one, laid
out on `zoom` times the device pixels, where growing the font alone would leave
the rows, paddings, badges and frames at their pixel sizes. A terminal draws at
the screen's density times the zoom, measures its cell again when either moves,
and refits, so its PTY is told the cells the region now holds. Boxes, the
pointer and the wheel are in the window's pixels and a cell in the region's, so
the two meet only through the zoom between them (`shell/cssZoom.ts`). The same
goes for everything else a zoomed region draws: a box or a drag that ends up in
a style's length or a scroll offset is first told in the region's pixels
(`ownBox`, `ownPixels`), and a share of the window's height is a share of
`--window-height`, never of `vh`, which is zoomed too. The zoom is on an
element inside the region, so the region keeps its place in the window; what
crosses between the page and main in its own coordinates is scaled at the
boundary (a context menu's point). The Sidebar and every other region stay at
100 %. A badge says the new percentage for a moment (`shell/zoomIndicator.ts`).

## The window's title

The window's name says what is being worked on, for anyone — or any time
tracker — reading window titles: the element, the Workspace, then DevHub
(`model/windowTitles.ts` is the rule, `main/shell/shellTitle.ts` collects its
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
  「`owner/name` の Issue」. Otherwise the number is bare.
- **No Issue known, no number:** a branch that names none, an Issue still
  being read (「#N を読み込み中」) or unavailable, and a Workspace that is not a
  GitHub repository have the name alone.
- It is read off the same projection as the row
  (`WorkspaceRepository`), and the title is recomposed whenever that
  projection is published, so switching branches renames the window as soon
  as the row changes. The Orchestrator screen names the Workspace of the
  task at work first in the plan the same way, whatever its pane shows
  ([orchestrator.md](orchestrator.md)).

## Back and Forward

The window keeps a browser's history of the places it has shown, and the title
bar draws Back and Forward beside the Sidebar button. Links and escalations are
in it, and going back from an escalation is as it is in a browser.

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

| What happened                                                                                                                                                                                                                                                                                                                                                                                       | Recorded?                                                |
| --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------- |
| going there on purpose: a click on a `devhub:` link's chip (in a conversation, an escalation's thread, the board), a click on a Sidebar row, `Cmd+Q F`'s picker, the Go to picker (`Cmd+Q G`), `Cmd+Q 0`–`9`, a command chosen in the command line, `Cmd+Q Cmd+Shift+J` and `Cmd+Q Shift+O` (both ways), a new Agent, `devhub --tell focus`, Enter or a click on a not-running editor's placeholder | yes, at once                                             |
| on the Orchestrator pane: an escalation opened (a card clicked, Enter on the board, a `devhub:escalation` link), a file opened in the row's Workspace's Editor (a path in a task or an escalation that no open Workspace holds)                                                                                                                                                                     | yes, at once                                             |
| a key typed into the place (not a chord's strokes, not a modifier alone, not Back or Forward's own keys), a press or a scroll in it                                                                                                                                                                                                                                                                 | yes, at the first one                                    |
| `Cmd+Q N`/`P` (stepping past places), the Sidebar walked from the keyboard (its Return included), a selection repaired after a close or an exit, a command line that does not take focus, an Agent finishing                                                                                                                                                                                        | no                                                       |
| a tab chosen on the Orchestrator pane, an escalation that left the board while it was read                                                                                                                                                                                                                                                                                                          | written over the entry on screen, as `replaceState` does |
| Back and Forward themselves (the arrows, keys, side buttons, swipes)                                                                                                                                                                                                                                                                                                                                | no                                                       |
| a node's popover opened, moved or closed on the diagram — the state of the entry on screen, not a place (`placeView`): written into that entry (`NavigationHistory.keep`), so Back and Forward bring the entry back with it open, and Back with one open closes it and moves nothing else                                                                                                           | no — the entry on screen is written, Forward kept        |

"In it" means its regions: the Agents' conversations, a group's chat, the Orchestrator's screen, a terminal, an extension's page and a browser
tab's page — `isDestinationSurface` in `historyKeys.ts`. The Sidebar is choosing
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
  Agent or Workspace, an Agent that another place shows now (in its parent's
  conversation, or on the Orchestrator row: `AppModel.shownAs`), an escalation
  deleted from the board (main tells the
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

The model holds the history and which view is open; the pane draws the
snapshot's `orchestratorView` and keeps no copy of it. A card clicked tells
the model (`show_orchestrator_view`, `reason: "explicit"`), and the document
draws what was asked for over the snapshot in the frame of the click
(`DocumentModel.foresee`) until the model has answered, so no input waits for
a round trip. On the phone the address is the view, and a popover is the state
of the address's entry (`web/router.ts`): never a step of the browser's
history, and there again after a reload or Back. A `devhub:escalation` link is one intent: the Orchestrator row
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
- **A Workspace's tabs and panes** are its own arrangement inside one place;
  they are not in DevHub's history.
- **Settings, the Task Manager and the Token Manager** are windows, not pages of this one.

### Keys, buttons, gestures and motion

- `Cmd+Q ,`/`Cmd+Q .`, the chords, from anywhere — the only keys. A key of
  DevHub's that is not the page's own is after the prefix, so `Cmd+[`/`Cmd+]`
  and `Alt+Left`/`Alt+Right` are the page's: a terminal program's, the
  Editor's, a browser tab's own Back (`docs/browser.md`), a shell's word
  motion (`docs/keybindings.md`, "Only the prefix").
- The mouse's buttons 4 and 5 (`shell/historyButtons.ts`), the trackpad's three-finger swipe on macOS (`swipe`, when
  the system is set to it), and the title bar's arrows. Over the board they are
  the window's Back and Forward too, which walk the pane's places: the board has
  no history of its own.
- All of them are one road in main (`KeyboardPlace.navigateHistory`): declined
  while a question is up, a lightbox closed instead, and the keyboard goes to
  what the move lands on. Whose history a gesture means is said by one rule
  (`historyOwner`): a browser pane's is its tab's own, and everywhere else it
  is the window's. A side button is over a region (`walkHistory`); a swipe
  does not say where it was, so it is the region with the keyboard
  (`ShellWindow.focusedRegion`). With the title bar hidden there are no arrows,
  and everything else still works.

**Motion**: on the Orchestrator pane the move is the stack's own slide
(`orchestratorScreen.css`, [`motion.md`](motion.md)), run by direction: opening and
Forward onto an escalation push it in from the trailing edge; Back and the ‹
pop it off to the trailing edge; Back _onto_ an escalation (the board was
reached from it) pushes it in from the leading edge, and Forward onto the
board pops it off to the leading edge (`data-arrived`). Transform and opacity
only, `--motion-slow` each way; under Reduce Motion the page that comes or
goes fades in its place. A move between Agents and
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
region in either. Nothing else in the document declares one: a control inside a drag
rectangle is a control nobody can press, because the region takes the mouse
first.

Where a region is shown over the strip, the region opts out (`no-drag`) —
by an empty element of its own at `inset: 0` (`.region-no-drag`,
`window/Region.tsx`), never on the region itself. `-webkit-app-region` is
inherited, and since Electron 44 a descendant's unclipped box counts where
an `overflow` clips it ([electron/electron#55476](https://github.com/electron/electron/issues/55476)):
a region that said `no-drag` had every row of its scrolled lists say it over
the title bar above it, and the window could not be moved by the bar (seen
after moving the window to another display, which lays the page
out again). `test/titleBar/drag-band-under-electron.mjs` reads Electron's own
hit-test region (`ELECTRON_DEBUG_DRAGGABLE_REGIONS`) with every region
scrolled. To see the regions on a Mac, run DevHub from source with that
variable set: Electron paints them over the window (red) and logs every
change; a packaged app ignores it.

## A row's tooltip

A row has no `title=`: a native tooltip is drawn by the system from an attribute
and cannot hold a link or a copy button, and the row that most needs one is on
the collapsed rail. `RowTooltip.tsx` says what to show
and where — as soon as the pointer is on a row (`HOVER_DELAY_MS`) and as soon as
the keyboard reaches one, one tooltip for the whole tree — by the row's
rectangle in the window (`tooltipState.ts`). The box is
`tooltip/TooltipApp.tsx`, drawn over everything (`--z-tooltip`) and against the
_window_, not the Sidebar's column, so the sentence runs out over the editor the
way a tooltip is supposed to — over a browser's page too, which is a still while
the tooltip shows (`docs/browser.md`, "What is over a page").

Where it then goes is `windowLayout.ts`'s `tooltipRect`: the side the row
prefers, flipped to the other side of the anchor when that one has no room,
and clamped to the window last. It flips rather than narrows — one rectangle
with one width, because one narrowed to fit wraps its sentence into a ribbon.
The box measures its border box on every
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
  (「~/src/widget-tooltips（ワークツリー元: ~/src/widget）」) — each path with a quiet
  copy button **inline right after it**, in the text like a character: sized
  in `em`, it follows the path's last character (held to it with `nowrap`, so a
  wrap never leaves it alone at the start of a line) and wraps with the words,
  the worktree's inside the bracket (`qualifierCopyAfter`). It copies the
  absolute path through main (`writeClipboard`) and shows a check for a
  second; the branch; the Issue
  (number and title as a link to it, Projects behind their own mark, and
  「`owner/name` の Issue」 when it is numbered in another repository); the pull
  request (a link to it) with its conversations and CI; 「#N を読み込み中」 while the
  Issue is being read; 「使用不可: …」 when it could not be; that the
  Workspace is being opened (its worktree made, another git in the same clone
  waited for), or why it could not be; and 「閉じる処理を再試行: …」 with
  why the last close stopped. One line per fact. What × would do is
  not described: its accessible name says it.
- **An Agent row** — its leading text behind its status mark, what a named
  Agent is doing, why a stop failed, once one did, and its prompt
  cache (warm or cold, time left, hit rate, the auto-compact due; see
  [agent-gui.md](agent-gui.md)).
- **The usage limits** — every window per CLI as a bar, its reset, when it was
  read or since when it could not be, and notes.

What has none: every mark, glyph and button inside a row — the Issue and pull
request marks, the unavailable and dev-container marks, the reading spinner,
the status marks, +, × and stop — and the controls outside rows (assigning an
Issue, the picker). The pointer on anything inside a row is the pointer on the
row,
and raises the row's tooltip. New Agent's reason for being off or needing
attention is in its accessible name (`createAgentCaveat`, `rowParts.tsx`) and on
no hover.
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
a network service; then one renderer per browser tab's site, the Settings, Task Manager and Token Manager windows only while they
are open, one renderer for the diagrams frame once a conversation has drawn
a Mermaid diagram, and the extension hosts. The terminal panes, the
Agents, the Workspaces' trees, the Editors, the notices, the tooltip and the
questions are regions of the one document, not a renderer each. At idle with one
Workspace and its terminal, an isolated instance is 11 processes (one renderer,
1.1 GB); with a GUI Agent on screen, 12.
