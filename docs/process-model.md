# DevHub's processes: what runs where, and what keeps the keys waiting

When DevHub's main process is busy, everything answers late: the OS delivers
every key of every surface to main's thread. So **main does windows, menus and
the least routing it can**, the real work runs in other processes, and the hot
data paths — terminal bytes, Agent transcripts — do not go through main. Why
each process is where it is, with what was measured:
[decisions/processes.md](decisions/processes.md).

## What runs where

- **main** (Electron's browser process): the windows, the menus, which region of
  the window's document has the keyboard; the chord layer (`shell/keyboard.ts`);
  the model and the arrangement; which PTY a terminal surface shows and who owns
  which view, told only when a view starts or ends (`terminal/service.ts`,
  `surfaces.ts`, `attachments.ts`); the rounds that ask tmux about the Agents and
  the terminals (`shell/agentRounds.ts`, `terminalActivityLoop.ts`); the Editor's
  files and sessions on each Workspace's machine (`editorHost/`); a proxy per GUI
  Agent's conversation (`agentEngine/client.ts`); `state.json` and DevHub's other
  files ([state-files.md](state-files.md)); the Orchestrator; repository status,
  usage readers, Task Manager's sampling, the `devhub` command's socket, voice,
  the phone's page.
- **the process host** (utility process, `main/processHost/`): starts every child
  main runs: each bounded command — tmux, git, ssh, the GUI Agents' host scripts,
  and any other program run to its end (`gh`, `pip`, `npm`, `ps`, `security`:
  `terminal/programRun.ts`, always with a time limit) —
  and each long-lived stream (a remote Agent's journal, an extension host on
  another machine), its bytes sent to the process that reads them over a port of
  their own. A program run for its answer, by this host or by main itself (the
  login shell asked for its environment, `op`), ends with the process that
  started it, and with it all it started, quit or killed: one small `sh` beside
  each such process ends them once its pipe does (`terminal/endsWithOwner.ts`).
- **the pty host** (utility process, `main/ptyHost/`): every terminal shown is a
  view of one PTY here, with its engine (libghostty-vt), fed from its machine's
  one stream (a `tmux -C` control client per machine) and drawn directly to the
  page over the page's `MessagePort` ([terminal-mode.md](terminal-mode.md)).
- **the conversation engine** (utility process, `main/agentEngine/`): every GUI
  Agent's conversation: the journal followed, the protocol adapter, the fold, the
  held messages, the usage-limit and cache keepers; the snapshot and the events
  to the page over its `MessagePort`.
- **the UI host** (utility process): the extension host program with `--ui`, one
  for DevHub, started with the first Workspace's extension hosts and kept until
  DevHub quits; the **broker** in it is what every call of every extension part
  goes through ([extensions.md](extensions.md), "Hosts and the one
  RPC", "The broker").
- **the UI part runner** (a hidden renderer, `main/extensions/uiRunner.ts`): the
  extensions' `ui` parts, a Worker each, sandboxed, with no network and no
  permission; made at the first `ui` part.
- **a `browser run` script's page** (a hidden renderer,
  `main/browser/scriptPage.ts`): an Agent's script, in the same kind of sandboxed
  page (`main/sandboxedPage.ts`), one for each run and gone with it.
- **the window's document** (one renderer per main window): everything the window
  shows but the browser tabs' pages ([window-and-pages.md](window-and-pages.md)).
  Its workers render the conversations' Markdown, formulas and colours
  (`conversation/render/`) and run Monaco's language work; Mermaid draws in a
  frame that is a process of its own. Each browser tab's page is a view of main's
  with a renderer of its own ([browser.md](browser.md)). The Settings, Task
  Manager and Token Manager windows are each a renderer.
- **outside Electron**: DevHub's tmux server on each machine, which keeps every
  PTY and every GUI Agent's host alive when DevHub is not running; the Agents'
  CLIs; each Workspace's **machine and toolchain hosts** (the extension host
  program with `--machine`/`--toolchain`, one process for both without a
  container) and, under them, one process per `machine`/`toolchain` part of an
  extension (`src/extensionHost/parts/`).

