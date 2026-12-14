# SSH Workspaces

Open a folder on another machine and work in it as if it were local. DevHub
already holds a connection to the host — a ControlMaster, for git, terminals
and Agents — and runs everything a Workspace there needs over it: the
Workspace's terminal (its `ws-` tmux session, on the host), its Agents, and its
Editor, which reads and writes the files on the host over that connection
(`docs/editor.md`).
Nothing on the host has to be installed by hand.

DevHub used to open a VS Code window on the host instead, with VS Code's
remote extension host copied there; that went with VS Code
(`docs/without-vscode.md`).

## The `devhub` command DevHub puts on a host

The `devhub` command on a host is the app's own static Go binary for that
platform (`cli/`, `docs/devhub-cli.md`), carried inside the app in
`out/cli/<os>-<arch>/devhub` and installed the same way as tmux and bash —
the same `ToolDelivery`, written over the connection as one file rather than
unpacked from a tarball (`BundledToolDelivery`, `runtime/bundledTool.ts`),
into `~/.devhub-server/devhub/<build>`. It needs no Node and no particular
libc, so a musl host gets it too. Nothing has to be published for it.

### One session for every command: the hub

Each Agent on a host used to hold an SSH session for as long as it ran (the
`tail -f` of its journal), and every command — a write to an Agent, a git
poll — opened one more. One connection allows few sessions at once (sshd's
`MaxSessions` is 10 by default; DevHub held itself to 6), so the sessions
kept open crowded out the short ones: three Agents and three terminals on
one host once left no command able to start for six minutes, and a message
to an Agent waited for a slot that never came.

So DevHub starts one `ssh <host> '<devhub>' __hub` per host, once the
`devhub` command is installed there, and runs every command and every
journal stream through it: the hub (`cli/hub.go`) starts each one as
`/bin/sh -c <script>` in a process group of its own and frames its stdin,
stdout, stderr and exit over its own stdin and stdout. On the app's side the
frames are read where children are started — the process host — so an
Agent's journal still never passes through main (`terminal/hubChild.ts`).
Ten Agents or twenty are then one session, beside one per terminal.

Until the hub is up, and for five minutes after one could not be started (a
host whose `devhub` predates it, say), each command is an ssh session of its
own, as before. A hub that goes away fails what it carried — a stream
attaches again from where it was, as after any lost connection — and the
next command starts another. `DEVHUB_HOST_HUB=0` in DevHub's environment
turns it off.

## Everything a host is given comes from inside the app

tmux, bash, ripgrep and Node reach a host the same way. The app
build (`apps/desktop/scripts/fetch-binaries.mjs`, `build:binaries`) downloads
every pinned asset for both Linux architectures, checks it against the sha256
`apps/desktop/product.json` pins, and keeps it compressed in the app:

```
out/host-tools/manifest.json                 per tool: version, binary path; per platform (node: per build): file, sha256, directory
out/host-tools/linux-x64/tmux-3.7c+devhub.1.tar.gz   DevHub's tools release (tools-<toolsVersion>)
out/host-tools/linux-x64/bash-5.3.20.tar.gz  DevHub's tools release
out/host-tools/linux-x64/rg-15.2.0.tar.gz    ripgrep's own static musl release
out/host-tools/linux-x64/node-24.22.3-glibc-217.tar.gz  unofficial-builds' (every x64 glibc host, 2.17+)
out/host-tools/linux-x64/node-24.22.3-musl.tar.gz       unofficial-builds' musl one, with Alpine's C++ runtime in lib/
out/host-tools/linux-arm64/…                 arm64: nodejs.org's node-24.22.3.tar.gz (glibc 2.28+) and the musl one; no glibc-217 build
```

On a host, DevHub asks `~/.devhub-server/<tool>/<version>/<binary>` for its
version. If nothing answers, it checks the app's tarball against the
manifest, sends it as bytes over the connection already open, and unpacks
it from a `tar` reading stdin (`runtime/toolDelivery.ts`,
`BundledArchiveDelivery`). Then it asks again. **Nothing downloads at
runtime**, not this Mac and not the host. A NAS behind a firewall has no
route to github.com, and a laptop on a plane still connects to the machine
on the next desk.

## Everything DevHub sends a host is POSIX `sh`

Every script `main/runtime/remoteShellRuntime.ts` and `main/runtime/ssh.ts`
compose is `sh`: `case`, `[ ]`, `printf`, `command -v`, `set -C` for an exclusive
create, `cd -P && pwd -P` for a realpath, `kill -0` for "is that pid alive". The
server install is the same rule — a staging directory and a `mv`, not
`tar --strip-components`, which GNU tar and bsdtar have and POSIX does not
require — and so is the wait loop, which sleeps whole seconds because BusyBox's
`sleep` refuses a fraction.

This is not a style preference. There is no bash on a Synology and no guarantee
of one anywhere, and the host this product exists for is exactly that host.

## tmux on the host

Every DevHub terminal and every Agent is a tmux session on the machine the
Workspace lives on — that is the whole of "Agents and terminals on the host",
further down. The host therefore needs a tmux, and DevHub brings its own rather
than looking for one.

**The host's own tmux is never used.** Not preferred-if-present, not
fallen-back-to: not used. tmux's control surface — the `list-sessions` format,
`capture-pane -e`, `display-message -p` — differs between versions in ways that
surface as an Agent whose output is subtly wrong rather than as an error, and
the adapter is written against one version. It is also not a thing every host
has: the case this exists for is a Synology NAS, where there is no tmux in the
image, no package manager worth the name and no sudo, and "install tmux" is not
an instruction the owner of the box can follow.

