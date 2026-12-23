# DevHub as the clipboard

A yank in an editor run in a terminal, a `pbcopy` in a script, a copy in lazygit
or a program's OSC 52 — on this Mac, on an SSH host, in a container on that
host — lands on **this Mac's clipboard**, and a paste there reads it. DevHub
is the clipboard of everything it runs, by two routes, each for the programs the
other cannot reach. (DevHub's own Editor uses this Mac's clipboard directly,
`docs/editor.md`, and so does a selection copied in a terminal,
`docs/terminal-mode.md`, "The mouse: selection and links".)

| route                                                                                                             | who uses it                                                                                                        | how it reaches the Mac                                                                        |
| ----------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------ | --------------------------------------------------------------------------------------------- |
| `devhub clipboard copy` / `paste`, and the terminal's `pbcopy`, `pbpaste`, `xclip`, `xsel`, `wl-copy`, `wl-paste` | scripts, TUIs, an editor's own provider detection (`xclip`, `pbcopy` found on the PATH)                            | DevHub's control socket — on a host, the one forwarded onto it — as the `devhub` command does |
| OSC 52, copies only                                                                                               | programs that write it to their terminal: `vim.g.clipboard = 'osc52'`, a TUI, a program in a container on the host | tmux makes a buffer of it, the pty host reads the buffer, the page puts it on the clipboard   |

## `devhub clipboard`, and the tools on a terminal's PATH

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
that is not there fails at once. One that is starting is waited for, as by
every `devhub` command (`docs/devhub-cli.md`, "While DevHub starts"), but
without a word: what runs a clipboard tool may take either stream for the
text.

**The requests** are `clipboard-copy`, with the text, and `clipboard-paste`,
whose answer's data is the text (`main/cli/protocol.ts`).

**Size.** `MAX_CLIPBOARD_BYTES` each way, about what a pane's paste may be. A
copy over it is refused by the command before
anything is sent — a stray `cat big.log | pbcopy` never holds the ssh
connection a host's panes share — and a paste of a Mac clipboard
over it is refused by the app. Each request is a connection of its own (on a
host, an ssh channel of its own, which ssh interleaves with the others), and
the server joins a request's chunks once, so 16 MiB costs main one copy and
a parse: about 0.8 s over a local ssh, measured.

**The tools** (`main/terminal/clipboardShims.ts`). `PaneTools`
writes a script of each name in the directory in front of every terminal's PATH
(`main/terminal/paneTools.ts`, with the zsh hook that keeps it first). Each runs `devhub clipboard --as <tool>`:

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

So lazygit, a script's `pbcopy` and an editor's own provider detection reach the
Mac from a host's terminal. Neovim picks `pbcopy` only on a Mac and
`xclip`/`xsel`/`wl-copy` only with a display, so on a host without one it finds
none by itself: `vim.g.clipboard = 'osc52'` there is a copy that reaches the Mac.
(A terminal is not in tmux as far as its program knows, `docs/terminal-mode.md`,
so an editor does not pick a tmux provider.)

## OSC 52

tmux turns a program's OSC 52 into a buffer only with `set-clipboard on`; its
own default, `external`, makes none, and a control client — DevHub's — has
no terminal for tmux to forward it to. So DevHub's server starts with
`set -s set-clipboard on` in its own fixed config (`pty/tmux/serverConfig.ts`),
and reads no config of the person's. A new buffer is news on the machine's one
stream (`machineStream.ts`), and each terminal of that machine on screen hands it
to its page (`PtyView`), which puts it on the clipboard. With none on screen it
goes nowhere: a program out of sight must not overwrite what the person has
just copied.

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

**`[terminal] remote_clipboard_read`** (Settings ▸ ターミナル ▸ クリップボード,
「ホストからのペースト」), on by default: off, every read asked from a host is
refused — `devhub clipboard paste` there, which comes to that host's own socket
here (`docs/devhub-cli.md`), whatever it says of itself, and so every tool on the terminal's PATH — and
says why ("reading this Mac's clipboard from a host is
off"); copies still reach the Mac. Reads from this Mac's own panes are never
refused. A value that is there and is not `true` or `false` is read as
`false` until it is rewritten, not as the default, and the notice says so
(`docs/decisions/layout.md`, record 2, "A permission that cannot be read is
at its strictest").
