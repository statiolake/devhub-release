# Containers: a toolchain layer on a Workspace's machine

Status: **the seam is built (CW1); the container toolchain is not yet**.
`ToolchainRuntime`, `PathMap`, `toolchainFor`, the attachment in the state
file and `FileRef` are in (below, each marked "as built"). The tasks are "Container Workspaces"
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
- **Thin containers lack tools.** So nothing of DevHub's own runs there
  but one delivered Node, for the toolchain host. There is no tmux, bash
  or rg in the container. The container terminal is a tmux window on the
  machine running `docker exec -it` (below).

## The attachment

```ts
interface Workspace {            // model/domain.ts, beside `location`
  readonly location: WorkspaceLocation;          // the machine and the folder, unchanged
  readonly container?: ContainerAttachment;
}
interface ContainerAttachment {
  readonly ref: ContainerRef;
  readonly user?: string;        // else the definition's remoteUser/containerUser, else the image's User
  readonly startedId?: string;   // the id DevHub started, for shutdownAction
}
type ContainerRef =
  | { by: "name"; name: string }                                   // attached by docker's name
  | { by: "compose"; project: string; service: string }            // a Compose service's container
  | { by: "devcontainer"; configFile: string };                    // with the folder: @devcontainers/cli's labels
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
host) is made again. `nodeProgram` joins the `Pick` with XN, which adds it
to `Runtime`; XD's duplex `from` comes with `spawnStream`. `Runtime` has
`paths` too, always `IDENTITY_PATH_MAP`, so a machine's runtime is a
`ToolchainRuntime` as it stands. `toolchainFor({ location, container? }):
Promise<ToolchainRuntime>` (`registry.ts`) answers the machine's runtime
itself (`runtimeFor`) when nothing is attached; with a container it is
CW2's, and until CW2 it rejects: a container is never answered with its
machine. It is a promise because which container a ref names is a `docker
ps` away.

The machine's `Runtime` is a `ToolchainRuntime` with the identity map. A
container's is `ContainerToolchain` (`main/runtime/container.ts`),
composed on the machine's runtime. It has no `spawnPty`, tmux,
`terminalLauncher`, `claudeShell` or `watchGitDirectory`, because nothing
asks a toolchain for them: what is not on the type cannot be called.

| Member | A container's answer |
| --- | --- |
| `exec` | the machine runtime's `exec` of `docker exec -i [-u <user>] <id> /bin/sh -c <script>`, the script composed as `RemoteShellRuntime` composes one (`cd`, then the argv; a missing program is the same `unavailable`) |
| `spawnStream` | the machine runtime's `commandLaunch` of the same, so the duplex stream rides `ssh` and then `docker exec` for a container on a host |
| `environment` / `home` | the user's login environment in the container (`sh -lc 'env -0'`), plus a dev container's `remoteEnv` |
| `resolveProgram` | `command -v` in that environment |
| `nodeProgram` | the delivered Node, written into the container's `~/.devhub-server/node/` with `docker exec -i … tar -x` (glibc or musl by what the image has: XN) |
| files | over `exec` (`cat`, `cat > "$1"` keeping the mode, `stat`), for container files alone |
| `cadence` | the machine's |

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

## Both shells

- **The Workspace terminal** stays the machine's, as today.
- **The container terminal** is `DevHub: Open Container Terminal`
  (`Cmd+Q` palette, and `:terminal` in the Editor). It opens a window in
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

## Attaching and creating

**Attach to a running container** comes first (CW3). `DevHub: Attach
Container…` on a Workspace (its row's menu, the palette):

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
