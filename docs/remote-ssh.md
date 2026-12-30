# SSH Workspaces

Open a folder on another machine and work in it as if it were local. DevHub
already holds a connection to the host — a ControlMaster, for git, terminals and
Agents — and runs everything a Workspace there needs over it: the Workspace's
terminal (its panes, PTYs of DevHub's PTY server on the host), its Agents, and
its Editor, which reads and writes the files on the host over that connection
(`docs/editor.md`). Nothing on the host has to be installed by hand.

## The `devhub` command DevHub puts on a host

The `devhub` command on a host is the app's own static Go binary for that
platform (`cli/`, `docs/devhub-cli.md`), carried inside the app in
`out/cli/<os>-<arch>/devhub` and installed the same way as tmux and bash —
the same `ToolDelivery`, written over the connection as one file rather than
unpacked from a tarball (`BundledToolDelivery`, `runtime/bundledTool.ts`),
into `~/.devhub-server/devhub/<build>`. It needs no Node and no particular
libc, so a musl host gets it too. Nothing has to be published for it.

Each build has a directory of its own, so DevHubs of different builds on one
host do not disturb each other. After writing its launcher, DevHub removes the
builds nothing there uses: named by no launcher
(`~/.devhub/terminal/bin-<tag>/devhub`, all a pane has of the command), run by
no process, and asked for by no DevHub for `LEFT_OVER_DAYS` (asking touches the
directory). It logs what it removed. A host that cannot answer one of these
loses nothing (`runtime/hostLauncher.ts`).

Nothing else under `~/.devhub-server` is removed: the running tmux server,
an Agent's bash, and the extension hosts and language servers read files of
their own directories for as long as they live, which the directory does not
show. Delete those by hand, when no DevHub is using the host.

### One session for every command: the hub

One SSH connection allows few sessions at once (sshd's `MaxSessions` is 10 by
default; DevHub holds itself to `MUX_SESSION_LIMIT`, `runtime/muxSessions.ts`).
An Agent's journal is a `tail -f` for as long as it runs and every command — a
write to an Agent, a git poll — is one more, so a session for each would leave
no room for the short ones.

So DevHub starts one `ssh <host> '<devhub>' __hub` per host, once the `devhub`
command is installed there, and runs every command and every journal stream
through it: the hub (`cli/hub.go`) starts each one as `/bin/sh -c <script>` in a
process group of its own and frames its stdin, stdout, stderr and exit over its
own stdin and stdout. A command's stdin goes in frames of at most
`STDIN_FRAME_BYTES`, each once the one before it has gone, so a large file being
saved does not hold up the others; nor does a command that does not read its
stdin: what comes for it waits in the hub, which says what was taken, and no
more than `STDIN_WINDOW_BYTES` is sent ahead of that. On the app's side the
frames are read where children are started — the process host — so an Agent's
journal still never passes through main (`terminal/hubChild.ts`). Ten Agents or
twenty are then one session, beside one per terminal.

Until the hub is up, and for `HUB_RETRY_MS` after one could not be started (a
host `devhub` cannot run on, say), each command is an ssh session of its own. A
hub that goes away fails what it carried — a stream attaches again from where it
was, as after any lost connection — and the next command starts another.
`DEVHUB_HOST_HUB=0` in DevHub's environment turns it off.

### When this computer wakes

A connection that slept often has nothing behind it any more, and neither ssh
nor DevHub is told. So each connected machine is asked once (`Runtime.resumed`):
an empty command over the connection it slept on, with `WAKE_ANSWER_MS` to
answer, counted only while this computer has a network. Everything else for the
machine waits on that answer, as on any opening.

- **It answers**: nothing is dropped, and the time it took is all that was
  lost.
- **It does not**: the connection is dropped with everything on it and opened
  again. Terminals, the hub and the Agents' journals attach again by
  themselves; a command that was in flight fails as the connection lost and
  is not run again, because whether it arrived is not known.
- **No network**: the question waits for one. What the person asked for
  meanwhile is told so after 20 s, and the next command asks again.

An opening after the first asks the person nothing, whoever waits on it (rounds
and polls join it within a second): one that needs an answer stops and says so,
and 「接続する」 (`retry_workspace`) asks (`docs/secrets.md`, "DevHub's own SSH
Workspaces").

Why, and what it costs: [`decisions/remote-ssh.md`](decisions/remote-ssh.md).

### A folder being opened

A folder on another machine asked for by its whole path is a row of the
Sidebar at once, selected, and says that it is being opened; while the machine
does not answer it says that instead (below). An Agent can be asked for in it
already, and starts once it is open. One that cannot be opened keeps its row
with the reason, 再試行 and 閉じる. Closed meanwhile, it goes at once
([window-and-pages.md](window-and-pages.md), "A Workspace being
opened").

### A machine that does not answer

`Runtime.silence` says that a machine does not answer: since when (the last
answer from it), and what DevHub is doing about it (`asking`, `connecting`,
waiting for the `network`, for a Tailscale `sign_in`, or for the `person`). It
is read from how the machine stands, which is one value with one owner, the
machine's runtime (`machineStanding.ts`): connected; not connected, and silent
or not yet known to be; waiting for a sign-in or for the person; or let go of.
It begins when an answer has been on its way for more than `SILENT_AFTER_MS`
after a wake or on a new opening, and when a command found the connection gone;
any answer ends it. A command that had no answer in its time may only be a long
one, so the machine is then asked with an empty command, and is silent when that
has no answer within that either. Each Workspace on the machine carries it
(`WorkspaceWire.silence`).

While it lasts DevHub asks again by itself, after `MACHINE_ASK_AGAIN_MS` and
then twice as long each time up to `ASK_AGAIN_AT_MOST_MS`, or as soon as there
is a network again; not while it waits on the person. Nothing is dropped by
that: outside a wake, whether a connection is dead is ssh's keepalive's to say
(`sshOptions.ts`). As the machine connects, its terminals attach again, its
extensions' hosts are started again, and its Agents are followed again, a
conversation DevHub had given up following among them (`followAgainOn`).

What is drawn from the machine then says so in place
(`docs/design-language.md`, "Out of date"): its Workspace's row, its panes
(terminal, Editor, Agent; the phone's conversation too), each with what
DevHub is doing and the time of what is shown. Its Agents' status is shown
as not known. That is what the pages are sent (`Projection.shown`): main goes
on with the last status known, so that a Workspace whose Agent was working is never
taken for a finished one. A terminal on the machine takes no keys until it
answers (`docs/terminal-mode.md`, "The surface").

The person is told of it by a notice too, where an Agent is on the machine or
they asked for it themselves: once the silence has stood for
`TROUBLE_STANDS_MS`, and gone once the machine has answered for as long, so a
connection that answers now and then is one notice (`machineReach.ts`). A press
that could not reach it is told at once, and is over as the machine answers. A
machine that answers and whose Agents cannot be read (its tmux is stuck) is told
as that, by the same rule.

## Everything a host is given comes from inside the app

tmux, bash, ripgrep and Node reach a host the same way. The app is built with
each for both Linux architectures, in `out/host-tools` with a manifest of their
versions, digests and places (`docs/bundled-binaries.md`, "Where they come
from"), and the host's own is never used, whatever it has.

On a host, DevHub asks `~/.devhub-server/<tool>/<version>/<binary>` for its
version. If nothing answers, it checks the app's tarball against the
manifest, sends it as bytes over the connection already open, and unpacks
it from a `tar` reading stdin (`runtime/toolDelivery.ts`,
`BundledArchiveDelivery`). Then it asks again. **Nothing downloads at
runtime**, not this Mac and not the host. A NAS behind a firewall has no
route to github.com, and a laptop on a plane still connects to the machine
on the next desk. The directory has the version in its name, so that two
DevHubs of different ages on one host each find their own.

A host that cannot be given a tool (an architecture the app carries none for, a
build without `out/host-tools`) is told of where the tool was wanted, naming the
host and why; nothing falls back to one of the host's.

**By hand**, to try another build: unpack its tarball and move its one directory
to where DevHub asks, `~/.devhub-server/<tool>/<version>` (a Node's is named for
its C library too, `docs/bundled-binaries.md`, "Node on a host"). DevHub finds
the binary where it would have put it and sends nothing.

What is not a tool of DevHub's is delivered in the same way, by the sha256 of
what is sent, once per place (an SSH host, or a container's toolchain):

```
~/.devhub-server/extensions/<sha256>/manifest.json, dist/…
~/.devhub-server/language-servers/<sha256>/devhub-package.json, …
~/.devhub-server/python/<sha256>/python/bin/python3, …
```

An extension (`main/extensions/deliver.ts`): the asset's bytes go to the stdin of
a `tar` in a staging directory, which is renamed into place, so a dropped
connection leaves no half-delivered directory behind the name that means
"delivered". A directory holding `manifest.json` is never written again. A
language server package from mason-registry (`docs/language-servers.md`,
"Language servers from mason-registry") goes by the tar DevHub made of the
package it installed on this Mac, and the Python a `pkg:pypi` one runs on by its
pinned python-build-standalone tarball.

## Everything DevHub sends a host is POSIX `sh`

Every script DevHub composes for a host (`main/runtime/remoteScript.ts`, and its
callers beside it) is `sh`: `case`, `[ ]`, `printf`, `command -v`, `set -C` for an exclusive
create, `cd -P && pwd -P` for a realpath, `kill -0` for "is that pid alive". The
server install is the same rule — a staging directory and a `mv`, not
`tar --strip-components`, which GNU tar and bsdtar have and POSIX does not
require — and so is the wait loop, which sleeps whole seconds because BusyBox's
`sleep` refuses a fraction.

This is not a style preference. There is no bash on a Synology and no guarantee
of one anywhere, and the host this product exists for is exactly that host.

## tmux on the host

Every DevHub terminal and every Agent is a window of the one tmux session
`devhub-pty` on the machine the Workspace lives on ("Agents and terminals on the
host", below); the server there is made by its first PTY. The host therefore
needs a tmux, and DevHub brings its own rather than looking for one.

**Why not the host's own.** tmux's control surface — the `list-sessions` format,
`capture-pane -e`, `display-message -p` — differs between versions in ways that
surface as an Agent whose output is subtly wrong rather than as an error, and
the adapter is written against one version. It is also not a thing every host
has: a Synology NAS has none in its image, and no package manager or sudo to
install one with.

The machine DevHub runs on is no different: the app carries the same build
(`out/tmux`, darwin-arm64 in the Mac app), and the PATH's tmux is not used
there either. What a person types as `tmux` in a terminal is their own, on a
host as here (`docs/terminal-mode.md`, "DevHub's tmux").

### What is sent

```
devhub-tmux-linux-x64/
  bin/tmux         the statically linked binary, mode 0755
  terminfo/        a small compiled database — see below
  licenses/        tmux, libevent and ncurses, whose code is in the binary
```

`scripts/build_tmux.py` states how it is made from pinned releases of tmux,
libevent and ncurses; it is built with the app, as bash is
(`docs/bundled-binaries.md`, "Where they come from"). It carries the fixes from
tmux's own master that no release has yet (`scripts/tmux-patches/`, each named
by its upstream commit), and says so in its version:
`<release>+devhub.<how many>`, a version of its own, so a host that has the
release's build is given this one.

### Static, and why musl

The binary has to start on a Synology running a glibc from a decade ago and on
this year's Debian, and may not assume a libevent or an ncurses exists
anywhere. It is built with `musl-gcc` (Ubuntu's `musl-tools`), not with glibc's
`-static`: a statically linked glibc still `dlopen`s the NSS modules of the
machine that built it the moment anything asks who the user is, and tmux does
exactly that at startup — `getpwuid`, to find the login shell and the home
directory. On an older host that is a crash or a wrong shell with no message
attached. A musl static tmux reads `/etc/passwd` itself and has no libc on the
host at all.

The build refuses to fall back to the system compiler, and refuses to pack a
binary `file` does not call statically linked.

### Terminfo travels with it

A static ncurses has the terminfo code compiled in and no terminfo _database_ —
that is a directory read at runtime, and a bare host may have none. So the
tarball carries one: a few names (`xterm-256color`, `screen-256color`,
`tmux-256color`, `linux`, `vt100` and friends, plus the aliases `tic` writes
alongside them), compiled by the `tic` the same build produced. DevHub sets
`TERMINFO` to the unpacked `terminfo/` directory when it runs the binary, so
nothing reads the host's database and nothing writes to it.

## bash for Claude Code

Claude Code will not start without bash or zsh. It takes `$SHELL` if that is a
bash or a zsh, then looks for `zsh` and `bash` on `PATH` and in the usual
directories, and accepts `CLAUDE_CODE_SHELL` only when it names a bash or a zsh.
busybox `sh` is not accepted, so on a Synology NAS, busybox only, a Claude Agent
ended at once with the CLI's "No suitable shell found. Claude CLI requires a
Posix shell environment…", which says nothing its owner could act on.

So DevHub delivers a bash as well, static and musl's like tmux, to
`~/.devhub-server/bash/<version>/bin/bash`.

**Always, and only for the Agent.** When DevHub starts a Claude Agent on a host
it installs this bash there whatever bash or zsh the host has of its own, and
that Agent's process — and only it — gets `CLAUDE_CODE_SHELL` pointing at it
(`main/runtime/agentShell.ts`; not `SHELL`, which tmux sets to a pane's
`default-shell` whatever the session says). The login shell, tmux's
`default-shell` and every terminal stay the person's. A profile that sets either
variable itself keeps its own. On this Mac the same rule holds with the bash
inside the app (`out/bash`, `build:binaries`).

**When there is none to be had** (above), the Agent does not start, and its row
says so in DevHub's words. DevHub does not fall back to a bash or zsh installed
on the host.

The version is bash's release plus its patch level: every official upstream
patch is applied, each pinned by sha256 (`scripts/build_bash.py`). So `5.3.20`
is bash 5.3 with patches 001–020, and `bash --version` on the host says so.

## ripgrep on a host

The Editor's search runs ripgrep on the Workspace's machine, and on a host it is
DevHub's: ripgrep's own static musl release for the host's architecture, at
`~/.devhub-server/rg/<version>/rg` (the binary at the top of the archive). With
none, the search answers with the reason.

## Node on a host

The extension host (`docs/extensions.md`, "Hosts and the one RPC")
runs on the Workspace's machine, and on a host its Node is DevHub's
(`Runtime.nodeProgram`): the build of Node.js the host's C library runs. Which
that is, the hosts that have none, and what was checked are in
`docs/bundled-binaries.md`, "Node on a host". On this Mac the same seam answers
DevHub's Electron as Node (`ELECTRON_RUN_AS_NODE=1`).

The extension host program itself is one file the app builds
(`out/extension-host/host.js`), written to
`~/.devhub-server/extension-host/<digest>/host.js`, with a `package.json` beside
it saying `"commonjs"`, when a Workspace's Editor first needs its hosts there.
`<digest>` is the first 16 hex digits of the file's sha256, so a host keeps one
directory per DevHub build that has used it; the write goes through a staging
directory and a rename, and a directory that is there is taken as written. It is
run as `<node> <host.js> --machine --toolchain --workspace=<id>` under `ssh -T`,
its ports framed on its stdin and stdout; EOF on its stdin (DevHub let go, or
the connection dropped) ends it.

## DevHub on the host

A control socket of DevHub's is reverse-forwarded onto the host (`ssh -O forward
-R ~/.devhub/terminal/control-<tag>.sock:<the host's own socket here>`, added to
the ControlMaster that is already up), and DevHub writes its programs there
under `~/.devhub/terminal/`; the `<tag>` is a digest of DevHub's control-socket
path, so two DevHub profiles on one Mac reaching one host do not adopt each
other's files.

Two machines whose DevHub keeps its data at the same path do come by one name.
So beside the socket is `control-<tag>.sock.holder`: the owner id of the DevHub
that bound it (`main/terminal/owner.ts`) and what its machine calls itself. A
socket another DevHub holds, and answers the host's `devhub` command at, is not
taken, nor are its shim and skills written over: the person is told which
machine has it, and that the `devhub` command in this DevHub's terminals there
does not reach this one. It is looked at again every `LOOK_MS`
(`runtime/controlForward.ts`), and taken once the other answers no more.

### The `devhub` command on a host

A pane on a host has a `devhub` on its PATH, and it is DevHub's own. A tmux
pane inherits the tmux **server's** environment, the session's own
`new-session -e` entries and, for `PATH`, the environment of the client that
created the session (see "The PATH a pane gets", below), so the control socket
is written _into_ the shim rather than exported.

It speaks DevHub's own control protocol over the socket that is **already**
reverse-forwarded onto the host. Nothing new is opened:

- the command is the app's own Go binary, installed under
  `~/.devhub-server/devhub/<build>/bin/devhub` (above)
- the shim is generated, with the host's own absolute facts in it: that
  binary, the machine, and `~/.devhub/terminal/control-<tag>.sock`
- it goes at `~/.devhub/terminal/bin-<tag>/devhub`, and that **directory** is
  what is put in front of every pane's PATH. A tagged directory rather than a
  tagged file, because two DevHub profiles reaching one host would otherwise
  put two `devhub` scripts at one name
- the PATH is the machine's own with DevHub's entries in front. A machine with no PATH
  at all gets no PATH set: a pane that can run `devhub` and not `ls` would be
  worse than a pane with no `devhub`

#### What it carries, and the `/devhub` skill on a host

Where a request comes from is two facts, because they answer two questions:

- Its **machine**, which DevHub knows by the road the request came by and never
  by what it says: each host's `control-<tag>.sock` is forwarded to a socket of
  that host's own here (`<userData>/hosts/<hash>.sock`, `main/cli/hostRoads.ts`),
  so what comes to it is that host's. It is which computer the **paths** in the
  request are on. A file
  opens in the Workspace on that machine whose root contains it, `devhub
--tell workspace open .` opens the host's folder on the host (`workspace
open <an SSH Workspace's id> --worktree <branch> …` makes the worktree on
  that Workspace's host, wherever it is typed), and a `<w>`
  given as a folder (`--workspace /srv/app`, or `.`, made absolute where it was
  typed) matches only Workspaces on that machine — the host's `/srv/app` is
  never this Mac's. A path no Workspace on that machine has open is that
  folder on that machine for `agent new`, `session list` and `agent resume`
  (`TellCall.place`, the one reading of `--workspace`): `agent new`
  opens it there, unselected and unfocused, or makes the worktree of
  `--branch` from it when it is a clone's main checkout, the clone itself
  not opened; the start then asks the person's trust as every start does.
  Every other command acts on an open Workspace and says to open the folder
  first. A `devhub` run there outside a DevHub pane (an Agent's subshell, a
  script on the host) is known to be there as well.
- `origin` — the pane's `DEVHUB_ORIGIN` (`<machine>\t<workspace>\t<agent>`):
  which Workspace and Agent is **asking**. One that names another machine's
  pane, Workspace or Agent is refused. `devhub --tell agent new` with no
  `--workspace` starts the Agent in the asking pane's Workspace, and an answer
  is credited to the asking Agent.

Agents started on a host get `/devhub` as on this Mac. When the machine's
`devhub` command is installed, DevHub also writes the skill's `SKILL.md` to
`~/.devhub/terminal/skill-<tag>/.claude/skills/devhub/` (0700 directory, 0600
file), naming the host's shim by its full path; a Claude Agent there is given
`--add-dir=<that directory>`, and a Codex GUI Agent's `developerInstructions`
point at that `SKILL.md`. A skill that cannot be written is logged and skipped;
the Agents start without it.

Security: the forwarded socket is `~/.devhub/terminal/control-<tag>.sock` in
a 0700 directory only the person's account uses (a stale one a previous DevHub
left is removed before the forward is made). Anyone who can
reach it can already run commands as that account on that host; it gives them
nothing more there, but it does let them drive DevHub here, as that host — which
is why the directory is 0700 and why nothing in it is exported through the
environment. The forward lives on the ssh master and goes with it.

**What a host asks past itself is asked of the person**
(`main/cli/tell/beyondHost.ts`). What a host's caller says of itself is the
host's word: whoever runs programs there as the person can be any of its Agents,
and one that names none is not known to be the person, since the process that
connects here is the ssh that carries the request. So it does on its own machine
what it always could, reads the boards, and says things to whom it likes. What
starts, ends, answers or reads an Agent of another machine, puts it on a task or
takes it off one, ends or changes a gate, takes away the order of two tasks,
makes another's task wait, or acts on DevHub as a whole (a command of the
window, an Issue assigned with no Workspace named, a gate that runs a command
here) is a question in the window: this once, or everything from that host until
DevHub quits. For a gate, an order, who works on a task and a member's question
put to the person there is one answer more, for that host and those tasks until
DevHub quits, so that a leader on a host is not asked at every step; it never
lets a gate run a command here. The answer is kept in no file. Unasked are an
Agent's change of a gate before its own task alone, its making its own task
wait, and two Agents on one open task reading each other. A verb is held unless
its card says it only says something (`VerbCard.onlySays`).

A folder of DevHub's under a home that is another uid's (root in a container,
`sudo` keeping HOME, a mounted home) is used if the account can shut it to the
others, as its owner or root can: whoever owns the home could change what is in
it anyway. One for secrets must also be the account's own, 0700 and no link
(`main/runtime/privateDirectory.ts`).

#### The PATH a pane gets

Not through `new-session -e`, and that is not a detail. tmux takes a new pane's
`PATH` from **the client that created the session**, and it beats both the
server's environment and the session's own `-e` entry. Measured against tmux
3.7c:

```sh
# server started by a client holding PATH=/serverpath
tmux -L x new-session -d -s base 'sleep 300'
# session created by a client holding PATH=/clientpath, with -e PATH=/epath
PATH=/clientpath tmux -L x new-session -d -s probe -e PATH=/epath -- sh -c 'echo $PATH'
```

`show-environment -t probe` answers `/epath`; the pane answers `/clientpath`.

So DevHub states the pane's PATH on **every tmux client it runs** — the
`new-session` and the attaching PTY alike, from the one place that composes a
client's environment (`TmuxClient.environment`). One rule for every
machine: with nothing to put in front, the PATH is left as it is. A pane a
person splits from inside another pane inherits that pane's PATH and needs no
rule of its own.

`DEVHUB_ORIGIN` stays on `new-session -e`, where it works: the client-beats-all
behaviour is `PATH`'s alone.

The shim also says `DEVHUB_MACHINE=ssh:<host>`, for the command's own words when
DevHub is not reached, and nothing about how to start DevHub, because there
is no way to: DevHub runs on the machine the window is on, and this socket is
forwarded from it. A `devhub` there that finds nothing listening says so, naming
the socket.

### Agents and terminals on the host

There is one `TmuxTerminalRuntime` per `Runtime`, built on first use and cached
beside `runtimeFor` (`main/terminal/terminalRuntimes.ts`). Everything a tmux
adapter does — the socket, the marker protocol, the bootstrap probe, the
inventory, the captures — goes through that machine's `Runtime.exec`, and the
machine's PTY stream is `ssh -T` over the same connection. A terminal target
carries its machine (`MachineId`), so two hosts with the same `/srv/api` never
meet, and every consumer takes its adapter from the target rather than from whichever
one it is holding.

- **`$HOME` and the shell are resolved on the machine**, by `Runtime.home` and
  `Runtime.resolveProgram`. A host DevHub's tmux cannot be put on makes that
  machine's adapter unavailable, with a sentence naming the host and why — git,
  worktrees and the Issue and pull-request rows on that host are unaffected,
  because none of them needs tmux.
- **The bootstrap config is written on the machine**, exclusively-created
  (`writeNewText`: `open(…, "wx")` here, `set -C` there) in
  that machine's `~/.devhub/tmp`. A `-f` path is only meaningful on the machine
  tmux is starting on.
- **One reconcile loop per machine**, at that machine's cadence, and
  `reconcile_agents` carries the machine it is about. A round is one question
  to one tmux server: its session list is complete for that server and says
  nothing about any other, so a round scoped to two machines would report the
  other machine's Agents as ended. The coordinator keeps one in-flight
  reconcile _per scope_ — one machine's Agents, or one Agent — so two machines'
  overlapping rounds do not invalidate each other.
- **An Agent launches, is typed into and is read on its Workspace's machine.**
  Its command is resolved there (`Runtime.resolveProgram`) and its process kept
  by that machine's tmux. A failure is the Agent's, reported on its row.
- **At startup**, the Agents restored from the state file reconcile on their own
  machines, and the stray-session sweep runs once per machine, side by side. A
  machine a Workspace is on is opened as for anything else. A host only the
  persisted set names (`session_machines`: its last Workspace closed, its
  sessions possibly left behind) is opened _quietly_ — swept when its master is
  up, or when a connection gets through without asking; one that would put a
  Tailscale sign-in in front of the person is let go of at once, with no notice
  and nothing latched, and stays pending until something next connects to it
  (`SshRuntime#openQuietly`). Something the person asks for on that host while
  the quiet opening runs joins it, and it is theirs: a check is asked once, as
  for any opening. Quiet covers what ssh asks: its prompts are refused at once
  (`docs/secrets.md`, "DevHub's own SSH Workspaces"). It does not cover what the
  ssh agent asks on its own — a 1Password approval, an `ssh-add -c`
  confirmation, a FIDO key's touch — which can appear at startup for such a
  host; no ssh option turns those off short of not using the agent. A master
  opened quietly is the ordinary master: it lingers for `ControlPersist`
  (`CONTROL_PERSIST`, `runtime/sshOptions.ts`) after the sweep and then exits by
  itself, and the next command opens the host again. A host that is unreachable
  then is not fatal and adds no state: its Workspaces come up with the runtime
  failure that names the host, and the next successful round is when they
  recover.
- **A machine no Workspace is on any more is let go of** — its tmux adapter, its
  `devhub` command installation and its ssh connection together. The sessions
  over there are untouched; reopening a Workspace on that host finds them again
  by their markers, which is what a restart does too. A machine let go of is not
  connected to again by anything that was under way: its ssh processes are
  started in one place (`SshRuntime#client`), which refuses from then on, and
  those that run — a command, an opening that waits on a sign-in — are ended
  before its master is told to exit. Whoever waited on it is told that it was
  let go of. A Workspace opened there later has a connection of its own, and
  begins it once the former master is gone: the two have one control socket, and
  a Workspace closed and opened again at once would otherwise be on the master
  that is about to exit (`registry.ts`). That is a moment, never a wait: a
  master still there `MASTER_EXIT_MS` after it was told to exit loses its socket
  and is ended as a process (`runtime/controlMaster.ts`), as is one a wake found
  dead. Whoever is on a host with no Workspace there holds it until they are
  done (`machineHolds.ts`): a folder being opened, a closed Agent brought back,
  a look for `devhub --tell`, the startup sweep. A Workspace closed before it
  was open holds it no more.
- **DevHub quitting lets go of every machine the same way**, for good, but leaves
  the masters to `ControlPersist`: started again soon, it need not sign in anew.
  It comes after the effects under way have had their moment, as one of the last
  steps ([process-model.md](process-model.md), "Quitting").

No feature asks which machine it is on. The Sidebar's New Agent button is offered
for a row on a host exactly as for a local one, and a host DevHub cannot reach
reports that as a failure naming the host, which a person can act on.

### What to check on a real host

What the tests cannot say without a reachable host. A packaged build or a source
run started by `apps/desktop/scripts/dev.sh` will do.

1. After opening an SSH Workspace, `~/.devhub/terminal/` on the host holds
   `bin-<tag>/devhub`, mode 0755, and `control-<tag>.sock`, a socket, and `devhub
--version` in a pane there answers. If it does not, the forward is what failed:
   check whether sshd left a stale socket, and whether
   `AllowStreamLocalForwarding` is on (some hardened sshd configurations turn it
   off, and DevHub cannot work around that).
2. DevHub's tmux on the host (`~/.devhub-server/tmux/<version>/bin/tmux -L devhub
list-windows -t devhub-pty`) has the terminals and Agents of its Workspaces, and
   the Mac's has none of them.
3. An Agent created from the row runs on the host: its process is in `ps` there
   and not here, and what is said to it arrives.
4. `devhub --metrics` names the host with a connected runtime, a median round trip
   and the reconcile interval derived from it. A slow host is visibly slower and
   does not make the local Agents slower.
5. Stopping the host in the middle: its Workspaces show the failure naming the
   host, the local ones are unaffected, and bringing it back recovers with no
   restart.
6. Any host, a Synology NAS with busybox alone among them: a Claude Agent starts,
   and `tr '\0' '\n' < /proc/<pid>/environ | grep SHELL` for the CLI shows
   `CLAUDE_CODE_SHELL` pointing at DevHub's bash — while a terminal there runs the
   person's own shell.

## DevHub's own ssh

Every ssh an SSH Workspace runs — the master, every command, `-G`, `-O
check|exit|forward|cancel`, the hub, the terminals', the Tailscale
hold — is DevHub's own OpenSSH client, `out/openssh/bin/ssh` inside the app
(`runtime/bundledSsh.ts`; how it is built is in `docs/bundled-binaries.md`).
Never the `ssh` first on the PATH: Apple's patched OpenSSH on one Mac,
Homebrew's on the next, each parsing `-G`, the mux client's errors and a
Tailscale banner its own way. The person's `~/.ssh/config`, keys, agent and
known hosts are read as before; only the program is DevHub's. How it
authenticates — a password, `[[ssh.keys]]`, your own agent (the host's
`IdentityAgent` for one other than `SSH_AUTH_SOCK`, 1Password's say),
Tailscale SSH — is
in `docs/secrets.md`, "SSH".

**Checked before it is trusted.** The first ssh of a run asks it `-V`
(`runtime/sshClient.ts`), once per path: a file that is missing, does not
start (macOS kills a binary whose signature does not match), or reports a
version other than `product.json`'s `opensshVersion` fails every operation on
every SSH Workspace with that reason, on a notice and in `devhub --metrics`'s
`lastFailure`. Nothing falls back. A DevHub at a path with a space in it is
refused the same way: OpenSSH puts its own path into a `ProxyJump` hop's
command unquoted. (OpenSSH itself runs `ssh` from the PATH for a jump hop if
its own path has stopped being executable mid-run — the app replaced under a
running DevHub. DevHub's own spawn of a vanished client is said as a build
without one and checked again at the next ssh, but a jump hop's is OpenSSH's.
Recorded, not handled.) A failed check is never kept: the next ssh asks again.

**Its helpers are its own.** Every ssh DevHub runs gets
`SSH_PKCS11_HELPER` and `SSH_SK_HELPER` naming `out/openssh/libexec/…`: the
paths compiled into the binary are `/usr/libexec/…`, which on a Mac are
Apple's helpers, of another version. `ssh-pkcs11-helper` ships;
`ssh-sk-helper` does not yet, so a FIDO (`-sk`) key held in an agent works
and one on disk fails, saying ssh cannot run that helper.

**What a person's config may need.**

- **`UseKeychain`** (and Apple's other keywords) is unknown to upstream
  OpenSSH, and an unknown keyword is fatal. DevHub does not rewrite the
  config: it fails with the fix — `IgnoreUnknown UseKeychain` as the first
  line of `~/.ssh/config` (it applies only to lines after it; Apple's ssh
  accepts it too). A config DevHub's ssh refuses for any other reason (a key
  type it no longer knows, `+ssh-dss`) is quoted as ssh said it, and is
  never reported as a host DevHub cannot reach. The `-G` DevHub asks first
  sees it, so the refusal comes before any connection.
- **Keychain passphrases.** DevHub's ssh cannot read a key's passphrase from
  the macOS Keychain. A key that is only in the Keychain — the state after a
  login, before any Terminal ssh has added it — is refused; on a Mac the
  "without a password" failure says so first: `/usr/bin/ssh-add
--apple-use-keychain ~/.ssh/<key>` (or `--apple-load-keychain` after each
  login) puts it in the agent, which DevHub's ssh reads. DevHub never runs
  `ssh-add` itself.
- **GSSAPI** is the OS's on both platforms: macOS's Kerberos framework, and
  on Linux MIT Kerberos's `libgssapi_krb5.so.2`, linked dynamically. So a
  distribution's own `/etc/ssh/ssh_config` (Ubuntu's sets
  `GSSAPIAuthentication yes`) is read without a word, and a host that wants
  Kerberos is reached as the system ssh reaches it.
- **An option it was built without** (`readconf.c`'s "Unsupported option")
  is a fault in DevHub's build, not in the config: every option a desktop's
  own config sets is meant to be in it (the build refuses itself otherwise,
  `build_openssh.py`'s checks). One that appears anyway is said as an
  error, once per `file line N: option` in a run, on a notice; ssh prints it
  before every command's own stderr, and DevHub leaves it there.

**Masters an earlier ssh left.** A master outlives the app
(`ControlPersist`), so after the switch the control directory can hold
masters Apple's ssh made, and after an update ones an earlier pin made.
Before a run's first master, each control directory is swept once
(`controlDirectorySwept`): unless its stamp `<dir>/.openssh` names this
build (`OpenSSH_<version> tools-<key>`, its own key among DevHub's tools,
`bundledSshBuild`), every socket in it is sent `ssh -F none -o ControlPath=<socket> -O
stop`. `stop`, not `exit`: the master stops listening and removes its socket,
so nothing new is adopted, while every session already open on it — a
terminal, an Agent — runs on until it ends; then the master goes, and its
forwards with it. A forward port such a master still holds is held until
then, and the forward that wanted it says so. A socket nothing answers on is
removed; one whose master refuses, or does not answer in time, is said on a
notice, the stamp is not written, and nothing is kept: the next ssh asks
again. A sweep that cannot run at all (the
directory unreadable, the stamp unwritable) fails the operation with the
reason, on a notice, and is tried again at the next ssh. `-F none` keeps a
config DevHub's ssh would refuse from stopping the stop.

**What does not reach a jump host.** OpenSSH builds a `ProxyJump` hop's
command from its own path, `-l`, `-p`, `-J`, `-F` and `-v` only: none of
DevHub's `-o` options (`BatchMode`, `ConnectTimeout`, the keepalives) reach
the hop, as they did not with the system's ssh either. Not changed here.

The real binary is tested against a real sshd (`runtime/realSshd.test.ts`:
the OS's `sshd` as the test user, a wrapper that adds `-F <scratch config>`):
a command, `-G`'s socket, `-O check`/`forward -L`/`cancel`/`exit`, a banner
read as a Tailscale check, `UseKeychain` refused with its fix and accepted
after `IgnoreUnknown` (through a `ProxyJump` too), `Compression`,
`GSSAPIAuthentication` and `PKCS11Provider none` without a word, this
machine's own `/etc/ssh/ssh_config` read on DevHub's argv with nothing on
stderr, and a master with a live session stopped by the sweep while the
session finishes.

## Opening a host, and Tailscale SSH's check mode

Every command and stream on a host waits while the host is not connected, and
one ssh opens it (`SshRuntime#opened`): an `ssh -o ControlMaster=auto … host --
'exit 0'` that leaves the master behind, within `PROBE_TIMEOUT_MS`. So however
many Workspaces on the host ask at once — at startup, every restored one — there
is one connection being opened, not one per command.

A host reached through **Tailscale SSH** whose rule says `check` holds that
connection in authentication until the person has signed in again in a
browser. What arrives is an SSH auth banner — the control plane's message,
printed by OpenSSH on stderr whatever `BatchMode` says, as long as `LogLevel`
is `INFO` (the opening ssh pins it):

```
# Tailscale SSH requires an additional check.
# To authenticate, visit: https://login.tailscale.com/a/…
```

**Not yet seen from a real tailnet.** The shape is `tailssh.go`'s
(`SendAuthBanner(action.Message)`, then a long poll of `HoldAndDelegate`) and
headscale's (`hscontrol/noise.go`, which sends the same three lines in one
message — `# Authentication checked with Headscale SSH.` among them, before
anyone has approved); the wording is what people quote, because the control
plane's text is not public. The fake ssh the tests run against
(`runtime/fakeSsh.fixture.ts`) prints that shape. What is read as a check is
strict about the shape — `#` lines that are the control server's: naming
Tailscale (or headscale) in words, or Tailscale by a `*.tailscale.com` link, and
plainly asking for a check; or carrying Tailscale's own sign-in link
(`login.tailscale.com`, or `/a/…` on `tailscale.com`) and asking anything. A
headscale server counts by its name in the words only — a host name is anyone's
to pick — and a link with a user name or password in it
(`https://login.tailscale.com@evil.example/…`) is no link at all. A banner that
comes close (`#`, Tailscale, a link) and is not read as one is logged, so a
wording this did not foresee is a line to find rather than a silent time-out. A
real banner captured from a tailnet should replace the quoted wording in the
fixture.

OpenSSH bounds every read during authentication by `ServerAliveInterval` ×
`ServerAliveCountMax` (`KEEPALIVE_SECONDS` and `KEEPALIVE_MISSES`,
`runtime/sshOptions.ts`), which is less than a person takes. So
(`runtime/tailscaleCheck.ts` reads the banner):

- The opening ssh that sees a check ends, and a **hold** connection takes its
  place: no master, `ServerAliveInterval=0` (no read timeout), DevHub's backstop
  at `SIGN_IN_LIMIT_MS` — above Tailscale's own 30 minutes (it then says
  `tailscale: failed to fetch next SSH action` and disconnects). A master's
  keepalive options are fixed for its life, so the master cannot be the one that
  waits without losing its liveness check.
- While it waits, the machine's reading says so (`tailscaleSignIn`, in
  `devhub --metrics` too, with the link cut to its host) and a notice names the
  host, shows Tailscale's words and URL, and offers **Open login.tailscale.com**
  — the button names the page's host (a long one cut to its last
  `BUTTON_HOST_CHARS`, the end being what tells hosts apart), and the notice
  names it whole when it is not `tailscale.com` (a self-hosted control server,
  or one only calling itself Tailscale's) — and **Cancel**. The URL is read in
  main, from the runtime (`SshRuntime#tailscaleSignIn`), and only an `https:`
  one is opened. It is not put away by the notice clock. Commands waiting on the
  host do not spend their own deadlines meanwhile; their callers can still let
  them go.
- Put away, the notice stays away from a repeat — but opening or choosing
  a Workspace on that host while the sign-in stands (waiting, or not
  finished) puts it back on screen (`TailscaleSignInNotices#again`), by any
  route the selection moves. One still on screen is left as it is. Opening
  the sign-in page does not put it away.
- Nothing the person opens waits on it in silence
  (`untilSignInStands`, the one rule). An Agent opened on the host — from
  the command line, the Sidebar, the graph — is on screen as every Agent that
  starts is (`docs/agent-gui.md`, "While it starts"), and whoever asked for it
  is answered at once. Its page's notice says **サインインが必要**
  (`machine_sign_in`), with no button of its own while the sign-in waits: the
  machine's notice has the link. The launch goes on underneath and runs once
  when the sign-in goes through. A sign-in that does not finish fails it, with
  the reason; **再試行** signs in again and launches it again. A round of a
  held host asks it nothing: each of its Agents' panes says the sign-in. A
  terminal pane says the sign-in it waits on, with its Retry.
- Approved, the hold ends, the master opens (a check is approved for the
  rule's check period), and the notice goes — it is reconciled from the
  runtimes, so it stands exactly as long as the sign-in does.
- A sign-in that does not finish is said with its reason and **latched**:
  commands on the host fail at once with it, and nothing asks again until the
  person presses **Sign In Again**, because asking again is a new prompt
  every round. Not finishing is: the person's Cancel; DevHub's backstop; or
  the connection ended in authentication by the server's choice — Tailscale's
  `tailscale: …` words, a rule's reject message (unprefixed), or the server
  closing the connection without a word (`Connection closed by …`). That
  last one cannot be told from tailscaled restarting on the host, or a relay
  dropping, while the hold waits: those are latched too, and one press of
  **Sign In Again** tries again.
- **Sign In Again** takes the latch down and opens the host. A sign-in that does
  not finish latches again. An opening let go of with its machine (DevHub
  quitting, say) is said to nobody. A host it cannot reach — refused or timed
  out — is not latched: the press puts up the machine's own "not answering" at
  once (one notice a machine), and the host's next connection takes it down; the
  next command opens the host again. Anything else (ssh refusing the key, a
  changed host key) goes back onto the notice.
- A connection that ends after Tailscale said the check was passed (its `#
Authentication checked …` line, for a check whose link is on `tailscale.com`)
  ended after the sign-in finished: it is **not** latched, and is said as the
  connection it was. From that line on the connection has the ordinary connect
  budget again, however long the wait was, and a check and its accept heard in
  one piece of output are a check already passed.
- A connection lost under the wait — a broken pipe, a reset, a time-out on
  the hold, a network unreachable — says nothing about the sign-in. It is **not**
  latched: it is a host DevHub could not reach, and the next command opens
  the host again (and is asked again, if Tailscale still wants a check).
  `heldConnectionEnd` (`runtime/tailscaleCheck.ts`) is the one rule for both,
  at both stages below.
- This computer waking (`resumed()`) with an opening in flight lets it go and
  starts a new one: a hold has no keepalive, so across a sleep it would
  otherwise sit on a dead connection until the backstop. Nothing is latched; the
  commands waiting on the old opening wait on the new one, which asks afresh.
- Banner words that read as a check but carry no URL are still a check: the
  notice shows the raw words, links in them cut.
- A check sent again on the waiting connection moves the notice's link only when
  it carries Tailscale's own sign-in link (`/a/…` on `tailscale.com`) or, for a
  self-hosted server, one to the same server as before (`newCheck`); a rule's
  reject that carries some other link is the reason the connection ended, not a
  new place to sign in. A banner read while it is still arriving is taken again
  when the line it was cut in grows, so a link split mid-host or mid-port is not
  kept cut. Why a connection ended is read from the end of what ssh said
  (`TailscaleBanners` keeps the last `KEPT_CHARS`, from a whole line; ssh's own
  copy is its first 8 KiB); when the check itself has scrolled out of that, the
  reason is the last `#` block and the last line.
- A link never goes into a log line, a failure or a reading: it is cut to its
  host (`withoutLinks`), written with its scheme or without it
  (`login.tailscale.com/a/…`); the sentence's own full stop or bracket after
  it stays. The link is a one-time credential. Only the notice, and the
  button that opens it, have it whole; a link-less check's words in the
  notice keep a bare Tailscale link whole (it is what to sign in at) and cut
  the rest.

A rule that checks every connection (no check period) asks again when the master
opens after the hold. That connection keeps OpenSSH's read timeout (above); it
puts the same notice up with its own link, and the same **Cancel** ends it — one
cancellation covers the whole opening, and the notice says within how long to
approve. What ends it is judged by the same rule as the hold, with one
difference: ssh's read time-out there (`Connection to … timed out`) is most
likely the second check left unapproved — ssh cannot tell it from a network gone
quiet — and it is latched, saying so, so that the person is asked once rather
than sent a new link every round.

The notice follows the latest banner on the connection: a link sent again
replaces the spent one, and Tailscale's accept (`# Authentication checked
with Tailscale SSH.`, a banner of its own after the person signs in) takes the
notice down then, not when the connection after it is through. Headscale's
same words come inside its check, before anyone approves, and are never taken
for an accept: a headscale notice goes when the hold is let through
(`TailscaleBanners`, `runtime/tailscaleCheck.ts`).

## Clipboard

A copy on a host reaches the Mac's clipboard, and a paste there reads it:
[clipboard.md](clipboard.md), which says by what and who may read it. A tmux of
your own, run inside a DevHub terminal, is a program like any other: its
copy-mode binding reaches the Mac when it ends in OSC 52, and piping to tmux
itself does that on every host, because tmux ≥ 3.2 writes a buffer loaded with
`-w` out to the clipboard as OSC 52:

```tmux
bind -T copy-mode-vi y send -X copy-pipe-and-cancel "tmux load-buffer -w -"
```

That needs the terminfo entry of the terminal it runs in to carry `Ms`
(`xterm-256color` and `tmux-256color` do in ncurses 6.6, `screen-256color` does
not). A binding that pipes to `pbcopy` or `xclip` reaches the Mac too, since on a
host's pane those are DevHub's.

## What DevHub does on a host, from the app's side

What the app itself decides, the same on every host and configurable on none.

### DevHub's tmux reads no config of yours

DevHub's tmux server, here and on every host, is its PTY server: one tmux window
per terminal and Agent, laid out, drawn and driven by DevHub. It starts with
DevHub's own fixed config (`apps/desktop/src/main/pty/tmux/serverConfig.ts`:
24-bit colour, `set-clipboard on`, staying up with no session, `exit-empty off`)
and nothing else: `~/.tmux.conf`, `~/.config/tmux/tmux.conf` and a `tmux.conf`
in DevHub's config directory are not read, and nothing is copied to a host. Key
bindings, the status line and copy mode are DevHub's, not tmux's, so a tmux
config has nothing left to say to it. A tmux you run yourself, in a terminal,
reads yours as ever.

### Commands run in the environment you log in to

`ssh host -- cmd` does not give a command the environment a login gives. sshd
runs a non-login, non-interactive shell: `~/.profile` has not run, and `PATH` is
sshd's default with nothing a person added to theirs. On a Synology that is the
difference between

```
/sbin:/usr/sbin:/bin:/usr/bin:/usr/builtin/sbin:/usr/builtin/bin:/usr/local/sbin:/usr/local/bin
```

and the same list with `~/go/bin`, `~/.local/bin` and `/opt/bin` in front of it,
which is where anything installed without root ends up.

So DevHub reads the login environment once per host, and every command it runs
there runs in it, or in the whole environment that command was given, composed
from it (`ExecRequest.env`: the same rule as on this machine, so a variable git
must not have is gone on a host too). Three attempts, in the order that trusts
your own setup first:

1. `$SHELL -lc 'env -0'`
2. `/bin/sh -lc 'env -0'`
3. `/bin/sh -lc 'env'` — for an `env` with no `-0`, busybox's among them. A
   value with a newline in it cannot be told from two variables in this listing,
   so a line that is not `NAME=…` is read as the rest of the value before it.

The first that answers with a `PATH` wins. A host where none of them does is
refused by name: DevHub will not run commands on a machine it could not find out
where the programs are on.

What is _not_ carried across is the part of a login that described the login —
`SSH_TTY`, `SSH_CONNECTION`, `SSH_AUTH_SOCK`, `PWD`, `SHLVL`, `TERM`, `TMUX` —
because each is set correctly by whatever opens the next channel, and a stale one
tells a program it is attached to a terminal that closed. `devhub --metrics`
lists the variable **names** DevHub carries and never their values.

`runtimes.git` is resolved with `command -v` under that environment, so what the
Settings window shows for a host is an absolute path on the host.
`terminal.shell`, the shell a terminal runs, is looked up the same way by the
terminal itself as it starts; a host that has none by that name runs the login
shell, and the terminal says so. A name that is not found names the host's own
search directories, in the host's own order.

**And nothing of this Mac's goes with them.** `Runtime.environment()` is what a
command on a machine runs in — the frozen launch environment here, the login
environment above there — and it is asked of the machine rather than handed to
it. The tmux server on a host, the PATH its tmux and shell are looked up under,
and the environment its attaching client runs in all come from that one answer.
It is also what `exec` and `spawnStream` run a program in when the caller names
no environment, on either machine, so a caller that forgets one cannot start a
program with an empty environment whose `PATH` finds none of the person's tools.

That is a rule and not a filter: a list of variables to strip would be a record of
what has broken so far. This Mac's `PATH` names directories a host does not have,
its `TMPDIR` a `/var/folders/…` no host has, and `__CFBundleIdentifier` would tell
programs there that they are inside a macOS application; so the caller has no
environment to offer.

## What a machine gets, and what stays here

### Whether it got there is in `devhub --metrics`

    "terminalLauncher": [
      { "machine": "ssh:build.example.com", "installed": false,
        "reason": "…" }
    ]

One entry per machine that has been asked; absent means nothing has asked for
that machine yet, which is a different answer from failed. With
`installed: true` a `reason` is the `devhub` command being there but unable to
reach DevHub's control socket. The notice says the same in the person's words
and with what to do (`AllowStreamLocalForwarding` in that host's sshd, a full
disk there); the program's are behind its 「詳細をコピー」.

### A Workspace's root is canonical on its own machine

`resolve_workspace_path` carries the whole requested location and is answered
on the machine it names: `~` is that machine's home, `realpath` is its
`realpath`, and the folder is stat'ed there. It matters on a NAS whose `$HOME` is
`/home/<user>` and canonically `/volume1/home/<user>`: a root that canonicalises
elsewhere is a different directory to DevHub, and a path kept as typed would be
refused as one.

### Scratch stays here

Scratch is a folder on this Mac (`docs/window-and-pages.md`, "Scratch"); a host
has none.
