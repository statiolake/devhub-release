# Containers: a toolchain layer on a Workspace's machine

**A Workspace is a machine, with an optional container attached.**

- **The machine** is this Mac or an SSH host (`WorkspaceLocation`: `local` or
  `ssh`, and a folder). It is where the files really are. It keeps everything
  that works on files and on the person's environment: the Editor's reads,
  writes and watching, the file tree and search, git, the terminals, the Agents
  and the `machine` parts of extensions.
- **The container**, when one is attached, is the Workspace's **toolchain**:
  language servers and the LSP client, `:!` and filters, builds and tests, a
  container terminal on demand, and the `toolchain` parts of extensions
  ([`extensions.md`](extensions.md)).

Without a container, the toolchain is the machine. Why the container is not a
machine of its own is
[decisions/containers.md](decisions/containers.md), record 1.

Five rules hold everywhere:

- **A container is named by what survives a rebuild, never by its id.** A
  rebuild or a Compose recreate gives a new id, and a new id is a new filesystem.
- **Only an explicit act builds.** Opening a Workspace may `docker start` its
  container; `devcontainer up`, which may pull and build, runs only when the
  person asks.
- **DevHub stops only a container it started**, remembered by id across
  restarts. One found running is left running.
- **Nothing DevHub needs is required of the image.** What it needs it delivers.
- **Docker's words are said**, naming the machine: a container that is gone,
  stopped or paused and a daemon that is not there all exit 1, and are told apart
  by what Docker wrote (`dockerRefusal`).

## The attachment

```ts
interface ContainerAttachment {
  readonly ref: ContainerRef;
  readonly user?: string; // else the dev container's, else the image's
  readonly startedId?: string; // the id DevHub started, for shutdownAction
}
type ContainerRef =
  | { by: "name"; name: string } // docker's name
  | { by: "compose"; project: string; service: string } // a Compose service's container
  | { by: "devcontainer"; configFile: string }; // with the folder: the dev container labels
```

It is a field of the Workspace (`Workspace.container`, `model/workspace.ts`), made
only by `containerAttachment`, which refuses a name, a label, a user or an id
Docker would not take, and kept in the state file as
`workspaces[].container`. The Workspace's key stays its folder's, so a folder and
that folder with its container are one Workspace.

