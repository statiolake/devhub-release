# Terminals: the PTYs DevHub draws

A Workspace opens on its terminals: pages of its layout of panes
(`docs/decisions/layout.md`), which is what DevHub lands on at startup and when
a Workspace is opened or selected. There is no placeholder and nothing to start
or stop: a Workspace with nothing in its panes is given a terminal. `Cmd+Q e`
(`focus_editor`) is not the terminal: it brings the Workspace's Editor to its
pane with the keys in it, as `Cmd+Q Cmd+E` does. Files DevHub opens go to the
Workspace's Editor ([`editor.md`](editor.md)); `nvim`, `vim` or any other editor
typed in a terminal is an ordinary program there, drawn as any program's cells.

## The Option key

`terminal.mac_option_is_meta` (`false` | `true` | `"left"`, default `false`)
is what macOS's Option key is in DevHub's own terminals — the Workspace
terminal, pane terminals and Agent panes — and is the Terminal screen's
Keys ▸ Option key popup. It applies at the next key press, no restart.

- `false`: Option types what the keyboard layout puts on it (`≈` for
  Option+X on a US layout; `@`, `{`, `[` on German and the international
  layouts). Alt mappings do not fire: Neovim's `<A-e>` sees `´`, a dead key.
- `true`: Option with a key sends `ESC` and the key (`ESC x`, `ESC X` with
  Shift), which is what Neovim `<A-…>` / `<M-…>` mappings, readline's `M-b`
  and tmux's `M-` bindings read. The characters on Option are gone.
- `"left"`: the left Option is Meta and the right one still composes — iTerm2's
  "Left Option key: Esc+", Ghostty's `macos-option-as-alt = left`.

No key is excepted: under `true` every Option chord is Meta, including the
ones the layout types a character with. On a Japanese (JIS) keyboard `\` is
Option+¥, so under `true` it is `ESC \`; a JIS user who wants Alt mappings
and `\` uses `"left"` and types `\` with the right Option (or keeps `false`).
This is the same answer iTerm2 and Ghostty give.

DevHub decides, per key, whether Option is Meta
(`shell/surfaces/optionKey.ts`). The left Option is followed from its own
keydown and keyup, since a letter's keydown does not say which Option is held;
one already held when the terminal took focus counts as up until it is pressed
again. A refused value is `invalid_mac_option_is_meta`.

In the terminal a Meta chord is
named by its physical key (`code`), read
through the keyboard layout (`shell/surfaces/baseKeys.ts`: what each key
typed without Option, learned from plain keydowns, else Chromium's
`navigator.keyboard.getLayoutMap()`, else US), never by `key`, which is the
Option character (`≈`, `å`, `∫`, a dead key's `Dead`). So the left Option+X
is `M-x` to tmux, Option+Shift+X `M-X`, Option+E
`M-e`, Option+Up `M-Up`, and on JIS Option+@ `M-@` and Option+¥ `M-\`
(`M-|` with Shift). A non-letter whose Shift the layout has not shown yet is
the key and Shift (`M-S-2`). Option+Left and Right are `M-b` and `M-f`,
Cmd+Left, Right and Backspace `C-a`, `C-e` and `C-u`, Ghostty's bindings.

A Meta key sends only its `ESC` sequence. Option+N, E, U, I and `` ` `` are dead
keys on a US layout, and macOS starts their composition before the page sees
the key, so cancelling the keydown is not enough: the next key would commit
the mark (Option+N then Option+P would add `˜π` after `ESC n ESC p`). A
composition that starts on a Meta key therefore has its text dropped
(`MetaComposition` in `optionKey.ts`); one that starts on any other key — the right Option under `"left"`,
every Option under `false`, an IME — is untouched, so Option+E then e is still
`é`. The keys typed while that composition is dropped are sent by their
physical key: Option+N
then Option+P is `M-n`, `M-p`; Option+N then n is `M-n`, `n`.

```toml
[terminal]
mac_option_is_meta = "left"   # left Option is Meta (ESC-prefixed); right Option composes
```

## File-open routing

The rule that picks _which Workspace_ is `routeOpen` (`routeAgentOpen` for a
link from an Agent); the file goes to that Workspace's Editor, at its pane
in the Workspace's tree (`PagesShown.showWorkspacePage`,
`CliOpens.handToEditor`;
[`editor.md`](editor.md), "Opening a file from outside"). A Workspace with
no Agent (Scratch, usually) is never refused.
`devhub <folder>` only selects the Workspace. Scratch is a Workspace like
any other.

