# The editor area: a Workspace's terminal

Every Workspace's editor area is its terminal area: the Workspace's layout
of terminals (`docs/decisions/layout.md`) in a terminal page
(`pane.html#ws:<workspace id>`), which is what DevHub lands on at startup and
when a Workspace is opened or selected. There is no
placeholder and nothing to start or stop. `Cmd+Q E` (`focus_editor`, "Show
the editor") is not the terminal: it brings the Workspace's Editor to its
pane with the keys in it, as `Cmd+Q Cmd+E` does. A session whose last window closed is made and attached
again at once. Files DevHub opens go to the Workspace's Editor, at its
pane ([`editor.md`](editor.md)); `nvim`, `vim`
or any other editor typed in a pane is an ordinary program there, drawn as
any program's cells.

(It used to be a VS Code workbench per Workspace, and then a Neovim DevHub
drew over the terminal's panes; both are gone, `docs/without-vscode.md` and
`docs/editor.md`.)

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
the mark (Option+N then Option+P used to add `˜π` after `ESC n ESC p`). A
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
in the Workspace's tree (`AppController.showWorkspacePage`, `handToEditor`;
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
| `devhub <file>` (no `--wait`) run by an Agent in its pane | its Workspace's Editor at its pane, the keys left where they are (#335)  |
| Finder Open With / Dock drop / `open -a`                  | via `openFromCli`, as above                                              |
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

Every tmux DevHub starts or runs is its own: tmux 3.7c
(`product.json`'s `tmuxVersion`), built by `scripts/build_tmux.py` and never
looked up on the PATH (`main/terminal/bundledTmux.ts`). Here it
is inside the app (`out/tmux`, unpacked by `build:binaries` from DevHub's
tools release: the static Linux build, or the darwin-arm64 build on a Mac,
which packaging signs); on an SSH host it is the same build delivered under
`~/.devhub-server/tmux/<version>` (`docs/remote-ssh.md`). The server, every
command sent to it, the machine's control client and the `devhub --tell`
handle are that binary. There is no `runtimes.tmux` any more (a
retired key: a file that names it is refused, saying why) and no accepted
range of versions:
tmux 3.4 escapes the C0 separators DevHub frames its listings with, and
Ubuntu's 3.4 leaves the control-mode terminal blank, so a tmux DevHub did not
choose is not one it runs.

**A terminal's `tmux`** is the person's own, whatever their PATH has: a
terminal is not in DevHub's server as far as its program knows (`TMUX` and
`TMUX_PANE` are removed, `launchScriptText`), so a `tmux` typed there starts
or attaches the person's own server. The pane tools' directory
(`ensurePaneTools`, `main/terminal/paneTools.ts`) holds the clipboard tools
only; a `tmux` an older DevHub put there is removed.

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

It used to be a tmux control client per _session_, with tmux's windows,
panes, status line, popups, menus, prompts, choose-tree and copy mode drawn
by DevHub as tmux's (phases 3 and 4, below); and before that one xterm.js per
tmux client. Both are gone: Step 3 of `docs/decisions/layout.md` made the
layout DevHub's, and what DevHub drew of tmux's went with it.

### The engine: libghostty-vt

The per-pane engine is **libghostty-vt** 1.0.0 (Ghostty's terminal core,
MIT, compiled to wasm32), not headless xterm.js. Both were measured on the
same inputs, under Electron 43's V8 (`ELECTRON_RUN_AS_NODE`), 200×50 panes,
on a 4-core Linux machine at load ~1. Each engine produces what the painter
takes — per dirty row, each cell's text (a grapheme whole, `""` for a wide
character's right half) and an interned style id, and the cursor — so the
read cost is DevHub's real one, not a library's best case.

|                                                                                                                                        | xterm.js 6.0.0 headless                                                   | libghostty-vt 1.0.0 (ReleaseFast, `simd128`) |
| -------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------- | -------------------------------------------- |
| parse, colored `ls -lR` log (13.6 MB)                                                                                                  | 68 MB/s                                                                   | 45 MB/s                                      |
| parse, full-screen truecolor TUI redraws (16 MB)                                                                                       | 92 MB/s                                                                   | 53 MB/s                                      |
| parse, CJK / emoji / combining text (8 MB)                                                                                             | 48 MB/s                                                                   | 34 MB/s                                      |
| the same three with a frame read every 256 KiB                                                                                         | 59 / 60 / 47 MB/s                                                         | 39 / 27 / 26 MB/s                            |
| read a whole 200×50 viewport for the painter                                                                                           | 1.15 ms p50, 2.4 p99                                                      | 2.8 ms p50, 7.0 p99                          |
| one echoed key: write + read its dirty row                                                                                             | 9.5 µs p50, 95 µs p99                                                     | 27 µs p50, 140 µs p99                        |
| memory per pane, 10 000 lines of scrollback                                                                                            | 30.6 MiB RSS                                                              | 16.0 MiB RSS                                 |
| start-up                                                                                                                               | 11 ms to load the module                                                  | 7.5 ms to compile, instantiate and check it  |
| **cell widths that agree with tmux 3.7c** (20 graphemes: CJK, emoji with skin tones, ZWJ families, flags, VS16, combining marks, ZWSP) | **14–16 of 20** in every mode (default, `unicode11`, `unicode-graphemes`) | **20 of 20**                                 |

A first round ran on the only wasm reachable then (npm's
`@gkoreli/ghostty-vt-js` 0.6.0: a pre-1.0 snapshot, ReleaseSmall): the
official ReleaseFast build parses the TUI stream twice as fast (26 → 53
MB/s) and the CJK text 1.4 times as fast, and the width agreement and the
memory are the same.

Why libghostty-vt, in the order that decided it:

1. **The grid has to be tmux's.** In control mode the engine does not
   decide where text goes — tmux does, and the program (zsh, an editor, an
   Agent's TUI) moves its cursor by tmux's arithmetic. An engine that counts
   a skin-toned emoji, a ZWJ family or a flag differently from tmux puts
   every character after it in the wrong column, and the line stays wrong
   until it is redrawn. tmux 3.7 clusters graphemes the way Ghostty's mode
   2027 does; xterm.js disagrees on 4–6 of 20 common sequences in every
   unicode mode it has. DevHub turns mode 2027 on in every pane's engine (it
   is how tmux behaves whatever the program asks). DevHub's tmux is built
   without utf8proc (`scripts/build_tmux.py`), so on macOS tmux takes the
   base widths from libc's `wcwidth`; where macOS and Ghostty's tables
   differ, tmux's `codepoint-widths` is the lever, set by DevHub, so the
   two still agree.
2. **What DevHub needs is in its API, not behind internals.** Dirty rows
   come from its render state (xterm.js has them only through
   `_core._inputHandler`); OSC 8 hyperlinks are readable per cell; semantic
   prompts (OSC 133) are tracked and `select_output` selects one command's
   output (a whole command's output, copied in one gesture); selection
   gestures (word, line, between) are the library's; the mouse encoder
   follows the pane's modes; snapshots serialise a pane's whole state.
   With xterm.js headless every one of those is DevHub code or a private
   field.
3. **Half the memory per pane.** It matters with many panes and long
   scrollback.
4. **Speed is enough.** xterm.js parses 1.3–1.7 times faster and reads a
   viewport in less time, and that is what libghostty-vt costs. It stays
   within budget: a full viewport is 2.8 ms of a 60 Hz frame's 16.7, an echo
   27 µs against milliseconds of tmux round trip, and parsing runs off the
   page (phase 2 runs the engines beside the control client, not in the
   renderer). A pane's output in control mode is the program's own bytes,
   not tmux repainting a whole client, so the rates above are far beyond
   what a pane produces outside a `cat` of a large file.

What it costs: DevHub owns a small binding over a C ABI (pointers, a wasm
memory that grows and never shrinks — a closed pane's memory is reused by
the next one, not returned), and the wasm is a build artefact, not a
JavaScript package that updates itself. The binding reads the library's
own `ghostty_type_json()` (every struct's layout) and `ghostty_build_info`
(version, features) at load, so an ABI that moved is a refusal at start,
not wrong colours.

Not deciding factors: key encoding (in control mode keys reach the program
through `send-keys`, which tmux encodes for the pane — Kitty keyboard
included); Kitty graphics (not in a freestanding wasm build, and only
reachable through tmux's `allow-passthrough` in any case); reflow (tmux reflows; DevHub resyncs a
resized pane with `capture-pane`); search (not in the 1.0 ABI).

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

Every pane is drawn by one painter (`shell/grid/painter.ts`) — one font
measurement, one baseline (`alphabetic`, where the font puts it), one box
drawing, block and Powerline glyphs and Nerd Font icons — in one cell
(`shell/grid/cellFont.ts`): `[appearance] terminal_font_family`,
`terminal_font_size` and `terminal_line_height` make the panes' cell, and
the Editor's row is the same cell's height (`editor/monaco/options.ts`,
`fontOptions`), so DevHub's monospace text has one line height. An
edited setting or a zoom reaches the panes at once:
they are drawn again in the new cell and tmux is told their new size.

The zoom (`Cmd+Shift+-`, `Cmd+-`, `Cmd+Shift+0` and `Cmd+0`; 67–200 %, `model/terminalZoom.ts`) is not a font size.
It is the terminal page's own page zoom (`webFrame.setZoomFactor`, applied
by the page's bridge from what main says), so everything the page draws is
scaled together: the font stays `terminal_font_size` in CSS pixels and the
cell is measured on the zoomed device pixels (`devicePixelRatio` × zoom),
rounded once there, as it is when the window moves to a denser screen —
which is also how the surface learns of it (`syncDensity`: a `resolution`
query, and asked again before every fit). The pane's view keeps its window
size, so it holds fewer cells at a larger zoom, and the PTY is told the new
size as on any resize. The Agents page and the Sidebar are not zoomed.

`[appearance] terminal_font_thicken = true` (Settings > Agent panes, "Thicken
text"; off by default) draws the panes' glyphs bolder, as
Ghostty's `font-thicken` does with CoreText's font smoothing: each run of text
is stroked in its own colour over its fill, half a device pixel wide
(`THICKEN_DEVICE_PX`, `painter.ts`). Only the ink changes: the cell, the
baseline, the cursor, the underlines, selection and Visual, and the box
drawing, block and Powerline shapes (drawn as geometry, as Ghostty's sprites
are not thickened either) are the same either way. The rest of the app keeps
the page's.

The row is xterm.js': the font's line box on whole device pixels, times
the line height, floored, with the extra shared above and below the box
(`cellMetrics`). Measured under Xvfb at `devicePixelRatio` 2 with Source
Code Pro 12 and a line height of 1.1, from screenshots, in device pixels:

|                      | row | capitals: above / below | `gjpy`: above / below |
| -------------------- | --- | ----------------------- | --------------------- |
| xterm.js (WebGL)     | 33  | 12 / 5                  | 10 / 0                |
| this painter, before | 32  | 7 / 9                   | 5 / 3                 |
| this painter now     | 33  | 8 / 9                   | 6 / 3                 |

The glyphs themselves were the same size in all three (capitals 16 device
pixels, the advance 7 px). The row was not: the line height used to become
a `linespace` of `round(12 × 0.1)` = 1 css pixel (2 device pixels where
xterm.js gives 3), so every line was half a pixel closer. The text sat 2.5 px higher than in xterm.js because xterm.js' atlas
draws with `textBaseline = "ideographic"` at the box's bottom, about 0.17
em under the font's own baseline for Source Code Pro (2 px at 12 px; 2.45
at 15): its descenders touched the row below. Here the capitals are
centred in the row.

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
A host that ends three times within a minute is not started again
(`PtyHostClient`, `MAX_RESTARTS`): the surfaces say "DevHub's terminals have
stopped", calmly, with the reason folded under it and one action, **Restart
Terminals**, which is also the command line's `restart_terminals` ("Restart
Terminals"). It forgets those ends, ends whatever host there is (its exit
then is not counted), and tells every page (`TERMINAL_CHANNELS.revived`):
each surface without a view attaches again, in a new host, to the same PTY.
The same action with a host running ends it and attaches again, and is not
counted as a crash.

### The surface

Every terminal surface is `shell/terminal/control/ControlTerminalSurface.tsx`
(`TerminalSurface` is its name for the pages that mount one), drawing one
terminal: its page's PTY.

- **Drawing.** The terminal is one grid of DevHub's `GridPainter`
  (`shell/grid/painter.ts`) filling the surface (`terminalView.ts`): the
  dirty rows from the view's engine, its styles as highlights (faint ink is
  mixed half way to its ground, hidden ink is its ground). The theme's
  colours are sent to the engine (the 16 ANSI colours, the cube and the
  greys), and its foreground and background are the painter's defaults. The
  grid is an opaque canvas: text on a canvas with alpha is set grayscale (on
  macOS without CoreText's font smoothing, thinner and lighter than
  xterm.js', which draws its glyphs on their ground); see `painter.ts`.
  Splits, tabs and their borders are the layout's, drawn by DevHub around
  the surfaces (`docs/decisions/layout.md`).
- **Cursor.** The cursor takes the program's shape (`DECSCUSR`) and colour
  (OSC 12, until OSC 112), else the theme's `cursor`; a block shows the
  text under it painted as the row paints it, in the theme's `cursor_text`,
  as Ghostty and xterm.js draw it — the cells around it drawn again
  (`paintCursorInk`, `grid/cursorInk.ts`), placed on the text inside the
  block and cut by it, never a copy of the character carried by the cursor.
  Without the keyboard it is a hollow block.
- **Keys.** By name (`controlKeys.ts`), encoded for the program by tmux
  (`send-keys`); Option is Meta per `mac_option_is_meta`, by the physical
  key through the layout (`TerminalKeys`; "The Option key" above). DevHub's
  own sequences (`<D-q>…`, `docs/keybindings.md`) are taken before the
  program sees a key of them. Text an IME commits, and a dead key's
  character, go to the program as bytes, once per commit; while an IME
  composes, its preedit is drawn at the cursor, underlined, each character
  on the cells it will take (`grid/ime.ts` and the painter's
  `paintPreedit`), and the IME's candidates open after it. The cursor it is
  drawn at is the one the terminal will have once the commits before it are
  echoed (`preedit.ts`): a Japanese IME left unconverted commits by itself
  on the next key, long before the program's echo comes back, so each
  commit moves the anchor on by the cells its text takes (a wide character
  two, wrapping at the edge); a frame whose cursor reaches a predicted end
  confirms it, one still between the commit's start and its end is the echo
  on its way, one anywhere else is the program's and is taken, and a
  prediction nothing confirms is dropped after half a second. The textarea
  is the preedit's twin (`grid/imeTextarea.ts`), so the candidate window
  opens at the clause converted. A paste is a terminal's: "Paste", below.
  Keys typed while a view is being attached are held for it.
- **Mouse.** A program that asked for SGR mouse reports gets presses,
  releases, drags (1002/1003) and the wheel. The left button otherwise
  selects text and opens links: "The mouse: selection and links", below.
- **Connection.** A PTY whose program ended says so (`ended`), and the
  page's layout decides what follows; a view that could not be opened
  is said with the reason and Retry. A surface never shown is not attached;
  a hidden one tells its view, which stops sending rows. An attach refused
  as stale (`stale_target`) while the surface still wants a view is made
  again by itself, up to three times (`retriesAttach`).
- **An SSH host**: the machine's stream runs as `ssh -T <host> -- … tmux
-C attach-session`, typing as here. With the connection killed on the
  host's side, the surfaces attach again by themselves. Every tmux DevHub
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

- **The state is the tab's** (`LayoutTab.broadcast`, `model/layoutTree.ts`),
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
  `ptyHost/protocol.ts`; the sets follow the layout, `appController.ts`),
  to every PTY of the set, each encoded by its own server (a paste is
  bracketed for the programs that asked). A PTY of the set whose machine
  has no stream open is said on the typing terminal, never dropped.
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
terminal took or let go, composition and blur), the pty host's (the
`send-keys` line sent and tmux's answer) and main's. Keys are named (`C-b`,
`Enter`); a printable key is kept as `printable` and text by its length, so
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
page's ack for at most `ACK_STALL_MS` (1 s), then sends on, and says so in
the key trace (`… acknowledged no frame for 1000 ms … sending on`): such a
line in `devhub --tell debug keys` is the page losing count.

### Against the xterm.js path it replaced

What decided that control mode could be the only terminal. Measured on one
machine in one run of the app (Xvfb, software compositing,
4 cores at load 0.4–1.5, the person's tmux.conf, zsh, one Workspace terminal
192×60), switching `tmux_control_mode` between runs. Key to paint is the
keydown in the terminal's page to the first draw after it: the painter's
first canvas call, or xterm.js' rows changing (its DOM renderer: WebGL is not
available under Xvfb, so the old path's WebGL renderer is not what this
measures). "Streaming" is three panes beside the typing one, each writing 500
lines of 100 columns a second; CPU is per process kind over 20 s, in % of
one core. Throughput is `cat` of a 29.7 MB, 300 000-line file until the
shell's next command runs.

|                                                          | xterm.js path                  | control mode                                 |
| -------------------------------------------------------- | ------------------------------ | -------------------------------------------- |
| key to paint, idle (60 keys)                             | p50 7.5, p90 13.3, p99 19.9 ms | p50 6.2–6.4, p90 7.2–12.1, p99 18.0–20.6 ms  |
| key to paint beside 3 streaming panes (120 keys)         | p50 7.4, p90 14.9, p99 21.2 ms | p50 6.1–6.8, p90 15.8–17.6, p99 21.7–22.4 ms |
| CPU while streaming: renderers                           | 29.9–30.4%                     | 17.3–18.6%                                   |
| … GPU process (compositing)                              | 9.0–9.2%                       | 36.0–39.5%                                   |
| … pty host / tmux server / main                          | 4.8 / 2.4–2.6 / 2.7–2.9%       | 5.5–5.7 / 1.3 / 2.0–2.1%                     |
| `cat` 29.7 MB                                            | 1.06–1.10 s                    | 1.74–1.85 s                                  |
| CPU during the `cat` (first 8 s): pty host / tmux server | 6.0–6.9 / 13.1–13.9%           | 16.5–18.2 / 15.4–16.9%                       |

What it says: keys reach the screen as fast or faster in control mode, and
the page's own work under streaming is down by 40%; tmux does less (it no
longer redraws a client's whole window). Against that, every frame the
painter draws is a canvas the compositor uploads, and in software that is
the GPU process's 36–40% of a core; a `cat` of a large file takes 0.7 s
longer, the time the pty host's engine spends parsing it (the engine reads
every byte; xterm.js' path drops what tmux coalesced away).

**Throughput, profiled (phase 3).** A `cat` of 21.9 MB (300 000 lines) into a
192×60 pane, timed headless (Node, the pty host's code, a real tmux 3.7c
control client) from the command to the line after it in the engine: 1.15–
1.25 s. The floor is tmux's own: a control client that only reads its
`%output` and parses nothing takes 0.84–0.89 s. A CPU profile of the rest
put two things in the engine's binding on top: `resetEnds`, a byte-by-byte
JavaScript scan of every chunk for `ESC c` and `DECRST 2027` (0.2 s), and the
`memory.buffer` getter that `views()` called on every row and style read to
see whether wasm memory had grown (0.12 s, plus its garbage). Now the scan
jumps between ESCs with `indexOf`, and growth is seen as the old view's
buffer being detached (length 0): 0.85–0.94 s, tmux's floor. The libghostty
parse itself was 0.08 s of it; dropping a flood and reading the pane back
with `capture-pane` instead was tried and gained nothing, so it is not done.
In the app, the remaining difference to xterm.js' path is the pty host
process sharing the machine with the renderer and the GPU process; it is to
be measured again on the Mac. The GPU process's 36–40 % is compositing the
painter's canvas every frame under Xvfb's software compositing; it is not
cheap to change here, and with the Mac's GPU compositing it is to be
measured before anything is changed.

### Next

- The painter's frames cost the compositor more than xterm.js' DOM rows
  did under Xvfb (above); to be measured on the person's Mac, where both
  composite on the GPU.
- `faint` is drawn mixed, not with a font weight.

### The mouse: selection and links

**Who takes the left button** (`selection.ts`'s `routeMouse`):

1. Shift or Option held: DevHub's own selection, whatever else would take
   it, as in iTerm and Ghostty (Shift-click with a selection there extends
   it).
2. A program that asked for the mouse (vim's `mouse=a`, `less --mouse`,
   htop): its SGR reports, presses, drags and releases.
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
(`ipc/terminalSelection.ts`), and hands it back as `clipboard` for
`writeClipboard`. A program's own copy (OSC 52)
reaches the clipboard through the machine's stream (`docs/clipboard.md`).

**Links.** The engine reads each cell's OSC 8 link
(`ghostty_grid_ref_hyperlink_uri`, only on rows whose `ROW_DATA_HYPERLINK`
says so) and interns it; a row carries its cells' ids (`VtRow.links`) and a
frame the URI of every id its rows use (`VtFrame.links`). The pointer over a
link underlines it, cell for cell, shows the hand and puts the URI in the
tooltip; Cmd+click (Ctrl+click on Linux) opens it through `openLink`,
whoever has the mouse. A plain click never opens: a click in a terminal is
for the program or the selection, and an accidental open of a link someone
printed is worse than a modifier. Text that is a URL without OSC 8
(`http(s)://`, `mailto:`, `ftp://`, `www.`) is found on its line, whole
across a soft wrap, by the rule every surface finds a URL by
(`model/urlText.ts`; agent-gui.md, "URLs in the text"), and is underlined
while Cmd (Ctrl) is held over it, as in Ghostty and iTerm. Only `http`,
`https`, `mailto` and `ftp` are handed to the system; anything else (a
`file:` link, a scheme some app registered) could open or run something
from text a program printed, and is refused with a notice.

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

**From the keyboard:** Cmd+Shift+O (Ctrl+Shift+O on Linux) opens the link
at the cursor; a plain URL at the cursor is the fallback.

### The wheel

A wheel over a program that asked for the mouse is its own (SGR wheel
reports). Over any other program it scrolls the terminal's history: the
page sends the notch's lines (`{ kind: "wheel", lines }`, `wheelLines.ts`)
and the view moves its engine's viewport through the history the snapshot
and the output gave it (`VtPane.scroll`); a key or a paste brings it back
down to where the program writes. There is no copy mode: the history is the
engine's, selected and copied as the screen is.

Each frame says how many rows the view moved since the last
(`VtFrame.scrolled`, read from the engine's own viewport, so output that
came while the view was up is counted on the way down), and the page glides
the new picture in from where the old one stood (`scrollGlide.ts`, 120 ms):
a notch is one glide, one way, resting on a whole row. Output moving the
screen is not a scroll and is not glided. A selection moves with its text
as the view scrolls, past the screen too, and is copied whole (`VtFrame.top`,
"Copying" above). `test/app/terminal-scroll.mjs` measures it
in the app, frame by frame: within two frames of the wheel, one way, one
glide per notch, onto a row, and down past the output that came meanwhile.

### Phases

1. **Engine** — done (above).
2. **Control-mode core**: one control client per session in a utility
   process, the panes' layout, an engine per pane fed by `%output`, flow
   control, the painter drawing each pane with native borders, keys through
   `send-keys`, hidden panes not drawn, SSH hosts.
3. **What tmux does not draw for control clients**: popups, menus, prompts,
   choose-tree, copy mode with the person's copy-mode-vi bindings.
4. **The status line as DevHub's tabs**, then control mode as the only
   terminal: the xterm.js path and the setting deleted.
5. **tmux as the PTY server** (Step 3 of `docs/decisions/layout.md`):
   DevHub owns the layout, a terminal is one page with one PTY, one
   control client per machine feeds every PTY's view, and what phases 2–4
   drew of tmux's (its windows and panes, status line, popups, menus,
   prompts, choose-tree, copy mode, pane motion inside the surface) is
   deleted.
