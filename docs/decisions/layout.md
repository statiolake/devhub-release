# One layout, DevHub's: decision records

Why a Workspace's terminals, and later everything else in its window, are
laid out by DevHub and reached through one command surface (`pane`, `term`),
and where the process server under them stops. Append-only, the oldest first:
a record is never edited to match a later change; a later decision is a new
record that names the one it changes.

## 1. DevHub owns the layout; the backend only holds processes (2026-12)

### The owner's rulings

Quoted as given:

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
   "this pane" to a question). Running something in a terminal — Return or
   another control or Alt key, a function key, a paste with a newline, a
   new terminal given a command (`term run`, `pane split|tab new -- CMD`) —
   asks the person in every pane but one they let the caller have, the
   caller's own included (statiolake/project-items#272: an Agent's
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
   statiolake/project-items#25's guard ("Enter is refused"), made a rule.
   It guards against a mistake, not an adversary: until step 3 an Agent's
   processes can still reach tmux itself.
   All of this is the Workspace's terminal access at Text only, its
   default: at Off nothing is written to its terminals by anyone but the
   person, at Full access running asks nothing
   (`docs/terminal-permission.md`).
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
  an Agent and is said once, as a notice naming the id.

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
   which is the safe side.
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
   stop — knows only the port; `pty/fakePtyServer.ts` stands in for it in vitest.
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
   - _Mouse input._ No caller sends a PTY the mouse yet (a surface's mouse
     goes through its control client); it joins the port with the part
     above.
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
  - `exited` for a PTY kept after its program carries the status or signal
    (`pane-died`, known within the probed ~10 ms); for one not kept it is
    its window closing (`%window-close`), with neither. `pane-died` is a
    window's hook in tmux (`set-hook` on a session sets it on one window
    only), so each PTY window carries its own.
  - `kill` ends the program and what it started (the process tree), a
    terminal pane's included: `pane close` used to be tmux's hang-up only.

**The tmux side.** One hidden session per machine, `devhub-pty`
(`window-size manual`, no status line), one window per PTY named and
marked by DevHub's id (`@devhub-pty=<id>`, with its owner, Workspace and
kind). One control client per machine in the pty host
(`pty/tmux/machineStream.ts`): a PTY's output is switched on only while it
is watched (`refresh-client -A`); `pause-after` drops a PTY that writes
faster than it is read, and its watchers get `resync` and a fresh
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
  tree re-agrees, so a `--keep` pane stays, read as ended. Measured in the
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
  then). The file tree comes fixed at its 30 columns (`edgeSplit`).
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
  terminal socket closes every session of DevHub's on the old socket —
  `devhub-pty` among them, so its PTYs end — and the next PTY started
  makes the server on the new one (`shell/socketChange.ts`).
- **tmux is a hidden PTY server, and reads nothing of the person's.** The
  server is made by the first PTY spawned (`bootstrapAbsentServer`), with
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
  command that saw the loss raises (`TmuxTerminalRuntime.streamLost`, said
  once per server, and not when DevHub was ending that server itself).
  The programs lived in that server and nothing brings them back: every
  Workspace on the machine loses its tree (`TreeLayout.serverLost`), and
  its page says so, with the reason (`Workspace.terminalEnded`) and one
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
  moment it was `given` the rendering. `renderings()`
  (`model/layoutTree.ts`) says, for every leaf, whether it draws the
  page live or is a dimmed placeholder that says where the page is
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
- **One rule for every close: a kind may refuse to end its page, and
  says why.** The Editor refuses for the last window on a modified buffer,
  a terminal for a foreground program other than its shell, an Agent for
  a turn in progress. `!` (`--force` from the CLI) overrides. A close of
  several is all or nothing and names every refuser. On another's behalf
  (the CLI, an Agent, an extension) the refusal is an error that gives
  the forced form; by the person's own hand in the window (a key, the `:`
  line, a close button) it is their intent, so it is a question that says
  what would be lost, close anyway or cancel — never a failure.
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
- **The pane border** is its own component (`shell/pane/PaneSeam.tsx`): a
  drag holds the pointer and covers pages under it, and ends on release,
  cancel, a lost capture or the window losing focus. Its line sits on
  whole pixels.