### The data paths

- **A key.** The OS delivers it to the browser process's UI thread — main's
  thread, which is also Node's — where `before-input-event` runs DevHub's
  chord router synchronously, and only then is it forwarded to the renderer.
  A key waits for main whatever surface it is for. This is Chromium's input
  routing, not only DevHub's handler: removing the handler would save a JS call
  per key, not the hop.
- **A key in a terminal.** page → its port → the pty host → the machine's control
  client → tmux → the program; its echo: tmux's `%output` → the PTY's engine in
  the pty host → the changed rows on the port → the page's painter. Main is on
  none of it. Attaching and detaching are requests to main, which resolves the
  PTY and keeps who owns which view. A PTY nobody watches sends nothing.
- **A GUI Agent.** CLI → `out` (the journal) → `tail` → the conversation
  engine reads lines → adapter → fold (`TranscriptFold`) → events, batched per
  turn of the engine's loop → the window's document over its port → folded
  there → React, each settled block's Markdown and code drawn by the render
  workers. Main is told the conversation's facts (status, activity, session, MCP
  servers) when they change. The person's words: page → main (`invoke`) →
  engine → the host's script → the CLI's stdin.
- **A GUI Agent on another machine.** The same journal, read by a stream the
  process host starts on that machine (through the host's one ssh session,
  [remote-ssh.md](remote-ssh.md), "One session for every command: the hub"), its
  bytes sent to the engine over the stream's port. Main composes the command and
  is told how the stream ended, but sees none of its bytes. The writes are main's
  commands, through the process host.
- **State.** Every model change asks for a save; a save serialises the
  whole model and fsyncs on main.

### What keeps the idle cost down

- **Blind polls slow down while nobody is looking.** One rule
  (`main/shell/pollCadence.ts`, `stretchFactor`) multiplies the interval of every
  loop that can only ask: ×1 with a DevHub window focused, ×3 unfocused, ×10 with
  every window hidden or minimised or the machine idle, twice that on battery
  while not in front. `presence.ts` tells it Electron's facts. On it: the Agent
  and terminal rounds, repository status, the Orchestrator's GitHub polls. A
  reaction to something known to have changed, a deadline and a rate limit's
  wait are never stretched, and coming back runs at once every poll whose own
  interval has passed.
- **The document draws only what changed.** A snapshot is shared with the last one
  where equal (`shell/model/sharedStructure.ts`), so a Sidebar row whose facts
  did not move is not drawn again; one that says what the last one said is not
  sent.
- **What is not shown is not drawn.** A hidden conversation folds its events and
  publishes nothing; a hidden terminal's PTY is not watched; a Workspace not
  shown lately has no pages in the document (`main/shell/livePages.ts`).

## Quitting

Every way out of DevHub — the menu's Quit, Command-Q, SIGINT/SIGTERM
(`shell/quitTrace.ts`), the coordinator's `detach` — is `app.quit()`, which
is `before-quit`, which is the one shutdown (`shell/lifecycle.ts`). Its one
handler (`answerQuits`) is there before Electron is ready, so no moment of
DevHub's life has another. It refuses Electron's own quit every time, a second
quit included (it joins the shutdown under way); Electron's would close the
windows under it.
The shutdown is ordered, run once, and bounded: the `stopping` steps are waited
for 3 s and the `stopped` ones 1 s, and past that the rest are begun, in the same
order, without waiting, so its last step is reached either way. Then the files of
DevHub's own that memory is ahead of are written (`flushUnwrittenFiles`,
[state-files.md](state-files.md)), whether the shutdown ended or ran past its
deadline, and `app.exit(0)`.