| Entrance                                                  | Where it opens                                                           |
| --------------------------------------------------------- | ------------------------------------------------------------------------ |
| `devhub <file>` from outside DevHub                       | the containing Workspace's Editor, or Scratch's; that Workspace selected |
| `devhub <file>` from a pane DevHub owns                   | the active Workspace's Editor (same machine), else as from outside       |
| `devhub -g <file>:<line>:<col>`                           | caret at the position                                                    |
| `devhub --wait <file>`                                    | a tab page of its own, until the file is closed                          |
| `devhub <folder>`                                         | the Workspace selected                                                   |
| A link in an Agent's conversation, clicked                | its Workspace's Editor at its pane, the keys in the Editor               |
| `devhub <file>` (no `--wait`) run by an Agent in its pane | its Workspace's Editor at its pane, the keys left where they are         |
| Finder Open With / Dock drop / `open -a`                  | via `CliOpens.open`, as above                                            |
| `devhub` on an SSH host, an SSH Workspace                 | that Workspace's Editor, its file on its host                            |

## Theme

The chrome and the terminal palette come from the colour theme DevHub's own
settings select (`[appearance] theme`, a built-in theme or a `[themes.<name>]`
of the file's; see [themes.md](themes.md)). It paints the window from a cold
start, and DevHub's own terminals (Agent panes and their terminals) wear the
theme's own colours.

The programs inside the terminal are told the theme too — `DEVHUB_THEME`,
`DEVHUB_FZF_COLORS` and the rest in every new pane's environment, a
`theme.json` that is rewritten on every change — see `docs/window-and-pages.md`, "Terminal programs".

## DevHub's tmux

Every tmux DevHub starts or runs is its own: tmux
(`product.json`'s `tmuxVersion`), built by `scripts/build_tmux.py` and never
looked up on the PATH (`main/terminal/bundledTmux.ts`). Here it
is inside the app (`out/tmux`, unpacked by `build:binaries` from DevHub's
tools build: the static Linux build, or the darwin-arm64 build on a Mac,
which packaging signs); on an SSH host it is the same build delivered under
`~/.devhub-server/tmux/<version>` (`docs/remote-ssh.md`). The server, every
command sent to it, the machine's control client and the `devhub --tell`
handle are that binary. No setting names another (a file with
`runtimes.tmux` is refused, saying why), and there is no accepted range of
versions: tmux 3.4 escapes the C0 separators DevHub frames its listings with, and
Ubuntu's 3.4 leaves the control-mode terminal blank, so a tmux DevHub did not
choose is not one it runs.

**A terminal's `tmux`** is the person's own, whatever their PATH has: a
terminal is not in DevHub's server as far as its program knows (`TMUX` and
`TMUX_PANE` are removed, `launchScriptText`), so a `tmux` typed there starts
or attaches the person's own server. The pane tools' directory
(`main/terminal/paneTools.ts`) holds the clipboard tools
only.

**A server an older DevHub started.** A tmux server keeps its own version
whatever client talks to it — format expansion and control mode are the
server's — so a server an earlier DevHub started with the PATH's tmux
(Homebrew's, Ubuntu's 3.4) is still that tmux under the bundled client. Each
runtime asks the running server `#{version}` once per socket
(`ensureVersion`); one that is not DevHub's version is refused as
`runtime_incompatible`, with a sentence naming the socket, both versions and
the command that stops it. DevHub does not stop it itself: its sessions may be
running Agents, which are the person's to end. Once it is gone, DevHub starts
its own on the same socket and reopens the Workspaces' sessions as after a
reboot. No server, or one that will not answer, is not a mismatch (the
marker probe judges the latter). The same rule meets a future bump of the
pinned version: the server of the previous one is refused until it is
stopped.

## The terminal: a PTY DevHub draws

Every DevHub terminal is a **PTY of DevHub's PTY server** (`main/pty/`,
`docs/decisions/layout.md`): on each machine one window of the tmux session
`devhub-pty` per PTY, which tmux keeps alive across restarts of DevHub. tmux
is how DevHub keeps a PTY and nothing more: the layout, the tabs, the
splits, the keys and every prompt are DevHub's (the layout tree,
`model/layoutTree.ts`), and a terminal is one page of it. The program in
it is not told it is in tmux: its launch script removes `TMUX` and
`TMUX_PANE` (`launchScriptText`), so a `tmux` typed in a terminal is the
person's own.

The pty host (`main/ptyHost/`) reads each machine's PTYs through **one tmux
control client per machine** (`tmux -C attach-session -t =devhub-pty`,
`pty/tmux/machineStream.ts`): every PTY's `%output`, by its pane. A page
showing a PTY has a **view** of it there (`PtyView`, `ptyHost/ptyView.ts`):
the PTY's engine, fed a snapshot first and then its output, drawn to the page
as one terminal filling the view (`ipc/terminalControl.ts`). Keys, text,
pastes and the size go back on the same stream, never through main. A view
is kept, by PTY, when its page lets it go, and handed to the next page that
shows that PTY (`PtyHost`'s pool), so switching back to a terminal draws at
once.

### The engine: libghostty-vt

Each PTY's engine is **libghostty-vt** 1.0.0 (Ghostty's terminal core, MIT,
compiled to wasm32), in the pty host. Why it and not headless xterm.js, with the
measurements: [decisions/terminal.md](decisions/terminal.md).

