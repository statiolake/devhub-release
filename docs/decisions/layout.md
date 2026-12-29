# One layout, DevHub's: decision records

Why a Workspace's terminals, and later everything else in its window, are
laid out by DevHub and reached through one command surface (`pane`, `term`),
and where the process server under them stops. How a record is kept: [README](../README.md#decision-records).

## 1. DevHub owns the layout; the backend only holds processes (2026-12)

### The requirements

As given:

- 「muxを自作する方向ってどれくらい辛いんだろう…」
  (How hard would it be to make our own multiplexer?) — asked when making
  tmux the window manager was on the table.
- 「それなら今後はtmuxを見せずdevhub cliから使うようスキルも修整して、キー入力とかcaptureとかスプリットとか全部devhub cliを経由するように再設計したら。バックエンドは当面tmuxで。プロセスとかシグナルの扱いとか上手でしょさすがに」
  (Then from now on do not show tmux: fix the skills to use the devhub CLI,
  and redesign so that key input, capture, splits — everything — goes
  through the devhub CLI. The backend stays tmux for now: it surely handles
  processes and signals well.)
- Standing: any popup or prompt DevHub puts up must be answerable through
  the CLI too.

### What was decided

1. **The model ("Model B").** DevHub owns one layout tree per Workspace:
   its tabs, the panes in them, and what is in each pane (a _page_: a
   terminal now; the Editor, a browser page, an Agent's conversation, an
   extension's page later). The process server under the terminals only
   holds processes — spawns them at a size DevHub gives, carries their
   bytes, reports how they ended, signals them, keeps them alive while
   DevHub restarts. It has no say in where anything is drawn. Today that
   server is tmux; nothing above the port (`main/pane/ports.ts`) knows it.
2. **One command surface.** `pane` (the layout: list, split, tabs, focus,
   move, resize, equalize, zoom, close, show, hide, share, asks, answer) and
   `term` (what runs in a pane: type, keys, paste, capture, wait, run,
   signal) are declared once, in the command line's table
   (`apps/desktop/src/model/paneCommands.ts`), and the same declarations
   are read from the `:` line, from `[[keybindings]]` (`command = "pane"`,
   `args = ["split", "right"]`) and from `devhub --tell pane|term …`, whose
   words the CLI forwards to the app instead of parsing them itself. No
   answer carries the backend's handle: Agents never learn a socket, a
   session or a backend pane id, and no skill text names the backend.
3. **Names.** A pane is named by an id DevHub mints (`r` and eight letters
   or digits), kept with the pane by the backend so it survives DevHub
   restarting, or by a selector: `focused`, `self` (the pane the asking
   `devhub` runs in), or where it is in the tab on screen (`left`,
   `bottom-right`, `whole`, …, as `pane list` says it; `t2/right` for
   another tab). A backend's own name for a pane (`%7`) is refused as a
   selector.
4. **Who may do what.** DevHub records who opened each pane (an Agent, a
   program DevHub did not start by its `--as` label, or the person) in the
   user-data directory (`pane-owners.json`); a pane with no record is the
   person's. The person may do anything. Anyone else may arrange, stop and
   close a pane of its own, or one the person let it have (`pane share`, or
   "this pane" to a question). An Agent's pane is also the Agent's that
   started it, and, while it is under the orchestrator's management, the
   orchestrator's and its forks' (`AppModel.agentIsOf`). Every command that
   does something to an Agent in the person's place goes by it
   (`cli/tell/othersAgents.ts`, `PaneRights.permitOverAgents`): its own at
   once, any other's when the person says so. Those are `agent stop`,
   `agent restart`, `agent resume` over a broken row and `workspace close`,
   which end it as `pane close` does; `agent manage` and `task bind`, which
   take it over; `agent interrupt`, `agent goal`, `agent loop`, which steer
   it; and `agent answer`, which speaks for the person. What an Agent says
   to another under its own name (`agent send`, `agent ask`) asks nothing. Running something in a terminal — Return or
   another control or Alt key, a function key, a paste with a newline, a
   new terminal given a command (`term run`, `pane split|tab new -- CMD`) —
   asks the person in every pane but one they let the caller have, the
   caller's own included (an Agent's
   `term run` ran a command nobody had allowed). The question is the one
   below; "this pane" for a new terminal lets the caller have the pane
   once made. In the person's other panes it may look
   (`pane list`, `term capture`, `term wait`), type text that is only text,
   and press keys that only edit or move (characters, arrows, Backspace,
   Delete, Tab, Esc, Home, End, PageUp, PageDown). Anything that would run
   or stop something there — Return or another control or Alt key, a
   function key, a signal, closing, moving, sizing or zooming the pane,
   equalizing a tab that holds one — asks the person: a question in the
   window (allow once / let this caller have the pane / deny) that the CLI
   lists (`pane asks`) and answers (`pane answer <id> once|pane|deny`) as
   well; only the person answers it. No answer within 90 seconds, the
   question closed, or the asking command gone, is no. This is
   the earlier guard ("Enter is refused"), made a rule.
   It guards against a mistake, not an adversary: until step 3 an Agent's
   processes can still reach tmux itself.
   All of this is a terminal holding 画面を読む and 文字を打つ, what every
   terminal starts with: what a terminal lets anyone but the person do
   with it is its own grants (record 2, `docs/terminal-permission.md`),
   which replaced the Workspace's terminal access (Off, Text only, Full
   access).
5. **The migration, in order.** Each step lands whole, with no shims:
   1. _The CLI contract and the skill, on today's tmux_ (this record). The
      `terminal open|status|close|panes` verbs, their tmux handle and the
      skill's tmux instructions are deleted; `pane` and `term` act on the
      Workspace's `ws-` session through `main/pane/tmuxPanes.ts`.
   2. _DevHub's layout tree over a PTY server._ tmux becomes a hidden
      process server (one session per machine, one window per process at
      the size DevHub gives, `remain-on-exit`, an exit notice per pane);
      DevHub draws the panes from its own tree, and `tmuxPanes.ts` is
      replaced by the `PtyServer` port. The command surface does not change.
   3. _The person's tmux keys and the shim go._ The tmux key tables DevHub
      emulates, the `tmux` command on the panes' PATH and their `TMUX`
      variable are removed; DevHub's own bindings (`pane …`) replace them,
      and the guard in 4 becomes a boundary.
   4. _The Editor, the browser and extension pages become pages_ of
      the layout: `pane split <direction> --kind editor|browser|page`.
   5. _An Agent's conversation becomes a page_: `pane split <direction> --kind agent`.

### Step 1 as it landed

- `pane split --editor|--browser|--agent|--page` are declared (so the
  surface is whole) and refused with the reason: only a terminal can be a
  pane until steps 4 and 5. `pane show terminal|browser|editor` shows the
  right area's tab as before; `pane hide` hides it.
- `pane go <direction>` moves the keyboard to the neighbouring pane.
- A Workspace that has no terminal yet refuses every line but `show` and
  `hide`, saying `pane show terminal` starts it.
- A new terminal starts in `--cwd`, else the asking command's folder when it
  ran on the Workspace's machine, else the terminal's default. `term run`
  waits up to `--timeout` (60 s) and closes its tab after unless `--keep`;
  `--detach` answers with the pane's id at once.
- The `devhub` command sends the pane it runs in (`pane` in the `tell`
  request, from `TMUX_PANE` until step 2 gives the panes a variable of
  DevHub's own); `self` is matched against it.

### Step 1, corrected

- A pane's pane (`left`, `bottom-right`, …) is read from the tab's layout
  without its zoom (tmux's `#{window_layout}`), not from where tmux draws it
  while zoomed: the word that zoomed a pane names it while zoomed, and
  un-zooms it.
- A question to the person names an Agent as the Sidebar does. A request
  whose `DEVHUB_ORIGIN` names an Agent DevHub does not have stays guarded as
  an Agent and is said once, as a notice naming the id. One whose Workspace
  DevHub does not know names it with `--workspace`: none is its default.

### Step 2 as it landed

Step 2 lands in parts, the most dangerous first; two have landed.

1. **Whose sessions a sweep may close.** Every session DevHub makes carries
   its _owner id_ (`@devhub-owner`): a random id in the user-data directory
   (`devhub-owner`, `main/terminal/owner.ts`), one per DevHub profile on one
   Mac. The sweep closes a session only when it carries this DevHub's id and
   this DevHub's model no longer names it (`sweepPlan` in
   `main/shell/sessionSweep.ts`); the runtime re-reads the owner just before
   the kill. A session another DevHub made — a second Mac reaching the same
   host, another profile — is a _stray_: left running, said on the log. One
   from before owners is this DevHub's once its model names it (the owner is
   written on it, the session and its processes untouched); one nothing
   here names is a stray, said to the person by name and left running.
   Before this, a host reached by two Macs under the same profile name had
   one tmux server, and each Mac's sweep closed the other's Agents as
   sessions "nothing accounts for". An owner file that does not read is set
   aside and a new id made: the old id's sessions are then another DevHub's,
   which is the safe side. The id is of one machine
   (`devhub-owner-machine`, a digest): a user-data directory that comes to be
   on another asks the person, before anything goes by the id, whether that
   one took over (the id is kept) or runs beside the first (a new id), as two
   by one id would sweep each other's sessions on a host. Where the state names
   no host, there is nothing the two could share: the id is new, unasked. A
   digest that does not read asks nobody. While that is not known, no other
   machine is swept.