| Phase      | Step                                          | What                                                                                                                                                                                                                                                                                                                |
| ---------- | --------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `stopping` | the start's step under way                    | only while DevHub starts (below): waited for, before anything is stopped                                                                                                                                                                                                                                            |
|            | close the control socket and the phone's page | nothing new from outside; open connections (an EDITOR's `--wait`) are not waited for                                                                                                                                                                                                                                |
|            | stop the work                                 | GitHub calls, settings watchers, reconnections, the sweep, sign-ins, the Orchestrator (`dispose`: passes, timers, forks; its task store written, and from then on written as each change is made), the agent and terminal rounds, wake, scratch, repository status, the GitHub source, usage readers, the key probe |
|            | write the clean-quit flag                     | `shutdown.clean` in `state.json`, first: the person asked to quit                                                                                                                                                                                                                                                   |
|            | write the Editor pages' changes               | asked of the pages, which is why they are still served                                                                                                                                                                                                                                                              |
|            | save the Settings window's changes            | its page closes it once they are saved; one the file cannot take (it does not read, or a change made outside DevHub waits) is named on the log and lost                                                                                                                                                             |
|            | write the token usage                         |                                                                                                                                                                                                                                                                                                                     |
|            | let the effects under way end                 | until none is (an effect that ends may start another, a save among them), at most 1 s; the ones still running are named on the log                                                                                                                                                                                  |
|            | write the state                               | the model as the effects left it, through the same saves as the model's own                                                                                                                                                                                                                                         |
| `stopped`  | detach the terminals                          | the terminal service and the pty host; tmux sessions stay                                                                                                                                                                                                                                                           |
|            | stop following the conversations              | the conversation engine; hosts run on in tmux                                                                                                                                                                                                                                                                       |
|            | end the extension hosts                       | and the UI runner                                                                                                                                                                                                                                                                                                   |
|            | let go of the hosts                           | what still runs there is ended, a connection waiting on a sign-in among it, and nothing connects to one again (`letGoOfMachines`); the ssh masters stay                                                                                                                                                             |
|            | end the SSH agent                             | DevHub's own, when it started one                                                                                                                                                                                                                                                                                   |
|            | let go of the process host                    | last (`main.ts`), once it has killed what it was told to: what still runs starts in main again                                                                                                                                                                                                                      |

`stopped` is the state the code knows the pages are closed in: `pageIpc`
serves no page (a `send` is not delivered, an `invoke` never answered, a
channel whose service was let go of meets the same door rather than
Electron's "No handler registered"); the controller draws nothing (`Pushes`,
the states, the window's title), carries out none of the model's moves (`Operations`), and says a
failure on the log instead of raising a notice (`report`). Work that
was in flight fails then _because_ its runtime was let go of, and that is
said for what it is: only once the `stopped` steps let go of the runtimes
(`runtimesLetGo()`), or for the sweep its own cancellation, is a terminal
request, a terminal-activity round, a sweep or a published failure ending
said at INFO. A failure while `stopping`, with the runtimes still there, is an
ERROR as at any other time. A change to the
model after the state was written is not written, and said as a warning.
A `devhub --tell` that would change something, arriving on a connection the
socket's close left open, is refused while DevHub quits, saying why. A step that fails is an error on the log (and in a test,
a failure); a shutdown past a deadline says which step was still running.
`isQuitting()`, `pagesClosed()` and `runtimesLetGo()` are the one fact
every owner asks (`shellWindow`, the page supervisors, the browser host, the
Editor host, the `devhub --tell` service, the terminal service, the
terminal-activity round, the sweep); none keeps a flag of its own.