The machine DevHub runs on is no different: the app carries the same build
(`out/tmux`, darwin-arm64 in the Mac app), and the PATH's tmux is not used
there either. A host's panes find the delivered binary first on their PATH,
ahead of the host's own (`docs/terminal-mode.md`, "DevHub's tmux").

### What is built, and where it is published

`scripts/build_tmux.py` builds tmux from a pinned release tarball together with
pinned libevent and ncurses, links all three in statically, and packs:

```
devhub-tmux-linux-x64/
  bin/tmux            the statically linked binary, mode 0755
  terminfo/           a small compiled database — see below
  licenses/           tmux, libevent and ncurses, whose code is in the binary
```

The three pins, their checksums and the reasons behind them are at the top of
the script; the versions as of writing are tmux 3.7c, libevent 2.1.13-stable
and ncurses 6.6. tmux carries the fixes from tmux's own master that no release
has yet (`scripts/tmux-patches/`, each named by its upstream commit), and says
so in its version: `3.7c+devhub.1` is 3.7c with one, a version of its own, so
a host that has the release's build is given this one. The tarball is a couple of megabytes.

It is published on DevHub's **tools release**, beside bash. tmux and bash
have no good upstream distribution, so DevHub builds them itself. Each
architecture is one tarball (`scripts/build_tools.py`) holding each tool's
tarball as it was built, plus a `tools.json` naming them:

```
https://github.com/statiolake/devhub/releases/download/tools-<toolsVersion>/devhub-tools-<toolsVersion>-<os>-<arch>.tar.gz
                                                                            …/SHA256SUMS
```

`darwin-arm64`, `linux-x64` and `linux-arm64` are each built on a runner of
their own architecture, with no cross-build, by `.github/workflows/tools.yml`
when a tag `tools-<toolsVersion>` is pushed. `toolsVersion` is the release's
own version, independent of DevHub's and of the tools'. `product.json` pins it
and each asset's URL and sha256 (`toolsDownloadUrls`, `toolsDownloadSha256`),
along with the tmux and bash versions the release must hold. A release never
moves. A new tool pin, or a change to the build, is a new `toolsVersion` and
a new tag. The run's summary prints the `toolsDownloadSha256` to paste in.

### Static, and why musl

