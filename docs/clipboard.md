# DevHub as the clipboard

「neovim について、ssh 先とかでのクリップボードプロバイダーとして振る舞ってほしさ」

A yank in Neovim, a `pbcopy` in a script, a copy in lazygit or a program's
OSC 52 — on this Mac, on an SSH host, in a container on that host — lands on
**this Mac's clipboard**, and a paste there reads it. DevHub is the clipboard
of everything it runs, by four routes, each for the programs the others
cannot reach.

| route | who uses it | how it reaches the Mac |
| --- | --- | --- |
| DevHub's Neovim provider (`g:clipboard`, `name = "devhub"`) | every Neovim DevHub draws: a Workspace's managed one, a pane's `nvim` | `rpcnotify`/`rpcrequest` on the GUI's channel while it is attached; the pane's `pbcopy`/`pbpaste` once it has gone, and for a copy over 1 MiB |
| `devhub clipboard copy` / `paste`, and the pane's `pbcopy`, `pbpaste`, `xclip`, `xsel`, `wl-copy`, `wl-paste` | scripts, TUIs, a Neovim with no GUI (the pane's `nvim` falling back to its TUI, `nvim --headless`) | DevHub's control socket — on a host, the one forwarded onto it — as the `devhub` command always has |
| tmux buffers (`set-clipboard`, `refresh-client -l`) | Neovim's own `tmux` provider (a plain `nvim` in a host's pane, not DevHub's), copy mode, `copy-pipe`, `load-buffer -w` | `%paste-buffer-changed` → main's `writeClipboard`; a paste through the pane's `tmux` |
| OSC 52 | programs that write it to their terminal: `vim.ui.clipboard.osc52`, a TUI, a program in a container on the host | tmux makes a buffer of it (`set-clipboard on`, DevHub's default), then as above |

## What was there, and what was missing

Measured before this change, with the person's own Neovim config (their
`config/clipboard.lua` keeps a `g:clipboard` already set, else uses their
`ccli` when `$CCLI_PORT` is set and `ccli` is there), on this machine and on a
host over a real `sshd`:

