# DevHub as the clipboard

「neovim について、ssh 先とかでのクリップボードプロバイダーとして振る舞ってほしさ」

A yank in a Neovim run in a pane, a `pbcopy` in a script, a copy in lazygit
or a program's OSC 52 — on this Mac, on an SSH host, in a container on that
host — lands on **this Mac's clipboard**, and a paste there reads it. DevHub
is the clipboard of everything it runs, by three routes, each for the
programs the others cannot reach. (DevHub's own Editor, `docs/editor.md`,
uses this Mac's clipboard directly. The Neovim DevHub used to host had a
provider of its own, `g:clipboard` over its UI channel; it went with that
Neovim.)

| route                                                                                                         | who uses it                                                                                                     | how it reaches the Mac                                                                              |
| ------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------- |
| `devhub clipboard copy` / `paste`, and the pane's `pbcopy`, `pbpaste`, `xclip`, `xsel`, `wl-copy`, `wl-paste` | scripts, TUIs, a Neovim's own provider detection (`xclip`, `pbcopy` found on the PATH)                          | DevHub's control socket — on a host, the one forwarded onto it — as the `devhub` command always has |
| tmux buffers (`set-clipboard`, `refresh-client -l`)                                                           | Neovim's own `tmux` provider (a `nvim` in a host's pane), copy mode, `copy-pipe`, `load-buffer -w`              | `%paste-buffer-changed` → main's `writeClipboard`; a paste through the pane's `tmux`                |
| OSC 52                                                                                                        | programs that write it to their terminal: `vim.ui.clipboard.osc52`, a TUI, a program in a container on the host | tmux makes a buffer of it (`set-clipboard on`, DevHub's default), then as above                     |

Measured with the person's own Neovim config, run in a pane on this machine
and on a host over a real `sshd`, before the routes below were added:

| Neovim in a pane                       | `"+y` / `"+p` before                                                                    | after                                                                                                      |
| -------------------------------------- | --------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------- |
| on a host, its `tmux` provider         | copy reached the Mac only with `set-clipboard` not off; paste read the last tmux buffer | copy reaches the Mac; paste is the Mac's (`refresh-client -l`)                                             |
| outside tmux on a host, in a container | nothing                                                                                 | `vim.g.clipboard = 'osc52'` (or Neovim's own detection) reaches the Mac through the pane's tmux; copy only |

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
connection a host's panes share — and a paste of a Mac clipboard
over it is refused by the app. Each request is a connection of its own (on a
host, an ssh channel of its own, which ssh interleaves with the others), and
the server joins a request's chunks once, so 16 MiB costs main one copy and
a parse: about 0.8 s over a local ssh, measured.

**The tools** (`main/terminal/clipboardShims.ts`). `TmuxTerminalRuntime`
writes a script of each name beside the pane's `tmux`, in the directory in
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
a Linux host a `nvim` takes its `tmux` provider, below.

A terminal is not in tmux as far as its program knows (`TMUX` is removed,
`docs/terminal-mode.md`), so an editor does not pick its tmux clipboard
provider there: it takes the clipboard tools above.

## (c) OSC 52, through tmux

tmux turns a program's OSC 52 into a buffer only with `set-clipboard on`; its
own default, `external`, makes none, and a control client — DevHub's — has
no terminal for tmux to forward it to, so it was lost unless the person's
tmux.conf said `on`. DevHub's server starts with `set -s set-clipboard on`
in its own fixed config (`pty/tmux/serverConfig.ts`), and reads no config of
the person's. Then `vim.g.clipboard = 'osc52'`, a TUI's copy,
or a program in a container (whose tty is the pane) reaches the Mac.

**Reads are not given.** A program's OSC 52 query gets tmux's answer, and
tmux's `get-clipboard` default (`buffer`) answers with its own top buffer —
text copied on that machine — never the Mac's clipboard; DevHub's terminal
answers no query either (`docs/remote-ssh.md`). Nothing turns OSC 52 reads
into Mac reads.

## Security

Reading the clipboard from a host gives the Mac's clipboard — a password just
copied, a token — to that host's processes. What can read it:

- any process of the person's user on the host: the control socket is
  forwarded there as a 0600 socket (sshd's `StreamLocalBindMask`), the same
  socket `devhub --tell` already uses, so `devhub clipboard paste`, `pbpaste`
  and `xclip -o` there read it. Root on
  the host can, as root can read the person's files there.

Copies (host → Mac) are a program putting text on the Mac's clipboard, as an
OSC 52 write always could.

**`[terminal] remote_clipboard_read`** (Settings → Terminal → Clipboard,
"Paste from hosts"), on by default: off, every read asked from a host is
refused — `devhub clipboard paste` there with `machine` not `local`, and so
every tool on the pane's PATH and the pane's `tmux refresh-client -l` — and
says why ("reading this Mac's clipboard from a host is
off"); copies still reach the Mac. Reads from this Mac's own panes are never
refused.

## The person's dotfiles

`config/clipboard.lua` uses `ccli` when `$CCLI_PORT` is set, else Neovim's
own detection: in a DevHub pane that finds the pane's `pbcopy`/`xclip`
(DevHub's, above) or, on a host, the `tmux` provider. Nothing there needs to
change.

## Tests

- `cli/clipboard_test.go`: copy and paste round trip with the machine, 16 MiB
  and the refusal of more without a request, a refused paste's message, no
  launch, the words it refuses, each tool's command line as Neovim, tmux and
  scripts run it; `fixture_test.go`'s two requests.
- `main/terminal/clipboardShims.real.test.ts`: the real scripts, the real `devhub`
  and the real control socket, reached as a host's pane does through the host's
  `devhub` shim — every tool, 16 MiB and more, a refused read; on this Mac the
  real tool first, one with no display skipped, no loop through another
  profile's.
- `controlServer.test.ts`: the request both ways over the socket, 16 MiB, a
  refusal; `config.test.ts`: `remote_clipboard_read`.
- `test/terminal/tmux.real.test.ts`: the server starts with `set-clipboard on`
  and the person's config still sets it; the six scripts among the pane
  tools here and on a host.
- By hand, over a real `sshd` with the person's full Neovim config on the host:
  the table above.
