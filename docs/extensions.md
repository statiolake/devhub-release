# Extensions

What an extension of DevHub is, where its parts run, and what it may do.
The signatures are `packages/extension-api/devhub.d.ts`'s. Language servers
(the client, their settings, how each feature is drawn) are
[`language-servers.md`](language-servers.md)'s, the plain editor
[`editor.md`](editor.md)'s, and a Workspace's machine and container
[`container-workspaces.md`](container-workspaces.md)'s. Why it is so is in
the decision records
([`decisions/editor-extensions.md`](decisions/editor-extensions.md)).

- **One mechanism.** An extension is a GitHub repository named
  in `settings.toml`. It is made of parts, and each part says by **role**
  where it runs (`ui`, `machine`, `toolchain`). DevHub places each part,
  and every call between parts, or into DevHub, goes through one
  **broker** in DevHub's process on this Mac. The Editor's extension points
  and DevHub's are one API surface of **capabilities**, declared in the
  manifest and granted per extension, and per host for a part that runs
  off this Mac.
- **A standard library**, `@devhub/api` and its `std` modules, shipped
  with DevHub and versioned with the API, for what extensions commonly
  need.
- **Extensions in repositories of their own**: Review, Copilot, Docker
  Containers and Pahcer UI ([Known extensions](#known-extensions)) use
  this API alone; the app carries none of them.
- **No compat shims.** One API version is supported at a time.
- **Every page works from the keyboard**, and looks as VS Code does: DevHub's
  UI font and VS Code's layout.

## The decisions, in one table

| Question                            | Decision                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                          |
| ----------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Where things run                    | By **role**, the same for DevHub's own pieces and for extensions: `ui` (DevHub's processes on this Mac), `machine` (where the Workspace's files are: this Mac or its SSH host), `toolchain` (its container when it has one, else the machine) ([Roles](#roles-where-each-part-runs))                                                                                                                                                                                                                                                                                                                              |
| How a host is started               | One way on every machine: `Runtime.nodeProgram()` (Electron as Node here, a delivered Node on a host or in a container) and a **duplex** `spawnStream`. `kind === "ssh"` stays in `registry.ts` alone ([Hosts](#hosts-and-the-one-rpc))                                                                                                                                                                                                                                                                                                                                                                           |
| Who carries the bytes               | Ports between the page and the hosts, and between the UI host and the other hosts, made by main and bridged by the process host over remote pipes. **Main is on none of it**; the broker is in the UI host, not main.                                                                                                                                                                                                                                                                                                                                                                                             |
| What an extension is                | A GitHub repository whose release asset `devhub-extension.tgz` holds a manifest and one bundled file per part. It is named and pinned to a tag in `[extensions."owner/repo"]`, fetched with the person's `gh` from an **immutable release** whose attestation names the asset, and locked by sha256 ([Packaging](#packaging-versions-updates)); installed and allowed only by a press in Settings ▸ Extensions, never at launch. One repository per extension; a repository may also hold a VS Code front-end over a shared core when the logic really is shared (Pahcer) ([Known extensions](#known-extensions)) |
| Its process                         | A `machine` or `toolchain` part: one Node process per part instance in its place, under Node's permission model with flags from the manifest (a seat belt, not a sandbox). A `ui` part: a Web Worker in a sandboxed renderer on this Mac, with no Node and no network ([Permissions](#permissions-capabilities-the-broker))                                                                                                                                                                                                                                                                                       |
| Calls between parts and into DevHub | Messages only, through the **broker** in the UI host (DevHub's own code on this Mac). Every capability is declared in the manifest, granted per extension, and, for a part on an SSH host or in a container, per host. Each call is logged to the extension's log buffer ([The broker](#the-broker))                                                                                                                                                                                                                                                                                                              |
| What a part may read                | Unlike VS Code, a `machine` or `toolchain` part may read the `ui` side: the active editor, buffer and selection, open files, the theme, the Workspace's facts, and may notify and ask through the quick pick. Reads of UI state are granted by default; host-sensitive capabilities never are for a remote part ([Capabilities](#capabilities))                                                                                                                                                                                                                                                                   |
| Shared code                         | DevHub's **standard library**: `@devhub/api` and its `std` modules, provided by the hosts at run time and versioned with the API. Third-party libraries through npm, bundled and pinned by the extension ([The standard library](#the-standard-library))                                                                                                                                                                                                                                                                                                                                                          |
| WASM                                | Not the extension runtime now. The API stays capability-based and message-passing only, so a WASM part kind can be added later without an API change. WASM modules inside a part, for pure computation, are allowed now ([WASM](#wasm-not-now-but-not-precluded))                                                                                                                                                                                                                                                                                                                                                 |
| Its page                            | Data, not HTML: a tree of DevHub components that DevHub draws and keys, a pane of its own in its Workspace's layout tree. Third-party web content is a sandboxed **web frame** inside the page ([The page](#the-page))                                                                                                                                                                                                                                                                                                                                                                                            |
| What DevHub provides                | Only contribution points that must blend into the UI it manages; what an extension draws in its own area is its own business ([The API](#the-api))                                                                                                                                                                                                                                                                                                                                                                                                                                                                |
| When its UI is shown                | When the person says: a page is opened by its command (`show_page:<owner/repo>`), as a pane right of the focused one, and closed as that pane is, or by a press on its server's word in the status bar, in the card over it, when the server declares `statusPage`; a palette entry wherever the extension runs. A manifest says no `when` and names no file kinds ([What is shown is the person's](#what-is-shown-is-the-persons))                                                                                                                                                                               |
| Secrets                             | Named in settings by a secret reference (`docs/secrets.md`), resolved by main's one resolver, and given to the part that asks over private channels. Never to a page, an argv or a log. Never to a remote part without a per-host grant. The one exception: a third-party server that writes its own credential file (Copilot's) keeps it ([Third-party credentials](#third-party-credentials))                                                                                                                                                                                                                   |

## Roles: where each part runs

Each part of an extension declares the role it needs, like VS Code's
`extensionKind` but per part: one mechanism, whatever the extension is
about and wherever its parts run. DevHub's own pieces are placed by the same three roles:

| Role        | Where                                                                                                                                                                       | One instance per | DevHub's own pieces in it                                                                                   | What an extension part does there                                                                           |
| ----------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------- | ----------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------- |
| `ui`        | this Mac: the **UI host** (a utility process: the broker, and the servers `ui` parts declare) and the **UI part runner** (a sandboxed renderer: the `ui` parts, as Workers) | DevHub           | pages and floats (drawn by the Editor page), the command line, notifications, the broker                    | its page, its sign-in, anything about DevHub as a whole, a server that needs only document text (Copilot's) |
| `machine`   | the Workspace's machine: this Mac or its SSH host, the **machine host**                                                                                                     | Workspace        | Editor files, hot exit, file watching, `rg` search, git, the Workspace terminal (`container-workspaces.md`) | work on the files and the machine's programs (`docker`)                                                     |
| `toolchain` | the Workspace's container when it has one, else its machine, the **toolchain host**                                                                                         | Workspace        | language servers and the LSP client, `:!` and filters, the container terminal                               | work that needs the language tools (`pahcer run`, a build)                                                  |

Notes on the table:

- **Without a container, `toolchain` is `machine`.** The two are one host
  process, so a Workspace with no container runs one host and no part
  knows the difference.
- **A `machine` or `toolchain` part's Node is the place.** It uses
  `node:fs` and `node:child_process` where it runs, under its seat-belt
  flags ([Permissions](#permissions-capabilities-the-broker)).
- **A `ui` part has no Node.** It is a Worker in a sandboxed renderer: no
  `require`, no filesystem, no network. Everything it does on the Mac goes
  through a capability the broker grants. A part runs on the Mac with
  Node only as DevHub's own code: a server a `ui` part declares is started
  by the UI host, not by the part.
- **Parts call each other** by role (`ctx.part("machine").call("list")`),
  whichever processes and machines they are in. Every such call goes
  through the broker ([The broker](#the-broker)).
- **Each part sees the same API.** What it may use is what the manifest
  declares and the person granted ([Capabilities](#capabilities)). The
  Workspace's services (`editor`, `terminal`) reach the Workspace the part
  belongs to. The `ui` part is DevHub-wide, so it reaches one Workspace's
  through `ctx.workspaces`.
- **Unlike VS Code, every role may read the `ui` side.** A `machine` or
  `toolchain` part asks for the active editor, buffer and selection, the
  open files, the theme or the Workspace's facts, and may notify and ask
  through the quick pick, with no `ui` part of its own to relay them. The
  broker answers from the Editor page. In VS Code a workspace extension
  must ship a UI extension for that; here the cost is designed instead
  ([Capabilities](#capabilities)).

## Hosts and the one RPC

```
this Mac                                    the machine (Mac or SSH host)      its container (if any)
┌──────────────────────────────┐           ┌──────────────────────────┐       ┌──────────────────────────┐
│ Editor page (one/Workspace)  │──port────►│ machine host (Node)      │       │ toolchain host (Node)    │
│  core ── LanguageFeatures ───┼───────────┼──────────────────────────┼──────►│  LSP client ── servers   │
│  page buffers, floats        │           │  machine parts           │       │  toolchain parts         │
├──────────────────────────────┤           └────────────▲─────────────┘       └────────────▲─────────────┘
│ UI host (utility process)    │──ports to every Editor page, and to every Workspace's hosts (▲)
│  the broker                  │  (parts' calls: part/*, ext/*, all through the broker)
│  LSP client ── ui servers    │
├──────────────────────────────┤
│ UI part runner (sandboxed)   │──one port per ui part, to the broker
│  ui parts, one Worker each   │
└──────────────────────────────┘
main: makes the ports, starts and supervises the hosts, holds secrets and settings; carries no bytes
```

**One host program** lives in `apps/desktop/src/extensionHost/`, a build
entry of its own (`out/extension-host/host.js`, one bundled file). It
imports neither `electron` nor `main/` (a purity test checks this). It is
started with its role (`--ui`, `--machine`, `--toolchain`, or `--machine
--toolchain` for both). With `--ui` it is the broker and the LSP client of
the servers `ui` parts declare; it runs no extension code itself. The `ui`
parts run in the **UI part runner** instead: a hidden renderer with
`sandbox: true`, no preload but the port bridge, and a CSP with no network
(`connect-src 'none'`), in which each `ui` part is a dedicated Worker
holding one port to the broker. A Worker that throws or hangs is
terminated alone; a runner that dies is restarted, under the restart rule
below.

- **On this Mac** main starts it as a utility process on Electron's Node,
  as the conversation engine is started.
- **On an SSH host or in a container** main runs
  `<node> ~/.devhub-server/extension-host/<digest>/host.js` through that
  place's runtime. It is delivered with the build, keyed by digest, as the
  `devhub` command is (`remote-ssh.md`).

**`Runtime.nodeProgram(): Promise<NodeProgram>`** says which Node a place
has. Here it is `process.execPath` with `ELECTRON_RUN_AS_NODE=1`;
on a host or in a container it is the delivered
`~/.devhub-server/node/<version>/bin/node`. Its shape is `TmuxProgram`'s,
a path and its environment, so main starts every host one way. The
container's toolchain runtime (`container-workspaces.md`, "The toolchain
runtime") has the method too.

Node is a delivered tool (`bundled-binaries.md`'s table). It must
start on the baseline CPU (`check_baseline_cpu.py`) and on
glibc and musl alike: an SSH host or a container image may be either.
`NodeProgram` is `{ kind: "resolved", path, environment }
| { kind: "unavailable", reason }`; the local runtime answers
`process.execPath` with `{ ELECTRON_RUN_AS_NODE: "1" }` (Electron 44's Node
is 24.23.0), a host the delivered Node (`product.json`'s `nodeVersion`) with `{}`, installed as
ripgrep is. The host is given the build its C library runs,
chosen there (`runtime/nodeBuild.ts`): unofficial-builds'
`linux-x64-glibc-217` on every x64 glibc host from 2.17, nodejs.org's
`linux-arm64` from glibc 2.28 on arm64, and unofficial-builds' musl build, with Alpine's C++ runtime in its `lib/`, from
musl 1.2.3 (Alpine 3.16); that one answers `{ LD_LIBRARY_PATH: <its lib> }`
as its `environment`, which the extension host's own children inherit
(`bundled-binaries.md`, "Node on a host", has each machine checked). Where
no build starts (arm64 below glibc 2.28, an older musl or glibc),
`nodeProgram` answers unavailable naming the host and why.

**The duplex stream.** A `StreamRequest`'s `sink: StreamSink` carries bytes
outward only, and its stdin is then a pipe DevHub holds open and never
writes to; `source?: StreamSource` is a port whose messages are written to
the program's stdin. Closing the source closes stdin, which is how a far
program learns that DevHub let go.

- **`source`.** `StreamEnds.source?: StreamSource`, Electron's
  `MessagePortMain` shape (`on("message")` with `{ data }`, `on("close")`,
  `start()`, `close()`). Each message is a `Uint8Array` written to stdin as
  it is; `null` or the port's close closes stdin; anything else is a fault
  that ends the stream. The port is started where the child runs (the
  process host, in main; `terminal/streamRun.ts` anywhere else), so main
  never sees a byte, and what is sent before then waits in the port.
- **`link`.** A third choice beside `sink`/`source`, and the type allows
  one or the other, never both: `StreamEnds.link: ReadonlyMap<number,
LinkPort>`, the ports by the number the far program knows each by. The
  process host frames them onto the program's stdin and stdout
  (`terminal/streamLink.ts`), so a remote host's ends cost main nothing:
  main hands `spawnStream` the host's ends of its mesh ports as one link.
  `stdout` then yields none.
- **The frame** (`src/ipc/frames.ts`, pure, no `node:` imports): a 4-byte
  big-endian length, then UTF-8 JSON, `{"port": n, "message": …}` or
  `{"port": n, "end": true}`, at most 64 MiB. Messages are JSON values
  (JSON-RPC); `undefined` is refused, and bytes are not a message here.
- **How a link ends.** A port closed here sends its `end`; an `end` from
  the program closes the port here; once every port is closed, from
  either side, stdin is closed (the link's "closing the source closes
  stdin"); stdout over closes every port. A frame that breaks the rules,
  or names a port the link does not have, ends the stream, and `ended`
  rejects with `PortFailure("failed")` saying why (`StreamFault`
  `broken`). Stdout that ends inside a frame (`cut-off`) is weighed last:
  a transport's refusal (an `ssh` that dropped) or a stop the caller asked
  for is what `ended` says, and only a program that ended on its own fails
  for it. A frame for a port already closed here is dropped: it crossed
  the `end`.
- **The seam.** `openByteStream(prepare, cancel, ends)` takes the
  request's ends as one `StreamEnds` (a `StreamRequest` is one), so a runtime
  composed on another (`ContainerToolchain` on `commandLaunch`)
  passes them on in one argument. The process host's `stream` message
  numbers its transferred ports (`StreamPorts`). The conversation engine's
  brokered streams refuse `source` and `link`.
- **Checked on Electron 44.** The link reads a port's `close` as its
  `end`, so it relies on a `MessagePortMain`'s messages posted just before
  `close()` arriving before the close event. They do, in order, in each
  case `test/extensionHost/` holds: both ends in main with the far end
  started only after the close; the far end in a utility process that
  starts it 300 ms late (50 messages); and the far end transferred to a
  utility process only after its peer had closed.

**The port mesh.** For each Workspace main makes a `MessageChannelMain`
pair between every two of its participants that talk:

- the Editor page and the UI host;
- the Editor page and the machine host;
- the Editor page and the toolchain host;
- the UI host and each host;
- the UI host and each `ui` part's Worker in the runner.

There is no port between the machine host and the toolchain host, nor
between two Workspaces' hosts. A `machine` part's call to its `toolchain`
part goes through the broker on this Mac, a round trip through the Mac for
a container on an SSH host. That is accepted: parts' calls are control,
and bulk bytes travel as files or `frame.serve`. The direct pair would be
the one path a compromised host could use without meeting the broker.

A local participant takes its end directly. A remote host's ends are held
by the process host, which frames them onto that host's pipes. The frame
is a 4-byte big-endian length, then UTF-8 JSON, with the port's number,
since one stdin and stdout carry every port of that host. The protocol is
JSON-RPC 2.0, typed in `src/ipc/extensionHost.ts`, which the hosts and the
page share:

- `doc/*`: the Editor page's document sync;
- `lsp/*`: features, diagnostics and progress;
- `part/*`: one part to another, addressed by extension and role, always
  through the broker;
- `ext/*`: a part's calls into DevHub, always through the broker;
- `page/*`: page trees and actions;
- `host/*`: lifecycle, logs and status.

**Lifecycle.**

- **Start.** A Workspace's hosts start when it opens and end when it
  closes ("Hosts always up; the heavy things follow activity"). The UI host is the broker, so it
  starts with the first part activated in any role, or the first buffer
  of a language a `ui` part's server takes, and lives until DevHub quits.
  The runner starts with the first `ui` part.
- **A link that drops.** An `ssh` or a `docker exec` that drops gives its
  host EOF on stdin: it ends its children and exits. The page shows its
  servers and pages as disconnected. On a wake, when a machine connects, or on the next
  request, main starts the host again, and the page opens its documents
  in it again.
- **Restarts.** A host, part or server that dies is restarted as
  often as `EXTENSION_RESTARTS` allows (`model/restartBudget.ts`; VS Code's
  rule), then stays down with its last
  stderr in the message. An extension's page whose UI host is down says so
  in its place, with 再試行, which starts that host once more.
- **`:restart`** reloads the page, which ends the Workspace's hosts and
  starts new ones (a page after another one has new hosts).

- **The program.** `src/extensionHost/` (`entry.ts`, `args.ts`,
  `host.ts`, `stdioLink.ts`), bundled by
  `scripts/build-extension-host.mjs` into `out/extension-host/host.js`, as
  **CommonJS with a `package.json` saying `"commonjs"` beside it**, here
  and on every place: the app's own `package.json` says `"module"`, a
  host's home says nothing, and neither then decides how Node reads it.
  It is type-checked by `tsconfig.extensionHost.json` (the ES library and
  Node's types, no DOM); `purity.test.ts` checks its imports (itself,
  `node:`, and the modules of `ipc/` and `model/` it reaches, each pure) and
  the bundle. Its
  arguments are `--ui`, or `--machine`/`--toolchain` with
  `--workspace=<id>`. At start it sends `console.log`/`info`/`debug` to
  stderr (stdout is the frames) and deletes `ELECTRON_RUN_AS_NODE` from its
  own environment, so nothing it starts inherits it.
- **The RPC.** `src/ipc/extensionHost.ts`: `HostPeer` (`main`,
  `page`, `ui`, `host`), JSON-RPC 2.0's messages, `RpcMethods` and
  `RpcNotifications` (the method tables, the `doc/*`,
  `lsp/*`, `part/*`, `ext/*` and `page/*` rows among them), `RpcChannel` (a port of
  any kind; `channelOfPort` for a `MessagePortMain`-shaped one) and
  `RpcPeer` (requests with a timeout, failed with `RpcError` `closed` when
  the port ends; anything malformed or unanswered is said through
  `anomaly`, never dropped). Every message is JSON on every port, framed or
  not. `host/*`: `host/hello` and `host/log` (host to main), `host/ping`
  and `host/status` (any port; status asks each of the host's other peers
  `host/ping` now, which is how every pair of the mesh is checked).
- **The build is the protocol.** There is no protocol number: a host says
  the sha256 of the `host.js` it runs in `host/hello`
  (`HostIdentity.digest`), and main holds it to its own (`hostDigest`,
  the app's `out/extension-host/host.js`, read once). A host of another
  build is told nothing (`host/configuration` is refused), is stopped, and
  is `down`, with why, and not started again. On this Mac that is a
  `host.js` rebuilt under a running DevHub, which reopening it ends; on a
  host or in a container it is a copy changed after it was delivered, and
  removing its `extension-host/<digest>` directory has it delivered again.
- **The ports.** A machine or toolchain host's link has three, fixed when
  it starts (`HOST_LINK_PORTS`): 0 main's control, 1 the page, 2 the UI
  host. The UI host gets its ports on its parent port (`UiHostConnect`,
  main's control port first).
- **Main** (`main/extensionHosts/`): `ExtensionHosts` (`hosts.ts`) with its
  Electron half in `electron.ts` and the delivery in `delivery.ts`. The
  UI host is a utility process (`electronUiHost`) started **with the first
  Workspace's hosts** rather than with the first part: a link's ports are
  fixed, so the UI host must be there when a host starts. For the same
  reason a UI host started again starts every Workspace's hosts again (not
  charged to their restart rule). A Workspace's hosts are its places'
  `nodeProgram()` running the program (`<node> <host.js> <roles>
--workspace=<id>`, environment the place's own with the Node's on top)
  through `spawnStream` with a link; one host with both roles when
  `toolchainFor` answers the machine itself (`id` equal), else a machine
  host and a toolchain host. On this Mac the program is the app's file
  (the place's `id` is the local runtime's); elsewhere it is written by
  digest (`remote-ssh.md`), once per place per DevHub start, a failed
  write asked again.
- **The page's ends.** The page sends
  `startExtensionHosts()` when it (re)starts: the Workspace's hosts end and
  new ones start. Each of its ends then arrives as a window message
  `{ type: EXTENSION_HOST_PORT_MESSAGE, end }` with the port transferred
  (a port cannot cross the context bridge; `preload/shell.ts` posts it),
  `end: ExtensionHostEndWire` naming the peer (`ui`, or a host by its
  `roles`) and a growing `generation`; a newer end replaces the page's
  end for that peer. The hosts' states come through
  `onExtensionHostState` (`starting`, `running` after `host/hello`,
  `disconnected`, `down`, with a message). `reconnectExtensionHosts()` is
  "the next request". All three are declared in
  `ipc/extensionHostPages.ts` (`EDITOR_HOST_CALLS`). The page's instance
  ended ends its hosts.
- **When a host ends.** A host whose `ended` rejects (a transport's
  refusal, a Node unavailable, a program that could not be written or
  started, a place `toolchainFor` refused) is
  `disconnected`, and started again by `reconnectDropped()` (main's wake,
  and a machine that connected) or `reconnectExtensionHosts()`. So is one
  that says no `host/hello` within `HELLO_MS` (`hosts.ts`) of its start: it
  is ended, and whoever waits for it is told so with the last lines of its
  stderr (the UI host is then `down`, until 再試行). One whose program
  ended on its own is restarted under `RestartBudget` (`EXTENSION_RESTARTS`,
  a clock injected), then `down` with the last lines of its stderr. A page
  that goes, or starts again, is never charged.

- **The page asks for its hosts when it loads** (`page/mount.tsx`): it
  listens for its ends (`EXTENSION_HOST_PORT_MESSAGE` from its own window
  only) and for `onExtensionHostState`, then calls `startExtensionHosts()`.
  So every Editor page has its Workspace's hosts from its start. Checked end to
  end on the isolated app harness (`test/harness/app.mjs`, a local
  Workspace): the page gets its `ui` end and its `machine+toolchain` end,
  the real `host.js` runs under Electron as Node through the process host,
  and both answer `lsp/servers`.
- **`page/hosts.ts`** (`PageHosts`, pure: no Monaco, no bridge) holds the
  ends by peer (`ui`, or the roles joined: `machine+toolchain`); an end
  older than the newest seen for its peer is closed unused, a newer one
  replaces the old and is asked `lsp/servers`. `channelOfMessagePort` makes
  a page's `MessagePort` a channel; Chromium's `close` event on it (Electron 44) is how the page learns a host's port is gone, checked in the Electron
  test.
- **`doc/*`** (`ipc/extensionHost.ts`, rows merged into `RpcMethods` and
  `RpcNotifications` by interface merging, one block): `doc/open` (`doc`,
  the page's id for this open on this port, new at each open, never a
  buffer number: every message of either side about the document names it
  by that id, the host's `lsp/provides` and `lsp/diagnostics` too, so one
  that crossed a `doc/close` is dropped, and an id never given out is an
  anomaly; `file`, a `FileRef`; `language`;
  `version`; `text`; `eol`), `doc/change` (`changes`: `{ range?, text }`
  in order, LSP's incremental `didChange`; no `range` is the whole text),
  `doc/save`, `doc/close`. Positions on the wire are DevHub's (`Pos`,
  `Range`, from 1, UTF-16 columns): the host's LSP client maps them.
  - **Which buffers.** The controller says, on every `changed()`, which
    may be sent: a `file` buffer with a path, read (`ready`), not in
    Monaco's large-file mode. Never `list`, `page`, untitled, loading or
    refused. Each goes to every host with a server that takes its language
    (`languages` holding it, or `"*"`), Workspace hosts and the UI host
    alike, so a `ui` part's server is fed like any other.
  - **The version is the page's**, one count per buffer that only grows
    (`PageHosts.version(buffer)`); Monaco's version id starts again with a
    new model, so it is not on the wire. `WorkspaceEdit.version`
    compares with this one.
  - A file read again into a new model (`retext`) and a change of line ends
    are sent as the whole text; a new language (`:set editor.language`) or a new name
    closes the document and opens it again; a buffer that goes is closed; a
    `doc/save` follows a write that landed.
- **`lsp/*` for the page.** `lsp/servers` (request: `{ servers:
LspServerInfo[] }`, each `name`, `languages`, `state` `idle` `starting`
  `running` `failed`, `message?`) and `lsp/serversChanged`; `lsp/provides`
  (per document, every server's `features`, the whole list each time);
  `lsp/diagnostics` (per document and server, all of them); `lsp/request`
  (`doc`, `server`, `feature`, `at`, `token`; `at` and the result are
  the feature's own, `Requests` in `model/languageRequests.ts`) and
  `lsp/cancel` (`token`).
- **Merging** (`MERGE`). A request goes to every server that provides the
  feature for the buffer, the Workspace's hosts' first, the UI host's last:
  jumps, references and code actions are every answer in that order; hover
  is the texts one after another (`---` between); completion is every item,
  incomplete if any list is; signature help, rename, its prepare, both
  formattings and document symbols ask only the first server. It fails only
  when every server fails, with the first error. `PendingAnswer.server` names the
  servers asked, `what` the LSP method. `cancel` sends `lsp/cancel` to each
  and rejects `cancelled`. Diagnostics are every server's, sorted by start
  then severity.
- **Drops.** A host `disconnected` (main's state) is asked for again with
  `reconnectExtensionHosts()` at the next request or the next document
  opened, once per drop; its new end opens every document it takes again.
  What a closed port's host provided and diagnosed is forgotten at once.
- **The status bar.** Each server configured for the buffer's language is
  an item (`language-servers.md`, "What the client does"). A host `disconnected` or `down`
  is an item of its own (「ホスト切断」, 「ホスト停止」), its tooltip
  saying which and why.
- **The core's port** (`page/languageFeatures.ts`): one per engine, for its
  window's buffer, given as `createEngine({ language: { features } })`.

### Hosts always up; the heavy things follow activity

- **Hosts follow the Workspace, not the page.** `ExtensionHosts.sync(open,
active)` (`main/extensionHosts/hosts.ts`), called from
  `AppController.followWorkspaces` with every open Workspace (not
  closing) and the active one, `model.selectedWorkspaceId()` (the
  Orchestrator row's own Workspace on that row). A Workspace opened has its hosts
  (and the UI host) started; one closed has them ended. A host started
  with no Editor page keeps its end of the page port unstarted
  (`Run.pageEnd`, queued as a port is) and hands it, with each host's
  state and the placing failure, to the page that attaches; extensions'
  pages need no Editor page (their port is the UI host's). `detachPage`
  leaves the hosts running; a page that attaches after another one (reload,
  `:restart`) has its Workspace's hosts made again, since a link's ports
  are fixed when it starts. Relied on, not checked in Electron here: a
  `MessagePortMain` transferred before `start` carries what was queued
  (a host says nothing on it before the page asks).
- **Activity.** `INACTIVE_STOP_MS`, a named constant (no
  settings key: `[editor]` has no natural place for it); tests set
  `ExtensionHostsPorts.inactiveStopMs`. Inactive that long, main sends
  `host/suspend` on each of the Workspace's hosts' control ports and
  `broker/suspend { workspace }` to the UI host; active again,
  `host/resume` and the request `broker/resume { workspace }` →
  `{ failures }`. A host started again while suspended is told
  `host/suspend` after its hello; a UI host started again is told
  `broker/suspend` for each suspended Workspace.
- **Servers** (`LspClient.suspend`/`resume`): each stops and is kept with
  its documents; a document opened while suspended joins its server
  unstarted; on resume each starts again (initialize afresh, `didOpen` of
  every document, its diagnostics again). One that does not come back is
  `failed` with why, in the status bar like any.
- **Parts** (`Broker.suspend`/`resume`): the Workspace's `machine` and
  `toolchain` instances not `down` are stopped as `broker/configure` stops
  one (`part/stop`: `deactivate`, killed `DEACTIVATE_MS` after), each noted in its
  call log and remembered; `startup` is held while suspended. Resume
  waits for the stops, `#ensure`s each remembered part and runs `startup`;
  each that does not start is in `failures`, which main shows as an app
  error (`ExtensionHostsPorts.failed` → main's `report`, "An extension").
  `ExtensionHostsPorts.failed` also says a host `down` while no Editor
  page is attached to show it. Pages keep their state in the renderer; a
  part's storage is main's and is untouched; a page's `ui` part is
  DevHub's, not a Workspace's, and runs on (a call it makes into a
  suspended Workspace starts that part, as any call does).
- **Measured** (Linux, VmRSS a few seconds after start, idle):

  | Process                                               | Node 22    | Electron as Node |
  | ----------------------------------------------------- | ---------- | ---------------- |
  | a machine+toolchain host                              | 48 MB      | 106 MB           |
  | a machine host / a toolchain host                     | 48 MB each | 106 MB each      |
  | an idle part process (`--part`, `parts.real.test.ts`) | 49 MB      | —                |
  | bare `node -e` (for scale)                            | 37 MB      | —                |

  The UI host is a utility process (`--ui` needs Electron's
  `parentPort`), so it was not run alone: it is the same program, ~the
  Electron row. A stop frees each part's and server's whole process (here
  49 MB per part, plus a server's own); the hosts, ~48 MB each with Node,
  stay.

## The extension mechanism

### What an extension is

A repository whose release tags each carry an asset,
`devhub-extension.tgz`:

```
manifest.json      the manifest
dist/ui.js         one bundled file per part it has (esbuild); no node_modules
dist/machine.js
dist/toolchain.js
dist/*.wasm        WASM modules a part loads for pure computation (optional)
server/            a server a part declares, vendored (optional: Copilot's)
page/              files a web frame serves (optional)
```

The extension's own release workflow builds it. DevHub never runs `npm`
or a build. `@devhub/api` and its `std` modules are marked external in
the bundle: the hosts provide them ([The standard
library](#the-standard-library)). The manifest:

```json
{
  "name": "docker",
  "title": "Docker",
  "version": "1.2.0",
  "apiVersion": 5,
  "activation": ["startup", "language:rust"],
  "command": {
    "palette": [{ "id": "open", "title": "Docker: Show Containers" }]
  },
  "page": { "title": "Docker", "icon": "container" },
  "parts": {
    "ui": {
      "main": "dist/ui.js",
      "capabilities": [
        "page",
        "ui.ask",
        "clipboard.write",
        "workspaces.attach",
        "secrets"
      ]
    },
    "machine": {
      "main": "dist/machine.js",
      "node": { "exec": ["docker"], "fs": { "read": ["${root}"] } },
      "capabilities": ["ui.read", "ui.notify", "terminal", "editor.write"]
    }
  },
  "secrets": [{ "slot": "token", "description": "…", "part": "ui" }],
  "settings": {
    "interval": {
      "type": "integer",
      "default": 5000,
      "description": "Poll while shown, ms"
    }
  }
}
```

Notes on the manifest:

- **Two lists per part, two different things.** `node` is the seat belt
  of the part's own Node process in its place (`machine` and `toolchain`
  parts only; a `ui` part has no Node). `capabilities` is what the broker
  grants it ([Capabilities](#capabilities)). Its keys: `fs.read`,
  `fs.write` (lists of paths), `exec` (programs, shown, not enforced),
  `worker` (true to start Workers) and `net` (true; shown, not enforced on
  Node 24, which has no `--allow-net`: [Permissions](#permissions-capabilities-the-broker)).
- **A part that runs a language server** declares it with the part:
  `"toolchain": { "servers": [{ "id", "command", "languages" }] }`. A
  server can belong to a `machine` part, for one that needs the machine
  but not the toolchain, or to a `ui` part, for one that needs only
  document text (Copilot's). A `ui` part's server is started by the UI
  host on this Mac, with the Mac's files and network, so declaring one is
  the `host.exec` capability in effect: Allow's list shows it as that,
  with its command.
- **`${root}`** is the Workspace's folder as that part's place sees it.
- Each field is declared once, with its type and why a value is refused, in
  `src/model/extensions/manifestShape.ts`; the rules between fields are in
  `manifestCheck.ts` (`validateManifest`, `parseManifest`). Every problem
  is reported with its JSON path, and an unknown key anywhere is refused:
  - `name` is lower case, digits and `-`; `version` is `1.2.0`-like;
    `command.ex` starts with an upper-case letter (a Vim user command);
  - `command.part` names the part that registers the subcommands, the one
    `command` activates (default: the `ui` part, else the first part);
    an `id` of `command.palette`, `command.task` and `command.fileTree` is
    a subcommand of its own, so two entries with one are refused, as are
    two `command.task` entries with one `key` ([Task
    entries](#task-entries-commandtask));
  - `page` is `{ title, icon? }`. It says no placement: a page has one,
    a pane of its own, and `page.placement` is refused with that reason
    (`docs/decisions/layout.md`). There is no `chord`: a page is the
    command `show_page:<owner/repo>`, bound by the person. A page needs a
    `ui` part with `page`, and `page` needs a page;
  - `node` (`machine`/`toolchain` only) is `{ fs: { read, write }, exec,
worker, net }`, its paths absolute or starting with `${root}` or
    `${extension}` (no other variable), a program a bare name or such a
    path; `fs.read` may also hold `${git}` as a whole entry: the git
    directories of the repository the folder is in, found by the part's
    host before it starts it (`flags.ts`, `gitReadPaths`: the `.git` from
    the folder upwards, and for a linked worktree its git directory and
    common directory), none outside a repository;
  - a part reaching this Mac through `host.*` declares what it reaches:
    `"host": { "fs": { "read", "write" }, "exec", "net" }` (paths absolute
    or under `~/`, programs, origins as `https://api.github.com`); the
    capability without its list, or the list without the capability, is
    refused;
  - `servers` per part (`id` unique across parts, `command` argv,
    `languages`, and for a `machine` or `toolchain` part's a mason-registry
    `package` DevHub installs, with its `version`); `languages` needs a server; a `ui` part's server counts
    as `host.exec` (`effectiveCapabilities`). In `command`, `${extension}`
    is the extension's directory in the part's place, `${root}` the
    Workspace's folder there (not for a `ui` part's server, which serves
    every Workspace: such a server is not run, and said), and `${node}`
    the place's Node (`nodeProgram()`; on this Mac DevHub's Electron as
    Node, its `ELECTRON_RUN_AS_NODE` given to that server alone);
  - a server's `initializationOptions` and `settings` (objects,
    default `{}`) are its defaults, the lowest layer: `initializationOptions`
    under the tree's section `initOptionsSection` names (alone without
    one), `settings` under the whole tree: the `initialize` request's
    options when not empty, and
    `workspace/configuration`'s and the first
    `workspace/didChangeConfiguration`'s settings. In their strings
    `${devhub.version}` (DevHub's version, `app.getVersion()`) and
    `${extension.version}` (the manifest's) are filled, in main
    (`servers.ts`, `filled`); any other `${…}` is refused at install. A
    part's `middleware` `send` hook on `workspace/didChangeConfiguration`
    sees the settings and may answer its own (Copilot's turn its settings
    into the server's sections). A server's
    `enabledBy` names one of the extension's own boolean settings that
    gates its serving per document ([Serving per
    document](language-servers.md#serving-per-document)); one that names no setting, or one
    that is not a boolean, is refused. Its `statusCommand` names one of
    the extension's `command.palette` ids, run by a click on the server's
    word in the status bar; one that names no palette id is refused. Its
    `statusPage` (`true`) opens the extension's page in a card over that
    word instead ([A click on a server's word](#a-servers-word-in-the-status-bar)); it needs a
    `page` and excludes `statusCommand`, or it is refused;
  - a secret slot names a part that declares `secrets`, and `secrets` needs
    a slot; `settings` are `{ type: string|integer|number|boolean,
scopes?, default, description }`. A repository's own files set one, as
    any setting, only when its folder is trusted
    ([Settings](#settings)), so an extension says nothing of it: a server's
    `personOnly` and a setting's `scope`, which did, are read by nothing: a
    manifest that has one loads, and Settings ▸ Extensions says so in its row. `scopes` is where a value may be held, as
    DevHub's own settings declare it (`global`, `language`, `buffer`;
    default `["global"]`; `global` required, `window` refused: an
    extension's setting is a fact of a document, never of a pane);
  - `activation` lists only what starts the extension before it is used:
    `startup` (every part) and `language:<id>` (the parts whose servers
    take it, else every part) (`partsForEvent`). It may be left out: an
    extension then starts when its page is opened or one of its commands
    runs, and not before. Those two are every extension's and are not
    listed: `page` or `command` in `activation` is refused, saying to
    remove it.
- **No `when`**: a page and a palette entry carry no condition, and
  there are no file kinds; `files`, `page.when` and a palette entry's
  `when` are refused, saying to remove them ([What is shown is the
  person's](#what-is-shown-is-the-persons)).
- **One API version.** DevHub supports exactly one `apiVersion`, and
  another is refused at install, saying which API it is written for,
  which this DevHub has, and which of the two to update
  (`otherApiSentence`). One already installed is not run, and that is said (in the
  log and as a notice, and in Settings ▸ Extensions, as 「API が古い」 or
  「API が新しい」, with no Install button: installing it again would not
  help). There are no shims.
- **The API's types** are in this repository's `packages/extension-api/`,
  the package `@devhub/api` (`devhub.d.ts` and the `std` modules' types).
  An extension depends on it at a commit of the public mirror
  (`github:statiolake/devhub-release#<commit>&path:/packages/extension-api`),
  not from npm, for its types and tests; at run time the hosts provide it.
  The mirror has no version tags to name instead (a `nightly-<date>` tag,
  [`release-mirror.md`](release-mirror.md), is an app build's).

### Settings

```toml
[extensions."alice/docker.devhub"]
version = "v1.2.0"                        # a release tag; required: there is no "latest"
enabled = true
secrets = { token = "devhub://local/docker-hub-token" }  # slot → a secret reference (docs/secrets.md)

[extensions."alice/docker.devhub".hosts]   # per-host grants for remote parts (Capabilities)
"build-box" = ["clipboard.read"]                # the machine part on the SSH host build-box
"build-box/toolchain" = []                      # its container's toolchain part
```

An extension's settings are not in this table (a `settings` key here is
refused, with where they moved): their file values are those of the
[settings tree](language-servers.md#the-settings-tree), under the name in
its manifest, as a server's are, a language's in its `[language.<id>]`
section (the notation of [`editor.md`](editor.md) "Settings"):

```toml
# ~/.config/devhub/editor-settings.toml, or a Workspace's .devhub/editor-settings.toml
[docker]
interval = 3000                           # a value of the type the manifest declares

[copilot]
enabled = false

[language.typescript.copilot]             # a setting whose manifest declares the language scope
enabled = true
```

**They are settings like DevHub's own.** Main reads each enabled
extension's declarations into the Editor's kind
(`extensionSettingDeclarations`: key `<name>.<setting>`, the schema the
manifest's type reads into, the default, the `scopes` it declares) and
publishes them to every Editor page with the layers
(`EditorSettingsWire`), so the one resolver, `:set` and its kind
(`:setglobal`, `:setlanguage`, `:setbuffer`), their completion and
`--help`, and `:set`'s list take them as they take `editor.*`. Their
layers are DevHub's:

- **the file**: the settings tree of the page's Workspace (the person's
  `editor-settings.toml` under its `.vscode/settings.json` and
  `.devhub/editor-settings.toml`, `WorkspaceSettings.onDidRead`), its
  global values and its `[language.<id>]` sections;
- **the run**: main's one run-time layer, global and per language
  (`EditorSettings.setForRun`), the same one `:setglobal editor.*`
  holds; gone when DevHub quits;
- **a buffer's**: the Editor page's own, as any buffer value.

`:setlanguage copilot.enabled false --persist` writes
`[language.<id>.copilot]` in the person's `editor-settings.toml`
(`WorkspaceSettings.setPerson`, comments kept, the file read again and
every listener told); `:setglobal … --persist` writes `[copilot]`.

A part reads them with `ctx.settings.get(name)` (the global value: this
run's over the files' over the default) or `get(name, { languageId })`
(that language's value when one is held, else the global one), from
what it was given (`extensionPartSettings`, `PartSettingsWire`): its
Workspace's tree, the person's for a `ui` part (which serves every
Workspace), and the run's layer. A buffer's own value is the page's
alone: `ui.active()` gives the values in effect for the current
document, each with where it comes from (`ActiveEditor.settings`,
`{ value, from }`), and `ui.onDidChangeActive` fires when one changes.
It hears `settings.onDidChange` when what `get` gives would change (the
broker keeps each tree main tells it, `broker/workspaceSettings` and
`broker/personSettings`, asks main for it again, `broker/settingsTree`,
each time a part starts on it, and keeps the run's layer,
`broker/runSettings`). A part that does not subscribe keeps what it
started with. `ctx.settings.set(name, value, { languageId }?)` sets this
run's value, global or for a language, as `:setglobal` / `:setlanguage`
do (`undefined` drops it); `ctx.settings.set(name, value, { file })` sets
that file's buffer's own value, as `:setbuffer` in it does, in the
Editor page whose current window `ui.active()` reads (the broker asks
that page, `editor/setBufferSetting`; a file with no buffer there, or a
setting with no buffer scope, is refused in words). The value is of
the type the manifest declares for the setting; another is refused, saying
the type. It needs no
capability, since it changes only the extension's own settings, and
only for this run (a buffer's, while the buffer lasts).

**Trust and the layers.** A repository's own files are read only when its
folder is trusted ([language-servers.md](language-servers.md)), so what they
hold needs no other rule. Each language's copy of a setting
(`[language.go.copilot] proxy`) is
checked against its type as the plain key is (`sectionKeys`). The run's and a
buffer's values are the person's own (typed by them, or set by the
extension itself through `settings.set`), so they are taken as they
come; a repository cannot reach them. The merge keeps
what the manifests declare (`extensionSettingDeclarations`, `TreeRules` in
`model/workspaceSettings.ts`): each declared type is read into the one
schema language the Editor's settings and the commands' arguments are
typed in (`model/schema.ts`, [`keybindings.md`](keybindings.md)
"Schemas"; the manifest's `integer` is a whole `number`), a value it
refuses is left out and said.

`parseHostGrants` reads the `hosts` table (the
`[extensions]` parse hands it the table) and `checkHostGrants` checks it
against the installed manifest, both in `src/model/extensions/capabilities.ts`.
A key is an SSH host's DevHub name (its machine host: the `machine` part,
and the `toolchain` part of a Workspace with no container), `<name>/toolchain`
(its containers' `toolchain` part), or `local/toolchain` (this Mac's
Docker, remote as every container is); `local` alone is refused, since a
part on this Mac has its capabilities once allowed. A capability that is not
host-sensitive, or that no part at that key declares, is a diagnostic.
`partPlace` says which key a part's place is, and `grantedAt` is the
broker's check (declared; local; a remote part never `page`; a
host-sensitive one only by its key's grant, else the `hostsLine` for
`PermissionError`).

`model/configTables/extensions.ts` declares the shape. Main checks `settings`, `secrets` and
`hosts` against the installed manifest (a grant of a capability the part
does not declare is a diagnostic), and each problem is a diagnostic in the
settings window.

### Packaging, versions, updates

- **Fetch.** Main runs the person's `gh`:
  `gh release download <tag> -R owner/repo -p devhub-extension.tgz`. This
  is their GitHub sign-in, as `shell/ghCli.ts` reads it, so it works for
  private repositories with no token of DevHub's. The asset is unpacked
  into `<userData>/extensions/<owner>/<repo>/<tag>-<sha256>/`.
- **Only immutable releases**.
  Before downloading, the release must be one GitHub reports as immutable
  (`immutable: true` on `gh api repos/<repo>/releases/tags/<tag>`): once
  published, its tag cannot move and its assets cannot change, and GitHub
  signs a release attestation (Sigstore) naming each asset's sha256. Any
  other release is refused, saying so. After downloading, `gh release
verify-asset <tag> <file> -R <repo> --format json` checks the asset
  against that attestation, and DevHub reads the attested statement: a
  release attestation of this repository and this tag, naming
  `devhub-extension.tgz` with the downloaded bytes' sha256. A failure is a
  refusal naming the repository, the tag and what failed (gh's own words
  when gh refused). `gh release verify` is not run as well: `verify-asset`
  already verifies the release's attestation. There is no setting that
  skips this.
- **The lock.** `<userData>/extensions/lock.json` records each install:
  the repository, tag, sha256, the capabilities approved, and when. An asset
  whose bytes differ for the same tag is refused, because the tag was
  moved. `devhub --tell extensions forget <repo>` lets the person accept
  it again. It stays as a second check beside the attestation: it also
  holds what an earlier install saw.
- **Nothing installs, updates or asks by itself.** `settings.toml` is the
  declaration (`[extensions."owner/repo"] version = "…"`, dotfiles'
  to manage); DevHub's start reads the lock and runs what is installed at
  the declared tag and allowed, and nothing else. A declared extension not
  installed or not allowed is a state in Settings ▸ Extensions, not a
  download, a question or an error at launch.
- **The start compares, as lazy.nvim does.** DevHub's start reads each
  declared, enabled extension against what is installed
  (`ExtensionService.mismatched`, `extensionMismatch`): not installed, the
  settings naming another tag than the one installed, damaged, or installed
  and not allowed. If any differ, it opens Settings ▸ Extensions
  (`checkExtensionsAtStart`), where they are listed first, each with why
  ("not installed", "v0.7.0 → v0.9.0", "not allowed"; the UI's language),
  under one **Install / update all**. That press installs and allows each
  in turn (Install, as below, then Allow; one installed at its tag is
  allowed alone), its progress in place ("Installing v0.9.0…") and then its
  result: "installed and allowed" with what it was allowed, or the
  refusal's own sentence; one failing does not stop the next. Nothing is
  installed or allowed without that press, and each row's own Install and
  Allow stay. An installed extension the settings do not name is listed
  last as "not in settings" and does not run; it does not open the window
  by itself. A lock that cannot be read opens the window, which says it.
  The check is level: closed with differences left, the window opens again
  at the next start.
- **Updates.** Main lists each repository's
  releases (`gh api`) daily and when the settings window opens, and shows
  "v1.3.0 available" there. Updating is the window's Update (install,
  Allow, which writes `version`), or editing `version` and then the
  window's "Update to v…". A
  newer release that is not immutable is still offered: Update then
  refuses it with its reason, rather than the window saying nothing.
- **Delivery.** A part's file is delivered to its place, the machine or
  the container, at `~/.devhub-server/extensions/<sha256>/`, once per
  place per sha256 (`toolDelivery.ts`'s way).
- **The bundled-binaries rule.** This is an exception to "nothing
  downloads while DevHub runs" (`bundled-binaries.md` lists them all). The URL is
  GitHub's, through `gh`, for a repository the person named.

In `src/main/extensions/`:

- `install.ts`: `installExtension(env, repository, tag)` first asks `gh api
repos/<repo>/releases/tags/<tag>` and refuses (`kind: "mutable"`) a
  release whose `immutable` is not `true`, an absent field included, before
  any download. It then runs `gh release
download <tag> -R <repo> -p devhub-extension.tgz --dir <scratch>` (a tag
  that is not `[A-Za-z0-9][A-Za-z0-9._+-]*` is refused: it is an argument to
  `gh`) and `gh release verify-asset <tag> <file> -R <repo> --format json`;
  a failure of it, or an attested statement that is not a release
  attestation (`predicateType` `https://in-toto.io/attestation/release/…`)
  whose `predicate.repository` (case aside) and `predicate.tag` are these
  and whose `subject` has `devhub-extension.tgz` with the downloaded sha256,
  is `kind: "unverified"`; a `gh` with no `verify-asset` is told to update
  (`kind: "gh"`). Then it hashes the asset, checks the lock, validates it (`validateAsset`: the
  manifest through `parseManifest`, so another `apiVersion` is refused there;
  every part's `main` in the asset; the manifest's `version` equal to the tag
  without its `v`; nothing one extension alone may hold, `extensionConflict`), unpacks it to
  `<userData>/extensions/<owner>/<repo>/<tag>-<sha256>/` through a staging
  directory, keeps the asset beside it as `<tag>-<sha256>.tgz` (that is what is
  delivered) and records the lock. `RunGh` is injected (`runGhProgram` runs the
  person's `gh`); failures are `InstallRefused` with a `kind`. Only
  installing checks the release: an extension already installed and locked
  is loaded from its directory at start without asking GitHub again.
  There is no install without `gh`. Tests (`extensions.test.ts`, a fake `gh` answering the
  REST release, the download and `verify-asset`'s JSON): immutable and
  verified installs; not immutable, or no `immutable`, is refused with no
  download; gh's refusal, a different digest, name, tag or repository in
  the attestation, and a `gh` without `verify-asset` are refused, with
  nothing locked or unpacked.
- `tgz.ts`: the unpack, in Node. Files and directories only; `..`, absolute
  paths, backslashes, links, devices, pax headers, duplicates and a file inside
  a file refuse the whole archive before anything is written.
- `lock.ts`: `ExtensionLock` over `<userData>/extensions/lock.json`:
  `{ repository, tag, sha256, approved?, installedAt }` per repository. `check`
  says `new`, `same` or `moved` (the message names `devhub --tell extensions
forget <repo>`); `forget` lets go. `approved` (capabilities
  by part role) is written by Settings ▸ Extensions' Allow through
  `recordApproval`; the same bytes keep it, new bytes clear it; `devhub --tell
  extensions forget` calls `ExtensionLock.forget`. A lock
  that cannot be read throws and is never replaced by an empty one.
- `checks.ts`: `checkSecretSlots`, `checkExtensionConfig` (those and
  `checkHostGrants`), and `extensionConflict`: what one extension alone may
  hold (`links`, which Review holds; a task entry's `key`), counted across the
  enabled extensions. A conflict refuses the install, and at load keeps the
  later one in the settings' order from running; the config checks are
  diagnostics for the settings window.
- `installed.ts`: how each configured extension stands on this Mac
  (`installedExtensions`), the one walk from its settings entry over the lock
  and the unpacked directory to what may run. `service.ts` shows it,
  `running.ts` runs what stands as `installed`, an install is held against it.
- `deliver.ts`: `deliverExtension(place, sha256, tgz)` over `home` and `exec`
  alone (a machine's `Runtime` and a container's `ToolchainRuntime` alike) to
  `~/.devhub-server/extensions/<sha256>/`, once per place per sha256, concurrent
  calls shared, idempotent by `manifest.json`, staging and rename; the bytes
  must be the digest. This Mac's parts run from the unpacked directory itself.
- `updates.ts`: `checkUpdate` (`gh api repos/<repo>/releases`: the newest
  published release carrying the asset) and `UpdateChecker` (daily per
  repository, forced when the settings window opens; a failure is said until the
  next asking, which does not wait a day).
- `presses.ts`: `ExtensionPresses`, what is pressed in Settings ▸ Extensions run
  whole (below).
- **Nothing is bundled**: the app carries no extension and the
  build fetches none; the install above is the only path.

- **Settings ▸ Extensions** (its own screen of the settings window,
  `src/settings/ExtensionsGroup.tsx`, `ipc/extensions.ts`,
  `main/extensions/service.ts`, `presses.ts`): every extension `settings.toml` declares,
  those that do not match it first (above), with its switch (`enabled`),
  and its
  state, one fact read in one place
  (`ExtensionService`: the lock, the unpacked directory, the manifest, the
  approval, and the broker's instances through `ext/info`):
  - **not installed**, or "v0.6.0 is installed; the settings name v0.7.0"
    (an update to install): **Install v…** or **Update to v…**;
  - **not allowed**: installed at the declared tag and not allowed, or
    asking for more than was allowed; it does not run. What it asks for is
    listed under it, part by part, with **Allow v…**;
  - **installed and allowed**: "starts when used", **running**, or
    **failed** (a part whose `activate` threw, one `down` past the restart
    rule, or one restarting after a crash, with the part's own words) with
    **Retry**, which has the broker let go of those parts (`broker/retry`) so the next event starts
    them afresh;
  - **damaged** (its directory gone, its manifest unreadable): **Install
    v… again**; **written for another extension API**: no button, a new
    release is what helps; **in conflict** with an enabled extension before
    it (`extensionConflict`): no button, turning one of the two off helps;
  - the manifest's problems with the person's `settings`, `secrets` and
    `hosts`, and "v1.3.0 available" (asked when the window opens, else
    daily) with **Update**.

  A manifest key nothing reads any more is a remark for the extension's
  author under the row, not a problem of the person's.

  The rows are a state of main's (`onExtensions`), told again whenever the
  lock, the settings, a press or a part (`broker/partsChanged`) moves it. They never wait on GitHub: they are
  what is on this Mac (`status("known")`: the lock, the manifests, an update
  answer already had), and the window asks main to ask GitHub as it opens
  (`look`), whose answer only adds "v1.3.0 available" or the reason it could
  not ask. Until the first rows
  come the screen is already this one: the same cards, each with its
  switch and a state line saying "状態と権限を読み込み中…", filled in in
  place, never a different first screen.

  **Install** fetches the tag with the person's `gh`, checks it against its
  release (immutable, `verify-asset`), locks and unpacks it, and answers
  what it asks for: the row shows that list with **Allow v…** and **Not
  now**. **Allow** records the approval in the lock; the broker, the pages
  and the command line hear it at once (`ExtensionService`'s `changed`).
  **Update** of a newer release is the same, and its Allow also writes
  `version` to `settings.toml`; it is refused before anything is replaced
  while that file cannot be written. A press asks main for one act
  (`ExtensionPress`), which main runs to its end, one after another in the
  order pressed, whether or not the window stays open; how far it is, is
  part of the state (`ExtensionsWire.pressed`). One that fails half way says
  what is done and what is not, and the same press again does the rest. A
  press names the version that was on screen: if the settings name another by
  then, nothing is done and that is said. Every
  press shows that it is working ("Installing v0.7.0…") and the button
  cannot be pressed again meanwhile; it ends in the row's new state, or in
  the refusal's own sentence (a moved tag, a mutable release, another API
  version, a second `links` holder) beside the row with **Retry**. The
  service reads its lock lazily, so a broken one is said in the window, not
  at startup.

- **The hints.** Beside the window opened at start, while an enabled
  extension waits on Install or Allow, the menu's Settings… says
  "Settings… (1 extension to install)" and opens the window at Extensions.
  `show_page:<owner/repo>`
  of such an extension says why it has no page ("Review v0.7.0 is installed
  and not allowed yet. Its page opens once it is installed and allowed in
  Settings ▸ Extensions.") with an **Open Extensions** button, which opens
  the window at that screen (`openSettingsWindow("Extensions")`,
  `settings.html#Extensions`).

### Activation and processes

- **Activation is lazy.** Every extension starts when it is first used,
  and the manifest lists nothing for that:
  - its page is opened: `show_page:<owner/repo>`, or its place in the
    layout drawn for the first time (the `ui` part);
  - one of its commands runs: a palette entry, an Editor extension's ex
    command, a `command.task` entry (the command's part).

  What must start it earlier is the manifest's `activation`:
  - `language:<id>`: a file buffer of that language in a Workspace's
    Editor (the page tells the broker each language it has a buffer of,
    `ext/activate`, `page/languageActivation.ts`): the `ui` part at once,
    a `machine` or `toolchain` part in that Workspace's host, now or when
    the host connects;
  - `startup`: DevHub starts (the `ui` part, which is DevHub's and waits
    for no Workspace) and each Workspace's hosts start (its `machine` and
    `toolchain` parts).

  An event activates the part that handles it. A part another part calls
  is activated by that call. `activate(ctx)` runs once per instance, and
  `deactivate()` when its host stops, or when the extension is disabled or
  updated. The process is killed (a `ui` part's Worker terminated) `DEACTIVATE_MS`
  after that, and the part's next start on that host waits for
  its end.

- **A part that can run the folder's code starts only where the folder is
  trusted**, by the same check as a language server
  ([language-servers.md](language-servers.md), "In a folder that is not
  trusted"). Which part can is read from what it declares
  (`runsFolderCode`, `model/extensions/manifest.ts`): it is given the folder
  (a path of `node.fs` that is `${root}`, `${git}`, in the folder or around
  it) **and** starts programs (`node.exec`, or the `terminal` capability). A
  part that only reads the folder and draws starts anywhere, as does one that
  starts programs and is given nothing of the folder, and every `ui` part.
  A path of `node.fs` is in the folder when its text is, when its real place
  is, or when any link it passes stands in the folder, wherever that leads:
  the machine or container the part would run in is asked, by the rule a
  program is judged by (`main/trust/programPlaces.ts`). One of which that
  cannot be told counts as in the folder, and main's log says why. What the path itself names is what is asked about: a
  link somewhere below a granted folder is not looked for. It is asked at each
  start, again once the extension is delivered: a link that changes while the
  part runs is judged at its next start.
  Main answers the broker's `ext/deliver` with why it does not start, which
  the person sees in 未信頼 beside the servers that wait, not as a failure
  of the extension; a part or page that calls it gets those words as the
  refusal. It starts by itself once the folder is trusted, and is stopped
  when it is not any more (`broker/trustChanged`). A page on screen whose part
  was refused so is then told `onDidShow` again, so what it follows recovers
  without the person leaving it and coming back.
- **One process per part instance** for a `machine` or `toolchain` part.
  It is a child of its role's host, run by that place's Node with the
  `node` flags below, over Node IPC. A `ui` part is one Worker in the
  runner. A crash takes down one part. Its page and the command line's info row show it,
  and the restart rule applies.

#### The `ui` part runner

- **The runner** (`main/extensions/uiRunner.ts`, `src/extensionUiRunner/`,
  built by `scripts/build-sandboxed-pages.mjs` into `out/ui-runner/`:
  `index.html`, `page.js`, `worker.js`, `preload.js`). One **sandboxed page**
  (`main/sandboxedPage.ts`, which an Agent's `browser run` script has one of
  too), made at the first `part/runUi`: an **unattached `WebContentsView`**,
  not a hidden window (one would keep DevHub from quitting on Linux when its
  last window closes; the view is held, or it is collected with its page),
  `sandbox: true`, context isolation, no Node in the page or its Workers,
  `backgroundThrottling: false` (its timers find hangs), the preload the
  bridge for main's messages and their ports alone (`SANDBOXED_PAGE_POST`,
  passed on with `window.postMessage`). A session of its own
  (`devhub-ui-runner`, in memory) serves `out/ui-runner/` as
  `devhub-app://ui-runner/` with
  **`UI_RUNNER_CSP` as a response header on every file**: `default-src
'none'; script-src 'self' blob: 'wasm-unsafe-eval'; worker-src 'self';
connect-src 'none'`, never `'unsafe-eval'`; it refuses every permission
  and cancels every http(s)/ws(s) request as a second guard.
- **`part/runUi`** (`hosts.ts`): main makes the part's port, hands one end
  to the runner with what it read (`HostsExtensions.runUi(repository,
port)`: `uiPartStart` reads the manifest's `ui.main` inside the
  extension's directory on this Mac, and its format by the same rule as a
  process part, `extensionHost/parts/format.ts`), and only once the runner
  has it connects the other end to the UI host as `{ kind: "uiPart" }`. A
  runner that cannot take it refuses `part/runUi` (the broker drops its
  waiter). `HostsExtensions.uiHostGone(reason)`: a UI host that exits ends
  every Worker (`endAll`), not charged to the runner.
- **A Worker per part**, from `worker.js` (its own response's policy). The
  page holds the part's port and relays it to the Worker, so it can say why
  a Worker ended: an uncaught error (its `error` event), an unhandled
  rejection, or no answer to its pings for `HANG_MS` terminates that
  Worker alone, and the page sends `part/exited` (`stderr` the reason)
  before it closes the port; a part the broker stopped (`part/stop`: the
  Worker runs `deactivate` and says `stopped`, or is terminated after
  `DEACTIVATE_MS`) ends with no exit. The
  broker (`attachUiPart`) takes a port that closes while its part runs as a
  crash, restarted under its rule (then `down`), with the runner's reason
  or "went with the UI part runner"; a `uiPart` port is forgotten at
  `part/exited` and at `part/stop`, so a restart never gets a closing one.
- **The part's code** (`worker.ts`, `moduleSource.ts`). `part/activate`,
  `part/call`, `part/event` and `part/stop` are answered with `context.ts`.
  The bundle is imported from a `blob:` module (Workers have no import
  maps): an ES module's `@devhub/api` specifiers (static, `export … from`,
  `import()`) are rewritten to `blob:` modules of DevHub's own
  (`extensionHost/parts/provided.ts`, shared with the process parts'
  hook); CommonJS is wrapped with `exports`, `module` and a `require` of
  `@devhub/api` alone. Provided: `@devhub/api`, `std/exec` (over
  `host.exec`), `std/log`, `std/pages`; `std/watch` and any other module
  are refused by name; anything else a bundle imports fails to load with
  "a ui part is one bundled file with only @devhub/api external".
- **The runner made again.** A page whose process is gone (or that could
  not load) is dropped; the broker restarts each part, whose `part/runUi`
  makes the runner again, charged to its own `RestartBudget` (5 in 3
  minutes), past which it is `down` and `part/runUi` is refused saying why.
- **Checked in Electron** (`test/extensionHost/extension-host-under-electron.mjs`):
  a ui part answering a call; `fetch` to the runner's own origin and to a
  local server refused by `connect-src 'none'` with the server never
  reached, so the Worker's own response-header policy is in force;
  `require`, `process` and `module` undefined; WebAssembly instantiated
  from bytes; a hung Worker (1 s) and a throwing one terminated alone
  while another answers, `part/exited` arriving before the close (a port
  closed from the renderer delivers its last message first); a stop; the
  UI host's end; the renderer crashed (`forcefullyCrashRenderer`): its
  ports close in main, and the runner is made again; and through the real
  UI host, the page's `ext/activate` running the ui part (its info
  `running`, its log), again after the UI host was killed and made again.
  Chromium's `close` event on a `MessagePort` fires in the page when the
  broker's end closes, and the page ends that Worker.
- **WebAssembly** is compiled from bytes the bundle carries (esbuild's
  `binary` loader): `connect-src 'none'` refuses a `fetch` of the part's
  own `dist/*.wasm`, and no API member reads a part's file. A part that
  needs a separate `.wasm` file needs a member for it (not added).

#### What is shown is the person's

An extension says what it contributes; it does not say when. Its page and
its palette entries carry no condition: a manifest with `files` (file
kinds), `page.when` or a palette entry's `when` is refused at install,
saying to remove it.

- **Why.** Whether a page is shown is the person's choice: they open it in
  a pane, and close it there. Activation is a
  tool for the cost of starting a part, not for what is shown: a page that
  is never opened starts nothing. Deciding by the Workspace's files would
  mean walking and watching every Workspace's tree for every extension's
  globs and keys, a cost paid for a tab; and "the current file", the other
  condition one would want, is not one thing in DevHub (the Editor's
  buffer, the browser's page, an Agent's diff).
- **Per file.** Whether an action applies to what the person is looking at
  is the part's decision when it runs (`ui.active`,
  `ui.onDidChangeActive`), said as its own message when it does not.
- **Per task.** A `command.task` entry's `when: { taskHas }` stays: it says
  which task an action applies to, as a context menu's entry is offered on
  what it was opened on, and reads no file ([Task entries](#task-entries-commandtask)).

### The API

This section is what a signature (`packages/extension-api/devhub.d.ts`, each
member with what it does and the capability it needs) does not say. Every part gets the same `ExtensionContext`. What
differs is `place`, and which capabilities are granted: a member whose
capability is not granted throws `PermissionError`, naming the capability
and, for a remote part, the `hosts` line that would grant it. Every member
is a message to the broker; none reaches into DevHub's internals.

DevHub provides only contribution points that must blend into the UI it
manages (a sidebar view, context menus, calls into DevHub's functions, the
Editor's component embedded whole). What an extension draws in its own
area, such as a chart, is its own business: it draws it in its own `frame`
with whatever library it likes, and DevHub ships no component for it.

- **Files are named in the part's own place.** A `toolchain` part's
  `open("/workspace/src/a.rs")` is mapped to the machine path, and its
  `ui.active().file` is the container's path, so an extension never
  translates paths itself. A `ui` part, which has no place of its own,
  sees the machine's paths.
- **The `ui` side is read through the broker.** `ui.active()`,
  `editor.documents()` and `editor.read()` answer from the Editor page,
  whatever role asks. A part sees its own Workspace's, and of it the files of
  the Workspace's folder; another Workspace's needs `workspaces`.
- **Commands are palette entries**. Each `command.palette`
  entry of the manifest is a command of the command line (`Cmd+Q :`), running the
  registered command of that id with no arguments (one that needs input asks
  by `ui.input`/`ui.pick`). A `command.task` entry runs with the task it was
  chosen on ([Task entries](#task-entries-commandtask)). Only an Editor extension (`"editor": true`) may
  also have `command.ex`, with its registered ids as subcommands
  (`:Docker stop api`); Tab completes the ids and then `complete`'s answers.
  The page's registry is `builtins` plus one `defineEx` per installed
  extension (`Registry.with`, from the manifests it gets at start).
- **`editor.edit`** is refused when the buffer is not at `version`, or is
  `readOnly` (E21). It is one undo step through the reload path.
- **`decorations` and `diagnostics`** take a `Role` (`error`, `warning`,
  `info`, `hint`, `added`, `removed`, `changed`, `accent`): theme roles,
  never colours. Each item of a set, and each edit of `editor.edit`, is read
  as the API declares it before the page has any (`arguments.ts`): one that
  is not refuses the whole call by its place and field
  (`decorations[2].range.startColumn must be a whole number of 1 or more`),
  and what stood before stays. An extension's diagnostics join the LSP's in `]d` and the
  status counts, under their `source`.
- **`listBuffer`** is a `list` buffer (editor.md "Buffers, windows, tab
  pages") an extension may append to. With `follow`, a window on its last
  line stays there. Docker's logs use it.
- **`agents.send`** queues text for an Agent of the part's Workspace as
  the master's words (`queueInjection`, confirmed), so it wakes an idle
  Agent and waits for a busy one's turn. An Agent runs commands with the
  person's authority, so this is host-sensitive: a remote part needs a
  per-host grant. The Review extension's `ui` part uses it.
- **`links.open`** follows a `devhub:` link as a link chip in DevHub
  does; any other scheme is refused (`browser.open` is the web's). It
  reopens Agents, so it is host-sensitive.
- **`browser.pickElement`** has the person pick one element of the page
  in front of the Workspace's browser with DevHub's own picker, and answers
  what finds it (`PickedElement`): the page's URL and title, a selector, an
  XPath, the iframes it is in, the tag, its text and its box; `undefined`
  when picking ends with no element. Nothing of a page goes to an extension the person did not
  click: no read, no script, no picture. It reads the person's pages, so it
  is host-sensitive.
- **`links.handleFile`** takes a file link followed beside an Agent of
  the Workspace (a conversation's link, `devhub:file`) before the Editor
  does; `false` passes it on. One extension may hold it; a second is a
  diagnostic at install.
- **`storage`** is the extension's, kept by main on this Mac: DevHub-wide
  as `ctx.storage`, per Workspace (its folder and machine) as
  `workspace.storage`.

`packages/extension-api/` is `@devhub/api` (`package.json`,
no dependencies, not a pnpm workspace member: an extension takes it at a
commit of the public mirror), its `exports` `.` → `devhub.d.ts` and `./std/*` →
`std/<module>/index.ts`. The d.ts:

- **Its only values are `apiVersion` (`5`) and `PermissionError`**
  (`capability`, and `hostsLine` for a remote part: the line under
  `[extensions."o/r".hosts]` that would grant it); the hosts and the UI
  part runner provide them at run time. Everything else is
  types, compiled with ES2022 alone: no Node, DOM or Worker types, so a
  `ui` part and a later WASM kind see the same API.
- **Every member is a message, so what needs the broker is async**:
  `workspaces.list`, `workspaces.get`,
  `storage.get`, `workspace.storage.get` and `editor.documents`.
  `settings.get` stays synchronous: the host holds the settings, given at
  activation and with each change. `part(role)`, `handle`,
  `editor.decorations(ns)`, `editor.diagnostics(source)` and
  `page.frame(id)` are answered in the part's own host.
- **Values that cross are JSON** (`Json`): `part.call`'s arguments and
  answer, storage, `pick`'s values, LSP params. A function across parts
  does not compile.
- **Positions are DevHub's**: one-based lines and UTF-16 columns,
  Monaco's `IPosition`/`IRange` (`Pos`, `Range`). LSP's are zero-based, and
  cross as they are.
- **A page's own members**: `ctx.frames.serve(dir)` (a part's served
  directory, the `FrameSource` a `frame` node names; no capability: the
  frame is an origin of its own with no network), the `Page` members
  (`render(regions)`, `onAction(name, item)`, `onDidShow`,
  `onDidHide`, `onDidClose`, `setBadge`, `setNotices(notices)` — what is
  wrong with the page, its page notices, said by DevHub as its notices
  naming the page, with DevHub's own (`docs/page-notices.md`; a button or the close is
  `onAction(name, {})`) —, `reveal(target?)` to a row, a
  field or a view's line, `frame(id)` with `post`/`onMessage`), and every
  component's node (`PageNode`, the fields of the table in [The
  page](#the-page); a view action's `ActionItem.view` carries the cursor
  and the visual range in the view's lines, with both numbers and the
  side; `Action.overrides` names the view keys an action takes over).
- **The messages** are `API_MEMBERS` in `src/model/extensions/apiMembers.ts`:
  every member's path (`ui.notify`, `workspace.editor.open`, `page.render`,
  `listBuffer.append`), its kind (`call`, `notify`, `subscribe`, `register`,
  `local`) and the capability the broker checks (`null` for what a part may
  always do with its own extension: `part.call`, settings, storage, log,
  commands, `frames.serve`). `BROKER_MESSAGES` is the other direction
  (`activate`, `part.call` to a `handle`d method, `commands.run` and
  `complete`, `page.action`, `links.file`, each event). The wire form is
  the name and the member's arguments in order as JSON (a `Uint8Array` as
  base64; a Workspace's members carry its id first, a page's and a list
  buffer's their own); `src/ipc/extensionHost.ts` carries them as
  `ext/<name>` and `part/<name>`. A WASM part kind's imports and exports
  are exactly these two tables. A test enumerates the d.ts's members and
  holds them equal to `API_MEMBERS`.

#### An Editor extension's commands

An Editor extension's `:Name` and its completion; every extension's
commands are palette entries (below).

- **One `defineEx` per extension.** Main gives the Editor page the enabled
  extensions' commands at start (`EditorStartWire.commands`,
  `ExtensionCommandWire`: repository, name, `command.ex`, `palette`; read
  again on every `EnabledExtensions.changed`). The controller's
  registry is `builtinRegistry().with([extCommand, ...extensionCommandEntries])`
  (`editor/page/extensionPage/editorPages.ts`), made in the constructor: an
  extension installed or enabled while a page is open has its command at
  the next page. The broker's `ext/commands` says the same list.
- **`:Name sub args…`** is `ext/run {extension, words}` on the page's port
  (`PageSurface.run`, a long wait: a host may still be starting).
  The broker starts the manifest's `command.part` for the page's Workspace
  (`ui` for none), then sends `commands.run` to the registration of that
  id (`Broker.ask`). An unknown id is refused naming the ids
  registered; the part's own failure is the error, in its words.
  `:Name` alone opens its page in a pane right of the focused one (or
  brings the pane that shows it), or, with no page, is refused with the
  list of subcommands.
- **Completion.** `ExSpec.complete` may be `"extension"` (`CompletionSite`
  `command`/`before`, `CompletionSource.extension`, `extensionKey`): the first word completes to the registered ids, the
  later ones to the part's `complete(args)`, asked by `ext/complete` while
  the line is typed (`CommandLine` keeps the answers per line, as it keeps
  directory listings). A part with nothing approved for its role completes
  nothing.

- **Ex commands.** `command.ex` is optional and refused unless the manifest
  says `"editor": true` (`model/extensions/manifest.ts`). `EditorStartWire.commands`
  holds only those (`EditorCommandWire`: repository, name, `ex`;
  `EditorHost` gets them from `extensionCommandWire`, the one place that
  turns a manifest's command into a wire).
- **On the command line.** `commandLineEntries({ extensions })`
  (`model/commandLineEntries.ts`) names, for each enabled extension, each
  `command.palette` entry as a binding does, `ext:<owner/repo>:<id>`,
  titled as the manifest writes it (`Review: Open Current File`) and given
  the words typed after it, and `extension_info:<owner/repo>` /
  `extension_log:<owner/repo>` (`model/commands.ts`: `ExtensionRowId`,
  `extensionRowId`, `parseExtensionRowId`; those two are not bindable).
  Named only with a Workspace in view (the Agent on screen, as `show_page`
  finds it); `EnabledExtensions` holds every enabled extension
  (`main/shell/enabledExtensions.ts`). The person's `user:` commands are named from
  what their part registers (`command/list`, `ExtensionHosts.listCommands`):
  each id with the `title` its `register` gave (`CommandOptions`), which
  the line's completion and `--help` say as a built-in command's title.
- **Running.** `run` goes to the UI host's control port: `command/run
{ workspace, extension, id }` (`ExtensionHosts.runCommand`), which is the
  broker's `runCommand` as `ext/run` is (the part started if need be; a
  failure is shown as an error). The
  Editor's file and cursor are `ui.active()` as always. No arguments: a
  part asks (`ui.input`/`ui.pick`).
- **Info and log.** The エディタ tab is shown and `onEditorShowExtension`
  (`EDITOR_CALLS`, `EditorShowExtensionWire`) has the page's
  `EditorController.showExtension` show the extension's info (part,
  place, state, Workspace, what it wants, what is approved, message; the
  grants, from `ext/info`) or its log (`ext/log`), each its command's
  output buffer (`editor.md` "Command output"), the keys where they were.

#### Task entries (`command.task`)

A contribution point of DevHub's own UI: an extension adds actions to a
task's action area — the Orchestrator's popover for a node, in the row
of its quick replies at the popover's foot, beside the recommended answer
(`shell/agents/TaskEntries.tsx`, `taskEntryButtons`;
`OrchestratorComposer.tsx`, `PopoverFoot`) — and to the
palette, for the task in view. The Review extension's 差分を開く is one.
It is a point that blends into UI DevHub manages: the entry is DevHub's
button and key; what it opens is the extension's own page.

- **The manifest.** `command.task` beside `command.palette`:
  `[{ id, title, key?, when?: { taskHas: "workspace" | "pr" } }]`
  (`model/extensions/manifest.ts`, `TaskEntryManifest`). An id shares the
  subcommands' one namespace with `palette`'s, so one in both is refused;
  `key` is one lower-case letter or digit, refused when it is the action
  area's own (`RESERVED_TASK_KEYS`: `t`, its Workspace) or another entry's
  of the manifest. Two enabled extensions taking the same key are refused
  at install (`checks.ts`, `extensionConflict`) and,
  for the later one in the configuration's order, at load
  (`installed.ts`: it does not run, and that is said). No capability gates
  it: the context is given only when the person chooses the entry on that
  task, and carries only ids.
- **Offered.** `model/taskCommands.ts` is the one rule, for the shell and
  main alike: `taskCommandContext(task, workspaceOf)` builds the context
  (`@devhub/api`'s `TaskCommandContext`,
  `workspace` the open Workspace of the task's first Agent with one —
  `workspaceOfTaskAgent` — what the popover's `t` goes to; the Issue and
  pull requests as `{ repo, number, url }`), `taskEntryLacks` decides
  `when`, and `taskCommandOffers` lists the offers in the extensions'
  order and each manifest's; the others are hidden, not greyed. The snapshot carries the enabled extensions'
  entries (`AppSnapshotWire.taskCommands`, sent again on
  `EnabledExtensions.changed`).
- **Where.** In both popovers of a task (a task's, and an open question's),
  under the task's facts, the offers as buttons, each with its key (none
  drawn when none is offered); the
  key works anywhere in the popover but a field. In the command line, the
  offers on the task of the Agent in view (`taskOfAgent`), after DevHub's
  commands, titled `<title> (#<task>)`, row id
  `ext:<owner/repo>:task:<id>`.
- **Running.** The shell sends ids only (`runTaskCommand(task, repository,
id)`, `ORCHESTRATOR_CALLS`); main builds the context again from the
  task and refuses an entry not offered on it, then runs it in the task's
  Workspace (else the one selected): `command/run { workspace, extension,
id, context }` → the broker's `runCommand`, which refuses a context for
  an id that is not a `command.task` entry and sends `commands.run` as
  `[args, context]`. The part's `commands.register(id, run)` gets
  `run([], context)` (`@devhub/api` `CommandContext`, `TaskContext`).
  (`commands.run` and `commands.complete` carry the words as one list, so
  `run(args)` gets the array its type says.)
- **`pages.show(workspace)`** (`page`; another Workspace than a part's own
  needs `workspaces`): the extension's page shown in that Workspace where
  its pages are shown, opened if it was not — the path of the person's
  `show_page:<owner/repo>` (`PagesShown.pageShown`; an extension with
  no page is refused, the refusal reaching the part). It is
  what a task entry needs to bring a page that was never opened on
  screen: `page.reveal` needs a page the part was already given, and shows
  it the same way (the broker asks main, naming the Workspace the page is
  open in), then moves the focus in it to its target.

#### File tree entries (`command.fileTree`)

A contribution point of DevHub's own UI, in the shape of `command.task`:
an extension adds items to the file tree's right-click menu
(`docs/editor.md`, "Files: what the tree does with them"). The item is
DevHub's menu item; what it does is the extension's subcommand.

- **The manifest.** `command.fileTree` beside `command.palette` and
  `command.task`: `[{ id, title, when?: { pathIs: "file" | "folder" } }]`
  (`model/extensions/manifest.ts`, `FileTreeEntryManifest`). An id shares the
  subcommands' one namespace with `palette`'s and `task`'s, so one in two
  of them is refused. No capability gates it: the paths are given only
  when the person chooses the item on a row.
- **Offered.** The Editor page asks main for the enabled extensions'
  entries each time the menu opens (`editorFileTreeEntries`,
  `FileTreeCommandsWire`, in the configuration's order) and lists those
  whose `when` holds for the row (`fileTreeEntryHolds`: below the rows the
  root, a folder) after the tree's own items and a separator.
- **Running.** The page sends the repository, the id, the tree's root and
  the row's path (`runEditorFileTreeEntry`); main refuses a path not under
  the root and an entry no enabled extension has, then runs it in the
  page's Workspace: `command/run { workspace, extension, id, context }`
  with `context` (`@devhub/api`'s `FileTreeCommandContext`). The broker refuses a context for an id
  that is not an entry of its kind (`command.task` for a task,
  `command.fileTree` for paths), and a row beyond the part's reach ("Which
  files"); a root above the Workspace's folder is given as that folder. The part's `commands.register(id, run)`
  gets `run([], context)`: `@devhub/api`'s `CommandContext` is
  `TaskCommandContext | FileTreeCommandContext`, told apart by key
  (`"fileTree" in context`). The paths are absolute on the Workspace's
  machine, and one: the tree has no selection of several. A
  failure is a notice under the tree.

#### UI services and UI state

- **The messages** (`src/ipc/extensionBroker.ts`). The broker → main:
  `ext/service` (`MainServiceParams`: repository, role, the caller's
  Workspace, the member and its arguments), answered by
  `ExtensionServices.call` (`main/extensions/services.ts`, its ports wired in
  `shell/extensionServiceWiring.ts`). The Editor page → the broker: `ui/active`
  (`ActiveEditorWire`: file, language, version, every cursor's range, mode;
  `null` for a window with no file), sent when it differs from the last one,
  after each command and each session change. Main → the broker:
  `broker/themeChanged`, `broker/agentsChanged`.
- **The broker** (`extensionHost/broker/services.ts`). The page's current
  window is kept per Workspace and answers `ui.active`; a `ui` part's
  Workspace is the page that last activated it. A change goes to each
  `ui.onDidChangeActive` subscription (a host part's own Workspace; a `ui`
  part every Workspace's, `ActiveEditor.workspace` telling which), mapped by
  main per subscriber. A page's port closing tells `null`.
  `workspaces.onDidOpen` is told once per Workspace, when its Editor page
  first connects. A Workspace member (`workspace.terminal.run`) names its
  Workspace first: a host part's own is allowed, any other (and every `ui`
  part's) needs `workspaces`. That rule is one function (`workspaceRefusal`,
  `ipc/extensionAccess.ts`), asked by the process that answers, before the
  member runs: main asks it of every member it is sent
  (`ExtensionServices.call`), whatever the broker has asked, and the broker of
  those it answers, or begins, itself (a buffer's text, where a program may
  start). Whether a part may use the member at all is `memberRefusal`, the
  broker's.
- **Main.** `ui.ask`/`input`/`pick` are DevHub's quick pick
  (`picker.ask`, title the extension's name; a dismissal answers
  `undefined`). While a command of the extension the person ran is running,
  and they have pressed no key since but to answer it, what it asks is theirs
  and has the keyboard at once; anything else it asks comes up by itself, and
  waits for the keys to stop ([`window-and-pages.md`](window-and-pages.md),
  "The keyboard"). `ui.notify` is a notice (main's `report`, an event: an
  error in the error look, the others as a status; each goes after
  `general.notice_seconds`). `clipboard.*` is Electron's clipboard.
  `browser.open` parses the URL and refuses anything but `http`/`https`
  before `shell.openExternal`. `browser.pickElement(workspace)` (the
  Workspace must be in `reach`, as for `agents.beside`) is the browser's
  comment picker for one element (`BrowserComments.pickFor`;
  [`browser.md`](browser.md), "Comments on a page", "For an extension"):
  the tab in front brought to its pane, the drawer saying the
  extension's name with Cancel, and the first click answered, named in
  DevHub's isolated world; Esc, Cancel, the drawer's own picking, another
  pick and the tab in front changing answer `null` (`undefined` to the
  part). Refused with the reason: no web page in front, a tab in a secret
  container, an element that cannot be named. No picture is taken and
  nothing is added to the drawer or pinned: the comment is the extension's,
  in its own list. The tab's pane keeps the keys; the extension shows its
  page again with `pages.show` (its pane's page drawn anew if it was
  closed, so what was picked is kept in the part, not in the frame). `workspace.terminal.run` opens a tab of
  the Workspace's terminal, a page of its layout (`docs/decisions/layout.md`), labelled `title` until the program sets its own: `in: "machine"`
  runs `argv` in the folder; `in: "toolchain"` with a container
  runs it as `docker exec -it -u … -w <folder> <id> argv…`
  (`containerRunWindow`), without one is the machine. Never a shell string.
- **Which Workspaces.** `workspaces.list/get`, `onOpen`'s Workspace and a
  Workspace's storage are every open Workspace whose hosts run, Scratch
  and the Orchestrator row's included (`ExtensionWorkspaces.open`):
  a page opens in their trees, so a Workspace an extension is told of is
  one it can ask about.
- **Places.** For a `toolchain` part, `ui.active.file`, the Workspace's
  `folder` and the entries of `workspaces.list/get` are named by the
  container's `PathMap`; a Workspace or file outside every mount is left out
  of the list, `null` for `ui.active` and a refusal for `get`.
- **`ui.theme()`**: `kind` of the published theme and `roles`
  (`model/themes/extensionRoles.ts`): `error`, `warning`, `info`, `hint`,
  `accent` from the Editor's diagnostic and focus colours, `added` the
  string green, `removed` = `error`, `changed` = `warning`; and `font`,
  the Editor's (`family`, `size`: `[appearance] terminal_font_family` and
  `terminal_font_size`, from `windowLook.ts`'s `editorFont`, the one place
  the Editor host's font port and this answer read it), so a page that
  draws code in a `frame` wears the same font as a `codeView`. No ligature
  setting exists, so none is answered.
- **`ui.onDidChangeTheme`** is told by `windowLook.ts`'s
  `publishEditorLook`, the one publisher of the Editor's look: main's theme
  sink and an appearance change (a new font) both call it, with the Editor
  pages' `onEditorTheme` (`broker/themeChanged`).

#### A server's word in the status bar

The status bar has an item for each language server
([`language-servers.md`](language-servers.md#what-the-client-does)). For the
server its part declares, an extension says more there:

- **A part's word on its own server**: `ctx.languages.setStatus(server,
status | undefined)` (`ServerStatus { text, tone?: "info" | "warning" |
"error", detail?, serving? }`). The broker keeps it for the
  part (`broker/languages.ts`) and drops it when the part ends; the host's
  client (`LspPartHooks.status`) puts it in `LspServerInfo.status`, so the
  server's status item shows its tone as its icon (`data-state`,
  `data-tone`) and its text and detail in its tooltip, never in the bar
  (`docs/design-language.md`, "Status bar"). `serving: false` withholds
  the server's features from the page (`lsp/provides` with none) while it
  is running: signed out, the page asks no ghost text rather than say
  `copilot: Not authenticated` at each key.
- **A click on a server's word**: a part's server may name one of its
  extension's `command.palette` ids as `statusCommand` (Copilot's
  `"statusCommand": "dashboard"`); main gives it to the host as a binding
  names it (`ext:<owner/repo>:<id>`, `HostedServer.statusCommand`),
  the host to the page (`LspServerInfo.statusCommand`), and that
  server's status item runs it when pressed, as a key bound to it would
  (`runBoundCommand`), its failure said; such a server is always an item
  of its own, never folded into `言語サーバー N`. It is a declaration, so
  the item runs it whether or not the part has said a status. One that names no palette id is refused at install.
- **Its page over its word** (`statusPage`): instead of a command, a
  part's server may declare `"statusPage": true`, and a press on its word
  opens the extension's page in the card the status bar hangs over the
  item (Copilot's dashboard, read and acted on where it was asked for,
  rather than as a pane). It is the same page as its pane: drawn by
  DevHub from the part's tree on the Workspace's port, web frames
  sandboxed as there, keyed as there; only its place differs. It is a
  page of its own on the port (`status:<owner/repo>`, beside a pane of
  the same page if one is open), opened as the card opens and closed as
  it closes, so its part draws it afresh each time. Carried as
  `statusCommand` is: main gives the host `HostedServer.statusPage`
  (the repository), the host the page `LspServerInfo.statusPage`, the
  page's server item `page`, and the Editor's language items make it a
  card (`Chrome.tsx`, `StatusPageCard` in
  `shell/pageHost/PageHostPages.tsx`). Such a server is an item of its
  own, as one with a command is. An extension with no `page`, or one
  that also declares `statusCommand`, is refused at install. Main makes
  the Workspace's port (its page host) once a tree with an Editor is
  shown, so the card has it whenever the bar shows the Editor's items.
  - **The card** (`docs/design-language.md`, "Status bar", an item's
    card): hung over the word, from the word's edge on its side of the
    bar, a tail pointing at the word's middle. One size for every page,
    since a page fills what it is given: `--float-width` (440) across and
    `--float-page-height` (480) tall, less where the window has no room
    for it. An extension declares no size: a size it could ask for would
    be one more thing to bound, and a page laid out for a pane already
    reads at any size.
  - **Open and closed**: a press on the word opens it and the next closes
    it; one card at a time, so another item's card replaces it. Escape
    (taken before the page hears it), or a press anywhere outside it,
    closes it, as does the keys going elsewhere (a press in a browser's
    page or in another pane's web frame, which this document hears only
    as the keys leaving). Opened, it takes the keys (the page takes them
    as it does in a pane); closed by Escape or the word, it gives them
    back where they were (the Editor), and closed by a press elsewhere it
    leaves them where the press put them.

#### Secrets, settings and storage for parts

- **Secrets.** `BrokerExtension.secrets` is the person's `secrets = { slot =
"<reference>" }` (references only, `docs/secrets.md`). The broker
  (`broker/services.ts`) checks, before anything leaves it, that the slot is
  declared in the manifest, belongs to the calling part's role and is
  mapped, and otherwise refuses with the line to write (`secrets = { token =
"devhub://<namespace>/<name>" }` under `[extensions."o/r"]`, whose value is then
  registered in Settings ▸ シークレット). It sends main the reference; main
  (`main/extensions/secrets.ts`) resolves it through the one resolver
  (`main/secrets/resolver.ts`: an `op://` reference is read through the
  person's `op` CLI, which 1Password may ask about) or, for `secrets.set`, writes a `devhub://`
  slot to DevHub's store (an `op://` slot is refused). The value
  goes back on the part's own channel only. `secrets.get`'s result and
  `secrets.set`'s value are added to `broker.redactions` before anything is
  logged, so no call-log line or failure carries one (`secrets.*` arguments
  are logged as a name and a size). The per-host grant is the capability
  table's (`secrets`, remote parts: a `hosts` line). A page, an argv and
  settings never hold one.
- **Storage** (`main/extensions/storage.ts`): `<userData>/extensions/storage/
<owner>__<repo>.json`, the extension's DevHub-wide keys and, per
  Workspace, keys under `local` or `ssh:<host>` plus the folder (so a
  container attached or not is the same Workspace). Values are JSON up to
  1 MiB; a write is staged and renamed, one at a time per file; a file that
  cannot be read is an error naming its path, never an empty store.
  Setting `undefined` (on the wire `null`) removes a key, so a stored `null`
  reads back as absent. `forget` does not touch it. A Workspace whose folder
  the person says went elsewhere (Locate…) takes its keys along; one the
  new place had already stays under the old place. A `workspace.storage`
  call for another Workspace needs `workspaces`, as every Workspace member.
- **`devhub --tell extensions list | update | forget <owner/repo>`**
  (`main/cli/tell`): `list` is the settings window's status as lines
  (version, state, enabled, newer tag, problems); `update` is `list` with
  GitHub asked again (it never changes `version`, which is the person's
  line to edit); `forget` is `ExtensionLock.forget` and tells the broker.
  All three are the person's: refused to an Agent (their cards are for the
  person, class `act`).

#### Agents, links and the Editor's open

- **Reach.** Every `ext/service` call carries `reach`
  (`MainServiceParams`): the Workspaces the caller serves. A
  host part's is its own Workspace; a `ui` part's are the Workspaces it has
  a page open in (`BrokerPages.workspacesOf`). The members on an Agent, on the
  browser's page and on an open page of the part's go by it, `workspaces` or
  not (`API_MEMBERS`: `served`, `agent`); main refuses the rest before any
  runs, where it asks about the Workspace of every other member.
- **`agents.beside(workspace)`** answers the Agent beside that Workspace's
  pages (`AppModel.agentBeside`, the same the review's send uses): the
  Agent with the keys when it is that Workspace's, else the one of it last
  with the keys (the page asking is what has the keys while the person acts
  in it), else its only Agent; or none. One that runs the person's own
  command (`custom`) takes no words, so it is never the one beside. The
  Workspace must be in `reach`.
- **`agents.list(workspace)`** answers every Agent of that Workspace, in
  the Sidebar's order, `{ id, name }` each (`ui.read`, `reach` as for
  `beside`): what a page offers the person to choose a send's Agent from,
  `beside`'s chosen first. A page keeps the person's choice itself (its
  Workspace storage) and sends to it while it is in the list. **`agents.send(agent, text)`** queues the
  text as the master's words (`queueInjection`, no review sheet: the
  extension's own send is the decision, as `devhub --tell`'s), waking an idle
  Agent and waiting for a busy one's turn. It is refused unless the Agent
  belongs to a Workspace in `reach` (the Orchestrator belongs to none). A
  remote part needs the `agents.send` per-host grant (the table).
- **`agents.onDidChange(fn)`** is told the Workspace whose `list` or `beside`
  is another now, so a page that shows Agents asks again and never polls. It
  goes to the parts whose `reach` has the Workspace at that moment. Main
  compares each open Workspace's Agents at every change of the model
  (`ExtensionHosts.sync`, `ExtensionWorkspaces.agentsReading`) and says
  `broker/agentsChanged` for one that differs. What an Agent is doing is not
  part of it.
- **`links.open(url)`** follows a `devhub:` link as a click on a link chip
  in DevHub does, through the one opener (`openDevhubUrl`, main's
  `followForExtension`): the window to the front, the place selected as an
  explicit move (Back returns), a closed Agent reopened when it can be, and
  a link that leads nowhere said as that click's one notice
  (`link_unavailable`). The call then resolves: the notice is the click's
  answer, so the part need not say it again. Refused, with the reason, are
  what is not text, longer than 8192 characters, of another scheme, or not
  readable as a `devhub:` link (`devhub://…` and a trailing slash are read,
  as from outside). Its own capability, `links.open`, not `links`, which
  is the one file-link holder's. It acts on the Agents (a reopen resumes a
  session), so it is host-sensitive: a remote part needs the per-host
  grant. The Review extension's page draws the Agent its review goes to as
  a link chip and follows it this way.
- **`links.handleFile(fn)`.** One extension holds it: of two enabled ones that
  declare `links`, the later in the settings does not run
  (`extensionConflict`). A `toolchain` part may not (machine paths). Main's
  `openLinkedFile`, for a `devhub:file` link followed beside an Agent of the
  Workspace, first offers the link (`link/file`, main → the broker →
  `BrokerServices.offerFile`) to the holder (`links.file` with the
  Workspace's facts, the machine path and the line); `true` takes it, `false`
  passes it on to the Editor. A file beyond the holder's reach is not
  offered. The holder's failure is
  the link's error. A holder whose part is not running is not asked.
- **`workspace.editor.open(file, { at, reveal, split })`** hands the file, at `at`,
  to the Workspace's Editor (`openForExtension`: a link's check that it is
  there and no folder, `handToEditor`). `reveal: true` shows the エディタ tab with the
  focus; without it the Editor page gets the file and the tab stays as it
  is. The file is one the part reaches ([The Editor API](#the-editor-api),
  "Which files"); `split` is below. The call is not a
  navigation move of the person's.
- **`ui.didChangeActive`** with no current window reaches a part as
  `undefined`.

#### The Editor API

A Workspace's `editor` is the
broker's (`extensionHost/broker/editor.ts`, `BrokerEditor`), which has main
open a file and asks the
Workspace's Editor page the rest over its port (`editor/*` in
`ipc/extensionBroker.ts`); the page answers in `page/extensionEditor.ts`.

- **Scope.** Every `workspace.editor.*` member and `decorations.set`,
  `diagnostics.set` name their Workspace first: a part's own, else
  `workspaces` (`workspaceRefusal`, as every Workspace member).
- **Which files.** In the Editor a part reaches the files of its Workspace's
  folder; a `toolchain` part in a container, those of the folders its
  container mounts (without a container its toolchain is the machine, and it
  reaches the folder). What counts is where a file really is on the
  Workspace's machine: links followed, `..` gone, the case the disk has. It is
  one question, `PartFiles` (`extensionHost/broker/partFiles.ts`), which main
  answers (`ext/files`, `main/extensions/partFiles.ts`), asked by every member
  that takes a file (`open`, `read`, `edit`, `decorations.set`,
  `diagnostics.set`, `settings.set` at a file) or gives one (`documents`,
  `onDidChange`, `ui.active`, `ui.onDidChangeActive`, a link offered to
  `links.handleFile`, a `command.fileTree` entry's rows). It also names the
  file in the place it goes to: the machine's for the page, the part's own
  coming back. A file beyond the reach is refused going in, saying the rule
  and what the person can do (open the folder it is in as a Workspace; mount
  it in the container), and left out coming back: a buffer the person opened
  from elsewhere, a library's file a language server led to included, is not
  listed, read, changed or heard of, and while its window is the current one
  `ui.active()` is `undefined`, told once. A file named in is absolute, else
  refused (a relative name would resolve against the session's root on the
  page and elsewhere on the disk). An answer about a file coming out is kept
  for two seconds, because each change and each cursor move asks and the
  machine may be an ssh round trip away.
- **A language server's documents are `languages`' grant.** A part's own
  server is given the documents of its languages the person opens, also files
  outside the Workspace's folder, because hover and definition in a library
  live from it: the server and its part's hooks see their text, and the
  consent sheet says so. No other member reaches those files.
- **One version.** A document's version is the hosts' (`PageHosts.version`),
  so `documents`, `read`, `onDidChange` and `ui.active` (`page/hostDocuments.ts`)
  tell the counter `edit` is checked against; `ui.active` says `0` for a buffer the hosts do not have
  (Monaco's large-file mode). `documents` lists the file buffers the hosts
  have (read, not large); `modified` is the buffer's.
- **`read`**: the buffer's text and version as the hosts have them
  (`PageHosts.sent`: every line ended, so an edit's positions and the changes
  told are of the same text), and `finalLineEnd`, whether `:w` would end the
  last line (`BufferFiles.finalLineEnd`); with no buffer of it, or no
  Editor page, main reads the machine's file as the Editor would open it
  (`workspace.editor.read` in `main/extensions/services.ts`,
  `EditorFiles.read`), `version` absent, where the
  file really is, by the same answer that let it be read. The text is the whole file's
  (`finalLineEnd` says whether it ends in a line end) or none: one past `MAX_FILE_BYTES`, binary or in no encoding the
  Editor reads rejects, with why.
- **`edit`**: refused with no Editor page, and for a file with no buffer the
  hosts have (`… is not open in the Editor`). Everything else is the edit
  applier's to refuse, in its words, as for a language server's edit: a
  buffer that cannot be changed, another version (both are named), a range
  out of the text, an overlap; then it is one undo step, the reload path's.
- **`onDidChange`**: `PageHosts`' `documentChanged` hook, at each change
  the hosts are sent, under the same version; a whole text (a file read
  again into a new model, a line-end change) is one edit over the old
  text's extent. The page tells the broker (`editor/changed`) always; the
  broker publishes to the subscriptions naming that Workspace.
- **Decorations** (`decorations.set`): Monaco decorations per model
  (`markers.ts` `DecorationSync`, synced with the markers), the range
  tinted and underlined in its role's colour, `after` text in the UI font;
  the colours are `--devhub-editor-role-<role>` from `extensionRoles`
  (`monacoTheme.ts`), the same as `ui.theme()`'s. Monaco's mouse hover is
  off in the Editor, so a decoration's `hover` joins `K`'s float (after the
  servers' answer, `page/languageFeatures.ts`).
- **Diagnostics** (`diagnostics.set`): `ExtensionDiagnostics.set`,
  keyed by extension and source, so two extensions' sources of one
  name do not replace each other.
- **Kept by the broker** (the hosts are up before any Editor
  page): the latest decorations and diagnostics per Workspace, extension,
  name and file are given to each Editor page of the Workspace as it
  attaches (a reload, `:restart`, a page made later); an extension
  configured away has its own cleared. The page drops every extension's
  decorations, diagnostics and list ids at each new end to the UI host
  (`ExtensionEditor.connect`, `ExtensionDiagnostics.clear`), so a UI host
  started again leaves nothing its broker does not know. `tellActive` runs
  after `HostDocuments.sync` and at each change the hosts are sent, so `ui.active`'s
  version is never behind.
- **`listBuffer(title, text, { language, follow })`**: a `list` buffer
  (`ListContent` with `language` and `follow`) in a split below the
  current window, as the LSP and extension logs are; the id is the
  broker's, and an `append`/`close` of another extension's id is refused.
  `append` (`appendList` in `session/buffers.ts`, then the model, no undo
  step, not modified): with `follow`, each window whose cursor was on the
  last line goes to the new last line; the others stay. `close` wipes the
  buffer. With no Editor page `listBuffer` is refused (show the Editor
  first); a list's id dies with its page (a reload).
- **`open`'s `split`**: `horizontal` and `vertical` as `:sp {file}` and
  `:vs {file}` open (above, left: no 'splitbelow'/'splitright'), `tab` a
  new tab page (`EditorOpenWire.split`, `page/opens.ts`).

### The standard library

**Rule:** std holds only what Node does not have and what is
DevHub's own — page models, Runtime/container-aware placement, LSP helpers
DevHub's API needs. Never a wrapper of something Node already provides; a
part uses Node's own modules for that. `std/exec` and `std/watch` stay
because they carry the toolchain path mapping and the permission checks;
no further std module starts without checking it against this rule.

Code that DevHub extensions share belongs in DevHub, not in a library
every extension pins differently. **`@devhub/api`** is the API and its
standard library, in `packages/extension-api/`:

- **Shipped with DevHub, versioned with the API.** The hosts and the UI
  part runner provide `@devhub/api` and `@devhub/api/std/*` at run time,
  and an extension's bundle marks them external. So the std an extension
  runs with is the DevHub it runs in, one version at a time, like the API.
  A breaking change to a std module is an `apiVersion` bump, with no shim.
- **Built on the API and the part's place.** A std module uses only what
  the part could use itself: its place's Node for a `machine` or
  `toolchain` part, the granted capabilities for any part. It is not a
  way into DevHub's internals.

| Module       | Is                                                                                                                                                                                                                                                                                           | Roles                                                    |
| ------------ | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------- |
| `std/exec`   | running a program with the Runtime's semantics in the part's place: the place's login environment, `resolveProgram`'s search and its "unavailable" sentence for a missing program, argv only (never a shell string), line streams, cancellation, a non-zero exit as an error with its stderr | `machine`, `toolchain`; in a `ui` part, over `host.exec` |
| `std/watch`  | file watching: `fs.watch` where it works, else a poll at the place's cadence, settled, and `HEAD` and refs watched for git                                                                                                                                                                   | `machine`, `toolchain`                                   |
| `std/pages`  | page models: `list` and `tree` (sections, grouping, folders folded to one row as `src/main`, selection kept across renders), `table` (columns, sort), `form` (fields, validation, dirty state), built as the component trees of [The page](#the-page)                                        | all                                                      |
| `std/docker` | a docker and Compose client over `std/exec`: `ps`, `inspect`, `logs -f`, start/stop/rm, `compose` by project and service, parsed from `--format json`. Its parsing is the pure module main's `container.ts` uses, one fact in one place                                                      | `machine`, `toolchain`                                   |
| `std/log`    | levelled logging into the extension's log buffer, with the broker's redaction                                                                                                                                                                                                                | all                                                      |

`packages/extension-api/std/{exec,watch,log}/index.ts`,
each `@devhub/api/std/<module>` through the `./std/*` export. Like the
d.ts they use **no Node or DOM types**: Node is reached at run time
through `import()` of a specifier TypeScript does not resolve, with the
few shapes used typed in the module, and the globals (`process`,
`setTimeout`) through a typed view of `globalThis`. So an extension
compiles them with ES2022 alone, a `ui` part's Worker included, and
`std/exec` loads nowhere Node is not. Every function takes the part's
`ctx` first. The hosts provide the files' modules at run time: they are TypeScript sources with `./x.js` imports between a
module's own files, bundled as esbuild does.

- **`std/pages`**: `std/pages/{list,tree,table,form,rows}.ts`
  behind `index.ts`; no Node or DOM, so every role may use it. The models
  are plain objects with state: the part calls `set` with its data, gives
  `onAction`'s item to `apply`, and `render()`s a `PageNode`. Mistakes are
  thrown (a duplicate id, an unknown section, column or field, a value of
  the wrong type), never dropped. `listModel({ id, sections?, actions?,
emptyMessage? })`: items are `ListRow`s with a `section`; empty sections
  are not drawn, a section's badge is its item count unless given; no item
  renders an `empty` node. `treeModel({ id, mode? })` (`mode` is settable:
  `tree` or `paths`): entries are `{ path, label?, ...row fields }`; a file's
  row id is its path, a folder's is its path plus `/`, a folder holding
  only a folder is folded into it (`src/main`, id of the deepest), folders
  first then names by code units; `paths` is flat rows labelled by whole
  path; `toggle`, `collapseAll`, `expandAll`. Both row models keep the
  **focus** (`ListNode.focus`) and collapse by row id across `set`: a row
  still on screen stays focused, one hidden by a collapsed ancestor
  hands the focus to the nearest ancestor on screen, one gone to the next
  surviving row below, else above (`FocusKeeper`). `tableModel({ id,
columns, sort? })`: `sortBy` (ascending, then descending on the same
  column), `setSort`, `clearSort`; only `sortable` columns; numbers
  numerically, text as names sort (case aside, digits by their number), a
  missing cell last, ties in given order. `formModel({ id, change, fields })`: field specs are `FormField`s
  without `error`, plus `required` (text) and `validate(value, values)`;
  number `min`/`max` are checked built in; `values`, `set`, `apply`,
  `errors`, `valid`, `dirty`/`dirtyFields` against the clean values,
  `markClean`, `load`, `reset`, `submit`. A field's error is drawn once the
  field changed or a `submit` failed. Tests: `test/extensionApi/stdPages.test.ts`.
- **`std/exec`**: `exec(ctx, argv, { cwd, env, stdin, signal })` answers
  `{ stdout, stderr }` on exit 0; `lines(ctx, argv, options)` is an
  `AsyncIterable<string>` of stdout's lines (`\n` or `\r\n`, a last line
  without one too; at most 1024 held for a slow reader, then the pipe is
  paused) with `ended` and `cancel()`, and, as `ByteStream`, the lines
  never throw: `ended` is where a failure is read and must be awaited;
  `resolveProgram(ctx, name, { cwd, env })` answers as a Runtime does
  (`absolute_path`, or `unavailable` with its lookup), and where it
  looked by name (`place`: `{ kind: "machine", machine? }` or
  `{ kind: "container", container?, machine? }`; no `machine` is the one
  DevHub runs on). The
  errors: `ProgramUnavailable` (its message is DevHub's own,
  `std/exec/missingProgram.ts`, with `" on <host>"` for an SSH
  Workspace's machine and `" in the container[ <name>][ on <host>]"` for a toolchain part, the
  container's `machineWhere` (`model/machineName.ts`), its name when the ref has one),
  `ExecError` (`code`, `signal`, `stdout`, the last 64 KiB of `stderr`;
  the message is `<program>[where] exited with <code>: <the line of stderr
that says why, std/exec/saidWhy.ts>`), `ExecCancelled`. As `childRun.ts` runs one, a program is its
  own process group with no stdin unless given, and a cancel is SIGKILL
  to the group. **The environment is the part process's own**, `env`
  laid over it (`undefined` removes a name): a part is started in its place's login
  environment (`Runtime.environment()`), as a host is.
  **A program is started without the part's Node flags**: Node adds
  `--permission` and the part's grants to the `NODE_OPTIONS` of whatever a
  part spawns, so a program written in Node was refused its own files, and
  an older Node ended on the flag. `std/exec` starts it through
  `/usr/bin/env`, which puts back the `NODE_OPTIONS` of the login
  environment (or none). See "What the flags do" for why this gives a part
  nothing it had not.
  **The search is `spawn`'s own** (libuv's `execvp` on the given
  environment's `PATH`), checked under the part flags: Node's permission
  model refuses `fs.access` on a `PATH` directory the part's `fs.read`
  does not grant, so a lookup by reading directories could not answer in
  a part, while a `spawn` under `--allow-child-process` searches freely.
  An `ENOENT` or `EACCES` (`execvp`'s answer for a program not found when
  a `PATH` directory could not be searched, as another user's home) is told apart afterwards by
  `command -v` under `/bin/sh` in
  the same environment (the remote Runtime's lookup): a missing `cwd`
  and a script whose interpreter is missing are their own sentences, and
  only a missing program is "could not find". In a `ui` part `exec` runs
  over `host.exec` (a non-zero code is an `ExecError`); `cwd`, `env`,
  `stdin` and `signal` are refused there with a sentence, as are `lines`
  and `resolveProgram`, rather than imitated. The sentence is a copy of
  `ipc/settings.ts`'s, held equal by `test/extensionApi/stdExec.test.ts`:
  main is emitted with `rootDir: src` and cannot name `packages/`.
- **`std/watch`**: `watchFolder(ctx, folder, onSettled, { ignore, pollMs })`
  (everything under it but `.git`, which is `watchGit`'s, and what
  `ignore(relative)` names) and `watchGit(ctx, worktree, onSettled, {
pollMs })` (`HEAD` and `packed-refs` of the git directory, `packed-refs`
  of a linked worktree's common directory, and both `refs/` trees: not
  the index, so the `git status` a change runs does not run it again)
  answer a `Watch` (`mode`: `events` or `poll`, `reason`, `close()`).
  `onSettled` runs `SETTLE_MS` after the last change, never twice
  at once (a change meanwhile runs it again after); what it throws is not
  caught. **The poll** (`POLL_MS`, a remote Runtime's `HEAD` poll:
  `ctx` has no cadence member, and in the part's place the poll is local
  file reads, not round trips) compares a snapshot (each entry's kind,
  size, mtime and inode). It is used when `fs.watch` cannot be armed,
  fails once armed (`error`, as ENOSPC from the inotify limit), or **gives
  nothing**: every minute (`CHECK_MS`) an armed watch's snapshot is
  compared, and a change with no event since the last check (nor within
  the settle time after) closes the watch and polls, saying why. Under
  Node's permission model a path the part's `fs.read` does not grant is
  refused at once by name (`process.permission.has`), not polled into
  nothing. A linked worktree's git directory and common directory are in
  the main checkout's `.git`, outside `${root}`: `${git}` in the
  manifest's `fs.read` grants them.
- **`std/docker`**: `std/docker/{index,parse}.ts`. `parse.ts`
  is **pure** (no imports, no Node or DOM types) and is also main's:
  `apps/desktop/src/main/runtime/dockerJson.ts` is a symlink to it, because
  main is emitted with `rootDir: src` and cannot name `packages/` (`tsc`
  keeps the symlink's path, so `out/` holds a plain copy;
  `extensionHost/purity.test.ts` lists it as a pure `main/` module).
  `main/runtime/container.ts`, `pathMap.ts`, `devcontainer.ts` and
  `shell/containers.ts` import from it: `PS_FORMAT`, `parsePs`,
  `parseInspectedContainer` (`image`, `created` and `ports` among it),
  `mountsFromInspect`, `ContainerMount`, `dockerRefusal` (on strings;
  `container.ts` keeps a wrapper over `ExecResult`'s buffers). **`docker ps`
  is asked `--format '{{json .}}'`**, one object per line (`--format json` is the same on a new Docker and
  `{{json .}}` also works on old ones). `parse.ts` also reads `compose ls`
  (an array), `compose ps` (an array before Compose 2.21, a line each
  since), `images`, `volume ls`, `network ls` and `system df`; a label list
  `a=b,c=d` whose values hold commas (Compose's `config_files`) is split at
  the next `key=`. An answer it cannot read is thrown naming the line.
  `index.ts` takes `ctx` first and `{ program?, cwd?, env?, signal? }`:
  `docker(ctx, args)`, `ping`, `ps({ all?, filters? })`, `composePs(project,
service?)` (by Compose's labels), `inspect(ids)` (count checked), `logs(id,
{ tail?, follow?, timestamps? })` (a `LineStream`, **stdout and stderr
  together**, since Docker writes a container's stderr to its own: it runs
  docker's resolved path as `/bin/sh -c 'exec "$0" "$@" 2>&1'`, the argv as
  arguments), `act(start|stop|restart|pause|unpause|kill, ids)`, `remove(ids,
{ force?, volumes? })`, `composeProjects`, `composeServices`,
  `composeAct(start|stop|restart, target)`, `composeRebuild(target)` (`up
--detach --build`), `composeDown(target, { volumes? })` with `target`
  `{ project, configFiles?, workingDir?, service? }` (`-p`, `--project-directory`,
  `-f`: stop, start, restart and down need no files, rebuild does),
  `images`, `volumes`, `networks`, `diskUsage`, `prune(containers|images|
volumes|networks)`. **A failure** Docker words is a `DockerError`
  (`refusal.kind` `daemon`, `gone`, `stopped`, `paused`; the daemon's message
  is `Docker is not answering: <Docker's line>`), a missing program
  `std/exec`'s `ProgramUnavailable`, anything else an `ExecError`. The hosts
  provide it (`parts/runner.ts`); a `ui` part has no `std/docker` (it needs
  Node). Tests: `test/extensionApi/stdDocker.test.ts` against a `docker` that
  is a script (every call's argv, every parse, a missing daemon, a gone
  container, a missing docker, a log follow cancelled). **Not checked against
  a real daemon**: the exact `--format` fields of the Docker
  versions in use, `compose ps`'s line format across Compose versions.
- **`std/log`**: `logger(ctx, { level, scope })` with `debug`, `info`,
  `warn`, `error` and `child(scope)` (scopes joined with `/`). A line is
  `<level> [<scope>] <text>` and each detail (an `Error` whole with its
  causes, else JSON); below the level (`info` by default) nothing is
  written. `debug` and `info` go to `ctx.log.info`, `warn` and `error` to
  `ctx.log.error`. The threshold is an option, not a setting: an
  extension that wants one declares it.
- **Checked** (`test/extensionApi/`): the modules compile alone with
  ES2022 and no types, as bundler and nodenext, and the sample's `ui` and
  `toolchain` parts use them with no Node types (`devhubApi.test.ts`);
  `stdPlace.test.ts` bundles a part with esbuild and runs it on DevHub's
  Electron as Node 24 under `--permission --allow-child-process
--allow-fs-read=…`, here and over the fake ssh (whose login environment
  it sees): a missing program's sentence, cancellation, a settled burst,
  and a linked worktree's git directory refused by name; a poll where the
  watch gives nothing, a watch that cannot be armed or fails, and the
  settling are `stdWatch.test.ts`'s, over ports that misbehave on cue.

**Third-party libraries** remain the extension's business: an npm
dependency, a git dependency included, pinned in the extension's own
lockfile and bundled into its part's file. DevHub depends on none of
them, and never installs one.

### The page

**Where.** A page has one placement: a pane of its own, a page of its
Workspace's layout tree (`docs/decisions/layout.md`), beside the
Workspace's terminals, Agents and Editor windows. Its subject is the
extension: one page per extension in a Workspace. It is not owned by its
place: it has one live place, and any other place of it is a dimmed
placeholder that takes it back when focused.

The page is the command `show_page:<owner/repo>` (or an Editor
extension's `:{Ex}` with no arguments): it focuses the place the page
has, or, with none, opens it right of the focused pane, with the keys.
Closing its pane (`pane close`, `:q` is the Editor's) closes the page
(`page.onDidClose`): what was drawn goes with it. Its part runs on, and the
command, or the pane picker, opens a new page of it (`onOpen`). While
it is open, what it draws stays as it is: in another tab, or with another
Workspace on screen, it is hidden and takes no input, and a web frame keeps
its document (its scroll, what is typed in it), whose scripts run on, so a
timer of its own is the frame's to stop: its document says that it is off
screen as a tab's does in a browser (`document.hidden`, `visibilitychange`;
[Web frames](#web-frames-the-wire)). It is gone with the page, with DevHub, and when the Workspace closes:
what the person typed or chose and must not lose is kept by the part or in
the frame's own storage. `devhub --tell command list` names the command, and `run` refuses it,
saying that it moves the person's keys. There is no default key and no manifest chord:
the person binds the command in `[[keybindings]]` (`docs/keybindings.md`).

`onDidShow`/`onDidHide` tell the part when its pane is on screen (to
follow or poll only then); `page.setBadge` is kept for the part, and
drawn where the page's pane is named.

**What.** The `ui` part sends whole trees (`page.render(tree)`), and the
page diffs them. A node is data: its actions are names that come back as
`page.onAction(name, item)`, never closures or HTML. The components, in VS Code's look:

| Component                                      | Is                                                                                                                                                                                                          | VS Code's counterpart        |
| ---------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------- |
| `toolbar`                                      | buttons with key hints                                                                                                                                                                                      | a view's title actions       |
| `list`                                         | rows `{ id, label, description, icon, badge, tone, children?, collapsed?, actions?, menu? }`, `sections` with sticky headings                                                                               | a tree view, Explorer's look |
| `empty`                                        | what an area is without: a message with buttons; `state: "waiting"` (a wait, no buttons) or `"failure"`; `title` over the message                                                                           | `viewsWelcome`               |
| `form`                                         | `text`, `number`, `select`, `checkbox`, `button`                                                                                                                                                            | a webview form               |
| `table`                                        | columns and rows, sortable                                                                                                                                                                                  | —                            |
| `markdown`, `text`, `badge`, `progress`, `kbd` | as named                                                                                                                                                                                                    | —                            |
| `split`                                        | two panes, sized                                                                                                                                                                                            | a panel beside a view        |
| `codeView`                                     | a read-only file or range of one, drawn by DevHub's Monaco ([Code in a page](#code-in-a-page))                                                                                                              | a read-only editor           |
| `diffView`                                     | a read-only diff, inline (one column, the change drawn in place, both line numbers) or side by side; line marks in a column before the numbers; comment threads and a composer as view zones in the UI font | the diff editor              |
| `frame`                                        | a web frame (below)                                                                                                                                                                                         | a webview                    |

**Keys.** A page's keys are the page's own, with the pure model in
`page/extensionPage/model.ts`:

- `j k gg G <C-d> <C-u>` and counts move the focused row (`page/rowKeys.ts`,
  the same in every list, the file tree's too);
- `/` filters;
- `<CR>`/`o` activate, and `za`, `l` and `h` open and close;
- `m` and `<S-F10>` open the row's menu (the quick pick);
- `g?` lists the keys, from the tables they are read by;
- a row's `actions` bind their keys;
- `<Tab>`/`<S-Tab>` move between the regions;
- `i` enters a field, and `<Esc>` leaves it;
- in a `codeView` or `diffView`, the Editor's own keys, read-only
  ([Code in a page](#code-in-a-page));
- `CTRL-W`, `:` and `q` are free for the page's actions: there is no
  Editor around it, and the panes' keys are DevHub's `Cmd+Q` chords.

An extension's keys may not take `<Esc>` (it leaves a field and a
filter). The registry's checks apply to a page's keymap too: no key
twice, prefix free.

**Web frames.** A `frame` is a sandboxed iframe
(`sandbox="allow-scripts allow-same-origin allow-forms"`, a CSP with no
network) loading `devhub-frame://<frame id>/<path>`: its origin is its own token's,
never its page's, so it cannot reach the page, and its own scripts are of
its origin, so what they throw reaches its error listeners in their own
words (in an opaque origin every file is another origin's, and Chromium
says only "Script error." and drops the rejections). Main's protocol handler asks
the page for each resource. The page asks the UI host, which
reads the extension's `page/`, or asks the part that served a directory
(`frame.serve(dir)` from a `machine` or `toolchain` part: Pahcer's
downloaded visualizer). The bytes travel the port mesh, never main's file
reads.

A `<form>` in a frame works as far as its script: its `submit` event fires,
from the button and from `<CR>` in a field, and what it does is what the
frame's script does with it (`devhub.post`). DevHub sends a form nowhere,
the frame's own files included: the frame's policy has `form-action 'none'`,
so a `submit` no script handles (`preventDefault`) ends in a refusal on the
frame's console and nothing else.

DevHub prepends a frame script to each HTML file. It:

- gives the theme's CSS variables;
- carries `frame.post`/`onMessage`;
- says that the frame is off screen as a browser says it of a tab:
  `document.hidden` (and `document.visibilityState`) is the state, and
  `visibilitychange` on `document` the event. A frame lives as long as its
  page is open, so it is not loaded again when the person comes back to it:
  what it polls or draws by a timer stops while it is hidden and is made
  fresh when it is shown. It cannot have the keys then: `window.focus()`
  gives them back to what had them. The UI parts' own motion stops by itself;
- gives the keys back to the page on `<Esc><Esc>`. While focused, the
  frame takes every other key;
- says to the page every error the frame's scripts throw or reject and do
  not handle themselves (`preventDefault` on the `error` or
  `unhandledrejection` event is how a frame says it did), with its stack,
  which DevHub shows over the frame.

#### Drawing a page, and its surfaces

- **The messages** (`src/ipc/extensionBroker.ts`). A page's _surface_ is
  its Workspace's page host: the peer `{ kind: "pageHost", workspace }`
  with a port of its own to the UI host (`startPageHostPages`, main's
  `ExtensionHosts.attachSide`, made again when the UI host restarts). The
  surface → the broker: `page/open` (`{ extension, surfacePage }`, a long wait:
  a part starting) and `page/event` (`action` with `name` and `item`,
  `show`, `hide`, `close`). The broker → the surface: `page/render`,
  `page/badge`, `page/notices`, `page/reveal`, and `page/failed` (`onOpen`
  failed before anything was drawn: the page's place says why, with 再試行).
  The broker → main: `ext/host` (a part's host not there yet: answered once
  it is up, or with why it is not coming, which is then the part's failure),
  `ext/workspace` (a Workspace's facts, `WorkspaceInfo`, for
  `pages.open`, whether or not its Editor page is open).
- **The broker** (`extensionHost/broker/pages.ts`, `BrokerPages`, served
  with `serve`/`publish`). A page is keyed by its surface's port and the
  surface's id; the part sees an id of the broker's (`p<n>`). Each open page
  is sent to every `pages.onOpen` registration of its extension once, so a
  part that starts again is told every page still open. `page.onAction`,
  `onDidShow`, `onDidHide`, `onDidClose` are one page's: `publish`'s filter
  gets the subscription's `id`. A page on screen when `onDidShow`
  is subscribed hears `show` at once. A part may touch only its own
  extension's pages. A surface's port closing closes its pages
  (`page.close`). A page host hears the UI host's state
  (`onExtensionHostState`) and, told `down`, draws every page of it as
  failed; 再試行 on one asks for the port again (`startPageHostPages`).
- **The page renderer** (`editor/page/extensionPage/`). `model.ts`, pure:
  the regions, the region with the keys, each list's focus, filter and
  opened rows, kept across a new tree by node and row id (the tree diff: a
  gone row's focus goes to the row now at its place; a row's open state is
  the person's until the part changes its `collapsed`; a changed `focus` is
  the part's move). Keys as "The page" says; `<CR>`/`o` on a row with
  children opens or closes it, on any other row is the action `activate`
  (`onAction("activate", { node, row })`); a row's and the list's
  `actions` bind their keys first (several keys, as `]c`, are a sequence).
  `surface.ts`: `PageSurface`/`ExtensionPage` on the port (open again on a
  new port), status "Starting…" until the part renders, or the refusal.
  `Page.tsx` draws each region by its component (a `list` in Explorer's
  look, the UI font). What the keys act on is marked only while the page
  has them (`watchKeys`); a press of a button of the page brings them.
- **Heights.** The regions stand one under another; a `list` that is the
  page's last takes the room left, one with regions after it is as tall as
  its rows. Too tall for the page, a list's rows scroll, down to eight of
  them; then the page scrolls. A row too narrow for its words cuts its
  `description` first, then its `label`.
- **Keys refused.** An action's key may never be `<Esc>`: such an action is
  not bound and the page says so (`refusedActions`).

#### Lists: sections and rows

- **Sections.** `listRows` (`model.ts`) turns each `ListSection` into a
  heading row (id `§` + the section's id, its title, badge and
  `collapsed`) with the section's rows as children, so the focus, the
  person's open and closed sections, the filter (a heading stays while a
  row under it matches) and the tree diff are the rows' own. A section's
  rows stand at the heading's depth (no indent); `isHeading`/`VisibleRow.heading`
  tell them apart. A heading is sticky (`position: sticky`), takes `<CR>`,
  `za`, `l` and `h` as a parent does, is never the `activate` action, has no
  actions or menu, and `h` on a row of a section goes to its heading.
- **`ask`.** A `PageEffect`, `{ type: "ask", question }`: a `QuickPickQuestion`
  is a title and `Choice`s (`label`, `detail`, `unavailable`, and the
  `effect` taking it does). The surface puts it in DevHub's quick pick
  (`ExtensionPage#ask`; `title` is the extension, the question line the
  row's label, `Keys`, or the select's label), keeps the page's keys
  waiting meanwhile (`ExtensionPage.asking`) and does the chosen
  choice's effect; cancel and an `unavailable` row do nothing. The surface's
  `ask` is `PageHostBridge.askPage` (`PAGE_HOST_PAGE_CALLS`, answered in
  `appController` through the shell's picker), checked by
  `quickPickRequest` (`ipc/quickPick.ts`), which carries `unavailable`.
- **Row menu.** `m` and `<S-F10>` on a row with a `menu`: one choice per
  entry; a `disabled` entry is `unavailable` with its reason; the others run
  `onAction(entry.action, { node, row })`. A row with no menu: the bell.
- **`toolbar` and `empty`** (`Toolbar.tsx`; `stripItems`, `stripKey`). The
  buttons and selects (a toolbar's text is only drawn; an `empty`'s buttons)
  are one _strip_: the region takes the keys when it has one, `h`/`l` (or the
  arrows) move between them, `<CR>`/`<Space>`/`o` press, `ExtensionPageState.strips`
  holds the index. A button's `key` (and a select's) is bound **wherever the
  page has the keys**, after the focused row's and list's actions
  (`bindings`): a view's title actions. A button is `onAction(action, { node })`
  (`node` only if the toolbar has an `id`); a disabled one does nothing and
  says why in its tooltip. A select asks its options in the quick pick and
  reports `onAction(select.id, { node, field: { id, value } })`. `<Esc>`
  is refused as a toolbar key as for a list
  (`refusedActions`).
- **`g?`.** The quick pick of the focused region's keys: the part's first
  (taking one runs it), then DevHub's, each with its keys as the detail.

#### Splits, forms and tables

- **Splits.** `leaves(regions)` (`model.ts`) flattens a `split`'s panes into
  the nodes that are drawn whole; a pane's key is its split's, `/`, its id
  or `#index` (`childKey`: `#0/#1/files`), and every per-node state (lists,
  strips, forms, tables, the region with the keys, `<Tab>`) is keyed by it. A
  `split` draws its panes by `size` (flex shares) side by side
  (`horizontal`) or stacked (`vertical`) and takes no keys itself.
- **`form`** (`formModel.ts`, `Form.tsx`; `ExtensionPageState.forms`). `j k gg G <C-d>
<C-u>` move between fields; `i`, `a` or `<CR>` enter a text or number field (effect
  `field`: the view gives its real input the keys, class `PAGE_INPUT`, which
  the page host's listener leaves alone, as the filter's) and
  `<Esc>` leaves it (`<CR>` too in a one-line field; in a `multiline` one
  `<CR>` is a newline); a checkbox toggles on `<Space>`, `<CR>` or `i`; a
  select asks its options in the quick pick; a button presses on `<CR>` or
  `<Space>`, and its `key` is bound wherever the page has the keys (a
  disabled one does nothing and says why in its tooltip). A change is
  reported **on leaving a field**, not per key, as
  `onAction(form.change, { node, field: { id, value } })`
  ("What the person writes" in [Splits, forms and tables](#splits-forms-and-tables)); the person's
  value is drawn (`shown`) until the part renders again, which is the
  part's word. A number outside `min`/`max` is brought inside; one that is
  not a number is dropped on leaving, with the bell. A field's `error` is
  drawn under it (`role="alert"`, `aria-describedby`). A click on a field is
  `<CR>` on it. The button keys are checked as a toolbar's (`refusedActions`).
- **What the person writes** (`draft.ts`,
  `tellWritten` in `model.ts`): a form field's text and a diff's comment are
  the page's drafts, and one rule tells the part of them. Anything the person
  does next (`<Esc>`, a press or a key elsewhere on the page, a blur), the
  page going out of sight or closing, and a render that takes the field away
  tell the change first, then do what was asked; so an action never goes
  without the text written before it. Cancelling a comment tells no change.
  A changed `value` of the part's replaces the draft unless the person is in
  the middle of writing. While the part cannot hear (the UI host is gone, or
  its part has not drawn the page yet), an action is not taken: the person is
  told so, and what was written stays in its field and is drawn again with
  the page.
- **`table`** (`tableModel.ts`, `Table.tsx`; `ExtensionPageState.tables`). `j k gg G
<C-d> <C-u>` and counts move the focused row (kept by id across a new
  tree, as a list's); `h`/`l` the column; `s` sorts by it: ascending, then
  descending, then as the part gave the rows (a click on a sortable
  heading is the same; `aria-sort`); `<CR>`/`o` is `activate`
  (`{ node, row }`, a double-click too); a row's `actions` bind their keys.
  The sort is the person's and local, with no action; the part's own `sort`
  is where the table starts and what it becomes when the part changes it.
  The order is `tableModel`'s own (`std/pages/tableOrder.ts`).
- **Display** (`Display.tsx`). `markdown` is `react-markdown` with GFM and
  `skipHtml`; a link is drawn but not followed (a click would navigate the
  renderer), an image is its alt text, only code is monospace; `text` and
  `badge` take the `tone` roles, drawn in one table's colours wherever a page
  has a tone (`tone.ts`: a row, a table's row, a toolbar's text, a mark);
  `progress` is a `progressbar` (a slide
  when `value` is absent, still under reduced motion); `kbd` draws each key
  of `keys` as a keycap, written as every key DevHub shows is
  (`displayKeys`, `model/keyNotation.ts`: `<C-d>` is `⌃D` on the Mac and
  `Ctrl+D` off it, `<CR>` `↩` and `Enter`), which a toolbar's and a form
  button's tooltip use too.

#### Code and diff views

- **The views** (`editor/page/extensionPage/`). `CodeView.tsx` and
  `DiffView.tsx`, loaded lazily by `Page.tsx`, with what they share in
  `viewParts.tsx`: the
  Editor's Monaco read-only (`editorOptions` with folding, wrapping and the
  line highlight off, scrollbars shown), each model a `devhub-view:` URI of
  its own, made once per drawn view and given new text only when it
  changed (a part draws its whole tree often), disposed with the view.
  The text is the part's (`{ text }`); the language is the node's, else
  plain text. A `codeView`'s
  `lines` shows that range, numbered from its first line (`codeText`).
- **The merged model** (`diffModel.ts`, pure): `mergeDiff(old, new)` is
  Myers' line diff (the common head and tail first), the removed lines of a
  change before the added; each `MergedLine` has `text`, `kind`
  (`same`/`removed`/`added`) and its `old`/`new` numbers. The view's line
  `n` is `lines[n - 1]`; `viewLineOf(lines, line, side)` places a part's line
  (a mark, a thread, the composer); `bothNumbers` is the gutter's label
  (Monaco's `lineNumbers` as a function), so a copy never has a number.
  An action is given both numbers from these lines.
- **Inline**: the grounds are whole-line decorations (`devhub-view-added`,
  `devhub-view-removed`, the gutter too) in the roles
  `diffEditor.insertedLineBackground`/`removedLineBackground`
  (`editorRoles.ts`, `themes.md`; the page properties
  `--devhub-editor-diff-inserted`/`-removed`). **Side by side**: Monaco's
  `createDiffEditor` (no feature module of its own: the diff is the editor
  worker's), with
  `renderSideBySide`, no inline fallback, no indicators or revert icons, no
  hidden regions; each side has its own numbers, marks and zones, and the
  theme's `diffEditor.*` colours.
- **Marks**: Monaco's glyph margin, before the numbers, on when the node has
  marks; a class per glyph and tone in one `<style>` (`markClass`); a
  mark's `hover` is the editor's tooltip on its glyph.
- **Threads and the composer** are view zones (`Zones`: a React portal per
  zone, as tall as its content by a `ResizeObserver`), in the UI font, a
  filled box with no side bar. Monaco leaves a press in a zone alone (no
  `suppressMouseDown`). A thread's actions are buttons,
  `onAction(name, { node, row: thread.id })`. The composer is a `PAGE_INPUT`
  textarea: it takes the keys when a new composer id comes (its zone
  scrolled into sight first: Monaco draws only the zones in sight) and on
  `i` in the view (effect `compose`); its text is reported as a form field's is
  ("What the person writes" in [Splits, forms and tables](#splits-forms-and-tables)), as
  `onAction(change, { node, field })`; the `field`
  page place's `field:submit` (`docs/keybindings.md` "Places": `<D-CR>` on
  the Mac, `<C-CR>` on Windows and Linux, the person's to change: a field
  DevHub draws is DevHub's UI, so its key is a row of the one table)
  or the submit's key submit (the text reported first), the
  cancel's key cancels, each with `{ node, field }`; its keys never reach
  Monaco's keybinding service (a native listener stops them).
- **Keys** (`model.ts`): a view region takes the keys by `<Tab>`; in it
  `<D-c>` is the effect `copy` (the mouse's selection, through
  `ExtensionPage.attachView`'s `PageView.selectedText`, to
  `PageSurface.writeClipboard`), and every other key is the view mode's
  ("A view's keys: the view mode"). The page host takes keys in the capture
  phase, so a view's Monaco, focused by a click, never hears one.
- **The theme** (`monaco/theme.ts`): `wearEditorTheme` gives the document
  Monaco's theme, the root's properties and the font (`useEditorTheme` for
  the views), from main's `onEditorTheme`: one for every Editor and every
  page of the window.
- **Sizing**: a view's region and Monaco's host are sized by the page
  (`flex: 1 1 0`, `overflow: hidden`), never by Monaco's own size, and a
  zone is laid out on the frame after its content resized: either way round
  Chromium says "ResizeObserver loop".

#### A page is a pane

A page is a pane of the layout tree (`docs/decisions/layout.md`), its
subject the extension: `show_page:<owner/repo>` (or an Editor extension's
`:{Ex}`) opens it right of the focused pane, or shows the one there is,
and it closes as any pane does (`main/pane/extensionPages.ts`,
`TreeLayout.show`, `shell/pageHost/PageHostPages.tsx` `ExtensionPageFrame`). The keys
in it are the page's own, `CTRL-W`, `:` and `q` included. The setting
`[extensions."owner/repo"] page` and the manifest's `page.placement` are
refused, naming the fix.

#### A view's keys: the view mode

- **The mode** (`core/view/mode.ts`): `viewRegistry(builtins, actions)`
  is the built-in registry reshaped, one per set of actions (memoized by
  their JSON, as a part draws its whole tree often). Every built-in action,
  alias and operator is in one of its lists (kept, changing, dropped); one
  in none throws, so a new entry is classified when it lands. **Kept**:
  every motion and text object, `y` (and `Y`, visual `Y`), visual `*`/`#`,
  `v V <C-v> o O gv gn gN`, the scroll keys, `m`, `<C-o>` and `<C-i>`
  (not `<Tab>`, the page's), `<C-l>`, `<D-a>`, `<C-n>`/`<C-p>`, `<D-f>`
  (visual mode's search; normal mode's live grep key, `pickGrep`, searches
  the view, which has no pickers).
  **Changing** entries keep their keys and shape (an operator still takes
  its motion, `r` its character, `cs` stays beside `c`) and only say
  `E21: 読み取り専用のため変更できません`, leaving visual mode; a
  changing alias (`x s S C D X <Del>`, visual `u U ~`, `<D-v>`) becomes
  such an action, never a re-fed key. **Dropped**, a beep: folds, windows,
  buffers, tabs, the language servers, macros, `:`, `<D-s>`, the pickers,
  `<D-c>` (the
  page's) and the cursors after the first. A yank with no register named
  goes to the clipboard too (`Registers.toClipboard`): a view has no put.
- **Read-only, not a session buffer.** A view is not a `BufferEntry` (a
  page has no Editor session). Its engine is made with `createEngine({ readOnly: true })`
  (`ExecutorServices.readOnly`), which makes `ChangeContext.modifiable` false,
  so a change past the lists is refused with E21 as well.
- **The page's actions** (`checkViewActions`, pure, shared by the registry
  and `g?`): a key in the Editor's notation (`<Space>` is `" "`), not
  `g?` or `<Tab>` (the page's), clashing (equal, or a prefix either way)
  with no key the view mode binds in the modes it binds unless named in
  `overrides`, an override naming a key the view binds, and not an earlier
  action's. It binds in normal and visual mode, in normal mode alone when
  its first key is the grammar's in visual mode (`i`, `a`; a register or a
  count in neither: refused). Bound, it takes every changing binding equal,
  under or over its key (`c` takes `cs` and `cS`), an override removes the
  view's key, and a kept alias that would type a taken key goes. Run, it
  ends visual mode and hands the port (`viewPort`, an engine `StateRef`)
  the primary cursor and the visual range (start before end, inclusive; a
  line selection from column 1 to the last character). Refused actions are said in the view's
  region (`ViewRefused`) and in `g?` as unavailable, with why.
- **The keys** (`model.ts`): a focused view takes every key before the
  page's count, pending keys and bindings, so counts, `g`, `z` and `]` are
  its engine's, but `<Tab>`/`<S-Tab>` (regions) and `<D-c>` (the selection
  as drawn); the toolbar's keys do not reach into a view. The
  `PageEffect` `view` carries the key to the drawn view's `PageView.key`,
  which answers `done` or `beep`; `q`, no macro here, is free
  for the page's actions. `helpQuestion(state, viewChoices)` lists a view's
  actions (an override marked "overrides Vim's e"), its kept keys, then
  `<D-c>` and `<Tab>`.
- **The engine over a view** (`page/extensionPage/viewKeys.ts`, `ViewKeys`):
  one engine per side over the view's Monaco (`MonacoBuffer` with its own
  negative buffer id, `MonacoView`, so the block caret and visual
  selections are the Editor's), its own registers, the clipboard the page's;
  made again (the cursor kept) only when the node's actions change. An
  action comes back as `onAction(name, { node, view })` in the view's
  lines: an inline diff's with the `MergedLine`'s `old`/`new`, a side by
  side diff's with `side` and that side's number, a ranged `codeView`'s
  counted from the range's first line (line 1). The composer is entered by
  `i`, `a`, `I` and `A` (bound as actions after the node's, so a node's own
  action on one wins; `o`/`O` stay visual mode's). Side by side, the new
  side has the keys first and `CTRL-W h`/`l` (`<C-h>`, `<Left>`, …) move
  them. A click or drag is the engine's cursor
  or visual selection (`listenMouse`, the first cursor alone), and a press
  gives the view the page's keys (`ExtensionPage.clickView`, the model's
  `clickView`). New text from the part (a file read again) puts the cursor
  back inside it.
- **Under the view** (`viewParts.tsx`): `ViewLine`, the line `/` and `?`
  wait for — the one command line (`docs/keybindings.md` "Where it is
  typed"), run in the view's engine (`ViewKeys.lineContext`); left, the
  keys go back to what had them — else the engine's last word (`E21`, a
  pattern not found); `ViewRefused`.
- **The carets** are `monaco/view.css`'s (imported by `view.ts`), the
  Editor's and a view's alike: filled in the one view that has the keys
  (`MonacoView.showKeys`), hollow in every other, the other side of a
  comparison included.

### Code in a page

**Extensions never bundle Monaco.** Code is shown by the page API's two
components, `codeView` and `diffView`, declared as data like every other
node: the text, the language, the range, the marks and the threads. DevHub renders them with
the Editor's own Monaco bundle (`src/editor/monaco/load.ts`), its theme
(`editorRoles`), its fonts and editor.md's modern-editor chrome, in the
window's own document, never an iframe and never an extension's copy.

- **`codeView`**: one read-only model, Monarch's colouring, the Editor's
  line numbers, folding off.
- **`diffView` inline**: one read-only model of the merged lines
  (unchanged, deleted and added, in order), each line carrying its old and
  new numbers. The added and deleted grounds are Monaco decorations in the
  theme's diff roles, and the gutter shows both numbers. A synthesized
  model, not Monaco's diff editor, because the cursor must stand on a
  deleted line to comment on it.
- **`diffView` side by side**: Monaco's diff editor with two read-only
  models, the engine on the focused side, `CTRL-W h`/`CTRL-W l` between
  them.

**Read-only Vim in a view.** A view's model is a buffer of the Editor's
engine in a read-only view mode (`core/view/mode.ts`, an engine made with
`CreateEngine.readOnly`, not a session buffer: "A view's keys: the view mode"):

- **Kept**: motions and counts, `/` `?` `n` `N` `*` `#`, `gg` `G`
  `{n}G`, `<C-d>` `<C-u>` `<C-f>` `<C-b>` `<C-e>` `<C-y>`
  `zt` `zz` `zb`, visual `v` `V`
  `<C-v>` and `y` (into the register store and the clipboard), marks
  `m{a-z}` `'` `` ` `` and the jump list, `<Esc>`.
- **Not bound**: every command that changes text. Their keys are free for
  the page's actions on that view; one no action takes says
  `E21: 読み取り専用のため変更できません`, as Vim does.
- **The page's actions** bind keys through the page's keymap, checked by
  the registry against the view mode's keys: free keys only, unless the
  action names a view key it overrides (`overrides: ["e"]`), which `g?`
  then lists. The action gets the cursor and the visual range in the
  view's own lines (a `diffView`'s with both numbers and the side).
- **The Editor and back.** A view knows its file and line, so the page
  can open the Editor there (`editor.open(file, { at, reveal })`) and the
  Editor can come back (the command line's "Review: Open Current File", or the person's binding of
  `show_page:statiolake/review-relay`), each side keeping its
  own position.

#### The UI parts

A page in a web frame is drawn with DevHub's own parts: the same controls,
rows, menus, marks, states, icons, keys and motion, on DevHub's tokens. It
takes them by linking two files, which DevHub serves on the frame's own
origin; one that links neither is the extension's to draw.

```html
<link rel="stylesheet" href="/.devhub/parts.css" />
<script type="module" src="page.js"></script>
```

```js
// page.js: importing it is what installs the keys, the menus and the elements.
import { arrive, leave } from "/.devhub/parts.js";
```

A bundler leaves that path alone (`external: ["/.devhub/*"]` in esbuild). No
framework is needed and any may be used: a part is a class, an ARIA role or
an element with attributes. `packages/extension-api/examples/parts/` is an
extension whose page shows every one of them, in every state; copy from it.

**What a page writes**, each class prefixed `dh-`:

| Part              | Write                                                                                                                                                                                                                                                                                                                   |
| ----------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Button            | `<button class="dh-button">`; `data-kind`: `primary`, `quiet`, `destructive`; `data-size="small"`. Busy: a `dh-button-glyph` in it holding the words and a `dh-spinner`, and `data-busy` on the button while it works: its width stays                                                                                  |
| Icon button       | `<button class="dh-icon-button" title="…" aria-label="…">` holding a `dh-icon`; `data-size="small"`; on: `aria-pressed="true"`                                                                                                                                                                                          |
| Icon              | `<span class="dh-icon dh-icon-refresh" aria-hidden="true">`: any codicon by VS Code's name                                                                                                                                                                                                                              |
| Segmented control | `<div class="dh-segmented" role="radiogroup" aria-label="…">` of `<button class="dh-button" role="radio" aria-checked="…">`                                                                                                                                                                                             |
| Field             | `<input class="dh-field">`, `<textarea class="dh-field" data-size="panel">`; wrong: `aria-invalid="true"` and `<p class="dh-field-note" data-tone="error">` under it. A box round a bare input and something else: `class="dh-field dh-field-box"`                                                                      |
| Select            | `<select class="dh-select">`                                                                                                                                                                                                                                                                                            |
| Checkbox, switch  | `<input type="checkbox" class="dh-checkbox">`; `<input type="checkbox" class="dh-switch" role="switch">` for a setting that takes effect at once                                                                                                                                                                        |
| List              | `<div class="dh-list" role="listbox">` of `<div class="dh-row" role="option">`: `aria-selected="true"`, and `data-current` where the keys are. In a row: `dh-row-glyph`, `dh-row-text` holding `dh-row-title` (and `dh-row-subtitle`, with `data-lines="2"` on the row), `dh-path` of `dh-path-head` and `dh-path-tail` |
| Tree              | `role="tree"`, `role="treeitem"` (`aria-expanded`) holding its `dh-row` first and a `role="group"` of its children; a row's `style="--dh-level: 1"` indents it; `<span class="dh-twisty">`, with `data-leaf` where nothing opens                                                                                        |
| Anything pressed  | `class="dh-hit"` on what no part above is                                                                                                                                                                                                                                                                               |
| Tabs in a page    | `<div class="dh-tabs" role="tablist">` of `<div class="dh-tab">` (`data-current`) holding `<button class="dh-tab-name" role="tab"><span class="dh-tab-title">` and, where it closes, a small icon button `dh-tab-close`. Along the page's top edge, leave `--dh-handle-span` clear at its end for the pane's handle     |
| Toolbar           | `<div class="dh-toolbar" role="toolbar">` of quiet buttons, selects and `<span class="dh-toolbar-text">`; it wraps when narrow                                                                                                                                                                                          |
| Menu              | `<button popovertarget="more">` and `<div id="more" class="dh-float dh-menu" popover role="menu">` of `<button class="dh-row" role="menuitem">`; `menuitemcheckbox` with `aria-checked` and a `dh-row-glyph dh-menu-check`; `<div class="dh-menu-intro">`, `<hr>`                                                       |
| Popover           | `<div id="…" class="dh-float" data-shape="panel" popover>` of `dh-float-section`s; `<pre class="dh-float-code">`                                                                                                                                                                                                        |
| Dialog            | `<dialog class="dh-dialog">`, opened with `showModal()`: `dh-dialog-title`, `dh-dialog-question`, `dh-dialog-note`, and `<form method="dialog" class="dh-answers">` of buttons, the default last. For a question, ask DevHub instead (`ctx.ui.ask`, `input`, `pick`)                                                    |
| Marks             | `dh-badge` (`data-tone="attention"`), `dh-flag` (`data-tone`: `warning`, `danger`), `dh-count`, `<kbd class="dh-keycap">`, `dh-severity` with `dh-severity-error`, `dh-severity-warning`, `dh-severity-info` or `dh-severity-hint`, empty, before its words                                                             |
| Card              | `<div class="dh-card">`: a thing of its own in the flow (a comment between lines), with a ring and no shadow                                                                                                                                                                                                            |
| Place chip        | `<button class="dh-place-chip">`: an Agent or a place by name, pressed to go there. A `<dh-status>` or a `dh-icon` with `dh-place-chip-glyph`, `dh-place-chip-name`, and `dh-place-chip-sub` for a second word                                                                                                          |
| Progress          | `<div class="dh-progress" role="progressbar" aria-label="…">` holding `<div class="dh-progress-bar" style="width: 40%">`, or `data-indeterminate` on it                                                                                                                                                                 |
| Text              | `dh-message`, `dh-caption`, `dh-mono`; `dh-selectable` where words may be selected (nothing else can be); `dh-sr-only`                                                                                                                                                                                                  |

**Elements**, drawn by DevHub's own components:

| Element                                                       | What it is                                                                                                                                                                                        |
| ------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `<dh-status status="working">`                                | A state's mark, as an Agent's: `working`, `asking`, `idle`, `done`, `failed`, … `worded` draws its word; `word` and `why` say it otherwise. A change turns, as DevHub's                           |
| `<dh-wait label="…">`, `<dh-wait line label="…">`             | A wait in the middle of an area, or in a line. It says nothing until it has lasted a moment (`dh-wait`, `dh-wait-line`)                                                                           |
| `<dh-empty heading="…" message="…">`                          | Nothing to show, and why. Its children are what can be done: `<div class="dh-empty-actions dh-answers">` of buttons (it draws `dh-empty`, `dh-empty-glyph`, `dh-empty-title`, `dh-empty-message`) |
| `<dh-failure heading="…" message="…">`                        | A failure in the place of what failed; children as above                                                                                                                                          |
| `<dh-splitter for="side" min="140" max="480" aria-label="…">` | The border beside the element `for` names, dragged or moved by the arrows (`axis="column"` between two stacked, `end` when the element is after it). `dh-resize` has `detail.size`                |

`<dh-status>` draws `dh-status`, `dh-status-marks`, `dh-status-mark`,
`dh-status-was` and `dh-status-word`; the splitter is a `dh-splitter`.

**What the script does**, by the roles alone, so a page writes a role and
what a press does (`click`), and no key handler:

- the keys of a radio group, tabs, a toolbar, a menu, a listbox and a tree,
  each going round with Home and End its ends, and Tab stopping once in each;
  ↓ opens a button's menu (`aria-haspopup="menu"`); a field with `role="combobox"` and `aria-controls`
  moves the highlight of the list it names and Return takes it
  (`shell/accessibility/roleKeys.ts`, which every page of DevHub's own
  installs too). A key the page handles itself (`preventDefault`) is the page's;
- a menu takes the keys as it opens and closes as something is chosen, the
  keys going back to what opened it;
- `arrive(element)` and `leave(element)`: the motion of a row or a box that
  comes or goes. `leave` gives the animation (`undefined` where nothing
  is animated): remove the element when it has `finished`.

**Code a page draws itself** (a diff of its own, a listing) is in the
Editor's face, size, line and colours, all given from the first paint:
`font: var(--dh-code-size) / var(--dh-leading-code) var(--dh-font-mono)` on
`--dh-surface`, with `--dh-code-<name>` (`CODE_COLORS`, `model/palette.ts`):
`comment`, `keyword`, `string`, `number` (constants), `type`, `function`,
`variable`, `property`, `escape` (regular expressions), `tag`, `meta`,
`punctuation`; the diff's grounds `added-line`, `removed-line`, `added-text`,
`removed-text`; `line-number`, `line-number-current`, `current-line`,
`match`, `match-current` (a strong ground: its text is `--dh-surface`) and
`selection`. To show a file or a diff as the Editor does, a page draws no
frame: `codeView` and `diffView` are the Editor's own.

**Tokens** are `--dh-<name>`, those of `docs/design-language.md`: the grounds,
inks and lines, the severities and statuses, the space scale, radii, type,
heights, elevations and motion (`PART_TOKENS`, `frameParts/names.ts`). A page
draws its own things (a chart) with them, and never writes a colour or a size
of its own. The theme, Increase Contrast and reduced motion reach a frame as
they change, with nothing to do.

**A narrow pane is the ordinary case.** A pane is often 300 px wide. The
parts work there: a toolbar wraps, a row's words give way before its marks, a
menu or a popover stands where there is room and never past the frame's
edge, answers stack. A page's own areas are the page's: put them one over the
other under some width (`@media (width < 560px)` is the frame's own width).

**A contract.** The classes, elements, tokens and exports above are the
extension API's: one is taken away, or given another meaning, only with a new
`apiVersion`. What a part looks like is not: it changes with DevHub.

**One source.** Nothing is copied: `scripts/build-frame-parts.mjs` takes the
rules of the public classes out of DevHub's own sheets
(`shell/styles/macos.css`) and gives them their public names
(`frameParts/names.ts`), with the tokens they read, and has DevHub's
components draw the elements' HTML. A change to a primitive of DevHub's is a
change to the extensions' part. The build fails on a public name with no rule
and on a name of DevHub's left in. What only a frame needs (its ground, a
float on the platform's `popover`) is `frameParts/frame.css`. There is no
tooltip but `title`, and no notice but the page's (`setNotices`) and
`ctx.ui.notify`: those are DevHub's to draw.

#### Web frames: the wire

- **The wire.** `frames.serve(dir)` is a `call` that holds a subscription
  (`PartContext` makes one whose `frames.read` listener reads the file):
  the broker (`extensionHost/broker/frames.ts`, `BrokerFrames`) answers
  `{ served: "f<n>", path: "index.html" }`, the id the same for one
  extension, role, Workspace and directory every time, so a part started
  again serves the tree's id again. A `ui` part's
  `frames.serve` is refused (it has no files; its own frame is `{ page }`).
  The surface ↔ the broker (`ipc/extensionBroker.ts`): `frame/read`
  (`{ surfacePage, source, path }`, the bytes base64), `frame/message` from the
  surface, `frame/post` to it (`FrameSource`, `FrameReadParams`,
  `FrameMessageParams`); `frame.post` and `frame.onMessage` are
  `BrokerPages`', a message going to that page's subscriptions of that
  frame id alone.
- **Reads** (`extensionHost/frames.ts`, `readConfined`): the UI host reads
  `{ page }` under the extension's `page/`; a served file is read by the
  part's own process (`runner.ts` gives `PartContext` the reader), relative
  to its folder, under its `--permission` (so its `fs.read` must cover the
  directory). Both refuse an absolute path, `..`, a backslash, NUL and a
  symbolic link out of the directory (by `realpath`). A served id is read
  only for a page of the same extension in the Workspace whose part served
  it. A part stopped with its inactive Workspace is said ("… is stopped
  while its Workspace is inactive"), one not running is said; neither is
  waited on.
- **Main** (`main/shell/framesProtocol.ts`): `devhub-frame` is registered
  privileged (standard, secure, fetch, CORS) in `main.ts`;
  `installWebFrames(palette)` in `bootstrapShell.ts`. The page makes a
  random token (`crypto.randomUUID`) and registers it
  (`WEB_FRAME_CALLS.register`, `ipc/webFrames.ts`) before its
  iframe loads; main asks only that page (`onRead`, answered by
  `answer` from that page alone; an error after `READ_TIMEOUT_MS`), and an unknown
  token is a 404 saying the frame is closed and to open the page again
  (`FRAME_GONE`); a token unregistered (or its page gone) has what its
  origin stored cleared (`session.clearStorageData({ origin })`), as no
  frame will have that origin again. `EditorBridge.frames` and `PageHostBridge.frames`
  are the document's one half of that family; `PageSurface.useFrames(bridge)`
  answers main's reads. Main asks the document, which holds a surface per
  Workspace: the tokens are the document's, and one listener per bridge
  hands each read to the surface whose frame it is — never one answer per
  surface, where another Workspace's surface said the frame was gone
  before its own read the file. Every answer, a refusal too, carries `frameCsp`:
  `default-src 'none'`, scripts, styles, images, fonts and media from the
  frame's own token (plus inline, `wasm-unsafe-eval`, and `data:`/`blob:`
  images and media), **`connect-src` its own token** (a visualizer fetches
  its own `.wasm`: DevHub's bytes over the mesh, not the network),
  `frame-src`, `child-src`, `worker-src`, `object-src`, `form-action`,
  `base-uri` `'none'`; `nosniff`, `no-store`. `form-action 'none'` is what
  lets the sandbox have `allow-forms`: without that permission Chromium
  fires no `submit` at all, so a script that handles one never runs and
  nothing says why; with both, the event fires and no form is sent
  (measured in Chrome, by a button and by `<CR>` in a field). Checked in
  Electron: a host-source `devhub-frame://<token>` matches that token alone (another token's file is
  refused). A navigation of the frame is refused by
  `sendLinksToTheBrowser`'s `will-frame-navigate` guard (`isFrameOf`: only a
  token that page registered). The document's CSP has
  `frame-src devhub-frame:`.
- **The theme.** A frame has its page's appearance: what the page's own root
  is told of it (`themeNow`, `Frame.tsx`; `APPEARANCE_PROPERTIES`,
  `model/palette.ts`), given with the token (`register`), so the document's
  first paint is in it (`withFrameScript`), and posted at each change
  (`{ kind: "theme" }`), which the frame script sets on the frame's root with
  every transition off for that frame. So a page recolours at once with
  everything around it. It is `color-scheme`, `chrome`, `surface`, `primary`,
  `accent`, `accent-ink`, the severities, the Agent statuses, the Editor's
  colours for code, and the terminal's face, size and line. Each is
  the UI parts' token, `--dh-<name>`. A page
  that has a colour of its own per scheme says `light-dark(…, …)`: the
  scheme is the property `color-scheme`, which
  `@media (prefers-color-scheme)` does not follow.
- **The UI parts' files.** `/.devhub/` on a frame's origin is answered by
  main from `out/frame-parts/`, never by the extension's part, under the
  same policy as every file of the frame.
- **The frame script** (`FRAME_SCRIPT`, after the HTML's doctype, so the
  document keeps its mode): `devhub`
  is `{ post, onMessage }` alone; WebRTC's constructors are deleted (its
  traffic is outside CSP); the keys below. `frame.post`s before the
  document's `load` wait for it. Its `error` and `unhandledrejection`
  listeners send `{ kind: "error", text }` (the error's stack, or the
  message and its place) once the event's dispatch is over (a `setTimeout`
  0), unless a listener of the frame's called `preventDefault`.
- **Keys** (`Frame.tsx`, `model.ts`, `shell/window/keyboard.ts`): the keys
  a page is given (opened, shown by command, its pane chosen) are its
  current region's, and a frame's are the frame's own. So when the keyboard
  is placed on a page whose current region is a frame, it lands in the
  frame (`data-focus-home="frame"`), or, placed before the frame's document
  was loaded, as it is. From inside the page a frame's region is entered by
  `<CR>` on it or a click, never by `<Tab>` making it the current one, and
  `<Esc><Esc>` out of it leaves the keys on the page. The page a status item
  opens over itself (`statusPage`) keeps them too until its frame is
  entered: `<Esc>` there closes the card, and a frame would keep it. A
  press in a frame makes its pane the focused one, as by any press, by the
  rule for every frame DevHub draws (`frameFocused`,
  `docs/window-and-pages.md`, "A press in a frame"): the frame script says
  when its window gains the focus (`entered`) and when it loses it
  (`exited`). In the frame, a capture listener on
  `window`, ahead of the frame's own: `<Esc>` is the frame's, and a second
  `<Esc>` with no other key between goes back without reaching it
  (`ExtensionPage.takeKeys`, the page the frame is in). Every other key the
  page would see is the frame's while it has the focus. DevHub's own chords
  are not among them: main reads each key before the frame does. A key goes
  to the focused frame's widget, on Linux and on a Mac, and every widget of
  the window's `WebContents` asks that `WebContents` first
  (`before-input-event`); one main takes never reaches the frame, nor does
  its character. (Read in the source of Chromium and of Electron at the
  versions DevHub has; `test/app/extension-frame-keys.mjs` types them as X
  input.) What is typed right after `<D-q>:` is the command
  line's, not the frame's: main holds it until the document says it has the
  keys (`ShellWindow.documentToTakeKeys`), as over a browser page. One key
  is not the frame's: a letter typed after the keyboard was placed on the
  page and before it landed. Main holds it and types it again
  (`main/shell/heldKeys.ts`) with `sendInputEvent`, which reaches the
  window's main frame alone, so in a frame it is lost; a chord typed then
  still works.
- **The pointer** (`Frame.tsx`): the window around a frame hears no
  pointer over it, so the frame script sends `{ kind: "pointer", x, y }`
  on each move and the view says it as a `pointermove` over the iframe's
  element, in the window's coordinates: a pane's handle, asked for from
  the gap, goes as the pointer moves on into the frame.
- **A file that could not be had** is said over the frame ("This frame
  could not be read: …"), the broker's reason.
- **What the frame's scripts left unhandled** is said over the frame
  (`Frame.tsx`), each error in the order it came ("This frame's script
  failed and did not handle it: Error: … at …app.js:12:5"), one that comes
  again counted, until **Dismiss**; a new document of the frame starts
  with none.
- **Checked in Electron** (`test/extensionHost/extension-host-under-electron.mjs`):
  a page's `ui` part draws a frame of its `machine` part's
  served `vis/` (the part forked under `--permission` on a real host): the
  theme's variable, `devhub` with `post`/`onMessage` alone, `parent.document`
  refused, no `RTCPeerConnection`, its own `.wasm` instantiated by
  `WebAssembly.instantiateStreaming(fetch(…))` (`application/wasm`, its
  own origin, `wasm-unsafe-eval`), a
  file outside the directory a 404, another token's file and a local
  server refused by CSP, an image, a beacon and a navigation to that server
  never reaching it; `frame.post` answered; `<CR>` in, keys typed in it,
  `<Esc><Esc>` out, the second `<Esc>` not reaching it; an error its listener threw and a promise it rejected said
  over it with their stacks (`app.js:<line>:<column>`, not "Script
  error."), one it handled (`preventDefault`) not, and Dismiss clearing
  them. Electron's `sendInputEvent` reaches the page's main frame
  alone (the web frame is a frame of its own process), so the test types
  through DevTools' `Input.dispatchKeyEvent`, which goes to the focused
  frame as the keyboard does.

### Permissions, capabilities, the broker

**The trust boundary is the person naming a repository and a tag**, and
the lock pins the bytes. On top of that sit two different guards, and
DevHub says what each one is.

**Node's permission model, for `machine` and `toolchain` parts.** Its own
documentation says what it is: _"a 'seat belt' approach, which prevents
trusted code from unintentionally changing files or using resources that
access has not explicitly been granted to. It does not provide security
guarantees in the presence of malicious code."_ (nodejs.org/api,
"Permissions"). DevHub says the same and claims no sandbox for these
parts.

- Each such part process runs with `--permission` and, from its `node`
  list:
  - `--allow-fs-read`: its own directory, plus its `fs.read` (and the
    host program's entry point, which must be readable to start);
  - `--allow-fs-write`: its `fs.write`;
  - `--allow-child-process` when `exec` is not empty;
  - `--allow-worker` when the part declares `worker` (Workers are denied
    otherwise).

  `exec`'s list and `net` cannot be enforced by Node; both are shown to
  the person. Node's own caveats apply: symlinks are followed, and
  existing file descriptors bypass it.

- **What the flags do, checked.** `scripts/node-permission-probe.mjs`
  run under Electron 44's Node (24.23.0, `ELECTRON_RUN_AS_NODE=1`) and the
  delivered Node 24.22.3 answers the same on both, and
  `runtime/nodeProgram.test.ts` holds them to it:
  - `--permission` alone: reading and writing files, starting a program
    and starting a Worker are denied (`ERR_ACCESS_DENIED`);
    `process.permission` is defined. **The network is not**: a TCP connect
    is allowed. WebAssembly instantiates.
  - **There is no `--allow-net` on Node 24**: passing it ends the process
    (`bad option: --allow-net`, exit 9), so DevHub must never pass it;
    network access under Node 24 is unrestricted, and the manifest's `net`
    is shown, not enforced (it becomes a flag only on a Node that has one).
  - `--allow-fs-read=<dir>`: reads inside allowed, outside denied, writes
    still denied; **a symlink inside the directory that leads out of it is
    followed** (the documented caveat, confirmed).
  - `--allow-fs-write=<dir>`: writes inside allowed, outside denied.
  - `--allow-child-process`: a program starts. A Node it starts runs under
    the same model (its read of a denied file is denied), but any other
    program does not (`/bin/sh -c cat` reads the file): granting `exec`
    is granting what those programs can do. Node keeps a child Node
    under the model by its `NODE_OPTIONS` alone, which the part can take out
    with any program that starts another (`env -u NODE_OPTIONS node …`), so
    it is no guard against the part; `std/exec` does just that for every
    program. A part's own `spawn` and `fork` are left as Node makes them.
  - `--allow-worker`: Workers start.
- What the flags guard is the part's own place. They are not what keeps
  a remote part away from the Mac: the broker is.

**A `ui` part is sandboxed for real.** It is a Worker in a renderer with
`sandbox: true`, no Node and no network. It touches the Mac only through
capabilities.

**The page surface is sandboxed for real.** Components are data that
DevHub draws, and frames are sandboxed iframes, each of an origin of its
own (its token's), with no network.

#### The broker

Every `part/*` and `ext/*` message goes through the broker, in the UI
host on this Mac: DevHub's own code, never an extension's. For each call
it:

- **knows the caller by the port it came in on**: which Workspace's host,
  which place (this Mac, an SSH host, a container), and, from the host
  program, which extension and role;
- **checks the capability** against the manifest, the approval in the
  lock and, for a remote caller, the `hosts` grants in settings;
- **forwards** it to the part called, to the Editor page (the `ui` side),
  or to main (secrets, the clipboard, `host.*`);
- **logs** it ([The call log](#the-call-log)).

The caller's identity is only as good as its place. A host on an SSH
machine or in a container is DevHub's program, but anything with that
user's (or root's) access there can drive it, or a part in it, and send
whatever that host may send. So the broker trusts a remote host's word
about which part is calling only among the parts of that host, and the
unit of trust for a remote part is **the host**, not the part. That is
why the grants below are per host.

DevHub's own traffic, `doc/*` and `lsp/*` between the Editor page and a
host, is not brokered: its far end is DevHub's host program, and what it
can do is the LSP's, edits to its own Workspace's buffers, which the page
validates, shows and puts in undo. A compromised host gets no more through
it than through the files it already holds.

#### Capabilities

A part declares its capabilities in the manifest. Where it runs decides
how each is granted:

- **local**: a `ui` part, or a `machine` part when the machine is this
  Mac. These are as trusted as the extension the person named.
- **remote**: a part on an SSH host, and any `toolchain` part in a
  container, this Mac's Docker included. A container runs images and build
  scripts from elsewhere, and is as compromisable as an SSH host.

| Capability            | Gives                                                                                                                                                                                                                                                   | Local part  | Remote part    |
| --------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------- | -------------- |
| `ui.read`             | the active editor (file, language, version, selections, mode) while it shows a file of the Workspace's folder, the theme, its Workspace's facts; the Agents of the Workspaces it serves (`agents.beside`, `agents.list`: id and name)                   | at approval | at approval    |
| `ui.notify`, `ui.ask` | notifications; `ask`, `input`, `pick` in the quick pick                                                                                                                                                                                                 | at approval | at approval    |
| `page`                | draw its page (a `ui` part's)                                                                                                                                                                                                                           | at approval | —              |
| `editor.read`         | `documents`, `read`, `onDidChange` of the files of its Workspace's folder (a container's part: of its mounts), by where each really is                                                                                                                  | at approval | at approval    |
| `editor.write`        | `open`, `edit`, `decorations`, `diagnostics` of the same files, and `listBuffer` in its Workspace                                                                                                                                                       | at approval | at approval    |
| `terminal`            | start a program in a Workspace's terminal (`terminal.run`, a `layout.pane` line with a command or an Agent), where the part runs                                                                                                                        | at approval | at approval    |
| `layout`              | `layout.pane`: see and arrange its Workspace's panes (list, split, focus, move, zoom, close), as the person, the names of what is open included (a terminal's or a page's title, a file's name); giving a permission or answering a question is refused | at approval | at approval    |
| `languages`           | its own declared servers; also files outside the Workspace's folder that the person opens in these languages: its server and its hooks see their text                                                                                                   | at approval | at approval    |
| `clipboard.write`     | write the Mac's clipboard                                                                                                                                                                                                                               | at approval | at approval    |
| `browser.open`        | open an `http`/`https` URL on the Mac                                                                                                                                                                                                                   | at approval | at approval    |
| `links`               | take file links followed beside the Workspace's Agents (`links.handleFile`)                                                                                                                                                                             | at approval | at approval    |
| `settings.read`       | `workspace.settings.get`, `onDidChange`: the settings tree, `editor-settings.toml` under its Workspace's `.vscode/settings.json` under `.devhub/editor-settings.toml`                                                                                   | at approval | at approval    |
| `settings.write`      | `workspace.settings.set`: write its Workspace's `.devhub/editor-settings.toml`                                                                                                                                                                          | at approval | at approval    |
| `workspaces`          | list and reach other Workspaces                                                                                                                                                                                                                         | at approval | per-host grant |
| `workspaces.attach`   | `attachContainer` on its Workspace, for the Workspace's own folder; the person is asked which container each time                                                                                                                                       | at approval | per-host grant |
| `agents.send`         | queue text for the Workspace's Agent as the master's words                                                                                                                                                                                              | at approval | per-host grant |
| `links.open`          | follow a `devhub:` link as a link chip in DevHub does (`links.open`): select its place, reopen a closed Agent                                                                                                                                           | at approval | per-host grant |
| `browser.pick`        | have the person pick an element of the Workspace's browser's page and get what finds it (`browser.pickElement`)                                                                                                                                         | at approval | per-host grant |
| `clipboard.read`      | read the Mac's clipboard                                                                                                                                                                                                                                | at approval | per-host grant |
| `secrets`             | its declared slots from DevHub's secret store                                                                                                                                                                                                           | at approval | per-host grant |
| `host.fs`             | the Mac's files, by the declared paths                                                                                                                                                                                                                  | at approval | per-host grant |
| `host.exec`           | run a declared program outside the place the part runs in (a `ui` part's server counts as this)                                                                                                                                                         | at approval | per-host grant |
| `host.net`            | HTTP from the Mac, as the Mac, to the declared origins                                                                                                                                                                                                  | at approval | per-host grant |

The rule behind the table:

- **Reads of UI state are fine by default.** A remote part could already
  read the Workspace's files where it runs; the active editor, the
  selection and the theme tell it little more. Its writes reach only its
  own Workspace, where the person sees them.
- **Host-sensitive capabilities are never granted to a remote part by
  default.** The clipboard's contents, the secret store, the Mac's files,
  programs and network, other Workspaces, and the Agents (which act with
  the person's authority; `agents.send`, and `links.open`, which reopens
  them), and the person's pages in DevHub's browser (`browser.pick`) are
  the Mac's, not the remote's. A compromised remote that had them would reach the Mac. Each
  needs a line under `[extensions."o/r".hosts]` naming the host (`local`
  or the SSH host's name, plus `/toolchain` for its containers) and the
  capability.
- **A program is started where the part runs, or by a grant.** What starts
  one goes by where it starts, not by which member starts it
  (`broker/programs.ts`). A part on this Mac may start one in any place its
  Workspaces have. A container's part starts them in its own container, an
  SSH host's on that host and in its Workspace's container; anywhere else is
  the machine's own, so it takes `host.exec` in the manifest, naming the
  program, and the host's grant. A `layout.pane` line is read for what it
  would start: a pane with a command, or an Agent, needs `terminal` and is
  held to the same places; a pane with a shell, an Editor or a page starts
  nothing of the part's. `terminal.run` without `in` runs where the part
  runs.
- **A Workspace's panes are its own parts'.** `layout.pane` acts on the
  Workspace the part serves (a `ui` part's: the one on screen); `--workspace`
  with another, by its id, and the window's questions (`pane asks`) need
  `workspaces`, as every other member that names a Workspace does.
- **Approval.** Nothing asks at launch or at activation. Settings ▸
  Extensions shows, before an installed version runs, each part's role,
  its `node` flags and its capabilities, with the host-sensitive ones of
  remote parts marked "not on remote hosts unless granted", and an
  **Allow** button. Allow records them in the lock; until then the
  version is not configured and does not run. A version that asks for
  more than was allowed waits for Allow again.
- **One fact in one place.** The lock holds what the person approved for
  a version; settings hold the per-host grants. A grant in settings for a
  capability the version does not declare is a diagnostic, and grants
  nothing.

#### The call log

Each extension has one log buffer, in memory (the last `CALL_LOG_BYTES`), shown by
the command line's "Show Log of …" row as a `list` buffer. It holds the part's own `log.*`
lines and one line per brokered call: the time, the part (`machine@build-box`),
the capability and method, the outcome (done, refused with the reason,
failed), and the time taken.

- **Arguments are summarized, never copied.** File paths, ids, URLs'
  origins, sizes and counts are logged. Buffer text, clipboard contents,
  edit texts, request and response bodies are not. Text the person sees
  anyway, such as a notification or a quick pick's items, may be.
- **Secrets never.** The hosts and the broker redact every value they
  handed out by exact match, in the call log and in the part's own lines.
- It is never written to disk.

#### Secrets

`secrets.get(slot)` works only for a declared slot, only in the part the
manifest names for it, with a settings mapping to a secret reference, and,
for a remote part, a per-host `secrets` grant. The value goes from main
(the resolver) through the broker to that part's host and process
over their private channels. It never goes to a page, an argv, an
environment variable DevHub sets or a log. `secrets.set` writes through
main to the mapped reference, a `devhub://` one only, and refuses a value
too short to be masked, as every way into DevHub's store does
([secrets.md](secrets.md#masking)).

#### Third-party credentials

A third-party server may write its own credential file: Copilot's
language server keeps its own sign-in, and its README documents neither
where nor a way to supply a token. DevHub accepts that, as **the one
stated exception** to "keys only in the secret store". The token never
passes through DevHub.

- **Prefer the `ui` role for such a server.** A server that needs only
  document text over the LSP, not the filesystem, runs on this Mac,
  fed by the Editor's document sync over the RPC. Its sign-in then exists
  only on the Mac, once, and no token is copied to a remote machine.
  Copilot is placed so ([Copilot](copilot.md)).
- **A server that must run remotely** signs in there, per machine, or its
  extension syncs its own credential file itself: its `ui` part reads the
  file on the Mac (`host.fs`, granted at approval) and calls its remote
  part, which writes it there (that part's own `node` `fs.write`, with the
  `host.fs` read refused to it unless granted). The extension declares
  both, and the approval shows them.
- **DevHub provides no generic secret sync to remote machines**, because:
  - a remote machine is less trusted than the Mac: a token copied there is
    readable by its root and by every process of the person's user, so
    copying one must be a visible, declared act of the extension that
    needs it, not an ambient feature of DevHub;
  - each tool's credential is its own: its format, its file, its refresh.
    A generic sync would either know every tool or copy opaque files whose
    meaning it cannot check;
  - two copies diverge silently: a refresh on one side leaves the other
    stale, an anomaly DevHub could not see, against "never swallow an
    anomaly";
  - it would be one path for every secret to every host: the one feature
    a compromised host would most want.

#### The broker's messages

- **The messages** (`src/ipc/extensionBroker.ts`; `RpcMethods` and
  `RpcNotifications` extend its `BrokerMethods`/`BrokerNotifications`;
  there is no protocol number: a host is held to main's build of
  `host.js`, "The build is the protocol" above). Main → the UI host: `broker/configure`
  (`BrokerConfig`: each extension that may run, its manifest, tag,
  `approved` by role (only an allowed extension is sent), `grants`, this Mac's
  `directory`; its settings are the settings tree's, [Settings](#settings)),
  `ext/info` (an extension's parts and their states, for Settings ▸
  Extensions) and `broker/retry` (its parts that are `down` let go, to
  start afresh at their next event). The UI host → main:
  `ext/deliver` (the directory, the folder and the
  Workspace's facts in the part's place), `part/runUi`. The broker → a
  host or a `ui` part: `part/start` (`PartInit` and the `node` flags),
  `part/stop`, `part/call`, `part/event` (a `BROKER_MESSAGES` entry to a
  subscription id). A host or a `ui` part → the broker: `ext/call`,
  `ext/notify`, `ext/unsubscribe`, `part/call`, `part/exited`. The page →
  the broker: `ext/activate` (`{ event }`, its Workspace by its port),
  `ext/info`, `ext/log`. A host speaks to its part's process with the same
  messages over Node IPC, plus `part/activate` and `part/deactivate`.
- **Who calls.** `UiHostConnect` has `place` (`HostPlaceWire`: the
  machine, local or the SSH host's name, and whether the host is in the
  container), sent by main with a host's port: the broker never reads a
  place or a host key from a message. `HostPeer`'s `uiPart` is a `ui`
  part's Worker (its port is its identity). A host's claim of
  extension and role is believed only for a part the broker sent it
  `part/start` for, and never for `ui`; anything else is refused.
- **Refusals.** `RPC_ERRORS.permission` (`data: { capability,
hostsLine? }`), rebuilt as `PermissionError` in the part;
  `RPC_ERRORS.refused` for the rest. A member nothing serves is
  refused, saying so. What serves one is added with
  `Broker.serve(member, service)` and sends events with
  `Broker.publish(member, args, filter)`; the broker itself serves
  `part.call`, `log.*` and `settings.onDidChange`.
- **Parts** (`src/extensionHost/parts/`). `processes.ts`: a part is the
  host program run with `--part`, forked by its host with `execPath` the
  place's Node, `--permission` and its flags (`flags.ts`: one flag per
  path; the extension's directory and the host program's directory are
  always readable), `ELECTRON_RUN_AS_NODE=1` for it alone on this Mac, the
  host's environment (the place's login one, so `std/exec` runs in it),
  `cwd` the folder, stdout and stderr kept for a crash's last lines (`LAST_LINES`). The
  host fills in extension and role on what its part sends. Stop:
  `deactivate`, killed `DEACTIVATE_MS` after; a host at EOF or SIGTERM (main ending
  its stream signals its process group) stops every part first, and parts
  are forked `detached` so that signal reaches only the host; a part whose
  IPC channel closes exits. `runner.ts`: `module.registerHooks` answers
  `@devhub/api` (`api.ts`: `apiVersion`, `PermissionError`) and
  `std/exec`, `std/log`, `std/pages`, `std/watch` with the modules bundled
  into the host program, for `import` and `require`; another `std/*` is
  refused naming what is provided. **A part's `.js` is read by what is
  inside the extension's directory alone**: a `package.json` it ships, else
  its syntax (CommonJS that does not parse is an ES module), given by the
  load hook; `main` is loaded with `require` (an ES module too), and with
  `import()` only when it has a top-level `await`. `context.ts` is the
  context, pure, for a `ui` part's Worker too. Checked on Node 22 and
  Node 24: a forked child keeps its IPC under `--permission`
  without `--allow-child-process`; the hook serves both `import` and
  `require`; repeated `--allow-fs-read` flags add up, except that Node
  (22.23) denies a directory granted after a path inside it, so a path
  inside another is left out (`outermost`). **`--permission` does
  not stop Node reading a `package.json` above the extension** (a
  `~/package.json` saying `"module"` made a CommonJS part ESM), which is
  why the hook decides; and an `import()` of CommonJS source a hook gave
  resolves that file's `require`s outside the hooks, through lookups the
  permission model refuses, which is why `main` is required.
- **The broker** (`src/extensionHost/broker/`: `broker.ts`; `access.ts`,
  the one check of a capability; `subscriptions.ts`, `settings.ts`,
  `commands.ts`, `callLog.ts`).
  Activation runs only what main configured, which is what the person
  allowed, and asks nothing; it delivers
  (`ext/deliver`), starts; `startup` runs for the `ui` parts when main's
  configuration arrives (DevHub's start), and for a Workspace's parts when
  a host connects, after main's configuration has arrived, with each
  `language:<id>` its Editor page said before that host was up. A `ui` part's `part(role)` reaches the
  Workspace whose page last activated it, or the one it names
  (`part(role, { workspace })`: a Workspace with one of the
  extension's pages open, else refused; a `machine` or `toolchain` part
  may name only its own). A crash is restarted under the
  rule (`EXTENSION_RESTARTS`, `model/restartBudget.ts`),
  then `down` with its output. An extension removed or re-tagged by
  `broker/configure` stops. The call log summarizes each member's
  arguments by a table (names, origins, a program's name, text the person
  sees); anything else, and every unknown member, is its type and size.
  `Broker.redactions.add(value)` takes each secret handed out.
- **Main** (`main/extensions/approval.ts`, `running.ts`, `service.ts`,
  `main/extensionHosts/hosts.ts`). `approval.ts`: `asks` (what Settings ▸
  Extensions lists before Allow), `asked` (`effectiveCapabilities`, what
  Allow records with `recordApproval`), `approvedFor` (`null` when not
  allowed, or the version asks for more). `RunningExtensions`: the
  configuration (enabled ones installed at their tag and allowed, with what
  the lock approved), `deliver` (this Mac: the unpacked directory; elsewhere
  `deliverExtension`). DevHub's start installs nothing and asks nothing.
  `ExtensionHostsPorts.extensions` (`HostsExtensions`) answers the UI
  host; `WorkspacePlaces.info` is the Workspace's facts; `reconfigure()`
  runs on each settings change. `part/runUi` is answered by the `ui` part runner.
- **For the page.** `ext/activate` can wait on a host
  starting and a delivery: the page calls it with a long timeout, not
  `RpcPeer`'s 30 s. `pages.open`'s wire arguments are
  `[key, workspace]` (`WorkspaceInfo`), and a page's members carry
  that key first (`context.ts`).

## WASM: not now, but not precluded

Parts are Node processes, not WASM modules (WASI, the component model),
though a WASM module would be a real sandbox.

**Why.**

- **The value of these extensions is driving external tools**: language
  servers, `docker`, `pahcer`, compilers, `git`. Each needs exec. A WASM
  part would have to be handed an exec capability anyway, and a program
  it may run, with the person's environment, can do whatever the person
  can. So a WASM sandbox lowers little real risk for these parts: the
  risk is in what they run, not in the part.
- **The cost is real**: the npm and Node library ecosystem (most
  libraries assume Node's `fs`, `child_process`, streams), debugging
  (no Node inspector, source maps across a toolchain), async (the
  component model's async is new; WASI's preview 2 streams are not Node's),
  and process plumbing (duplex streams, ptys, signals, cancellation) that
  DevHub would have to build again as imports.
- **Where a sandbox does help**, DevHub already has one without WASM: `ui`
  parts are Workers in a sandboxed renderer, pages are data, frames are
  sandboxed iframes of an origin of their own.

**The decision**:

- **Not now as the main extension runtime.** `machine` and `toolchain`
  parts are Node processes under the seat belt.
- **The API is kept WASM-ready.** It is capability-based and
  message-passing only: a part never touches DevHub's internals, every
  member of `ExtensionContext` is a message to the broker, and `ui` parts
  already run without Node. So a WASM part kind (WASI and the component
  model, its imports exactly the granted capabilities) can be added later
  without an API change: a new `"kind": "wasm"` for a part, nothing else.
- **WASM inside a part, now.** A part may load WASM modules from its
  package (`dist/*.wasm`) for pure computation (a parser, a scorer, an
  image codec). A `ui` part's Worker CSP allows it (`'wasm-unsafe-eval'`),
  and nothing else changes. (From bytes the bundle carries, since the
  Worker cannot `fetch` its own `dist/*.wasm`.)

## Known extensions

One repository per extension, released from its own tags; none is bundled
with DevHub, and each is installed, allowed and updated as any other. What
each one is and how it is made is its own repository's to say.

| Extension         | Repository                  | Is                                                                                                                                               |
| ----------------- | --------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------ |
| Review            | `statiolake/review-relay`   | the review of a diff ([`review.md`](review.md)); its core is shared with Review Relay's other front-ends, in one repository                      |
| Copilot           | `statiolake/copilot.devhub` | ghost text ([Copilot](copilot.md))                                                                                                               |
| Docker Containers | `statiolake/docker.devhub`  | the machine's containers, on `std/docker`; a container is attached to a Workspace from it ([`container-workspaces.md`](container-workspaces.md)) |
| Pahcer UI         | `statiolake/pahcer-ui`      | `pahcer`'s runs and results, and a contest's visualizer in a web frame; its core is shared with the VS Code extension of the same repository     |

A repository holds more than the DevHub extension only when its logic
really is shared, as Review's and Pahcer's are: the VS Code API and
`@devhub/api` are far apart, and forcing one core on both would bend each
to the other. What DevHub extensions share is DevHub's standard library
([The standard library](#the-standard-library)).