- **Finding it** is one `docker ps --all` on the machine, filtered by the ref: by
  `name=^/<name>$`, by Compose's `com.docker.compose.project` and `.service`
  labels, or by `devcontainer.local_folder` (the Workspace's folder) and
  `devcontainer.config_file`. None is "gone"; two are refused, naming both. The
  id found is held and asked for again after a wake and when a command says it is
  gone or stopped.
- **`docker` is the person's program on the machine**, resolved like `git` and
  run in the machine's login environment, so the person's Docker context is
  honoured.

## Path mapping

`PathMap` (`main/runtime/pathMap.ts`, pure) comes from the container's bind
mounts: `Source` on the machine, `Destination` in the container. Without a
container it is the identity. Each `Source` is made canonical on the machine
first, since a Workspace's root is canonical and Docker keeps the spelling the
container was created with (macOS `/tmp` is `/private/tmp`).

- **The Editor's buffers are machine paths.** The toolchain host maps each one
  to the container's path for a server and maps every path in an answer back. A
  `toolchain` part names files as the container has them, and the API maps them.
- **The mapping is by the longest prefix, by whole path components.** A machine
  path goes in through the bind mount with the longest `Source` holding it; a
  container path comes out through the mount, of any type, with the longest
  `Destination` holding it, and maps only when that mount is a bind. A path maps
  in only if it maps back out to itself, so a machine file under a place that a
  deeper mount covers (a `node_modules` volume) does not map, nor does a container
  path in a volume or a tmpfs. One folder bound at two destinations maps out from
  both and in through the first in `docker inspect`'s order. A path that maps
  nowhere is `undefined`, never guessed at.

A path in an answer outside every mount (a definition in `/usr/lib/rustlib/…` in
the container) opens as a **container file**, and `:e container:/etc/hosts` opens
one explicitly. Every other path is the machine's. With no container attached,
the read is refused, saying the Workspace has none.

- **It is another file.** Its reference is `{ on: "toolchain", path }`
  (`FileRef`, `model/workspaceFile.ts`), so a machine path and the same path in the
  container are two buffers, in the session and in hot exit too. Its name is
  `container:/etc/hosts`.
- **It is read and written through the toolchain**, one `docker exec` each,
  keeping the file's mode, and polled for changes at the machine's cadence. A
  read or a write of the person's asks for the toolchain, which may start a
  stopped container; a poll never does. A container rebuilt or stopped under a
  followed file shows a conflict until the next read or write.
- **It is marked**: `[コンテナ]` in the tab, the container's name before the path
  in the title and the status bar, and `:ls`'s sixth column `c`.
- **What is the machine's stays there.** `:w {machine file}` copies a container
  file out; `:r`, `:sav`, a range written to one, and another buffer written to
  one are refused by name, and so are a server's edits to one. For `:!`, `%` is
  no file in such a buffer. An extension's documents, decorations and
  diagnostics, the file tree, and `--wait` name machine files only.
- **A thin image.** A file opens where there is `wc`. Without `sha256sum` or
  `shasum` its changes cannot be told, which is said as a conflict rather than a
  false "unchanged", and `:w!` writes.

## The toolchain runtime

`ToolchainRuntime` (`main/runtime/runtime.ts`) is the part of `Runtime` a
toolchain needs: `exec`, `spawnStream`, `resolveProgram`, `nodeProgram`, the
files, the environment and the cadence, plus `paths: PathMap`. A machine's
`Runtime` is one as it stands. A container's is `ContainerToolchain`
(`main/runtime/container.ts`), composed on the machine's runtime. It has no PTY,
tmux, `devhub` launcher or git watch on its type, because nothing should ask a
toolchain for them: what is not on the type cannot be called.

`toolchainFor({ location, container? })` (`main/runtime/registry.ts`) answers it.
It finds the container, starts it when it is stopped and refuses a paused one.
There is one toolchain per machine, folder, ref and user.

| Member                 | A container's answer                                                                                                                                                                                     |
| ---------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `exec`                 | the machine's `exec` of `docker exec -i [-u <user>] <id> /bin/sh -c <script>`, the script composed as for an SSH host                                                                                    |
| `spawnStream`          | the same command's stream, so it rides `ssh` and then `docker exec` for a container on a host                                                                                                            |
| `environment` / `home` | the user's login environment in the container, plus the `remoteEnv` of its `devcontainer.metadata` label                                                                                                 |
| `resolveProgram`       | `command -v` in that environment                                                                                                                                                                         |
| `nodeProgram`          | the delivered Node, unpacked into the container's `~/.devhub-server/node/` over `docker exec -i`, in the build the image's C library runs ([bundled-binaries.md](bundled-binaries.md), "Node on a host") |
| `cadence`              | the machine's                                                                                                                                                                                            |

- **The user** is the attachment's `user`, else the `remoteUser` of the
  `devcontainer.metadata` label, else its `containerUser`, else Docker's default.
  The label is what the container was made with, and needs neither the CLI nor
  the folder's current `devcontainer.json`.
- **One id, one filesystem.** The Docker id is in the toolchain's id. A
  reconnect that finds another id refuses everything on the old toolchain, and
  the registry makes a new one: Node delivered again, a new toolchain host, the
  documents opened again.
- **Less trusted than the Mac.** A container runs images and build scripts from
  elsewhere, so a `toolchain` part in one, on this Mac's Docker too, is a remote
  part for the broker: host-sensitive capabilities need a grant for
  `<host>/toolchain`, or `local/toolchain` (`extensions.md`,
  "Capabilities").
- **Stopped, gone, no daemon.** A stopped container is started when its toolchain
  is asked for. One that is gone is said, with the ways on: Reopen in Container,
  another container, detach. The machine's half keeps working: files, terminals,
  git, search. A container that stops in the middle ends its terminal and
  disconnects its servers, and touches nothing on the machine. After that,
  and after a wake, which container the ref names is asked before anything else
  runs, and until then it reads as not connected. One that runs nothing says
  the same sentence, whether Docker refused a command or was asked about it.

## Both shells

- **A new terminal starts in the context of the pane it is opened from**
  (`PaneContext`, `main/pane/ports.ts`; the terminal kind's one creation
  rule, for `:terminal`, the prefix's splits and "the same" alike).
  Context is where a pane's things live: the machine or the container, and a
  folder there. A terminal's is its own (a container terminal opens a container
  terminal, the machine's shell the machine's, in its folder); an Editor
  window's is where its buffer's file lives; an Agent's is where the Agent runs.
  A pane with no place of its own (a browser tab, an extension's page, the group
  chat, the board, the file tree) gives the Workspace's default: its folder on
  its machine. `--cwd` names a folder of the machine's.
- **The container terminal** is `DevHub: Open Container Terminal`, the explicit
  way, offered on a Workspace that has a container. It is a terminal like any
  other, its PTY on the machine running `docker exec -it [-u <user>] -e
DEVHUB_TERMINAL=<mark> -w <folder as the container names it> <id> /bin/sh -c <script>`, where the script runs the
  shell `getent passwd` names for the user (`/bin/sh` for none, a missing one,
  `nologin` or `false`), not `terminal.shell`, which names one of the machine's. So it needs no tmux in the container. It is given the
  `DOCKER_*` variables of the machine's login environment, since a tmux window
  starts from the tmux server's. It ends with its shell, or with the container.
  The machine sees only `docker` in front of it, so what runs there is asked of
  the container (one `docker exec`, its shell found by the `DEVHUB_TERMINAL` it
  was started with): its idle shell is a prompt as the machine's is, and closes
  as one. A container that does not say within 3 s leaves `docker` standing as
  the program: what is not known is not thrown away.
- **`:!`, filters, `:r !` and `:w !`** run in the toolchain (`editor.md`, "Shell
  commands"), in the mapped folder, with `%` mapped. `:machine {cmd}` runs one on
  the machine instead.
- **Agents** stay on the machine, with their files. An Agent, or a terminal, that
  needs the toolchain runs `devhub toolchain -- cargo test`: DevHub runs it
  through the Workspace's toolchain and streams the output
  ([devhub-cli.md](devhub-cli.md), "Streaming: `devhub toolchain`").

## Attaching and creating

**Attach to a running container**: `DevHub: Attach Container…` (the row's menu,
the command line) lists the machine's running containers in the quick pick. Those
that bind-mount the Workspace's folder or an ancestor of it can be chosen; the
others are listed with the reason (`mounts nothing of ~/src/app`), since their
toolchain would see other files. The ref names this folder's dev container by its
definition, else a Compose service, when it is the only container with those
labels, else the container by name. Nothing in the container is changed.
`DevHub: Detach Container` removes the attachment.

`main/shell/containers.ts` holds the one path that makes an attachment
(`verifiedAttachment`), for the quick pick and an extension's
`workspace.attachContainer(ref)` alike.

**Open a folder's dev container**: `DevHub: Reopen in Container`
(`main/runtime/devcontainer.ts`).

- It lists the folder's definitions on its machine
  (`.devcontainer/devcontainer.json`, `.devcontainer.json`, then
  `.devcontainer/<name>/devcontainer.json`), asks which when there are several,
  and says so when there is none.
- It finds the container by the dev container labels, and starts it when it is
  stopped. When there is none it asks, showing the command and where the log is,
  and only a yes runs `devcontainer up`, with the person's `@devcontainers/cli`
  on the machine. DevHub does not implement the spec; its lifecycle commands and
  features are the CLI's.
- A container is built only in a folder the person trusts, whatever its
  definition says; the trust sheet asks when they do not yet. That question,
  the one whether to build, and the refusal all say what the definition runs
  and reaches on the machine outside the container (`reachOf`): commands,
  mounts, privileges, arguments handed to Docker, ports, environment
  variables. What it leaves to files DevHub does not read (Compose files,
  features, the base image) is named as not read, and a definition DevHub cannot
  read as JSON with comments is said to be so, since the CLI may read it. A
  container already built is started and attached without a question.
- What is built is what the answer was to
  (`main/runtime/devcontainerFiles.ts`): the definition, everything in
  `.devcontainer`, and each file those name, and those name in turn
  (Dockerfile, Compose files, scripts), are held to their content. Looked at
  again right before `up`, and when one changed nothing is built and the
  question is asked again. A file too large to read is held to its size, and the
  question names it. Not held: what an image copies in by a whole folder or a
  pattern, what a program finds for itself (`make`'s Makefile), and what changes
  after `up` has begun to read.
- One `up` runs per machine, folder and definition;
  another call joins it.
- After `up` the labels must name the container it answered, or the build is
  refused naming the log: the CLI can adopt an older container by its folder
  label alone.
- **The build log** is a file of its own under `<userData>/container-logs/`,
  replaced at each bring-up: the command, DevHub's notes, everything the CLI
  wrote, and how it ended. A failure names it.
- **A linked worktree's `.git`** is mounted (`main/runtime/worktreeMount.ts`), for
  a toolchain that runs git itself. What cannot be told or written leaves the
  mounts out and is said in the log; it never fails the build.
- **`shutdownAction`** is read from the `devcontainer.metadata` label; unstated is
  `stopCompose` for a Compose container, else `stopContainer`. At the end of a
  Workspace's close the container is stopped only if DevHub started that very one,
  it runs, and no other open Workspace's attachment on that machine finds it. A
  failure is said and does not fail the close.

**An extension's row** can attach too: `workspace.attachContainer(ref)` needs the
`workspaces.attach` capability ([`extensions.md`](extensions.md),
"Capabilities"). DevHub asks the person each time, naming the extension, the
container, its image and what it takes the place of, unless the Workspace has
that container already; a no fails the extension's call. DevHub's own commands
depend on no extension.

## What has not been tried

The tests use scripts in place of `docker` and `devcontainer`. Not seen against a
real Docker Desktop: how a bind's `Source` is spelled there, and what a poll per
followed container file costs.
