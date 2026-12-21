# The `devhub` command in Go

The `devhub` command was TypeScript, run as Node: by the app's own Electron
(`ELECTRON_RUN_AS_NODE=1`) on this Mac, and by a Node DevHub downloaded from
nodejs.org and installed on every SSH host for no other reason. It is now one
static Go binary, in `cli/` at the top of the repository, built from source by
the app build and carried inside the app. No machine needs a Node to run it,
and nothing has to be published for a host to get it.

## What the TypeScript command was

`apps/desktop/src/main/cli/` held the command and the app's side of its
socket in one directory. The client half, the part that ran in the terminal:

| file                                    | lines | what                                                                                                                                                                         |
| --------------------------------------- | ----- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `devhubCli.ts`                          | 718   | argument parsing, the request per command, `--tell` path expansion and `-` text, printing, `--wait`                                                                          |
| `launch.ts`                             | 391   | start DevHub when nothing answers (`DEVHUB_LAUNCH_COMMAND`), or say why a host cannot; the `ping` liveness probe                                                             |
| `wait.ts`, `stdin.ts`, `goto.ts`        | 270   | the `--wait` marker, `devhub -` spooling, `FILE:LINE:COL`                                                                                                                    |
| `tell/command.ts`                       | 2590  | the `--tell` vocabulary: its parser (≈1100 lines), its usage text, and `tellCommandFrom` (≈450 lines), which re-validated the parsed command when it arrived over the socket |
| `devhubCliEntry.ts`, `../entryPoint.ts` | —     | the bundle's entry point (`build:cli`, esbuild)                                                                                                                              |

Its features: `devhub` (activate), `devhub <folder|file>`, `devhub -`,
`-g FILE:LINE[:COL]`, `-w/--wait` (an `EDITOR`), `--agent <profile> -- args`,
`--version`, `--metrics`, `--tell <verb> …` (with `--json`, `--as NAME`, and
`-` for text from a pipe), and starting DevHub when it is not running.

What it shared with the app: `protocol.ts` (the request and response types,
and the parser the server runs), `tell/command.ts` (the server's
`TellCommand` type, used by `tell/service.ts`), `resolve.ts`'s `expandPath`,
and `launch.ts`'s `launchCommandFor` and the install hint, which the app uses
to write the launcher. Everything else on the app's side — the control
server, routing, `--wait`'s return, the tell service — never ran in the
command.

## Scope

The Go command does what the client half did, and nothing the app does:

- parse the command line except `--tell`'s words, with the same messages and
  exit statuses (`0`, `1` for a failure DevHub reported, `2` for a command
  line it refused);
- build the request, with `DEVHUB_ORIGIN`, `DEVHUB_MACHINE` and (for `--tell`) `DEVHUB_CONTEXT`
  (the session's role and subject, `docs/orchestrator.md`) carried as
  they arrived and relative paths made absolute where they were typed.
  Nothing fills an argument left out: every `--tell` verb is given what it
  needs (`--task`, an id), and a missing one is refused, naming the form;
- `devhub -`: spool stdin to a 0600 file and open that;
- `--wait`: make the marker before the open, look at it every 250 ms, ping
  DevHub every two seconds and fail if it stops answering (a ping on a host
  is a round trip; a look is a `stat`), send `wait-ended`, print nothing.
  DevHub removes the marker when the file is closed in the Editor — no
  window shows it any more, or its buffer was unloaded or wiped (`:wq`,
  `:q`, `ZZ`, `:bd`) — or when the Editor's page goes (`docs/editor.md`,
  "Opening a file from outside");