- **Keys:** where the keyboard is in a Workspace's panes, `<D-q>x`, `<D-q>,`
  and `<D-q>n`/`<D-q>p` are pane commands; `V` and `<D-v>` of the right
  area are unbound.

### A pane holds a stack; the top is shown

A pane of the tree holds a stack of pages and shows the top one
(`model/layoutTree.ts`: the leaf is its top, `under` what it covers;
`push`, `pop`, `uncover`). The pane is named by what it shows, so the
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
  another page by `pane switch` (`retarget`), and a view whose page
  ended shows another instead of closing.
- **A shared page's one live rendering goes to the tab on screen**
  (`renderings`): only the panes of that tab compete. With one pane of
  the page there, it is live, whichever tab drew it before, so changing
  tab never shows a placeholder. A dimmed placeholder exists only when the
  tab on screen holds two or more panes of one page: the one that took
  it last is live, pressing another takes it, and closing the live one
  returns it to the most recent that remains.

### A pane's page is never replaced (addendum)

The owner: 「直近エクスプローラにドロップしてもファイルにそのページを変えない、
というのがあったと思うんですが、これは他のページも同様に、ペーンの中に
マウントされたページは不変であって、そのページが変わることはないというふうに
想定してください。」

A page mounted in a pane stays that pane's page until the pane closes
(or, in a stack, until what covers it ends). Nothing puts another page in
its place — not a drop, not an open from another page, not main, the CLI,
an Agent, an extension or a language server. What is shown anew goes
where it is shown already, else to a pane of its own by the one rule
(`TreeLayout.show`, `split`, `newTab`).

- **In the model** (`model/layoutTree.ts`): a leaf's page is fixed. The
  one operation that shows another page in a pane, `retarget`, is refused
  for every kind but a view (`VIEWS`: the browser view, whose web tabs
  are its own content, as a browser's tabs are: its strip pressed, a web
  tab brought forward in it, the one it showed closed). The Orchestrator's
  locked tab, when its leader becomes another, gets a new pane in that
  place (`lockedPair`), not the old pane given another page. "Open over"
  (`push`, the glance) is not a replacement: the page stays mounted under
  what covers it and comes back when that ends.
- **In the Editor, an Editor window is one page that shows its buffers
  in turn, and switching it is not a replacement** (the owner: the Editor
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
  (a move, statiolake/project-items#324).
- **The keys.** A person's open gives the keys to the window it opened
  in (a click in the tree leaves them to the tree). An Agent's open
  (`devhub <file>` in its pane) and a server's `showDocument` without
  `takeFocus` leave them where they are (#335).

### The words (addendum A1)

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
(`takeIn`), and the person is told once (`LAYOUT_RESET_NOTICE`).
`pane list --json` says `page` where it said `subject`.

### Two constraints said on a node: a locked tab, bound panes (addenda A6, A8)

Both are one fact on a node of the tree, asked in one place by every
operation (`allowed`, `landing`, `unitOf` in `model/layoutTree.ts`), not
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
  none (`landing`). The person's new-tab key works as anywhere. The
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

The locked tab's first use is the Orchestrator (addendum A8,
`docs/orchestrator.md`): its row's Workspace is an ordinary Workspace
whose first tab is locked, [board | leader], kept by the model
(`AppModel.keepOrchestratorTab`, `lockedPair`); the board's own tabs, its
share setting, the half-focus wire and the `<D-q>o` swap are gone, and the
board and the leader are two pages drawn at their panes like any other.

The first use is the Markdown preview (`docs/editor.md`): `:preview` makes
a preview pane bound to the Editor window it was asked from, drawing
whatever Markdown buffer that window shows. This replaces addendum A3
(the preview tied to a buffer).