`diagnostics/mainErrors.ts` takes every uncaught exception: it is written to
the log (and, in a test, to `DEVHUB_TEST_MAIN_ERRORS`), shown in a native
error box once those same files are written, and DevHub exits with status 1, as it does when the launch itself
fails (the first snapshot is made in it), or when `state.json` is
one DevHub will not start on (newer than the build, not a private file, or
one whose Workspaces the domain refuses). That refusal is
shown under its own title with the file and the reason, and comes before
the run's first write, so the file and its `.bak` are left as they were: a
start on an empty model beside it would have written that model over both
within two saves. One wrong value in
it costs that value: a value of the screen (a width, a zoom, what was
selected), or one read again at every start, takes its default; an entry of a
list (a Workspace, an Agent, a thing closed) is left out and the others are
kept. So is an Agent the domain refuses, which is asked once the keys of old
snapshots have been moved to the secret store. The file as it was is kept as
the first free of `state.json.corrupt`, `state.json.corrupt.1`, … (never
over an earlier one), with the
mode of `state.json` (0600), and a notice names each. A file kept so may hold,
as plain text, a key an old version of DevHub wrote into it; where the start
moved one, the notice says so. That file is read, and
not the `.bak`, though the `.bak` reads whole: it is the newer, and what
happened since is worth more than the value. A file that is no JSON, or whose
frame is broken (its list of Workspaces is no list, its tmux socket or its
shutdown does not read), is moved aside the same way and the run goes
on from the `.bak` or empty, said on the toast; one that cannot be moved
aside refuses the start the same way. What such a run, or one an entry was left out of, does not name is not
known to be gone, so for that run nothing goes for being unnamed: no session
of DevHub's is ended, no Agent's host files, draft, waiting message, group
chat or key in the secret store is removed (`LoadMetadata.setAside`). The
notice says which files were set aside, that the file mended and put back as
`state.json` brings everything back, and that the next start without it ends
what is left: it begins from the file this run wrote. Until then those
Agents run unseen, a task's member among them, whose task has it as stopped.
A resume gives an Agent a new id, and a task's record keeps the ones it had
(`TaskAgent.ranAs`): what goes on with a conversation, whoever asks for it
(`agent resume`, the board, the picker, a restart, `/resume`), first ends
what still runs under one of them, says so on the log, and is refused when
that could not be ended. No such record is kept for an Agent of no task: its
conversation resumed meanwhile runs twice, which the notice says too. `test/app/quit-fuzz.mjs` (the `quit` stage) quits the app while it
starts Agents, runs the Orchestrator, polls a fake GitHub, bursts a terminal
or answers `devhub` commands, and while it is still starting, by every way of quitting.

What is not covered: a renderer's own errors are not main's.

### The start

The start is one ordered list of named steps, as the shutdown is
(`shell/bootstrapShell.ts`, `shell/startPlan.ts`). What a step makes is handed to
the steps after it, so a step that needs what is made later does not compile. A
step's name is what the startup trace marks when it is over
(`DEVHUB_STARTUP_TRACE=1`, `main:<name>`), what a quit that finds it under way
says, and what the box of a failed start names. What waited for a step
(`main/startGate.ts`) is said on the step too (`opens`): the window's opens what
starts no program, and the last one everything.

### A quit while DevHub starts

It is the same shutdown, of what has been made so far, and the start tells it
two things (`shell/lifecycle.ts`):

- **Each step** is run by `startStep`, which looks before and after
  it. Once a quit has begun it never answers: the start ends there, so nothing
  after it is made. That is the only place that asks. DevHub is opened to the
  desktop, the `devhub` command and the phone's page in one step, which waits for
  nothing.
- **Each part made** is told to `runs` in the turn that made it: the doors to
  close, what to stop with the pages served, what to let go of after. The shutdown
  takes the doors and the stopping steps in the order the parts were made, and the
  last steps the other way round (what was made last stands on what was before it),
  which is the table above whatever has been made.

The step a quit finds under way runs to its end and the shutdown waits for it (until its deadline), so
a part is made whole and then stopped, and no step of the start runs beside one of
the shutdown. What that step fails with is the shutdown's to report; the box a
failed start is said in does not come. A step that waits for something outside
DevHub takes `quitSignal()` and ends it: the login shell is killed with what its
profile was running. The `devhub` commands held for the start are answered as the
quit begins ([devhub-cli.md](devhub-cli.md), "While DevHub starts"). No window
appears from then on (`shell/firstPaint.ts`, `ShellWindow.raise`), and the 3 s
hold as for any quit.