- for an open from a terminal without `--wait`, send the command's controlling tty
  and a marker with the open (`tty`, `terminalMarkerPath`): when the
  answer says `waiting` (the file opened over that terminal, a pane of
  DevHub's: `docs/decisions/layout.md`, "A pane holds a stack"), it waits
  on the marker as `--wait` does; otherwise it prints the answer and the
  marker is removed. A bare `devhub` from a terminal sends the same with
  its `activate` (and its machine): in one of DevHub's terminals the app
  opens an empty Editor over it by the open's own path, and the command
  waits the same way; anywhere else DevHub only comes to the front;
- start DevHub when nothing answers on this Mac (`DEVHUB_LAUNCH_COMMAND`), or
  say why it cannot be started from a host;
- print the answer: the sentence, or for `--tell --json`
  `{"ok": true, …data}` indented by two, as before.

**`--tell` is parsed by the app.** The command sends the words after
`--tell`, its cwd and home, and the app runs the parser that already sat
beside the service that executes the verbs. One parser, in one language,
next to the code it feeds; the Go command carries no copy of a 1100-line
vocabulary that changes with every new verb, and `tellCommandFrom` — a
second validation of a parse the app now does itself — is deleted. The
verbs themselves are documented where their feature is: `group ask` and
`group show`, for instance, in `docs/group-chat.md`.

### Words

One rule reads every word, the command's own and `--tell`'s alike
(`AsksForHelp` in `cli/args.go`; `apps/desktop/src/main/cli/words.ts`,
which `--tell`'s parser and the browser's words under it share):

- `--` ends the options: every word after it is text (the agent's
  arguments, the toolchain command, a message), whatever it looks like.
- Before it, **`--help` or `-h` is help wherever it stands**, never an
  argument: `devhub --tell trouble new --help` prints the usage, it files nothing.
- Before it, a word shaped as an option (`--name`, `--name=value`, `-x`) is
  one: a verb takes the options it knows and **refuses any other, in a
  positional place too** — never as a title, a name or text. `-3` and a
  phrase such as "- one item" are positional words as they are.
- **Text is always a flag's value, never positional words**
  (statiolake/project-items#350; `TEXT_RULE` in `tell/command.ts`, said in
  `--help` and in every refusal of text given another way): the words an
  agent is told are `--text` wherever they go (`agent send`, `agent answer`,
  `escalation screen … answer`, `notify`, `orchestrator emit`); a title is
  `--title`, a body `--body`, a starting message `--prompt`, a reason
  `--reason`, a record `--note`. A flag's value is taken whatever it looks
  like (`agent send a1 --text "-v を付けて"`), and `-` reads it from stdin
  (below). Only the verbs that type or press into something else take
  words as they are: `term type|paste`, `pane`, `browser` (Playwright's own
  `--text`).

The parsers' tests check it for every command line the usage shows, not
verb by verb (`args_test.go`, `command.test.ts`).

Not in scope: `devhub-terminal`, the asking program of the terminal
launcher. It answered VS Code's integrated terminal
(`docs/without-vscode.md`, "What is left to delete"). Its host copy, and so
the host's Node, goes with this change; the local copy (run by the app's
Electron) is left to the workbench dead-code removal.

## Protocol

The socket, the framing (one JSON line each way, then close — but see
`stdin` and `files` below) and every request but one are unchanged: `ping`, `activate`, `open`, `wait-ended`,
`version`, `metrics`, `add-agent`, `terminal-profile`.

`tell` changes from a parsed command to the words:

    {"kind":"tell","argv":["agent","send","A1","--text","-"],"cwd":"/w","home":"/h",
     "stdin":"…","origin":"…","machine":"ssh:box"}

and its answer says how the command should print it:

| answer                                                  | the command                                                                                                                                                                                               |
| ------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `{"ok":true,"message",…,"data",...,"json":true\|false}` | prints `message`, or with `json` the data as before; exit 0                                                                                                                                               |
| `{"ok":false,"message","json":…}`                       | as before; exit 1                                                                                                                                                                                         |
| `{"ok":false,"message","usage":true}`                   | `devhub: --tell: <message>` and the hint; exit 2                                                                                                                                                          |
| `{"ok":false,"message","stdin":true}`                   | the words name `-` and no `stdin` was sent: read the pipe (refuse a terminal, exit 2) and ask again with `stdin`                                                                                          |
| `{"ok":false,"message","files":[paths]}`                | the words attach files (`--attach`): read each, here, and ask again with `"files":{path: base64}` (one that is not there, not a regular file, over 10 MB, or 25 MB in all: `devhub: --attach: …`, exit 1) |

**Files are read where the command runs.** `--attach shot.png` on an SSH
host names a file on the host, which the app cannot read; the app makes the
path absolute against the words' `cwd` and `home` (strings, as for every
path) and asks for it, and the command (`cli/attach.go`) sends the bytes.
Asked for, as stdin is, so a command that attaches nothing sends nothing
extra, and the app's parser stays the one place that knows which words are
files. A request may then be up to 36 MB (`MAX_REQUEST_BYTES`; it was 64 KB).
Both may be asked for in turn: the command answers each once.

**On the connection that asked.** An answer with `stdin` or `files` leaves
the connection open, and the command sends the request again on it rather
than on a new one; every other answer closes it. On a host a connection is a
new channel on the ssh connection, so the second asking costs one round trip
rather than two. The command never sends again on a new connection after one
failed mid-request: the app may have acted on what it read.

`--tell help` is answered with the usage text. Asking for stdin rather than
reading it whenever a `-` appears means the command never blocks on a pipe
nobody writes to when `-` was a value and not the text.