- **The grid has to be tmux's.** tmux decides where text goes, so the engine must
  count a cell's width as tmux does. Ghostty's mode 2027 (graphemes) is on in
  every engine, whatever the program asks, because it is how tmux clusters them.
  DevHub's tmux is built without utf8proc, so on macOS it takes the base widths
  from libc's `wcwidth`; where those and Ghostty's tables differ, tmux's
  `codepoint-widths`, set by DevHub, is the lever.
- **The binding is DevHub's**, a small one over a C ABI
  (`main/ptyHost/vt/libghosttyVt.ts`). It reads the library's own
  `ghostty_type_json()` (every struct's layout) and `ghostty_build_info` at load,
  so an ABI that moved is a refusal at start, not wrong colours. A wasm memory
  grows and never shrinks: a closed view's memory is the next one's.
- **What it does not do here**: keys are encoded by tmux (`send-keys`), a resized
  PTY is read again from tmux (`capture-pane`), and Kitty graphics are not in a
  freestanding wasm build.

### What a view is given when it reads again

A view starts from a picture of its PTY, and reads one again when its size
changes or output came faster than it was read: tmux's rows, history first,
with its modes and cursor (`pty/tmux/restore.ts`). A row the width wrapped
goes on in the next there as it does in the engine that saw it written, so
it is one line to a copy, a search and a new width, and each row has its own
colours (tmux says a colour only where it differs from the row before).
tmux says the modes it knows (`restore.ts`, `MODES`); those it does not are
kept from the view's picture before (`ptyView.ts`, `UNSAID_MODES`), and are as
a new terminal's in a view that has just opened.

### How long the history is

`[terminal] history_lines` (Settings ▸ ターミナル ▸ 履歴; 10,000 lines unless
set, 50,000 at most): how much a terminal keeps above its screen. The
number is held in one place, tmux's `history-limit`, one for every PTY of a
server, the open ones too: a change is told to each machine as it is made
(`TmuxTerminalRuntime.publishSettings`), and lowering it lets the oldest
lines of open terminals go. It is also said with every PTY made
(`ptySpawn`), which is how a machine that did not answer then, or a server an
earlier DevHub started, has it. A snapshot carries all the history there is,
and says the limit (`PtySnapshot.historyLimit`), and the view's engine keeps
as much, from the next snapshot on when the limit changed while it was open.

What it costs, measured at 120 columns with every line written: about 11 MB
in the view and 5 MB in tmux for 10,000 lines (five times that for 50,000).
A view reads the whole of it again whenever its size changes: for 10,000
lines about 0.1 s of tmux's time and 1.2 MB, which over SSH has to cross the
connection. A terminal pays for what it has written, not for the limit.

### A cleared screen stays in the history

Ctrl+L at a prompt, and any other clear of the whole screen, scrolls what
was on it into the history first: the wheel goes back to it. That is tmux's
own behaviour (its option `scroll-on-clear`, since 3.3 and on by default,
which DevHub leaves alone), so a view and a snapshot of the same PTY hold
the same lines.

The engine does not do it by itself. libghostty-vt scrolls before an `ED 2`
(`CSI 2 J`) only when the shell marked its prompt (OSC 133), and never
before an `ED 0` (`CSI J`) from the top left, which is terminfo's `clear`
under `TERM=tmux-256color` and so what zsh and bash write in a pane.
The lines were then in tmux's history and not in the view's, until a resize
read the snapshot again. So the binding (`VtPane.write`) has the engine
scroll first (`CSI 22 J`) wherever tmux does: `ED 2`, and `ED 0` from the top
left, on the primary screen, whichever program writes it. The `clear` command
erases the history as well (`CSI 3 J`), in tmux and in the view.

Two differences are left. A reset (`ESC c`, what `reset` writes) empties the
view's history, as it does Ghostty's, and leaves tmux's: its lines are back
with the next snapshot. And rows holding nothing but a background colour
count as written in the engine and not in tmux, so a clear can leave more
blank rows in the view's history than in tmux's.

### Where the wasm comes from

`scripts/build_libghostty_vt.py` builds it from Ghostty's `vt-1.0.0` tag
(commit `0fa3d577`, checked after the shallow clone) with the Zig the tag's
`build.zig.zon` requires (0.17.0, from PyPI's `ziglang`): `-Demit-lib-vt
-Dtarget=wasm32-freestanding -Doptimize=ReleaseFast -Dstrip=true`. The
wasm target's default CPU enables `simd128` (`src/build/Config.zig`;
`ghostty_build_info`'s SIMD flag is false because it describes Ghostty's
C++ SIMD dependencies, which do not build for wasm). Dependencies are
downloaded by the script, hashed by `zig fetch` and compared with the hash
Ghostty's manifests name, unpacked by that hash and given to `zig build
--system` with an empty cache, the offline route PACKAGING-LIBGHOSTTY.md
documents; Zig's own fetcher is not used, since it could not speak through
the proxy of the machine this was built on. The result is 1.26 MB.

The module is committed (`apps/desktop/vendor/libghostty-vt/`, with
`BUILD.json`: tag, commit, Zig, flags, sha256, which a test checks), not
downloaded at build time the way tmux and bash are fetched onto SSH hosts
(`product-overrides.json`): those are per-platform binaries a DevHub
installs on another machine at run time; this is one file, the same
everywhere, that every build needs, small enough to keep in the tree, and
reproduced byte for byte by the script. `build:native` copies it into
`out/vt/`, which the packaged app carries.

### The font, once

Every terminal is drawn by the same painter (`shell/grid/painter.ts`) — one font
measurement, one baseline (`alphabetic`, where the font puts it), one box
drawing, block and Powerline glyphs and Nerd Font icons — in one cell
(`shell/grid/cellFont.ts`): `[appearance] terminal_font_family`,
`terminal_font_size` and `terminal_line_height` make the panes' cell, and
the Editor's row is the same cell's height (`editor/monaco/options.ts`,
`fontOptions`), so DevHub's monospace text has one line height. An
edited setting or a zoom reaches the panes at once:
they are drawn again in the new cell and tmux is told their new size.

A character the terminal's font lacks is drawn by another font, whose
characters may be wider or narrower than the cell (Braille, in a spinner or a
graph). It is drawn in its own cells, so nothing after it moves, and condensed
to them when it is wider; before a blank it may reach half way into that, as an
icon may. Whether one is as wide as the font's own is measured, once for each
character and face until the font, its size or the density changes
(`advanceOf`, `painter.ts`); those that are go on being drawn as runs.

The zoom (67–200 %, `model/terminalZoom.ts`) is not a font size but a scale of the
region (`docs/window-and-pages.md`, "The terminal zoom keys"): the font stays
`terminal_font_size` in CSS pixels and the cell is measured on the zoomed device
pixels (`devicePixelRatio` × zoom), rounded once there, as it is when the window
moves to a denser screen — which is also how the surface learns of it
(`syncDensity`). The surface keeps its place in the window, so it holds fewer
cells at a larger zoom, and the PTY is told the new size as on any resize.

`[appearance] terminal_font_thicken = true` (Settings ▸ 一般 ▸ エージェントペーン,
「文字を太くする」; off by default) draws the panes' glyphs bolder, as
Ghostty's `font-thicken` does with CoreText's font smoothing: each run of text
is stroked in its own colour over its fill, half a device pixel wide
(`THICKEN_DEVICE_PX`, `painter.ts`). Only the ink changes: the cell, the
baseline, the cursor, the underlines, selection and Visual, and the box
drawing, block and Powerline shapes (drawn as geometry, as Ghostty's sprites
are not thickened either) are the same either way. The rest of the app keeps
the page's.

The row is the font's line box on whole device pixels, times the line height,
floored, with the extra shared above and below the box, so the capitals stand in
the row's middle (`cellMetrics`; a line height of 1.1 at 12 px on a 2× screen is
33 device pixels, 8 above the capitals and 9 below).

### Where the view runs

A surface's attach asks main for a view of its page's PTY; main resolves
the PTY (`page:<tree>:<id>`) and the pty host opens the view on its
machine's stream, starting the stream if it is not running — over SSH with
`ssh -T` rather than `-tt`, since a terminal would echo the commands and cut
them at its line length. Nowhere else: an attach the host cannot take is
refused as `pty_unavailable`, and a PTY that is not there is said as such.

**When the pty host ends.** Its streams and views end with it; the PTYs are
tmux's and are untouched. Each surface that had a view there is told
(`ended`, `host_restarted`) and attaches again 250 ms later, in a new host.
A host that ends three times within a minute is not started again (the rule
of every helper process, `docs/process-model.md`, "When a helper process
dies"): the surfaces say "DevHub's terminals have
stopped", calmly, with the reason folded under it and one action, **Restart
Terminals**, which is also the command line's `restart_terminals` ("Restart
Terminals"). It forgets those ends, ends whatever host there is (its exit
then is not counted), and tells every page (`TERMINAL_CALLS.onRevived`):
each surface without a view attaches again, in a new host, to the same PTY.
The same action with a host running ends it and attaches again, and is not
counted as a crash.

### The surface

Every terminal surface is `shell/terminal/control/ControlTerminalSurface.tsx`
(`TerminalSurface` is its name for the pages that mount one), drawing one
terminal: its page's PTY. The component is the frame, with what is said over
the cells; in it is a `TerminalController` (`terminalController.ts`), which
attaches the view and through which everything said to the view passes, what
the person types first of all. Its parts, each in a file beside it: the
drawing (`display.ts`) and the view's place in its history
(`historyScroll.ts`), DevHub's selection and the scrollback mode
(`marks.ts`), the find bar's search (`find.ts`), the output's links (`pointedLinks.ts`), the keyboard
(`keyboard.ts`) and the mouse (`mouse.ts`).

- **Drawing.** The terminal is one grid of cells (`terminalView.ts`),
  drawn by its `GridPainter` (`shell/grid/painter.ts`) as one canvas that
  fills the surface: the dirty rows from the view's engine, its styles as highlights (faint ink is
  mixed half way to its ground, hidden ink is its ground). The theme's
  colours are sent to the engine (the 16 ANSI colours, the cube and the
  greys), and its foreground and background are the painter's defaults. The
  grid is an opaque canvas: text on a canvas with alpha is set grayscale (on
  macOS without CoreText's font smoothing, thinner and lighter); see
  `painter.ts`. `faint` is drawn mixed, not with a font weight.
  Splits, tabs and their borders are the layout's, drawn by DevHub around
  the surfaces (`docs/decisions/layout.md`).
- **Cursor.** The cursor takes the program's shape (`DECSCUSR`) and colour
  (OSC 12, until OSC 112), else the theme's `cursor`; a block shows the
  text under it painted as the row paints it, in the theme's `cursor_text`,
  as Ghostty draws it — the cells around it drawn again
  (`paintCursorInk`, `grid/cursorInk.ts`), placed on the text inside the
  block and cut by it, never a copy of the character carried by the cursor.
  Without the keyboard it is a hollow block.
- **Keys.** In DevHub's one notation (`model/vimKeys.ts`: a keydown is read
  by `readKey`, as in the Editor; what differs in a terminal is
  `controlKeys.ts`), as `term keys` takes them, and encoded for the program
  by tmux (`send-keys`; its names for them are one table,
  `pty/tmux/input.ts`). A key a terminal has none of (Help) is said, not
  dropped. Option is Meta per `mac_option_is_meta`, by the physical key
  through the layout (`TerminalKeys`; "The Option key" above). DevHub's own
  sequences (`<D-q>…`, `docs/keybindings.md`) are taken before the program
  sees a key of them. Text an IME commits, and a dead key's character, go to
  the program as bytes, once per commit; while an IME composes, its preedit
  is drawn at the cursor, underlined, each character on the cells it will
  take (`grid/preeditLayout.ts` and the painter's `paintPreedit`), and the IME's
  candidates open after it. The cursor it is drawn at is the one the terminal
  will have once the commits before it are echoed (`preedit.ts`): a Japanese
  IME left unconverted commits by itself on the next key, long before the
  program's echo comes back, so each commit moves the anchor on by the cells
  its text takes (a wide character two, wrapping at the edge); a frame whose
  cursor reaches a predicted end confirms it, one still between the commit's
  start and its end is the echo on its way, one anywhere else is the
  program's and is taken, and a prediction nothing confirms is dropped after
  half a second. The textarea is the preedit's twin (`grid/imeTextarea.ts`),
  so the candidate window opens at the clause converted. A paste is a
  terminal's: "Paste", below. What is typed while a view is being attached —
  keys, an IME's commits, pastes — is held for it and given to it in order.
  While its machine does not answer, nothing typed is taken, view or no view,
  and what was held is let go of: the pane says so (`MachineSilent`), the
  view and the selection stay where they are, and keys work again as the
  machine answers. One place decides it for keys, commits, pastes, drops and
  mouse reports alike (`TerminalController`, `#send`). What was sent and did
  not reach the program (tmux refused it, its PTY is not there, a NUL in it,
  a paste too long) is a notice, with what to do: once, until something typed
  arrives again, since a key held down fails many times a second (`PtyView`,
  `#told`; `TerminalController`, `#untaken`). Of a broadcast it is said in
  the terminal typed in. What is typed to a program that has just ended has
  nobody to reach and is not said: the pane says it ended.
- **Mouse.** The page says what the person did (`{ kind: "mouse" }`: a
  press, a move, a release or the wheel, at which cell, with which button
  and keys held), and the view writes it as the program asked to be told
  it, by its engine's modes (`ptyHost/mouseReport.ts`): presses alone (9),
  releases and the wheel (1000), drags (1002), every move (1003); as SGR
  (1006) or, for a program that did not ask for that (vim with
  `ttymouse=xterm2`, one on an old terminfo entry), in the old bytes, which
  reach column 223, or 2015 in UTF-8 (1005). The left button otherwise selects text and opens links:
  "The mouse: selection and links", below.
- **The keyboard coming and going.** A program that asked (1004) is told as
  its pane gains and loses the keys (vim's `autoread` and `FocusGained` rest
  on it): the page says so (`{ kind: "focus" }`) by the answer its cursor is
  drawn from (`shell/window/paneKeys.ts`), so another pane, the sidebar, a
  picker and another application's window all take them. The view writes it
  to this program alone, also in a tab whose keys are broadcast.
- **Connection.** A PTY whose program ended says so (`ended`, `exited`), and
  the page's layout decides what follows. A view whose stream ended under it
  (`stream_ended`) is attached again 250 ms later, as after a pty host's end,
  its last picture kept; one whose stream ended before it drew anything is
  not, until its machine has been silent and answers. A view that could not
  be opened is said with the reason and Retry. A surface never shown is not attached;
  a hidden one tells its view, which stops sending rows. An attach refused
  as stale (`stale_target`) while the surface still wants a view is made
  again by itself, up to three times (`retriesAttach`).
- **An SSH host**: the machine's stream runs as `ssh -T <host> -- … tmux
-C attach-session`, typing as here. When the connection goes, or is
  dropped after a wake (`docs/remote-ssh.md`, "When this computer wakes"),
  the surfaces attach again by themselves to the same programs. Every tmux DevHub
  runs is told UTF-8 with `-u` (here and on hosts): a host whose
  non-interactive shell has no UTF-8 locale otherwise gets tmux's answers
  with DevHub's field and record separators turned into `_`.

### Paste

Cmd+V and the Edit menu's Paste are one command (`editingCommands.ts`): a
`paste` event on the surface's textarea, whose text the page sends as it is
(`{ kind: "paste", text }`, up to 16 MiB). The view pastes it as tmux pastes
its own `]` (`pasteSends`, `pty/tmux/input.ts`):

- **The tmux buffer.** A buffer of its own (`devhub-paste-<random>`), the
  text in chunks, then `paste-buffer -p -d -b … -t` the PTY. All of it is
  written at once, in order, so a key typed after the paste reaches the
  program after it. `-d` deletes the buffer once pasted: nothing pasted
  lingers in `list-buffers`.
- **Bracketed paste.** `-p`: tmux sends `ESC [200~ … ESC [201~` around it if,
  and only if, the program asked (`DECSET 2004`), as a terminal does.
- **Line breaks.** CR LF is one break; tmux turns each LF into the CR that
  Return types (no `-r`). tmux shows any other control character pasted as
  `^X`, so pasted text cannot end a bracket early or drive the program with
  an escape sequence.

### Broadcast

A tab can **broadcast**: what the person types in one of its terminals is
written to all of them (`pane broadcast on|off|toggle [--tab N]`,
`toggle_broadcast`; tmux's synchronize-panes).

- **The state is the tab's** (`LayoutTab.broadcast`, `model/layoutShape.ts`),
  off by default and of this run only: a layout read back at launch has it
  nowhere. It is turned on only in a tab that has a terminal, and stays on
  until it is turned off, whatever comes and goes; with one terminal left
  it is still on, and still shown.
- **Who receives**: the terminals that are the top page of a pane of that
  tab (`broadcastReceivers`), a zoomed tab's hidden ones too, as tmux. A
  terminal under another page (a stack) does not, and no other kind of
  page sends or receives: an Agent's conversation, an Editor, a browser.
  A terminal that exits, a pane added, closed or moved in or out simply
  joins or leaves.
- **What is sent**: what the person types into a terminal's view — keys,
  a paste, text no key carried (an IME's commit). Not a mouse report, a
  resize or the wheel (they are about one view), not DevHub's own keys
  (the prefix's chords and the scrollback mode never reach a program),
  and not what a CLI or an Agent writes (`term type`, `term keys`, `term
paste`): that goes to the pane it names.
- **Where**: one place. A view writes the person's input through
  `PtyView.#typed` (`ptyHost/ptyView.ts`), and the pty host writes it to
  the view's PTY or, when that PTY is in a set main told it (`broadcast`,
  `ptyHost/protocol.ts`; the sets follow the layout, `pagePublication.ts`),
  to every PTY of the set, each encoded by its own server (a paste is
  bracketed for the programs that asked).
- **All of them or none**: a tab's terminals are its Workspace's, so on one
  machine, and one stream carries what is typed to every one of them. While
  that machine does not answer, the terminal typed in lets the key go, as any
  does, so none of the set gets it, and each says that it does not.
- **Seen**: every other receiving card has its edge in the warning tone and a
  mark in its handle (at rest too; a press turns the broadcast off), and
  the tab has the mark in the strip (`docs/design-language.md`, "Terminal
  pane"). `pane list` says `broadcast` on each receiving pane and on its
  tab's line.
- An Agent that asks to turn it on over the person's panes is asked for
  as any act in a pane that is not its own.

### When keys stop reaching a terminal

`devhub --tell debug keys` prints the last keys and where each went, from
three rings merged by time (`model/keyTrace.ts`): the page's (each keydown a
terminal took or let go, composition and blur), the pty host's (what
each view was sent, and the frames it drew) and main's. Keys are named
(`<C-b>`, `<CR>`); a printable key is kept as `printable` and text by its length, so
a dump never holds what was typed. Run it the moment keys stop working and
send it with the report. It is the person's: refused to an Agent.

### When typing reaches the program but nothing new is drawn

A view sends its page at most four frames it has not acknowledged
(`MAX_UNACKED`, `ptyView.ts`); the page acknowledges each frame it draws
(`shell/terminal/control/frameAcks.ts`). Each view numbers its frames from 1,
so the page counts afresh at every attach: a count kept from the last view
would be ahead of every frame of a new one, and nothing would be
acknowledged again. An ack owed while no view is attached is sent once one
is, and one is sent even when drawing a frame throws. A view waits on a
page's ack for at most `ACK_STALL_MS`, then sends on, and says so in
the key trace (`… acknowledged no frame for 1000 ms … sending on`): such a
line in `devhub --tell debug keys` is the page losing count.

### The mouse: selection and links

**Who takes the left button** (`selection.ts`'s `routeMouse`):

1. Shift or Option held: DevHub's own selection, whatever else would take
   it, as in iTerm and Ghostty (Shift-click with a selection there extends
   it).
2. A program that asked for the mouse (vim's `mouse=a`, `less --mouse`,
   htop, lazygit): its presses, drags and releases.
3. Anything else: DevHub's own selection.

**DevHub's own selection** (`selection.ts`) is on the cells the page draws,
drawn over them (`setMarks`, the theme's selection colour, cell for cell; no
DOM selection). A drag selects from cell to cell, a double-click a word (a
run of word characters, of blanks, or one of Ghostty's boundary characters
``\t'"│`|:;,()[]{}<>$``), a triple-click a line; a wide character is taken
whole at either edge, and a word or line goes on across a soft wrap (the
frames say which rows wrap, `VtRow.wrapped`). Its text is each wide
character once, wrapped rows joined, other rows ending in a newline with
trailing blanks dropped. Its ends are in the engine's rows, the history
first (`VtFrame.top` is the screen's first), so it stays on its text as the
view scrolls or the output moves it, and may reach past the screen: what
is on the screen is drawn, and the whole is copied. It goes when a key is typed for the program, a
click elsewhere, the terminal changing size, or the program rewriting its
text (a row redrawn with the same text keeps it). Nothing of it reaches the
program.

**Copying.** Cmd+C (the Edit menu's Copy, aimed at the terminal's
textarea), and Ctrl+Shift+C on Linux, where Ctrl+C is the program's:
DevHub's selection, sent to the pty host (`{ kind: "copy" }`), which reads
its text from every row the engine keeps (`VtPane.screenRow`), the rows the
view scrolled past included, by the same reading the page draws by
(`model/terminalSelection.ts`), and hands it back as `clipboard` for
`writeClipboard`. A program's own copy (OSC 52)
reaches the clipboard through the machine's stream (`docs/clipboard.md`).

**Links.** The engine reads each cell's OSC 8 link
(`ghostty_grid_ref_hyperlink_uri`, only on rows whose `ROW_DATA_HYPERLINK`
says so) and interns it; a row carries its cells' ids (`VtRow.links`) and a
frame the URI of every id its rows use (`VtFrame.links`). The pointer over a
link underlines it, cell for cell, shows the hand and puts the URI in the
tooltip; Cmd+click (Ctrl+click on Linux) opens it (`openTerminalLink`),
whoever has the mouse. A plain click never opens: a click in a terminal is
for the program or the selection, and an accidental open of a link someone
printed is worse than a modifier. Text that is a URL without OSC 8
(`http(s)://`, `mailto:`, `www.`) is found on its line, whole
across a soft wrap, by the rule every surface finds a URL by
(`model/urlText.ts`; agent-gui.md, "URLs in the text"), and is underlined
while Cmd (Ctrl) is held over it, as in Ghostty and iTerm. Only `http`,
`https` and `mailto` open; anything else (a `file:` link, a scheme some app
registered, `ftp:` among them) could open or run something from text a
program printed, and main refuses it, saying why (`printedLink`,
`model/outsideLinks.ts`: the rule of every link opened outside a page, but for
the question it would ask first about another app's).

**File paths.** A word of the output that could name a file is found by
the rule the conversation reads paths by (`shell/conversation/textLinks.ts`:
`src/a.ts:12:5`, `~/notes.md`, an absolute path), and main says whether it
names one, against the terminal's own directory on its machine (an Agent's
terminal: the Agent's folder; a shell in a container names none). One that
does is underlined while Cmd (Ctrl) is held over it, and Cmd+click opens it
at its position by the ordinary opens rule.

**Issue references.** `#128`, `repo#128` and `owner/repo#128` in the output
are found by the grammar the conversation reads them by and resolved by the
same rules (agent-gui.md, "Issue and pull request references open on
GitHub"; `model/issueReferences.ts`), against the pane's Workspace's GitHub
repository and the clones DevHub knows, which main says when Cmd (Ctrl) is
first held over the output. What came before a number is the rows on the
screen above it, then those under it: the page holds no more, and nothing
further back is read. One that resolves is underlined while Cmd is held,
its tooltip says `owner/repo#128` and the URL, and Cmd+click opens the
github.com page through `openLink` as a URL written out is opened.

**A glance.** Alt added to the click that opens (Cmd+Alt+click) opens the
link over the terminal's own pane instead: an Editor window for a file, a
browser view for a web page. Closing it (`<D-q>x`, `:q`) shows the terminal
again, which kept running; `<D-q>d` moves it to a pane of its own
([decisions/layout.md](decisions/layout.md), "The stack as a glance").

**From the keyboard:** Cmd+Shift+O (Ctrl+Shift+O on Linux; `screen:openLink`) opens the link
at the cursor; a plain URL at the cursor is the fallback.

### The wheel

A wheel over a program that asked for the mouse is its own: a report for
every three rows of its pixels, and at least one (`wheelLines.ts`). Most
programs scroll three lines for a report, so their text moves about as far as
the history does. A full-screen program that did not ask for it (`less`,
`man`) has no history here and is scrolled by the arrow keys, one a row, as
xterm's alternate scroll does, which such a program can turn off (`CSI ? 1007
l`). Either is this program's alone, never broadcast. Over any other program
the wheel scrolls the terminal's history, in pixels
(`shell/grid/wheelPixels.ts`):

- **A trackpad** is followed to the pixel, its momentum as the OS sends
  it; the view rests wherever it stops, between two rows if that is where
  it is.
- **A mouse's notch** (lines, pages, Chromium's notch count `wheelDeltaY`
  in whole 120s, or 50 px or more) moves its own pixels, at least a row,
  gliding there in 120 ms (`scrollGlide.ts`), and rests where they end.
  Which of the two a movement is, its first event says, and it stays so
  to its end (`WheelKind`): a flick's fast events stay followed.
- **A key, text an input method commits or a paste** brings the view down
  to where the program writes, and the scrollback mode moves it by rows:
  both land on a whole row.

The history is the engine's, scrolled by whole rows (`VtPane.scroll`); the
page sends the rows the display needs (`{ kind: "wheel", lines }`) and
moves the display by the rest. Each frame carries, while the view is up
in the history, the rows under the screen (`VtFrame.below`, up to
`BELOW_ROWS`, read by moving the engine's viewport down and back,
`VtPane.rowsBelow`), so the half row at the foot of a display between
rows is the engine's own, styled and selectable, and the engine is kept a
row ahead of the wheel the way it goes. Each frame says how far the view
moved (`VtFrame.scrolled`, read from the engine's own viewport, so output
that came while the view was up is counted on the way down) and how many
`wheel` messages it took (`VtFrame.wheels`, one that moved nothing too),
so the page never asks for the same rows twice; the page slides the new
picture in from where the old one stood with the snapshot beside it, and
never shows a place neither drew. Output moving the screen is not a
scroll and is not glided. A selection moves with its text as the view
scrolls, past the screen too, and is copied whole (`VtFrame.top`,
"Copying" above); hit-testing, the cursor and a preedit move with the
display.

**Not at the end, it says so**: a mark at the right edge is where the
screen is in the history, and at the bottom right _さかのぼり中 — 最新へ_ is
the way back, one press, out of the scrollback mode too
(`TerminalController`, `toEnd`). What is typed does the same.

A view scrolled back stays on what it shows when its picture is read anew
(another size, or output that came faster than it was read:
`ptyHost/keptPlace.ts`): the rows wrap otherwise then, so the text of its
first rows is looked for, from where it should be outwards.

In the history a notch moves in the frame that takes the wheel, into the
rows the page holds on either side of the screen. From the bottom nothing
is held above the screen: the notch starts in the first frame after the
view's answer, the next one when the answer takes less than a frame.
`test/app/terminal-scroll.mjs` measures it in the app, frame by frame: no
frame gone by that could have moved it, most notches from the bottom
within two frames of the wheel, one way, a notch's pixels, a flick's every
pixel, and down past the output that came meanwhile.

### Find

The one find bar (`docs/keybindings.md`, "Find in a page") opens over a
terminal with `find_in_page` (`Cmd+F`; `Ctrl+Shift+F` on Windows and Linux,
where `Ctrl+F` is the program's), and with `/` or `?` in the scrollback
mode. It searches every row the view's engine keeps, the whole history, in
the pty host (`ptyHost/ptyFind.ts`): the page has only the screen. The
search runs in slices of 4 ms, so the program's output goes on between
them, and the count grows as it goes: from the last row on screen up to the
first of the history, then what is under the screen, so the matches at hand
are there at once however long the history is. A line that
wraps is one line, and a wide character one character
(`model/terminalFind.ts`, which the page reads its screen by too, to mark every
match on it in the theme's yellow).

A query's first match is the nearest above the last row on screen when the
bar opened, and the view goes to the current match when it is off screen.
What the program writes meanwhile is searched once it rests, or a sixth of
the time while it never does; the current match and the view stay on their
text. In a full-screen program (`less`, vim) the screen is what there is to
search.

`Esc` leaves the view where the match is and the match selected, to be
copied; what is typed next goes to the program and brings back the end. In
the scrollback mode the cursor is on the match instead, and `v` begins
there.