**Nothing half read is written.** Each file of DevHub's own is read whole before
there is anything that writes it. `state.json` is read, accepted and marked as this
run's in one step with the making of the controller, the only thing that writes it:
a quit before that step leaves the file as the last run left it, and one after it
writes the accepted model with the clean-quit flag. The controller's other files are
read as it is made. The task store and the token usage are made with it too;
the token usage's save waits for its own reading, and writes nothing when none was
begun.

## When a helper process dies

The pty host, the conversation engine and the process host are each a
protocol of their own over one supervisor, `SupervisedProcess`
(`main/process/supervised.ts`): it starts the process, hears it, meets its
death, starts it again, gives it up and ends it. A client says only what is
its own: what a new process is told first, what happens to what the one that
is gone held, and whether one that died is started again at once.

A process that dies is started again as `HELPER_RESTARTS` allows
(`model/restartBudget.ts`), then given up.
What runs an extension's code or a program it brings has a rule of its own
(`EXTENSION_RESTARTS`, `docs/extensions.md`).
Only a death counts: not a restart the person asked for, not quitting.

|                         | what its death takes                                                                                                                                                                                                  | started again                                     | given up on                                                                                                                                         |
| ----------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------- |
| **process host**        | the commands and streams it ran fail; a remote Agent's journal is followed again by the next round                                                                                                                    | by the next command or stream                     | commands and streams start in main. A notice says so, with **プロセスを再起動**                                                                     |
| **conversation engine** | the calls it held, but for a message being sent, which main holds for whoever follows the conversation next; every conversation reads as unknown, with the reason, until the new one has replayed it from its journal | at once, while a conversation is open             | the same engine runs in main and takes over as a new one does (`agentEngine/inMain.ts`). A notice says so, and that restarting DevHub puts it right |
| **pty host**            | the views of the PTYs; the PTYs are tmux's                                                                                                                                                                            | by the surfaces, which attach again by themselves | attaches are refused: there is no other place for them. Each surface says so, with **Restart Terminals**                                            |

Why a button for one and not for the other: `docs/decisions/helper-processes.md`.

## Capturing main's CPU profile

When DevHub is slow, `devhub --tell debug cpu-profile [<seconds>]` (10 by
default, 1 to 120) records main's thread with Node's own inspector, in
process — no port is opened and nothing leaves the machine — and prints the
path of the `.cpuprofile` it wrote, in the log folder (`DevHub: Open Log`'s
folder; on a Mac `~/Library/Application Support/DevHub/logs/`). Run it while
the slowness is happening and send the file; Chrome DevTools' Performance
panel or speedscope opens it (`diagnostics/cpuProfile.ts`). Off until asked,
one at a time; the person's, refused to an Agent.

`apps/desktop/test/perf/load.mjs` is the load it is checked against here:
the app from a checkout under Xvfb, the orchestrator in full mode with 20
tasks, fake Claude and Codex Agents streaming at the real rate
(`fake-claude-stream.mjs`, `fake-codex-stream.mjs`), and, from `/proc`,
main's thread CPU and every process of the app's — the engine, the pty,
process and UI hosts by their service names and each renderer by its page,
as `devhub --metrics` names them, the rest of the tree by command — plus
main's startup stages (`DEVHUB_STARTUP_TRACE=1`), and the same command for
the profile. A task or Agent it could not make is in its `errors`, and the
run exits 1.

## Measuring

`apps/desktop/test/perf/load.mjs` and `navigation.mjs` measure an isolated
instance under Xvfb: main's thread, every process, the document's nodes and
frames. For input to paint, a build of the pages with `DEVHUB_PERF_PROBE=1`
calls a hook the harness puts in the page at the moment a frame is drawn
(`shell/perfProbe.ts`; compiled out of every other build). The latency of a key
while conversations stream is held by `test/latency`
([decisions/window.md](decisions/window.md), "The latency guard").