| Neovim | `"+y` / `"+p` before | after |
| --- | --- | --- |
| managed (`devhub-nvim`), GUI attached | Mac (RPC) | Mac (RPC) |
| a pane's `nvim`, GUI attached | Mac (RPC) | Mac (RPC) |
| either, after DevHub's GUI went (DevHub quit, its page closed) | copy dropped, paste an error | Mac (the pane's `pbcopy`/`pbpaste`) |
| a pane's `nvim` falling back to its TUI, `nvim --clean`, `nvim --headless` (DevHub's `nvim`) | on a host: no provider ("No clipboard tool"); here macOS's `pbcopy` | Mac (`--cmd` sets DevHub's provider) |
| a plain `nvim` in a host's pane (not DevHub's: another path) | tmux provider: copy reached the Mac only with `set-clipboard` not off; paste read the last tmux buffer | copy reaches the Mac; paste is the Mac's (`refresh-client -l`) |
| a plain `nvim` outside tmux on a host, in a container | nothing | `vim.g.clipboard = 'osc52'` (or Neovim's own detection) reaches the Mac through the pane's tmux; copy only |
| GUI-attached, with `$CCLI_PORT` set and `ccli` there | DevHub's (the attach replaces it) | DevHub's, and the config never sets `ccli` |

The precedence: an `--embed` Neovim (a pane's `nvim`) waits for its UI before
it reads the config, and DevHub's setup runs before the attach in one request
(`neovimUi.ts`), so `g:clipboard` was DevHub's before `config.clipboard` ran
and it returned early. The managed Neovim reads its config at start, before
any UI: `config.clipboard` ran first, and DevHub's attach replaced whatever
it set — the attach clears `g:loaded_clipboard_provider` and sources
`autoload/provider/clipboard.vim` again, since the provider copies
`g:clipboard` into its own script variables once, when it is first loaded, and
would keep a stale one otherwise. Both stay; the `--cmd` makes the managed
Neovim's order the same as the pane's.

## (a) DevHub's provider, first

Every Neovim DevHub starts on a pane's PATH starts with
`--cmd CLIPBOARD_NEOVIM_CMD` (`terminalClipboardShims.ts`): the pane's `nvim`
(`cli/nvim.go`, from `cmd` in `nvim-shim.json`, before the person's arguments,
for the GUI's `--embed` and the TUI fallback alike) and the managed Neovim
(`managedNeovim.ts`'s `neovimArgv`). It sets `g:clipboard` to the pane's
`pbcopy`/`pbpaste` (found through `$DEVHUB_NVIM_SHIM`, which the pane's `nvim`
sets to its own directory) before init.lua, when none is set. A config that
keeps an existing `g:clipboard` — as the person's does, and most do — keeps
DevHub's; one that sets its own unconditionally wins, until DevHub's GUI
attaches.

At the attach `SETUP_LUA` sets DevHub's own provider, whatever the config
did, and reloads Neovim's provider so it is the one in use:

- while the GUI's channel is open, a copy is an `rpcnotify` and a paste an
  `rpcrequest` on it, answered by main's clipboard (through the Neovim host);
- **a copy over 1 MiB** goes through `pbcopy` instead, in the background
  (`vim.system`): on a connection of its own — on a host its own ssh channel
  — it does not hold this channel's redraws behind it. The next copy or paste
  waits for it, so the clipboard ends with the last one;
- **once the GUI has gone**, both go through `pbcopy`/`pbpaste`, so a Neovim
  that outlives DevHub (the managed one in tmux) still copies to the Mac
  while that Mac's DevHub runs; with no tools there, a paste says "DevHub's GUI
  is not attached", as before.

## (b) `devhub clipboard`, and the tools on a pane's PATH

    devhub clipboard copy  [--register R | --selection S]   < text
    devhub clipboard paste [--register R | --selection S]   > text
    devhub clipboard --as <pbcopy|pbpaste|xclip|xsel|wl-copy|wl-paste> [--] args…

Every register and selection is the one clipboard (`+`, `*`, primary,
secondary). `--as` reads a tool's own options for text: `xclip -i/-o
-selection … -rmlastnl -f -t TARGETS` and its files, `xsel -i/-o/-a/-c` (and
xsel's rule without either: copy when stdin is not a terminal), `wl-copy
[-n] [words…] --clear --type text/…`, `wl-paste [-n] -l -t text/…`; a type
that is not text, `--watch` and options it does not know are refused, exit 1
or 2. Neither starts DevHub (`DEVHUB_LAUNCH_COMMAND` is not used): a clipboard
that is not there fails at once.

**The request** is one more kind on the control socket (`protocol.ts`,
`cli/testdata/requests.jsonl`):

    {"kind":"clipboard","op":"copy","text":"…","machine":"ssh:box"}
    {"kind":"clipboard","op":"paste","machine":"ssh:box"}
    → {"ok":true,"message":"","data":{"text":"…"}}

**Size.** 16 MiB each way, as a pane's paste (`MAX_CLIPBOARD_BYTES`,
`MaxClipboardBytes`). A copy over it is refused by the command before
anything is sent — a stray `cat big.log | pbcopy` never holds the ssh
connection a host's panes and Neovims share — and a paste of a Mac clipboard
over it is refused by the app. Each request is a connection of its own (on a
host, an ssh channel of its own, which ssh interleaves with the others), and
the server joins a request's chunks once, so 16 MiB costs main one copy and
a parse: about 0.8 s over a local ssh, measured.

**The tools** (`terminalClipboardShims.ts`). `TmuxTerminalRuntime` writes a
script of each name beside the pane's `nvim` and `tmux`, in the directory in
front of every pane's PATH (`docs/bundled-binaries.md`, the mechanism and the
zsh hook that keeps it first). Each runs `devhub clipboard --as <tool>`:

- **on a host, always DevHub's**, through the host's `devhub` shim (which
  names the forwarded socket and the machine). A host's own `xclip` reaches
  the host's display, which nobody looking at DevHub sees;
- **on this Mac, the real tool when there is one**: the script looks further
  down the PATH when it runs and execs the first it finds — macOS's
  `/usr/bin/pbcopy` is this Mac's clipboard with nothing in between. An X tool
  with no `$DISPLAY`, a Wayland one with no `$WAYLAND_DISPLAY`, is no
  clipboard and is skipped, and a DevHub script of another profile is not
  taken for a real tool (`DEVHUB_CLIPBOARD_SHIM`). Only what this Mac lacks —
  `xclip`, `wl-copy` — is DevHub's, on the app's control socket.

So lazygit, a `copy-pipe 'xclip -i'`, a script's `pbcopy` and a Neovim's own
provider detection reach the Mac from a host's pane. Neovim itself picks
`pbcopy` only on a Mac and `xclip`/`xsel`/`wl-copy` only with a display, so on
a Linux host a plain `nvim` (not DevHub's) takes its `tmux` provider, below;
DevHub's `nvim` has the `--cmd`.

**The pane's `tmux`** answers `refresh-client -l` (Neovim's tmux provider
pastes with `tmux refresh-client -l && sleep 0.05 && tmux save-buffer -`):
tmux would ask the outside terminal for its clipboard, DevHub's control client
has none to ask, and DevHub is that terminal — so the pane's `tmux` loads
`pbpaste`'s text into a new buffer instead (`paneTmuxScript`). The buffer is a
change tmux reports (`%paste-buffer-changed`) and DevHub would write it back;
main leaves the clipboard alone when it already holds that text
(`writeClipboardText`), so its HTML or a picture beside it are not lost.

## (c) OSC 52, through tmux

tmux turns a program's OSC 52 into a buffer only with `set-clipboard on`; its
own default, `external`, makes none, and a control client — DevHub's — has
no terminal for tmux to forward it to, so it was lost unless the person's
tmux.conf said `on` (theirs does). DevHub's server now starts with `set -s
set-clipboard on` before the person's config (`bootstrapConfig`), which can
still say `external` or `off`. Then `vim.g.clipboard = 'osc52'`, a TUI's copy,
or a program in a container (whose tty is the pane) reaches the Mac.

**Reads are not given.** A program's OSC 52 query gets tmux's answer, and
tmux's `get-clipboard` default (`buffer`) answers with its own top buffer —
text copied on that machine — never the Mac's clipboard; DevHub's terminal
answers no query either (`docs/remote-ssh.md`). Nothing turns OSC 52 reads
into Mac reads.

## Security

Reading the clipboard from a host gives the Mac's clipboard — a password just
copied, a token — to that host's processes. What can read it:

- a Neovim DevHub draws on the host (its `"+p`): as before this change;
- any process of the person's user on the host: the control socket is
  forwarded there as a 0600 socket (sshd's `StreamLocalBindMask`), the same
  socket `devhub --tell` already uses, so `devhub clipboard paste`, `pbpaste`
  and `xclip -o` there read it; so could anything that connects to a Neovim's
  socket on that host and asks it for `"+`, before this change too. Root on
  the host can, as root can read the person's files there.

Copies (host → Mac) are a program putting text on the Mac's clipboard, as an
OSC 52 write always could.

**`[terminal] remote_clipboard_read`** (Settings → Terminal → Clipboard,
"Paste from hosts"), on by default: off, every read asked from a host is
refused — `devhub clipboard paste` there with `machine` not `local`, and a
host Neovim's paste (main tells a host's Neovim by its socket, the forward in
`neovimForwards`) — and says why ("reading this Mac's clipboard from a host is
off"); copies still reach the Mac. Reads from this Mac's own panes are never
refused.

## The person's dotfiles

`config/clipboard.lua` keeps a `g:clipboard` already set, so inside DevHub it
keeps DevHub's: the `--cmd` sets it first in every Neovim DevHub starts, and the
attach sets it anyway. The `ccli` branch is reached only by a Neovim DevHub did
not start (another binary, a container's) with `$CCLI_PORT` set — where `ccli`
is the right one. Nothing there needs to change.

## Tests

- `cli/clipboard_test.go`: copy and paste round trip with the machine, 16 MiB
  and the refusal of more without a request, a refused paste's message, no
  launch, the words it refuses, each tool's command line as Neovim, tmux and
  scripts run it; `fixture_test.go`'s two requests; `nvim_test.go`: the
  `--cmd` before the person's arguments and `DEVHUB_NVIM_SHIM`.
- `terminalClipboardShims.real.test.ts`: the real scripts, the real `devhub`
  and the real control socket, reached as a host's pane does through the host's
  `devhub` shim — every tool, 16 MiB and more, a refused read; on this Mac the
  real tool first, one with no display skipped, no loop through another
  profile's; and a real Neovim with a config like the person's: DevHub's
  provider before it (`--cmd`, `--embed`), the RPC round trip, a copy over
  1 MiB through `pbcopy`, and the tools once the GUI has gone.
- `controlServer.test.ts`: the request both ways over the socket, 16 MiB, a
  refusal; `config.test.ts`: `remote_clipboard_read`.
- `test/terminal/tmux.real.test.ts`: the server starts with `set-clipboard on`
  and the person's config still sets it; the six scripts beside `nvim` here
  and on a host. `controlClient.real.test.ts`: a printf's and Neovim's
  `vim.ui.clipboard.osc52` OSC 52 reach the clipboard; the pane's `tmux`
  answers `refresh-client -l` with the Mac's clipboard.
- By hand, over a real `sshd` with the person's full Neovim config on the host:
  the matrix above.