The binary has to start on a Synology running a glibc from a decade ago and on
this year's Debian, and may not assume a libevent or an ncurses exists
anywhere. It is built with `musl-gcc` (Ubuntu's `musl-tools`), not with glibc's
`-static`: a statically linked glibc still `dlopen`s the NSS modules of the
machine that built it the moment anything asks who the user is, and tmux does
exactly that at startup — `getpwuid`, to find the login shell and the home
directory. On an older host that is a crash or a wrong shell with no message
attached. A musl static tmux has no libc on the host at all.

The build refuses to fall back to the system compiler, and refuses to pack a
binary `file` does not call statically linked.

### Terminfo travels with it

A static ncurses has the terminfo code compiled in and no terminfo _database_ —
that is a directory read at runtime, and a bare host may have none. So the
tarball carries one: eleven names (`xterm-256color`, `screen-256color`,
`tmux-256color`, `linux`, `vt100` and friends, plus the aliases `tic` writes
alongside them), compiled by the `tic` the same build produced. DevHub sets `TERMINFO` to the unpacked `terminfo/` directory
when it runs the binary, so nothing reads the host's database and nothing
writes to it.

### Where it is installed

```
~/.devhub-server/tmux/<version>/bin/tmux
~/.devhub-server/tmux/<version>/terminfo
```

Beside the remote extension host, under the same `serverDataFolderName`, and
versioned for the same reason the server is keyed on a commit: two DevHubs of
different ages on one host each find their own and neither disturbs the other.
DevHub installs it on first use and sends nothing when the binary is already
there.

Extensions are delivered beside them, keyed by the sha256 of the asset:

```
~/.devhub-server/extensions/<sha256>/manifest.json, dist/…
```

once per place (an SSH host, or a container's toolchain) per sha256
(`main/extensions/deliver.ts`): the asset's bytes go to the stdin of a `tar` in
a staging directory, which is renamed into place, so a dropped connection leaves
no half-delivered directory behind the name that means "delivered". A directory
holding `manifest.json` is never written again.

Language server packages from mason-registry (`docs/editor-extensions.md`,
"Language servers from mason-registry") are delivered the same way, keyed by
the sha256 of the tar DevHub made of the package it installed on this Mac:

```
~/.devhub-server/language-servers/<sha256>/devhub-package.json, …
```

The Python a `pkg:pypi` package runs on (decision 22) is delivered the same
way, keyed by the pinned sha256 of its python-build-standalone tarball:

```
~/.devhub-server/python/<sha256>/python/bin/python3, …
```

The host never downloads them: a host with no internet runs them all the same.

### Installing one by hand

To try a build that is not published yet. `<version>` is the one the app asks
for; `product.json`'s `tmuxVersion` and the pin at the top of
`scripts/build_tmux.py` are the same number.

```sh
# on the host
version=3.7c+devhub.1
mkdir -p ~/.devhub-server/tmux/$version
tar -xzf devhub-tmux-linux-x64-$version.tar.gz \
    --strip-components 1 -C ~/.devhub-server/tmux/$version
~/.devhub-server/tmux/$version/bin/tmux -V     # should print: tmux 3.7c+devhub.1
```

Nothing else about the flow changes: DevHub finds the binary where it would
have put it and sends nothing.

### Building one locally

```sh
sudo apt-get install -y musl-tools build-essential   # on Ubuntu
scripts/build_tmux.py linux-x64                      # writes dist/devhub-tmux-linux-x64-<version>.tar.gz
```

Only the target that matches the machine: there is no cross-build, and a binary
this machine cannot run is a binary the build cannot ask `-V`. On a Mac,
`scripts/build_tmux.py darwin-arm64` builds and packs the same layout, linked
dynamically against libSystem alone (macOS has no static libc). That is the
tmux inside DevHub.app.

`scripts/build_tools.py` builds this machine's whole tools tarball (tmux and
bash). To build the app against one before its release exists, put the tarballs
and a `SHA256SUMS` in one directory and set `DEVHUB_TOOLS_DIR` to it for
`build:binaries`. The manifest then records the local build, and packaging a
downloadable app refuses it.

## bash for Claude Code

Claude Code will not start without bash or zsh. It takes `$SHELL` if that is a
bash or a zsh, then looks for `zsh` and `bash` on `PATH` and in the usual
directories, and accepts `CLAUDE_CODE_SHELL` only when it names a bash or a
zsh. busybox `sh` is not accepted, so on a Synology NAS — busybox only, no
package manager, no sudo, no internet — a Claude Agent ended at once with the
CLI's "No suitable shell found. Claude CLI requires a Posix shell
environment…", which says nothing its owner could act on.

So DevHub delivers a bash as well, by the same mechanism as tmux
(`main/runtime/toolDelivery.ts`). The static tarball comes from the tools
release, bundled in the app (`out/host-tools`), and is unpacked on the host
from a stream on a `tar` stdin.

```
devhub-bash-linux-x64/
  bin/bash            statically linked (musl), mode 0755
  licenses/bash.txt   GPL-3.0
```

installed at

```
~/.devhub-server/bash/<version>/bin/bash
```

**Always, and only for the Agent.** DevHub runs only the binaries it carries
or delivers (`docs/bundled-binaries.md`), so when it starts a Claude Agent on a
host — a terminal one or a GUI one, and when a terminal one is restarted — it
installs this bash there (once per version) whatever bash or zsh the host has
of its own, and that Agent's process — and only it — gets `CLAUDE_CODE_SHELL`
pointing at it (`main/runtime/agentShell.ts`; not `SHELL`, which tmux sets
to a pane's `default-shell` whatever the session says). The login shell,
tmux's `default-shell` and every terminal stay the person's. A profile that
sets either variable itself keeps its own. On this Mac the same rule holds
with the bash inside the app (`out/bash`, `build:binaries`).

**When there is none to be had** — an architecture the app carries no bash for
(only `linux-x64` and `linux-arm64` are carried), or a build without
`out/host-tools` — the Agent does not start, and its row says, in DevHub's
words, which host and why. DevHub does not fall back to a bash or zsh
installed on the host.

**Published on the tools release**, beside tmux, built by
`scripts/build_bash.py` (which reuses `build_tmux.py`'s fetching, pinning,
static-link check and packing). The version is bash's release plus its patch
level: every official upstream patch is applied, each pinned by sha256. So
`5.3.20` is bash 5.3 with patches 001–020, and `bash --version` on the host
says so.

To build one locally (`sudo apt-get install -y musl-tools build-essential
patch` on Ubuntu): `scripts/build_bash.py linux-x64`. To install one by hand, as
for tmux: unpack `devhub-bash-<platform>-<version>.tar.gz` and move its one
directory to `~/.devhub-server/bash/<version>`.

## ripgrep on a host

The Editor's search (`docs/editor-tasks.md`, P0) runs ripgrep on the
Workspace's machine, and the ripgrep it runs on a host is DevHub's, delivered
like tmux: ripgrep's own static musl release for the host's architecture,
sent from the app's `out/host-tools` and unpacked to
`~/.devhub-server/rg/<version>/rg` (the binary at the top of the archive),
checked by running `rg --version` before and after. The host's own `rg`, if it
has one, is never used. A host that cannot be given it (an architecture the
app carries none for, a build without `out/host-tools`) makes the search
answer with the reason, naming the host. By hand: unpack
`ripgrep-<version>-<arch>-unknown-linux-musl.tar.gz` and move its one directory
to `~/.devhub-server/rg/<version>`.

## Node on a host

The extension host (`docs/editor-extensions.md`, "Hosts and the one RPC")
runs on the Workspace's machine, and on a host its Node is DevHub's,
delivered like ripgrep (`Runtime.nodeProgram`): the build of Node.js the
host's C library runs, which DevHub asks the host for first (`getconf
GNU_LIBC_VERSION`, `ldd --version`; `runtime/nodeBuild.ts`), sent from the
app's `out/host-tools` and unpacked to `~/.devhub-server/node/<version>`
(glibc 2.28 and later, arm64), `<version>-glibc-217` (glibc 2.17 and later,
every x64 glibc host) or `<version>-musl` (musl 1.2.3 and later: Alpine 3.16+), checked by running
`bin/node --version` before and after. The musl build is run with
`LD_LIBRARY_PATH` set to its own `lib/`, which holds the C++ runtime a bare
Alpine lacks; the others need nothing added. The host's own `node`, if it
has one, is never used. On this Mac the same seam answers DevHub's Electron
as Node (`ELECTRON_RUN_AS_NODE=1`).

An arm64 host with glibc older than 2.28, or any older musl or glibc, has
no build: `nodeProgram` answers unavailable, naming the host and why, as it
does with the loader's own line when an unpacked Node does not start.
`docs/bundled-binaries.md`, "Node on a host", has what was checked. By hand:
unpack the app's tarball for that build and move its one directory to the
directory above.

The extension host program itself is one file the app builds
(`out/extension-host/host.js`), written to
`~/.devhub-server/extension-host/<digest>/host.js`, with a `package.json`
beside it saying `"commonjs"`, when a Workspace's Editor first needs its
hosts there. `<digest>` is the first 16 hex digits of the file's sha256, so a
host keeps one directory per DevHub build that has used it; the write goes
through a staging directory and a rename, and a directory that is there is
taken as written. Old digest directories are left alone and may be deleted.
It is run as `<node> <host.js> --machine --toolchain --workspace=<id>`
under `ssh -T`, its ports framed on its stdin and stdout; EOF on its stdin
(DevHub let go, or the connection dropped) ends it.

## Neovim on a host

DevHub no longer carries a Neovim to a host. `nvim` typed in a host's pane is
the host's own, run as any program is. What an earlier DevHub installed is
safe to delete by hand: `~/.devhub-server/{nvim,fd}/` and
`~/.devhub-server/nvim-config/`. (`~/.devhub-server/rg/` and
`~/.devhub-server/node/` are DevHub's again, above; an old Node version
directory there is left alone and may be deleted.)

## Pointing one host somewhere else

There is no setting for this, per host or otherwise. Which servers a DevHub
carries is a fact about the build — they were made alongside it, from its
patches — and a person who could point one host at a different server could
point it at a server of a different commit, which the server itself would then
refuse.

The `remote.SSH.*` settings the vendored extension had —
`serverDownloadUrlTemplate`, `serverValidation`, `serverInstallPath`,
`enableDynamicForwarding` and the rest — are gone with it, and nothing in DevHub
reads them.

## DevHub on the host

DevHub's control socket is reverse-forwarded onto the host (`ssh -O forward -R ~/.devhub/terminal/control-<tag>.sock:<local socket>`, added to the ControlMaster that is already up), and DevHub writes its programs there under `~/.devhub/terminal/`; the `<tag>` is a digest of DevHub's control-socket path, so two DevHub profiles on one Mac reaching one host do not adopt each other's files.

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
- the PATH is the machine's own with one entry in front. A machine with no PATH
  at all gets no PATH set: a pane that can run `devhub` and not `ls` would be
  worse than a pane with no `devhub`

#### What it carries, and the `/devhub` skill on a host

Every request the host's `devhub` sends says where it comes from, in two
fields, because they answer two questions:

- `machine` — `DEVHUB_MACHINE`, written into the shim (`ssh:<host>`, or the
  container's id): which computer the **paths** in the request are on. A file
  opens in the Workspace on that machine whose root contains it, `devhub
--tell workspace open .` opens the host's folder on the host (`workspace
open <an SSH Workspace's id> --worktree <branch>` makes the worktree on
that Workspace's host, wherever it is typed), and a `<w>`
  given as a folder (`--workspace /srv/app`, or `.`, made absolute where it was
  typed) matches only Workspaces on that machine — the host's `/srv/app` is
  never this Mac's. `--tell` carries it too, so a `devhub` run outside a
  DevHub pane (an Agent's subshell, a script on the host) still says where it is.
- `origin` — the pane's `DEVHUB_ORIGIN` (`<machine>\t<workspace>\t<agent>`):
  which Workspace and Agent is **asking**. `devhub --tell agent new` with no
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
a 0700 directory owned by the person's account, named by a digest of this
DevHub's own socket path (so two profiles never share one, and the stale one a
previous DevHub left is removed before the forward is made). Anyone who can
reach it can already run commands as that account on that host; it gives them
nothing more there, but it does let them drive DevHub here — which is why the
directory is 0700 and why nothing in it is exported through the environment.
The forward lives on the ssh master and goes with it.

#### The PATH a pane gets

Not through `new-session -e`, and that is not a detail. tmux takes a new pane's
`PATH` from **the client that created the session**, and it beats both the
server's environment and the session's own `-e` entry. Measured against tmux
3.7c, the version DevHub ships:

```sh
# server started by a client holding PATH=/serverpath
tmux -L x new-session -d -s base 'sleep 300'
# session created by a client holding PATH=/clientpath, with -e PATH=/epath
PATH=/clientpath tmux -L x new-session -d -s probe -e PATH=/epath -- sh -c 'echo $PATH'
```

`show-environment -t probe` answers `/epath`; the pane answers `/clientpath`.

On the host that read as everything being in place and nothing working:
`DEVHUB_ORIGIN` arrived, `tmux show-environment` named the tagged directory,
and `command -v devhub` in the pane was empty.

So DevHub states the pane's PATH on **every tmux client it runs** — the
`new-session` and the attaching PTY alike, from the one place that composes a
client's environment (`TmuxTerminalRuntime.tmuxEnvironment`). One rule for both
machines: on this Mac there is nothing to put in front, so nothing is. A pane a
person splits from inside another pane inherits that pane's PATH and needs no
rule of its own.

`DEVHUB_ORIGIN` stays on `new-session -e`, where it works: the client-beats-all
behaviour is `PATH`'s alone.

`-`, `--wait` and `--goto` are the same `stdin.ts`, `wait.ts` and `goto.ts` the
local command uses — that is the point of there being one protocol. Two things
the shim says that the local launcher does not have to:

- `DEVHUB_MACHINE=ssh:<host>`, which is which computer the paths typed into
  that pane are paths on. Without it a host's `/srv/app` is matched against a
  Workspace of the same name on this Mac, and the file opens off the wrong disk
- nothing about how to start DevHub, because there is no way to. DevHub runs on
  the machine the window is on, and this socket is forwarded from it. A
  `devhub` there that finds nothing listening says
  `DevHub is not listening on <socket>`

### Agents and terminals on the host

There is one `TmuxTerminalRuntime` per `Runtime`, built on first use and cached
beside `runtimeFor` (`main/terminal/terminalRuntimes.ts`). Everything a tmux
adapter does — the socket, the marker protocol, the bootstrap probe, the
inventory, the captures — goes through that machine's `Runtime.exec`, and the
attaching client's PTY through its `spawnPty`. A terminal target carries its
machine (`RuntimeId`), so two hosts with the same `/srv/api` are two sessions
and every consumer takes its adapter from the target rather than from whichever
one it is holding.

- **`$HOME`, `tmux` and the shell are resolved on the machine**, by
  `Runtime.home` and `Runtime.resolveProgram`. A host with no `tmux` makes that
  machine's adapter unavailable, with the sentence naming what was looked for
  and where — git, worktrees and the Issue and pull-request rows on that host
  are unaffected, because none of them needs tmux.
- **The bootstrap config is written on the machine**, exclusively-created
  through `Runtime.writeNewTextFile` (`open(…, "wx")` here, `set -C` there) in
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
  Its command is resolved there (`Runtime.resolveProgram`), its session is
  created on that machine's tmux, and `send-keys` and `capture-pane` go the
  same way. A failure is the Agent's, reported on its row.
- **At startup**, the Agents restored from the state file reconcile on their own
  machines, and the stray-session sweep runs once per machine, side by side.
  A machine a Workspace is on is opened as for anything else. A host only
  the persisted set names (`session_machines`: its last Workspace closed,
  its sessions possibly left behind) is opened *quietly* — swept when its
  master is up, or when a connection gets through without asking; one that
  would put a Tailscale sign-in in front of the person is let go of at once,
  with no notice and nothing latched, and stays pending until something
  next connects to it (`SshRuntime#openQuietly`). Something the person asks
  for on that host while the quiet opening runs joins it, and it is theirs:
  a check is asked once, as for any opening. Quiet covers what ssh asks:
  ssh runs with `BatchMode=yes` (as every DevHub ssh does), so it prompts
  for no password or passphrase. It does not cover what the ssh agent asks
  on its own — a 1Password approval, an `ssh-add -c` confirmation, a FIDO
  key's touch — which can appear at startup for such a host; no ssh option
  turns those off short of not using the agent. A master opened quietly is
  the ordinary master: it lingers for `ControlPersist` (10 min) after the
  sweep and then exits by itself, and the next command opens the host
  again. A host that is unreachable
  then is not fatal and adds no state: its Workspaces come up with the
  runtime failure that names the host, and the next successful round is when
  they recover.
- **A machine no Workspace is on any more is let go of** — its tmux adapter, its
  `devhub` command installation and its ssh connection together. The sessions over
  there are untouched; reopening a Workspace on that host finds them again by
  their markers, which is what a restart does too.

There is no longer a predicate about which machine a feature works on.
`supportsLocalAgents`, `LOCAL_AGENTS_UNAVAILABLE` and the terminal error code
`workspace_remote` are gone, and the Sidebar's New Agent button is offered for
an ssh row exactly as for a local one. A host DevHub cannot reach reports that
as a failure naming the host, which is a sentence a person can act on — unlike
a button that was never there.

### What a first real run must check

Nothing here can be verified without a reachable host. A packaged build or a
source run started by `apps/desktop/scripts/dev.sh` will do. In order:

1. `ls -l ~/.devhub/terminal/` on the host after opening an ssh Workspace:
   `bin-<tag>/devhub` is there, mode 0755.
2. `ls -l ~/.devhub/terminal/control-*.sock` is a socket, and `devhub
--version` in a pane there answers. If it does not, the forward is the
   thing that failed; check whether the host's sshd left a stale socket, and
   whether `AllowStreamLocalForwarding` is on (some hardened sshd
   configurations turn it off, and that is a refusal DevHub cannot work
   around).
3. The Workspace's terminal attaches to a tmux session on the _host_
   (`tmux -L devhub list-sessions` there shows it, and `ps` on the Mac shows
   no new tmux).
4. Two Workspaces on two different hosts with folders at the same path get two
   different sessions.
5. `tmux -L devhub list-sessions` on the host shows a `workspace-…` session for
   the folder and, once an Agent is created from the row, an `agent-…` one
   beside it — and `tmux -L devhub list-sessions` on the Mac shows neither.
6. Creating an Agent from an ssh row starts it on the host: the process is in
   `ps` there and not here, its status leaves "Starting runtime", and text sent
   to it arrives in its pane.
7. `devhub --metrics` names the host with a connected runtime, a median round
   trip and the reconcile interval derived from it. A LAN host should settle at
   the 500 ms floor; a slow one should be visibly slower and should _not_ make
   the local Agents slower.
8. Stopping the host mid-session: the Workspaces on it show the runtime
   failure naming the host, the local Workspaces are unaffected, and bringing
   the host back recovers on the next round with no restart.
9. A host with no `tmux`: git, the branch and the Issue row still work, and
   only the terminal and the Agent refuse, with the sentence naming `tmux` and
   the host.
10. Any host, a Synology NAS with busybox alone among them: a Claude Agent
    starts, `~/.devhub-server/bash/<version>/bin/bash --version` answers there,
    and `tr '\0' '\n' < /proc/<pid>/environ | grep SHELL` for the CLI shows
    `CLAUDE_CODE_SHELL` pointing at it — while a terminal on
    the same host still runs the person's own shell.

## DevHub's own ssh

Every ssh an SSH Workspace runs — the master, every command, `-G`, `-O
check|exit|forward|cancel`, the hub, a terminal's `ssh -tt`, the Tailscale
hold — is DevHub's own OpenSSH client, `out/openssh/bin/ssh` inside the app
(`runtime/bundledSsh.ts`; how it is built is in `docs/bundled-binaries.md`).
Never the `ssh` first on the PATH: Apple's patched OpenSSH on one Mac,
Homebrew's on the next, each parsing `-G`, the mux client's errors and a
Tailscale banner its own way. The person's `~/.ssh/config`, keys, agent and
known hosts are read as before; only the program is DevHub's.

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
  `build_openssh.py`'s `verify`). One that appears anyway is said as an
  error, once per `file line N: option` in a run, on a notice; ssh prints it
  before every command's own stderr, and DevHub leaves it there.

**Masters an earlier ssh left.** A master outlives the app
(`ControlPersist`), so after the switch the control directory can hold
masters Apple's ssh made, and after an update ones an earlier pin made.
Before a run's first master, each control directory is swept once
(`controlDirectorySwept`): unless its stamp `<dir>/.openssh` names this
build (`OpenSSH_<version> tools-<toolsVersion>`), every socket in it is sent `ssh -F none -o ControlPath=<socket> -O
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
'exit 0'` that leaves the master behind, under the budget the first command
used to have (20 s). So however many Workspaces on the host ask at once — at
startup, every restored one — there is one connection being opened, not one
per command.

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
Tailscale (or headscale) in words, or Tailscale by a `*.tailscale.com` link,
and plainly asking for a check; or carrying Tailscale's own sign-in link
(`login.tailscale.com`, or `/a/…` on `tailscale.com`) and asking anything. A
headscale server counts by its name in the words only — a host name is
anyone's to pick — and a link with a user name or password in it
(`https://login.tailscale.com@evil.example/…`) is no link at all. A banner that comes close (`#`, Tailscale, a link) and is not
read as one is logged, so a wording this did not foresee is a line to find
rather than a silent 20 s time-out. A real banner captured from a tailnet
should replace the quoted wording in the fixture.

Before, the first command's 20 s deadline killed it, and OpenSSH would have
anyway: it bounds every read during authentication by `ServerAliveInterval` ×
`ServerAliveCountMax`, 45 s with DevHub's options. Each command opened its own
connection, so each got its own check and its own URL, and the person saw
`DevHub is not getting an answer from ssh:<host>.`

Now (`runtime/tailscaleCheck.ts` reads the banner):

- The opening ssh that sees a check ends, and a **hold** connection takes its
  place: no master, `ServerAliveInterval=0` (no read timeout), DevHub's
  backstop at 40 minutes — above Tailscale's own 30 (it then says
  `tailscale: failed to fetch next SSH action` and disconnects). A master's
  keepalive options are fixed for its life, so the master cannot be the one
  that waits without losing its liveness check.
- While it waits, the machine's reading says so (`tailscaleSignIn`, in
  `devhub --metrics` too, with the link cut to its host) and a notice names
  the host, shows Tailscale's words and URL, and offers **Open
  login.tailscale.com** — the button names the page's host (a long one cut
  to its last 40 characters, the end being what tells hosts apart), and the
  notice names it whole when it is not `tailscale.com` (a self-hosted control
  server, or one only calling itself Tailscale's) — and **Cancel**. The URL is read in main, from the runtime
  (`SshRuntime#tailscaleSignIn`), and only an `https:` one is opened. It is not put
  away by the notice clock. Commands waiting on the host do not spend their
  own deadlines meanwhile; their callers can still let them go.
- Put away, the notice stays away from a repeat — but opening or choosing
  a Workspace on that host while the sign-in stands (waiting, or not
  finished) puts it back on screen (`TailscaleSignInNotices#again`), by any
  route the selection moves. One still on screen is left as it is. Opening
  the sign-in page does not put it away.
- Nothing the person opens waits on it in silence
  (`untilSignInStands`, the one rule). An Agent opened on the host — from
  the command line, the Sidebar, the graph — is in the model at once and its
  pane is on screen with a **Sign-in required** sheet
  (`machine_sign_in`): the link whole, **Open Sign-In Page** (main opens the
  runtime's own copy in the Workspace's browser) and **Retry**, which signs
  in again where the last sign-in did not finish, starts the Agent again
  where its start failed, and asks the host again; while the sign-in still
  waits the same sheet stays, with the current link. The start goes on
  underneath and runs once when the sign-in goes through. A round of a held
  host asks it nothing: each of its Agents' panes says the sign-in. A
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
- **Sign In Again** takes the latch down and opens the host. A sign-in that
  does not finish latches again. An opening let go of (DevHub quitting) is
  said to nobody. A host it cannot reach — refused or timed out — is not
  latched: the press puts up the machine's own "not answering", in the slot
  its Agents' rounds use (so the two are never side by side), and the host's
  next connection takes it down; the next command opens the host again.
  Anything else (ssh refusing the key, a changed host key) goes back onto the
  notice.
- A connection that ends after Tailscale said the check was passed (its
  `# Authentication checked …` line, for a check whose link is on
  `tailscale.com`) ended after the sign-in finished: it is **not** latched,
  and is said as the connection it was. From that line on the connection
  has the ordinary connect budget again (20 s), however long the wait was,
  and a check and its accept heard in one piece of output are a check
  already passed.
- A connection lost under the wait — a broken pipe, a reset, a time-out on
  the hold, a network unreachable — says nothing about the sign-in. It is **not**
  latched: it is a host DevHub could not reach, and the next command opens
  the host again (and is asked again, if Tailscale still wants a check).
  `heldConnectionEnd` (`runtime/tailscaleCheck.ts`) is the one rule for both,
  at both stages below.
- The Mac waking (`resumed()`) with an opening in flight lets it go and starts
  a new one: a hold has no keepalive, so across a sleep it would otherwise sit
  on a dead connection for the backstop's forty minutes. Nothing is latched;
  the commands waiting on the old opening wait on the new one, which asks
  afresh.
- Banner words that read as a check but carry no URL are still a check: the
  notice shows the raw words, links in them cut.
- A check sent again on the waiting connection moves the notice's link only
  when it carries Tailscale's own sign-in link (`/a/…` on `tailscale.com`) or,
  for a self-hosted server, one to the same server as before (`newCheck`); a
  rule's reject that carries some other link is the reason the connection
  ended, not a new place to sign in. A banner read while it is still arriving
  is taken again when the line it was cut in grows, so a link split mid-host
  or mid-port is not kept cut. Why a connection ended is read from the end of
  what ssh said (`TailscaleBanners` keeps the last 16 Ki characters, from a
  whole line; ssh's own copy is its first 8 KiB); when the check itself has
  scrolled out of that, the reason is the last `#` block and the last line.
- A link never goes into a log line, a failure or a reading: it is cut to its
  host (`withoutLinks`), written with its scheme or without it
  (`login.tailscale.com/a/…`); the sentence's own full stop or bracket after
  it stays. The link is a one-time credential. Only the notice, and the
  button that opens it, have it whole; a link-less check's words in the
  notice keep a bare Tailscale link whole (it is what to sign in at) and cut
  the rest.

A rule that checks every connection (no check period) asks again when the
master opens after the hold. That connection keeps OpenSSH's 45 s read
timeout; it puts the same notice up with its own link, and the same **Cancel**
ends it — one cancellation covers the whole opening, and the notice says to
approve within those 45 s. What ends it is judged by the same rule as the
hold, with one difference: ssh's read time-out there (`Connection to … timed
out`) is most likely the second check left unapproved for those 45 s — ssh
cannot tell it from a network gone quiet — and it is latched, saying so, so
that the person is asked once rather than sent a new link every round.

The notice follows the latest banner on the connection: a link sent again
replaces the spent one, and Tailscale's accept (`# Authentication checked
with Tailscale SSH.`, a banner of its own after the person signs in) takes the
notice down then, not when the connection after it is through. Headscale's
same words come inside its check, before anyone approves, and are never taken
for an accept: a headscale notice goes when the hold is let through
(`TailscaleBanners`, `runtime/tailscaleCheck.ts`).

## Two facts about running one by hand

**A profile's shared-data directory is the profile's.** VS Code derives
`~/.devhub-shared` from `product.json`'s `sharedDataFolderName`, which is one
string for the whole build — so every profile wrote its `sharedStorage` into
one directory until `resolveArgs` began passing `--shared-data-dir`. A
non-default profile gets `~/.devhub-shared-<profile>`; the default one has not
moved.

**Keep `--user-data-dir` short.** VS Code's IPC socket is a unix socket under
the user-data directory, and a unix socket path has a hard limit of around 104
bytes on macOS. A user-data directory much past 100 characters — a scratch run
under a long temporary path, say — fails at startup with `listen EINVAL` and
nothing that names the length. Point isolated runs at something like `~/.dhX`.

## Clipboard

The whole of it — `devhub clipboard`, the `pbcopy`/`xclip`
on a host's panes, tmux buffers, OSC 52, and reading the Mac's clipboard from
a host — is `docs/clipboard.md`. This section is copy mode's part.

Copying in tmux's copy-mode — on the host as much as on the Mac — reaches the
Mac's clipboard through **OSC 52**, `ESC ] 52 ; c ; <base64> BEL`. It is the
only route there is over SSH: the host has no `pbcopy`, and DevHub's pane is
reading a byte stream, not a shared selection. DevHub's terminal answers the
sequence the way VS Code's integrated terminal and Ghostty do — it puts the
text on the clipboard. It answers a _query_ (`ESC ] 52 ; c ; ? BEL`) with
nothing at all: that one asks the terminal to send the clipboard's contents
back down the stream, to a program that over SSH is running on somebody else's
machine.

Two things have to be true on the tmux side, and both already are:

- `set-clipboard` must be `on`. It is a server option, and tmux's own default
  is `external`, which only forwards a sequence a program inside a pane wrote —
  copy-mode's own copy is not forwarded. So this line is needed:

  ```tmux
  set -s set-clipboard on
  ```

- the terminfo entry for the _outer_ terminal's `TERM` must carry the extended
  capability `Ms`, or tmux will not emit OSC 52 whatever `set-clipboard` says.
  DevHub attaches with `TERM=xterm-256color` (`main/terminal/pty.ts`, and the
  `export TERM` in the ssh launcher). macOS's own `xterm-256color` has
  `Ms=\E]52;%p1%s;%p2%s\007`, and so does the copy in the tmux tarball: the
  entries are taken out of ncurses 6.6 with `infocmp -x` and compiled with
  `tic -x`, and both flags are what keeps a user-defined capability like `Ms`
  from being dropped on the way (`scripts/build_tmux.py`). Checked in ncurses
  6.6, `Ms` is present on `xterm`, `xterm-256color`, `tmux` and
  `tmux-256color`, and absent from `screen` and `screen-256color`. Only the
  outer `TERM` — the one the tmux _client_ was started with — decides this, so
  that absence matters only to a tmux nested inside another one, whose outer
  terminal is a tmux pane; give such a pane `set -g default-terminal