**`pane` and `term`** (`docs/decisions/layout.md`) are not parsed by the
command line's own reader either: their words are the `:` line's command's,
read against its declarations (`model/paneCommands.ts`), and the request
carries `tty`, the command's controlling terminal as its machine names it
(Linux: `/proc/self/stat`'s `tty_nr`, found under `/dev/pts`; macOS: `ps -o
tty=`). The words' `self` is the pane of the asking Workspace, on its
machine, whose PTY has that terminal. No variable says it, so a shell
started by any build, and every program under it, is known by the pane it
runs in, and a program in a terminal of its own inside the pane (a nested
tmux, an editor's terminal) is not mistaken for the pane:

    {"kind":"tell","argv":["term","capture","self"],"cwd":"/w","home":"/h",
     "origin":"…","tty":"/dev/pts/7"}

`term type <pane> -` and `term paste <pane> -` read the text from stdin.

Which `-` is text is the app's to say, in one table: `STDIN_TEXT_FIELDS` in
`tell/request.ts`, a record over every verb naming the fields where a `-`
stands for what is piped in (`readsStdin` and `withStdinText` both read it,
and a verb added without an entry does not compile). Today: `agent send`,
`notify`, `orchestrator emit`, `agent answer`, `escalation screen` and
`memory edit` their `--text`; `agent new`, `issue assign`,
`agent resume` and `orchestrator start` their `--prompt`; `escalation new`,
`escalation edit`, `task done`, `trouble new` and `trouble edit` their
`--body`; `trouble separate` and `escalation screen` their `--reason`;
`agent forward`, `escalation withdraw` and `task gate new|pass|wait|edit`
their `--note`. `browser` and `secrets set` read stdin on their own terms.
So `devhub --tell trouble new --title "…" --body - --task 12 < report.md` and
`devhub --tell agent resume %12 --prompt - <<<'…'` need nothing new in the
Go command: a verb that reads stdin is a line in that table. Two `-` in one
command are refused (there is one stdin), and so is a pipe with nothing in
it (empty or only whitespace): a loud usage error, exit 2, never an empty
report. A terminal on stdin is refused by the command before it reads.

**Compatibility.** The command and the app are one build: the launcher on
this Mac execs the binary inside the app it was installed from, and a host
is given the binary of the DevHub that connects to it, keyed by the
binary's digest. So there is no old command talking to a new app, and the
old `tell` form is refused as malformed rather than kept. The vitest suite
and the Go suite read one fixture, `cli/testdata/requests.jsonl`: Go asserts
it sends exactly those lines, the app asserts it accepts each one.

## Streaming: `devhub toolchain`

`devhub toolchain -- <cmd> [args…]` runs the command in the toolchain of the
Workspace that contains the current directory (`docs/container-workspaces.md`,
"Both shells"): its container when one is attached, else the machine. It is
the one request that is not a line and a line.

    {"kind":"toolchain","argv":["cargo","test"],"cwd":"/w/app","machine":"ssh:box","origin":"…"}

then, on the same connection, until it closes:

| from    | frame                                                                                                        |
| ------- | ------------------------------------------------------------------------------------------------------------ |
| app     | `{"stdout":"<base64>"}`, `{"stderr":"<base64>"}`: bytes as written, each stream in its own order             |
| app     | the last: `{"ok":true,"code":N}`, or `{"ok":false,"message"}` (nothing ran, or the transport failed; exit 1) |
| command | `{"stdin":"<base64>"}` as read, then `{"stdinEnd":true}` at EOF                                              |

The command's exit status is `code` (a signal is 128+n). The words are argv,
never a shell string and never joined; `devhub toolchain -- sh -c 'a && b'` is
the user's own shell. The caller's environment is not sent. `cwd` is the
command's, canonicalised on `machine`, and the app maps it with the
Workspace's `PathMap`; outside every Workspace, or in a directory the
container does not see, is refused. The command closing the connection
(interrupted, or its pane gone) kills the program; stdout and stderr reach the
command as two streams and it writes them to its own two.

## Delivery: one mechanism for tmux, bash and the command

`runtime/toolDelivery.ts` carries every tool to hosts. The host receives
the bytes on a `tar` stdin and installs them under
`~/.devhub-server/<tool>/<version>/`, and the binary is asked its version
before and after. That mechanism is the only one, and every tool's bytes
come from inside the app. Nothing is downloaded at runtime.

- **A bundled tarball** (`BundledArchiveDelivery`): tmux and bash, from `out/host-tools/<os>-<arch>/`, checked against
  `out/host-tools/manifest.json`. The app build fetched them from their
  pinned releases (`docs/bundled-binaries.md`).
- **The app itself** (`BundledToolDelivery`): the `devhub` command, from
  `Resources/app/out/cli/<os>-<arch>/devhub`, checked against
  `out/cli/SHA256SUMS`, which the build writes beside the binaries. Its
  version directory is the first 12 hex digits of the digest, so two builds
  never share a directory and a rebuild of the same source installs nothing.
  A bare binary rather than a tarball: the install writes it to
  `bin/devhub` through the same staging directory and rename.

`HostTool` is `tmux | bash | devhub | rg`; `node`, `nvim` and `fd` and
their pins are deleted with the Neovim DevHub used to host (`rg` came back
for the Editor's search, `docs/bundled-binaries.md`). Go builds the command with cgo off, so it runs on glibc and
musl alike and the "musl is refused" rule goes.

Nothing about the command needs a published asset: the app carries it.

## Build

`apps/desktop/scripts/build-devhub-cli.mjs` (`build:devhub-cli`, part of
`pnpm --filter @devhub/desktop build`) runs `go build -trimpath
-ldflags='-s -w'` with `CGO_ENABLED=0` for `darwin-arm64`, `linux-x64` and
`linux-arm64` into `out/cli/<platform>/devhub`, and writes `SHA256SUMS`.
`package-nightly.py` copies `out/` whole, so the bundle carries all three.
Go is a build dependency; `cli/go.mod` states its version and CI's
`setup-node-pnpm` action installs it from there.

## Install on this Mac

"DevHub: Install 'devhub' command in PATH" writes the same generated
launcher as before — socket, profile and launch command recorded in it — but
it now `exec`s `out/cli/<this platform>/devhub` from the running app instead
of Electron with a script. The `/devhub` skill names that launcher, as
before. Where it went (or why the PATH does not reach it yet) is said as a
notice, never a native box.

## On a host

`RemoteShellRuntime.terminalLauncher` installs the `devhub` tool, writes the
`devhub` shim in `~/.devhub/terminal/bin-<tag>/` (socket and machine set,
then `exec` the installed binary), writes the `/devhub` skill, and publishes
the control socket. It no longer writes the asking program, its launcher
script or a `package.json`, and installs no Node. Left behind from earlier
versions and safe to delete by hand: `~/.devhub-server/node/` and
`~/.devhub/terminal/js/`.

## As the clipboard

`devhub clipboard copy|paste` (`cli/clipboard.go`) is this Mac's clipboard
from wherever the command runs, and `devhub clipboard --as <tool>` the same
with the options of `pbcopy`, `pbpaste`, `xclip`, `xsel`, `wl-copy` and
`wl-paste`, which DevHub puts on a pane's PATH as scripts that run it. One
request kind, `clipboard`, 16 MiB each way; it never starts DevHub.
`docs/clipboard.md`.

## Timing it

`DEVHUB_TRACE=1` makes the command write, as it exits, one line on stderr
with the end of each stage in milliseconds since `main`
(`devhub-trace: connected=… written=… answered=… exit=…`; a second request on
the same command adds `written#2`, `answered#2`). `scripts/bench-cli.sh`
runs a set of commands against a running DevHub that many times and prints
the wall time and the median of each stage — process start, connect, the
app's answer (its work and the transport, the network on a host), a second
request, printing — so a regression shows as the stage it is in. It starts
nothing: point `DEVHUB_CONTROL_SOCKET` (and `DEVHUB_MACHINE`, to ask as a
host's pane does) at a DevHub on a throwaway profile.

## Tests

- `cli/*_test.go` (`pnpm run test:cli`, the `cli` stage of
  `scripts/test-local.sh`, CI's `checks` job): the argument table and every
  refusal, `--goto`, path expansion, the request per command, `--tell`'s
  printing and its `stdin` and `files` round trips (and the files it refuses
  to send), `--wait` against a fake DevHub that
  removes the marker or goes away, start-when-not-running with a fake
  launcher, and the request fixture.
- vitest: the app's half of `tell` (`tell/request.ts`: argv to command,
  paths, `-`, `help`, refusals), the fixture accepted by
  `parseControlRequest`, `BundledToolDelivery`, the host install over a real
  local ssh, the launcher text.
- The smoke test (`scripts/smoke_packaged_app.py`) requires the three
  binaries and `SHA256SUMS` in the packaged layout, and drives the started
  app through the packed binary itself: `--version` and an open.

## Migration

One change, no shims: the TypeScript client (`devhubCli.ts`,
`devhubCliEntry.ts`, `launch.ts`'s client half, `wait.ts`, `stdin.ts`,
`goto.ts`, `tellCommandFrom`, `build:cli`, the host's `build:terminal`
bundle and Node) is deleted in the commit that adds the Go command.
`launchCommandFor` and the install hint move into `install.ts`, the one app
module that uses them. A launcher installed by an earlier DevHub still names
Electron and `devhubCliEntry.js`, which no longer exists, and says so; run
the install command again.
