# Containers: a toolchain layer on a Workspace's machine

Status: **the seam (CW1), the container toolchain (CW2), attaching (CW3),
the container terminal (CW4), `Reopen in Container` (CW7) and container
files in the Editor (CW6) are built**.
`ToolchainRuntime`, `PathMap`, `toolchainFor`, the attachment in the state
file, `FileRef` and `ContainerToolchain` are in (below, each marked "as
built"). The tasks are "Container Workspaces"
(CW1–CW8) in Phase 2 of [`editor-tasks.md`](editor-tasks.md), early in it,
because the language servers and the `toolchain` parts of
[`editor-extensions.md`](editor-extensions.md) run in a Workspace's
container when it has one.

**A Workspace is a machine, with an optional container attached.** This
is the model:

- **The machine** is this Mac or an SSH host, as today
  (`WorkspaceLocation`: `local` or `ssh`, and a folder). It is where the
  files really are. It keeps everything that works on files and on the
  person's environment:
  - the Editor's reads, writes and watching, and hot exit;
  - the file tree and `rg` search;
  - git;
  - the Workspace terminal (DevHub's tmux);
  - the Agents;
  - the `machine` parts.
- **The container**, when one is attached, is the Workspace's
  **toolchain**:
  - language servers and the LSP client;
  - `:!` and filters by default, and builds and tests;
  - a container terminal on demand;
  - the `toolchain` parts.

  Without a container, the toolchain is the machine.

This is what VS Code's Dev Containers and "Attach to Running Container"
give, placed so that the container does only what needs it. A container
treated as a full peer of an SSH host was painful in the VS Code era
(below). With a bind mount, the files are on the machine already.

## What came before, and what is kept

The VS Code era had Dev Containers (`git show
e9f5c8d6^:docs/remote-containers.md`). The Workspace was its folder, and
VS Code's editor was attached to a container ("a container is not a
`Runtime`"). Terminals, Agents and git stayed on the folder's machine.
State version 12 took the container out of `location`, since "a folder
and the same folder opened in its container are one Workspace". This
design keeps that model and gives the attachment a new owner: the
toolchain, which is not only the editor.

These lessons are kept from that design:

- **Name a container by what survives a rebuild, never by its id.** A
  rebuild or a Compose recreate gives a new id. A new id means a new
  filesystem: the toolchain host and everything delivered into the
  container are made again.
- **Only an explicit act builds.** Opening a Workspace may `docker start`
  its container, but `devcontainer up` (which may pull and build) runs
  only when the person asks.
- **`shutdownAction` applies only to a container DevHub started**,
  remembered by id across restarts. One found running is left running.
- **A build has a log file**, named when a bring-up fails.
- **A worktree's `.git` must be mounted** for git in the container. Git
  runs on the machine now, so only a toolchain that runs git itself (a
  build script, a server) needs it. The old plan
  (`runtime/worktreeMount.ts` at `e9f5c8d6^`) is reused.
- **Thin containers lack tools.** So nothing DevHub needs is required of
  the container: the toolchain host runs on one delivered Node, and the
  container terminal is a tmux window on the machine running `docker exec
-it` (below). DevHub's rg, tmux and bash can be delivered into the
  container on demand, as onto a host (CW2, as built), but nothing asks for
  them yet: none of them is on `ToolchainRuntime`.

## The attachment

```ts
interface Workspace {
  // model/domain.ts, beside `location`
  readonly location: WorkspaceLocation; // the machine and the folder, unchanged
  readonly container?: ContainerAttachment;
}
interface ContainerAttachment {
  readonly ref: ContainerRef;
  readonly user?: string; // else the definition's remoteUser/containerUser, else the image's User
  readonly startedId?: string; // the id DevHub started, for shutdownAction
}
type ContainerRef =
  | { by: "name"; name: string } // attached by docker's name
  | { by: "compose"; project: string; service: string } // a Compose service's container
  | { by: "devcontainer"; configFile: string }; // with the folder: @devcontainers/cli's labels
```

As built (CW1): these types are in `model/domain.ts`, made only by
`containerAttachment(requested)`, which refuses (`INVALID_CONTAINER`) a name
Docker would not take, a label value that is not one line, a
`configFile` that is not absolute, a `user` that `docker exec -u` would not
take and a `startedId` that is not a Docker id. `Workspace.container` reads
it and `Workspace.setContainer(attachment | undefined)` attaches or detaches
(it answers whether anything changed, as `setManaged` does); the Workspace's
snapshot carries `container` when there is one.

- **The key is unchanged.** `locationKey` stays the folder's, so a folder
  and that folder with its container are one Workspace (version 12's rule
  kept). The attachment is a field of the Workspace record, written with a
  state-file version bump. An older DevHub must say "a newer DevHub's
  file", not "corrupt" (the reason version 8 gave). As built: version 14,
  `workspaces[].container` = `{ ref: { by: "name", name } | { by:
"compose", project, service } | { by: "devcontainer", config_file },
user?, started_id? }`, absent when there is none. A version-13 file loads
  with no container; a record that does not read refuses the file.
- **Finding it** is one `docker ps --all` on the machine, by the ref:
  - `name=^/<name>$`;
  - the labels `com.docker.compose.project` and
    `com.docker.compose.service`;
  - the labels `devcontainer.local_folder` (the Workspace's folder) and
    `devcontainer.config_file`.

  Two matches are refused, naming both (`6bcd892a`'s rule). The id found
  is held for the connection and checked again at every reconnect.

- **`docker` is the person's program on the machine**, resolved like
  `git`, and run in the machine's login environment. So the person's
  Docker context is honoured.

## Path mapping

`PathMap` (`main/runtime/pathMap.ts`, pure) comes from `docker inspect`'s
`Mounts` (bind mounts: `Source` on the machine, `Destination` in the
container). Without a container it is the identity.

- **The Editor's buffers are machine paths.** The toolchain host maps
  each one to the container's path for a server (`didOpen`, a
  `textDocument` position) and maps every path in an answer back.
- **A `toolchain` part names files as the container has them**, and the
  API maps them (`editor-extensions.md`, "The API").
- **The mapping is by the longest prefix, by whole path components.** A
  machine path goes in through the bind mount with the longest `Source`
  holding it; a container path comes out through the mount (of any type)
  with the longest `Destination` holding it, and maps only when that mount
  is a bind. A path maps in only if it maps back out to itself, so a machine
  file under a place in the container that a deeper mount covers (a
  `node_modules` volume, another bind) does not map, nor does a container
  path in a volume or a tmpfs. One machine folder bound at two destinations
  maps out from both and in through the first in `docker inspect`'s order.
  A path that maps nowhere is `undefined`, never guessed at.
- **As built** (`main/runtime/pathMap.ts`, pure): `PathMap { mounts;
toToolchain(path); toMachine(path) }`, `IDENTITY_PATH_MAP`,
  `pathMapFromMounts(mounts)` and `mountsFromInspect(json)` (the parsed
  `docker inspect --format '{{json .Mounts}}'`). It realpaths nothing and
  strips no Docker Desktop prefix: the container toolchain (CW2)
  canonicalises each bind's `Source` through the machine runtime before it
  builds the map, since a Workspace's root is canonical and `Source` is the
  spelling the container was created with (macOS `/tmp` is
  `/private/tmp`), and checks that spelling against a live daemon.
- **A container file.** A path in an answer outside every mount (a
  definition in `/usr/lib/rustlib/…` or `~/.cargo/registry/…` in the
  container) opens as a **container file**:
  - its buffer's `FileRef` is `{ on: "toolchain", path }`, read and
    written through the toolchain runtime (`FileRef` is in `ipc/contract.ts`,
    as built by CW1; the bridge's methods take it with CW6);
  - it is polled at the cadence for changes;
  - it is marked: `[container]` in the tab, a breadcrumb prefix
    `api:` and the status bar, and `:ls`'s flag `c`.
- **Opening one explicitly.** `:e container:/etc/hosts` opens one. Every
  other path is the machine's.
- **No container.** With none attached, `container:` is
  `E: this Workspace has no container`.
- **As built (CW6):**
  - **The bridge takes `FileRef`.** `readEditorFile(file: FileRef, large?,
atMost?)`, `EditorFileWriteWire.file` (was `path`),
    `watchEditorFiles(files: FileRef[])`, `EditorFileChangeWire.file` (was
    `path`); new `getEditorContainer(): Promise<string | null>`
    (`CHANNELS.getEditorContainer`), the attached container's name.
  - **Main** (`main/editorHost/`): `EditorFiles<R>` takes a getter,
    `runtime: () => Promise<R>`, asked at every act of the person's (a read,
    a write, the tree's) and held for the polls and watches after it, which
    never ask again: a toolchain asked for is a reconnect that starts a
    stopped container (and records it in `startedId`), and a poll must not
    start one the person stopped; and `pollMs` (now required: the machine's
    `repositoryPollMs`). `R` is `FilesRuntime` (`exec`, `stat`,
    `readTextFile`, `readdir` of `ToolchainRuntime`); the tree's create,
    rename and delete take `this: EditorFiles<TreeRuntime>` (a machine's
    `makeDirectory`/`removeTree` too), so only the machine side has them.
    Each page has two: the machine's (`fs.watch` locally, else a poll) and
    the container's, always a poll at the machine's cadence, through
    `containerFiles(ports, workspace)`: the Workspace's `toolchain()` at
    each act (a rebuilt container is another toolchain: one read is refused
    with the old id's "No such container", the next reads the new one; a
    stopped one, by CW2's rule, may be refused once and started by the
    next),
    refused with `this Workspace has no container` (`NO_CONTAINER`) when
    nothing is attached, since `toolchainFor` would answer the machine.
    `EditorWorkspace.container?: string` is the attached container's name
    (`containerRefName(ref)`, `runtime/container.ts`: the name, a Compose
    service, or the folder a `devcontainer.json` is for).
  - **The session** (`session/model.ts`): `BufferEntry.on?: "toolchain"`
    (absent: the machine's), `fileRefOf(entry)`, `machinePath(entry)`,
    `CONTAINER_PREFIX`; `bufferName` is `container:/etc/hosts`.
    `bufferForPath`, `addBuffer` and `openPath` take `on`: a machine path
    and the same path in the container are two buffers. The session file is
    version 2 (`on` kept; version 1 read; an older DevHub starts afresh
    rather than open a container path on the machine).
  - **Commands** (`core/ex/commands/files.ts`, the file named
    `container:/…`, absolute, else `E: a container file is named by its
absolute path`): `:e`, `:sp`, `:vs`, `:tabe` open one (`fileArgument`
    answers a `NamedFile`); its own `:w` writes it, `:w {machine file}`
    copies it to the machine; `:[range]w` or `:w >>` to it, `:r`, `:sav`
    and `:w container:…` of another buffer are refused by name. `%` of a
    container buffer is `container:/…` (`:w %`, `:e! %`); for `:!` it is
    no file (it has no machine path to map).
  - **Answers** (`execute.ts` `jumpTo`, `CTRL-W ]`, `showDocument`): a
    location outside every mount opens as a container file; the host
    already names it as the server does (`convert.ts`), and the page now
    syncs it with its `FileRef` (`syncHosts`), so the server sees it;
    `PageHosts` sends a container file to a host with the `toolchain` role
    alone (a machine host would read the path as the machine's).
  - **The marks**: the tab's `[container]` (`TabLineItem.container`, its
    label the path in the container), the window title's breadcrumb and
    the status bar's name `api:/usr/lib/x.rs` (`statusLine(…, container)`,
    the name asked of main at each container file's read), the status
    flag `Container`; `:ls`'s sixth column `c` (only on a container file's
    line, after Vim's five), `:ls c`, and the table's `container`.
  - **Hot exit** keeps the `FileRef`: `EditorHotExitBufferWire.on`, the
    backup header version 3 (`on`; version 2 read, a version-2 header with
    `on` refused), `placeHotExit` placing by side and path.
  - **Kept to the machine**: extensions' `ui.active`, documents, decorations
    and diagnostics, the buffers picker's preview, `--wait`, the file tree
    and the edit applier (LS6's refusal stands): none names a container
    file. `gO` on one says `E: the symbols of a container file are not
listed yet`.
  - **Checked** against the `docker` script (`fakeDocker.fixture.ts`, now
    shared by `container.test.ts` and `editorHost/containerFiles.test.ts`):
    read and write by `docker exec` keeping the mode, E949 and `!`, the poll
    saying a change and a deletion, a rebuilt id, Docker's words with the
    daemon down; and in Electron (`editor-under-electron.mjs`, the
    harness's container a folder): `:tabe container:/etc/hosts` read,
    marked, reloaded and written. **Not checked** (no daemon, no Mac):
    Docker Desktop's `docker exec` latency against the poll cadence (each
    poll is one `exec` per followed file); a distroless or thin image
    without `sha256sum`/`shasum` or `wc` (the look fails, and the buffer
    shows a conflict rather than a false "unchanged"); a root-owned file
    written as the attached user (`E212` with the shell's words is
    expected); a live daemon's stop mid-session (checked on the script: the
    polls are refused, said as a conflict on the buffer, and never run
    `docker start`; the next read or write reconnects).
  - **Left**: `No container` is said as the read's refusal
    (`"container:/etc/hosts" this Workspace has no container`), the buffer
    kept read-only, so `:e!` reads it once one is attached; the page is not
    told of an attach or detach (the name is asked again at the next
    container read); a container rebuilt or stopped under a followed file
    shows a conflict until the next read or write (`:e!`).

## The toolchain runtime

`ToolchainRuntime` (`main/runtime/runtime.ts`) is the part of `Runtime` a
toolchain needs, a `Pick`:

- `id`, `where`, `home`, `environment`;
- `exec`, `spawnStream` (duplex);
- `resolveProgram`, `nodeProgram`;
- `stat`, `readTextFile`, `writeTextFile`, `readdir`, `realpath`;
- `cadence`, `resumed`, `reading`;
- plus `paths: PathMap`.

As built (CW1): `ToolchainRuntime` is `Pick<Runtime, …>` of the members
above but `id` and `reading`, which are its own: `id: ToolchainId`, a
machine's `RuntimeId` or `container:<docker id>@<machine id>`, made by
`containerToolchainId(machine, id)` alone, and `reading(): ToolchainReading`,
`RuntimeReading` with that id. The Docker id is in it, so a rebuild is a new
key and anything cached by toolchain id (the delivered Node, the toolchain
host) is made again. `nodeProgram` is in the `Pick` (XN added it to
`Runtime`); XD's duplex `from` comes with `spawnStream`. `Runtime` has
`paths` too, always `IDENTITY_PATH_MAP`, so a machine's runtime is a
`ToolchainRuntime` as it stands. `toolchainFor({ location, container? }):
Promise<ToolchainRuntime>` (`registry.ts`) answers the machine's runtime
itself (`runtimeFor`) when nothing is attached; with a container it is
CW2's (a container is never answered with its machine). It is a promise because which container a ref names is a `docker
ps` away. As built (CW2): with a container it answers that container's
`ContainerToolchain`, below.

The machine's `Runtime` is a `ToolchainRuntime` with the identity map. A
container's is `ContainerToolchain` (`main/runtime/container.ts`),
composed on the machine's runtime. It has no `spawnPty`, tmux,
`terminalLauncher`, `claudeShell` or `watchGitDirectory`, because nothing
asks a toolchain for them: what is not on the type cannot be called.

| Member                 | A container's answer                                                                                                                                                                                                                                                                                                |
| ---------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `exec`                 | the machine runtime's `exec` of `docker exec -i [-u <user>] <id> /bin/sh -c <script>`, the script composed as `RemoteShellRuntime` composes one (`cd`, then the argv; a missing program is the same `unavailable`)                                                                                                  |
| `spawnStream`          | the machine runtime's `commandLaunch` of the same, so the duplex stream rides `ssh` and then `docker exec` for a container on a host                                                                                                                                                                                |
| `environment` / `home` | the user's login environment in the container (`sh -lc 'env -0'`), plus a dev container's `remoteEnv`                                                                                                                                                                                                               |
| `resolveProgram`       | `command -v` in that environment                                                                                                                                                                                                                                                                                    |
| `nodeProgram`          | the delivered Node, written into the container's `~/.devhub-server/node/` with `docker exec -i … tar -x` (the build the image's C library runs, `runtime/nodeBuild.ts`: glibc 2.17+ on x64, glibc 2.28+ on arm64, musl 1.2.3+ with `LD_LIBRARY_PATH` in its `environment`; `bundled-binaries.md`, "Node on a host") |
| files                  | over `exec` (`cat`, `cat > "$1"` keeping the mode, `stat`), for container files alone                                                                                                                                                                                                                               |
| `cadence`              | the machine's                                                                                                                                                                                                                                                                                                       |

Notes on the runtime:

- **The user** is the attachment's `user`, else a dev container's
  `remoteUser` (else `containerUser`, from `devcontainer
read-configuration`), else the image's `Config.User` (empty is root).
- **One id, one filesystem.** A `ContainerToolchain` is bound to the id
  it found. A reconnect that finds another refuses everything on the old
  one, and the registry makes a new one: Node delivered again, a new
  toolchain host, the documents opened again.
- **Less trusted than the Mac.** A container runs images and build
  scripts from elsewhere, so a `toolchain` part in one, on this Mac's
  Docker too, is a remote part for the broker: host-sensitive
  capabilities need a per-host grant (`<host>/toolchain`), as for an SSH
  host (`editor-extensions.md`, "Capabilities").
- **Stopped, gone, no daemon.**
  - **Stopped.** Opening the Workspace or a reconnect runs `docker start`.
  - **Gone.** The Workspace says so, with the ways on: Create from
    `devcontainer.json`, Choose Another Container, Detach. The machine's
    half keeps working: files, terminal, git, search.
  - **No daemon.** Docker's sentence is said, naming the machine.
  - **Stopped mid-session.** The servers show as disconnected and the
    container terminal ends. Nothing on the machine is touched.

As built (CW2), `main/runtime/container.ts`:

- `ContainerToolchain` is a `RemoteShellRuntime` (its `id` and `reading`
  widened to `ToolchainId`/`ToolchainReading`; `SshRuntime` keeps the
  narrower ones), composed on a `ContainerMachine`: the machine runtime's
  `id`, `where`, `cadence`, `environment`, `exec`, `resolveProgram`,
  `realpath`, `reading` and `commandLaunch`. `LocalRuntime` gained
  `commandLaunch(argv)` (the argv in this machine's environment), which
  `RemoteShellRuntime` already had. `run` is the machine's `exec` of
  `docker exec -i [-u <user>] <id> /bin/sh -c <script>`, always given the
  machine's environment; `streamLaunch` is the machine's `commandLaunch` of
  the same, so the base class's `spawnStream` carries `streamEnds(request)`
  (XD's duplex and links) through it. The script, the login environment
  (`$SHELL -lc 'env -0'` in the container), the files and every tool
  delivery are the base class's: `nodeProgram`, and `rgProgram`,
  `tmuxProgram` and `claudeShell` on the class though not on
  `ToolchainRuntime`, install under the container's
  `~/.devhub-server/<tool>/<version>` with `tar` on `docker exec -i`'s
  stdin.
- `ContainerToolchains` (one in `registry.ts`) holds one per machine,
  folder, ref and user. It resolves `docker` on the machine as `git` is
  (`resolveProgram`, the machine's `PATH`), finds the container
  (`locateContainer`: `docker ps --all --no-trunc` with the ref's filters,
  then `docker inspect --type container`; none is "gone", two are refused
  naming both), runs `docker start` when it is stopped
  (`ContainerToolchain.started` says so, and `ContainerToolchains.onStarted`
  tells the app, which writes the id into the attachment's `startedId` for
  CW7's `shutdownAction`), refuses a paused one, and makes the `PathMap` from
  the bind mounts with each `Source` through the machine's `realpath`
  (a `Source` no longer on the machine keeps Docker's spelling; one that
  cannot be looked at keeps it too, with a warning in the log).
- **`Source`'s spelling**, checked against Engine 29.9.3 on Linux: the
  spelling the container was created with, `.` and `..` cleaned, symlinks
  not resolved (a `-v` through a symlink is inspected as the symlink).
  Docker Desktop on macOS was not reachable and is unchecked; the realpath
  makes `/tmp` and `/private/tmp` agree either way.
- **The user** is the attachment's, else the `devcontainer.metadata`
  label's `remoteUser`, else its `containerUser`, else no `-u` (Docker's
  default, `Config.User`). A dev container's `remoteEnv` comes from the same
  label (later entries win; `${containerEnv:NAME[:default]}` is substituted
  from the login environment, `null` unsets), not from `devcontainer
read-configuration`: the label is what the container was made with, and
  needs neither the CLI nor the folder's current `devcontainer.json`.
- **Docker's words.** `dockerRefusal` reads Docker's last stderr line on a
  failure that wrote no stdout, since `docker exec` exits 1 for a missing
  container, a stopped one and an absent daemon alike (checked):
  `Error response from daemon: No such container` (gone), `… is not
running` (stopped), `… is paused`, and the client's `failed to connect to
the docker API` (29.x), `Cannot connect to the Docker daemon` (older) or
  `error during connect`. Each is a `PortFailure("unavailable")` naming the
  machine and quoting Docker.
- **One id.** A wake (`resumed()`) or a gone or stopped refusal makes the
  next command ask again. Another id supersedes the toolchain: that command
  throws, and so does every later one on it; `toolchainFor` then makes a new
  one, with a new `ToolchainId`. The same id stopped is refused by a
  command and started by the next `toolchainFor` (opening is a reconnect).
- **Files**: `writeTextFile` keeps an existing file's mode (and owner) and
  gives a new one `mode`, as `writeFile` does on this Mac.
- **Node** is chosen as on any host: `RemoteShellRuntime.nodeProgram` runs
  `HOST_LIBC_PROBE` through `docker exec` and `nodeBuildFor` picks the build
  (glibc 2.17+ on x64, glibc 2.28+ on arm64, musl). The container's own
  glibc-2.28 refusal, from before the glibc-217 and musl builds, is gone.
  Checked live at CW3: `debian:buster-slim` (glibc 2.28) gets the delivered
  Node 24.22.3, and a duplex stream through it echoes and ends at EOF; rg,
  tmux and bash install and answer in the buster container.
- Nothing here has a pty, a `devhub` launcher or a control socket: those
  refuse by name.

## Both shells

- **A new terminal starts in the context of the pane it is opened from**
  (`PaneContext`, `main/pane/ports.ts`; the terminal kind's one creation
  rule, for `:terminal`, the prefix's splits and "the same" alike).
  Context is where a pane's things live: the machine (local or the SSH
  host) or the container, and a folder there. A terminal's is its own (a
  container terminal opens a container terminal, the machine's shell the
  machine's, in its folder); an Editor window's is where its buffer's
  file lives (a container file: the container, at the file's folder); an
  Agent's is where the Agent runs. A pane with no place of its own (a
  browser view, an extension's page, the group chat, the board, the file
  tree) gives the Workspace's default: its folder on its machine, the
  machine's shell. `--cwd` names a folder of the machine's.
- **The container terminal** is `DevHub: Open Container Terminal`
  (`Cmd+Q` palette), the explicit way; `:terminal` from a window on a
  container file opens the same shell, by the rule above. It opens a window in
  the Workspace's own tmux session, on the machine, running `docker exec
-it -u <user> -w <mapped folder> <id> <the user's shell>`. So it needs
  no tmux in the container, and DevHub's keys, scrollback and copy mode
  work in it. It is closed like any window.
- **`:!`, filters, `:r !` and `:w !`** run in the toolchain by default
  (`editor.md` "Shell commands"), in the mapped folder, with `%` mapped.
  The command modifier `:machine {cmd}` runs one on the machine instead
  ([decision](#the-masters-decisions) 1).
- **Agents** stay on the machine (version 12's rule), with their files.
  An Agent, or a pane, that needs the toolchain runs
  `devhub toolchain -- cargo test`: the `devhub` command asks the app,
  which runs it through the Workspace's `ToolchainRuntime` and streams
  the output ([decision](#the-masters-decisions) 2).

As built (CW8): see `devhub-cli.md`, "Streaming: `devhub toolchain`", and
`editor-tasks.md`, CW8. The Agents' skill text (`devhub-terminal`) names
it; a project's `CLAUDE.md` can name it too.

## Attaching and creating

**Attach to a running container** comes first (CW3). `DevHub: Attach
Container…` on a Workspace (its row's menu, the command line):

- lists `docker ps` on the Workspace's machine in the quick pick;
- keeps those containers that bind-mount the Workspace's folder or an
  ancestor of it;
- refers to the one chosen by Compose project and service when it has
  those labels, else by name.

A container that mounts nothing of the folder is listed, disabled, with
the reason (`mounts nothing of ~/src/app`), since its toolchain would see
other files. Attaching to such a container as a container-only Workspace
is not in phase 2 ([decision](#the-masters-decisions) 3). Nothing in the container is
changed. **Detach** removes the attachment.

As built (CW3): the list is the running containers (`docker ps`);
`main/shell/containers.ts` holds the one path that makes an attachment
(`verifiedAttachment`), shared by the quick pick and `attachContainerRef`
(the `workspace.attachContainer` of extensions). Compose labels name the ref
only when the container is the sole one of its service (`ps --all`), since
`locateContainer` refuses two; otherwise its name. Both commands are command
line only (`DevHub: Attach Container…`, `DevHub: Detach Container`) and in the
row menu; detaching is the intent `set_workspace_container` with no container.

As built (CW4): `DevHub: Open Container Terminal` (command line only, offered on
a Workspace that has a container) is `AppController.openContainerTerminal`:
a new tab of the tree whose terminal is asked for in the container
(`NewTerminal.container`); the terminal kind builds the command
(`containerShell`) and marks the PTY (`PtySpec.context`), which is how a
terminal opened from it knows to start there too.
It finds the container through `toolchainFor` (started when stopped, so a
container that is gone is said at once, not by a window that opens and
closes), composes the window with `containerTerminalWindow`
(`main/shell/containers.ts`) and has the machine's tmux open it:
`TmuxTerminalRuntime.openWorkspaceWindow` makes the Workspace's session when
it is not there and runs `new-window -t <session>: -n "container <name>" -c
<root> -- <argv>`, so the window is the session's current one and the right
area's terminal is shown, focused. The argv is `docker exec -it [-u <user>]
-w <folder as the container names it> <id> /bin/sh -c <script> …` with
`docker` as the machine resolved it, so on a host it is the host's docker
and its tmux; the script `exec`s the shell `getent passwd` names for the
user's uid (`/bin/sh` for none, a missing one, `nologin` or `false`). Never a
shell string built from outside. The window ends with its shell, and closes
like any window. The window is given the `DOCKER_*` variables of the
machine's login environment (`dockerEnvironment`, `new-window -e`; values are
never logged), since a tmux window starts from the tmux server's environment;
every other `docker` DevHub runs (`DockerOnMachine.run` and `launch`, so the
toolchain's execs and the listing) already had the whole login environment.
A current context in `~/.docker/config.json` (Colima, Docker Desktop) needs
only `HOME`, checked with the docker CLI: `docker context show` answers it
with `HOME` alone, and `DOCKER_CONTEXT` overrides it. Not done: a container that stops while the terminal is open ends it; a folder or user
name ending in `;` is refused (tmux would read it as its command separator).
A Workspace without a container is `E: DevHub: this Workspace has no
container (DevHub: Attach Container…)`, nothing opened.

**Open a folder's dev container** comes second (CW7). `Reopen in
Container` on a Workspace with a `devcontainer.json`:

- finds the container by the dev container labels, starting it if it is
  stopped;
- runs `devcontainer up --workspace-folder <folder> --config <file>` only
  when there is none, after asking, since it builds;
- uses the person's `@devcontainers/cli` on the machine, resolved like
  `git`. DevHub does not reimplement the spec;
- adds the worktree's `.git` mounts for a linked worktree (the old plan);
- writes the build log to `<userData>/container-logs/<hash>.log`;
- applies `shutdownAction` when the Workspace closes, to a container
  DevHub started.

As built (CW7), `main/runtime/devcontainer.ts`, `worktreeMount.ts` and
`buildLog.ts`:

- `DevHub: Reopen in Container` (command `reopen_in_container`, command
  line only: the row cannot tell whether the folder has a definition) lists the
  folder's definitions on its machine (`devContainerConfigsIn`:
  `.devcontainer/devcontainer.json`, `.devcontainer.json`, then
  `.devcontainer/<name>/devcontainer.json` by name), asks which in the quick
  pick when there are several, and says so when there is none.
- `reopenInContainer` finds the container by the two labels
  (`findContainer`, `locateContainer` with none an answer). Found: started
  when stopped, and its `startedId` is that id when DevHub started it now or
  had started that same container before; one found running is not DevHub's.
  None: the CLI is resolved on the machine first (unavailable says `npm
install -g @devcontainers/cli`), then the quick pick asks (`Build the Dev
Container` / `Cancel`, with the command and the log path), and only a yes
  runs `devcontainer up --workspace-folder <folder> --config <file>
--docker-path <the docker DevHub resolved>` in the machine's login
  environment, under a standing condition (`Building the dev container of
~/src/app…`). One `up` per machine, folder and definition at a time;
  later callers join it. After `up`, the labels must name the id it
  answered, or the build is refused naming the log (the CLI can adopt an
  older container by its folder label alone). The ref is attached through
  `verifiedAttachment` like any other, which keeps `startedId` only when it
  is the container found.
- The build log is `<userData>/container-logs/<sha256 of machine, folder
and definition, 32 hex>.log`, replaced per bring-up: the command, DevHub's
  notes (the worktree plan's), every chunk the CLI wrote, and how it ended.
  A failed or unreadable `up` names it.
- A linked worktree: `worktreeMount.ts` restored from `e9f5c8d6^`. The
  facts come from the machine's git (`rev-parse --path-format=absolute`), the
  definition from `readTextFile`, the layout from `devcontainer
read-configuration` only when the main checkout's place cannot be worked
  out; the `.git` file is written with `writeTextFile` only when absent and
  the override every time (`writeWorktreeFiles`). Nothing that cannot be
  told or written fails the build: the mounts are dropped and the log says
  why. A container DevHub finds is not checked for the mounts (the old
  `hasMount` and `missingMountAdvice` are gone).
- `shutdownAction` is read from the `devcontainer.metadata` label
  (`DevContainerMetadata.shutdownAction`, later entries winning;
  `shutdownActionOf`): unstated is `stopCompose` with a Compose project label,
  else `stopContainer`; a container with no metadata is `none`; another
  value is refused. At the end of a Workspace's close (after its steps,
  before the completion, which may release an SSH host's connection), the
  attachment it had is stopped (`docker stop <id>`, or `docker compose
--project-name <project> stop`) only if its `startedId` is the container
  the ref finds, it runs, and no other open Workspace's attachment on that
  machine finds it; a failure is said as `container_unavailable` and does
  not fail the close.
- `refFor` (CW3's pick) now names this folder's dev container
  (`devcontainer.local_folder` is the folder) by its definition when it is
  the only one with those labels, ahead of Compose; the pick says `dev
container`. A gone dev container's sentence names `Reopen in Container`.
- Checked in `@devcontainers/cli` 0.91.0's bundle (no CLI and no Docker
  daemon on the machine this was built on, so nothing ran against a live
  daemon; the tests use scripts for both): the metadata label carries
  `shutdownAction` and the merge takes the last entry that states one; the
  `devcontainer.config_file` label is the `--config` file even with
  `--override-config`; `up` and `read-configuration` both take
  `--docker-path` and `--override-config`; `up` takes `--mount`; a definition
  must be named `devcontainer.json` or `.devcontainer.json`.

The lifecycle commands and features are the CLI's. **Port forwarding** of
an application's ports is not in phase 2 ([decision](#the-masters-decisions)
4).

## The docker extension

DevHub's path into a container is its own command above, and does not
depend on any extension. The docker extension's `machine` part lists the
machine's Docker (`editor-extensions.md`, "Docker Containers"). Its row
action **Use as This Workspace's Container** (`W`) calls
`workspace.attachContainer(ref)`, the same command with the row filled in
(the `workspaces.attach` capability: granted at approval to the
extension's `ui` part, which calls it; a remote part calling it needs a
per-host grant, `editor-extensions.md` "Capabilities"). Rows of the attached container are marked
in the list.

## The master's decisions

The design's open questions, as the master answered them (each the
recommendation it carried):

1. **Running a shell command on the machine** is a command modifier,
   `:machine {cmd}` (`:machine !ls`, `:machine r !git log -1`), as Vim's
   `:vertical` and `:silent` modify a command. It is explicit per line,
   works in mappings and macros, and `:machine` alone could later take
   other commands. An option, `'shelltarget'`, was the alternative, modal
   and easy to forget.
2. **Agents stay on the machine** with the files, and reach the toolchain
   through `devhub toolchain -- <cmd>`, which a project's `CLAUDE.md` can
   name. Running Agents inside the container would bring back the
   thin-container problem.
3. **A container that mounts nothing of the folder** is not attachable in
   phase 2. Container files (`:e container:/…`) cover a look inside. A
   container-only Workspace would make the container the machine again,
   with the thin-container problem.
4. **Port forwarding** is not in phase 2. When it comes, explicit forwards
   only, through `docker exec` and the machine's runtime
   (`forwardLoopbackPort`'s composition), listed in the Workspace's facts,
   as VS Code's Ports view does.