"tmux-256color"` and the inner one can copy too.

What a copy-mode binding should then be depends on the host. `pbcopy` exists
only on a Mac, so a binding that pipes to it copies nothing on a Linux host and
says nothing about it. Piping to tmux itself works everywhere, because tmux
≥ 3.2 writes a buffer loaded with `-w` out to the clipboard as OSC 52:

```tmux
bind -T copy-mode-vi y send -X copy-pipe-and-cancel "tmux load-buffer -w -"
```

These lines belong in the `tmux.conf` DevHub's own tmux server reads — the one
in DevHub's config directory, beside `settings.toml`, not `~/.tmux.conf`,
which belongs to the tmux you run yourself. DevHub's server starts with `set -s
set-clipboard on` before that config (`docs/clipboard.md`, OSC 52), so the line
is only needed to say it again; a config that sets `external` or `off` is
obeyed. On a host's pane `pbcopy` and `xclip` are DevHub's too, so a binding
that pipes to either reaches the Mac.

## What DevHub does on a host, from the app's side

Three things the app itself decides, all of them the same on every host and
none of them configurable per machine.

### One tmux config, and DevHub owns where it is

```
~/.config/devhub/tmux.conf          the default profile
~/.config/devhub-dev/tmux.conf      DEVHUB_PROFILE=dev
```

Beside `settings.toml`, profile-aware with it, and the only user config DevHub
sources. `~/.tmux.conf` and `~/.config/tmux/tmux.conf` are **not** read. They
are the config of the tmux a person runs themselves, and DevHub's server is not
that tmux: it has DevHub's own session names, DevHub's own markers and a status
line DevHub decided about. Sourcing a config written for one server into the
other is how a `new-session` in somebody's config ends up creating a session
DevHub then refuses to adopt.

Move yours there, or symlink it:

```sh
ln -s ~/.tmux.conf ~/.config/devhub/tmux.conf
```

There need not be one. A profile with no `tmux.conf` starts tmux with DevHub's
settings alone, which is the ordinary case; the log says so whenever a machine's
tmux is put on that footing, so that a file put in the wrong place is findable.

**The running server runs the current config.** tmux reads `-f` once, while a
server starts, and a tmux server outlives the DevHub that started it — so on a
fresh machine, where the dotfiles put `tmux.conf` in place after the first
launch, the server went on running without it until something killed it. DevHub
therefore records which config a server was given, as a digest in the server
option `@devhub-config-digest`, and compares it on every attach: a config that
appeared, or changed, since the server came up is sourced into it then and
there. Editing the file and opening a terminal is all it takes; nothing has to
be killed.

A config tmux will not parse is a refusal that names the file and the line, not
a log entry. tmux runs **none** of a file it cannot parse, so one bad line is a
config that does nothing at all — the one failure that must not be silent.

For a host, the same file is **copied to the host on every connection** —
`~/.devhub-server/tmux/tmux.conf`, beside the tmux it configures — and sourced
from there. On every connection rather than when it changes, because a rule for
when a copy has gone stale is a rule that is wrong the first time somebody edits
their config and reconnects to find nothing changed. Delete the file here and
the copy over there goes with it.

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

So DevHub reads the login environment once per host and puts it on every command
it runs there. Three attempts, in the order that trusts your own setup first:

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

`runtimes.git` and `runtimes.shell` are resolved with `command -v` under that
environment, so what the Settings window shows for a host is an absolute path on
the host. A name that is not found names the host's own search directories, in
the host's own order.

**And nothing of this Mac's goes with them.** `Runtime.environment()` is what a
command on a machine runs in — the frozen launch environment here, the login
environment above there — and it is asked of the machine rather than handed to
it. The tmux server on a host, the PATH its tmux and shell are looked up under,
and the environment its attaching client runs in all come from that one answer.

That is a rule and not a filter, because the filter was the bug. The adapter
used to be given `launchEnvironment(process.env)` — this Mac's — and `ssh.ts`
merges what it is given _over_ the login environment, so a host's tmux server
came up with a Mac `PATH` naming directories that are not there, a Mac `TMPDIR`
naming a `/var/folders/…` no host has ever had (so `os.tmpdir()` in a pane
answered with it and `devhub -` and `devhub --wait` both failed with ENOENT),
and `__CFBundleIdentifier` telling programs on a NAS they were inside a macOS
application bundle. A list of variables to strip would be a record of what has
broken so far; the caller simply has no environment to offer now.

### Everything DevHub composes for a host is POSIX `sh`

There is no bash on a Synology, and no guarantee of one anywhere. Every script
`main/runtime/ssh.ts` composes is `sh`: `case`, `[ ]`, `printf`, `command -v`,
`set -C` for an exclusive create, `cd -P && pwd -P` for a realpath. The tmux
unpack is the same rule — a staging directory and a `mv`, not
`tar --strip-components`, which GNU tar and bsdtar have and POSIX does not
require.

## What a machine gets, and what stays here

What a host is given, what it is not, and what it must be told about
itself. Each of these was a live failure before it was a rule.

### Whether it got there is in `devhub --metrics`

    "terminalLauncher": [
      { "machine": "ssh:build.example.com", "installed": false,
        "reason": "…" }
    ]

One entry per machine that has been asked; absent means nothing has asked for
that machine yet, which is a different answer from failed. With
`installed: true` a `reason` is the `devhub` command being there but unable to
reach DevHub's control socket.

### A Workspace's root is canonical on its own machine

`resolve_workspace_path` carries the whole requested location and is answered
on the machine it names: `~` is that machine's home, `realpath` is its
`realpath`, and the folder is stat'ed there. An ssh place used to skip
resolution altogether and become a Workspace with the path as typed. On a NAS
whose `$HOME` is `/home/<user>` and canonically `/volume1/home/<user>`, that
root is not the folder's own name over there, and DevHub's rule that a root
which canonicalises elsewhere is a different directory refused **every** tmux
session it tried to create on the host — every Agent and every workspace
terminal — as a conflict, on a host where nothing was in conflict.

### Scratch stays here

Scratch is today's daily folder on this Mac (see the README's Scratch section).
A host's tmux gets workspace sessions and Agent sessions and nothing else. The
bootstrap config still has to create some session — a tmux server with none
exits — so on a machine that is not this one that anchor (named `scratch`, for
historical reasons) is retired as soon as the session replacing it exists, and
only when its whole marker tuple proves it is DevHub's own.
