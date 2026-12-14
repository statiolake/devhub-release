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
   its tabs, the panes in them, and what is in each pane (a _resident_: a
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
   person's. The person may do anything. Anyone else may do anything in a
   pane of its own, or one the person let it have (`pane share`, or
   "this pane" to a question). In the person's other panes it may look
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
   4. _The Editor, the browser and extension pages become residents_ of
      the layout: `pane split --editor|--browser|--page`.
   5. _An Agent's conversation becomes a resident_: `pane split --agent`.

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

- A pane's place (`left`, `bottom-right`, …) is read from the tab's layout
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
     (`ptyHost/control/`), and an exit is still seen by the next round.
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
PTY marks (`@devhub-pty` = its resident id, the owner, the Workspace, kind
`terminal`). What runs in it — `term type|keys|paste|capture|signal`, what
`term wait` and `term run` read, `pane close` — goes through the port. What
needs tmux's layout is one named seam, `TerminalLayout`
(`main/pane/ports.ts`), with one implementation, `main/pane/tmuxLayout.ts`;
these are its calls, each of which step 3 replaces with DevHub's tree:

| `TerminalLayout` | tmux |
| --- | --- |
| `list` (panes, their tab, place and size) | `list-panes -s`, `#{window_layout}` |
| `split` | `split-window` |
| `newTab` (and `term run`'s tab) | `new-window` |
| `selectTab` | `select-window`, `next-window`, `previous-window` |
| `moveTab` | `swap-window` |
| `focus` | `select-window`, `select-pane` |
| `go` | `select-pane -L/-R/-U/-D` |
| `move` | `break-pane`, `join-pane` |
| `resize` | `resize-pane -x/-y` |
| `equalize` | `select-layout` |
| `zoom` | `resize-pane -Z` |

The port refuses to `resize` a terminal pane: its size is its tab's
layout's until step 3. A pane's id used to be kept in `@devhub-id`; it is
now its PTY id, so a pane from the build before is given a new id on its
first read, and who opened it (`pane-owners.json`, by the old id) is
forgotten: it counts as the person's, the guarded side.

**The boundary.** `pty/boundary.test.ts` lists the files above the port
that still import the runtime, each with the step that removes it:

- `diagnostics/taskTree.ts`, `shell/taskManagerReading.ts`: the Task
  Manager's reading of the tmux server's own processes (server, clients,
  panes). Step 3, when no view attaches a tmux client of its own.
- `shell/terminalWiring.ts`: Workspace terminals as `ws-` sessions (made,
  attached, read for what runs before a quit, moved across a socket
  change). Step 3.
- `shell/appController.ts`: the same, the startup sweep, and the layout
  seam's host. Step 3.

Building each machine's runtime moved beside it
(`main/terminal/terminalRuntimes.ts`), and the Agents' wiring takes the
machines' PTY servers, not their runtimes.

### Step 3 as it lands

Step 3 lands in parts. The first has landed: **DevHub draws a Workspace's
terminal from its own tree.**

- **The tree** is `model/layoutTree.ts`: per Workspace, tabs (one on
  screen), each a split tree of residents with weights, the pane with the
  keyboard and the zoomed pane if any. Pure, and the one spelling of a
  node (same-axis splits flattened, a lone child lifted). It is kept in
  the app model (`terminal_layout_set`), persisted with the Workspace in
  the state file (`terminal_layout`; one that does not read is dropped,
  and the PTYs come back as tabs), and carried on the snapshot to pages.
- **A terminal resident is a PTY** of the machine's PTY server, owner
  `terminal`, of the same id, spawned at the size its place gives it, in
  `devhub-pty` with the Agents. Its environment carries `DEVHUB_PANE` (the
  resident id, which the `devhub` CLI sends as `self`) and `DEVHUB_ORIGIN`;
  no `TMUX`. `TerminalLayout` (`main/pane/ports.ts`) has one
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
  two, and one terminal surface per resident (`resident:<workspace>:<id>`),
  a `PtyView` like an Agent's. Every resident stays mounted while it
  lives, keyed by its id, so a tab change, split, zoom or move never
  attaches again. What the pointer does is a `pane` command (a tab chosen,
  moved or made, a pane clicked, a border double-clicked: equalize), so
  keys, the `:` line and `devhub pane …` do the same; a border dragged is
  `divide` (`model/layoutTree.ts`), the split's new shares. The page tells
  main its area in cells (`paneShown`), which is the size new panes are
  spawned at and starts the terminal when it has none.
- **Scratch's terminal** is a resident like any other: a program left
  running in it survives a restart of DevHub (seen in simulated use, with
  a loop in Scratch and one in a Workspace's second tab, both ticking
  across the restart).
- Closing a Workspace ends its terminal PTYs and nothing else of the
  machine's (`endWorkspaceTerminals`).