2. **The PTY server port, with the Agents behind it.**
   `apps/desktop/src/main/pty/ptyServer.ts` is the one port through which
   DevHub starts, reads (`round`: what runs, and the screens asked for, as
   text with the title its program set, from one look), writes to, finds
   the pid of, and ends a program it keeps running in a terminal. Writes
   are said by what they are: `text` typed as it reads, `keys` by name
   (`<CR>`, `<C-c>`), `bytes` exactly, or a `paste` (sent, with a Return,
   as a message to an Agent is). Its tmux side, `pty/tmux/tmuxPtyServer.ts`,
   drives each machine's runtime and keeps every exact-record rule of it
   (the marker tuple, the owner, the Agent id read in the same held permit
   as a write). `agent/sessions.ts` — launch, Restart Session, reconcile,
   the screens the status detection reads, the messages injected, the pid
   a terminal Agent's conversation is found from ("Continue in GUI"),
   stop — knows only the port; `pty/fakePtyServer.testKit.ts` stands in for it in vitest.
   `pty/boundary.test.ts` holds the line: above the runtime and
   `pty/tmux/`, a file that imports the runtime must be on its list of
   files not moved yet (each says what it still uses it for), and the list
   only shrinks. Proved on a real tmux (`test/pty/tmux/tmuxPtyServer.real.test.ts`):
   every kind of write reaches the program, and an Agent running across a
   DevHub upgrade — a new DevHub on the same server, its session from
   before owners — keeps its pid and its conversation and is adopted by
   the sweep, not closed.

   Not in this part, and why:
   - _One `devhub-pty` session with a window per PTY, one control client
     per machine in the pty host, and an exit notice per PTY (`pane-died`)
     with `resync`._ An Agent's PTY is still its own `ag-` session, which
     the Agents' surfaces attach to with a control client each
     (`ptyHost/control/`, deleted in Step 3), and an exit is still seen by the next round.
     Moving every PTY into one session changes how every surface attaches
     and draws; it is the next part, behind this port, which does not
     change for it.
   - _Mouse input._ The view writes the mouse reports, not the server: its
     engine has the modes the program set, from the snapshot and the output,
     and the server would have to ask tmux for them before every event, a
     round trip in which a key typed after a click overtakes it. The port
     carries them as bytes.
   - _The Workspace terminals and the `pane`/`term` port._ A Workspace's
     terminal is still its `ws-` session, laid out by tmux, which
     `main/pane/tmuxPanes.ts` acts on through its own narrow host. They
     come behind this port when DevHub's own layout tree replaces tmux's
     (the rest of step 2), so there is one PTY mechanism then, not before.

### Step 2, finished

One PTY mechanism. Every program DevHub keeps running in a terminal is a
PTY of `main/pty/ptyServer.ts`; nothing else starts, types into, reads,
signals or ends one. What step 2 named but has not landed — DevHub drawing
a Workspace's panes from its own tree — lands with step 3, below, which
removes the person's tmux layout and its keys together.

**The port as it is, and where it differs from 2 above.**

- `spawn`, `respawn`, `list`, `resize`, `input` (`text`, `keys`, `paste`,
  `mouse`, `bytes`), `signal`, `kill`, `snapshot`, `text` are the commands
  (main's, one tmux client per call); `PtyStream` is the stream (the pty
  host's: `watch` answers a snapshot and the output after it from one
  point of one control client's stream; `subscribe`; `input`; `resize`),
  with the events `output`, `exited`, `changed`, `bell`, `clipboard`,
  `resync`. Differences, each for a reason:
  - `respawn` is added: Restart Session runs the command again in the same
    PTY, which stays listed under its id throughout. A `kill` then a
    `spawn` would drop the Agent's row between the two.
  - `list` carries the screens asked for: a reconcile round is one look,
    which over SSH is one round trip, not one per Agent.
  - `text` takes a range (`screen`, the last `lines`, or `all`) and
    `styled` (the escape sequences kept): what `term capture` needs.
  - `PtyInfo.kind` says whose a PTY is (`agent`, `agent-host`,
    `terminal`): an Agents' round reads only the Agents'.
  - The stream's `resize` answers when the size is applied: a view takes a
    fresh snapshot after it.
  - `exited` for a PTY that stays after its program carries the status or
    signal (`pane-died`, known within the probed ~10 ms), and its view stays
    with the last screen; for one that goes it is its window closing
    (`%window-close`), with neither. A PTY stays when it is asked to
    (`keepAfterExit`), and a terminal when its program ends within three
    seconds of its start (`keptWhileStarting`): what it wrote is in the
    pane, and how it ended right under it in every view, where one that
    opened and vanished would say nothing. tmux's own line for that
    (`remain-on-exit-format`) is empty: it is written into the program's
    screen, whose first row it pushes out of sight. One given a program is
    called by it. A terminal given no program (the shell) that ends with 0 goes
    however soon: the person ended it. `pane-died` is a
    window's hook in tmux (`set-hook` on a session sets it on one window
    only), so each PTY window carries its own.
  - `kill` ends the program and what it started (the process tree), a
    terminal pane's included: `pane close` used to be tmux's hang-up only.

**The tmux side.** One hidden session per machine, `devhub-pty`
(`window-size manual`, no status line), one window per PTY named and
marked by DevHub's id (`@devhub-pty=<id>`, with its owner, Workspace and
kind). One control client per machine in the pty host
(`pty/tmux/machineStream.ts`): a PTY's output comes only while it is
watched (`refresh-client -A`, `pause` and `continue`; with `off` tmux would
stop reading the pane and its program would stand still); `pause-after`
drops a PTY that writes faster than it is read, and its watchers get `resync` and a fresh
snapshot; titles come from a subscription (`changed`), the bell from an
`alert-bell` hook, the clipboard from `%paste-buffer-changed`. An Agent's
view is a `PtyView` in the pty host (`ptyHost/ptyView.ts`): one
libghostty-vt engine per watched PTY, fed the snapshot then the output;
keys go to the stream with no round trip through main; the wheel scrolls
the engine's own scrollback.

**The move of the Agents.** An Agent's `ag-` session from a build before is
moved into `devhub-pty` without stopping it: its pane is broken out into a
window of `devhub-pty` (`break-pane`), or, when there is no `devhub-pty`
yet, the session is renamed to it; pid, screen and conversation are kept.
This DevHub's own sessions move on its first listing; one from before
owners moves once the sweep has adopted it. Proved on a real tmux
(`test/pty/tmux/tmuxPtyServer.real.test.ts`), both ways.

**The Workspace terminals, until step 3.** A Workspace's terminal is still
its `ws-` session, laid out by tmux; each of its panes is a PTY where it
is: the first time `pane`/`term` reads it, its pane options are given the
PTY marks (`@devhub-pty` = its page id, the owner, the Workspace, kind
`terminal`). What runs in it — `term type|keys|paste|capture|signal`, what
`term wait` and `term run` read, `pane close` — goes through the port. What
needs tmux's layout is one named seam, `TerminalLayout`
(`main/pane/ports.ts`), with one implementation, `main/pane/tmuxLayout.ts`;
these are its calls, each of which step 3 replaces with DevHub's tree:

| `TerminalLayout`                         | tmux                                              |
| ---------------------------------------- | ------------------------------------------------- |
| `list` (panes, their tab, pane and size) | `list-panes -s`, `#{window_layout}`               |
| `split`                                  | `split-window`                                    |
| `newTab` (and `term run`'s tab)          | `new-window`                                      |
| `selectTab`                              | `select-window`, `next-window`, `previous-window` |
| `moveTab`                                | `swap-window`                                     |
| `focus`                                  | `select-window`, `select-pane`                    |
| `go`                                     | `select-pane -L/-R/-U/-D`                         |
| `move`                                   | `break-pane`, `join-pane`                         |
| `resize`                                 | `resize-pane -x/-y`                               |
| `equalize`                               | `select-layout`                                   |
| `zoom`                                   | `resize-pane -Z`                                  |

The port refuses to `resize` a terminal pane: its size is its tab's
layout's until step 3. A pane's id used to be kept in `@devhub-id`; it is
now its PTY id, so a pane from the build before is given a new id on its
first read, and who opened it (`pane-owners.json`, by the old id) is
forgotten: it counts as the person's, the guarded side.

**The boundary.** `pty/boundary.test.ts` lists the files above the port
that still import the runtime, each with the step that removes it:

- `shell/terminalWiring.ts`: the composition root that builds each
  machine's runtime and hands its PTY server to the rest. Step 4, when
  the composition root moves behind the port.

`shell/appController.ts` left the list in step 3: the one runtime name it
used (an Agent's session, for a notice) is the PTY's now, `ptyName`
(`pty/tmux/names.ts`). So did the Task Manager (`diagnostics/taskTree.ts`,
`shell/taskManagerReading.ts`): it reads the server's processes and every
PTY of this DevHub's through the port (`PtyServer.processes`), and a
Workspace's terminal activity reads its PTYs' listing (`PtyServer.list`,
`PtyInfo.written`), whether one is seen being the model's
(`AppModel.terminalsOnScreen`: the layout's current tab, or its zoomed
pane).

Building each machine's runtime moved beside it
(`main/terminal/terminalRuntimes.ts`), and the Agents' wiring takes the
machines' PTY servers, not their runtimes.

### Step 3 as it lands

Step 3 lands in parts. The first has landed: **DevHub draws a Workspace's
terminal from its own tree.**

- **The tree** is `model/layoutTree.ts`: per Workspace, tabs (one on
  screen), each a split tree of pages with weights, the pane with the
  keyboard and the zoomed pane if any. Pure, and the one spelling of a
  node (same-axis splits flattened, a lone child lifted). It is kept in
  the app model (`terminal_layout_set`), persisted with the Workspace in
  the state file (`terminal_layout`; one that does not read is dropped,
  and the PTYs come back as tabs), and carried on the snapshot to pages.
- **A terminal page is a PTY** of the machine's PTY server, owner
  `terminal`, of the same id, spawned at the size its pane gives it, in
  `devhub-pty` with the Agents. Its environment carries `DEVHUB_ORIGIN`;
  no `TMUX`. A `devhub` run in it is known by its controlling terminal:
  the CLI sends it, and `self` is the pane whose PTY has it
  (`PtyInfo.tty`, tmux's `#{pane_tty}`; `docs/devhub-cli.md`). `TerminalLayout` (`main/pane/ports.ts`) has one
  implementation, `main/pane/treeLayout.ts`, which keeps the tree and the
  PTYs in agreement on every reading: a pane whose PTY is gone leaves, a
  terminal PTY the tree does not hold comes in as a tab of its own. An
  exit reaches main at once through the pty host's watch of the machine
  (`main/terminal/machineWatch.ts`, the `watch-machine` channel): the
  tree re-agrees, so a pane whose PTY stays (`--keep`, or a program that ended at once) stays, read as ended. Measured in the
  app: 42 ms from a program's last write to its pane gone from the page
  (one frame of the page's own polling included).
- **The page** (`shell/pane/PaneApp.tsx`) draws the tree: the tab strip
  when there is more than one tab (the shared strip,
  `shell/components/tabStrip/TabStrip.tsx`, which the Editor's tab pages
  use too), the panes where their shares put them, a border between each
  two, and one terminal surface per page (`page:<workspace>:<id>`),
  a `PtyView` like an Agent's. Every page stays mounted while it
  lives, keyed by its id, so a tab change, split, zoom or move never
  attaches again (a Workspace not shown recently has its pages discarded
  and made again: `docs/window-and-pages.md`, "Pages of Workspaces not
  shown recently"). What the pointer does is a `pane` command (a tab chosen,
  moved or made, a pane clicked, a border double-clicked: equalize), so
  keys, the `:` line and `devhub pane …` do the same; a border dragged is
  `divide` (`model/layoutTree.ts`), each child's new size in pixels. The
  page tells main its area in cells and its cell's size in pixels
  (`paneShown`), which is the size new panes are spawned at and starts the
  terminal when it has none.
- **A fixed pane** (`pane fix`, `<D-q>F`; Vim's 'winfixwidth' and
  'winfixheight') keeps its size whatever becomes of the other panes:
  made, closed, resized, the tab evened, the window resized. Only a
  resize of the pane itself changes it: `pane resize` aimed at it, or a
  border of it dragged. The size is the pane's (`PaneFixed`, in CSS
  pixels: its width while it is in a row split, its height in a column
  split), and one rule shares every split out (`splitShares`), read by
  both placements (`layOut` in cells, `layOutPixels` in pixels) and by
  `pane resize`: a fixed child takes its size, the others share the rest
  by their weights. The edges, one rule: when the others would be left
  under the least a pane keeps (240 pixels wide, the design's narrowest
  pane; no least height), the fixed children give way, in proportion to
  their sizes, until they are not, and come back with the room (their
  sizes are kept); a split whose children are all fixed, or that cannot
  give the others even that, is shared by the weights alone. `pane
resize` of a pane that is not fixed trades with its siblings that are
  not, and is refused when every one is. Only a pane directly in a split
  holds its size: a split inside a split is never fixed. Fixing and
  freeing move nothing (freed, its split is weighted by the sizes it has
  then).
- **A row is evened as panes come and go** (`cameIn` and `wentOut` in
  `model/layoutShares.ts`; Vim's 'equalalways', in the split's direction
  only). A pane used to take half of the pane it was opened beside, and its
  room went to every pane of the row when it closed: a page opened and
  closed beside the first of three left that one a fifth of the row, then a
  tenth, then a twentieth. Now the panes of the row share its width evenly
  whenever one comes in or goes out; a column its heights. Nothing the other
  way changes. The rule is the tree's, so it holds for every way in and out:
  a split, a page a link opens, an Editor window (`:split`, `:q`; they
  followed no such rule before), a page detached, a pane or a tab moved,
  a close, a program that ended. An Agent's child agents are columns inside
  its conversation, not panes of the tree.
  - **A split inside the row counts as one**, and its own inside does not
    change. A bound pair laid along the row counts as the two panes it is
    seen as.
  - **Open, then close: the sizes are as before.** Where the row was not
    even, each pane keeps the weight it had (`LayoutChild.had`, kept over a
    restart) and gets it back once every pane that came since is gone, in
    whatever order.
  - **Sizes the person dragged are evened** by a pane that comes to stay, as
    Vim's are. Keeping their proportion was weighed and dropped: a seam
    dragged to widen a page takes from the pane beside it, and with the page
    closed that pane would stay small. So a drag, `pane resize` or `=` since
    the pane came, or one of the row's own panes closed, leaves nothing to
    give back, and the row is even. A size to keep is `pane fix`: a fixed
    pane keeps it, and the others share the rest evenly.
  - **A size asked for** (`pane split --size`, `:10split`) is taken from the
    pane it is beside and leaves the others as they were, as Vim's is.
  - **The least width**: a split or an open to the left or right that would
    leave a pane of the row, or one inside it, under 240 pixels is stacked
    under its pane instead (`leavesRoom`). A pane moved is put where it was
    dropped, however narrow.
  - **Swap and rotate** bring nothing in: the places keep their sizes.
  - **What moves is animated** as one change: every edge of the row on one
    clock, the new pane uncovered from the old boundary (`docs/pane-motion.md`).
    A browser page's view is placed at once, as it always is.
- **Scratch's terminal** is a page like any other: a program left
  running in it survives a restart of DevHub (seen in simulated use, with
  a loop in Scratch and one in a Workspace's second tab, both ticking
  across the restart).
- Closing a Workspace ends its terminal PTYs and nothing else of the
  machine's (`endWorkspaceTerminals`).
- The container's terminal (`:terminal`, Open Container Terminal) and an
  extension's `workspace.terminal.run` open a tab of the tree with the
  keyboard (`newTab`), their variables passed to the program and their name
  the tab's title until the program sets its own (`PtySpec.title`). Nothing
  opens a window in a `ws-` session any more.
- **The terminals of the build before are adopted, never killed.** When
  the PTY server lists a machine, every `ws-` (a Workspace's) and `tm-`
  session that carries this DevHub's marks and owner is moved into
  `devhub-pty` pane by pane (`break-pane`), so each program keeps its pid,
  its screen and its scrollback. Each moved pane carries a hint (window
  option `@devhub-pty-from`): its tab (the session and window it came
  from, in order), whether that was the active window and pane, the zoomed
  pane, and the window's split tree read from `#{window_layout}`
  (`model/tmuxWindowLayout.ts`; a layout that does not read is reported,
  and its panes come in as tabs of their own). The tree takes those PTYs
  in as the tabs and splits tmux showed (`takeIn` in
  `main/pane/treeLayout.ts`). Proven on a real tmux
  (`test/pty/tmux/tmuxPtyServer.real.test.ts`): two Workspaces' sessions,
  one with a row split holding a column split and a second window, every
  pid the same after the move, no `ws-` session left, input reaching the
  moved shell. `self` works in it as in any pane (it is found by its
  terminal, not by a variable); `TMUX` in it names a server it is no
  longer a client of. Changing the
  terminal socket ends every PTY of this DevHub's on the old socket, and
  no other DevHub's there, and the next PTY started makes the server on
  the new one (`shell/socketChange.ts`).
- **tmux is a hidden PTY server, and reads nothing of the person's.** The
  server is made by the first PTY spawned (`TmuxServer.startServer`), with
  DevHub's own fixed config and nothing else (`pty/tmux/serverConfig.ts`:
  `terminal-features *:RGB`, `set-clipboard on`, `exit-empty off`, the
  marker `@devhub-protocol`). No `tmux.conf` is read or copied to a host,
  and there is no setting for one; a settings file that still names one
  is reported like any unknown key. No session is made but `devhub-pty`:
  the `scratch` anchor and the `ws-`/`tm-`/`ag-` sessions are gone. A
  server with no session (before its first PTY and after its last) stays
  up and answers as one with nothing on it. What remains of the old
  sessions is what adopting them needs: their names and markers
  (`pty/tmux/legacySessions.ts`), read by the listing that moves their
  programs into `devhub-pty` and by the sweep (an older build's `scratch`
  is closed when it is this DevHub's, and asked about when it has no
  owner). That file, and the `scratch`, `workspace`, `agent` and
  `terminal` kinds of `OwnedSessionRecord`, go once no server a build
  before the PTY server started can still be running: the first release
  after step 5, when the build that made them is two releases back.
- **Panes whose programs were not seen to end are lost, said so, and
  never replaced.** The pty host holds one control client per machine
  (the machine's PTY stream); when the tmux server dies under it, it ends
  with tmux's `server exited unexpectedly`, which `serverReach`
  (`terminal/command.ts`) reads as `server_lost`, the same one event a
  command that saw the loss raises (`TmuxServer.streamLost`, said
  once per server, and not when DevHub was ending that server itself).
  The programs lived in that server and nothing brings them back: every
  Workspace on the machine loses its terminals' panes
  (`TreeLayout.serverLost`), and the page of one left with none says so,
  with the reason (`Workspace.terminalEnded`) and one
  button, 新しいターミナル (`pane tab new`). The same holds for panes the
  first reading of a run finds gone (they ended while DevHub was not
  running): a tree left with none says so on its page; one that keeps
  some has the lost ones said as a notice. Nothing starts a shell in
  their pane. A Workspace starts with nothing: opening a folder, making
  an empty Workspace, restoring one and closing its last pane start no
  terminal, and an empty Workspace stays empty until the person (or an
  Agent, or a file opened in it) puts something there. A pane whose end the stream
  reports simply leaves. The sentence is not kept in the state file: it
  is said where the person looks (the notice) and on the page while
  DevHub runs.
- **A tab is named by one rule** (`model/pageLabel.ts`): the title the
  program set wins; else the foreground program and its folder, `vim ·
devhub`; a name given with `pane tab rename` (`<D-q>,` on a pane) wins
  over both. The facts come with the machine's stream (a subscription to
  `#{pane_current_command}`, `#{pane_current_path}` and `#{pane_title}`),
  so the label follows the program as it changes, with no polling.
- **Two ways to open a pane, one each.** `pane split <direction>` and
  `pane tab new` open a terminal, in the focused page's folder and
  host, else the Workspace's (`--cwd` overrides). `--kind <kind>` names
  what to open; only `terminal` can be a pane until steps 4 and 5, and
  the others are refused with that reason. `--choose` asks with the one
  picker — the kinds that are pages (and, from step 4, the things that
  already exist) — answered in the window or by `devhub pane answer
<question> <word>`, the same question the permission rows use
  (`devhub pane asks` lists them with their words). There is no
  same-kind form and no per-kind declaration.
- **One page has one live rendering** (the rule and its hook are in
  now; it is seen with the first kind that is not a terminal, in step 4).
  A leaf may name its `page` (what it shows: a file, a page, an
  Agent's conversation; a terminal is its own page) and carries the
  moment it was `given` the rendering. `drawnElsewhere()`
  (`model/layoutRenderings.ts`) says which leaves are dimmed placeholders,
  each with the pane where the page is
  shown: the newest pane holds it, and when that pane closes the
  rendering returns to the one before (a stack). Focusing or clicking a
  dimmed pane takes it back (`takeRendering`). The page draws the
  placeholders in step 4.
- **Keys act on what has the keyboard** (`docs/keybindings.md`, Panes).
  `<D-q>x` closes and `<D-q>,` renames the focused thing: on a pane, the
  pane and its tab; in the sidebar, the selected Agent. `<D-q>n`/`<D-q>p`
  go to the next/previous tab of the focused area. `<D-q>s` + a
  direction splits with a terminal, `<D-q>S` + a direction asks with the
  picker (`t` for a new tab in both); `<D-q>w` + a direction moves the
  keyboard, shifted moves the pane. `<D-q>0`–`9` still choose a
  Workspace. `<D-q>c` stays Add Agent for now; in step 4, where a new
  Agent is a new tab of kind Agent, it becomes "new tab" in the focused
  area.

### Step 4: one tree, one strip, one set of pane commands

Decided before step 4 began, and changing the records above where they
say "until step 4":

- **Rule B: there is one layout per Workspace, the tree.** The Editor's
  windows and tab pages become the tree's panes and tabs, and its Ex
  commands that make, move and close windows become pane commands. An
  Editor pane's page is a _window_; its buffers stay the Editor's.
  There is one tab strip (the tree's) and one set of pane commands for
  every kind. The picker lists, for each kind, "new <kind>", the things
  of that kind that already exist, and the Editor's buffers as "new
  window on <buffer>".
- **Creation.** A kind lists what it can make as rows of the one picker
  (`PageKindPort.variants`), each carrying everything its creation needs:
  an Agent of each profile the menu shows, started with the defaults.
  Choosing a row makes it at once; there is no second question. A row's
  word (`new:agent:<profile>`) answers from the CLI, and `--kind agent
--profile <id>` names the same Agent on the line.
- **Placement.** Each page's renderer is a region of the window's one
  document at its live pane's rectangle; the tree's page (`PaneApp`)
  draws only the tree's own UI (the strip, the borders, the dimmed
  placeholders). The keyboard is in one of three: the Sidebar, the focused
  page, or the picker.
- **Ownership: is the page owned by its pane.**
  - _Owned_ (a terminal, an Agent, an Editor window): closing the pane
    ends the page, and it is never shown twice.
  - _Not owned_ (a browser tab, an extension page, the group chat, the
    board): it lives in its Workspace, with one live pane and the rest
    dimmed. Closing its last pane leaves it alive (the picker still
    lists it); closing the thing itself removes all its panes.
- **Extension pages have one placement: a pane.** The Editor
  placement, `page.placement`, the page buffer kind and the page windows
  go. `show_page:` and `:{Ex}` open the page right of the focused pane. A
  manifest that still declares a placement has it reported as an unknown
  key, with the reason.
- **The group chat opens in a tab of its own.** `show_group` (グループを開く,
  the command and the Workspace row's menu) goes to the pane that shows it,
  else makes it a tab, as its row of the "+" picker does, not a pane right
  of the focused one: it is a conversation of the whole Workspace, not
  something opened beside the page at work (`TreeLayout.show`'s `ownTab`).
- **One rule for every close: a kind may refuse to end its page, and
  says why.** The Editor refuses for the last window on a modified buffer,
  a terminal for a program running in it (`docs/window-and-pages.md`, "What runs
  in a terminal"), an Agent for
  a turn in progress. `!` (`--force` from the CLI) overrides. A close of
  several is all or nothing and names every refuser. On another's behalf
  (the CLI, an Agent, an extension) the refusal is an error that gives
  the forced form; by the person's own hand in the window (a key, the `:`
  line, a close button) it is their intent, so it is a question that says
  what would be lost and which Agents' work would stop, close anyway or cancel — never a failure.
- **Deleted with step 4:** the Workspace view and the split presentation,
  `<D-q>z` and the Agent paired with a terminal (`pairedAgentId`), and the
  right area beside a full Agent. Back and Forward move between (Workspace,
  focused page). An Agent with no pane is taken into its Workspace's
  tree as a tab of its own.

### Step 4 as it lands

- **The browser's tabs are pages of the tree** (not owned). Each tab
  keeps an id across a restart (`browser.json`'s `ids`), so a pane names
  the same tab after one; a tab's webview is in a slot per (Workspace,
  tab) under the document's regions, and the tree's region and a browser
  pane's let the pointer through to it. The browser's own tab row is gone:
  the tree's strip is the one strip, so the tab dots, the actor and
  problem marks that rode on that row are not drawn on a strip any more.
  The `[browser] mode` dropdown is at the end of a browser pane's toolbar.
- **The right area is gone**, with its model (`model/sideArea.ts`), its
  page (`SideApp`), its tab order, the page route and its persisted keys
  (`split.ratio`, `side_tab`, `side_shown`, `side_share`: a state file
  that has them loads without them). A link or `devhub <file>` from an
  Agent finds its Workspace (`linkWorkspace`) and opens there.
- **The Editor is, for now, one owned page** of the tree: it is laid
  where the tree panes it, and `Cmd+Q Cmd+E` shows it or splits it in
  right of the focused pane. Closing its pane leaves its buffers. It
  becomes the Editor's windows later in this step.
- **The group chat and extension pages are pages** (not owned), as is
  the browser.
- **The pane border** is its own component (`shell/pane/PaneSeam.tsx`), a
  divider as every other (`shell/components/Divider.tsx`): a drag holds the
  pointer, and only the pointer ends it (release, cancel, a lost capture, a
  move with no button held). The window losing the focus does not: a press
  beside a browser's page that has the keys gives them back to the page a few
  milliseconds later, with the button held. Its line sits on whole pixels.
- **Keys:** where the keyboard is in a Workspace's panes, `<D-q>x`, `<D-q>,`
  and `<D-q>n`/`<D-q>p` are pane commands; `V` and `<D-v>` of the right
  area are unbound.

### A pane holds a stack; the top is shown

A pane of the tree holds a stack of pages and shows the top one
(`model/layoutTree.ts`: the leaf is its top, `under` what it covers;
`pushPage`, `pop`, `uncover`). The pane is named by what it shows, so the
pane's id, its label, the keyboard and the zoom follow the top. The stack
is written with the tree and read back (`readLayout`).

- **`devhub <file>` typed in one of DevHub's terminals** opens an Editor
  window _over_ that terminal (`TreeLayout.push`): the terminal's PTY runs
  on under it, and the command waits in the foreground, as an editor run in
  a terminal does, so `EDITOR=devhub` works for `git commit` and for a TUI
  Agent calling `$EDITOR`. The terminal is found by the command's
  controlling tty against the PTY list (`TreeLayout.holder`), the rule
  `pane … self` reads a caller by, not by an environment variable. The
  command sends its tty and a marker with the open (`terminalMarkerPath`);
  the answer's `waiting` says the file landed over its terminal, and the
  marker is removed when the window's pane is gone from the tree
  (`main/pane/paneWaits.ts`). Anywhere else `devhub <file>` returns at once
  and `--wait` waits as before. A bare `devhub` there is the same with an
  empty buffer (an editor run with no file): its `activate` carries the tty
  and marker, and only away from DevHub's terminals does it just bring
  DevHub to the front.
- **Ending the top gives the pane back.** The Editor's own quits (`:q`,
  `:wq`, `:qa`) are `pane close --top`: only what the pane shows ends, and
  what it was opened over is shown again with the keyboard. A pane with
  nothing under closes as before. A page that ends by itself (the window
  gone from the Editor, the shell exiting under a window) leaves its pane
  the same way at the next agreement.
- **Closing the pane** (`<D-q>x`, `pane close`) ends everything it holds,
  page to each kind's refusal, all or none; the refusal names the pane
  the person sees.
- A window split from the top (`:vs`) is an ordinary sibling and stays
  when the top closes.

Not done: `devhub a b` (several files in one window; the command takes one
path), and a terminal inside a container (its tty is another namespace's)
opens the ordinary way.

#### The stack as a glance (addendum)

"Open over this pane" is one mechanism with several entries: `devhub
<file>` in a DevHub terminal, and Alt+click on a file link in an Agent's
conversation (an Editor window over the Agent's pane; a plain click keeps
the ordinary opens rule). An Agent showing something by itself never opens
over its own pane.

- **Back** is closing the top: `<D-q>x` is `pane close focused --top`, so
  it ends only what the pane shows (that kind's refusal applies) and the
  pane goes with the last thing it holds. `pane close` without `--top`
  closes the whole stack.
- **Detach** (`pane detach`, the command `detach_page`): the top becomes an
  ordinary pane to the right, with the keyboard, and the pane shows what
  was beneath. A `devhub <file>` that waits keeps waiting on its window:
  the wait is on the pane's id, which the detached pane keeps.

`detach_page` is `<D-q>d`, and `dismiss_alert` moved to `<D-q>D`. The
glance gesture is "add Alt to whatever opens": in a conversation a click
opens and Alt+click glances (a file: an Editor window over the Agent's
pane; a web link: a browser view over it); in a terminal Cmd+click opens and
Cmd+Alt+click glances (a URL: a browser view over the pane; a file path: an
Editor window over it). Still open: a pane shows no handle, so "what this
is over" with back and detach on it is not drawn.

#### A browser view; only panes on screen compete (addenda)

- **A browser is a view in a pane**, with the Workspace's web tabs in a
  strip inside it ([browser.md](../browser.md)). The leaf is unchanged: a
  `browser` pane whose page is the web tab shown. What is new is that
  the kind says its panes are views (`PageKindPort.views`): a page to
  show goes into the view on screen before a pane is made, a view shows
  another page by `pane switch` (`showInView`), and a view whose page
  ended shows another instead of closing.
- **A shared page's one live rendering goes to the tab on screen**
  (`drawnElsewhere`): only the panes of that tab compete. With one pane of
  the page there, it is live, whichever tab drew it before, so changing
  tab never shows a placeholder. A dimmed placeholder exists only when the
  tab on screen holds two or more panes of one page: the one that took
  it last is live, pressing another takes it, and closing the live one
  returns it to the most recent that remains.

### A pane's page is never replaced (addendum)

The requirement: 「直近エクスプローラにドロップしてもファイルにそのページを変えない、
というのがあったと思うんですが、これは他のページも同様に、ペーンの中に
マウントされたページは不変であって、そのページが変わることはないというふうに
想定してください。」

A page mounted in a pane stays that pane's page until the pane closes
(or, in a stack, until what covers it ends). Nothing puts another page in
its place — not a drop, not an open from another page, not main, the CLI,
an Agent, an extension or a language server. What is shown anew goes
where it is shown already, else to a pane of its own by the one rule
(`TreeLayout.show`, `split`, `newTab`).

An Agent's pane is not kept in agreement with the Agents there are: it
follows from them (`model/agentSeats.ts`). The layout kept is what was last
arranged (`AppModel.arrange`, its one write); reading it (`terminalLayout`)
leaves out the panes of Agents that are gone or shown elsewhere (the leader,
one shown in its parent's conversation) and gives an Agent with no pane a
tab of its own, the last, always under the same pane id. Every other kind's
pages live outside the model, and `main/pane/pageAgreement.ts` makes the
layout agree with them.

- **In the model** (`model/layoutTree.ts`): a leaf's page is fixed. The
  one operation that shows another page in a pane, `showInView`, is refused
  for every kind but a view (`VIEWS`: the browser view, whose web tabs
  are its own content, as a browser's tabs are: its strip pressed, a web
  tab brought forward in it, the one it showed closed). The Orchestrator's
  locked tab, when its leader becomes another, gets a new pane in that
  place (`lockedPair`), not the old pane given another page. "Open over"
  (`pushPage`, the glance) is not a replacement: the page stays mounted under
  what covers it and comes back when that ends.
- **In the Editor, an Editor window is one page that shows its buffers
  in turn, and switching it is not a replacement** (the Editor
  page is one page that shows its buffers in turn; showing another is the
  page's own doing, as `:e` and `gd` are, and a browser page moving to
  another URL is its own doing too). So every open from outside a
  window's own commands goes as Vim and nvim-tree put it, by one
  mechanism ([editor.md](../editor.md) "Where a file opened from outside
  goes"; `page/openOutside.ts` names the window, `session/open.ts`
  `openChosen` decides): the file tree, `<CR>` on a result list (as Vim's
  quickfix), a preview's link, a language server's `showDocument` and
  main's opens (`devhub <file>`, a link, an Agent's) open in the Editor
  window last used (`EditorController.textWindow`, back past the tree, a
  list, a preview, a browser or a terminal), a file dropped on an Editor
  window in that window; it switches its buffer, as a jump (`CTRL-O`
  comes back), even when another window shows the file (Vim's `switchbuf`
  default, `uselast`). The tree's `<C-v>` and `<C-x>` open a new window
  right of it and below it. With no Editor window in the tab: the window
  that shows the file already, else a new window beside the page the
  route concerns (right of the tree, a preview or the current window,
  above a result list).
- **No other page is ever put in a pane's place, and above all never an
  Editor window in place of a page that is not one** (a browser, a
  terminal, an Agent, the tree, a result list, a preview, the LSP trace):
  a file dropped on a list or a preview goes beside it, a preview's link
  leaves the preview as it is, and the file tree's drop is the tree's
  (a move).
- **The keys.** A person's open gives the keys to the window it opened
  in (a click in the tree leaves them to the tree). An Agent's open
  (`devhub <file>` in its pane) and a server's `showDocument` without
  `takeFocus` leave them where they are.

### The words

Four layers, in the words the person reads and the code uses:

| Layer     | 日本語         | What it is                                                                                                                                   |
| --------- | -------------- | -------------------------------------------------------------------------------------------------------------------------------------------- |
| workspace | ワークスペース | A folder on a machine, with its tabs.                                                                                                        |
| tab       | タブ           | One arrangement of panes.                                                                                                                    |
| pane      | ペーン         | A rectangle of a tab. It holds pages as a stack and shows the top one.                                                                       |
| page      | ページ         | What a pane shows: a terminal, an Agent, an Editor window, a browser view, an extension page, a group chat, a board, a file tree (its kind). |

A page is **owned** (固有ページ: a terminal, an Agent, an Editor window —
made for its pane, ended with it, never shown twice) or **shared**
(共有ページ: a browser tab, an extension's page, the group chat, a board —
it lives in its Workspace, and panes show it). An extension's "page" is
one kind of page. "Window" means the application window only.

The code was renamed in one commit (place, resident, subject → pane,
page; `kind: "pane"` and `page` in a saved layout). A layout saved in the
old words does not read, like any damaged one: what was running — its
terminals, Agents and Editor windows — comes back as a tab each
(`takeIn`), and the person is told once, with where the file is kept as it
was (`Mend`).
`pane list --json` says `page` where it said `subject`.

### Two constraints said on a node: a locked tab, bound panes

Both are one fact on a node of the tree, asked in one place by every
operation (`allowed`, `landingPane`, `unitOf` in `model/layoutTree.ts`), not
by the callers.

- **A locked tab** (`locked` on the tab). Its panes and their arrangement
  do not change and it is never closed: no close, move, swap, rotate,
  detach or change of what a pane shows, no pane moved into it, and the
  tab keeps its position. The tab carries a lock mark in the strip, where
  a close button would be, and the strip is drawn for it also when it is
  the only tab (`stripShown`). A refusal (`LockedRefusal`) is answered
  where it was asked: a key or a press on the tree's UI gets no sentence,
  the lock mark is emphasised for a moment (a brief highlight under
  reduced motion); a typed command (the `<D-q>:` line, an Ex command) and
  the CLI get one Japanese sentence where they were typed. What still
  moves: the keyboard, the shares, the zoom, every key inside a page. It
  takes no pane. A pane the person asks for in it with their own hand (a
  split, "the same", the chooser: `PaneCaller.own`) is refused like the
  rest, before anything is asked: landing in another tab would surprise.
  A pane asked for on another's behalf (the leader's or another Agent's
  `term run` or split, the CLI, an extension, a browser view, a page
  shown) is made in the nearest ordinary tab of the Workspace, beside
  that tab's pane with the keys, or in a tab of its own when there is
  none (`landingPane`). The person's new-tab key works as anywhere. The
  person's own press on a file link
  in it opens over the pane instead (`orOver`, the glance) and comes back
  with `<D-q>x`; detaching it is refused. A locked tab keeps its panes
  when a page is gone. The tabs beside it are ordinary: made, closed,
  arranged, and what still runs with no pane is taken in as one.
- **Bound panes** (`bound` on a split of exactly two panes; `pane split
--bound`). One unit: closing either closes both (all or none, each
  page's refusal applies); move, swap, rotate, to its own tab and to
  another tab take the pair as it is; a split asked from a member lands
  beside the pair. The share between the two resizes, the keyboard moves
  between them, each zooms by itself, a page opens over either. When one
  member's page ends by itself the partner is closed too; if the
  partner's kind refuses (unsaved changes, a turn in progress) it stays,
  an ordinary pane, and the person is told why in one sentence: nothing
  unsaved is lost. What bound the two can undo it: `pane close --alone`
  closes one member and leaves the other an ordinary pane (the Markdown
  preview turned off).
  The seam between the two carries the link mark. `pane list` says each
  one's `bound` partner.

The locked tab's first use is the Orchestrator
(`docs/orchestrator.md`): its row's Workspace is an ordinary Workspace
whose first tab is locked, [board | leader], worked out from who leads as
the layout is read (`model/agentSeats.ts`, `lockedPair`); the board's own tabs, its
share setting, the half-focus wire and the `<D-q>o` swap are gone, and the
board and the leader are two pages drawn at their panes like any other.

The first use is the Markdown preview (`docs/editor.md`): `:preview` makes
a preview pane bound to the Editor window it was asked from, drawing
whatever Markdown buffer that window shows. This replaces a preview
tied to a buffer.

## 2. A terminal's grants: what Agents may do with a terminal is that terminal's (2026-12)

Replaces the Workspace's terminal access (record 1, 4, its last paragraph;
Off, Text only, Full access). What record 1 says of owners, of a pane the
person let a caller have, and of the question stands.

**Why.** What anyone but the person may do with the person's terminals was
one level per Workspace, a ladder of three, with its own store, its own
status item of exclusive choices, its own commands, its own CLI verb and
its own Settings row. The browser's permissions had become grants: a list
of independent checks with one store, one card of checked rows, one
Settings group of defaults. Two mechanisms for the same kind of thing is
the defect; and a Workspace-wide level could not say "Agents may read this
log but not that shell", nor leave one terminal in an Agent's hands
without opening every other.

**The decision.** Each terminal carries what Agents are allowed to do with
it, as grants of the one grant list (`model/grants.ts`, the group
ターミナル):

| Grant                          | Anyone but the person may                                                                                              |
| ------------------------------ | ---------------------------------------------------------------------------------------------------------------------- |
| **画面を読む** (`read`)        | read what the terminal shows (`term capture`, `term wait`)                                                             |
| **文字を打つ** (`type`)        | write text and keys that only edit or move; what runs something asks the person first (record 1's question, unchanged) |
| **確かめずに実行する** (`run`) | write what runs something (Return, a control or Alt key, a function key, a paste with a newline) without the question  |

They are what the three levels distinguished and nothing more: Off was
none, Text only `read` and `type`, Full access all three. As grants they
are independent checks, so the sets the ladder could not say exist and
mean what their parts mean (`terminalVerdict`, `model/terminalAccess.ts`):

- `type` without `read`: an Agent writes to a terminal it cannot look at.
- `read` alone: it looks and writes nothing.
- `run` without `type`: nothing is written. Writing at all is `type`;
  `run` only takes the question away. As the browser's file and login
  grants do nothing without a container grant, `run` does nothing alone,
  and the card's hint says so.

**How they meet the owners.** A pane's owner and a pane let to a caller
(`pane share`, 「このペーン」) are per caller and stay what they were; the
grants are per terminal and for every caller but the person. The gate asks
both, in this order:

- Reading goes with `read`; without it, only in a pane within the
  caller's reach (its own, or let to it), whose output is what it ran or
  was handed. This is what Off kept readable.
- Writing needs `type`, the caller's own pane and one let to it included:
  refused at once, nobody asked, as at Off. A terminal with `type` off is
  one the person wants nothing written to.
- What runs something goes with `run`, or in a pane the person let the
  caller have; otherwise the person is asked, the caller's own pane
  included (record 1: an Agent's `term run` ran a command nobody had
  allowed). A grant taken away while the question waits makes the answer
  too late.
- Arranging, stopping and closing panes are apart from the grants, as
  they were from the level.

**Per terminal, not per Agent.** The browser's grants are held by an
Agent: the browser is DevHub's, and what is guarded is what each Agent
reaches in it. A terminal is the person's, and what is guarded is the
terminal, from every caller that is not the person: an Agent, and a
`devhub` run outside DevHub, which is no Agent and could hold no grant.
So the holder is the terminal (its pane, by id), and the mechanism is the
same with another holder: the same list and words, the same list
operations, one store (`GrantStore`, `model/grantStore.ts`: the person's
choice for a holder, else the settings' default read each time) that
`BrowserHost` uses for Agents and the controller for terminals, one
status item builder with the same card of checked rows, one Settings
group. Per pane rather than per tab or per Workspace: a pane is the
terminal the person looks at and the unit every `pane` and `term` line
names; a coarser unit is a default, and the default is a setting.

**What a terminal starts with.** `[terminal] agent_access`, a string array
of the terminal grants like `[browser] agent_access` and `[secrets]
agent_access` are of theirs; default `["read", "type"]`, what Text only
was, so nothing an Agent did stops working and nothing runs without the
person's word. A terminal the person has not set follows the setting as
it is now; the person's first check or uncheck holds that terminal's
whole list for this run, kept nowhere; it is the pane's (by its id), so
it reaches no other terminal, and it ends with the terminal (below). A terminal that is not made yet (`term run`, `pane split|tab
new -- CMD`) is judged by the default it would start with: without `type`
it is refused, with `run` it is not asked, otherwise the person is asked
as before. A terminal with no command is made as before.

**The key is the same key, with another type.** `[terminal] agent_access`
was a string (`"off"`, `"text"`, `"full"`); it is an array now. Nothing is
migrated and nothing is read silently: a file that still holds the string
is refused at that key (`invalid_type`, `terminal.agent_access`) with the
key's own sentence — the array form, the three grants, and how each of
the three old values is written — in the notice at start, the Settings
window and `settings check`. A new key name would have had the
unknown-key report say it instead, but with no sentence of its own, and
`<table> agent_access` is the one name for "what Agents start with" in
every table: a second name for the terminal's would be a second form of
one thing.

**A choice ends with its terminal, whichever way that ends.** The
choices are kept to the terminals that are in a Workspace's tree, shown
or under another page (`held`, `model/layoutShape.ts`), and that is read
off the trees whenever the projection changes
(`PaneTerminals.forgetEnded`, `GrantStore.keepOnly`), not told
at each way a pane ends.

- Why: a pane ends in more ways than the one that used to drop its
  choice (`pane close`, a finished `term run`). Closed from the window,
  its program ended, its server lost, its Workspace closed: none of those
  went through the pane service, so the choice stayed in the store for
  the rest of the run. Each way told separately is a list to keep
  complete; every way leaves the trees, so the trees are asked.
- What it rules out: a terminal that comes later, or comes back under
  the id it had (a session left running on a host whose Workspace is
  closed and opened again), holding what the person chose for the one
  before. It starts from the settings' default, as a terminal does after
  DevHub restarts.
- A terminal under an Editor window is in the tree and keeps its choice:
  dropped, a terminal the person had narrowed would show again with the
  default, which is more.
- The cost, accepted: a narrowed terminal whose Workspace is closed and
  opened again is at the default afterwards, as after a restart. What
  must hold for every terminal is the setting's, not a choice.
- Who opened a pane (`pane-owners.json`) is kept for the same pages, the
  ones a Workspace's tree holds, shown or covered (`PaneLayout.held`): a
  terminal an Agent opened is still that Agent's when the Editor window
  over it ends. Kept to the panes listed, the record would go while the
  window is up and the terminal would come back as the person's, which
  the Agent that opened it could no longer arrange or close.
- That record is not brought in line where the choices are. It is kept
  across restarts and is brought in line with a Workspace's tree when its
  panes are read (`PanesNow.keepOwners`), after the terminals found
  running are taken into the tree; read off the trees at start it would
  lose the owner of one the tree does not have yet.

**A default that cannot be read gives nothing.** One rule for every key
that holds the grants a holder starts with (`[terminal]`, `[browser]`,
`[secrets]`, `[ssh]` `agent_access`, and any list of grants given a
default later: a line of the declaration), kept in one place (`GRANT_DEFAULTS` and `readConfig`,
`model/config.ts`): the default DevHub ships is for a file that does not
have the key. A key that is there and is not a list of its grants' names
— a string, a number, a list with a name that is not one of them, the
terminal's old level — gives no grants at all, and its entry in the
notice says so after saying how the key is written, with `[]` for none
and removing the key for DevHub's default.

- Why not the default, as for every other entry left out: an entry left
  out reads as a file without it, and for a grant that is wrong in one
  direction. What the person wrote may have been less than the default (a
  file that said `"off"` got reading and typing in every terminal until
  it was rewritten), and DevHub must never give more than the file asked
  for. Nothing is the one value that cannot be more.
- Why one rule and not a check in each key's reader: with one, the
  default of the next list of grants is closed by being declared, and
  cannot be forgotten. `[browser]` and `[secrets]` were closed before
  only because their defaults happen to be empty.
- Only the key: a list with one unknown name gives none of its names
  (a list half-read is not the one the person wrote), and the rest of its
  table and of the file applies as before.
- The strict reading (`parseConfig`, what a save is checked with) is not
  changed: it refuses the whole document at that key, and never puts a
  value in its place.
- With the reload question (`decisions/settings-reload.md`): a file
  changed outside DevHub is read by the same reader before it is asked
  about, so a key made unreadable shows in the diff as the grants going,
  and is in force as none once the person accepts. A file whose
  unreadable key leaves the settings as they are (they were none already)
  is taken unasked, as any file that changes no setting is, and the
  notice names the key. Until the person answers, DevHub runs on what it
  had, for this key as for every other: that is the reload rule's, and a
  narrower grant waiting to be accepted is the same wait as a wider one.
- A save is still refused while an entry is unreadable (`whole`), so the
  nothing in force is never written over what the person wrote.

**A permission that cannot be read is at its strictest.** The rule above
is one case of a wider one, kept in one list (`PERMISSIONS`,
`model/config.ts`): a line for each key of `settings.toml` that opens
something, with the least it can mean:

| Key                                                            | Its strictest value                                                      |
| -------------------------------------------------------------- | ------------------------------------------------------------------------ |
| `[terminal]`, `[browser]`, `[secrets]`, `[ssh]` `agent_access` | `[]`: no grants                                                          |
| `[terminal] remote_clipboard_read`                             | `false`: no host reads the clipboard                                     |
| `[agents.claude] mode`                                         | `"default"`: what it would change waits for the person                   |
| `[agents.codex] mode`                                          | `"read-only"`: a sandbox that writes nothing, its requests to the person |
| `[agents.antigravity] mode`                                    | `"default"`                                                              |
| `[agents] ask_before_commands`                                 | the built-in list whole, and every entry that reads                      |
| `[orchestrator] permissions`                                   | `[]`: the Orchestrator runs nothing unasked                              |
| `[web] host`                                                   | the loopback (`decisions/web-ui.md`, record 2)                           |

What is there and cannot be read is read as that least, at whichever
depth the reading fails:

- **The key**, or something in it: the key holds its strictest value.
- **A table that holds some** (`terminal = 5`): the table is read as its
  permissions at their strictest values and nothing else. Left out as
  any other entry is, it would read as a file without the table, and
  every terminal would get DevHub's default grants.
- **The file** (not TOML, or not readable, when DevHub starts): DevHub
  runs on the defaults with every permission at its strictest value
  (`closedConfig`), not on the defaults. Until a file reads, no Agent is
  granted anything in a terminal, the browser, for a secret or by ssh,
  every Agent starts in the mode that asks, and the Orchestrator runs
  nothing unasked.

In each case the notice names every key that was closed with the value
in force (`terminal.agent_access = []`), read off the same list, and for
the file it says what ends it: the file fixed and saved is read at once,
as a file is at launch.

- Why the file too: a file that does not parse may have said
  `agent_access = []`, and one stray character in it would otherwise give
  every Agent reading and typing in every terminal for the whole run.
  What it asked for cannot be known, so nothing it could have withheld
  is given.
- Why only at launch: a file that stops reading later leaves DevHub on
  the settings it last accepted, which the person saw and may have
  answered for (`decisions/settings-reload.md`). Those are what the file
  asked for; there is nothing to close.
- Why one list: what follows from a key being a permission (the reader,
  what the launch runs on, the notice, the check, the skill's text) is
  read off its line, so the next one is closed by being declared, and a
  special case in the reader cannot be forgotten. What makes a key a
  line: its value lets someone other than the person do more, and its
  default is more than the least it can mean (or, for a list of grants,
  may become so: all four are lines).
- The first file that reads ends it, by the rule for a file at launch:
  read, not asked about. There is nothing in use that the person
  accepted for the question to compare with.
- The mode that asks, not `plan`: a plan mode holds a session to
  proposing, which is another way of working, not a narrower permission
  for the same work. The plain mode is the same work with each change
  asked of the person. The strictest mode of each CLI is named beside
  its modes (`STRICTEST_CLI_MODE`, `model/cliDefaults.ts`).
- `ask_before_commands` has no one strictest value, because asking before
  more is the strict side: its line computes it from what the file has
  (`decisions/agents.md`, "A list that cannot be read asks before
  more"). Every other line is one value.
- Not a line: a key whose default is the least it can mean today
  (`[web] enabled`, `[secrets] for_agents`), where an entry left out
  already reads as the least; it becomes a line the day its default is
  more. The keys of tables the person names (an extension's, a language
  server's, an Agent action's) are not lines either: this list holds
  keys with one path.

**Where the person sees and changes it.**

- The terminal's page: one item on the right of the status bar, the
  terminal's glyph with 許可 and how many grants are on, or `許可なし`
  (as short whatever is on; `docs/design-language.md`, "Status bar");
  its card is the checked rows of the Agents' card (`CheckMenu`), one
  press checks or unchecks one grant of that terminal.
- `pane access [<pane>] [--read on|off] [--type on|off] [--run on|off]`,
  a line of the `pane` command like `pane share`: with no flag it says the
  pane's grants, to anyone; with one it sets them, the person's only. The
  status item runs it for its pane, the command line for the pane with
  the keys, and `devhub --tell pane access` from a shell. There is no
  separate command per grant and no verb of its own: the pane grammar
  already names a pane and already has the person-only line.
- Settings, General, 「エージェントの許可の既定」: the terminal grants are
  three more switches of the same group, marked （ターミナル）, writing
  `[terminal] agent_access` (which the Terminal screen's Reset resets
  with the rest of `[terminal]`; the Agents' defaults are no screen's
  scope, secrets record 8).
- `pane list` says each terminal's grants on its row and the default on
  its first line, for an Agent to read before it tries.

**What is gone, with no alias.** The level and its words
(`model/terminalModes.ts`, `TerminalAccessStore`), `devhub --tell
terminal-access`, the commands `toggle_terminal_agents` and
`terminal_access_full` / `_text` / `_off`, the status bar's Full access ·
Text only · Off, the Settings row ターミナル ▸ エージェント, the snapshot's
`agentAccess`, and the phone's terminal item. The phone showed the
Workspace's level on an Agent's page; it has no page of a terminal, so it
has nowhere a terminal's grants would stand, and it sets none. One switch
that turned a whole Workspace's terminals off is not kept either: the
default in Settings reaches every terminal the person has not set, at
once, and is the one place for "all of them".

**Refusals.** A refusal for want of a grant names the terminal, the grant
by its label, what was not done, that the grants are that terminal's and
the person's to set, the words to pass on with where the person checks it
(the terminal's status item, the command line's `pane access`), that it
does not retry or reach the terminal another way, and what to do when
nobody can be asked (`terminalGrantRefusal`). A new terminal's names the
setting instead (`newTerminalRefusal`). `pane access` and `pane list` are
never refused for reading, so a grant that is off stays visible.

**Not in this.** A terminal Agent's pane has no status item of its own
for these (terminal Agents are on their way out); its pane follows the
default, and `pane access <pane>` sets it. The grants guard against a
mistake, not an adversary, as record 1 says of the gate.

## 3. What nobody answered is not a no (2026-12)

Changes record 1 ("No answer within 90 seconds, the question closed, or the
asking command gone, is no").

Closing the question is still the person's no. With no answer within 90
seconds, or the asking command gone, nothing is done either, and the caller
is told that nobody answered, never that the person refused: an Agent told
"the person refused" gives the work up, or reports a decision that nobody
made, where asking again later is what is called for. The three outcomes are
one type, given by the one register of questions
(`main/questions/questions.ts`), so no asker words them for itself.

## 4. A pane's middle is its page's first; Agents are grouped by putting them together (2026-12)

Changes record 1 (a pane let go on another's middle swaps the two).

**The requirement.** A group chat is to be made of Agents that exist, by
laying one's pane over another's, and a page is to have a way to register
what it does with what is dropped on it. Dragging a pane already meant
moving it, so the two had to be told apart before the pane is let go.

**What was decided.**

1. **One table for every kind of thing dragged** (`docs/page-drops.md`).
   A page says of files and of a page of DevHub alike where it takes them,
   what will happen, or why it will not. The layout's sides are the one thing
   that is not a page's: they are the layout's, whatever is there.
2. **The sides mean beside, the middle means with.** A pane's middle is
   offered to the page there; only a page that says it takes what is dragged
   has it. So an Agent on an Agent groups, and a terminal on an Agent, or
   anything on a terminal, swaps as it did. The swap of two Agents is under
   the copy modifier, and the words beside the pointer name that key while
   the middle offers the group, so nobody who swaps today is lost.
3. **Said before, in words.** Every place says beside the pointer what
   letting go does there, the layout's own places too: a mark over half a
   pane shows where, not what. A refusal is said there with its reason, not
   after the drop.
4. **Taking it back is exact.** A middle is where people let go by habit.
   Joining tells no Agent anything, so 取り消す leaves none of it: the
   group, its log, the tab on screen and the keyboard's place are as they
   were.
5. **Who may join is decided once** (`joinRefusal`), for the group page's
   own menu and for these. An Agent whose machine does not answer joins by
   either: the group waits for it as for any member.

**Not taken.** A modifier for the group and the plain middle for the swap:
the person who has not read about it would never find the group. A question
at the drop (group, or swap?): one more step for each swap, and what is
dragged already says which is likely. A row of the Sidebar let go on another
row: there it reorders, and the two meanings on one short row could not be
told apart by the pointer; the row's menu groups. Hiding the panes of the
members once grouped: they are the Agents' own conversations, and a group
that took them off the screen would be harder to go back from.

## 5. A terminal that went while DevHub was not running gets a new shell (2026-12)

Changes record 1 ("Panes whose programs were not seen to end are lost, said
so, and never replaced"), for the panes the first reading of a run finds gone.
What it says of a server that dies under a running DevHub stands.

**What it was like.** After a restart of the machine every terminal's PTY is
gone, so each Workspace lost its terminal panes as it was first shown, and one
that kept another pane said so as a failure of an operation on a pane. The
arrangement the person had made had to be made again, on every restart, and
what the notice named as wrong was a restart.

**What was decided.**

1. **The pane stays and gets a new shell where the old one was**: the same
   pane, in the folder its program was in last, or in the Workspace's
   container. A pane is the person's arrangement, which the program going did
   not undo; an Editor window and a web page come back in theirs. What ran is
   not run again: DevHub does not know whether that is wanted.
2. **As the Workspace is first shown, not at the launch.** The first reading
   makes them (`TreeLayout.anew`), and a view that comes before it waits for
   it. A Workspace nobody looks at starts nothing, and a machine that does not
   answer keeps its panes as they are until it does.
3. **Whatever the reason they went.** A program that ended by itself while
   DevHub was away cannot be told from one the machine took, once the server
   is gone; a shell where a finished command was costs one close.
4. **One quiet sentence a run**, not one for each Workspace, and no failure.
   A shell that could not be started is one, with its reason, and its pane
   leaves. A folder that is gone is no reason: the shell opens in the
   Workspace's.
5. **The folder is kept while the terminal runs** (`terminal-places.json`,
   `main/pane/terminalPlaces.ts`), because nobody can say it afterwards. It is
   not in the tree: a `cd` is no change of the arrangement.

**Not taken.** The same for a server that dies under a running DevHub: that is
no restart but something wrong, which may happen again at once, and shells
started in answer would hide it.

## 6. A terminal's grants follow the setting, grant by grant (2026-12)

This changes "A terminal's grants" ("What a terminal starts with", and the
store it names): the person's first check on a terminal does not hold its
whole list. Every terminal follows `[terminal] agent_access` as it is now,
with only the grants the person checked or unchecked on it over that. The
rule and why are the Agents' (`docs/decisions/secrets.md`, record 24), whose
store it is.
