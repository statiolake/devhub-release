# The Editor, phase 2: language servers, extensions, Copilot

Status: **designed, not built**. The tasks are "Phase 2" in
[`editor-tasks.md`](editor-tasks.md). This document builds on
[`editor.md`](editor.md), the plain editor of phase 1, and on
[`container-workspaces.md`](container-workspaces.md): a Workspace is a
machine with an optional container on it. It links to their sections
rather than restating them.

Phase 2 adds six things:

- **A language server client.** The servers run where the Workspace's
  language tools are: its container when it has one, else its machine.
- **One extension mechanism.** An extension is a GitHub repository named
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
- **The Review extension**: today's レビュー tab moved onto the API, the
  first extension carved out and the API's proving ground. It lives in
  `statiolake/review-relay`, beside the review core it shares with
  Review Relay's other front-ends.
- **Copilot**, as one extension. It shows ghost text in insert mode.
- **Two extensions re-made from VS Code**, on the standard library:
  - **Docker Containers**, in a repository of its own
    (`statiolake/docker.devhub`), with the VS Code version read as a
    reference only;
  - **Pahcer UI**, whose logic core is shared: one repository
    (`statiolake/pahcer-ui`, renamed from `vscode-pahcer-ui`) with a core
    package and the VS Code and DevHub front-ends.

The rules of DevHub hold throughout:

- **No compat shims.** One API version is supported at a time.
- **Never swallow an anomaly.** A server that errors or times out says so,
  and nothing falls back silently.
- **Everything works from the keyboard.**
- **One fact in one place.**
- **The look is VS Code's** (editor.md decision 9). Hovers, the completion
  menu, ghost text, the status items and every extension page use DevHub's
  UI font and VS Code's layout. Monospace is used only for buffer text and
  quoted code.

## The decisions, in one table

| Question                              | Decision                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                             |
| ------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| Where things run                      | By **role**, the same for DevHub's own pieces and for extensions: `ui` (DevHub's processes on this Mac), `machine` (where the Workspace's files are: this Mac or its SSH host), `toolchain` (its container when it has one, else the machine) ([Roles](#roles-where-each-part-runs))                                                                                                                                                                                                                                                 |
| Where LSP lives                       | In the Workspace's **toolchain host**, next to the servers (in its machine host for a server a `machine` part declares, and in the UI host on this Mac for a server a `ui` part declares, such as Copilot's; the page merges them). The Editor core stays pure: it gains a `LanguageFeatures` port and an async-result rule ([Into the core](#into-the-core))                                                                                                                                                                        |
| How a host is started                 | One way on every machine: `Runtime.nodeProgram()` (Electron as Node here, a delivered Node on a host or in a container) and a **duplex** `spawnStream`. `kind === "ssh"` stays in `registry.ts` alone ([Hosts](#hosts-and-the-one-rpc))                                                                                                                                                                                                                                                                                              |
| Who carries the bytes                 | Ports between the page and the hosts, and between the UI host and the other hosts, made by main and bridged by the process host over remote pipes. **Main is on none of it**; the broker is in the UI host, not main. This supersedes editor.md's "the page talks to them only through main": main is on every key's path (`process-model.md`, "The data paths")                                                                                                                                                                     |
| Which servers                         | Named in `settings.toml` (`[editor.language_servers.<name>]`) or declared by an extension. They are the person's programs, resolved in the toolchain (`bundled-binaries.md`, "the person's programs"), or a mason-registry `package` DevHub downloads here and delivers ([decision](#the-masters-decisions) 20)                                                                                                                                                                                                                      |
| Paths                                 | The Editor's buffers are machine paths. The toolchain host maps them to the container's paths and back (`PathMap`, from the container's mounts). A path outside every mount opens as a marked **container file** (`container-workspaces.md`)                                                                                                                                                                                                                                                                                         |
| Async results in a synchronous engine | `ChangeContext.awaitResult`: keys typed meanwhile are held, `<C-c>` cancels, there is a deadline with a message, the result joins the undo step, and macros and `.` wait and go on ([Async results](#async-results))                                                                                                                                                                                                                                                                                                                 |
| Keys that depend on what is shown     | Insert `<Tab>`, `<C-y>` and `<C-e>` consult the new insert-mode ports (`ctx.inline`, `ctx.menu`) first, as Vim's `i_CTRL-Y` does when the popup menu is visible                                                                                                                                                                                                                                                                                                                                                                      |
| Completion menu                       | Monaco's suggest widget driven by commands: XM's spike found no trouble that E7's `CompletionMenu` would not have as well (editor.md decision 6; [Completion: Monaco's widget, spiked](#completion-monacos-widget-spiked))                                                                                                                                                                                                                                                                                                           |
| Hover, signature help, a diagnostic   | DevHub-drawn floats in VS Code's hover look ([Floats](#floats))                                                                                                                                                                                                                                                                                                                                                                                                                                                                      |
| Diagnostics                           | Monaco markers, `]d [d ]D [D`, `CTRL-W d`, counts in the status bar                                                                                                                                                                                                                                                                                                                                                                                                                                                                  |
| Ghost text                            | Monaco's inline completions feature driven by commands, with one cursor ([Copilot](#copilot))                                                                                                                                                                                                                                                                                                                                                                                                                                        |
| What an extension is                  | A GitHub repository whose release asset `devhub-extension.tgz` holds a manifest and one bundled file per part. It is named and pinned to a tag in `[extensions."owner/repo"]`, fetched with the person's `gh` from an **immutable release** whose attestation names the asset, and locked by sha256 ([Packaging](#packaging-versions-updates)). One repository per extension; a repository may also hold a VS Code front-end over a shared core when the logic really is shared (Pahcer) ([Re-made extensions](#re-made-extensions)) |
| Its process                           | A `machine` or `toolchain` part: one Node process per part instance in its place, under Node's permission model with flags from the manifest (a seat belt, not a sandbox). A `ui` part: a Web Worker in a sandboxed renderer on this Mac, with no Node and no network ([Permissions](#permissions-capabilities-the-broker))                                                                                                                                                                                                          |
| Calls between parts and into DevHub   | Messages only, through the **broker** in the UI host (DevHub's own code on this Mac). Every capability is declared in the manifest, granted per extension, and, for a part on an SSH host or in a container, per host. Each call is logged to the extension's log buffer ([The broker](#the-broker))                                                                                                                                                                                                                                 |
| What a part may read                  | Unlike VS Code, a `machine` or `toolchain` part may read the `ui` side: the active editor, buffer and selection, open files, the theme, the Workspace's facts, and may notify and ask through the quick pick. Reads of UI state are granted by default; host-sensitive capabilities never are for a remote part ([Capabilities](#capabilities))                                                                                                                                                                                      |
| Shared code                           | DevHub's **standard library**: `@devhub/api` and its `std` modules, provided by the hosts at run time and versioned with the API. Third-party libraries through npm, bundled and pinned by the extension ([The standard library](#the-standard-library))                                                                                                                                                                                                                                                                             |
| WASM                                  | Not the extension runtime now. The API stays capability-based and message-passing only, so a WASM part kind can be added later without an API change. WASM modules inside a part, for pure computation, are allowed now ([WASM](#wasm-not-now-but-not-precluded))                                                                                                                                                                                                                                                                    |
| Its page                              | Data, not HTML: a tree of DevHub components that DevHub draws and keys, in a `page` buffer of the Editor. Third-party web content is a sandboxed **web frame** inside the page ([The page](#the-page))                                                                                                                                                                                                                                                                                                                               |
| When its UI is shown                  | Where the Workspace warrants it: the manifest names **file kinds** (`files`: globs, and optionally top-level YAML/JSON keys) and a page or palette entry says `when: { workspaceHas: <kind> }`. DevHub's machine host keeps the matching files, level-triggered on the shared root watcher, and main shows the tab or row only while a file of that kind is there ([As built (file kinds and `when`)](#as-built-file-kinds-and-when))                                                                                                |
| Secrets                               | Named in settings, held by `SecretStore` (the `[claude] api_key_secret` pattern), and given to the part that asks over private channels. Never to a page, an argv or a log. Never to a remote part without a per-host grant. The one exception: a third-party server that writes its own credential file (Copilot's) keeps it ([Third-party credentials](#third-party-credentials))                                                                                                                                                  |
| Copilot                               | A `ui` extension: its server runs on this Mac, fed document text over the RPC, so the sign-in exists only on the Mac and no token goes to a remote machine ([Copilot](#copilot))                                                                                                                                                                                                                                                                                                                                                     |

## Roles: where each part runs

The master's concern was that "DevHub extension (host)", "Workspace
extension (host or remote)" and "Editor extension (host, remote, or docker
on remote)" would be three mechanisms. There is one. Each part of an
extension declares the role it needs, like VS Code's `extensionKind` but
per part. DevHub's own pieces are placed by the same three roles:

| Role        | Where                                                                                                                                                                       | One instance per | DevHub's own pieces in it                                                                                   | What an extension part does there                                                                           |
| ----------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------- | ----------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------- |
| `ui`        | this Mac: the **UI host** (a utility process: the broker, and the servers `ui` parts declare) and the **UI part runner** (a sandboxed renderer: the `ui` parts, as Workers) | DevHub           | pages and floats (drawn by the Editor page), the palette, notifications, the broker                         | its page, its sign-in, anything about DevHub as a whole, a server that needs only document text (Copilot's) |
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

**`Runtime.nodeProgram(): Promise<NodeProgram>`** is new on the seam, after
`rgProgram()`. Here it is `process.execPath` with `ELECTRON_RUN_AS_NODE=1`;
on a host or in a container it is the delivered
`~/.devhub-server/node/<version>/bin/node`. Its shape is `TmuxProgram`'s,
a path and its environment, so main starts every host one way. The
container's toolchain runtime (`container-workspaces.md`, "The toolchain
runtime") has the method too.

Node is a new delivered tool (`bundled-binaries.md`'s table). It must
start on the baseline CPU (`check_baseline_cpu.py`, issue #52) and on
glibc and musl alike: an SSH host or a container image may be either.
As built (XN): `NodeProgram` is `{ kind: "resolved", path, environment }
| { kind: "unavailable", reason }`; the local runtime answers
`process.execPath` with `{ ELECTRON_RUN_AS_NODE: "1" }` (Electron 43's Node
is 24.21.0), a host the delivered Node 24.22.3 with `{}`, installed as
ripgrep is (`HostTool` gains `"node"`; `SshRuntimeOptions.node`,
`RuntimeProfile.node`). The host is given the build its C library runs,
chosen there (`runtime/nodeBuild.ts`): unofficial-builds'
`linux-x64-glibc-217` on every x64 glibc host from 2.17, nodejs.org's
`linux-arm64` from glibc 2.28 on arm64, and unofficial-builds' musl build, with Alpine's C++ runtime in its `lib/`, from
musl 1.2.3 (Alpine 3.16); that one answers `{ LD_LIBRARY_PATH: <its lib> }`
as its `environment`, which the extension host's own children inherit
(`bundled-binaries.md`, "Node on a host", has each machine checked). Where
no build starts (arm64 below glibc 2.28, an older musl or glibc),
`nodeProgram` answers unavailable naming the host and why.

**The duplex stream** is a `Runtime` interface change: `StreamRequest`
gains `from?: StreamSource`, a port whose messages are written to the
program's stdin. Today the process host's `to: StreamSink` carries bytes
outward only, and `ByteStream`'s stdin is "a pipe DevHub holds open and
never writes to". Closing the source closes stdin, which is still how a
far program learns that DevHub let go.

As built (XD):

- **`from`.** `StreamRequest.from?: StreamSource`, Electron's
  `MessagePortMain` shape (`on("message")` with `{ data }`, `on("close")`,
  `start()`, `close()`). Each message is a `Uint8Array` written to stdin as
  it is; `null` or the port's close closes stdin; anything else is a fault
  that ends the stream. The port is started where the child runs (the
  process host, in main; `terminal/streamRun.ts` anywhere else), so main
  never sees a byte, and what is sent before then waits in the port.
- **`link`.** A third choice beside `to`/`from`, and the type allows one
  or the other, never both: `StreamRequest.link: ReadonlyMap<number,
LinkPort>`, the ports by the number the far program knows each by. The
  process host frames them onto the program's stdin and stdout
  (`terminal/streamLink.ts`), so a remote host's ends cost main nothing:
  X1 hands `spawnStream` the host's ends of its mesh ports as one link.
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
  request's ends as one `StreamEnds` (`streamEnds(request)`), so a runtime
  composed on another (CW2's `ContainerToolchain` on `commandLaunch`)
  passes them on in one argument. The process host's `stream` message
  numbers its transferred ports (`StreamPorts`). The conversation engine's
  brokered streams refuse `from` and `link`.
- **Checked on Electron 43 (X1).** The link reads a port's `close` as its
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

- **Start.** (Replaced by decision 16: a Workspace's hosts start when it
  opens and end when it closes.) A Workspace's hosts start when its Editor page first needs
  them: a buffer of a configured server's language, or a part's
  activation. They end with the page. The UI host is the broker, so it
  starts with the first part activated in any role, or the first buffer
  of a language a `ui` part's server takes, and lives until DevHub quits.
  The runner starts with the first `ui` part.
- **A link that drops.** An `ssh` or a `docker exec` that drops gives its
  host EOF on stdin: it ends its children and exits. The page shows its
  servers and pages as disconnected. On `Runtime.resumed()`, or the next
  request, main starts the host again, and the page opens its documents
  in it again.
- **Restarts.** A host, part or server that dies is restarted up to 5
  times in 3 minutes (VS Code's rule), then stays down with its last
  stderr in the message.
- **`:restart`** (editor.md decision 2: "and later its language servers") reloads
  the page, which ends the Workspace's hosts and starts new ones (decision
  16: still so, since a page after another one has new hosts).

As built (X1):

- **The program.** `src/extensionHost/` (`entry.ts`, `args.ts`,
  `host.ts`, `stdioLink.ts`), bundled by
  `scripts/build-extension-host.mjs` into `out/extension-host/host.js`, as
  **CommonJS with a `package.json` saying `"commonjs"` beside it**, here
  and on every place: the app's own `package.json` says `"module"`, a
  host's home says nothing, and neither then decides how Node reads it.
  It is type-checked by `tsconfig.extensionHost.json` (the ES library and
  Node's types, no DOM); `purity.test.ts` checks its imports (itself,
  `ipc/extensionHost.ts`, `ipc/frames.ts`, `node:`) and the bundle. Its
  arguments are `--ui`, or `--machine`/`--toolchain` with
  `--workspace=<id>`. At start it sends `console.log`/`info`/`debug` to
  stderr (stdout is the frames) and deletes `ELECTRON_RUN_AS_NODE` from its
  own environment, so nothing it starts inherits it.
- **The RPC.** `src/ipc/extensionHost.ts`: `HostRole`, `HostPeer` (`main`,
  `page`, `ui`, `host`), JSON-RPC 2.0's messages, `RpcMethods` and
  `RpcNotifications` (the method tables each later row adds its `doc/*`,
  `lsp/*`, `part/*`, `ext/*`, `page/*` rows to), `RpcChannel` (a port of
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
- **The page's ends** (the seam X4 builds on). The page sends
  `startExtensionHosts()` when it (re)starts: the Workspace's hosts end and
  new ones start. Each of its ends then arrives as a window message
  `{ type: EXTENSION_HOST_PORT_MESSAGE, end }` with the port transferred
  (a port cannot cross the context bridge; `preload/editor.ts` posts it),
  `end: ExtensionHostEndWire` naming the peer (`ui`, or a host by its
  `roles`) and a growing `generation`; a newer end replaces the page's
  end for that peer. The hosts' states come through
  `onExtensionHostState` (`starting`, `running` after `host/hello`,
  `disconnected`, `down`, with a message). `reconnectExtensionHosts()` is
  "the next request". The page's web contents destroyed ends its hosts.
- **Lifecycle as built.** A host whose `ended` rejects (a transport's
  refusal, a Node unavailable, a program that could not be written or
  started, a place `toolchainFor` refused — a container until CW2) is
  `disconnected`, and started again on `resumed()` (main's wake, beside
  `Runtime.resumed()`) or `reconnectExtensionHosts()`. One whose program
  ended on its own is restarted under `RestartBudget` (5 in 3 minutes, a
  clock injected), then `down` with its last 5 lines of stderr. A page
  that goes, or starts again, is never charged.

As built (X4):

- **The page asks for its hosts when it loads** (`page/main.tsx`): it
  listens for its ends (`EXTENSION_HOST_PORT_MESSAGE` from its own window
  only) and for `onExtensionHostState`, then calls `startExtensionHosts()`.
  So every Editor page has its Workspace's hosts from its start, not from
  its first buffer of a configured language as "Start" above has it; that
  rule waits for LS1 to know the servers before a host runs. Checked end to
  end on the isolated app harness (`test/harness/app.mjs`, a local
  Workspace): the page gets its `ui` end and its `machine+toolchain` end,
  the real `host.js` runs under Electron as Node through the process host,
  and both answer `lsp/servers`.
- **`page/hosts.ts`** (`PageHosts`, pure: no Monaco, no bridge) holds the
  ends by peer (`ui`, or the roles joined: `machine+toolchain`); an end
  older than the newest seen for its peer is closed unused, a newer one
  replaces the old and is asked `lsp/servers`. `channelOfMessagePort` makes
  a page's `MessagePort` a channel; Chromium's `close` event on it (Electron 43) is how the page learns a host's port is gone, checked in the Electron
  test.
- **`doc/*`** (`ipc/extensionHost.ts`, rows merged into `RpcMethods` and
  `RpcNotifications` by interface merging, one block): `doc/open` (`doc`,
  the page's id for this open on this port, new at each open, never a
  buffer number: every message of either side about the document names it
  by that id, the host's `lsp/provides` and `lsp/diagnostics` too, so one
  that crossed a `doc/close` is dropped, and an id never given out is an
  anomaly; `file`, a `DocFile` of `FileRef`'s shape; `language`;
  `version`; `text`; `eol`), `doc/change` (`changes`: `{ range?, text }`
  in order, LSP's incremental `didChange`; no `range` is the whole text),
  `doc/save`, `doc/close`. Positions on the wire are Monaco's (`DocPos`,
  `DocRange`, from 1, UTF-16 columns): the host's LSP client maps them.
  - **Which buffers.** The controller says, on every `changed()`, which
    may be sent: a `file` buffer with a path, read (`ready`), not in
    Monaco's large-file mode. Never `list`, `page`, untitled, loading or
    refused. Each goes to every host with a server that takes its language
    (`languages` holding it, or `"*"`), Workspace hosts and the UI host
    alike, so a `ui` part's server (LS14) is fed like any other.
  - **The version is the page's**, one count per buffer that only grows
    (`PageHosts.version(buffer)`); Monaco's version id starts again with a
    new model, so it is not on the wire. LS7's `WorkspaceEdit.version`
    compares with this one.
  - A file read again into a new model (`retext`) and a change of line ends
    are sent as the whole text; a new language (`:set ft`) or a new name
    closes the document and opens it again; a buffer that goes is closed; a
    `doc/save` follows a write that landed.
- **`lsp/*` for the page.** `lsp/servers` (request: `{ servers:
LspServerInfo[] }`, each `name`, `languages`, `state` `idle` `starting`
  `running` `failed`, `message?`) and `lsp/serversChanged`; `lsp/provides`
  (per document, every server's `features`, the whole list each time);
  `lsp/diagnostics` (per document and server, all of them); `lsp/request`
  (`doc`, `server`, `feature`, `at`, `token`; the result is the core's
  `Answer<feature>`, `at` its `RequestAt`) and `lsp/cancel` (`token`). The
  wire's `LspFeature` is checked against the core's `Feature` at compile
  time in `hosts.ts`. Until LS1 the host answers `lsp/servers` with none.
- **Merging** (`MERGE`). A request goes to every server that provides the
  feature for the buffer, the Workspace's hosts' first, the UI host's last:
  jumps, references and code actions are every answer in that order; hover
  is the texts one after another (`---` between); completion is every item,
  incomplete if any list is; signature help, rename, its prepare, both
  formattings and document symbols ask only the first server. It fails only
  when every server fails, with the first error. `Pending.server` names the
  servers asked, `what` the LSP method. `cancel` sends `lsp/cancel` to each
  and rejects `cancelled`. Diagnostics are every server's, sorted by start
  then severity.
- **Drops.** A host `disconnected` (main's state) is asked for again with
  `reconnectExtensionHosts()` at the next request or the next document
  opened, once per drop; its new end opens every document it takes again.
  What a closed port's host provided and diagnosed is forgotten at once.
- **The status bar.** The language item names the servers that take the
  buffer's language, with their state when not `running` (`rust-analyzer:
starting`), and a tooltip of each server, its state, its host and its
  message; a `failed` one is in the warning colour. A host `disconnected`
  or `down` is an item of its own (`Extension host disconnected`), its
  tooltip saying which and why.
- **The core's port** (`page/languageFeatures.ts`): one per engine, for its
  window's buffer, given as `createEngine({ language: { features } })`.

## Into the core

These are the interface changes. Each is a foundation task, written in the
style of editor-tasks.md's "Gaps closed after W1, E1 and E4".

**A correction first.** editor.md's "Later" section said the LSP keys were
"registered as keys today" and answered `E: no language server`. They are
not: no `K`, no `gr…` and no `core/languageFeatures.ts` exist. Phase 2
registers them. A key whose feature has no provider says
`E: no language server for <language> provides <feature>`. The one
exception is `gd`/`gD` (below).

### Language facts

- `CommandContext.language`: `{ id, lineComment?, blockComment? }` of the
  buffer, from Monaco's language configuration. The internal access is
  confined to one file today (`monaco/viewFolding.ts`'s
  `getLanguageConfiguration`). It moves to `monaco/languageConfig.ts`, the
  one file, and folding reads it from there.
- **`'filetype'`** (`ft`, buffer scope) is the model's language id, and
  `:set ft=rust` calls `setModelLanguage`.
- **O4's comment leader.** `gq` takes it from `lineComment` when there is
  one, else from the current list (`//` `#` `%`).
- **`gc`/`gcc`**, Neovim's built-in commenting, uses `lineComment`, else
  `blockComment`. A language with neither is
  `E: no comment string for <language>`.

As built (X3):

- `Language` (`core/languageFeatures.ts`) is `{ id, lineComment?,
blockComment?: [start, end] }`. `ctx.language` is the facts of the
  buffer's `'filetype'`, through the `Languages` port (`facts(id)`) the
  engine is given (`createEngine({ language: { languages } })`); without
  one it is `{ id }` alone. The page's is `monaco/languageConfig.ts`'s
  `monacoLanguages`, which reads the resolved configuration's `comments`
  (Monaco normalises `lineComment`, a string or `{ comment, noIndent }`,
  into `lineCommentToken`). The harness's is `testing/languageFeatures.ts`'s
  `fakeLanguages`, a table of Monaco's own strings.
- **Lazy configurations.** Each Monarch language (`monaco/load.ts`: every
  one Monaco ships and DevHub's own since LS16, "Languages, roots and feature switches (LS16)")
  loads its configuration the first time a model has the language (with an
  `import()` for Monaco's; DevHub's grammars are bundled and set then).
  Until it has, its facts are its id alone, so a `gq` in the same
  breath as `:set ft=rust` takes Vim's default leaders. A file's model is
  made when it is read, so by the time a person types the facts are there.
- **`'filetype'`** is bound to the model with `OptionStore.bind(name,
{ get, set })`: a stored buffer option whose value is the page's. A bound
  option is no `[editor.options]` value. An alias names its language
  (`ft=sh` is `shell`), and a name Monaco does not know is refused with
  E474: checked in Monaco 0.58, `setModelLanguage` with an unknown id
  quietly takes `plaintext`. A reload of the file (`retext`) keeps the
  model's language, as it keeps the indent options.
- `viewFolding.ts` reads the folding rules through `languageConfig.ts`'s
  `foldingRules`; `load.ts` exports the service as `languageInternals`.
- `gq`'s leader (O4) is `lineComment` when the language has one, and only
  that one (in Python `//` is text); else Vim's list.

### `LanguageFeatures`

`core/languageFeatures.ts` holds the port's types. The page implements the
port over the toolchain host, and the harness takes a fake.

```ts
interface LanguageFeatures {
  /** Synchronous: what the current buffer's servers offer now. */
  provides(feature: Feature): boolean;
  /** The buffer's diagnostics, sorted, as last published (`]d`, `CTRL-W d`). */
  diagnostics(): readonly Diagnostic[];
  /** One request at the primary cursor (or a range), answered later. */
  request<F extends RequestFeature>(
    feature: F,
    at: RequestAt<F>,
  ): Pending<Answer<F>>;
  /** The servers' trigger characters (LS10). */
  triggerCharacters(feature: TriggeredFeature): readonly string[];
}
type TriggeredFeature = "completion";
type Feature =
  | RequestFeature
  | "diagnostics"
  | "inlineCompletion"
  | "semanticTokens";
type RequestFeature =
  | "definition"
  | "declaration"
  | "typeDefinition"
  | "implementation"
  | "references"
  | "hover"
  | "signatureHelp"
  | "rename"
  | "prepareRename"
  | "codeAction"
  | "rangeFormatting"
  | "formatting"
  | "documentSymbol"
  | "completion";
// core/pending.ts (X2's; languageFeatures.ts imports it):
interface Pending<T> {
  readonly server: string;
  readonly what: string;
  readonly settled: Promise<T>;
  cancel(): void;
}
```

`server` names who answers (`rust-analyzer`) and `what` what is asked
(`textDocument/definition`): the messages and the status bar say both.
`settled` rejects with the server's error, whose `message` is shown in its
words. `cancel` sends `$/cancelRequest`; a late answer is ignored.

Answers are in the core's own types:

- `Pos` and `Range`: LSP's UTF-16 characters are Monaco's columns, minus
  one.
- `Location`: a `FileRef`, a machine path or a container file
  (`container-workspaces.md`).
- `WorkspaceEdit`: its steps in order, `{ file, version?, edits: TextEdit[] }`
  or a file operation (`{ kind: "create" | "delete", file, … }`,
  `{ kind: "rename", from, to, … }`; LS6).
- Hover text: Markdown.

As built (X3), in `core/languageFeatures.ts`:

- `ctx.features` (`CommandContext`) is the port; the engine is given it
  (`createEngine({ language: { features } })`), and without one it is
  `noLanguageFeatures`, which provides nothing. The page gives none until
  X4. The harness takes `FakeLanguageFeatures` (`testing/languageFeatures.ts`:
  what it provides is a set, each request is kept for the test to
  `resolve`, `reject`, or see `cancelled`).
- `RequestAt<F>` and `Answer<F>` come from one map, `Requests`: a jump
  and `references` answer `Location[]`; `hover` a `Hover | null`
  (`markdown`, `range?`); `signatureHelp` a `SignatureHelp | null`;
  `prepareRename` `{ range, placeholder } | null`; `rename` a
  `WorkspaceEdit`; `codeAction` `CodeAction[]` (`title`, `kind?`,
  `preferred?`, `disabled?`, `edit?`, `command?`); the two formattings
  `TextEdit[]`; `documentSymbol` a tree of `DocumentSymbol`; `completion`
  `{ items, incomplete }` (`CompletionItem`: `insertText`, the `range` it
  replaces, `additionalTextEdits`). Most are asked at `{ pos }`;
  `references` adds `includeDeclaration?`, `rename` `newName`,
  `signatureHelp` and `completion` `trigger?`; `codeAction` and
  `rangeFormatting` take `{ range }`; `formatting` and `documentSymbol`
  take `{}`.
- Running a code action's `command` (`workspace/executeCommand`) is not on
  the port: LS8 adds it.
- `FileRef` is a core type of CW1's wire shape (`{ on: "machine" |
"toolchain", path }`): the core imports nothing from `ipc/`.
- `Pending<T>` is here, where X2's `awaitResult` takes it.
- **The LSP keys** are entries in the files of the tasks that make them,
  under the ids those tasks keep: they replace the body. Each says
  `noLanguageServer` (`E: no language server for rust provides hover`), or,
  when a server provides the feature, `E: hover from a language server is
not in the Editor yet` (`notYet`): `K` (`actions/hover.ts` `hover`, LS4);
  `CTRL-]` `CTRL-W ]` `grt` `gri` (`actions/definition.ts`
  `definitionJump` `definitionSplit` `typeDefinition` `implementation`,
  LS3); `grr` `gO` (`actions/references.ts` `references`
  `documentSymbols`, LS5); `grn` (`actions/rename.ts` `rename`, LS7); `gra`
  (`actions/codeAction.ts` `codeAction`, LS8); `]d` `[d` `]D` `[D`
  (`motions/diagnostic.ts` `nextDiagnostic` `previousDiagnostic`
  `lastDiagnostic` `firstDiagnostic`) and `CTRL-W d` (`actions/diagnostic.ts`
  `diagnosticFloat`, LS2); insert `<C-x><C-o>` `<C-n>` `<C-p>`
  (`insert/completion.ts` `omniComplete` `completeNext` `completePrevious`,
  LS10); insert `<C-s>` (`insert/signature.ts` `signatureHelp`, LS11),
  which does nothing without a server, as the table says. `gd` `gD` stay
  S2's search. The inline keys (`<C-]>` `<M-]>` `<D-Right>` …) are CP1's
  and are not bound yet.

### Async results

`ChangeContext.awaitResult(pending, then, { deadlineMs })` makes a
command wait; it is false (with the error below) where it may not.
`then(ctx, value)` runs as a command of its own on the text as it is
then, as `ask`'s answers do, and may wait again. Its precedents are
`ChangeContext.ask` and F10's held inputs, and the engine has one wait
for all three kinds (`engine.ts` `Wait`, one at a time editor-wide): the
shell's (`ExShell.run`, keys dropped, an undo step of its own), a
result's (keys held, the undo step joined) and a question's undo hold.
`pending.ts` has the deadlines (`DEADLINE_MS.short`, `.long`), the
`Clock` the engine is given (`CreateEngine.clock`; the core has no
timers) and `allPending` (several requests as one); the fakes are in
`testing/pending.ts` (`FakePending`, `FakeClock`; the harness's clock is
`vim.clock`). The rule:

- **Keys typed meanwhile are held** in order and given after `then`. On a
  failure or a cancel they are dropped (as Vim flushes typeahead on an
  error), and the message says how many (`… (2 keys typed meanwhile
dropped)`). IME commits are held with them; a click moves nothing. A held
  `:` opens the command line and the held keys after it type into it; the
  page's input opens with what they typed (`Engine.lineStart`). The page
  gives every key to the waiting engine (`Engine.waiting`), page-wide.
- **`<C-c>` cancels**: `$/cancelRequest`, and the command fails with
  `Interrupted`.
- **A deadline.** It is 10 s for a jump, `K` and a rename's prepare, and
  30 s for formatting, rename and code actions. Missing it fails with
  `E: rust-analyzer did not answer textDocument/definition in 10 s`. After
  300 ms (`BUSY_AFTER_MS`) the status bar shows the wait
  (`Engine.waitingFor`, `StatusBar.waiting`: VS Code's spinning item, its
  tooltip saying Ctrl+C cancels).
- **A stale answer is refused.** If the buffer's version moved meanwhile
  (an external reload, or since LS6 a server's `workspace/applyEdit`
  landing meanwhile), the command fails with
  `E: buffer changed while waiting for <server>`. A server's error is the
  command's error, in the server's words: `E: <server>: <message>`.
- **Undo.** `then`'s edits are in the waiting command's undo step.
- **`.` repeats** a waiting command (`=` or `gq` with a formatter), which
  waits again. A waiting command becomes the last change once its answer
  went well; a failed one records none.
- **Macros, fed keys and `.` resume.** The replay suspends at the waiting
  command and goes on with its remaining keys after `then`, ahead of
  anything typed meanwhile. A failure stops it. This differs from a
  question (an error there) because a question needs the person and an
  answer does not. `2@a` and `2@:` are the same: what the count feeds
  after the first wait waits too (fed keys and ex lines run while a
  command waits are kept for after it).
- **Not in an ex line's middle.** Under `:g` or `:normal`, or with more
  commands after it on the line, it is
  `E: cannot wait for a language server here` (`CANNOT_WAIT`), and the
  request is cancelled. That is the question's rule (editor.md "The
  chrome"). `:lsp format` as a line's last command waits, typed or from a
  macro. A second wait in one command is refused alike.
- **N cursors.** A jump, `K` and a rename ask at the primary. Formatting
  asks once per target and applies every edit in one batch.

**A deferred motion.** `MotionResult.defer: Pending<JumpLocation>` is
allowed only with no operator and outside visual mode (the executor throws
otherwise, as for `MotionResult.buffer`; `pos` is not read). The executor
awaits it (`DEADLINE_MS.short`) and jumps with one cursor: the jump list,
and `jumpToBuffer` for another buffer or file. `JumpLocation` (`pending.ts`)
is `{ pos, file?: { on, path }, buffer? }`, `file` structurally `FileRef`:
the motion maps X3's `Location` to it (its range's start). A machine path
opens through `addBuffer`; a container file opens as its own marked buffer
(`addBuffer(…, "toolchain")`, CW6). With
several cursors the primary's request is awaited and the others
cancelled. S2's `gd` and
`gD` use it when `provides("definition")` / `"declaration"` is true. They
stay S2's text search otherwise, and always after an operator or in visual
mode. "No provider" is the only case that searches text. A failing server
gives its error.

### Keys that depend on what is shown

`InsertContext` gains two ports, implemented by the page:

```ts
interface InlineSuggestions {
  shown(): boolean;
  accept(part: "all" | "word" | "line"): AcceptedItem | undefined; // CP1
  dismiss(): void;
  cycle(by: 1 | -1): void;
  request(): void;
}
interface CompletionMenu {
  visible(): boolean;
  open(how?: { auto?: boolean; trigger?: string }): void;
  move(by: number): void;
  accept(): AcceptedItem | undefined;
  cancel(): void;
}
interface AcceptedItem {
  text: string;
  before: string;
  after: string;
} // LS10
```

These existing entries change:

- `insert/basic.ts`'s `<Tab>` accepts the ghost text when it is
  `shown()`.
- `insert/keys.ts`'s `<C-y>` and `<C-e>` (A6) accept or cancel the menu
  when it is `visible()`. That is Vim's own rule
  (`:help popupmenu-keys`).

As built (X3): `ctx.inline` and `ctx.menu` (`InsertContext`) are the
window's ports, given to its engine (`createEngine({ language: { inline,
menu } })`). The page gives `noInlineSuggestions` and `noCompletionMenu`
(never shown) until CP1 and LS10 (now their own: "As built (LS10)", "As built (CP1)"). **While keys are fed or `.` replays**
both read as hidden, whatever the page shows: a macro, `:normal` and `.`
type what they recorded, so a replayed `<Tab>` is a tab. `<C-y>` with the
menu visible and no item selected fails and copies nothing. Accepted text
in the insert log (below) is LS10's and CP1's (both done; CP1: "As built
(CP1)").

These keys are new, each checked free in today's registries:

- insert `<C-n>` `<C-p>` (the menu);
- insert `<C-x><C-o>` (omni completion);
- insert `<C-]>` (dismiss);
- insert `<M-]>` `<M-[>` and `<D-]>` `<D-[>` (cycle). The Cmd forms are
  there because Option keys do not arrive as Meta on a Mac: FT1's
  `<M-e>`.
- insert `<D-Right>` (accept a word, VS Code's);
- insert `<C-s>` (signature help, Neovim's).

**`.` and accepted text.** Accepted text goes into the insert log as the
text inserted, as a commit does, so `.` types it again without asking.
`additionalTextEdits` are not repeated. Snippets are not asked for
(`snippetSupport: false`).

## The LSP client

### Configuration

```toml
[editor.language_servers.rust-analyzer]
command = ["rust-analyzer"]                 # argv, resolved in the toolchain (resolveProgram)
languages = ["rust"]                        # Monaco language ids
root_markers = ["Cargo.toml", ".git"]       # the nearest ancestor holding one; else the Workspace's folder
init_options_section = "rust-analyzer"      # optional: this section of the settings tree is its initializationOptions

[editor.language_servers.denols]
command = ["deno", "lsp"]
languages = ["typescript", "javascript"]
root_markers = ["deno.json", "deno.jsonc"]  # a glob too: "*.csproj", matched against each directory's entries
root_required = true                        # no marker found: no server (lspconfig's workspace_required)
disable = ["semanticTokens", "inlayHint"]   # never asked of this server: not advertised, not requested
```

What a server is told is not here: it is the **settings tree**
([decisions](#the-masters-decisions) 23 and 24; [The settings
tree](#the-settings-tree-decision-24)), VS Code's settings in
`editor-settings.toml` beside `settings.toml`, under the Workspace's
`.vscode/settings.json` and `.devhub/editor-settings.toml`:

```toml
# ~/.config/devhub/editor-settings.toml
rust-analyzer.check.command = "clippy"      # a TOML dotted key is a path

[gopls]                                     # a table is the same path
staticcheck = true
# "gopls.staticcheck" = true                # quoted: one key with a dot, which names no setting (said)
```

A `settings` key in `[editor.language_servers.<name>]` is refused, saying
where it went.

`model/config.ts` validates the table. A change takes effect at the next
host start, and the page says so. A command the toolchain cannot resolve
is said once per Workspace, naming the directories searched. There are no
built-in server definitions.

#### Language servers from mason-registry

[Decision](#the-masters-decisions) 20: a server may name a package of
[mason-registry](https://github.com/mason-org/mason-registry) (Neovim
Mason's registry, Apache-2.0) instead of a program the place already has.
DevHub downloads it **on this machine**, keeps it, and delivers it to the
server's place, because that place (an SSH host, a container) may have no
internet; it is downloaded once and reused, like DevHub's delivered Node.
A `pkg:golang` package is the exception ([decision](#the-masters-decisions)
25): it is built **on the place**, with the place's own `go`.

```toml
[editor.language_servers.lua]
package = "lua-language-server"             # a mason-registry package
command = ["lua-language-server"]           # optional: its first word is one of the package's bins
languages = ["lua"]

[editor.language_servers.ts]
package = "typescript-language-server"
version = "6.1.0"                           # optional: absent, the locked version, else the registry's
command = ["typescript-language-server", "--stdio"]
languages = ["typescript", "javascript"]
```

- **The settings.** `package` (a registry name) and `version` beside the
  other keys; with `package`, `command` may be left out when the package
  has exactly one bin, and its first word, when given, must name one of
  the package's bins (the rest are its arguments: mason's bins carry no
  `--stdio`, so `command` is usually still written). Its first word
  resolves to the delivered file. `version` needs `package`.
- **The registry** is mason-registry's **latest release**
  ([decision](#the-masters-decisions) 21; `languageServers/registryFeed.ts`):
  the release its own workflow (`mason-org/actions/registry-release`) cuts
  on every push, whose asset `registry.json.zip` is the compiled
  `registry.json` of every `packages/<name>/package.yaml`. GitHub's REST
  API is asked for the latest release's `tag_name` (`GET
api.github.com/repos/mason-org/mason-registry/releases/latest`, a generic
  `User-Agent`); a tag other than the one kept is fetched: its
  `checksums.txt`, then `registry.json.zip`, which must hash to the sha256
  `checksums.txt` states or is refused, keeping the one DevHub has. It is
  kept at `<userData>/devhub/language-servers/registry/<tag>.json.zip`,
  with `registry/current.json` saying the tag, its sha256 and when GitHub
  was last asked (`checkedAt`); the release before it is removed.
  - **When it is asked**: at DevHub's start when the settings name a
    `package`, at the first need otherwise, and every 6 hours after
    (`REGISTRY_CHECK_MS`). A DevHub that starts with a copy reads it at
    once and asks again in the background only when `checkedAt` is 6
    hours old or more.
  - **Offline** DevHub works from the kept copy; a check that fails is said
    in main's log ("… could not ask GitHub …, and keeps `<tag>`"). With no
    copy and no network the package's server is `unavailable` with "DevHub
    has no copy of mason-registry and could not fetch one: …".
  - **The registry used is recorded**: each lock entry and each installed
    package's `devhub-package.json` say the release (`registry`) whose
    recipe installed it, and main's log says it at the install.
  - **The trust**: the registry's data comes from whatever its latest
    release says, a supply-chain risk the master accepted. What it moves
    is the recipe, never an installed package: those stay pinned by their
    `version` and the sha256 lock (below).
- **The target** is the place's, asked of it over `exec` (`uname -s`,
  `uname -m`, Node's `HOST_LIBC_PROBE`), so this Mac, an SSH host and a
  container are asked alike (`languageServers/target.ts`). It is matched
  as mason.nvim matches (`mason-core/platform.lua`,
  `installer/compiler/util.lua`): a target is `os[_arch[_env]]`, `unix`
  holds on Linux and macOS, `gnu`/`musl` must be the C library; of an
  asset list the **first** that holds is taken, in the registry's order.
  The package's directory is named by the place's most specific target
  (`linux_x64_gnu`, `darwin_arm64`).
- **The recipe** (`languageServers/registry.ts`, mason's compiler):
  `version_overrides` (`semver:<=`/`>=`/`=`), `supported_platforms`, the
  purl, `{{version}}`, `{{source.asset.bin}}` and the filters the
  registry uses (`strip_prefix`, `strip_suffix`, `to_lower`, `to_upper`,
  `take_if[_not](is_platform(…))`; any other expression is refused,
  naming it), and `file: "x.tar.gz:libexec/"` placements.
- **Sources.**
  - `pkg:github` release assets (GitHub's release download URL for the
    package's repository, version and file) and `pkg:generic` downloads:
    downloaded here, unpacked here in Node (`languageServers/archive.ts`:
    tar, tar.gz, zip and `.vsix`, a lone `.gz`). A link must be relative
    and stay inside the package; links are written after every file and
    directory, and an entry whose path passes through a link already
    written is refused, so nothing is written through one; a bin is made
    executable only when its real path is inside the package. `.tar.xz`,
    `.tar.bz2`, `.tar.zst` are refused when the recipe is read, before any
    download: Node reads none of them.
  - `pkg:npm`: npm, the one inside the Node DevHub delivers to hosts
    (`out/host-tools`, `lib/node_modules/npm`, unpacked once into
    `language-servers/npm/`), run here on Electron as Node: `npm install
--prefix <dir> --ignore-scripts --omit=dev --os <os> --cpu <arch>
--libc <glibc|musl>` with the package and its `extra_packages`, so the
    optional packages npm picks are the place's prebuilt ones. A package
    with `binding.gyp` (or `gypfile`) is refused: its native build would be
    this machine's, not the place's. DevHub runs no package's script: one
    with a `preinstall`, `install` or `postinstall` is installed without it,
    and each skipped script is said in main's log (refusing them all would
    refuse packages whose script only checks a prebuilt binary; this is
    not measured on real packages yet, see "Left"). An `npm:` or
    `node:` bin runs on the place's DevHub Node (`Runtime.nodeProgram()`,
    its environment the server's `env`): the place may have no `node`.
  - `pkg:pypi` ([decision](#the-masters-decisions) 22): wheels installed
    here by pip, run on the Python DevHub delivers. See **DevHub's
    Python** below.
  - `pkg:golang` ([decision](#the-masters-decisions) 25): built on the
    place with the place's `go`. See **Go packages** below.
  - **Refused**, each with a sentence naming the package, version, source
    and target: `pkg:cargo` (built from source with its toolchain), a
    `build` recipe, every other source (`gem`, `openvsx`, `nuget`, `composer`,
    `luarocks`, `opam`), a bin run by another runtime (`java-jar`,
    `dotnet`, `php`, `ruby`, …), a pypi package with no wheel for the
    place, and a target the package has no asset for (or no Python of
    DevHub's). Of the 608 packages of the registry release
    `2026-12-03-yearly-pink`, 354 (231 of
    them language servers) had a recipe DevHub follows for
    `linux_x64_gnu`, 254 for `linux_arm64_musl` and 353 for
    `darwin_arm64`, counted with `planPackage` over that
    `registry.json` (before the `.tar.xz` refusal moved into the recipe:
    a few fewer now).
- **DevHub's Python** (decision 22; `languageServers/python.ts`,
  `pip.ts`), delivered as DevHub's Node is:
  - **The build**: [python-build-standalone](https://github.com/astral-sh/python-build-standalone)'s
    `install_only_stripped` CPython (Astral's relocatable builds; its build
    scripts MPL-2.0, `LICENSE.python-build-standalone`; each distribution
    carries CPython's PSF licence and its libraries' in
    `python/lib/python3.13/LICENSE.txt`), release `20261201`, CPython
    3.13.18, pinned in `languageServers/fetch.ts` (`PYTHON`) per target
    with its sha256 from the release's `SHA256SUMS`: `linux_x64_gnu`,
    `linux_x64_musl`, `linux_arm64_gnu`, `linux_arm64_musl`, `darwin_x64`,
    `darwin_arm64`. The tarball's top is `python/`, its interpreter
    `python/bin/python3` (a link to `python3.13`), pip 26.3 inside. The
    x64 glibc build needs glibc 2.17 (its newest symbol version, checked);
    the musl builds are dynamically linked against `ld-musl` (checked), so
    native wheels load. A place with glibc older than 2.17, or a target
    not pinned, is refused.
  - **Not in the app.** It is downloaded on this machine the first time a
    `pkg:pypi` package needs it (the third exception of
    `bundled-binaries.md`), checked against the pin and kept as
    `language-servers/python/<sha256>.tar.gz`: six Pythons of ~30 MB
    each would be carried by every DevHub for the few who name a Python
    server. **Here** it is unpacked once, in Node, into
    `language-servers/python/<sha256>/`; **another place** is given the
    tarball as it is, by its digest, at
    `~/.devhub-server/python/<sha256>/` (`deliverArchive`, once per place,
    asked first), so the place never reaches the internet.
  - **pip runs here** on this machine's DevHub Python: `python3 -I -m pip
install --isolated --only-binary=:all: --index-url
https://pypi.org/simple --target <staging>/site --report …` with the
    package (`name[extra]==version`, the purl's `?extra=`) and its
    `extra_packages`. `-I` and `--isolated` keep out the person's
    `pip.conf`, `PIP_*` and user site. For a place whose target is not
    this machine's, pip is told the place's wheels: `--platform`
    `manylinux_2_<n>_<arch>` from the place's glibc down to 2.5 (and the
    `manylinux2014`/`2010`/`1` aliases), `musllinux_1_<n>_<arch>`, or
    `macosx_11_0_arm64`/`macosx_10_13_x86_64`, with `--python-version 3.13
--implementation cp --abi cp313 --abi abi3 --abi none`.
  - **Wheels only, everywhere.** A source distribution is built by running
    its own build, which DevHub does not run, as it runs no npm script; for
    another target it would also build for this machine, not the place. A
    package with no wheel is refused: "pip found no wheel for
    `<target>` (No matching distribution found for …). DevHub installs
    wheels only: a source build would run the package's own build here,
    for this machine and not the place".
  - **The lock** records each wheel pip installed by the URL and sha256 of
    its `--report`.
  - **The bins.** pip's scripts under `--target` name this machine's
    interpreter in their `#!`, so DevHub writes a launcher per bin,
    `devhub-bin/<name>.py`, that puts the package's `site/` first on
    `sys.path` (`site.addsitedir`, so `.pth` files hold) and runs mason's
    `pypi:<script>` as its `console_scripts` entry point (or a Python
    script pip placed), or `pyvenv:<module>` as `runpy.run_module(…,
"__main__")`. The command is `<the place's DevHub Python> -I
<launcher> …`: no `PYTHONPATH` set for the server, so nothing leaks
    into the programs it starts. A script that is a program (ruff's
    binary, were it a wheel) runs as itself.
  - **Checked for real** (here, Linux x64, with the real build and PyPI,
    not in the tests): the build unpacked by `archive.ts` runs pip;
    `basedpyright` 1.40.2 installed for `linux_x64_gnu` (with its
    `nodejs-wheel-binaries`) and `basedpyright --version` ran through its
    launcher; `python-lsp-server[all]` 1.15.0 installed for
    `linux_arm64_musl` and its pure launcher ran here.
- **Go packages** (decision 25; `languageServers/golang.ts`), as
  mason.nvim installs them (`installer/compiler/compilers/golang.lua`,
  `installer/managers/golang.lua`):
  - **The build**: `go install <module>@<version>`, the module
    `namespace/name[/subpath]` of the purl (`pkg:golang/honnef.co/go/tools@v0.8.2#cmd/staticcheck`
    builds `honnef.co/go/tools/cmd/staticcheck@v0.8.2`), then each of
    `extra_packages` as `<package>@latest`, as mason does; `GOBIN` is the
    package's staging directory. mason's golang source has no build
    options beyond these; DevHub omits mason's `-v` so the output is the
    errors alone. A `golang:<bin>` bin is the file `<bin>` at the
    package's top (`<bin>.exe` on Windows, mason's `bin_path`), checked on
    the place to be an executable regular file the build made.
  - **The place's `go`, never DevHub's.** A golang server only runs where
    Go is used, so DevHub provides no Go: `go` is resolved on the place as
    main resolves the person's git and docker (`resolveProgram("go", PATH)`
    under that place's login environment: this machine's, an SSH host's,
    a container's) and run by that absolute path. With none the server is
    `unavailable`: "this package is built with go, and go was not found
    on this machine (DevHub could not find 'go' on PATH (looked in: …))".
    The person's `GOTOOLCHAIN` is left as it is: a module that needs a
    newer Go is built as their own `go install` would build it (Go's
    default `auto` fetches that toolchain into the module cache, DevHub's
    area below; `local` fails, saying so). DevHub itself provides no Go.
  - **Where**: this machine builds into
    `<userData>/devhub/language-servers/packages/<name>/<version>/<target>/`
    like any package; an SSH host or a container into
    `~/.devhub-server/language-servers/packages/<name>/<version>/<target>/`
    there, through a staging directory, `devhub-package.json` written
    last. Nothing is delivered by digest: the binary is the place's own
    build. Once per place, package, version and target; another version is
    another directory, so writing `version` builds it.
  - **Go's state is DevHub's**: `GOPATH=<area>/path`,
    `GOMODCACHE=<area>/path/pkg/mod`, `GOCACHE=<area>/cache`, the area
    `language-servers/go/` (here under `<userData>/devhub/`, elsewhere
    under `~/.devhub-server/`). **One module and build cache per place,
    shared by every golang package DevHub builds there**: gopls,
    goimports and staticcheck share golang.org/x/tools and its
    dependencies, Go's caches are safe for concurrent builds, and the
    module cache is verified against `go.sum` and the checksum database,
    so sharing costs nothing in trust and saves downloads and compiles; it
    is never the person's cache, which DevHub neither reads nor writes.
    `go install -modcacherw` (an argument: a `GOFLAGS` variable would hide
    the person's `go env -w GOFLAGS`), so the area can be removed with
    `rm -rf`; `GOWORK=off`. A `GOCACHEPROG` (`go env GOCACHEPROG`, asked
    before the build: a cache program keeps the build cache outside the
    area, and an empty variable would not clear one set by `go env -w`)
    is refused, saying so. The rest of the person's Go settings (`GOPROXY`, `GOPRIVATE`, `GONOSUMDB`, their
    `GOFLAGS`, `GOTOOLCHAIN`, `go env -w`) are read as for them, as npm
    reads `.npmrc`. Checked once with the real Go 1.24.7 (github.com/koron/iferr
    v1.0.0 through `LanguageServerPackages.install`, not in the tests): the
    lock held its real `h1:` sum, nothing was written under the scratch
    `HOME`, and the area was removed with `rm -rf`.
  - **The installer and the program gate.** The program gate
    (`host/program`, `#judgedOnce`) judges a server's command at its
    spawn, not what main runs to install a package: npm and pip are
    DevHub's own (DevHub's Node and Python), and `go` is the person's, by
    the absolute path resolved under the place's login PATH (a container's
    includes its dev container's `remoteEnv`, which the repository writes,
    as it writes the container's image), not a terminal's or `direnv`'s.
    It runs with its working directory the
    staging directory in DevHub's package area, so no Workspace's
    `go.mod`, `go.work` or `toolchain` line is read, and
    `go install <pkg>@<version>` reads no main module. The built bin is
    DevHub's own like any package's (`delivered: 1`), judged only for
    being in the Workspace's folder.
  - **The lock** records the version and, per target, the modules
    `go version -m` says the binary was built from (`mod`, `dep`, `=>`,
    as `golang:<module>@<version>` with its `h1:` sum): a module whose
    sum changes for the same version is refused. A bin whose
    `go version -m` fails, or states no `mod` line with an `h1:` sum, is
    not installed. The binary's digest is not locked: the same target
    built by another `go` differs. The Go named in main's log is the one
    `go version -m` says built the binary (with `GOTOOLCHAIN=auto`,
    perhaps not the `go` DevHub ran). Whether a place has the install is
    asked of it first; a question that fails is said, never taken as
    "not installed" (which would build over a working install).
  - **Failures**, said as the server's `unavailable` and in main's log: no
    `go` (above), and a failed build with its last 15 lines, links cut to
    their host ("go install golang.org/x/tools/gopls@v0.24.0 failed (exit
    1): … reading https://proxy.golang.org/…: 404 Not Found (built with
    /usr/local/go/bin/go on this machine)"); nothing is left of it. A
    build must finish within 9 minutes (`GO_BUILD_TIMEOUT_MS`), inside
    the host's 10-minute wait.
- **Installed here** at
  `<userData>/devhub/language-servers/packages/<name>/<version>/<target>/`,
  through a staging directory, `devhub-package.json` (its bins) written
  last: the directory holding it is an install, once per package, version
  and target.
- **Integrity: the lock**, `language-servers/lock.json`
  (`languageServers/lock.ts`). mason defines few checksums, so the first
  install records, per package, the version and per target each
  artifact's URL and sha256 (npm's tarballs by their `resolved` URL and
  npm's `integrity`). The same URL for the same version hashing otherwise
  is refused, saying to delete the package's entry to accept it; a lock
  that cannot be read is said and never replaced.
- **Updates are explicit.** A server with no `version` takes the lock's
  version, so the registry moving to a newer release never updates a
  server by itself; the registry's version is taken only at the first
  install. Updating is writing `version` (an Update action in the settings
  window, which would write it, is not built yet: "Left").
- **Delivery.** This machine runs the package from its directory. Any
  other place is given the tree as one gzipped tar, the same bytes for
  the same tree, at `~/.devhub-server/language-servers/<sha256>/`
  (`deliverArchive` in `extensions/deliver.ts`, the extensions' delivery
  made general: once per place per digest, staging and rename, present
  when `devhub-package.json` is there; the place is asked first, with no
  bytes, so an archive already there is not sent again: extensions too).
  Nothing on the place reaches the internet, except a golang package's
  build there (its `go` fetches modules as the person's would).
- **Running.** Main resolves the settings' servers when a toolchain host
  asks (`host/configuration`: `languageServersWire` with
  `LanguageServerPackages`, `main/languageServers/packages.ts`), the
  packages concurrently, so the host (which waits up to 10 minutes) gets
  every server; the command is the delivered bin. Nothing else changes:
  LS1's lifecycle, decision 16's stop and resume, `:lsp info`. **Never
  swallowed**: a package that could not be had makes the server's wire
  carry `unavailable` (`LspServerConfigWire.unavailable`: the package, the
  place, the target and what failed), said in main's log; the host never
  starts it and shows it `failed` with that sentence (status item, `:lsp
info`).
- **Attribution.** mason-registry is Apache-2.0; its licence is
  `apps/desktop/src/main/languageServers/LICENSE.mason-registry`. DevHub
  ships none of its data: the registry is downloaded from its release.
- **Tests** (`languageServers/packages.test.ts`): target reading and
  matching, mason's first match; recipes (placements, `.gz`, zip,
  generic, npm's extra packages, overrides) and every refusal; mason's
  expressions; archives (tar with long names and links, read back by the
  system's tar; zip; nothing written through a link); the lock's refusal;
  the registry's latest release followed against a fake GitHub (kept,
  read offline, a stale check that fails said and the copy kept, a new tag
  taken and the old zip removed, the same tag only asked, a zip that does
  not hash to its `checksums.txt` refused, no copy and no network said), a
  server kept on its locked version when the registry moves, the registry
  recorded in the lock; and, against a fake fetcher and a fake `npm-cli.js`
  (its argv checked), a package installed and run here, delivered once to
  the fake SSH host (two callers, one download, a second DevHub sending
  nothing), into the fake container under its home, an npm package's bin
  run by Node, a skipped script said, a native build refused, and a
  changed artifact refused through the lock. A pypi package, against a
  fake Python (served by the fake fetcher under a test pin) whose pip is a
  fake that lays out wheels from a fake index: the requirements with the
  extra and the extra packages, pip's platform flags for another target
  and none for this machine, the launchers (a console script, a module;
  run by this machine's `python3` when it has one), the program bin, the
  lock from the report, DevHub's Python and the package delivered to the
  fake SSH host and into the fake container by digest, a package with no
  wheel for the place refused, and a target with no Python refused. A
  golang package, against a fake `go` script (no network): the plan
  (the module, a `#subpath`, extra packages `@latest`, the bins,
  `go version -m` read for the lock), a build here with Go's variables
  and working directory checked and the bin run, one build for two
  callers and none for a second DevHub, another version built anew and
  locked, the subpath and extra packages built, no `go` said, a failed
  build said with the end of its output and links cut and nothing left,
  a `GOCACHEPROG`, a failing `go version -m` and one with no `mod` sum
  refused, a failed question whether it is installed said with the
  install kept, and a build on the fake SSH host and in the fake container under their
  homes with nothing delivered. The expectations follow the
  machine the tests run on (its target, npm's flags), so they run on
  macOS and Linux alike.
- **Not checked against real packages.** Running npm and downloading
  real assets from this agent's sandbox was refused by its permission
  check, so npm's `--libc` flag (npm 11.19.1, the bundled Node's), the
  platform optional packages for another target, and real release
  archives (lua-language-server's tar.gz, rust-analyzer's `.gz`, a zip)
  went through the code only with fakes. A registry release
  (`2026-12-03-yearly-pink`, then pinned) was downloaded and its digest
  checked, and `planPackage` was run over all 608 of its packages for three
  targets with no error but a `PackageRefused`. GitHub's REST API is
  refused from the agent's sandbox, so the latest-release check ran only
  against the fake GitHub; `releases/latest/download/checksums.txt` on
  github.com was fetched by hand and stated the zip's digest
  (`2026-12-03-husky-lotion`).
- **Left.** The settings window shows a server's package and version but
  has no "update available" and no Update button yet (the extensions'
  shape would serve). A pypi package with no wheel (an sdist only) is
  refused rather than built. `.tar.xz` packages wait for an xz reader. The checks above against real
  packages. Go packages: not built with a real `go` against the network
  here; Go's telemetry (Go 1.23+) may still write counters under the
  person's config directory (`go env GOTELEMETRYDIR`); a build that times
  out may leave its `go` running on the place and its `.building`
  directory and log behind; a place's Go area is never cleaned (old
  versions' builds stay); the first build on a place holds up that place's
  other servers, which `host/configuration` answers together, for up to
  9 minutes; the person's `GOFLAGS` (and a dev container's `remoteEnv`)
  could hold `-toolexec` or put a folder of the repository on the PATH.
  The recipe count above (354 of 608) predates golang and is stale.

#### Languages, roots and feature switches (LS16)

Gaps the master's Neovim setup showed when it moved to DevHub
(`code/devhub/settings.toml` in the master's dotfiles).

- **Languages.** A server's `languages` are the Editor's language ids, the
  buffer's `'filetype'`, which is also the `languageId` its documents are
  opened with. `monaco/load.ts` registers every Monarch grammar Monaco 0.58
  ships (each `languages/definitions/*/register.js` but HCL's, 80 modules: `c`, `cpp`,
  `csharp`, `java`, `kotlin`, `lua`, `ruby`, `php`, `sql`, `ini`,
  `dockerfile`, `xml`, `swift`, `scala`, `r`, `perl`, `powershell`, …), each
  with Monaco's extensions and file names, and registers the rest itself
  (`registerLanguage` there):
  - `terraform` (`.tf`), `terraform-vars` (`.tfvars`) and `hcl` (`.hcl`),
    all three over Monaco's HCL grammar, instead of Monaco's one `hcl` for
    all: terraform-ls opens a document by `terraform` or `terraform-vars`
    (its `internal/lsp/language_id.go`).
  - `json` and `jsonc` (`.jsonc`, `tsconfig.json`, `jsconfig.json`,
    `deno.json`, `devcontainer.json`, `.eslintrc`, `.babelrc`, …): Monaco
    has JSON only as a language service with its own worker, which the
    Editor does not load. One small grammar (`monaco/grammars/json.ts`);
    only `jsonc`'s configuration has comments.
  - `toml` (`.toml`, `Cargo.lock`, `uv.lock`, `poetry.lock`, `Pipfile`):
    `monaco/grammars/toml.ts`.
  - `nim` (`.nim`, `.nims`, `.nimble`): `monaco/grammars/nim.ts`, keywords,
    numbers with their suffixes, strings (raw, triple quoted, `fmt"…"`),
    `#`, `##` and the nesting `#[ ]#`, pragmas; `#` and `#[ ]#` are its
    comment facts (`gc`, `gq`), folding by indentation (`offSide`).
  - DevHub's grammars are bundled with `load.ts` (they are small); their
    tokens are made and their configuration set the first time a model has
    the language, as Monaco's own. Large-file mode is Monaco's and
    unchanged: a model past the threshold is not tokenised, whatever its
    language.
  - **A file's language** (`languageForPath`, `languageConfig.ts`): a
    language naming the file exactly wins, else the longest extension the
    name ends in, the first registered on a tie (`.pp` is pascal's, ahead
    of ruby's), in any case; else plain text. Before, the first language
    whose extension matched won, which with 80 languages would have made
    `tsconfig.json` plain JSON.
- **Glob root markers.** A `root_markers` entry holding `*`, `?`, `[` or
  `{` (`isRootMarkerGlob`, `ipc/extensionHost.ts`) is a glob of one name,
  matched (`globRegex`, LSP's glob syntax, `server.ts`) against the entries
  of each directory while walking up; a directory that is missing or may
  not be listed holds none, any other failure is thrown. A glob with a `/`
  is refused by `model/config.ts`. A plain marker is looked for as before
  (`existsSync`), so `.vim/` still works.
- **`root_required = true`** (lspconfig's `workspace_required`): a file
  under no marker is given no server of that name: no fallback to the
  Workspace's folder or the file's directory (`#serverFor` answers none).
  It needs `root_markers` (refused otherwise). With no instance, `:lsp info`
  shows the configured server `idle` (`serverRows`).
- **`disable = [...]`**: features never asked of that server. The names
  are LSP's `textDocument` client capabilities (`LSP_CLIENT_FEATURES`,
  `ipc/extensionHost.ts`; an unknown or repeated name is refused):
  - each named one is left out of the `capabilities` the server's
    `initialize` carries (`clientCapabilitiesWithout`, `convert.ts`), so a
    server that heeds them neither provides nor registers it;
  - the features it maps to (`disabledFeatures`: `rename` is `rename` and
    `prepareRename`) are left out of what the server provides (`lsp/provides`:
    its static and registered features, and their trigger characters),
    whatever it says, so the page never asks;
  - and a request for one is refused by the host without reaching the
    server (`… is switched off in its settings (disable)`).
  - `inlayHint`, `codeLens`, `documentHighlight` and the others DevHub asks
    of no server yet are accepted: they are off already, and stay off for
    that server once DevHub has them. There is no global switch: the
    master's Neovim `LspAttach` that turned four of them off for every
    server is a `disable` on each server.
- **Where they reach.** `LanguageServerConfig.rootRequired`/`disable`
  (`model/config.ts`, read, validated and written back), the settings wire
  (`SettingsLanguageServerWire`) and window (its help names them),
  `LspServerConfigWire.rootRequired`/`disable` (`languageServersWire`,
  `packages.ts`; a part's servers have `false` and none), the reference
  (`configReference.ts`) and `settings/errorMessage.ts`.
- **Tests.** `monaco/languages.test.ts` (a file's language for every
  family above, aliases, the new grammars' facts and tokens, Nim's folding,
  a large Nim model in large-file mode), `model/config.test.ts` (read,
  written back, each refusal with its field), `lsp/client.test.ts`
  ("roots and features a server's settings choose (LS16)": glob markers on
  a temporary tree, `root_required` with two files against the fake server,
  `disable` in the initialize params, the provides and a refused request),
  and the Electron case "language facts" (Nim's comments).

### What the client does

- **One server per (name, root).** It starts at the first `didOpen` of one
  of its languages under that root, and stops 1 minute after its last
  buffer closes.
- **Sync.** Incremental `didChange` comes from `TextBuffer`'s
  `ContentChange`, with `didSave` and `didClose`, in the `utf-16`
  encoding.
  - URIs are the toolchain's paths: the host maps each machine path
    through the `PathMap` and maps every path in an answer back.
  - A path in an answer outside every mount is a container file.
  - A `list` or `page` buffer is never sent, and neither is a buffer in
    Monaco's large-file mode (its status says so).
- **Server → client.**
  - `window/showMessage` is a notification, and `logMessage` goes to the
    log.
  - `window/showMessageRequest` is a quick pick question.
  - `$/progress` is a status item.
  - `workspace/configuration` answers from `settings`.
  - `workspace/applyEdit` goes to the edit applier.
  - `window/showDocument` is an Editor open, or the browser for a URL.
  - `client/registerCapability` covers dynamic features and file
    watching: `fs.watch` where the host runs. In a container that is the
    bind mount's view, so a machine change is seen through it.
- **Logs.** Each server's stderr and log messages are kept in memory (the
  last 2 MiB). `:lsp log {name}` shows them as a `list` buffer. They are
  never written to disk.
- **Status and commands.** The status bar's language item gains the
  server's state. `:lsp info`, `:lsp restart [name]` and
  `:lsp stop [name]` follow Neovim 0.12's `:lsp`.

As built (LS1):

- **Where it runs.** `src/extensionHost/lsp/` (`client.ts` the page's side
  and the servers by (name, root), `server.ts` one server, `connection.ts`
  LSP's framing and JSON-RPC, Microsoft's `vscode-jsonrpc` since decision
  14 ("As built (decision 14)"), `convert.ts` positions, paths, requests and answers,
  `docText.ts` the host's copy of each document, `writeGate.ts`). Every
  host runs the client; a host is given the servers of its roles.
- **Configuration: `host/configuration`.** The host asks main on its
  control port once, at its start (`HostConfiguration`: `folder`, the
  Workspace's on its machine, `null` for the UI host; `servers`,
  `LspServerConfigWire[]`; `mounts`, the toolchain's `docker inspect`
  mounts or `null` for the machine). Main answers from
  `ExtensionHostsPorts.languageServers(workspace, roles, place)` (async;
  `main/extensionHosts/servers.ts`: the settings' table, to a host with
  the `toolchain` role), `WorkspacePlaces.info.folder` (XT3's) and the
  place's `paths.mounts`. Each server carries its `source` (`settings`, or
  `part` with its extension). **A part's declared servers** (XT3's
  manifest `servers`) are joined after the settings' by
  `partServersWire` (`servers.ts`, through `HostsExtensions.config` and
  `deliver`): each runnable extension's `machine`/`toolchain` part of the
  host's roles, approved for that role (declaring a server is
  in what the approval shows; `languages` is the part's API to its own
  servers, not their running), named by its `id`, `${extension}` the
  extension delivered on the place and `${root}` the folder as the place
  sees it; no root markers, settings or init options. A name already
  taken (settings first) is not run, and said in main's log and the
  host's; so is a part whose extension could not be delivered. The host
  waits up to 10 minutes for the answer (a delivery over ssh). The UI host
  gets the `ui` parts' (LS14, "As built (LS14)"). Every page message waits for the answer, in order, so
  `lsp/servers` lists each configured server `idle` before any starts.
- **Roots.** The nearest ancestor of the file (as the server names it)
  holding a `root_markers` entry, looked for in the host's own file
  system; else the Workspace's folder mapped into the toolchain; else the
  file's directory. A glob marker, and `root_required` (no marker: no
  server), are LS16's ("Languages, roots and feature switches (LS16)"). A server stops (`shutdown`, `exit`, a kill after 2 s)
  when its Workspace has been inactive for 5 minutes, and starts again with
  its documents when it is active (decision 16; the "1 minute after its
  last document closes" stop is gone).
- **The program** is resolved on the host's own `PATH` (a toolchain host's
  environment is its place's); one not found fails the server with
  `<name>: <program> was not found on PATH (searched …)`, shown in the
  status item's tooltip and `:lsp info`.
- **Initialize.** `processId`, `clientInfo` DevHub, `rootUri`, one
  workspace folder, `initializationOptions` when not empty, and
  `CLIENT_CAPABILITIES`: `positionEncodings: ["utf-16"]`,
  `snippetSupport: false`, links, hierarchical symbols, code action
  literals, `prepareSupport`, `workDoneProgress`, `showDocument`,
  `applyEdit` with `documentChanges`, `resourceOperations` (`create`,
  `rename`, `delete`) and `failureHandling: "textOnlyTransactional"`,
  `configuration`,
  `didChangeWatchedFiles` registration. A server answering another
  `positionEncoding` is failed. `initialized`, then
  `workspace/didChangeConfiguration` with `settings` when not empty.
- **Sync.** `doc/*` as X4 sends them. A document opened while its server
  starts is sent at `initialized` with its text and version as they are
  then (changes meanwhile are in it). `didChange` is incremental, the
  page's ranges less one; a server whose `textDocumentSync` is full is
  sent the whole text, one that syncs none nothing. `didSave` carries the
  text when the server's `save.includeText` asks.
- **Paths.** `PathMap` both ways (`pathMapFromMounts` of the mounts): a
  machine file in through the binds, a `toolchain` file as it is; a
  machine file no mount holds is never sent, and said once (`lsp/message`
  and the host's log). In an answer a path maps out, or is
  `{ on: "toolchain" }`. Diagnostics are matched to documents by the
  decoded path, not the URI's spelling.
- **Requests.** `lsp/request` → the feature's method
  (`LSP_FEATURE_METHODS`, now in `ipc/extensionHost.ts`, which `hosts.ts`
  names too) → the core's `Answer`: `Location | Location[] |
LocationLink[]`; hover's `MarkupContent`, `MarkedString` or a list (plain
  text escaped as Markdown, a list joined by `---`); completion's list or
  array (the text edit's text and range, kinds by LSP's name in lower
  case); `DocumentSymbol` or `SymbolInformation`; a `Command` or a
  `CodeAction` (a code action's context is the server's own diagnostics
  overlapping the range); `WorkspaceEdit`'s `documentChanges` or
  `changes`, its version the page's, and its file operations (`create`,
  `rename`, `delete` with their options; LS6). `prepareRename`'s placeholder, when the server gives a
  bare range or `defaultBehavior`, is read from the host's copy of the
  text. **Formatting's options** are the request's `tabSize` and
  `insertSpaces`, which the page always sends (LS9); a request without them
  is an error of the host.
- **Cancellation.** `lsp/cancel` sends `$/cancelRequest` for the token's
  request; the server's `RequestCancelled` (`-32800`) is the answer. A
  server's errors keep their codes on the page's port.
- **Server → client.** `window/logMessage` and stderr to the server's
  log; `window/showMessage` → `lsp/message` (a message on the page, an
  error's in the error colour); `$/progress` → `lsp/progress` (the status
  item: `rust-analyzer: Indexing 40%`, until it ends);
  `window/showMessageRequest` → `lsp/ask` (DevHub's quick pick, the
  actions as rows); `window/showDocument` → `lsp/showDocument` (a file
  opens in the current window at the selection, a container file as one
  since CW6; a web page, `http:` or `https:`, opens through DevHub's one
  link opener since CP2: `EditorBridge.openEditorLink` →
  `devhub:editor:open-link` → main, the Workspace's own browser for a web
  page, the system's for another scheme, a `devhub:` link refused; the
  answer is `success: false` with the failure said when it fails);
  `workspace/applyEdit` → `lsp/applyEdit`, converted as an answer's edit,
  carried out by the page's edit applier (LS6);
  `workspace/configuration` from `settings` by dotted section;
  `workspace/workspaceFolders`; `client/registerCapability` and its
  unregistration (the features by method, joined into `lsp/provides`;
  `didChangeWatchedFiles` is the root's one watcher on the host, shared by
  all its servers (`extensionHost/lsp/rootWatcher.ts`): heavy directories
  (`.git`, `node_modules`, `target`, `dist`, `out`, `build`, virtual
  environments, caches) left out unless a pattern names one; on Linux a
  walk of its own, asynchronous, one watch per directory, elsewhere the
  platform's recursive watch; no file system call per event, the renamed
  paths `lstat`ed at the flush; matched against each server's globs, its
  literal prefix first, sent in 100 ms batches); `workDoneProgress/create` and
  the `*/refresh` requests answered `null`. Anything else is
  `MethodNotFound`, said in the server's log.
- **Restarts and logs.** A server that dies is started again under the
  hosts' `RestartBudget` (5 in 3 minutes, `extensionHost/restarts.ts`), its documents opened again as
  they are now; past it, `failed` with its last 5 lines of stderr. Its
  diagnostics are cleared at its death. Each server name's log is the last
  2 MiB of lines (`[root] …`), never written to disk.
- **Back-pressure** (X1's left item). A link host's `process.stdout.write`
  answering false closes the `WriteGate` until `drain`; each server's
  stdout reader pauses after a chunk while it is closed, so a server's
  volume waits in its pipe. The UI host's ports (a utility process's
  `MessagePort`s) give no such signal and are not gated.
- **The host's end.** On stdin's EOF, and on any exit, the host kills its
  servers.
- **`:lsp`** (`core/ex/commands/lsp.ts`, the core's `ExContext.lsp:
LspHost`, given as `createEngine({ lsp })`; the page's in
  `page/languageServers.ts` over `PageHosts.info`/`act`/`log`):
  `:lsp [info]` a table (name, host, state, root, pid, documents,
  restarts, message; a configured server with no document is `idle`),
  `:lsp restart [name]`, `:lsp stop [name]` (every server without a name;
  `Restarted …`, `Stopped …`, or `No language server is running to …`),
  `:lsp log {name}` a list buffer `LSP log: {name}` in a split below. Each
  waits as `:terminal` does; an unknown name is `E: DevHub: no language
server is named … here`. New rows: `host/configuration`, `lsp/info`,
  `lsp/restart`, `lsp/stop`, `lsp/log`, `lsp/ask`, `lsp/showDocument`,
  `lsp/applyEdit` (requests), `lsp/message`, `lsp/progress`
  (notifications); `LspServerInfo` is unchanged.
- **Imports from `main/`.** The host imports one pure `main/` module,
  `main/runtime/pathMap.ts` (one fact in one place); `purity.test.ts`
  allows exactly it and checks that it imports nothing but `node:`. The
  restart rule is XT3's `extensionHost/restarts.ts`.
- **Checked against a real server.** pyright 1.1.414 (`pyright-langserver
--stdio`, offline): diagnostics, hover and a definition mapped back to
  the machine path; `client.test.ts` runs it where the program is on
  `PATH`, and the fake server everywhere.
- **Left.** "A change takes effect at the next host start, and the page
  says so": the host reads its servers at its start, but the page does not
  yet say so when the settings change. Lifecycle's "Start" rule (a
  Workspace's hosts only once a buffer of a configured language opens),
  which X4 left to LS1, is not built: every page has its hosts from its
  start; the page would need the configured languages before any host
  runs. A directory the watcher cannot watch (the inotify limit, a
  permission) is said in the servers' logs, and the rest is still watched.
  (Measured on DevHub's checkout with its `node_modules`: Node's recursive
  watch held the event loop 4.5 s and took 25 561 inotify watches; the
  root watcher, 147 watches and no stall over 13 ms.)

**As built (LS14).** A `ui` part's servers, in the UI host on this Mac:

- **Which.** Main's `uiServersWire` (`main/extensionHosts/servers.ts`):
  each runnable extension's `parts.ui.servers`, bundled or approved for
  `ui` (the approval shows each as `host.exec` with its command), `source`
  `part`, no root markers, settings or init options. `${extension}` is the
  extension's directory here, `${node}` this Mac's Node
  (`ExtensionHostsPorts.uiNode()`, `localRuntime().nodeProgram()`: the
  app's Electron, `{ ELECTRON_RUN_AS_NODE: "1" }`); a command using
  `${root}`, or a name already taken, is not run, and said in main's log
  and the UI host's. `partServersWire` resolves `${node}` too, with the
  place's `nodeProgram()`; a Node unavailable there is said and the server
  not run. `LspServerConfigWire.env` carries the program's environment,
  set on top of the host's for that server only (the host still deletes
  `ELECTRON_RUN_AS_NODE` from its own). The UI host's `host/configuration`
  is `{ folder: null, servers, mounts: null }` (`UI_CONFIGURATION` is
  gone).
- **Live.** The UI host lives as long as DevHub, so its servers are not
  "the next host start's": main sends `host/servers` (main → the UI host)
  after `reconfigure()` (an install, a change of the extensions) and after
  each `ext/approve`. `LspClient.reconfigure(servers)`: a server no longer
  named, or named with another command, is stopped and forgotten
  (`#retire`); a new one is given every open document of its languages;
  the pages hear `lsp/serversChanged` and open or close their documents as
  they do for any host.
- **DevHub's servers, not a Workspace's.** The UI host's client is given
  `folderOf` (`LspClientOptions`): its servers are one per name (not per
  root), fed by every Editor page (`attachPage(rpc, workspace)`), the
  paths as each page has them (`mounts` `null`: no `PathMap`; an SSH
  Workspace's paths reach it unchanged though this Mac has no such file).
  Each page's messages wait, in order, for its Workspace's folder, asked of
  main (`host/folder { workspace }` → `{ folder }`, the Workspace's on its
  machine; a failure is said and the folder taken as none). The root is
  the folder of the first Workspace that gives the server a document;
  `workspaceFolders` (in `initialize` and `workspace/workspaceFolders`) are
  the folders of the Workspaces holding one of its documents, in the order
  they came (`LanguageServer.setFolders`, `folders`). A server that says
  `workspace.workspaceFolders.changeNotifications` (or registers
  `workspace/didChangeWorkspaceFolders`) is sent the change; one that does
  not keeps its `initialize`'s, said in its log, and gets the list at its
  next start. They do not follow a Workspace's activity (decision 16): they
  are DevHub's, as a page's `ui` part is, and run on through
  `broker/suspend`. A server's `window/showMessage` and progress go to the
  pages holding its documents (every page when it holds none).
- **One path, one document.** Two Workspaces may hold the same path (two
  machines, or the same folder twice). A server is sent one `didOpen` per
  URI: the second page's document is not given to it, and that page is
  told (`lsp/message`, a warning) and the server's log says so.
- **A part's messages to them** (decision 14). The broker is in the UI
  host, so there is no port between it and the UI host's client: `entry.ts`
  makes an in-process pair (`localChannels()` in `host.ts`: JSON-copied
  messages a turn later, held until the other end listens),
  `ExtensionHost.connectBroker` gives one end to `LspClient.attachBroker`
  and `Broker.attachUiServers` the other to `BrokerLanguages.attachUi`. So
  `lsp/part/*` is one wire for every host. A `ui` part's `sendRequest`,
  `sendNotification`, `onRequest`, `onNotification` and `middleware` go
  there (refused, saying so, when it is not attached); its subscriptions'
  Workspace is `null`; the UI host's port speaks for `ui` parts' servers
  alone, and a Workspace's host for its `machine`/`toolchain` parts' alone.
  A ui part's server, one per name, is never ambiguous.
- **The page** needs nothing new: X4's `PageHosts` already sends each
  buffer to every host with a server taking its language, the UI host's
  included, and merges the UI host's answers last.
- **Tests.** `lsp/client.test.ts` ("the UI host's servers (LS14)": one fake
  server fed by two pages, an SSH Workspace's path unchanged, the second
  Workspace's folder sent as a change and removed when its document
  closes, the same path from two pages refused and said; servers taken
  again live, a new one given the open document, a gone one stopped);
  `broker.test.ts` (a `ui` part's request, subscription and notification
  over the in-process port; refused before it is attached; a machine
  part's server not the ui part's); `servers.test.ts` (approved or bundled,
  `${root}` and a taken name refused); `hosts.test.ts` (the UI host's
  configuration, `host/folder`, `host/servers` after `reconfigure` and an
  approval, `${node}` this Mac's); the Electron test (`test/extensionHost`):
  the real UI host running the fake server by `${node}` on Electron as Node,
  fed by two Workspaces' pages, one `initialize`, both paths as given.
- **Left.** A Workspace's folder that changes while its page is attached
  is not followed (its pages are attached again with a new UI host or
  page). Copilot's own messages (sign-in, status, `didFocus`) are CP2's,
  through `ctx.languages`.

**As built (LS3).** The jumps over `LanguageFeatures`:

- `gd` (`definition`) and `gD` (`declaration`) are deferred motions
  (`MotionResult.defer`) while the buffer's servers provide the feature,
  in normal mode and after no operator; otherwise they are S2's text
  search, so `dgd` and visual `gd` search text. A server's error is the
  motion's error (`E: <server>: <words>`); the text is never searched
  instead. No answer is `E: <server>: no definition found`; several, the
  first.
- `CTRL-]` and `CTRL-W ]` (above) go to the first definition; `grt` and `gri`
  with several answers open a read-only result list below the window
  (`core/locations.ts` `locationListText`, `path:line:col:text` as the grep
  list's, so `<CR>` opens a line). Text is on the lines of the current
  buffer only: the other files' lines have none (and so no column), until
  something can read them.
- New: `ChangeContext.jumpTo(JumpLocation)` (a deferred motion's jump, for
  an action's answer) and `core/locations.ts`, which LS5 reuses.
- A container file (`on: "toolchain"`) opens as its own marked buffer
  (CW6), as for a deferred motion.

**As built (LS5).** `grr` and `gO`:

- `grr` (`actions/references.ts`) asks `references` with
  `includeDeclaration: true` and always opens the result list below the
  window, even for one answer (`references: N locations`); no answer is `E:
<server>: no references found`. `showLocationList` (`core/locations.ts`)
  is the list LS3's `grt`/`gri` share.
- `gO` asks `documentSymbol` and hands the answer to the new port
  `SymbolPicker` (`core/languageFeatures.ts`: `CommandContext.symbols`,
  `LanguagePorts.symbols`, `noSymbolPicker`, `FakeSymbols`), wired in the
  controller to `Pickers.showSymbols` (`controller.symbolPicker`, set by
  `main.tsx`). The picker has a source `symbols` and an item `symbol`
  (`page/picker/symbols.ts` `symbolItems`): the tree in document order, a
  nested symbol with its containers' names (`S.f`) and LSP's kind beside it
  (dim), fuzzy-ranked by name, the preview on the buffer at the symbol.
  `<CR>` `<C-v>` `<C-x>` open the file at the symbol's name (the jump list
  told). The buffer needs a file. Flat `SymbolInformation` answers are
  already tree-shaped by the host (`convert.ts` `documentSymbolsOf`).
- Keys typed while `gO` waits are held and given to the window after the
  answer, not to the picker's query.

**As built (LS7).** `grn`, and the two seams LS8 shares:

- `grn` (`actions/rename.ts`): with `prepareRename` provided, it asks it
  (short deadline; `null` is `E: <server>: cannot rename here`) and starts
  from its placeholder; without it, from the word under the cursor (letters,
  digits, `_`; none is `E: no word under the cursor to rename`). The name is
  typed in DevHub's quick pick (`ports.ask` with `input`, title `Rename`,
  default the name); a cancel, an empty or an unchanged name does nothing.
  Then `rename` at the original position (long deadline) and
  `ctx.edits.apply(edit, ctx)`; the three waits are one command and one undo
  step.
- **A wait for a person.** `awaitResult(..., { deadlineMs: "person" })`
  (`Engine.suspendForResult`): no deadline timer and no busy status; keys
  typed meanwhile are held as for any wait. Never a large `deadlineMs`
  (timers over 2^31-1 ms fire at once).
- **A wait that ignores the text.** `awaitResult(..., { ignoreChanges:
true })` skips the "buffer changed while waiting" check (LS8's
  `executeCommand`).
- **`Prompts`** (`core/languageFeatures.ts`; `CommandContext.prompts`,
  `LanguagePorts.prompts`, `noPrompts`, `FakePrompts`): `choose({ title,
question, rows })` and `input({ title, question, default })` as
  `Pending`s that answer `undefined` on a cancel; the controller's are
  `ports.ask` (DevHub's quick pick). They start when waited on and cannot be
  taken back (`cancel` is a no-op: a late answer is ignored).

**As built (LS8).** `gra` (`actions/codeAction.ts`):

- Normal mode asks at the cursor (an empty range); visual mode at the
  selection (the character under its end included, `V` whole lines) and
  returns to normal mode. The answer goes to the quick pick (`Prompts.choose`,
  title `Code actions`): the preferred ones first, LSP's kind as the row's
  detail, a disabled one with its reason as `unavailable` (not choosable). No
  action is the message `No code actions available`.
- A chosen action's edit goes to `ctx.edits.apply` in the command's undo
  step; its command runs afterwards (an edit and a command: the edit
  first). The command is the new request `executeCommand` (`Requests`,
  `LspFeature`, `workspace/executeCommand`; provided by
  `executeCommandProvider`; the host answers `null`, the command's effects
  being the server's `workspace/applyEdit`). It goes to the server that
  offered the action: `PageHosts.request` tags every `CodeAction` with its
  `server` while merging and `executeCommand`'s `at` names it (a server that
  does not serve the buffer is an error).
- The command's wait is `{ deadlineMs: DEADLINE_MS.long, ignoreChanges:
true }`: the server's `workspace/applyEdit` arriving meanwhile is applied
  on the page's path as an undo step of its own, and moves the buffer
  without failing the command. `codeAction/resolve` is not built: the client
  advertises no `resolveSupport`, so servers send edits whole.
- Tests: `actions/codeAction.test.ts`, `page/hosts.test.ts` (tagging and
  routing), `client.test.ts` (the fake server's references, symbols, code
  action and a command whose `workspace/applyEdit` precedes its answer).
  The fake server (`fixtures/fakeServer.mjs`) now also answers formatting
  and range formatting (LS9) with the options it was sent.

**As built (LS9).** Formatting (`core/formatting.ts`):

- `rangeFormatting` and `formatting` take `tabSize` and `insertSpaces` in
  `at`: the buffer's effective `'shiftwidth'` and `'expandtab'`, as
  Neovim's `make_formatting_params` does (`formatOptions`). The host sends
  them as given and no longer falls back to 4 spaces: a request without
  them is an `AnswerError`.
- `=` (`operators/shift.ts`) and `gq` (`operators/format.ts`) with a
  `rangeFormatting` provider ask it once per run of whole lines (the lines
  of the targets, overlapping and adjacent runs one; N cursors are one
  request per run), wait for every answer (`allPending`, long deadline) and
  make all the edits through `ctx.edit` in the command's undo step and `.`.
  Edits that overlap fail the command with `E: the formatter's edits
overlap`, nothing changed. Cursors: `=` on the first line of each target
  at its indent, `gq` on the first non-blank of the last line, both mapped
  through the edits. Without a provider `=` keeps the previous line's
  indent (O2) and `gq` is Vim's formatter (O4).
- **`gw` is unchanged**, and never the server's: `:help gw` says
  "'formatprg' and 'formatexpr' are not used" (Vim 9.1's `change.txt`,
  checked).
- `:lsp format` formats the whole buffer with `formatting` (edits as one
  undo step; no argument; no provider is `E: no language server for rust
provides formatting`). A range typed is not taken yet.
- Tests: `core/formatting.test.ts`, `client.test.ts` (the fake server echoes
  the options it was sent), `ex/commands/lsp.test.ts`.

**As built (LS2).** Diagnostics:

- **The list.** A buffer's diagnostics are its servers' (`PageHosts`) joined
  with an extension's (`ExtensionDiagnostics.set(source, file, items)` in
  `page/diagnostics.ts`, the seam `editor.diagnostics(source).set` of the
  editor API calls; its caller is that API's row, not built here), each
  extension item named by its source, sorted by `sortDiagnostics`
  (`core/languageFeatures.ts`: start, then the worst). `LanguageFeatures.provides("diagnostics")`
  is a server's, or any diagnostic present.
- **Markers.** `page/markers.ts` `MarkerSync` sets them on every loaded
  model after each state change (`controller.changed`), owner
  `devhub-diagnostics`, only when what is drawn changed. The roles are
  `editorError`, `editorWarning`, and new `editorInfo.foreground` (blue) and
  `editorHint.foreground` (the comment colour) in `editorRoles`/`monacoTheme`.
- **Status bar.** `2 errors, 1 warning` (nothing without an error or a
  warning), after the name, in the warning role, the error's with an error;
  its tooltip adds information and hints.
- **`]d [d`** (count, wrapping) and **`]D [D`** (first and last, count
  ignored) are exclusive jump motions per cursor over the distinct start
  positions; no server is `E: no language server for rust provides
diagnostics`, none published `No more valid diagnostics to move to`.
- **`CTRL-W d`** opens the float below the cursor with the diagnostics of the
  cursor's line (`**Error** · rustc(E0308)`, then the message; several joined
  by a rule), `No diagnostics at the cursor` when none; again it focuses the
  float. Positions are as published: a text change moves nothing until the
  server publishes again.

### Features, keys and how each is drawn

| Feature                         | Keys (Neovim's defaults where Neovim has one)                             | Drawn as                                                                                  | Without a provider                                                      |
| ------------------------------- | ------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------- | ----------------------------------------------------------------------- |
| Diagnostics                     | `]d` `[d` `]D` `[D` (motions, per cursor), `CTRL-W d`                     | Monaco markers in the theme's error/warning/info roles; a float; status counts            | none shown                                                              |
| Definition, declaration         | `gd` `gD` (deferred motion), `CTRL-]`, `CTRL-W ]`                         | a jump                                                                                    | `gd` `gD` are S2's search; `CTRL-]` is E                                |
| Type definition, implementation | `grt` `gri`                                                               | a jump; several answers are a result list                                                 | E                                                                       |
| References                      | `grr`                                                                     | a result list buffer (P2's `addList`)                                                     | E                                                                       |
| Hover                           | `K`; `K` again focuses it                                                 | a float                                                                                   | E                                                                       |
| Signature help                  | insert `<C-s>`, and the server's trigger characters                       | a float above the cursor                                                                  | nothing                                                                 |
| Rename                          | `grn`                                                                     | prepareRename, the command input with the name, the edit applier                          | E                                                                       |
| Code actions                    | `gra` (normal, visual)                                                    | the quick pick; an edit to the applier, a command to the server                           | E                                                                       |
| Formatting                      | `=` and `gq` (range formatting), `:lsp format`                            | edits, one undo step                                                                      | `=` keeps the previous line's indent (O2); `gq` is Vim's formatter (O4) |
| Completion                      | insert `<C-x><C-o>` `<C-n>` `<C-p>`; as typed when `'autocomplete'` is on | Monaco's suggest widget, driven by commands ([spiked](#completion-monacos-widget-spiked)) | E                                                                       |
| Document symbols                | `gO`                                                                      | the picker (P1), VS Code's Go to Symbol look                                              | E                                                                       |
| Semantic tokens                 | —                                                                         | a full-document provider on the model, theme rules from `editorRoles`                     | Monarch colours                                                         |

Two notes on the table:

- **`gw` is not formatting.** It keeps Vim's formatter; LS9 checks
  `:help gw` against `'formatexpr'`.
- **`'autocomplete'`** is Neovim 0.12's name. It is on by default
  ([decision](#the-masters-decisions) 7).

### Completion: Monaco's widget, spiked

**Verdict (XM, decision 6): Monaco's suggest widget, driven by commands.**
LS10 builds `CompletionMenu` over it, not over E7's command-line menu.
Every hazard the spike found is one that LS10 would meet with E7's menu
too (the insert log, the mouse), or one closed by an option, a theme
colour, one stylesheet rule (the UI font) or accepting without the
command's undo stops. Nothing in the widget fights the engine.

How it is loaded (`monaco/load.ts`, `monaco/options.ts`):

- **The suggest widget** is `editor/contrib/suggest/browser/suggestController.js`,
  imported directly. Monaco 0.58's `features/suggest/register.js` loads
  only the bridge that offers suggestions as inline completions, not the
  widget.
- **Inline completions** are `features/inlineCompletions` (CP1's ghost
  text). They import the suggest controller and the snippet controller
  themselves.
- **Semantic tokens** need `documentSemanticTokens.js`, imported directly
  for the full-document provider. `features/semanticTokens` loads only the
  viewport range provider, and it is loaded too.
- **Markers** need no feature.
- **What starts nothing by itself**:
  - no quick suggestions and no trigger characters (`'autocomplete'` and
    trigger characters are LS10's, through the port);
  - `acceptSuggestionOnEnter: "off"` and
    `acceptSuggestionOnCommitCharacter: false`. The engine types through
    `type` with the keyboard's source, so a commit character would accept;
  - `tabCompletion: "off"` and `snippetSuggestions: "none"`;
  - no status bar and no preview. The focused row's detail stays, at its
    right, as VS Code and the command line's menu draw it;
  - `inlineSuggest: { enabled: false, showToolbar: "never" }`. Ghost text
    comes only from an explicit trigger: typing asks for none, and none is
    asked again after an accept;
  - `"semanticHighlighting.enabled": true`;
  - `renderValidationDecorations: "on"`. Monaco draws squiggles only while
    the editor is editable, and outside insert mode it is `readOnly`.

What was measured, in DevHub's Electron (`test/editor/editor-under-electron.mjs`,
the `XM:` tests, with fake providers from `page/probeFeatures.ts`):

| Concern                           | Found                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                       |
| --------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Keys                              | The page's capture listener takes every key first. `<CR>`, `<Tab>` and `<Down>` with the widget open are the engine's (a line break, a tab, a cursor move), and nothing reaches Monaco's textarea. The control: without the listener, `<Down>` moves the widget                                                                                                                                                                                                                                                                                                             |
| Commands                          | `editor.action.triggerSuggest`, `selectNextSuggestion`, `acceptSelectedSuggestion` and `hideSuggestWidget` open, move, accept and hide it, run inside an engine call (no change counted outside the engine). The input keeps the focus throughout                                                                                                                                                                                                                                                                                                                           |
| Insert-mode authority, `readOnly` | Outside insert mode a trigger opens nothing (the editor is `readOnly`). `<Esc>` closes the widget and the ghost text, and leaves only DevHub's block carets                                                                                                                                                                                                                                                                                                                                                                                                                 |
| Windows                           | With `:vs`, the widget opens in the current window's editor                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                 |
| IME                               | With the widget open, a composition leaves it open and unfiltered (after `fo`, composing `o` still lists `fob`), the commit refilters it (`fob` gone), and the engine hears the commit once                                                                                                                                                                                                                                                                                                                                                                                 |
| N cursors                         | VS Code's rule. At a cursor whose text before it is the primary's prefix, the item replaces the prefix. Elsewhere the whole item is inserted (`fo`, `ba`, `fo` with `foo` accepted give `foo`, `bafoo`, `foo`)                                                                                                                                                                                                                                                                                                                                                              |
| Undo stops                        | An accepted item alone is one `u`. Inside an insert the stops are Monaco's typing stops (editor.md "Undo"), so an item followed by typing is two `u`, as `x<CR>y` is, either way. But `acceptSelectedSuggestion` pushes a stop of its own before the item: `o` typed, then an item, is two `u` by the command and one when the item is inserted without the command's stops (`_insertSuggestion` with `NoBeforeUndoStop \| NoAfterUndoStop`, the probe's `acceptWithoutUndoStops`)                                                                                          |
| `.`                               | The insert log has no accepted text. After `A`, an accepted `foo`, `<Esc>`, `j.` adds nothing. Logging it is LS10's (and CP1's for ghost text; both done)                                                                                                                                                                                                                                                                                                                                                                                                                   |
| The mouse                         | A click on a row accepts that item in Monaco, outside the engine (one outside change). The pointer is the arrow (`editor.css` already overrides Monaco's hand)                                                                                                                                                                                                                                                                                                                                                                                                              |
| The theme                         | Monaco's defaults (`vs` / `vs-dark`) without DevHub's colours. `monacoTheme.ts` now gives `editorSuggestWidget.*`, `editorWidget.*` and `list.hoverBackground` the command-line menu's colours (`.devhub-editor-suggest`, `--devhub-editor-widget`: the ground with 6% of the ink, the accent at 28% for the selected row), and `editorError` / `editorWarning.foreground` the roles. The widget, the squiggles and the selected row are drawn in them, light and dark. The numbers are written twice, in `monacoTheme.ts` and `editor.css`                                 |
| The look (decision 9)             | VS Code's own widget: kind icons (codicons, under the page's CSP), the typed part highlighted, the focused row's detail at its right. Monaco sets the editor's monospace on each row's label inline and sizes the widget by it. Decision 9 wants the UI font there (the labels are not the buffer's text), as E7's menu has: one rule (`.suggest-widget .monaco-list-row > .contents > .main`, `font-family` with `!important`) puts the labels in it, and a long label is not clipped, light or dark. The widget, being sized for monospace, is wider than its labels need |
| Ghost text                        | Shown by `editor.action.inlineSuggest.trigger` and accepted by `editor.action.inlineSuggest.commit`. Drawn as VS Code draws it, in the item's own token colours, italic, at 0.7 opacity (`syntaxHighlightingEnabled`). Only while editable: Monaco drops the inline model while the editor is `readOnly`. Two ghost text changes within 50 ms leave a `CancellationError` unhandled (its accessibility signal), which the page drops ("As built (CP1)")                                                                                                                     |
| Semantic tokens                   | A full-document provider's token takes the theme's rule for its type (`type` drew `greet` in the `type` rule's colour). The legend's types are matched to the Monarch token rules (LS12)                                                                                                                                                                                                                                                                                                                                                                                    |
| Markers                           | Drawn in the roles' error and warning colours, in normal mode as in insert mode. `editorInfo` and `editorHint` have roles since LS2                                                                                                                                                                                                                                                                                                                                                                                                                                         |

What LS10 must do under this verdict:

- **The port.** `visible()` is the suggest controller's state (the
  `suggestWidgetVisible` context key, or the widget's `visible` class).
  `open()` is `triggerSuggest`, `move(by)` is `selectNext`/`PrevSuggestion`,
  and `cancel()` is `hideSuggestWidget`. `accept()` is not the command: it
  is the suggest controller's `_insertSuggestion(focused item,
NoBeforeUndoStop | NoAfterUndoStop)`, an internal behind `load.ts` (as
  `foldingInternals` is), so the typed prefix and the item are one undo
  step. Each is run inside the key's engine call, as the probe's
  `command` and `acceptWithoutUndoStops` run them.
- **The insert log.** Log the accepted text, so `.` types it again: the
  item's text and the prefix it replaced. Read them from the focused item
  (`widget.value.getFocusedItem()`, an internal behind `load.ts`).
- **The mouse.** Route a press on a row through the engine (select it,
  then accept as `<C-y>` does), or refuse it. As it stands it is the one
  change outside the engine.
- **Leaving insert mode.** Cancel the widget there explicitly, rather
  than rely on the cursor move that closes it today.
- **The look.** Put the labels in the UI font with the rule above, in
  `editor.css`, so Monaco's widget and the command line's menu share one
  font. Keep the colours one fact: the widget's in `monacoTheme.ts` and
  the menu's in `editor.css` are the same numbers written twice.

**As built (LS10).** Completion over Monaco's widget:

- **The port changed** (`core/languageFeatures.ts`):
  `CompletionMenu.open(how?: { auto?, trigger? })` (`auto`: opened by
  typing, so an empty answer shows nothing; `trigger`: the character typed)
  and `accept(): AcceptedItem | undefined`, where `AcceptedItem` is
  `{ text, before, after }`: the item's text and what of the primary's line
  it replaced before and after the cursor. `LanguageFeatures` gained
  `triggerCharacters(feature: TriggeredFeature)` (`"completion"` alone;
  LS11 adds `"signatureHelp"` to the type and the wire).
- **The core** (`insert/completion.ts`): `<C-x><C-o>` opens the menu,
  `<C-n>` `<C-p>` open it or move it; without a server, `E: no language
server for rust provides completion`. `<C-y>` `<C-e>` (`insert/keys.ts`)
  accept and cancel it while `visible()`. `'autocomplete'` (`'ac'`,
  `options/ls10.ts`, global, on): a word character a person typed (a key
  or an IME commit) opens it with `auto` when it is closed, a server's
  trigger character always (again while open, with the trigger). Off, only
  the keys open it, trigger characters included. Leaving insert mode
  cancels it (a `mode` hook).
- **The insert log.** `InsertContext.logAs(items)` replaces the running
  command's keys in the insert log (beside `i_CTRL-O`'s splice; not while
  `.` replays). An accepted item is logged by `acceptedLog`: an item that
  goes on from the prefix (`fo` → `foo`, nothing after the cursor) as what
  it adds (`o`), as Vim's redo of a completion is; any other as `<BS>` per
  character of `before`, `<Del>` per character of `after`, then its text
  (a line break as `<CR>`). The keys that only open, move or cancel the
  menu, and a `<C-y>` that accepts nothing, are logged as nothing, so `.`,
  `".` and `CTRL-A` type the text without a menu. `additionalTextEdits` are
  not repeated. With N cursors the log is the primary's prefix: Monaco
  applies its own rule at each cursor (the XM table), `.` the primary's
  text at each.
- **Hooks see the ports.** `HookContext` gained `features` and `menu` (the
  menu as shown, even while keys are fed), and `inputDone` carries
  `typed`: the character or commit a person typed in insert mode (not fed,
  not a special key), which `'autocomplete'` reads.
- **The page** (`page/completion.ts`): `registerCompletion` is the page's
  one completion provider for every language, asking the model's buffer's
  `LanguageFeatures` (`hosts.ts` merges the servers) with the trigger
  character Monaco passes. Items keep the server's range, or else the word
  before the cursor (VS Code's default: pyright gives no range); no
  snippets; no `resolveCompletionItem`, so `additionalTextEdits` are
  applied with the item, inside the engine call. Monaco's cancel is
  `$/cancelRequest`; a server's error is said as `E: <server>: <message>`.
  **Completion does not hold keys** (unlike "Async results"): Monaco owns
  the request, typing goes on and refilters, and an incomplete list is
  asked again by Monaco. `windowMenu(editor, onRow)` is each window's port:
  `visible()` is the controller's model not idle or the widget not hidden
  (the `visible` class comes 100 ms late); `open` triggers the controller's
  model directly (the `triggerSuggest` command is refused while the widget
  shows, and could not pass a trigger character); `move` is
  `selectNext`/`PrevSuggestion`; `accept` reads the focused item and
  Monaco's overwrite counts and inserts with `_insertSuggestion(…,
NoBeforeUndoStop | NoAfterUndoStop)`; `cancel` is
  `cancelSuggestWidget`. The internals are `monaco/load.ts`'s
  `suggestInternals(editor)`, which the probe uses too.
- **The mouse.** A capture listener on the editor's DOM keeps every press
  on a row from the widget: on `mousedown` the row is focused and the page
  gives the engine `<C-y>`, so a click is the key (logged, `.`-repeated,
  one undo step, no change outside the engine). Pointer events are only
  stopped, since cancelling `pointerdown` would cancel the `mousedown`.
- **The look.** `editor.css` puts the labels in `--font-ui`
  (`.suggest-widget .monaco-list-row > .contents > .main`, `!important`
  over Monaco's inline monospace). The colours are one fact:
  `monacoTheme.ts` gives Monaco's widget colours and the page's
  `--devhub-editor-widget` / `--devhub-editor-widget-selected`, which the
  command line's menu and the floats use.
- **The wire.** `lsp/provides` gives each server's `triggers?:
LspTriggers` (by feature: `completion`), from its capabilities'
  `completionProvider.triggerCharacters` and a registration's
  `registerOptions.triggerCharacters` (kept per registration id,
  `convert.ts` `triggersOf`, `triggersOfRegistration`). `PageHosts`
  `triggerCharacters(doc, feature)` joins those of the servers that
  provide the feature. The fake server provides `.` and answers completion;
  pyright's test asks for completion after `gr`.

### The edit applier

`page/workspaceEdit.ts` applies a rename, a code action or
`workspace/applyEdit`:

- **A loaded buffer** gets one batch, one undo step. It goes through
  `ChangeContext` when a command made the edit, else through the reload
  path. Marks and cursors map through it.
- **A file not loaded** is opened as a hidden buffer and edited the same
  way. It is left modified and is not written, as VS Code leaves it.
- **A version that moved** refuses the whole edit, with a message.
- **File operations** (create, rename, delete) go through FT1's
  `EditorFiles` `create`, `rename` and `remove`.

As built (LS6):

- **The core's shape.** `WorkspaceEdit` (`core/languageFeatures.ts`) is
  `WorkspaceEditStep[]`, in order: `FileTextEdit` (`{ file, version?,
edits }`, unchanged) or `FileOperation` (`create` `{ file, overwrite?,
ignoreIfExists? }`, `rename` `{ from, to, overwrite?, ignoreIfExists? }`,
  `delete` `{ file, recursive?, ignoreIfNotExists? }`); `isFileOperation`
  tells them apart. The host converts LSP's `CreateFile`/`RenameFile`/
  `DeleteFile` (`convert.ts` `workspaceEditOf`) and advertises
  `resourceOperations` and `failureHandling: "textOnlyTransactional"`.
- **`page/workspaceEdit.ts`** (`EditApplier` over the controller's
  `EditTarget`). Text edits only: every file not loaded is loaded first
  (a hidden buffer: listed, loaded, no window, left modified and not
  written), then, with nothing awaited, every step is checked (its version
  against `PageHosts.version`; a version for a buffer the hosts were never
  sent refuses too; ranges; overlapping edits; a buffer read-only, a list,
  refused) and only then applied: all or nothing. With file operations the
  steps run in order, each checked at its turn, stopping at the first
  failure (LSP's `abort`), the message saying how many steps were carried
  out. A container file anywhere refuses the whole edit. Edits are applied
  sorted by start, stably (LSP's inserts at one place keep their order).
- **One undo step per buffer**: `EditTarget.edit` (the controller's
  `editBuffer`) pushes the batches between two stack elements, outside any
  engine (`outside`), every window's cursors carried through
  (`cursorsThrough`), marks by the engines' content listener. A buffer
  with two text steps gets both batches in its one step (only its first is
  checked up front).
- **File operations**: `EditorPagePorts.createPath`/`renamePath`/
  `removePath` (the bridge's `createEditorPath`…, FT1's). Main's create and
  rename refuse a taken path, so `overwrite` removes the target first and
  `ignoreIfExists` skips; what is at a path is read from its folder's
  listing (`listDirectory`). Main's remove deletes a tree, so a delete
  without `recursive` of a folder with entries is refused. A rename moves
  the buffers at or under it (`movedBuffers`, `fileTree/model.ts`, now the
  tree's too).
- **`workspace/applyEdit`**: `pageServerPorts.applyEdit` →
  `controller.applyWorkspaceEdit` → `EditApplier.apply`; the answer is
  `applied`, or `applied: false` with the failure, which is said as
  `<server> (<label>): E: …`.
- **For commands (LS7, LS8): `ChangeContext.edits`** (`WorkspaceEdits`,
  given as `createEngine({ language: { edits } })`; default
  `noWorkspaceEdits` refuses). In `awaitResult`'s `then`:
  `const error = ctx.edits.apply(edit, ctx); if (error) ctx.error(error)`.
  The command's own buffer's edits go through `ctx.edit` (the command's
  undo step, its `.`, cursors and marks); with every file loaded and no
  file operation the whole edit is checked and made at once; otherwise
  the own buffer's step is checked and made now and the rest follows on
  the page's path once the command is over (a microtask: loading a file
  applies a session step, never inside a command), a failure said. A file operation naming the command's
  file, or two text steps for it, puts the whole edit on the page's path.
  The harness takes `FakeWorkspaceEdits(path)` (`testing/languageFeatures.ts`):
  the steps for `path` through the context, every edit kept, `refuse` for
  the next.
- **Left.** No Electron test drives a server's edit through a real page
  (the applier is tested over a fake controller, the host's side against
  the fake server and pyright's rename). A load waits for the read with no
  deadline of its own (a `workspace/applyEdit` has the host's). LS8: a
  server's `workspace/applyEdit` during `gra`'s `executeCommand` wait moves
  the buffer's version, which fails the wait ("buffer changed while
  waiting"); `executeCommand`'s answer should not be checked for a stale
  buffer (it carries no text), so its wait needs the stale check off.
  LS9 (built): formatting answers `TextEdit[]` for the current buffer,
  applied with `ctx.edit`.

### Floats

`page/Float.tsx` draws one float in VS Code's hover look: the UI font,
Markdown through the conversation view's renderer, and code coloured with
`monaco.editor.colorize`. It is anchored at a position of a window. Its
keys:

- `K` (or `CTRL-W d` again) focuses it;
- `j k <C-d> <C-u> <C-f> <C-b> gg G` scroll it, and `y` copies;
- `<Esc>` or `q` closes it, and so does any edit or cursor move.

Monaco's hover feature is never loaded.

**As built (LS11).** Signature help (`insert/signature.ts`, `page/signature.ts`):

- **The port.** `SignaturePopup` (`core/languageFeatures.ts`:
  `visible()`, `open({ auto?, trigger? })`, `close()`) is
  `InsertContext.signature` (never shown while keys are fed, as `menu`) and
  `HookContext.signature` (as shown); `LanguagePorts.signature`, `noSignaturePopup`,
  `FakeSignature`. `TriggeredFeature`/`LspTriggeredFeature` gained
  `"signatureHelp"`; a server's `retriggerCharacters` are joined into the one
  list with its `triggerCharacters` (`convert.ts`); `hosts.ts` needed nothing.
  `Floats.open` and `FloatRequest` gained `follows`: the float stays while
  the text and cursor change (the window changing or scrolling still closes
  it).
- **The keys.** `<C-s>` asks (nothing at all without a provider, as the table
  says; logged as nothing, so `.` does not repeat it). The `inputDone`
  hook asks with `auto` when the typed character is a trigger character, and
  again, without the trigger, for any typed character while it shows (the
  active parameter follows the commas; a server answering `null` after `)`
  closes it). Leaving insert mode closes it (a `mode` hook).
- **The page.** `windowSignature` asks `LanguageFeatures.request("signatureHelp")`
  at the primary cursor, never holding keys; an answer for an older ask or
  after `close` is dropped; an asked (not `auto`) `null` says `No signature
help available`; a server's error is `E: <server>: <message>`. The float
  (`prefer: "above"`, `follows`) is `signatureMarkdown`: `n/m` when the server
  has several signatures, the label as a fenced block in the buffer's
  language, the active parameter in bold with its documentation, then the
  signature's documentation. The label is not coloured per parameter (a code
  part has no inline marks): the bold line names it.
- Tests: `insert/signature.test.ts`, `convert.test.ts`, `client.test.ts` (the
  fake server's `signatureHelpProvider`; pyright's answer after `greet(`).
  Left: an Electron test of the float while typing.

**As built (LS12).** Semantic tokens (`page/semanticTokens.ts`):

- **One legend.** Monaco's provider has one legend for every language, so
  the legend is DevHub's: LSP's standard types and modifiers
  (`SEMANTIC_TOKEN_TYPES`, `SEMANTIC_TOKEN_MODIFIERS` in `ipc/extensionHost.ts`;
  `readonly` and `defaultLibrary` first among the modifiers, because Monaco
  joins a token's modifiers to its type in bit order and the theme's rules
  match as a dotted prefix). The host asks each server in its own legend
  (the client's `textDocument.semanticTokens` capabilities say ours; `full`
  with `delta`, and `range`; `relative`, no overlap, no multiline) and
  **re-encodes** the answer (`semanticTokensOf`, `semanticProviderOf`: the
  server's legend and what it offers, from `initialize` or a registration):
  a type DevHub's legend lacks drops the token (the next one's deltas absorb
  it), a modifier it lacks is left off. The whole document and the range
  are features of their own (`semanticTokens`, `semanticTokensRange`), each
  provided as the server offers it (`featuresOf`). A server's
  `workspace/semanticTokens/refresh` is still answered and ignored: Monaco
  asks again after each edit.
- **The request** is `semanticTokens` in `Requests`/`LSP_FEATURE_METHODS`
  (`textDocument/semanticTokens/full`, `at` the `previousResultId` the page
  holds, answer `{ resultId, data }` or `{ resultId, edits }`), and
  `semanticTokensRange` (`textDocument/semanticTokens/range`, `at` a range,
  answer `{ data }`); `hosts.ts` asks the first server that provides it.
- **Compact (`extensionHost/lsp/semanticTokens.ts`).** Re-encoding moves
  indices, so a server's delta edits are not the page's. Each server keeps,
  per document, what it gave last (its `resultId`, its data) and what the
  page was sent (DevHub's `resultId`, unique in the process, and the
  re-encoded data). A server offering `full: { delta: true }` is asked
  `full/delta` from its last id and its edits are applied (a delta it
  refuses is asked again in full, once, and logged); the page, when it names
  the id the store last sent, is sent one edit between the common prefix and
  suffix (`diffTokens`), else the data whole. A closed document, or a server
  that stopped, drops what was kept. A 3,000-line file of 9,000 tokens is
  93,025 bytes of JSON whole and 77 bytes for a token inserted
  (`semanticTokens.test.ts`), for any server, with delta or without.
- **The page.** `registerSemanticTokens` registers the one
  `DocumentSemanticTokensProvider` for `"*"` (naming Monaco's
  `lastResultId`, and handing Monaco the edits, which it applies to what it
  holds) and the one `DocumentRangeSemanticTokensProvider`, which Monaco
  asks for the viewport only while a model's tokens are not complete (a file
  just opened); it asks the buffer's
  `LanguageFeatures` for the model a window shows, and answers none (the
  Monarch colours stay) where no server provides it or where Monaco made the
  model in its large-file mode (`isLargeModel`, in `controller.ts`, which
  hosts never open anyway). `refresh()` fires Monaco's `onDidChange` when a
  model's providing changed: from the hosts' `changed` and after a window
  mounts. A server's error is said once per buffer and message. Keys are
  never held.
- **The theme.** `SEMANTIC_SCOPES` (`model/themes/monacoTheme.ts`): the
  types the Monarch tokens have no name for (`class`, `enum`, `interface`,
  `struct`, `typeParameter`, `parameter`, `property`, `enumMember`, `event`,
  `method`, `macro`, `modifier`, `decorator`) and a few modifier rules
  (`variable.readonly`, `property.readonly` as constants; `function`,
  `method`, `class` `.defaultLibrary` as their kind's standard library) each
  take the colour of a TextMate scope from `editorRoles`' `tokenColors`, as
  `MONARCH_SCOPES` do; the shared names (`type`, `function`, `keyword`,
  `string` …) already have one. Nothing else changed in `editorRoles.ts`.
- Tests: `convert.test.ts` (the re-encoding, `full`), `client.test.ts` (the
  fake server's legend and tokens; pyright provides none), `monacoTheme.test.ts`,
  and Electron (`test/editor`): a class and a readonly variable drawn in the
  theme's rules from a server's answer, asked again after an edit.
  Gaps: no `full/delta` and no range requests; `deprecated` is not struck
  through; a server's `refresh` is not forwarded.

**As built (X6).** The seam for LS2, LS4 and LS11 is on `EditorController`
(`page/controller.ts`), not in the core:

- `openFloat({ at: Pos, parts, prefer? })` opens the one float at a
  position of the current window, unfocused (the editor keeps the keys),
  replacing an open one. `parts` is `floatParts(markdown)` (`page/floatParts.ts`:
  a fenced block is a `code` part with its language, the rest `markdown`),
  or parts built directly (a signature's label as `code`). `prefer` is
  `"above"` (default; a hover, signature help) or `"below"`; it flips when
  that side has no room, and is shortened to the larger side when neither
  fits (VS Code's limits: 500 wide, 250 tall, then it scrolls).
- `focusFloat(): boolean` is what `K` again calls (false when none is
  open); `closeFloat()` closes it. A float closes by itself when the
  buffer's version, the primary cursor, the current window or the window's
  scroll changes (`checkFloat` after each command, a scroll listener), so a
  second `K` that changes nothing keeps it. Core actions reach these
  through the page, as the others in this document do (LS4 decides how).
- **As built (LS4): the core's port.** `Floats` (`core/languageFeatures.ts`:
  `open({ at, markdown, prefer? })`, `focus()`, `close()`) is
  `CommandContext.floats`, given by `createEngine`'s `language.floats`
  (`noFloats` by default; `FakeFloats` in tests). The page's is the
  controller's `openFloat` (with `floatParts(markdown)`), `focusFloat`,
  `closeFloat`. LS2 and LS11 use it too: signature help builds its markdown
  with a fenced block for the label.
- **`K` (LS4, `actions/hover.ts`).** `floats.focus()` first (a second `K`, or
  `K` over a diagnostic's float, takes the keys). Else with no server for
  hover: `E: no language server for rust provides hover`. Else a hover
  request at the primary cursor, waited for (`DEADLINE_MS.short`); `null` or
  an empty answer is the message `No information available`; the float opens
  at the cursor, unfocused, with the server's Markdown. An error is the
  server's own words.
- Keys while focused are `floatKey` (`page/floatParts.ts`), a pure reducer that
  answers an action (`scroll` by line, half or page, or to an end; `copy`;
  `close`), applied to the float's pixel scroll. The element carries
  `FLOAT_INPUT`, which `main.tsx`'s `passThrough` lets through, so the
  float has the keys and the engine hears none of them. `focus()` does not
  take the keys from a focused float; a click into it focuses it.
- `y` copies the float's Markdown (`floatText`, code parts fenced again)
  to the system clipboard as `"+y` does (`floatPorts`).
- Prose is the conversation view's `Markdown`, which needs a
  `ConversationActions`: a float gives it copy and failure reporting; a
  link or an image of a file **rejects with an error** (`openLink` is not on
  `EditorBridge`; a row that wants links opens must add it), a context menu
  is dismissed, paths name no file. Code parts are coloured with
  `monaco.editor.colorize` (language by `resolveLanguage`; unknown ones
  are plain text); a fenced block _inside_ a Markdown part is not
  produced, as `floatParts` splits them out.
- The renderer's stylesheet inlines KaTeX's fonts, so the Editor page's CSP
  gained `data:` in `font-src` (`editor.html`, `editor.md`).
- For XM: floats use only `monaco.editor.colorize`, which needs the
  languages' tokenizers loaded, and `getScrolledVisiblePosition`; `hover`
  and `parameterHints` stay unloaded.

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
  "apiVersion": 2,
  "activation": ["page", "command", "startup", "language:rust"],
  "command": {
    "palette": [{ "id": "open", "title": "Docker: Show Containers" }]
  },
  "page": { "title": "Docker", "icon": "container" },
  "parts": {
    "ui": {
      "main": "dist/ui.js",
      "capabilities": ["page", "ui.ask", "clipboard.write", "workspaces.attach"]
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
      "scope": "workspace",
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
  the `host.exec` capability in effect: the approval shows it as that,
  with its command.
- **`${root}`** is the Workspace's folder as that part's place sees it.
- **As built (XT1)**, `src/ipc/extensionManifest.ts`
  (`validateManifest`, `parseManifest`; every problem reported with its
  JSON path; an unknown key anywhere is refused):
  - `name` is lower case, digits and `-`; `version` is `1.2.0`-like;
    `command.ex` starts with an upper-case letter (a Vim user command);
  - `command.part` names the part that registers the subcommands, the one
    `command` activates (default: the `ui` part, else the first part);
  - `page.placement` is `side` (default) or `editor`; `editor` needs the
    manifest's top-level `"editor": true`, an Editor extension (decision
    13), else it is refused. There is no `chord` (removed by decision 13: a
    page is the command `show_page:<owner/repo>`, bound by the person). A
    page needs a `ui` part with `page`, and `page` needs a page;
  - `node` (`machine`/`toolchain` only) is `{ fs: { read, write }, exec,
worker, net }`, its paths absolute or starting with `${root}` or
    `${extension}` (no other variable), a program a bare name or such a
    path; `fs.read` may also hold `${git}` as a whole entry (RV1): the git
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
    `languages`); `languages` needs a server; a `ui` part's server counts
    as `host.exec` (`effectiveCapabilities`). In `command`, `${extension}`
    is the extension's directory in the part's place, `${root}` the
    Workspace's folder there (not for a `ui` part's server, which serves
    every Workspace: such a server is not run, and said), and `${node}`
    the place's Node (`nodeProgram()`; on this Mac DevHub's Electron as
    Node, its `ELECTRON_RUN_AS_NODE` given to that server alone; LS14);
  - a server's `initializationOptions` and `settings` (CP2; objects,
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
    into the server's sections). A server's `personOnly` (keys of the
    settings tree, dotted; default none) are the keys it is told that only
    the person's file sets, or a trusted folder's (as DevHub's own program
    keys: [Settings](#settings)): those that choose what it runs or where
    it connects (Copilot's `http`, `github-enterprise`);
  - a secret slot names a part that declares `secrets`, and `secrets` needs
    a slot; `settings` are `{ type: string|integer|number|boolean, scope:
person|workspace, default, description }`, `scope` required with no
    default: `person` is set only in the person's file (or a trusted
    folder's), `workspace` in a Workspace's own files too
    ([Settings](#settings));
  - activation: `page` starts the `ui` part, `command` the command's part,
    `language:<id>` the parts whose servers take it (else every part),
    `startup` every part (`partsForEvent`); `page` and `command` need
    their manifest entries.
- **`files` and `when`**: file kinds, and when a page or a palette entry
  is shown. Every page and entry without `when` is shown everywhere, as
  before ([As built (file kinds and `when`)](#as-built-file-kinds-and-when)).
- **One API version.** DevHub supports exactly one `apiVersion`, and
  another is refused at install: `"<name>" is written for DevHub's
extension API N, and this DevHub has API M: it needs a release written
for API M`. One installed before is not run, and that is said (in the
  log and as a notice, and in Settings ▸ Extensions, with no Install
  button: installing it again would not help). There are no shims.
- **The API's types** are in this repository's `packages/extension-api/`,
  the package `@devhub/api` (`devhub.d.ts` and the `std` modules' types).
  An extension depends on it at a DevHub tag
  (`github:statiolake/devhub#<tag>&path:/packages/extension-api`), not
  from npm, for its types and tests; at run time the hosts provide it.

### Settings

```toml
[extensions."statiolake/docker.devhub"]
version = "v1.2.0"                        # a release tag; required: there is no "latest"
enabled = true
secrets = { token = "docker-hub-token" }  # slot → a name in DevHub's secret store

[extensions."statiolake/docker.devhub".hosts]   # per-host grants for remote parts (Capabilities)
"build-box" = ["clipboard.read"]                # the machine part on the SSH host build-box
"build-box/toolchain" = []                      # its container's toolchain part
```

An extension's settings are not in this table (a `settings` key here is
refused, with where they moved): they are the settings tree's, under the
name in its manifest, as a server's are:

```toml
# ~/.config/devhub/editor-settings.toml, or a Workspace's .devhub/editor-settings.toml
[docker]
interval = 3000                           # a value of the type the manifest declares
```

A part reads them with `ctx.settings` (`extensionSettingsFrom`): each
declared setting's value at `<name>.<setting>` in its Workspace's tree,
the person's for a `ui` part (which serves every Workspace), else the
manifest's default; it hears `settings.didChange` when what it would be
given changes (the broker keeps each tree main tells it,
`broker/workspaceSettings` and `broker/personSettings`, and asks main for
it again, `broker/settingsTree`, each time a part starts on it). A
part that does not subscribe keeps what it started with. The merge keeps
what the manifests declare (`extensionTreeRules`, `TreeRules` in
`model/workspaceSettings.ts`): a value of another type is left out and
said, and a `person` setting, or a server's `personOnly` key, is taken
from a Workspace's own files only when its folder is trusted.

As built (XT1): `parseHostGrants` reads the `hosts` table (X5's
`[extensions]` parse hands it the table) and `checkHostGrants` checks it
against the installed manifest, both in `src/ipc/extensionManifest.ts`.
A key is an SSH host's DevHub name (its machine host: the `machine` part,
and the `toolchain` part of a Workspace with no container), `<name>/toolchain`
(its containers' `toolchain` part), or `local/toolchain` (this Mac's
Docker, remote as every container is); `local` alone is refused, since a
part on this Mac has its capabilities at approval. A capability that is not
host-sensitive, or that no part at that key declares, is a diagnostic.
`partPlace` says which key a part's place is, and `grantedAt` is the
broker's check (declared; local; a remote part never `page`; a
host-sensitive one only by its key's grant, else the `hostsLine` for
`PermissionError`).

`model/config.ts` checks the shape. Main checks `settings`, `secrets` and
`hosts` against the installed manifest (a grant of a capability the part
does not declare is a diagnostic), and each problem is a diagnostic in the
settings window.

### Packaging, versions, updates

- **Fetch.** Main runs the person's `gh`:
  `gh release download <tag> -R owner/repo -p devhub-extension.tgz`. This
  is their GitHub sign-in, as `shell/github.ts` uses it, so it works for
  private repositories with no token of DevHub's. The asset is unpacked
  into `<userData>/extensions/<owner>/<repo>/<tag>-<sha256>/`.
- **Only immutable releases** ([decision](#the-masters-decisions) 19).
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
- **Updates.** Nothing updates by itself. Main lists each repository's
  releases (`gh api`) daily and when the settings window opens, and shows
  "v1.3.0 available" there. Updating is editing `version`, or the window's
  Update button writing it ([decision](#the-masters-decisions) 5). A
  newer release that is not immutable is still offered: Update then
  refuses it with its reason, rather than the window saying nothing.
- **Delivery.** A part's file is delivered to its place, the machine or
  the container, at `~/.devhub-server/extensions/<sha256>/`, once per
  place per sha256 (`toolDelivery.ts`'s way).
- **The bundled-binaries rule.** This is a second exception to "nothing
  downloads while DevHub runs" (the speech model is the first). The URL is
  GitHub's, through `gh`, for a repository the person named.
  `bundled-binaries.md` and its guard (`bundledBinaries.test.ts`) are
  updated to say so.

**As built (XT2)**, `src/main/extensions/`:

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
  without its `v`; one `links` holder), unpacks it to
  `<userData>/extensions/<owner>/<repo>/<tag>-<sha256>/` through a staging
  directory, keeps the asset beside it as `<tag>-<sha256>.tgz` (that is what is
  delivered) and records the lock. `RunGh` is injected (`runGhProgram` runs the
  person's `gh`); failures are `InstallRefused` with a `kind`. Only
  installing checks the release: an extension already installed and locked
  is loaded from its directory at start without asking GitHub again, so a
  lock made before immutability keeps working until its `version` changes.
  There is no install without `gh` (`installBytes`, which had no caller,
  is removed). Tests (`extensions.test.ts`, a fake `gh` answering the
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
forget <repo>`); `forget` lets go. **The seams left:** `approved` (capabilities
  by part role) is written by XT3's approval through `recordApproval`; the
  same bytes keep it, new bytes clear it; the CLI's `extensions forget` calls
  `ExtensionLock.forget` and is not wired here (`cli/` is not this row's). A lock
  that cannot be read throws and is never replaced by an empty one.
- `checks.ts`: what XT1 left. `checkSettings` (declared key, declared type;
  `integer` is whole), `checkSecretSlots`, `checkExtensionConfig` (those and
  `checkHostGrants`), and `linksConflict`: one `links` holder per DevHub,
  counted across every enabled extension (Review
  holds it). A conflict refuses the install; the config checks are diagnostics
  for the settings window.
- `deliver.ts`: `deliverExtension(place, sha256, tgz)` over `home` and `exec`
  alone (a machine's `Runtime` and a container's `ToolchainRuntime` alike) to
  `~/.devhub-server/extensions/<sha256>/`, once per place per sha256, concurrent
  calls shared, idempotent by `manifest.json`, staging and rename; the bytes
  must be the digest. This Mac's parts run from the unpacked directory itself.
- `updates.ts`: `checkUpdate` (`gh api repos/<repo>/releases`: the newest
  published release carrying the asset) and `UpdateChecker` (daily per
  repository, forced when the settings window opens; a failure is not cached).
- **Nothing is bundled** (decision 18): the app carries no extension and the
  build fetches none; the install above is the only path.

- **The settings window** (Settings ▸ Editor ▸ Extensions,
  `src/settings/ExtensionsGroup.tsx`, `ipc/extensions.ts`,
  `main/extensions/service.ts`): each configured extension with its state (installed, not installed, damaged), the
  manifest's problems with the person's `settings`, `secrets` and `hosts`, and
  "v1.3.0 available" (asked when the window opens, else daily). **Update**
  installs the new tag (fetch, lock, unpack) and only then writes `version` into
  the draft, which Save writes like any setting; **Install** does the same for
  the configured tag. A refusal (a moved tag, another API version, a second
  `links` holder) is shown as its own sentence. The service reads its lock
  lazily, so a broken one is said in the window, not at startup.
  What installs a configured extension at DevHub's start, and what reads
  `enabled`, is XT3's.

### Activation and processes

- **Activation is lazy**, by the manifest's events:
  - `page`: its page is opened;
  - `command`: its ex command or a palette entry is run;
  - `language:<id>`: a buffer of that language;
  - `startup`: the Workspace's hosts start.

  An event activates the part that handles it. A part another part calls
  is activated by that call. `activate(ctx)` runs once per instance, and
  `deactivate()` when its host stops or the extension is disabled. The
  process is killed 5 s after that.

- **One process per part instance** for a `machine` or `toolchain` part.
  It is a child of its role's host, run by that place's Node with the
  `node` flags below, over Node IPC. A `ui` part is one Worker in the
  runner. A crash takes down one part. Its page and the palette's info row show it,
  and the restart rule applies.

### The API

`devhub.d.ts`, in outline (the full signatures are
`packages/extension-api/devhub.d.ts`, XT1). Every part
gets the same `ExtensionContext`. What differs is `place`, and which
capabilities are granted: a member whose capability is not granted throws
`PermissionError`, naming the capability and, for a remote part, the
`hosts` line that would grant it. Every member is a message to the broker;
none reaches into DevHub's internals:

```ts
export function activate(ctx: ExtensionContext): void | Promise<void>;
export function deactivate(): void | Promise<void>;

interface ExtensionContext {
  readonly extension: { name: string; version: string; directory: string };
  readonly place: { role: "ui" | "machine" | "toolchain"; root?: string }; // root: the Workspace's folder, as here
  readonly workspace?: Workspace; // machine and toolchain parts: the Workspace they serve
  readonly workspaces: {
    list(): Promise<readonly WorkspaceInfo[]>;
    get(id: string): Promise<Workspace>; // the ui part's way to one
    onDidOpen(fn: (w: WorkspaceInfo) => void): Disposable;
  };
  part(
    role: "ui" | "machine" | "toolchain",
    options?: { workspace?: string },
  ): { call<T>(method: string, ...args: Json[]): Promise<T> };
  handle(
    method: string,
    fn: (...args: Json[]) => Json | void | Promise<Json | void>,
  ): Disposable; // what other parts may call
  readonly settings: {
    get<T>(name: string): T;
    onDidChange(fn: () => void): Disposable;
  };
  readonly storage: {
    get<T>(key: string): Promise<T | undefined>;
    set(key: string, value: Json | undefined): Promise<void>;
  };
  readonly secrets: {
    get(slot: string): Promise<string | undefined>;
    set(slot: string, value: string): Promise<void>;
  };
  readonly commands: {
    register(
      id: string,
      run: (args: readonly string[]) => void | Promise<void>,
      complete?: (args: readonly string[]) => readonly string[],
    ): Disposable;
  };
  readonly pages: {
    onOpen(fn: (page: Page, workspace: WorkspaceInfo) => void): Disposable;
  }; // ui part; Page: render, onAction,
  // onDidShow/onDidHide, setBadge, reveal (The page)
  readonly frames: { serve(directory: string): Promise<FrameSource> }; // a web frame's files from this part's place
  readonly agents: {
    beside(
      workspace: string,
    ): Promise<{ id: string; name: string } | undefined>; // ui.read
    send(agentId: string, text: string): Promise<void>;
  }; // agents.send: queued as the master's words
  readonly links: {
    handleFile(
      fn: (
        workspace: WorkspaceInfo,
        file: string,
        line?: number,
      ) => boolean | Promise<boolean>,
    ): Disposable;
  }; // links
  readonly ui: {
    notify(kind: "info" | "warning" | "error", text: string): void; // ui.notify
    ask<T extends string>(
      question: string,
      answers: readonly { id: T; label: string }[],
    ): Promise<T | undefined>; // ui.ask
    input(prompt: string, initial?: string): Promise<string | undefined>; // ui.ask
    pick<T>(
      items: readonly { label: string; description?: string; value: T }[],
    ): Promise<T | undefined>; // ui.ask
    active(): Promise<ActiveEditor | undefined>; // ui.read, and the rest of this block
    onDidChangeActive(fn: (a: ActiveEditor | undefined) => void): Disposable;
    theme(): Promise<{
      kind: "light" | "dark";
      roles: Readonly<Record<Role, string>>;
      font: { family: string; size: number };
    }>;
    onDidChangeTheme(fn: () => void): Disposable;
  };
  readonly clipboard: {
    write(text: string): Promise<void>;
    read(): Promise<string>;
  }; // clipboard.write, clipboard.read
  readonly browser: { open(url: string): Promise<void> }; // browser.open: http and https only
  readonly host: {
    readFile(path: string): Promise<Uint8Array>; // host.fs: the Mac's files, by the declared paths
    writeFile(path: string, bytes: Uint8Array): Promise<void>;
    exec(
      argv: readonly string[],
    ): Promise<{ code: number; stdout: string; stderr: string }>; // host.exec, by the declared programs
    fetch(
      url: string,
      init?: {
        method?: string;
        headers?: Record<string, string>;
        body?: string;
      },
    ): Promise<{
      status: number;
      headers: Record<string, string>;
      body: string;
    }>;
  }; // host.net, by the declared origins
  readonly languages: {
    // languages: the part's own declared servers (decision 14)
    sendRequest<T>(server: string, method: string, params: unknown): Promise<T>;
    sendNotification(server: string, method: string, params: unknown): void;
    onRequest(
      server: string,
      method: string,
      fn: (p: unknown) => unknown,
    ): Disposable; // a request DevHub's client does not answer
    onNotification(
      server: string,
      method: string,
      fn: (p: unknown) => void,
    ): Disposable;
    middleware(
      server: string,
      methods: readonly string[],
      hooks: {
        // what goes to and comes from it, by method
        send?(method: string, params: unknown): unknown; // DevHub's request or notification: the params to send
        receive?(method: string, value: unknown): unknown; // a result of DevHub's request, or the server's notification
      },
    ): Disposable;
  };
  readonly log: { info(text: string): void; error(text: string): void };
}

interface ActiveEditor {
  // the Editor page's current window, mapped into the part's place
  readonly workspace: WorkspaceInfo;
  readonly file: string;
  readonly languageId: string;
  readonly version: number;
  readonly selections: readonly Range[]; // every cursor, primary first
  readonly mode: "normal" | "insert" | "visual" | "replace" | "cmdline";
}

interface Workspace {
  readonly info: WorkspaceInfo; // id, label, folder, machine, container?
  readonly editor: Editor;
  readonly storage: {
    get<T>(key: string): Promise<T | undefined>;
    set(key: string, value: Json | undefined): Promise<void>;
  }; // per Workspace, kept on this Mac
  readonly terminal: {
    run(
      argv: readonly string[],
      o?: { title?: string; in?: "machine" | "toolchain" },
    ): Promise<void>;
  };
  attachContainer(ref: ContainerRef, folder?: string): Promise<void>; // container-workspaces.md
}

interface Editor {
  open(
    file: string,
    o?: {
      at?: Pos;
      split?: "horizontal" | "vertical" | "tab";
      reveal?: boolean;
    },
  ): Promise<void>; // reveal: show the Editor tab
  documents(): Promise<
    readonly {
      file: string;
      languageId: string;
      version: number;
      modified: boolean;
    }[]
  >;
  read(file: string): Promise<{ text: string; version: number | undefined }>; // the buffer, else the disk
  edit(
    file: string,
    edits: readonly TextEdit[],
    at: { version: number },
  ): Promise<void>; // one undo step
  onDidChange(
    fn: (e: {
      file: string;
      version: number;
      changes: readonly TextEdit[];
    }) => void,
  ): Disposable;
  decorations(namespace: string): {
    set(
      file: string,
      items: readonly {
        range: Range;
        role: Role;
        after?: string;
        hover?: string;
      }[],
    ): void;
  };
  diagnostics(source: string): {
    set(file: string, items: readonly Diagnostic[]): void;
  };
  listBuffer(
    title: string,
    text: string,
    o?: { language?: string; follow?: boolean },
  ): Promise<{ append(text: string): void; close(): void }>;
}
```

Notes on the API:

- **Files are named in the part's own place.** A `toolchain` part's
  `open("/workspace/src/a.rs")` is mapped to the machine path, and its
  `ui.active().file` is the container's path, so an extension never
  translates paths itself. A `ui` part, which has no place of its own,
  sees the machine's paths.
- **The `ui` side is read through the broker.** `ui.active()`,
  `editor.documents()` and `editor.read()` answer from the Editor page,
  whatever role asks. A part sees its own Workspace's; another
  Workspace's needs `workspaces`.
- **Commands are palette entries** (decision 15). Each `command.palette`
  entry of the manifest is a row of the shell palette (`Cmd+:`), running the
  registered command of that id with no arguments (one that needs input asks
  by `ui.input`/`ui.pick`). Only an Editor extension (`"editor": true`) may
  also have `command.ex`, with its registered ids as subcommands
  (`:Docker stop api`); Tab completes the ids and then `complete`'s answers.
  The page's registry is `builtins` plus one `defineEx` per installed
  extension (`Registry.with`, from the manifests it gets at start). No
  glob changes.
- **`editor.edit`** is refused when the buffer is not at `version`, or is
  `readOnly` (E21). It is one undo step through the reload path.
- **`decorations` and `diagnostics`** take a `Role` (`error`, `warning`,
  `info`, `hint`, `added`, `removed`, `changed`, `accent`): theme roles,
  never colours. An extension's diagnostics join the LSP's in `]d` and the
  status counts, under their `source`.
- **`listBuffer`** is a `list` buffer (editor.md "Buffers, windows, tab
  pages") an extension may append to. With `follow`, a window on its last
  line stays there. Docker's logs use it.
- **`agents.send`** queues text for an Agent of the part's Workspace as
  the master's words (`queueInjection`, confirmed), so it wakes an idle
  Agent and waits for a busy one's turn. An Agent runs commands with the
  person's authority, so this is host-sensitive: a remote part needs a
  per-host grant. The Review extension's `ui` part uses it.
- **`links.handleFile`** takes a file link followed beside an Agent of
  the Workspace (a conversation's link, `devhub:file`) before the Editor
  does; `false` passes it on. One extension may hold it; a second is a
  diagnostic at install.
- **`storage`** is the extension's, kept by main on this Mac: DevHub-wide
  as `ctx.storage`, per Workspace (its folder and machine) as
  `workspace.storage`.

As built (XT1): `packages/extension-api/` is `@devhub/api` (`package.json`,
no dependencies, not a pnpm workspace member: an extension takes it at a
DevHub tag), its `exports` `.` → `devhub.d.ts` and `./std/*` →
`std/<module>/index.ts` (XS1's layout). The d.ts:

- **Its only values are `apiVersion` (`2`) and `PermissionError`**
  (`capability`, and `hostsLine` for a remote part: the line under
  `[extensions."o/r".hosts]` that would grant it); the hosts and the UI
  part runner provide them at run time (XT3, XT4). Everything else is
  types, compiled with ES2022 alone: no Node, DOM or Worker types, so a
  `ui` part and a later WASM kind see the same API.
- **Every member is a message, so what the outline had synchronous is
  async** where it needs the broker: `workspaces.list`, `workspaces.get`,
  `storage.get`, `workspace.storage.get` and `editor.documents`.
  `settings.get` stays synchronous: the host holds the settings, given at
  activation and with each change. `part(role)`, `handle`,
  `editor.decorations(ns)`, `editor.diagnostics(source)` and
  `page.frame(id)` are answered in the part's own host.
- **Values that cross are JSON** (`Json`): `part.call`'s arguments and
  answer, storage, `pick`'s values, LSP params. A function across parts
  does not compile.
- **Positions are DevHub's**: one-based lines and UTF-16 columns,
  Monaco's `IPosition`/`IRange` (`Pos`, `Range`); `std/lsp` converts LSP's.
- **Added beside the outline**: `ctx.frames.serve(dir)` (a part's served
  directory, the `FrameSource` a `frame` node names; no capability: the
  frame is opaque-origin with no network), the `Page` members
  (`placement`, `render(regions)`, `onAction(name, item)`, `onDidShow`,
  `onDidHide`, `onDidClose`, `setBadge`, `reveal(target?)` to a row, a
  field or a view's line, `frame(id)` with `post`/`onMessage`), and every
  component's node (`PageNode`, the fields of the table in [The
  page](#the-page); a view action's `ActionItem.view` carries the cursor
  and the visual range in the view's lines, with both numbers and the
  side; `Action.overrides` names the view keys an action takes over).
- **The messages** are `API_MEMBERS` in `src/ipc/extensionManifest.ts`:
  every member's path (`ui.notify`, `workspace.editor.open`, `page.render`,
  `listBuffer.append`), its kind (`call`, `notify`, `subscribe`, `register`,
  `local`) and the capability the broker checks (`null` for what a part may
  always do with its own extension: `part.call`, settings, storage, log,
  commands, `frames.serve`). `BROKER_MESSAGES` is the other direction
  (`activate`, `part.call` to a `handle`d method, `commands.run` and
  `complete`, `page.action`, `links.file`, each event). The wire form is
  the name and the member's arguments in order as JSON (a `Uint8Array` as
  base64; a Workspace's members carry its id first, a page's and a list
  buffer's their own); X1's `src/ipc/extensionHost.ts` carries them as
  `ext/<name>` and `part/<name>`. A WASM part kind's imports and exports
  are exactly these two tables. A test enumerates the d.ts's members and
  holds them equal to `API_MEMBERS`.

### The standard library

**Rule (the master's):** std holds only what Node does not have and what is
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
| `std/watch`  | file watching: `fs.watch` where it works, else a poll at the place's cadence, settled (500 ms after the last change, the Review tab's rule), and `HEAD` and refs watched for git                                                                                                             | `machine`, `toolchain`                                   |
| `std/pages`  | page models: `list` and `tree` (sections, grouping, folders folded to one row as `src/main`, selection kept across renders), `table` (columns, sort), `form` (fields, validation, dirty state), built as the component trees of [The page](#the-page)                                        | all                                                      |
| `std/docker` | a docker and Compose client over `std/exec`: `ps`, `inspect`, `logs -f`, start/stop/rm, `compose` by project and service, parsed from `--format json`. Its parsing is the pure module main's `container.ts` uses (CW2), one fact in one place                                                | `machine`, `toolchain`                                   |
| `std/lsp`    | helpers for a part's own declared servers over `languages`: typed requests and notifications, `workspace/executeCommand`, a status tracker, LSP and DevHub positions                                                                                                                         | all                                                      |
| `std/log`    | levelled logging into the extension's log buffer, with the broker's redaction                                                                                                                                                                                                                | all                                                      |

As built (XS1): `packages/extension-api/std/{exec,watch,log}/index.ts`,
each `@devhub/api/std/<module>` through the `./std/*` export. Like the
d.ts they use **no Node or DOM types**: Node is reached at run time
through `import()` of a specifier TypeScript does not resolve, with the
few shapes used typed in the module, and the globals (`process`,
`setTimeout`) through a typed view of `globalThis`. So an extension
compiles them with ES2022 alone, a `ui` part's Worker included, and
`std/exec` loads nowhere Node is not. Every function takes the part's
`ctx` first. The hosts must provide the files' modules at run time
(XT3): they are TypeScript sources with `./x.js` imports between a
module's own files, bundled as esbuild does.

- **`std/pages`** (As built, XS2): `std/pages/{list,tree,table,form,rows}.ts`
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
  numerically, text by code units, a missing cell last, ties in given
  order. `formModel({ id, change, fields })`: field specs are `FormField`s
  without `error`, plus `required` (text) and `validate(value, values)`;
  number `min`/`max` are checked built in; `values`, `set`, `apply`,
  `errors`, `valid`, `dirty`/`dirtyFields` against the clean values,
  `markClean`, `load`, `reset`, `submit`. A field's error is drawn once the
  field changed or a `submit` failed. Tests: `test/extensionApi/stdPages.test.ts`
  (pure, fast: not in the waiting list).
- **`std/exec`**: `exec(ctx, argv, { cwd, env, stdin, signal })` answers
  `{ stdout, stderr }` on exit 0; `lines(ctx, argv, options)` is an
  `AsyncIterable<string>` of stdout's lines (`\n` or `\r\n`, a last line
  without one too; at most 1024 held for a slow reader, then the pipe is
  paused) with `ended` and `cancel()`, and, as `ByteStream`, the lines
  never throw: `ended` is where a failure is read and must be awaited;
  `resolveProgram(ctx, name, { cwd, env })` answers the Runtime's shape
  (`absolute_path`, or `unavailable` with its lookup and `where`). The
  errors: `ProgramUnavailable` (its message is `runtimeUnavailableMessage`'s
  sentence, word for word, with `where` `" on <host>"` for an SSH
  Workspace's machine and `" in the container[ <name>][ on <host>]"` for a toolchain part, the
  container's `ContainerToolchain.where`, its name when the ref has one),
  `ExecError` (`code`, `signal`, `stdout`, the last 64 KiB of `stderr`;
  the message is `<program>[where] exited with <code>: <stderr's last
line>`), `ExecCancelled`. As `childRun.ts` runs one, a program is its
  own process group with no stdin unless given, and a cancel is SIGKILL
  to the group. **The environment is the part process's own**, `env`
  laid over it (`undefined` removes a name): XT3 must start a part in its
  place's login environment (`Runtime.environment()`), as a host is.
  **The search is `spawn`'s own** (libuv's `execvp` on the given
  environment's `PATH`), checked under the part flags: Node's permission
  model refuses `fs.access` on a `PATH` directory the part's `fs.read`
  does not grant, so a lookup by reading directories could not answer in
  a part, while a `spawn` under `--allow-child-process` searches freely.
  An `ENOENT` or `EACCES` (`execvp`'s answer for a program not found when
  a `PATH` directory could not be searched, as another user's home: seen
  under test-local's unprivileged user) is told apart afterwards by
  `command -v` under `/bin/sh` in
  the same environment (the remote Runtime's lookup): a missing `cwd`
  and a script whose interpreter is missing are their own sentences, and
  only a missing program is "could not find". In a `ui` part `exec` runs
  over `host.exec` (a non-zero code is an `ExecError`); `cwd`, `env`,
  `stdin` and `signal` are refused there with a sentence, as are `lines`
  and `resolveProgram`, rather than imitated. The sentence is a copy of
  `ipc/settings.ts`'s, held equal by `test/extensionApi/stdExec.test.ts`:
  main's `tsconfig.main.json` has `rootDir: src`, so main cannot import
  from `packages/` yet; CW2 (`std/docker`'s parsing, which main's
  `container.ts` is to use) has to open that path, and then
  `runtimeUnavailableMessage` should become the std's.
- **`std/watch`**: `watchFolder(ctx, folder, onSettled, { ignore, pollMs })`
  (everything under it but `.git`, which is `watchGit`'s, and what
  `ignore(relative)` names) and `watchGit(ctx, worktree, onSettled, {
pollMs })` (`HEAD` and `packed-refs` of the git directory, `packed-refs`
  of a linked worktree's common directory, and both `refs/` trees: not
  the index, so the `git status` a change runs does not run it again)
  answer a `Watch` (`mode`: `events` or `poll`, `reason`, `close()`).
  `onSettled` runs 500 ms after the last change (`SETTLE_MS`), never twice
  at once (a change meanwhile runs it again after); what it throws is not
  caught. **The poll** (`POLL_MS`, 2 s, a remote Runtime's `HEAD` poll:
  `ctx` has no cadence member, and in the part's place the poll is local
  file reads, not round trips) compares a snapshot (each entry's kind,
  size, mtime and inode). It is used when `fs.watch` cannot be armed,
  fails once armed (`error`, as ENOSPC from the inotify limit), or **gives
  nothing**: every minute (`CHECK_MS`) an armed watch's snapshot is
  compared, and a change with no event since the last check (nor within
  the settle time after) closes the watch and polls, saying why. Under
  Node's permission model a path the part's `fs.read` does not grant is
  refused at once by name (`process.permission.has`), not polled into
  nothing. **For RV1**: a linked worktree's git directory and common
  directory are in the main checkout's `.git`, outside `${root}`; RV1
  grants them with `${git}` in `fs.read` (XT1's manifest, As built).
- **`std/docker`** (As built, XS3): `std/docker/{index,parse}.ts`. `parse.ts`
  is **pure** (no imports, no Node or DOM types) and is also main's:
  `apps/desktop/src/main/runtime/dockerJson.ts` is a symlink to it, because
  main is emitted with `rootDir: src` and cannot name `packages/` (`tsc` and
  `tsgo` keep the symlink's path, so `out/` holds a plain copy;
  `extensionHost/purity.test.ts` lists it as a pure `main/` module).
  `main/runtime/container.ts`, `pathMap.ts`, `devcontainer.ts` and
  `shell/containers.ts` import from it: `PS_FORMAT`, `parsePs`,
  `parseInspectedContainer` (now also `image`, `created`, `ports`),
  `mountsFromInspect`, `ContainerMount`, `dockerRefusal` (on strings;
  `container.ts` keeps a wrapper over `ExecResult`'s buffers). **`docker ps`
  is asked `--format '{{json .}}'`**, one object per line, not the tab
  format main used before (`--format json` is the same on a new Docker and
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
  is `Docker is not answering: <Docker's last line>`), a missing program
  `std/exec`'s `ProgramUnavailable`, anything else an `ExecError`. The hosts
  provide it (`parts/runner.ts`); a `ui` part has no `std/docker` (it needs
  Node). Tests: `test/extensionApi/stdDocker.test.ts` against a `docker` that
  is a script (every call's argv, every parse, a missing daemon, a gone
  container, a missing docker, a log follow cancelled). **Not checked against
  a real daemon** (none here): the exact `--format` fields of the Docker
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

**Where.** A page has one of two placements, by the manifest's
`page.placement`:

- `side` (the default): a view of the right area's activity bar beside a
  full Agent, next to ターミナル, ブラウザ and エディタ (`model/sideArea.ts`),
  with its title and a badge (`page.setBadge`, as the Review tab carries
  the number still to view). The Review extension is the first;
- `editor`, for an Editor extension only (`"editor": true`): a buffer of
  kind `page`, below.

Either way the page is the command `show_page:<owner/repo>`: it shows
the page, or switches to it, and never hides it: hiding is the right
area's toggle (`toggle_side_area`), as for every tab (`show_terminal`,
`show_browser`, `show_review`, `show_editor`). Hidden is not closed. There is
no close command, no default key and no manifest chord: the person binds
the command in `[keybindings.chords]` (decision 13).

In both, the page is drawn by the same renderer and key model, and
`onDidShow`/`onDidHide` tell the part when it is on screen (to follow or
poll only then).

An `editor` page is a buffer of kind `page`
(`BufferEntry.page: { extension }`, a kind `BufferEntry.kind` reserved) in
a Workspace's Editor. The `ui` part draws it for that Workspace
(`pages.onOpen(page, workspace)`). The command `show_page:<owner/repo>` (or an Editor
extension's `:{Ex}` with no arguments) opens it in a vertical split at the left, like
FT1's tree. It can also be `:tabnew`'d, `:b`'d or `CTRL-W`'d like any
buffer. The session keeps it, and after a restart it is drawn again
("Starting…" until the part answers). A page about DevHub as a whole is
still shown in some Editor, a `page` buffer in whichever Editor opens it
([decision](#the-masters-decisions) 4).

**What.** The `ui` part sends whole trees (`page.render(tree)`), and the
page diffs them. A node is data: its actions are names that come back as
`page.onAction(name, item)`, never closures or HTML (the Neovim-era
lesson, below). The components, in VS Code's look:

| Component                                      | Is                                                                                                                                                                                                                         | VS Code's counterpart        |
| ---------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------- |
| `toolbar`                                      | buttons with key hints                                                                                                                                                                                                     | a view's title actions       |
| `list`                                         | rows `{ id, label, description, icon, badge, tone, children?, collapsed?, actions?, menu? }`, `sections` with sticky headings                                                                                              | a tree view, Explorer's look |
| `empty`                                        | a message with buttons                                                                                                                                                                                                     | `viewsWelcome`               |
| `form`                                         | `text`, `number`, `select`, `checkbox`, `button`                                                                                                                                                                           | a webview form               |
| `table`                                        | columns and rows, sortable                                                                                                                                                                                                 | —                            |
| `chart`                                        | line and scatter series, axes, a legend (the dataviz rules of `themes.md`)                                                                                                                                                 | a webview chart              |
| `markdown`, `text`, `badge`, `progress`, `kbd` | as named                                                                                                                                                                                                                   | —                            |
| `split`                                        | two panes, sized                                                                                                                                                                                                           | a panel beside a view        |
| `codeView`                                     | a read-only file or range of one, drawn by DevHub's Monaco ([Code in a page](#code-in-a-page))                                                                                                                             | a read-only editor           |
| `diffView`                                     | a read-only diff, inline (one column, the change drawn in place, both line numbers) or side by side; line marks in a column before the numbers (Review's `•`); comment threads and a composer as view zones in the UI font | the diff editor              |
| `frame`                                        | a web frame (below)                                                                                                                                                                                                        | a webview                    |

**Keys.** A page window's keys are the page's, routed before the engine,
as FT1's tree is (`page/main.tsx`), with the pure model in
`page/extensionPage/model.ts`:

- `j k gg G <C-d> <C-u>` and counts move the focused row;
- `/` filters;
- `<CR>`/`o` activate, and `za`, `l` and `h` open and close;
- `m` and `<S-F10>` open the row's menu (the quick pick);
- `g?` lists the keys;
- a row's `actions` bind their keys;
- `<Tab>`/`<S-Tab>` move between the regions;
- `i` enters a field, and `<Esc>` leaves it;
- in a `codeView` or `diffView`, the Editor's own keys, read-only
  ([Code in a page](#code-in-a-page));
- `CTRL-W` and `:` are the Editor's; `q` is the page's own key (no macro
  recording on a page, and no close).

An extension's keys may not take `CTRL-W`, `:` or `<Esc>`. The registry's
checks apply to a page's keymap too: no key twice, prefix free. In the
`side` placement there is no Editor around the page: `CTRL-W` and `:`
are free for the page there, `Cmd+Q` chords stay DevHub's, and `<Tab>`
walks the toolbar as the Review tab's does today.

**Web frames.** A `frame` is a sandboxed iframe
(`sandbox="allow-scripts"`, no same origin, a CSP with no network)
loading `devhub-frame://<frame id>/<path>`. Main's protocol handler asks
the page for each resource. The page asks the UI host, which
reads the extension's `page/`, or asks the part that served a directory
(`frame.serve(dir)` from a `machine` or `toolchain` part: Pahcer's
downloaded visualizer). The bytes travel the port mesh, never main's file
reads.

DevHub prepends a frame script to each HTML file. It:

- gives the theme's CSS variables;
- carries `frame.post`/`onMessage`;
- returns `<C-w>` and `<Esc><Esc>` to the Editor. While focused, the frame
  takes every other key, as the Neovim era's `keyboard = 'content'` did.

### Code in a page

**Extensions never bundle Monaco.** Code is shown by the page API's two
components, `codeView` and `diffView`, declared as data like every other
node: the text (or a file of the part's place, read by DevHub), the
language, the range, the marks and the threads. DevHub renders them with
the Editor's own Monaco bundle (`src/editor/monaco/load.ts`), its theme
(`editorRoles`), its fonts and editor.md decision 9's chrome. It is the same in a
`side` tab as in the Editor: the side area's renderer loads the Editor's
bundle and components, never an iframe and never an extension's copy.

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
  them (in the `side` placement, where `CTRL-W` is the page's).

**Read-only Vim in a view.** A view's model is a buffer of the Editor's
engine in a read-only view mode (`core/view/mode.ts`, an engine made with
`CreateEngine.readOnly`, not a session buffer: "As built (XV1)"):

- **Kept**: motions and counts, `/` `?` `n` `N` `*` `#`, `gg` `G`
  `{n}G`, `<C-d>` `<C-u>` `<C-f>` `<C-b>` `zt` `zz` `zb`, visual `v` `V`
  `<C-v>` and `y` (into the register store and the clipboard, F6), marks
  `m{a-z}` `'` `` ` `` and the jump list, `<Esc>`.
- **Not bound**: every command that changes text. Their keys are free for
  the page's actions on that view; one no action takes says
  `E21: Cannot make changes, 'modifiable' is off`, as Vim does.
- **The page's actions** bind keys through the page's keymap, checked by
  the registry against the view mode's keys: free keys only, unless the
  action names a view key it overrides (`overrides: ["e"]`), which `g?`
  then lists. The action gets the cursor and the visual range in the
  view's own lines (a `diffView`'s with both numbers and the side).
- **The Editor and back.** A view knows its file and line, so the page
  can open the Editor there (`editor.open(file, { at, reveal })`) and the
  Editor can come back (the palette's "Review: Open Current File", or the person's binding of
  `show_page:statiolake/review-relay`), each side keeping its
  own position (The Review extension).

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
parts ([decision](#the-masters-decisions) 1).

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

- **What the flags do, checked (XN).** `scripts/node-permission-probe.mjs`
  run under Electron 43's Node (24.21.0, `ELECTRON_RUN_AS_NODE=1`) and the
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
    is granting what those programs can do.
  - `--allow-worker`: Workers start.
- What the flags guard is the part's own place. They are not what keeps
  a remote part away from the Mac: the broker is.

**A `ui` part is sandboxed for real.** It is a Worker in a renderer with
`sandbox: true`, no Node and no network. It touches the Mac only through
capabilities.

**The page surface is sandboxed for real.** Components are data that
DevHub draws, and frames are opaque-origin iframes with no network.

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

| Capability            | Gives                                                                                                                                                                                    | Local part  | Remote part    |
| --------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------- | -------------- |
| `ui.read`             | the active editor (file, language, version, selections, mode), open files, the theme, its Workspace's facts                                                                              | at approval | at approval    |
| `ui.notify`, `ui.ask` | notifications; `ask`, `input`, `pick` in the quick pick                                                                                                                                  | at approval | at approval    |
| `page`                | draw its page (a `ui` part's)                                                                                                                                                            | at approval | —              |
| `editor.read`         | `documents`, `read` of its Workspace's buffers                                                                                                                                           | at approval | at approval    |
| `editor.write`        | `open`, `edit`, `decorations`, `diagnostics`, `listBuffer` in its Workspace                                                                                                              | at approval | at approval    |
| `terminal`            | `terminal.run` in its Workspace's machine or toolchain                                                                                                                                   | at approval | at approval    |
| `languages`           | its own declared servers                                                                                                                                                                 | at approval | at approval    |
| `clipboard.write`     | write the Mac's clipboard                                                                                                                                                                | at approval | at approval    |
| `browser.open`        | open an `http`/`https` URL on the Mac                                                                                                                                                    | at approval | at approval    |
| `links`               | take file links followed beside the Workspace's Agents (`links.handleFile`)                                                                                                              | at approval | at approval    |
| `settings.read`       | `workspace.settings.get`, `onDidChange`: the settings tree, `editor-settings.toml` under its Workspace's `.vscode/settings.json` under `.devhub/editor-settings.toml` (decisions 23, 24) | at approval | at approval    |
| `settings.write`      | `workspace.settings.set`: write its Workspace's `.devhub/editor-settings.toml`                                                                                                           | at approval | at approval    |
| `workspaces`          | list and reach other Workspaces                                                                                                                                                          | at approval | per-host grant |
| `workspaces.attach`   | `attachContainer` on its Workspace                                                                                                                                                       | at approval | per-host grant |
| `agents.send`         | queue text for the Workspace's Agent as the master's words                                                                                                                               | at approval | per-host grant |
| `clipboard.read`      | read the Mac's clipboard                                                                                                                                                                 | at approval | per-host grant |
| `secrets`             | its declared slots from DevHub's secret store                                                                                                                                            | at approval | per-host grant |
| `host.fs`             | the Mac's files, by the declared paths                                                                                                                                                   | at approval | per-host grant |
| `host.exec`           | run a declared program on the Mac (a `ui` part's server counts as this)                                                                                                                  | at approval | per-host grant |
| `host.net`            | HTTP from the Mac, as the Mac, to the declared origins                                                                                                                                   | at approval | per-host grant |

The rule behind the table:

- **Reads of UI state are fine by default.** A remote part could already
  read the Workspace's files where it runs; the active editor, the
  selection and the theme tell it little more. Its writes reach only its
  own Workspace, where the person sees them.
- **Host-sensitive capabilities are never granted to a remote part by
  default.** The clipboard's contents, the secret store, the Mac's files,
  programs and network, other Workspaces, and the Agents (which act with
  the person's authority) are the Mac's, not the remote's. A compromised remote that had them would reach the Mac. Each
  needs a line under `[extensions."o/r".hosts]` naming the host (`local`
  or the SSH host's name, plus `/toolchain` for its containers) and the
  capability.
- **Approval.** The first activation of a version asks once, in the quick
  pick, listing each part's role, its `node` flags and its capabilities,
  with the host-sensitive ones of remote parts marked "not on remote
  hosts unless granted". The answer is recorded in the lock, and a
  version that asks for more asks again.
- **One fact in one place.** The lock holds what the person approved for
  a version; settings hold the per-host grants. A grant in settings for a
  capability the version does not declare is a diagnostic, and grants
  nothing.

#### The call log

Each extension has one log buffer, in memory (the last 2 MiB), shown by
the palette's "Show Log of …" row as a `list` buffer. It holds the part's own `log.*`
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

#### As built (XT3)

- **The messages** (`src/ipc/extensionBroker.ts`; `RpcMethods` and
  `RpcNotifications` extend its `BrokerMethods`/`BrokerNotifications`;
  there is no protocol number: a host is held to main's build of
  `host.js`, "The build is the protocol" above). Main → the UI host: `broker/configure`
  (`BrokerConfig`: each extension that may run, its manifest, tag,
  `approved` by role or `null`, `grants`, this Mac's
  `directory`; its settings are the settings tree's, [Settings](#settings)). The UI host → main:
  `ext/approve`, `ext/deliver` (the directory, the folder and the
  Workspace's facts in the part's place), `part/runUi`. The broker → a
  host or a `ui` part: `part/start` (`PartInit` and the `node` flags),
  `part/stop`, `part/call`, `part/event` (a `BROKER_MESSAGES` entry to a
  subscription id). A host or a `ui` part → the broker: `ext/call`,
  `ext/notify`, `ext/unsubscribe`, `part/call`, `part/exited`. The page →
  the broker: `ext/activate` (`{ event }`, its Workspace by its port),
  `ext/info`, `ext/log`. A host speaks to its part's process with the same
  messages over Node IPC, plus `part/activate` and `part/deactivate`.
- **Who calls.** `UiHostConnect` gains `place` (`HostPlaceWire`: the
  machine, local or the SSH host's name, and whether the host is in the
  container), sent by main with a host's port: the broker never reads a
  place or a host key from a message. `HostPeer` gains `uiPart` (a `ui`
  part's Worker, XT4; its port is its identity). A host's claim of
  extension and role is believed only for a part the broker sent it
  `part/start` for, and never for `ui`; anything else is refused.
- **Refusals.** `RPC_ERRORS.permission` (-32010, `data: { capability,
hostsLine? }`), rebuilt as `PermissionError` in the part;
  `RPC_ERRORS.refused` (-32011) for the rest. A member no row has built
  is refused naming its row (XT5 commands, XT6 pages, XT10 `ui`/clipboard/
  browser/`workspaces`/terminal, XT11 secrets and storage, XT12 agents,
  links and `editor.open`, XT15 the rest of the Editor, XT14 frames (built, "As built (XT14)"), XT16
  `attachContainer` (built; the `folder` argument is refused for now); `languages`
  is decision 14's, a `ui` part's servers LS14's (built); `host.*` names no row yet. Rows
  add theirs with `Broker.serve(member, service)` and send events with
  `Broker.publish(member, args, filter)`. Built here: `part.call`,
  `log.*`, `settings.onDidChange` (sent when `broker/configure` changes an
  extension's settings).
- **Parts** (`src/extensionHost/parts/`). `processes.ts`: a part is the
  host program run with `--part`, forked by its host with `execPath` the
  place's Node, `--permission` and its flags (`flags.ts`: one flag per
  path; the extension's directory and the host program's directory are
  always readable), `ELECTRON_RUN_AS_NODE=1` for it alone on this Mac, the
  host's environment (the place's login one, so `std/exec` runs in it),
  `cwd` the folder, stdout and stderr kept for a crash's last 5 lines. The
  host fills in extension and role on what its part sends. Stop:
  `deactivate`, killed 5 s after; a host at EOF or SIGTERM (main ending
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
  context, pure, for XT4's Worker too. Checked on Node 22 (vitest's) and
  Electron 43's Node 24: a forked child keeps its IPC under `--permission`
  without `--allow-child-process`; the hook serves both `import` and
  `require`; repeated `--allow-fs-read` flags add up, except that Node
  (22.23) denies a directory granted after a path inside it, so a path
  inside another is left out (`outermost`, RV1). **`--permission` does
  not stop Node reading a `package.json` above the extension** (a
  `~/package.json` saying `"module"` made a CommonJS part ESM), which is
  why the hook decides; and an `import()` of CommonJS source a hook gave
  resolves that file's `require`s outside the hooks, through lookups the
  permission model refuses, which is why `main` is required.
- **The broker** (`src/extensionHost/broker/broker.ts`, `callLog.ts`).
  Activation asks main once per version (`ext/approve`, concurrent ones
  share it; a "no" is not remembered, the next event asks again), delivers
  (`ext/deliver`), starts; `startup` runs when a host connects, after main's
  configuration has arrived. A `ui` part's `part(role)` reaches the
  Workspace whose page last activated it, or the one it names
  (`part(role, { workspace })`, RV2: a Workspace with one of the
  extension's pages open, else refused; a `machine` or `toolchain` part
  may name only its own). A crash is restarted under the
  rule (5 in 3 minutes; `RestartBudget` moved to `extensionHost/restarts.ts`),
  then `down` with its output. An extension removed or re-tagged by
  `broker/configure` stops. The call log summarizes each member's
  arguments by a table (names, origins, a program's name, text the person
  sees); anything else, and every unknown member, is its type and size.
  `Broker.redactions.add(value)` is XT11's entry for secrets.
- **Main** (`main/extensions/approval.ts`, `running.ts`,
  `main/extensionHosts/hosts.ts`). `ExtensionApproval`: the quick pick
  question (`approvalQuestion`), `effectiveCapabilities` recorded by
  `recordApproval`, `approvedFor` (`null` when the version asks for more).
  `RunningExtensions`: the configuration (enabled ones installed at their tag,
  with what the lock approved),
  `deliver` (this Mac: the unpacked directory; elsewhere
  `deliverExtension`), `installConfigured` at DevHub's start.
  `ExtensionHostsPorts.extensions` (`HostsExtensions`) answers the UI
  host; `WorkspacePlaces.info` is the Workspace's facts; `reconfigure()`
  runs on each settings change. `part/runUi` is answered by XT4 ("As built (XT4)").
- **For the page (X4, XT5, XT6).** `ext/activate` can wait on the person
  answering the approval: the page calls it with a long timeout, not
  `RpcPeer`'s 30 s. `pages.open`'s wire arguments are `[pageId,
placement, workspace]` (`WorkspaceInfo`), and a page's members carry
  `pageId` first (`context.ts`).
- **Left.** The palette's info and log rows are the broker's `ext/info` and
  `ext/log` on the page's port to the UI host; the ex commands and the
  `list` buffer are the page's (XT5/XT6), through X4's `PageHosts`
  (`page/hosts.ts`), which has no request to the UI host's end yet. The runner (XT4)
  answers `part/runUi` by connecting a `uiPart` port and the Worker answers
  `part/activate`, `part/call`, `part/event` with `context.ts`.

#### As built (XT4)

- **The runner** (`main/extensions/uiRunner.ts`, `src/extensionUiRunner/`,
  built by `scripts/build-ui-runner.mjs` into `out/ui-runner/`: `index.html`,
  `runner.js`, `worker.js`, `preload.js`). One hidden renderer, made at the
  first `part/runUi`: an **unattached `WebContentsView`**, not a hidden
  window (one would keep DevHub from quitting on Linux when its last window
  closes; the view is held, or it is collected with its page), `sandbox:
true`, context isolation, no Node in the page or its Workers,
  `backgroundThrottling: false` (its timers find hangs), the preload the
  port bridge alone (`UI_RUNNER_PART`, `UI_RUNNER_END_ALL`, passed on with
  `window.postMessage`). A session of its own (`devhub-ui-runner`, in
  memory) serves `out/ui-runner/` as `devhub-app://ui-runner/` with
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
  every Worker (`UI_RUNNER_END_ALL`), not charged to the runner.
- **A Worker per part**, from `worker.js` (its own response's policy). The
  page holds the part's port and relays it to the Worker, so it can say why
  a Worker ended: an uncaught error (its `error` event), an unhandled
  rejection, or no answer to its pings for `HANG_MS` (10 s) terminates that
  Worker alone, and the page sends `part/exited` (`stderr` the reason)
  before it closes the port; a part the broker stopped (`part/stop`: the
  Worker runs `deactivate` and says `stopped`) ends with no exit. The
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
- **Checked in Electron 43** (`test/extensionHost/extension-host-under-electron.mjs`):
  a ui part answering a call; `fetch` to the runner's own origin and to a
  local server refused by `connect-src 'none'` with the server never
  reached, so the Worker's own response-header policy is in force;
  `require`, `process` and `module` undefined; WebAssembly instantiated
  from bytes; a hung Worker (1 s) and a throwing one terminated alone
  while another answers, `part/exited` arriving before the close (a port
  closed from the renderer delivers its last message first); a stop; the
  UI host's end; the renderer crashed (`forcefullyCrashRenderer`): its
  ports close in main, and the runner is made again; and through the real
  UI host, the page's `ext/activate` running the ui part (`:ext info`
  `running`, its log), again after the UI host was killed and made again.
  Chromium's `close` event on a `MessagePort` fires in the page when the
  broker's end closes, and the page ends that Worker.
- **WebAssembly** is compiled from bytes the bundle carries (esbuild's
  `binary` loader): `connect-src 'none'` refuses a `fetch` of the part's
  own `dist/*.wasm`, and no API member reads a part's file. A part that
  needs a separate `.wasm` file needs a member for it (not added).

#### As built (XT6)

- **The messages** (`src/ipc/extensionBroker.ts`). A page's _surface_ is
  the Editor page (its port to the UI host, peer `page`) or a Workspace's
  right area (a new peer, `{ kind: "side", workspace }`, its own port to
  the UI host: `startSidePages` from `side.html`'s preload, main's
  `ExtensionHosts.attachSide`, made again when the UI host restarts). The
  surface → the broker: `page/open` (`{ extension, pageId, placement }`, a
  long wait: the approval) and `page/event` (`action` with `name` and
  `item`, `show`, `hide`, `close`). The broker → the surface: `page/render`,
  `page/badge`, `page/reveal`. The broker → main: `ext/workspace` (a
  Workspace's facts, `WorkspaceInfoWire`, for `pages.open`, whether or not
  its Editor page is open). `ext/info` gains `page` (title and placement)
  for `:ext open`.
- **The broker** (`extensionHost/broker/pages.ts`, `BrokerPages`, served
  with `serve`/`publish`). A page is keyed by its surface's port and the
  surface's id; the part sees an id of the broker's (`p<n>`). Each open page
  is sent to every `pages.onOpen` registration of its extension once, so a
  part that starts again is told every page still open. `page.onAction`,
  `onDidShow`, `onDidHide`, `onDidClose` are one page's: `publish`'s filter
  now also gets the subscription's `id`. A page on screen when `onDidShow`
  is subscribed hears `show` at once. A part may touch only its own
  extension's pages. A surface's port closing closes its pages
  (`page.close`).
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
  `Page.tsx` draws a `list` (Explorer's look, the UI font); every other
  component says which row draws it. `m`/`<S-F10>`, `g?`, sections and
  fields are XT7's and XT8's, and plug into `pageKey`.
- **`editor` placement.** `BufferEntry.page: { extension, title }`
  (`PageContent`), read-only, kept by `persist.ts` (a stored page buffer
  without it is dropped); one page buffer per extension (`addPage`).
  `openPage` puts it in a vertical split at the far left, or goes to the
  window showing it. `:ext open {name}` (`editorPages.ts`, the `:ext`
  command; `info` and `log` are XT5's to add) asks the broker for the
  extension. The window keeps its Monaco and engine (so every window and
  buffer command works on it); the page is drawn over it, in the window's
  element (`PageWindows.tsx`). Keys go to the page before the engine
  (`page/main.tsx`) while the engine is idle; `CTRL-W` and `:` come
  back to the engine, and the key after `CTRL-W` is the engine's. A loaded
  page buffer is open; one shown in a window of the current tab page is
  shown (`onDidShow`). `PageHosts` gains the `ui` option (each new end to
  the UI host).
- **`side` placement.** `SideTab` gains `` `page:${repository}` ``
  (`model/sideArea.ts`, persisted as `side_tab`); `SideWire.pages` lists
  each configured side page (`SidePageWire`: title) after DevHub's
  tabs. The area opens every side page while it lives (its badge is on the
  strip), shows the one in front and gives it the keys (all of them: no
  Editor around it). A tab whose extension is gone says so.
- **The chord.** Replaced by decision 13 (below): no manifest chord, no
  `pageChordProblem`/`pageChords`, `ChordLayout.pages`, `InstallEnvironment.chords`
  or router `page` decision.
- **Keys refused.** An action's key may never be `<Esc>`, nor, in an
  Editor, `CTRL-W` or `:` (the Editor's, routed to the engine first): such
  an action is not bound and the page says so (`refusedActions`). `q` is
  the page's own key (decision 13), not Vim's macro recording.
- **Left.** An Electron check of a real `ui` part rendering and of the
  badge waits for XT4's runner (`part/runUi`); the side tab by its chord
  in the app needs a configured side-page extension in `test/app`'s
  fixture, not built here (the chord's routing is checked in
  `keyRouter.test.ts`, the tab's strip, badge and keys in jsdom). The
  broker's tests drive render and badge with a fake `ui` part. A part that goes
  `down` leaves its pages as they were drawn (no message on the page yet).
  The built-in レビュー tab still has `Cmd+Q Cmd+R`; Review's page has no
  chord of its own now (decision 13).

#### As built (XT5)

Commands, `:ext info`, `:ext log`. **Superseded in part by decision 15**
(see "As built (decision 15)"): the per-extension `:Name` exists only for
an Editor extension, and `:ext` is gone; the rest stands.

- **One `defineEx` per extension.** Main gives the Editor page the enabled
  extensions' commands at start (`EditorStartWire.commands`,
  `ExtensionCommandWire`: repository, name, `command.ex`, `palette`; read
  with the side pages' list on every `extensionsChanged`). The controller's
  registry is `builtinRegistry().with([extCommand, ...extensionCommandEntries])`
  (`editor/page/extensionPage/editorPages.ts`), made in the constructor: an
  extension installed or enabled while a page is open has its command at
  the next page. The broker's `ext/commands` says the same list (a fact
  for later rows).
- **`:Name sub args…`** is `ext/run {extension, words}` on the page's port
  (`PageSurface.run`, a long wait: the approval may wait on the person).
  The broker starts the manifest's `command.part` for the page's Workspace
  (`ui` for none), then sends `commands.run` to the registration of that
  id (`Broker.ask`; `Subscription` gained `args` and `workspace`, the
  `publish` filter sees both). An unknown id is refused naming the ids
  registered; the part's own failure is the error, in its words.
  `:Name` alone opens its page (as `:ext open`) or, with no page, is
  refused with the list of subcommands.
- **Completion.** `ExSpec.complete` gained `"extension"` (`CompletionSite`
  `command`/`before`, `CompletionSource.extension`, `extensionKey`,
  `extensionNeeded`): the first word completes to the registered ids, the
  later ones to the part's `complete(args)`, asked by `ext/complete` while
  the line is typed (`CommandLine` keeps the answers per line, as it keeps
  directory listings). Typing never asks the approval: a part not approved
  yet completes nothing.
- **`:ext info {name}`** is a table (part, place, state, Workspace, what
  it wants, what is approved, message; the grants in the text form) from
  `ext/info`. **`:ext log {name}`** is a list buffer in a split below
  (`ext/log`, like `:lsp log`).
- **Left.** `palette` entries are not DevHub palette rows yet: the palette
  is the static `COMMANDS` table of the shell (`model/commandPalette.ts`)
  and a dynamic row needs an id space and a way for main to run a
  subcommand in a Workspace's broker. Tests: `broker.test.ts`,
  `cmdlineComplete.test.ts`.

#### As built (XT7)

- **Sections.** `listRows` (`model.ts`) turns each `ListSection` into a
  heading row (id `§` + the section's id, its title, badge and
  `collapsed`) with the section's rows as children, so the focus, the
  person's open and closed sections, the filter (a heading stays while a
  row under it matches) and the tree diff are the rows' own. A section's
  rows stand at the heading's depth (no indent); `isHeading`/`VisibleRow.heading`
  tell them apart. A heading is sticky (`position: sticky`), takes `<CR>`,
  `za`, `l` and `h` as a parent does, is never the `activate` action, has no
  actions or menu, and `h` on a row of a section goes to its heading.
- **`ask`.** A new `PageEffect`, `{ type: "ask", question }`: a `Question`
  is a title and `Choice`s (`label`, `detail`, `unavailable`, and the
  `effect` taking it does). The surface puts it in DevHub's quick pick
  (`ExtensionPage#ask`; `title` is the extension, the question line the
  row's label, `Keys`, or the select's label), keeps the page's keys
  waiting meanwhile (`ExtensionPage.asking`) and does the chosen
  choice's effect; cancel and an `unavailable` row do nothing. The surface's
  `ask` is the Editor's `askEditor` (the controller sets it) or, new, the
  right area's `SideBridge.askPage` (`CHANNELS.askSidePage`, answered in
  `appController` through the shell's picker; `askRequest` of
  `editorHost.ts` is exported for it and now carries `unavailable`).
- **Row menu.** `m` and `<S-F10>` on a row with a `menu`: one choice per
  entry; a `disabled` entry is `unavailable` with its reason; the others run
  `onAction(entry.action, { node, row })`. A row with no menu: the bell.
- **`toolbar` and `empty`** (`Toolbar.tsx`; `stripItems`, `stripKey`). The
  buttons and selects (a toolbar's text is only drawn; an `empty`'s buttons)
  are one _strip_: the region takes the keys when it has one, `h`/`l` (or the
  arrows) move between them, `<CR>`/`<Space>`/`o` press, `PageState.strips`
  holds the index. A button's `key` (and a select's) is bound **wherever the
  page has the keys**, after the focused row's and list's actions
  (`bindings`): a view's title actions. A button is `onAction(action, { node })`
  (`node` only if the toolbar has an `id`); a disabled one does nothing and
  says why in its tooltip. A select asks its options in the quick pick and
  reports `onAction(select.id, { node, field: { id, value } })`. The
  Editor's keys and `<Esc>` are refused as a toolbar key as for a list
  (`refusedActions`).
- **`g?`.** The quick pick of the focused region's keys: the part's first
  (taking one runs it), then DevHub's, each with its keys as the detail
  (the Editor's `<C-w> : q` only in the `editor` placement).
- **Left.** `icon` (a codicon name) on rows and buttons is not drawn (no
  codicon font in the page renderers yet); the quick pick of the Editor
  window is checked in jsdom, not in Electron.

#### As built (XT8)

- **Splits.** `leaves(regions)` (`model.ts`) flattens a `split`'s panes into
  the nodes that are drawn whole; a pane's key is its split's, `/`, its id
  or `#index` (`childKey`: `#0/#1/files`), and every per-node state (lists,
  strips, forms, tables, the region with the keys, `<Tab>`) is keyed by it. A
  `split` draws its panes by `size` (flex shares) side by side
  (`horizontal`) or stacked (`vertical`) and takes no keys itself.
- **`form`** (`formModel.ts`, `Form.tsx`; `PageState.forms`). `j k gg G` move
  between fields; `i`, `a` or `<CR>` enter a text or number field (effect
  `field`: the view gives its real input the keys, class `PAGE_INPUT`, which
  the Editor's and the area's listeners leave alone, as the filter's) and
  `<Esc>` leaves it (`<CR>` too in a one-line field; in a `multiline` one
  `<CR>` is a newline); a checkbox toggles on `<Space>`, `<CR>` or `i`; a
  select asks its options in the quick pick; a button presses on `<CR>` or
  `<Space>`, and its `key` is bound wherever the page has the keys (a
  disabled one does nothing and says why in its tooltip). A change is
  reported **on leaving a field**, not per key, as
  `onAction(form.change, { node, field: { id, value } })`; the person's
  value is drawn (`shown`) until the part renders again, which is the
  part's word. A number outside `min`/`max` is brought inside; one that is
  not a number is dropped on leaving, with the bell. A field's `error` is
  drawn under it (`role="alert"`, `aria-describedby`). A click on a field is
  `<CR>` on it. The button keys are checked as a toolbar's (`refusedActions`).
- **`table`** (`tableModel.ts`, `Table.tsx`; `PageState.tables`). `j k gg G
<C-d> <C-u>` and counts move the focused row (kept by id across a new
  tree, as a list's); `h`/`l` the column; `s` sorts by it: ascending, then
  descending, then as the part gave the rows (a click on a sortable
  heading is the same; `aria-sort`); `<CR>`/`o` is `activate`
  (`{ node, row }`, a double-click too); a row's `actions` bind their keys.
  The sort is the person's and local, with no action; the part's own `sort`
  is where the table starts and what it becomes when the part changes it.
  Numbers sort before strings and numerically, strings with
  `localeCompare` (numeric), ties as given.
- **Display** (`Display.tsx`). `markdown` is `react-markdown` with GFM and
  `skipHtml`; a link is drawn but not followed (a click would navigate the
  renderer), an image is its alt text, only code is monospace; `text` and
  `badge` take the `tone` roles; `progress` is a `progressbar` (a slide
  when `value` is absent, still under reduced motion); `kbd` draws each key
  of `keys` as a keycap with `keyLabels` (`keyLabel.ts`: `<C-d>` is
  `Ctrl+D`, `<CR>` `Enter`), which a toolbar's and a form button's key hint
  use too.
- **Changed seams.** `PAGE_FILTER_INPUT` is `PAGE_INPUT` (`List.tsx`);
  `PageEffect` gains `field`; `PageSurface` pages gain `pressField`,
  `typeField`, `leaveField`, `clickTableRow` and `sortTable`.
- **Left.** `chart` (XT13, below), `icon`s, a table's `/` filter and
  sort reported to the part, and following a markdown link (no `openLink`
  yet); Electron checks of a real `ui` part (XT4's runner).

#### As built (XT13)

- `chart` is drawn by `extensionPage/Chart.tsx` (plain SVG, no library) from
  `chartModel.ts` (`niceScale`, `summarize`). Line and scatter, nice-number
  axes with the labels, a legend. Inks are the page roles (`--devhub-page-
accent`, `warning`, `danger`, mixes, `dim`), so light and dark follow the
  theme; a series also has its own marker shape (circle, square, triangle,
  diamond). The UI font throughout; nothing clickable.
- Keyboard and reading: the plot is a focusable group (Tab) labelled with a
  written summary (series, point counts, y range); a "Data" disclosure holds
  every point as a table. No interface change (`ChartNode` as in `devhub.d.ts`).
- **Left.** No hover read-out, zoom or log scale; the series count past six
  repeats colours (shapes still differ for four).

#### As built (XT14)

Web frames, as "Web frames" above says, with these facts settled:

- **The wire.** `frames.serve(dir)` is a `call` that holds a subscription
  (`PartContext` makes one whose `frames.read` listener reads the file):
  the broker (`extensionHost/broker/frames.ts`, `BrokerFrames`) answers
  `{ served: "f<n>", path: "index.html" }`, the id the same for one
  extension, role, Workspace and directory every time, so a part started
  again (decision 16) serves the tree's id again. A `ui` part's
  `frames.serve` is refused (it has no files; its own frame is `{ page }`).
  The surface ↔ the broker (`ipc/extensionBroker.ts`): `frame/read`
  (`{ pageId, source, path }`, the bytes base64), `frame/message` from the
  surface, `frame/post` to it (`FrameSourceWire`, `FrameReadParams`,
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
  (`WebFramesBridge.register`, `CHANNELS.frameRegister`) before its
  iframe loads; main asks only that page (`frameRead`, answered by
  `frameAnswer` from that page alone; 45 s, then an error), and an unknown
  token is a 404. `EditorBridge.frames` and `SideBridge.frames`
  (`preload/bridge.ts`, `webFramesBridge`); `PageSurface.useFrames(bridge)`
  answers main's reads. Every answer, a refusal too, carries `frameCsp`:
  `default-src 'none'`, scripts, styles, images, fonts and media from the
  frame's own token (plus inline, `wasm-unsafe-eval`, and `data:`/`blob:`
  images and media), **`connect-src` its own token** (a visualizer fetches
  its own `.wasm`: DevHub's bytes over the mesh, not the network),
  `frame-src`, `child-src`, `worker-src`, `object-src`, `form-action`,
  `base-uri` `'none'`; `nosniff`, `Access-Control-Allow-Origin: *` (the
  frame's origin is opaque), `no-store`. Checked in Electron 43: a host-source
  `devhub-frame://<token>` matches that token alone (another token's file is
  refused). A navigation of the frame is refused by
  `sendLinksToTheBrowser`'s `will-frame-navigate` guard (`isFrameOf`: only a
  token that page registered). `editor.html`'s CSP gains
  `frame-src devhub-frame:`.
- **The frame script** (`FRAME_SCRIPT`, after the HTML's doctype, so the
  document keeps its mode, with the palette as `--devhub-canvas`,
  `--devhub-chrome`, `--devhub-surface`, `--devhub-primary`,
  `--devhub-accent`, `--devhub-accent-ink` and `color-scheme`): `devhub`
  is `{ post, onMessage }` alone; WebRTC's constructors are deleted (its
  traffic is outside CSP); the keys below. `frame.post`s before the
  document's `load` wait for it.
- **Keys** (`Frame.tsx`, `model.ts`): a frame's region is entered by `<CR>`
  on it or a click, never by being the current region, so `<Esc><Esc>`
  out of it leaves the keys on the page. In the frame, a capture listener on
  `window`, ahead of the frame's own: `<C-w>` goes back with the key
  (`PageSurface.onLeaveFrame`: the Editor gives it to the engine, the right
  area to the page); `<Esc>` is the frame's, and a second `<Esc>` with no
  other key between goes back without reaching it. Every other key the
  page would see is the frame's while it has the focus (main's chords were
  not checked with a frame focused).
- **A file that could not be had** is said over the frame ("This frame
  could not be read: …"), the broker's reason.
- **Checked in Electron** (`test/extensionHost/extension-host-under-electron.mjs`,
  XT14): a side tab's `ui` part draws a frame of its `machine` part's
  served `vis/` (the part forked under `--permission` on a real host): the
  theme's variable, `devhub` with `post`/`onMessage` alone, `parent.document`
  refused, no `RTCPeerConnection`, its own `.wasm` instantiated by
  `WebAssembly.instantiateStreaming(fetch(…))` (`application/wasm`, CORS
  from the opaque origin, `wasm-unsafe-eval`), a
  file outside the directory a 404, another token's file and a local
  server refused by CSP, an image, a beacon and a navigation to that server
  never reaching it; `frame.post` answered; `<CR>` in, keys typed in it,
  `<Esc><Esc>` and `<C-w>` out, neither the second `<Esc>` nor `<C-w>`
  reaching it. Electron's `sendInputEvent` reaches the page's main frame
  alone (the web frame is a frame of its own process), so the test types
  through DevTools' `Input.dispatchKeyEvent`, which goes to the focused
  frame as the keyboard does.
- **Left.** The theme's variables are the ones when the HTML was served: a
  theme change shows on the frame's next load. `dns-prefetch` is outside
  CSP (not checked). The Editor placement's frame keys are wired
  (`EditorController`'s `onLeaveFrame`) but checked in Electron only in the
  right area. A file goes through JSON as base64 (and a remote part's over
  the link, whose frame is 64 MiB at most).

#### As built (XT9)

- **Placements.** The views are drawn the same in the right area (the
  `side` placement, the one extension pages have by
  [decision](#the-masters-decisions) 13, checked first in Electron with a
  real `ui` part) and in an Editor's `page` window (kept working as XT6
  built it, for Editor extensions).
- **The views** (`editor/page/extensionPage/`). `CodeView.tsx` and
  `DiffView.tsx`, loaded lazily by `Page.tsx` (a right area loads Monaco
  only once it draws one), with what they share in `viewParts.tsx`: the
  Editor's Monaco read-only (`editorOptions` with folding, wrapping and the
  line highlight off, scrollbars shown), each model a `devhub-view:` URI of
  its own, made once per drawn view and given new text only when it
  changed (a part draws its whole tree often), disposed with the view.
  A `{ file }` source is **not read yet**: the region says so (`role="alert"`)
  and the part gives `{ text }` until a row reads files of the part's place.
  The language is the node's, else by the file's name (`languageForPath`,
  moved to `monaco/languageConfig.ts`), else plain text. A `codeView`'s
  `lines` shows that range, numbered from its first line (`codeText`).
- **The merged model** (`diffModel.ts`, pure): `mergeDiff(old, new)` is
  Myers' line diff (the common head and tail first), the removed lines of a
  change before the added; each `MergedLine` has `text`, `kind`
  (`same`/`removed`/`added`) and its `old`/`new` numbers. The view's line
  `n` is `lines[n - 1]`; `viewLineOf(lines, line, side)` places a part's line
  (a mark, a thread, the composer); `bothNumbers` is the gutter's label
  (Monaco's `lineNumbers` as a function), so a copy never has a number.
  XV1 moves over these lines and hands an action both numbers from them.
- **Inline**: the grounds are whole-line decorations (`devhub-view-added`,
  `devhub-view-removed`, the gutter too) in the new roles
  `diffEditor.insertedLineBackground`/`removedLineBackground`
  (`editorRoles.ts`, `themes.md`; the page properties
  `--devhub-editor-diff-inserted`/`-removed`). **Side by side**: Monaco's
  `createDiffEditor` works with `load.ts` as it is (no feature module to
  add: the diff is the editor worker's, already served), with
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
  `i` in the view (effect `compose`); its text is reported on leaving
  (`<Esc>`, a blur) as `onAction(change, { node, field })`; `<D-CR>`,
  `<C-CR>` or the submit's key submit (the text reported first), the
  cancel's key cancels, each with `{ node, field }`; its keys never reach
  Monaco's keybinding service (a native listener stops them).
- **Keys** (`model.ts`): a view region takes the keys by `<Tab>`; in it
  `<D-c>` is the effect `copy` (the mouse's selection, through
  `ExtensionPage.attachView`'s `PageView.selectedText`, to
  `PageSurface.writeClipboard`: the Editor page's `floatPorts.writeClipboard`,
  so the copy event's text agrees, or the area's bridge), `i` is `compose`,
  and every other key beeps. **Read-only Vim, the cursor, and the view's
  `actions` (bound and given `view`) are XV1's.** The right area's
  `SidePage` now takes keys in the capture phase (`onKeyDownCapture`,
  stopped), so a view's Monaco, focused by a click, never hears one.
- **The theme in both placements** (`monaco/theme.ts`, new): `THEME_NAME`
  and `wearEditorTheme` (Monaco's theme, the root's properties, the font,
  `useEditorTheme` for the views), moved out of `controller.ts`/`main.tsx`.
  `SideBridge` gains `onEditorTheme` (the same `getEditorTheme`/
  `editorThemeChanged` channels) and `writeClipboard`; main's
  `EditorHost.publishTheme` tells the right areas too
  (`EditorHostPorts.sidePages`). The area imports `monaco/theme.ts` (and so
  Monaco) once it has a side page.
- **Tests**: `diffModel.test.ts` (order, both numbers, the shortest script,
  empty sides, CRLF and the last line ending, a round trip of random texts,
  a removed line's place), `model.test.ts` (the view keys); Electron:
  `editor-under-electron.mjs` (a `codeView` with a range and a mark and an
  inline `diffView` in an Editor page: the theme's ground and diff grounds,
  both numbers, a thread under the removed line and the composer under the
  last in the UI font, the composer's draft reported, a drag and a copy with
  no numbers) and `extension-host-under-electron.mjs` (a real `ui` part in
  the runner, through the real UI host, drawing a `codeView` and a
  side-by-side `diffView` in `side.html` built by `build-side-page.mjs`,
  with a test preload: both in the theme, the inserted ground, the range's
  numbers, the marks, the thread on the new side with the sides still
  aligned under it, the composer given the keys, and a drag and `Cmd+C`
  through the area's capture listener to its bridge, with no numbers).
- **Sizing**: a view's region and Monaco's host are sized by the page
  (`flex: 1 1 0`, `overflow: hidden`), never by Monaco's own size, and a
  zone is laid out on the frame after its content resized: either way round
  Chromium says "ResizeObserver loop".
- **Left**: `{ file }` sources; a thread's `fromLine` drawn as a range;
  read-only Vim and the actions (XV1); getting back into the composer by
  keys other than `i` (XV1's). Both done: "As built (XV1)".

#### As built (XV1)

- **The mode** (`core/view/mode.ts`): `viewRegistry(builtins, actions)`
  is the built-in registry reshaped, one per set of actions (memoized by
  their JSON, as a part draws its whole tree often). Every built-in action,
  alias and operator is in one of its lists (kept, changing, dropped); one
  in none throws, so a new entry is classified when it lands. **Kept**:
  every motion and text object, `y` (and `Y`, visual `Y`), visual `*`/`#`,
  `v V <C-v> o O gv gn gN`, the scroll keys, `m`, `<C-o>` and `<C-i>`
  (not `<Tab>`, the page's), `<C-l>`, `<D-a>`, `<C-n>`/`<C-p>`, `<D-f>`.
  **Changing** entries keep their keys and shape (an operator still takes
  its motion, `r` its character, `cs` stays beside `c`) and only say
  `E21: Cannot make changes, 'modifiable' is off`, leaving visual mode; a
  changing alias (`x s S C D X <Del>`, visual `u U ~`, `<D-v>`) becomes
  such an action, never a re-fed key. **Dropped**, a beep: folds, windows,
  buffers, tabs, the language servers, macros, `:`, `<D-s>`, `<D-c>` (the
  page's) and the cursors after the first. A yank with no register named
  goes to the clipboard too (`Registers.toClipboard`): a view has no put.
- **Read-only, not a session buffer.** A view is not a `BufferEntry` (a
  right area has no session): the reserved `kind: "view"` is not added.
  Its engine is made with `createEngine({ readOnly: true })`
  (`Services.readOnly`, new), which makes `ChangeContext.modifiable` false,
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
  line selection from column 1 to the last character). Decision 12's whole
  map binds (`mode.test.ts`). Refused actions are said in the view's
  region (`ViewRefused`) and in `g?` as unavailable, with why.
- **The keys** (`model.ts`): a focused view takes every key before the
  page's count, pending keys and bindings, so counts, `g`, `z` and `]` are
  its engine's, but `<Tab>`/`<S-Tab>` (regions) and `<D-c>` (the selection
  as drawn, XT9); the toolbar's keys do not reach into a view. The new
  `PageEffect` `view` carries the key to the drawn view's `PageView.key`
  (`compose` is gone from both), which answers `done`, `beep` or `editor`:
  in an Editor `CTRL-W` and `:` with nothing pending are the Editor's
  (`isEditorKey`), so `m:` stays the engine's; `q`, no macro here, is free
  for the page's actions (decision 13). `ExtensionPage.key`
  now reports the engine's beep; `viewHelp(choices)` and `writeClipboard`
  are new; `helpQuestion(state, viewChoices)` lists a view's actions (an
  override marked "overrides Vim's e"), its kept keys, then `<D-c>`,
  `<Tab>` and the Editor's.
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
  them where `CTRL-W` is the page's. A click or drag is the engine's cursor
  or visual selection (`listenMouse`, the first cursor alone), and a press
  gives the view the page's keys (`ExtensionPage.clickView`, the model's
  `clickView`). New text from the part (a file read again) puts the cursor
  back inside it.
- **Under the view** (`viewParts.tsx`): `ViewLine`, the field `/` and `?`
  wait for (a `PAGE_INPUT`; `<CR>` searches, `<Esc>` cancels, the keys back
  to the page), else the engine's last word (`E21`, a pattern not found);
  `ViewRefused`.
- **The carets** moved from `page/editor.css` to `monaco/view.css`
  (imported by `view.ts`), so a right area draws them too; the Editor's
  hollow caret of a window without the keys stays in `editor.css`.
- **Tests**: `core/view/mode.test.ts` over the view harness
  (`core/testing/viewVim.ts`: `vim(…)` on the view registry, read-only,
  recording what it hands the page): each kept command, a changing key's
  E21 (and `rx` taking its `x`), the dropped keys' beep, an action on a free
  key and an override, a visual range, decision 12's map, one cursor;
  `viewKeys.test.ts` over Monaco under jsdom (both numbers, the side, the
  composer by `a`, the Editor's keys, `m:`, the search line);
  `model.test.ts` (the view's keys routed, `g?`).

#### As built (XT10)

UI services and UI state.

- **The messages** (`src/ipc/extensionBroker.ts`). The broker → main:
  `ext/service` (`MainServiceParams`: repository, role, the caller's
  Workspace, the member and its arguments), answered by
  `ExtensionServices.call` (`main/extensions/services.ts`, its ports wired in
  `appController.ts`). The Editor page → the broker: `ui/active`
  (`ActiveEditorWire`: file, language, version, every cursor's range, mode;
  `null` for a window with no file), sent when it differs from the last one,
  after each command and each session change. Main → the broker:
  `broker/themeChanged`.
- **The broker** (`extensionHost/broker/services.ts`). The page's current
  window is kept per Workspace and answers `ui.active`; a `ui` part's
  Workspace is the page that last activated it. A change goes to each
  `ui.onDidChangeActive` subscription (a host part's own Workspace; a `ui`
  part every Workspace's, `ActiveEditor.workspace` telling which), mapped by
  main per subscriber. A page's port closing tells `null`.
  `workspaces.onDidOpen` is told once per Workspace, when its Editor page
  first connects. A Workspace member (`workspace.terminal.run`) names its
  Workspace first: a host part's own is allowed, any other (and every `ui`
  part's) needs `workspaces`. `Broker.authorize(caller, member)` is public
  for rows that need it.
- **Main.** `ui.ask`/`input`/`pick` are DevHub's quick pick
  (`picker.ask`, title the extension's name; a dismissal answers
  `undefined`). `ui.notify` is a quiet notice (`publishCondition`, one slot
  per extension; an error stays, the others go after
  `general.notice_seconds`). `clipboard.*` is Electron's clipboard.
  `browser.open` parses the URL and refuses anything but `http`/`https`
  before `shell.openExternal`. `workspace.terminal.run` opens a window in
  the Workspace's tmux session (`openWorkspaceWindow`): `in: "machine"`
  (default) runs `argv` in the folder; `in: "toolchain"` with a container
  runs it as `docker exec -it -u … -w <folder> <id> argv…`
  (`containerRunWindow`), without one is the machine. Never a shell string.
- **Places.** For a `toolchain` part, `ui.active.file`, the Workspace's
  `folder` and the entries of `workspaces.list/get` are named by the
  container's `PathMap`; a Workspace or file outside every mount is left out
  of the list, `null` for `ui.active` and a refusal for `get`.
- **`ui.theme()`**: `kind` of the published theme and `roles`
  (`model/themes/extensionRoles.ts`): `error`, `warning`, `info`, `hint`,
  `accent` from the Editor's diagnostic and focus colours, `added` the
  string green, `removed` = `error`, `changed` = `warning`; and `font`,
  the Editor's (`family`, `size`: `[appearance] terminal_font_family` and
  `terminal_font_size`, from `appController`'s `editorFont`, the one place
  the Editor host's font port and this answer read it), so a page that
  draws code in a `frame` wears the same font as a `codeView`. No ligature
  setting exists, so none is answered.
- **`ui.onDidChangeTheme`** is told by `appController`'s
  `publishEditorLook`, the one publisher of the Editor's look: main's theme
  sink and an appearance change (a new font) both call it, with the Editor
  pages' `editorThemeChanged` (`broker/themeChanged`).
  **Left:** no Electron check of a real `ui` part calling these (the
  broker's and main's tests use fakes); the palette's notice has no
  history entry beyond the quiet notice's own.

#### As built (XT11)

Secrets, settings and storage for parts.

- **Secrets.** `BrokerExtension.secrets` is the person's `secrets = { slot =
"name" }` (names only). The broker
  (`broker/services.ts`) checks, before anything leaves it, that the slot is
  declared in the manifest, belongs to the calling part's role and is
  mapped, and otherwise refuses with the line to write (`secrets = { token =
"<name>" }` under `[extensions."o/r"]`, and `devhub --tell secrets set
<name>`). It sends main the store name; main
  (`main/extensions/secrets.ts`) reads or writes `SecretStore`. The value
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
  reads back as absent. `forget` does not touch it. A `workspace.storage`
  call for another Workspace needs `workspaces`, as every Workspace member.
- **`devhub --tell extensions list | update | forget <owner/repo>`**
  (`main/cli/tell`): `list` is the settings window's status as lines
  (version, state, enabled, newer tag, problems); `update` is `list` with
  GitHub asked again now (it never changes `version`, which is the person's
  line to edit); `forget` is `ExtensionLock.forget` and tells the broker,
  refused to an Agent. Left: the Electron check of a real part reading a
  secret (the broker's and main's tests use fakes).

#### As built (XT12)

Agents, links and the Editor's open.

- **Reach.** Every `ext/service` call carries `reach`
  (`MainServiceParams`): the Workspaces the caller may reach with Agents. A
  host part's is its own Workspace; a `ui` part's are the Workspaces it has
  a page open in (`BrokerPages.workspacesOf`).
- **`agents.beside(workspace)`** answers the Agent on screen in that
  Workspace (`agentBesideIn`, the same the review's send uses), or none; the
  Workspace must be in `reach`. **`agents.send(agent, text)`** queues the
  text as the master's words (`queueInjection`, no review sheet: the
  extension's own send is the decision, as `devhub --tell`'s), waking an idle
  Agent and waiting for a busy one's turn. It is refused unless the Agent
  belongs to a Workspace in `reach` (the Orchestrator belongs to none). A
  remote part needs the `agents.send` per-host grant (the table).
- **`links.handleFile(fn)`.** One extension holds it: a registration while
  another extension holds it is refused naming the holder (at registration,
  not at install), and a `toolchain` part may not (machine paths). Main's
  `openLinkedFile`, for a `devhub:file` link followed beside an Agent of the
  Workspace, first offers the link (`link/file`, main → the broker →
  `BrokerServices.offerFile`) to the holder (`links.file` with the
  Workspace's facts, the machine path and the line); `true` takes it, `false`
  passes it on to the built-in review/Editor routing. The holder's failure is
  the link's error. A holder whose part is not running is not asked.
- **`workspace.editor.open(file, { at, reveal })`** hands the file, at `at`,
  to the Workspace's Editor (`openForExtension`: the existence check of a
  link, `handToEditor`). `reveal: true` shows the エディタ tab with the
  focus; without it the Editor page gets the file and the tab stays as it
  is. A toolchain part's path is mapped to the machine's (refused when not
  under a mount); `split` is refused until XT15. The call is not a
  navigation move of the person's.
- **`ui.didChangeActive`** with no current window reaches a part as
  `undefined`.

#### As built (XT15)

The rest of the Editor API: a Workspace's `editor` but for `open` is the
broker's (`extensionHost/broker/editor.ts`, `BrokerEditor`), which asks the
Workspace's Editor page over its port (`editor/*` in
`ipc/extensionBroker.ts`); the page answers in `page/extensionEditor.ts`.

- **Scope.** Every `workspace.editor.*` member and `decorations.set`,
  `diagnostics.set` name their Workspace first: a part's own, else
  `workspaces` (`workspaceIn`, shared with `services.ts`).
- **Places.** A `toolchain` part's files go to the machine's through main
  (`ext/paths` → `ExtensionServices.paths`, the toolchain's `PathMap`);
  one not under a mount is refused as `open` refuses it. Files coming back
  (`documents`, `onDidChange`) are named in the part's place, and one not
  under a mount is left out. Every other role's are the machine's. A
  file named in is absolute, else refused (a relative name would resolve
  against the session's root on the page and elsewhere on the disk).
- **One version.** A document's version is the hosts' (`PageHosts.version`),
  so `documents`, `read`, `onDidChange` and now `ui.active` (`tellActive`,
  which said Monaco's `getVersionId` before) tell the counter `edit` is
  checked against; `ui.active` says `0` for a buffer the hosts do not have
  (Monaco's large-file mode). `documents` lists the file buffers the hosts
  have (read, not large); `modified` is the buffer's.
- **`read`**: the buffer's text and version; with no buffer of it, or no
  Editor page, main reads the machine's file (`workspace.editor.read` in
  `main/extensions/services.ts`, `ServicePlaces.machine`, up to
  `MAX_FILE_BYTES`), `version` absent, and only in the Workspace's folder
  (`editor.read` is "its Workspace's buffers"; a buffer the page has is
  read wherever it is).
- **`edit`**: refused with no Editor page, for a file with no buffer the
  hosts have (`E: … is not open in the Editor`), for a buffer not
  modifiable (`E21: Cannot make changes, 'modifiable' is off: <file>`), and
  for another version (`E: … changed since the edit was made (version n,
now m): nothing was changed`); then the edit applier (LS6) checks ranges
  and overlaps and makes it one undo step, the reload path's.
- **`onDidChange`**: `PageHosts`' new `documentChanged` hook, at each change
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
- **Diagnostics** (`diagnostics.set`): LS2's `ExtensionDiagnostics.set`,
  now keyed by extension and source, so two extensions' sources of one
  name do not replace each other.
- **Kept by the broker** (decision 16: the hosts are up before any Editor
  page): the latest decorations and diagnostics per Workspace, extension,
  name and file are given to each Editor page of the Workspace as it
  attaches (a reload, `:restart`, a page made later); an extension
  configured away has its own cleared. The page drops every extension's
  decorations, diagnostics and list ids at each new end to the UI host
  (`ExtensionEditor.connect`, `ExtensionDiagnostics.clear`), so a UI host
  started again leaves nothing its broker does not know. `tellActive` runs
  after `syncHosts` and at each change the hosts are sent, so `ui.active`'s
  version is never behind.
- **`listBuffer(title, text, { language, follow })`**: a `list` buffer
  (`ListContent` gains `language` and `follow`) in a split below the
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
- **Tests.** `broker/editor.test.ts` (each member through a fake part, a
  fake page and a fake main: a version refused, a toolchain's paths in and
  out, no Editor page, kept marks given to a later page and cleared, a
  change told per subscriber, a list appended to and another extension's
  refused), `broker.test.ts` (a buffer read through the real broker; an
  edit refused without `editor.write`), `page/extensionEditor.test.ts`,
  `hosts.test.ts` (the change hook), `opens.test.ts` (split),
  `main/extensions/services.test.ts` (split, the disk read, `paths`).
  Not checked in Electron here: the decorations' drawing and a following
  window.

#### As built (file kinds and `when`)

An extension's page and palette entries are shown only in a Workspace that
warrants them: a Swagger viewer's tab only where there is an OpenAPI file.
What is shown is a function of the files now, recomputed as they change, not
a check at start.

- **Prior art.** VS Code's `workspaceContains:` decides by a glob without
  running the extension (taken), but once, at start, and is never undone
  (not taken: a file deleted later leaves the view). Its `when` clauses name
  a contribution's condition (taken, as `when`), but as a string expression
  over context keys that extensions set (`setContext`): a second grammar,
  and state with no owner (not taken). A predicate the extension computes
  would start a part (~49 MB) in every Workspace to decide it is not needed,
  each walking and watching the tree itself, and a crash would hide its page.
- **The manifest** (`ipc/extensionManifest.ts`). `files` names file kinds:
  `"openapi": { "glob": ["**/*.yaml", "**/*.json"], "keys": ["openapi",
"swagger"] }`. The globs use the LSP grammar (`globRegex`), relative to
  the Workspace's folder. `keys` is optional: one of them must be a
  top-level key of the file. `page.when` and `command.palette[].when` are
  `{ "workspaceHas": "<kind>" }`, which holds while the Workspace has a file
  of that kind. A kind not declared is refused at install. `when` is an
  object so that more predicates can be added as keys. `apiVersion` stays 1;
  a DevHub without this refuses `files` as an unknown key.
- **The key test** (`extensionHost/files/keys.ts`). It takes no regular
  expression from a manifest, because it runs in DevHub's host on every
  machine. A file is tested only when a glob matches it, only when it is at
  most 4 MiB, and only in its first 8 KiB. JSON (a head starting with `{`):
  the keys at depth 1, by a small tokenizer; a key past the head is not
  seen. YAML: a line starting at column 0 with the key, bare or quoted, and
  `:`.
- **The tracker** (`extensionHost/files/tracker.ts`, `FileKindTracker`), in
  the machine host (where the files are; up while the Workspace is open,
  decision 16). It runs no extension code. It subscribes to `watchRoot` for the
  Workspace's folder: the root watcher LSP servers share in that process. It
  shares one only with a server rooted at the folder itself (a server's root
  is where its `root_markers` are, and a toolchain host in a container is
  another process). Otherwise it is a watcher of its own, which on Linux is one
  inotify watch per directory not left out. That is made only while an
  enabled extension declares a kind. It then walks the folder once, asynchronously, pruning
  `EXCLUDED`, so a file under `dist`, `build`, `node_modules` and the like is
  not seen. Changes seen during a walk are applied after it. A change is
  `stat`ed: a file is tested again; a path gone drops every path under it; a
  created directory is walked here, in both watcher modes (macOS's native
  watch says a directory moved in as one event). `RootSubscriber` gained
  `overflowed()`: a batch that dropped changes past `MAX_PENDING` makes the
  tracker walk again. A walk past 200 000 entries, a directory that cannot be
  read, and a file that cannot be tested are said in the host's log.
- **The wire** (`ipc/extensionFiles.ts`; `EXTENSION_HOST_PROTOCOL` 5).
  `HostConfiguration.files` gives a machine host the enabled extensions'
  kinds (`fileKindsWire`). `host/files/configure` gives them again when
  the extensions change (`ExtensionHosts.reconfigure`). `host/files`, from
  the host to main, is the whole state after the first walk and after each
  batch that moved it: per kind, the count and up to 1 000 paths. It is level,
  not deltas, so one late message is made good by the next.
- **Main** (`ExtensionHostsPorts.files`, `AppController.workspaceFiles`). It
  keeps each Workspace's last report (`factsOf`), dropped when the Workspace
  closes. A host that disconnects keeps its last report, so a dropped SSH link
  does not hide the page being read. `whenHolds` decides:
  - The right area's tabs are per Workspace (`BrowserHostPorts.sidePages(workspaceId)`),
    published again when its facts move. The area opens only the pages it
    shows, so a hidden page does not activate its `ui` part from there. A
    stored `side_tab` naming a hidden page draws ターミナル and is kept, so
    the page is in front again when it comes back. A hidden page is not "a
    tab whose extension is gone".
  - The palette's `Page:` rows and an extension's entries are listed only
    where their `when` holds for the Workspace in view.
  - `show_page:<repo>` on a hidden page says why, as an error.
  - The stored tab is mapped in the right area's wire only
    (`BrowserHostPorts.sideTab`). The model still holds `page:X`, so the
    ターミナル chord's toggle and the terminal's "open" fact
    (`model.sideTab(…) === "terminal"`) read the stored tab while ターミナル
    is drawn in its place (Left).
  - **Unknown is hidden.** Before a Workspace's first report, its `when`s do
    not hold, so the person sees nothing rather than a tab that comes and
    goes.
- **Per file.** Whether an action applies to the active file is the part's
  decision (`ui.active`, `ui.onDidChangeActive`): main, which builds the
  palette, does not know the Editor's active file.
- **Tests.** `files/keys.test.ts`; `files/tracker.test.ts` (real
  directories, a watcher the test drives: the walk and pruning, a file
  created, changed and deleted, a directory moved as one event, overflow,
  changes during a walk, the size bound, the ceiling, configuring again);
  `extensionManifest.test.ts` ("file kinds and when"); `extensionFiles.test.ts`;
  `hosts.test.ts` ("file kinds").
- **Left.** `files:<kind>` as an activation event (VS Code's
  `workspaceContains`, level-triggered) and `workspace.files(kind)` for parts
  (the tracker already has the paths) are additive when an extension needs
  them. An Electron check of a tab coming and going with a file. An `editor`
  page's `when` is checked by `show_page` and the palette; the Editor's own
  page list is not filtered. The Settings window does not show a kind's
  state.

#### Secrets

`secrets.get(slot)` works only for a declared slot, only in the part the
manifest names for it, with a settings mapping to a store name, and, for
a remote part, a per-host `secrets` grant. The value goes from main
(`SecretStore.get`) through the broker to that part's host and process
over their private channels. It never goes to a page, an argv, an
environment variable DevHub sets or a log. `secrets.set` writes through
main to the mapped name.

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
  Copilot is placed so ([Copilot](#copilot)).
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

## The Review extension: the API's proving ground

The first extension carved out is today's レビュー tab (`review.md`;
`shell/side/ReviewTab.tsx`, `main/review/reviewHost.ts`,
`model/review.ts`), before Pahcer and Docker. It is moved onto the
extension API whole, and the in-tree tab is then removed: there is no
coexistence. It is the API's proving ground: it uses only `@devhub/api`,
so whatever it needs and the API lacks is found first, by DevHub's own
feature, and the XT tasks it needs come first ([`editor-tasks.md`](editor-tasks.md),
"Extensions").

**Where it lives** ([decision](#the-masters-decisions) 11): in
**`statiolake/review-relay`**, so that the code that can share its core
logic does. That repository becomes Review Relay's one home: one core and
its front-ends, released from one tag, the shape of Pahcer UI's
([Re-made extensions](#re-made-extensions)). It is **not bundled** with
DevHub ([decision](#the-masters-decisions) 18): the person's settings name
`statiolake/review-relay` at a release, and it is installed, asked about
and updated like every extension.

**What the master's repositories hold today** (read on 2026-11-30):

- `statiolake/review-relay`: the standalone viewer, one Go binary (the
  window is cgo; built with `CGO_ENABLED=0` it serves a browser and the
  agent CLI). Its core is already front-end-independent and is most of
  what the レビュー tab reimplements in TypeScript: `internal/workspace`
  runs `git diff` with the person's arguments (the right side the work
  tree, `comparesWithWorkTree`), lists untracked files, finds the base
  branch (`--branch`, `DetectBaseBranch`), parses a unified diff into the
  whole file with its change in place (`ParseUnified`, `View`) and
  compares a snapshot with now (`SinceView`); `internal/server/marks.go`
  keeps "reviewed" marks per diff with a snapshot of each file, unticks a
  file whose content moved and ticks it again when the content comes
  back; `internal/review` is the comment threads and their store;
  `internal/cli` the agent CLI.
- `statiolake/vscode-review-relay`: "one core, thin frontends"
  (`docs/architecture.md` there): a comments-only Go core taken from
  review-relay's (`cmd/review-relay`, `internal/{review,server,session,host,attach,cli}`,
  no cgo, committed prebuilt in `bin/<os>-<arch>/`), the VS Code
  extension (`src/`) and the Neovim plugin (`lua/`, `plugin/`), both
  speaking to the core through `review-relay attach` (JSON lines over a
  child's stdio).
- `statiolake/review-relay-ui.devhub`: the plugin's composer drawn as a
  native composer by devhub.nvim's `gui.frame`, inside the Neovim DevHub
  used to host. DevHub hosts no Neovim any more (`editor.md`), so it has
  nothing left to draw in: obsolete.

**The one home.** `statiolake/review-relay` holds:

| Directory                                                                            | What                                                                                                                                                                                                                                                                                                                                                     |
| ------------------------------------------------------------------------------------ | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| the core (Go, today's `internal/`, no cgo)                                           | the diff of a scope against the work tree, untracked files, statuses, a file's view with both line numbers, marks with snapshots and changed since, the comment threads and their store, the agent CLI, and the stdio boundary (`review-relay attach`, JSON lines) every front-end uses; vscode-review-relay's comments-only core is merged back into it |
| the viewer (today's `main.go`, `window_*.go`, `internal/{app,macapp,server/assets}`) | the standalone window, a front-end of the core like the others                                                                                                                                                                                                                                                                                           |
| `vscode/`                                                                            | the VS Code extension, moved from vscode-review-relay                                                                                                                                                                                                                                                                                                    |
| `nvim/`                                                                              | the Neovim plugin, moved from vscode-review-relay as it is. Whether it stays maintained is the master's: his dotfiles load it only inside DevHub's GUI (`cond = env.is_devhub_gui`), which is gone, so today it runs nowhere; its plain-text drawing for a terminal Neovim is what is left                                                               |
| `devhub/`                                                                            | the DevHub extension: a `machine` part running the core on the Workspace's machine, and a `ui` part, the page, drawing the file through `diffView`/`codeView`                                                                                                                                                                                            |

How the core's two lineages become one (the stores, what the viewer and
the editors share) is that repository's design, the master's; DevHub's
front-end needs only what the table names. Merging vscode-review-relay in,
then archiving it (the Marketplace id stays), and archiving
`review-relay-ui.devhub`, are the master's acts on GitHub.

**What moves from DevHub into the core.** Everything of the レビュー tab
that is about the repository and not about DevHub, written once in Go and
used by every front-end:

- the **scopes** as diff arguments: ブランチ is `--branch` (one rule for
  the base, the core's: the default branch of `upstream` or `origin`,
  else a local `main` or `master`, named in the toolbar; the tab's
  `origin/HEAD` rule goes), 未コミット is `HEAD`, 指定 `X` is `X` and
  `X...` is `--merge-base X`. The right side is always the work tree, the
  core's rule too, so `X..Y` is refused there, once;
- the **changed files**: `git diff --name-status`, renames and copies with
  the old path, untracked files as added (today `model/review.ts`'s pure
  parsing and `main/review/reviewHost.ts`'s git calls);
- a **file's view**: every line, its change drawn in place, both line
  numbers, and an unchanged file as it is;
- **viewed marks** per diff, their **snapshots**, **changed since viewed**
  (the snapshot against now, and which lines of the whole diff changed
  since, the `•` column), a file viewed again when its content comes
  back, a mark kept for a file that leaves the diff. The core's marks
  become the one implementation: snapshots kept outside the work tree on
  the Workspace's machine, beside the core's other state, not under
  `refs/devhub-review/<id>`. RV4 converts each old mark once (its blob
  read from the ref into the core's marks) and deletes the ref.

**What stays DevHub's**, in `devhub/`: the page, its keys, the
composers, two-way navigation with the Editor, following the folder and
`HEAD` while the page is shown (`std/watch`), and the comments. DevHub's
comments are messages to the Agent beside the area — pending and sent
together, or single, and `?` questions, sent with `agents.send` — not
threads an agent reads and answers in the core's store, so they stay the
front-end's, in `workspace.storage`. (Whether the core's threads should
also carry a DevHub review, for `review-relay comments list`, is a later
question, not this design's.)

**Release and pinning.** One tag of `statiolake/review-relay` releases
everything: the core's binaries, the viewer, the VSIX, and
`devhub-extension.tgz` (the manifest, the `machine` and `ui` bundles, and
the core prebuilt for darwin and linux on amd64 and arm64, so a host
needs no Go). `devhub/` takes `@devhub/api` from this repository at a
DevHub tag ([decision](#the-masters-decisions) 6), and its `apiVersion`
is the one DevHub supports. The person's settings name it (`[extensions."statiolake/review-relay"]`,
`version` the release's tag); DevHub downloads that release's asset with
their `gh`, locks the sha256, asks the capabilities question once per
version and lists them in `:ext info`, as for any extension. It goes
through the manifest, the broker and the call log, and a purity test in
`devhub/` holds it to `@devhub/api` (no `electron`, nothing of DevHub's
`main/` or `model/`). Lockstep, the cost of the move: one API version and
no shims, so a DevHub change to an API the extension uses lands with a
review-relay release built against it, and the person moves `version`
(the settings window's Update) when they take it; an `apiVersion` that is
not DevHub's is refused at install.

**The in-tree tab goes** once the extension does everything
`review.md` says (RV4): `shell/side/ReviewTab.tsx`, `main/review/*`, what
is left of `model/review.ts` and the side pieces are removed, there is no
coexistence, and `<userData>/review.json` is converted once.

### What it needs from the API

These are the first XT tasks, in `editor-tasks.md`'s order:

| Piece                                                                        | Task |
| ---------------------------------------------------------------------------- | ---- |
| the manifest, `@devhub/api`'s types, capabilities                            | XT1  |
| `std/exec`, `std/watch`, `std/log`                                           | XS1  |
| `std/pages` (the file list as tree or paths)                                 | XS2  |
| install (a release named in settings, locked by sha256, delivered by digest) | XT2  |
| parts, the broker, the call log                                              | XT3  |
| the UI part runner (its `ui` part)                                           | XT4  |
| Review's palette entry                                                       | XT5  |
| the `side` placement and badge; `onDidShow`/`onDidHide`                      | XT6  |
| `list`, `toolbar`, `empty`                                                   | XT7  |
| `form` (the composer, the revision field)                                    | XT8  |
| `diffView`, `codeView`                                                       | XT9  |
| the engine's read-only view mode                                             | XV1  |
| `ui.active`, `ui.ask`, `clipboard.write`                                     | XT10 |
| `workspace.storage`                                                          | XT11 |
| `agents.beside`/`send`, `links.handleFile`, `editor.open … reveal`           | XT12 |

### What it keeps

Everything `review.md` describes, behaviour unchanged unless said here:
the scopes (ブランチ, 未コミット, 指定 with `X` and `X...`, recent
revisions), tree or paths (`t`), statuses, the whole file with its change
drawn in place, viewed marks with snapshots under `refs/devhub-review/<id>`,
changed since viewed (`•`, `s`), 未確認のみ (`u`), 確認済みを消去 (`X`),
refreshing while shown, pending and single comments, `?` questions,
sending to the Agent beside the area, the keys, and the person's chord for `show_page:statiolake/review-relay`.

### Its parts

- **`machine`**: runs the core on the Workspace's machine, the build of
  that machine's platform from the extension's own directory, over its
  stdio boundary: the scope's files, a file's view, the marks and the
  changed-since comparison come from it (the core runs git), and it
  follows the folder and `HEAD` with `std/watch`, asking the core again.
  It runs where the files are, so an SSH Workspace is watched natively
  there, with the place's cadence poll only where `fs.watch` gives
  nothing. Capabilities: none (as built, RV1). `node`: `exec` the core
  of each platform, `${extension}/bin/<os>-<arch>/review-relay`,
  `fs.read: ["${root}", "${git}"]`.
- **`ui`**: the page in the `side` placement (title レビュー, no chord,
  the badge the number still to view), the composers, and sending.
  Capabilities: `page`, `ui.read`, `ui.ask`, `clipboard.write`, `links`,
  `agents.send`, `editor.write` (for `open … reveal`).
- **State.** Comments, the scope, the revisions and the toggles are
  kept in `workspace.storage` (per folder and machine, on this Mac), as
  `review.json` keeps them today; the marks are the core's, on the
  machine. RV4 converts `<userData>/review.json` into that storage, and
  its marks and `refs/devhub-review/<id>` into the core's, once, at the
  version that removes the tab, as a state-file version bump is
  converted, and deletes both.
- **Texts.** `review_comment`, `review_submitted` and `review_question`
  move from `[orchestrator.texts]` to the extension's settings; the old
  keys become a settings diagnostic naming the new place.

### The code is a `diffView`

The file is drawn by the page API's `diffView`, inline ([Code in a
page](#code-in-a-page)): DevHub's renderer with the Editor's Monaco
bundle, theme and font (editor.md decision 9's look), never a Monaco of the
extension's. The old side is the base's blob (or the snapshot, for
changed since viewed), the new side the work tree; an unchanged file is a
`codeView`. The `•` column, both line numbers, comment threads and the
composer are the component's.

**Keys.** The file list keeps today's keys (it is a `list`, not the
engine). In the file, the view is read-only Vim: motions, `/` search,
`gg`/`G`, visual select and `y`, marks. A range to comment on is a visual
selection (`V` and a motion, or Shift and the arrows), and `<Esc>` drops
it, which replaces today's `J`/`K`. Review's actions in the file take the
keys the view mode leaves free, and override a few
([decision](#the-masters-decisions) 12). Today's keys that are not Vim's
read-only commands stay: `c` comment (the line, or the visual
selection), `S` submit, `s` changes since viewed or all, `u` only those
to view, `X` clear the marks, `r` read again. The rest:

- `e` open in the Editor and `?` question **override** Vim's `e` and
  `?` in the view (`ge`/`E` and `/` with `N` remain), since both are the
  master's keys;
- `<Space>` viewed overrides the `<Space>` motion (`l` remains);
- `]c`/`[c` the next and previous change, Vim's own diff-mode keys,
  replace `]`/`[`;
- `]f`/`[f` the next and previous file replace `n`/`p` (`n` stays Vim's
  search; Vim's `]f`/`[f` are deprecated aliases of `gf`);
- `x` viewed and next replaces `v`, which stays visual;
- `t` tree or paths moves to the file list and the toolbar (`t` stays
  Vim's motion in the file).

`g?` in the view lists them, the overrides marked.

### Two-way navigation with the Editor

- **Review → Editor.** `e` (エディタで開く) in the file opens it in the
  Workspace's Editor at the cursor's line (the new side's number; on a
  deleted line, the next line that exists), and `e` on a file row at the
  first change. Both show the エディタ tab where the review is (beside the
  same Agent, or in the Workspace's own view)
  (`editor.open(file, { at, reveal: true })`).
- **Editor → Review.** The palette's "Review: Open Current File", and `Cmd+Q Cmd+R` pressed in the Editor, show the review of
  the current buffer's file at the cursor's line (`ui.active()`). The
  file is opened in the diff shown (ブランチ, 未コミット or 指定), and a
  file with no change in it is drawn as it is, as today. An unsaved
  buffer's line is taken as it is, and the review says the buffer is
  modified, since the review reads the disk.
- **Positions are kept both ways.** The review keeps its file, line and
  range when the Editor is shown, and the Editor keeps its cursor when the
  review is. Going across moves only the side gone to; `Cmd+Q Cmd+R` from
  the review back to the Agent, and from the Agent to the review, keep
  today's meaning.
- **File links.** A file link beside one of the Workspace's Agents opens
  in the review at that line, as today, through `links.handleFile`.

## WASM: not now, but not precluded

The question was whether parts should be WASM modules (WASI, the
component model) rather than Node processes, for a real sandbox.

**The analysis.**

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
  opaque-origin iframes.

**The decision** ([decision](#the-masters-decisions) 9):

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
  and nothing else changes. (As built, XT4: from bytes the bundle carries, since the
  Worker cannot `fetch` its own `dist/*.wasm`.)

## Copilot

Copilot is one extension, `statiolake/copilot.devhub` (new), in a
repository of its own. It uses only what
`@github/copilot-language-server`'s README documents (checked at 1.575.0,
MIT).

- **One part, `ui`**, and its server runs on this Mac. The README asks of
  a client only the LSP's text document synchronization
  (`textDocument/didOpen`, `didChange` and `didClose`, "required, using
  incremental sync"), `textDocument/didFocus`, and the requests below;
  it documents no need for the files themselves. So the server needs the
  document text, which the Editor already sends over the RPC, and the
  network to GitHub, which the Mac has. Placed on the Mac:
  - the sign-in exists once, on the Mac, and no token goes to an SSH host
    or a container ([Third-party credentials](#third-party-credentials));
  - a container needs no network to GitHub, and an SSH host no Node for
    it;
  - the part itself stays a sandboxed Worker: the server is declared in
    its manifest and started by the UI host, which the approval shows as
    `host.exec` with its command.
- **The server.** The release vendors the pinned npm package's `dist/`
  under `server/` ("it is necessary to retain the entire `dist` directory
  contents"), run as `dist/language-server.js --stdio` on Electron as Node
  (`nodeProgram()` on this Mac; the README says Node ≥ 20.8, but 1.576.0's
  `language-server.js` refuses below 22.13; Electron 43 has 24.21). Nothing
  downloads while DevHub runs. Its `languages` are `["*"]`. It feeds
  `inlineCompletion` to `LanguageFeatures`, merged by the page with the
  other hosts' providers.
- **Document sync from the Editor.** The UI host's LSP client receives
  `doc/*` from every Editor page over its port. URIs are the machine's
  paths as the Editor has them (no `PathMap`: the server never opens
  them). Large-file, `list` and `page` buffers are left out, as for every
  server.
- **`workspaceFolders`.** The README calls them "optional but highly
  recommended as they greatly improve the quality of suggestions", which
  suggests the server may read files under them. For an SSH Workspace that
  folder does not exist on the Mac. They are sent as the Workspace's
  folder URI; whether the server reads the folder, and that an absent
  folder costs only quality and raises no error, is CP2's check.
  **Checked (CP2, 1.576.0, signed out):** an `initialize` naming a folder
  that does not exist raises no error, in its answer, its log or a
  message; the server goes on to its status as with a real folder. Whether
  it reads files under a folder that exists could not be seen signed out
  (it asks for no completion), so it is taken as the README says: quality
  only.
- **Initialize.** `initializationOptions.editorInfo` and
  `editorPluginInfo` name DevHub and the extension honestly, never VS
  Code or copilot.vim.
  - The proxy and enterprise URI go in `workspace/didChangeConfiguration`,
    from the extension's settings.
  - `textDocument/didFocus` goes when the current window's buffer changes.
- **Sign-in.** `signIn` returns `userCode` and the command
  `github.copilot.finishDeviceFlow`. The page shows the code (`y` copies
  it) and a Sign in button that runs the command
  (`workspace/executeCommand`). The server's `window/showDocument` opens
  the browser (without it, the README says, the server opens the URL
  natively, `/usr/bin/open` on macOS, which also works on this Mac). Sign
  out is `signOut`.
- **Status.** `didChangeStatus` (`Normal`, `Error`, `Warning`,
  `Inactive`, `busy`, and an optional `command`) is a status item and the
  page. `window/showMessageRequest` is answered, since the README calls it
  "essential … for account and billing".
- **Ghost text.**
  - In insert mode, with one cursor, 75 ms after typing stops, the page
    asks `textDocument/inlineCompletion` (with `textDocument.version` and
    `formattingOptions`). It shows the first item through Monaco's inline
    completions feature (`features/inlineCompletions/register.js` in
    `monaco/load.ts`, its options set so it brings no keys), and sends
    `didShowCompletion`.
  - `<Tab>` accepts, and then runs the item's `command` (acceptance
    telemetry, per the README).
  - `<D-Right>` accepts a word and sends `didPartiallyAcceptCompletion`
    with `acceptedLength` from the start of `insertText`, as defined
    there.
  - `<M-]>`/`<D-]>` and `<M-[>`/`<D-[>` cycle, and `<C-]>` dismisses.
  - A new request supersedes the last one (the server's cancel-previous
    rule). `<Esc>`, a move or a mode change sends `$/cancelRequest`
    ("strongly encouraged to eagerly cancel").
  - Next Edit Suggestions and panel completions are not in phase 2.

**As built (CP1).** Ghost text in DevHub (`insert/inline.ts`,
`page/inline.ts`, `inlineInternals` in `monaco/load.ts`):

- **The port changed** (`core/languageFeatures.ts`):
  `InlineSuggestions.accept(part)` answers the `AcceptedItem` it typed (as
  `CompletionMenu.accept` does), or `undefined`. `inlineCompletion` is a
  request feature now (`Requests.inlineCompletion`, at `{ pos, invoked,
tabSize, insertSpaces }`, answering `InlineCompletions { items:
InlineItem[] }`: `insertText`, `range?`, `command?`, `filterText?`,
  `source` (the item as the server sent it) and `server`, set by the
  page's hosts). `HookContext` gained `inline` (as shown, even while keys
  are fed).
- **The core** (`insert/inline.ts`): a character or IME commit a person
  typed in insert mode, with one cursor and a server providing
  `inlineCompletion`, calls `request()`; a macro, `:normal` and `.` ask
  nothing. `<Tab>` (`insert/basic.ts`) accepts all of it, `<D-Right>` a
  word; `<M-]>` `<D-]>` and `<M-[>` `<D-[>` cycle (asking when none is
  shown; without a server, `E: no language server for rust provides
inline completion`); `<C-]>` dismisses. Accepting a line is on the port,
  on no key. A move (an input that moved the primary cursor without
  typing), a second cursor and leaving insert mode dismiss it (a buffer
  state `inline.at` remembers where it was asked). Accepted text is
  logged by LS10's `acceptedLog`, so `.` types it again without asking;
  the keys that only cycle or dismiss, and a `<D-Right>` with nothing
  shown, are logged as nothing. With keys fed or `.` replaying the port
  reads as hidden, so a replayed `<Tab>` is a tab; the replay's `<Esc>`
  still dismisses what the page shows.
- **The page** (`page/inline.ts`): `registerInline` is the page's one
  inline completions provider for every language, asking the model's
  buffer's `LanguageFeatures` (`hosts.ts` merges every server's items,
  `MERGE.inlineCompletion = "inline"`) with how it was asked (Monaco's
  explicit trigger or a cycle: `invoked`) and the model's indent options.
  `debounceDelayMs` is `DEBOUNCE_MS` (75); Monaco's cancel is
  `$/cancelRequest`, so a new request supersedes the last; a server's error
  is said as `E: <server>: <message>`. `inlineSuggest.enabled` stays off:
  Monaco asks nothing and takes no key itself. `windowInline` drives its
  controller's model (`inlineInternals`: `trigger`, `accept`,
  `acceptNextWord`, `acceptNextLine`, `next`, `previous`, `stop`), whose
  accepts edit at once, inside the key's engine call; the text it typed is
  read from the model's change at the cursor (an item's other edits are
  not typed again by `.`). A whole accept runs the item's `command` in its
  server (`executeCommand`).
- **The provider's events** (`handleItemDidShow`,
  `handlePartialAccept`) go back to the server that gave the item:
  `PageHosts.inlineEvent(doc, server, event)` sends `lsp/inline` (`{ doc,
server, kind: "shown" | "partiallyAccepted", item, acceptedLength? }`)
  to the host running it, whose LSP client tells the server's extension's
  parts that listen (`LanguageServer.tellParts`) as the notifications
  `LSP_INLINE_EVENTS` names: `devhub/inlineCompletion/didShow` and
  `devhub/inlineCompletion/didPartiallyAccept`, with `{ item,
acceptedLength? }` (Monaco's accepted length, from the start of the
  item's `insertText`). DevHub sends nothing to the server itself: CP2's
  part sends Copilot's `textDocument/didShowCompletion` and
  `didPartiallyAcceptCompletion` from them (it lists both methods in its
  `notifications` hooks).
- **The LSP client** (`extensionHost/lsp/convert.ts`): the capability
  `textDocument.inlineCompletion`; the request carries
  `textDocument.version` (`requestParams`' new `version`), `context.triggerKind`
  (1 invoked, 2 automatic) and `formattingOptions`; the answer, a list or
  an array, is refused when an item's text is a snippet.
- **Monaco's unhandled cancellations** (checked in the Electron test):
  the inline completions controller's accessibility signal
  (`playAccessibilitySignalAndReadSuggestion`) waits `timeout(50, token)`
  on a token the suggestion's next change cancels, in a callback whose
  promise nobody awaits. Two ghost text changes within 50 ms (shown, then
  accepted or replaced) reject with Monaco's `CancellationError`
  unhandled, which VS Code's `onUnexpectedError` drops and DevHub's root
  failure handler would say. The page drops exactly those
  (`ignoreMonacoCancellations`, `isMonacoCancellation` in `monaco/load.ts`:
  Monaco's `isCancellationError`), registered before the root handler;
  every other rejection still reaches it.
- **Left**: `debounce_ms` and `enabled_languages` are CP2's settings; the
  page's debounce is the fixed 75 ms until CP2 needs it set.
- **Settings and commands.** `enabled_languages` and `debounce_ms`.
  `:Copilot` toggles it for the buffer, and `:Copilot
status|signin|signout` do what they say.
- **The token.** The server keeps its own sign-in, the stated exception.
  The README documents neither where it keeps the token nor a way to
  supply one, so no path is named here, and DevHub never reads it.

**As built (CP2).** The extension is `statiolake/copilot.devhub`'s first slice
(its `docs/design.md`); DevHub gained three things a part asked for, none
of them Copilot's:

- **A server's options in the manifest** (`initializationOptions`,
  `settings`, `${devhub.version}`, `${extension.version}`: the manifest
  notes above). Copilot's: `editorInfo { name: "DevHub", version:
"${devhub.version}" }`, `editorPluginInfo { name: "copilot.devhub",
version: "${extension.version}" }`; `http.proxyStrictSSL` as the base
  settings, the part's `send` hook adding `http.proxy` and
  `github-enterprise.uri` from its settings, and the part sending
  `workspace/didChangeConfiguration` again when they change.
- **A web page a server shows** opens in the Workspace's browser
  (`window/showDocument` in [What the client does](#what-the-client-does)):
  Copilot's sign-in page.
- **A part's word on its own server**: `ctx.languages.setStatus(server,
status | undefined)` (`ServerStatus { text, tone?: "info" | "warning" |
"error", detail?, serving? }`; the API's `languages.setStatus`, notify,
  `languages`; `EXTENSION_HOST_PROTOCOL` 4). The broker keeps it for the
  part (`broker/languages.ts`) and drops it when the part ends; the host's
  client (`LspPartHooks.status`) puts it in `LspServerInfo.status`, so the
  Editor's language item says `copilot: You are not signed into GitHub.`
  (its tone the item's colour, `data-tone`; the detail in its tooltip).
  `serving: false` withholds the server's features from the page
  (`lsp/provides` with none) while it is running: signed out, the page
  asks no ghost text rather than say `E: copilot: Not authenticated` at
  each key. Tested by `client.test.ts` ("a part's word on its server"),
  `broker.test.ts` and `hosts.test.ts`.

The part: `didChangeStatus` → `setStatus` (`Error` withholds), sign-in by
`signIn` and `workspace/executeCommand` of its command (the code on the
clipboard and on the page, the command not awaited by `:Copilot signin`,
which would hold the Editor's keys), `signOut`, `didFocus` from
`onDidChangeActive`, `didShowCompletion`/`didPartiallyAcceptCompletion`
from `LSP_INLINE_EVENTS`, its page (`:Copilot`). `showMessageRequest` is
DevHub's (`lsp/ask`). Tested against a fake server speaking the README's
messages, and against the real one, signed out, on request.

Not built: `debounce_ms` and `enabled_languages` (the page's debounce
stays 75 ms; a part can withhold its server only as a whole, not per
language or buffer), so `:Copilot` alone opens the page instead of
toggling the buffer; `busy` is not shown. Before the first document opens
the server is not running and a sign-in is refused, said.

## Re-made extensions

**One repository per extension** ([decision](#the-masters-decisions) 6).
Where a VS Code version exists, it is read for what the tool does, not
for code to share: the VS Code and DevHub versions are far apart (a
`vscode` API against `@devhub/api`, webviews against page components), and
forcing one core on both would bend each to the other. What DevHub
extensions share lives in DevHub's standard library instead ([The
standard library](#the-standard-library)).

Pahcer and Review are the exceptions the master named: each has a logic
core that already stands apart from its editors (Pahcer's `domain/`,
`application/` and the `infrastructure/` adapters; Review Relay's Go
core) and is shared. So:

| Extension         | Repository                                                                                         | Shape                                                                                                                                                                                                                                      |
| ----------------- | -------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| Docker Containers | `statiolake/docker.devhub` (new)                                                                   | the DevHub extension alone, on `std/docker`; `statiolake/vscode-docker-container` read as a reference                                                                                                                                      |
| Pahcer UI         | `statiolake/pahcer-ui` (renamed from `statiolake/vscode-pahcer-ui`; GitHub redirects the old name) | a pnpm workspace: `core/`, `vscode/`, `devhub/`, released from one tag as a VSIX and `devhub-extension.tgz`                                                                                                                                |
| Review            | `statiolake/review-relay`                                                                          | Review Relay's one home: the Go core, the viewer, `vscode/`, `nvim/`, `devhub/`, released from one tag; named in the person's settings at a release, never bundled ([The Review extension](#the-review-extension-the-apis-proving-ground)) |
| Copilot           | `statiolake/copilot.devhub` (new)                                                                  | the DevHub extension alone ([Copilot](#copilot))                                                                                                                                                                                           |

The Lua `docker-container.devhub` is replaced, not ported, and archived;
what it learnt is kept below. Renaming `vscode-pahcer-ui` and archiving
`docker-container.devhub` are the master's acts on GitHub (PH1 and DK3
say when).

### Docker Containers (`statiolake/docker.devhub`)

The logic is written again on `std/docker` (the docker and Compose
client of the standard library) and `std/exec`. The VS Code version's
`dockerCli.ts`, `busy.ts`, `resources.ts`, `refreshScheduler.ts` and
`tree.ts` are the reference for what to call, what to group and what to
disable when, not code to import. The extension has two parts:

- **`machine`**: the `docker` calls, on the machine's Docker: the Docker
  beside the Workspace's files, which is also the Docker its containers
  run on ([decision](#the-masters-decisions) 3).
- **`ui`**: the page.

The one page is docker-container.devhub's tree, as components:

| VS Code                                                     | DevHub page                                                                                                                               |
| ----------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------- |
| Views: Running, Exited / Created, Resources                 | one `list`, three sticky `sections` (Running, Inactive, Resources with totals and reclaimable)                                            |
| Items grouped by Compose project, icons by state, tooltips  | rows grouped by project; `icon` + `tone`; image and status as `description`; ID, ports and compose files on the focused row's detail line |
| `view/item/context` menus, disabled items                   | the row's `menu` (`m`, `<S-F10>`), disabled entries with the reason                                                                       |
| Title actions                                               | the `toolbar`, `R`, `gp`                                                                                                                  |
| Start, Stop, Restart, Rebuild, Down, Down -v, Remove, Prune | row `actions` `S` `s` `r` `B` `d` `D` `X` `p` `P` (the `.devhub` plugin's keys); destructive ones through `ui.ask`                        |
| Logs (`TextDocumentContentProvider`)                        | `editor.listBuffer(…, { follow: true })` on `docker logs --tail N -f`; closing it stops the follow                                        |
| Execute Bash                                                | `terminal.run(["docker", "exec", "-it", id, "bash"])`: a window in the Workspace's terminal                                               |
| —                                                           | **Open as Workspace's container** (`W`): `attachContainer` (`container-workspaces.md`)                                                    |
| Copy name                                                   | `clipboard.write`                                                                                                                         |
| Poll while visible                                          | while the page is shown; refreshed after every action                                                                                     |

### Pahcer UI (`statiolake/pahcer-ui`)

The repository is renamed from `vscode-pahcer-ui` and becomes a pnpm
workspace. The core, `core/`, is `domain/`, `application/` and the
`infrastructure/` adapters, importing neither `vscode` nor DevHub. Two of
the adapters need ports first:

- `pahcerAdapter.ts` runs `pahcer run` as a VS Code task. It gains a
  `TaskRunner` port.
- `gitAdapter.ts` shows messages and opens `vscode.diff`. It gains a
  `UiPort` and a `DiffPort`.

PH1 extracts the core behind those ports with the VS Code extension
(`vscode/`) working and its tests unchanged. The DevHub front-end,
`devhub/`, implements the ports on the standard library (`std/exec`,
`std/watch`, the page models). It has two parts:

- **`toolchain`**: `pahcer run`, which needs the contest's compiler, and
  the results.
- **`ui`**: the page.

The four views become one page:

| VS Code                                                    | DevHub page                                                                                                                    |
| ---------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------ |
| `pahcerInitialization` webview                             | the page's `empty`/`form` state while not initialised                                                                          |
| `pahcerRunOptions` webview                                 | a `form` region the toolbar's Run with options… (`O`) shows above the list                                                     |
| `pahcerResults` tree, by execution or seed, sort, comments | one `list`: `g` the grouping, `o` the sort; AC/WA badge, score, relative score, time; `c` a comment                            |
| Run (a VS Code task)                                       | `terminal.run(["pahcer", "run"], { in: "toolchain" })`; the results file watched                                               |
| Open input/output/error                                    | `editor.open` in a split                                                                                                       |
| Show diff (git)                                            | a unified diff in a `listBuffer` (no diff view in phase 2)                                                                     |
| Comparison webview (Chart.js)                              | a `chart` in a `split` (`C`), the series from `executionStatsAggregator`; `chartVariables.ts`/`expression.ts` stay in the core |
| Visualizer (AtCoder's HTML)                                | a `frame` in the `split`, `frame.serve(".pahcer-ui/visualizer")`, the seed and files through `frame.post`                      |
| Open GitHub, Copy source                                   | `browser.open`, `clipboard.write`                                                                                              |

## What the Neovim-era extensions taught

The `.devhub` plugins (docker-container.devhub, blink-ui.devhub,
nvim-tree-ui.devhub and others) drew through devhub.nvim's `gui.view`,
`gui.popup`, `gui.menu` and `gui.webview` (`git show
70fa577e^:docs/neovim-editor.md`, "Webviews" and "Components, views,
inline cards and popups").

These lessons are kept:

- **Components are data, drawn by DevHub in its type and theme.** Every
  colour is a role, and a node of the wrong shape is refused.
- **The modal engine keeps the keys.** In a page, `j k`, counts, `/` and
  `CTRL-W` behave as everywhere else. A field is entered as insert mode
  is. `keyboard = 'content'` became the frame's rule.
- **The webview is the escape hatch.** It is not the default.
- **Logs are a buffer.** Search, yank and `:w` beat styling.

These are not kept:

- **A page as a buffer of lines.** There is no Neovim beneath to fake it
  for, so the page has its own keys.
- **Plugins in the editor's language.** Parts are separate processes, so a
  broken one cannot take the editor down.

The VS Code era's Dev Containers taught the rest of the roles:

- **A thin container is a poor machine.** A container treated as a full
  peer of an SSH host had missing tools and a slow filesystem. So the
  container is a layer for the toolchain alone (`container-workspaces.md`).

## The master's decisions

The design's open questions, as the master answered them:

1. **The trust model.** Trust what the person names and pins by sha256;
   Node's flags guard `machine` and `toolchain` parts against accidents
   and are called a seat belt, not a sandbox; ask once per version,
   listing each part's role, flags and capabilities. `ui` parts and pages
   are sandboxed for real ([Permissions](#permissions-capabilities-the-broker)).
2. **Third-party credentials, and Copilot.** A third-party server that
   writes its own credential file is accepted: the one stated exception to
   "keys only in the secret store". To avoid a sign-in per machine, such a
   server is placed in the `ui` role when it needs only document text, so
   the sign-in exists only on the Mac and no token is copied to a remote
   machine. Copilot's is (its README asks only for text document sync).
   A server that must run remotely may have its extension sync its own
   credential file; DevHub provides no generic secret sync to remote
   machines, for the reasons in [Third-party
   credentials](#third-party-credentials). Copilot's release vendors the
   pinned npm package's `dist/` (MIT), run on Electron as Node, so nothing
   downloads while DevHub runs.
3. **The docker extension uses the machine's Docker**: a `machine` part,
   the Docker beside the Workspace's files.
4. **A page about DevHub as a whole** is a `page` buffer in whichever
   Editor opens it.
5. **Pinned versions**: pinned tags, a sha256 lock, and "update
   available" in the settings window with a button that rewrites the tag.
6. **Repositories: one per extension** (`statiolake/docker.devhub`,
   `statiolake/copilot.devhub`), not a shared repository with `vscode/`
   and `devhub/` directories: the VS Code and DevHub versions are far
   apart, and no code sharing between them is forced. The exceptions
   are those whose logic core is shared: Pahcer, `statiolake/pahcer-ui`
   (renamed from `vscode-pahcer-ui`) holding `core/`, `vscode/` and
   `devhub/`, and Review, `statiolake/review-relay` (decision 11).
   Code shared among DevHub extensions belongs in DevHub, as the standard
   library versioned with the API ([The standard
   library](#the-standard-library)); third-party libraries through npm,
   pinned by the extension. `docker-container.devhub` is archived. The API
   types come from this repository at a tag, not from npm.
7. **`'autocomplete'` is on by default** (VS Code's habit, editor.md decision 9),
   with `<C-e>` to close it and `[editor.options] autocomplete = false`
   for Vim's.
8. **Every role may read the `ui` side**, unlike VS Code: the active
   editor, buffer and selection, the theme, notifications, the quick
   pick, open files, the Workspace's facts. The trade-off is designed: a
   broker in DevHub's process on the Mac for every cross-role call,
   capabilities declared and granted per extension and per host, remote
   parts less trusted than the Mac, host-sensitive capabilities never
   granted to them by default, UI-state reads granted by default, and
   every call logged without secrets or text bodies ([The
   broker](#the-broker), [Capabilities](#capabilities), [The call
   log](#the-call-log)).
9. **WASM** is not the main extension runtime now; the API stays
   capability-based and message-passing only so that a WASM part kind can
   be added later without an API change, and WASM modules inside a part
   are allowed now ([WASM](#wasm-not-now-but-not-precluded)).
10. **The Review tab is the first extension carved out**, before Pahcer:
    its code through the page API's `codeView`/`diffView`, rendered by
    DevHub with the Editor's Monaco bundle (extensions never bundle
    Monaco), read-only Vim in those views by the Editor's engine, two-way
    navigation with the Editor, and the in-tree tab removed once it is
    replaced ([The Review
    extension](#the-review-extension-the-apis-proving-ground)).
11. **The Review extension lives in `statiolake/review-relay`**, the one
    home of Review Relay: its Go core (what the レビュー tab does about the
    repository — scopes as diff arguments, changed files, a file's view,
    viewed marks with snapshots, changed since viewed — moved into it)
    and its front-ends, the viewer, VS Code, Neovim and DevHub's
    (`devhub/`: a `machine` part running the core, a `ui` part drawing
    through `codeView`/`diffView`), released from one tag. It is not
    bundled (decision 18): the person's settings name it at a release; the
    in-tree tab is removed once it replaces it. `review-relay-ui.devhub` is archived, and merging
    vscode-review-relay in is the master's act in those repositories
    ([The Review extension](#the-review-extension-the-apis-proving-ground)).
12. **Review's keys in the file** over read-only Vim: `e`, `?` and
    `<Space>` override Vim's in that view; `]c`/`[c` changes, `]f`/`[f`
    files, `x` viewed and next, `v` stays visual, `t` on the file list
    and the toolbar ([The code is a
    `diffView`](#the-code-is-a-diffview)).

13. **Extension pages are an activity bar, with no "close"** (VS Code's
    activity bar): each page is a view in the right area's strip, badge
    and all; showing one switches to it, and never hides (the area has its
    one toggle, `toggle_side_area`). Hidden is not closed: the page keeps its state
    and its part keeps running under the usual lifecycle. So a page has
    no close command, and `q` in a page is not "close" — nor Vim's macro
    recording, since a page holds no text: it is the page's own key like
    any other. **No default keys**: an extension declares no chord; each
    page is a command (`show_page:<owner/repo>`) the person binds in
    `[keybindings]` if they want one, checked against the other bindings
    as any binding is. **Placement**: a page is in the right area. Only
    an Editor extension — one whose page works on the Editor's own
    buffers and windows — may use the `editor` placement, and there the
    same command shows its split; every other page declaring
    `editor` is refused at install. This replaces a manifest's `side`
    chord, XT6's "`q` goes to the engine" and its `:q` hiding the page.

#### As built (decision 13)

Pages as an activity bar, with no close and no default keys.

- **The command.** `show_page:<owner/repo>` (`model/commands.ts`:
  `PageCommandId`, `isPageCommandId`, `pageCommandId`,
  `pageCommandRepository`; `BoundCommandId` = `CommandId | PageCommandId`,
  what `KeyBinding`, the router's `run` and `runCommand` carry). It is not
  in `COMMANDS` (installs make them): the person binds it in
  `[keybindings.chords]` by text, and `checkKeybindings`/`resolveBindings`
  accept the id by its shape, so a repeated key or a bad id is a problem as
  for any binding. A chord whose extension has no page (not installed, off)
  raises an error when pressed. The palette lists each enabled extension's
  page as `Page: <title>` (`commandPaletteRows({ pages })`); the
  Settings window's keyboard list and `--tell commands` stay the static
  registry (left).
- **Where.** `runCommand` sends it to the Workspace in view, as
  レビュー's chord goes (`ChordHost.showPage(workspaceId, repository)`;
  `AppController.showPage`), shown where every Workspace page is
  (`showWorkspacePage`, `routePage`): beside its Agent, or in the
  Workspace's own view when it has none. It shows and never hides (hiding is
  `toggle_side_area`, which keeps the page and its part). A `side` page:
  its tab shown or switched to (`showSideArea`). An `editor` page: the
  エディタ tab is shown and the Editor shows the split (`openPage`):
  `CHANNELS.editorShowPage` (`EditorShowPageWire`, `EditorHost.showPage`,
  `bridge.onEditorShowPage`). An Editor not ready to hear it says so as an
  error. The command was `toggle_page:` before, which hid the page on
  screen; no alias is kept.
- **The manifest.** `page.chord` is gone (an unknown key is refused as any
  is); top-level `"editor": true` marks an Editor extension, and
  `page.placement: "editor"` is refused without it (`page.placement`),
  so the placement defaults to `side`, not `editor`. `devhub.d.ts`
  documents it. `SidePageWire.chord` is gone and the tab's title is its name.
- **Removed.** `pageChordProblem`, `pageChords`, `PageChordBinding`,
  `ChordLayout.pages`, `InstallEnvironment`/`ExtensionServiceOptions`'
  `chords`, the router's `page` decision.
- **Keys.** `q` is no longer an engine key on a page window (`ENGINE_KEYS`
  is `CTRL-W` and `:`); a page's action may bind it. `:q` is the engine's
  window close like any window's: it is not a page command, and the page
  part runs on.
- **Left.** An Electron check of the command itself (the harness has no
  main-process chord path); the Settings window and `--tell commands`
  listing a page's command.

14. **The LSP client: official wire, DevHub's own client** (Neovim's
    shape, not coc.nvim's). The framing, JSON-RPC and the protocol's types
    are Microsoft's official `vscode-jsonrpc` and
    `vscode-languageserver-protocol`, bundled into the host (official
    packages are allowed; unofficial ones are not). Everything above them
    — sync, capabilities, restarts, path mapping, the core's `Answer` — is
    DevHub's. `vscode-languageclient` is not ported: it is shaped by VS
    Code's API, which DevHub does not run, and coc.nvim's port shows the
    cost of following it. What coc.nvim's language extensions did need is
    given instead: a part may talk to its own servers — custom requests
    and notifications both ways, and a middleware hook on what goes to and
    comes from them (rust-analyzer's `expandMacro`, clangd's header switch).

15. **The Editor's `:` is the Editor's own; extensions are reached from
    the palette** (`Cmd+:`). The Editor is one component of DevHub, not
    its centre, so its ex commands stay closed over the Editor (`:lsp`
    stays). An extension's commands are palette entries, run with the
    Editor's current file and cursor (`ui.active`) as context; extension
    management (`:ext open/info/log`) moves to the palette too. Only an
    Editor extension (`"editor": true`, decision 13) may add ex commands.
    This replaces XT5's `:Name` per extension; Review's `:Review` becomes
    a palette entry. A page placed in the Editor follows the Editor's
    habits (`:q`, `CTRL-W` act on its window as on any window).

#### As built (decision 15)

- **Ex commands.** `command.ex` is optional and refused unless the manifest
  says `"editor": true` (`ipc/extensionManifest.ts`). `EditorStartWire.commands`
  holds only those (`EditorCommandWire`: repository, name, `ex`;
  `EditorHost` gets them from `extensionCommandWire`, the one place that
  turns a manifest's command into a wire). `ExSpec.complete: "extension"`,
  `CompletionSource.extension` and `ext/run`/`ext/complete` stay, for them.
  `:ext` (`open`, `info`, `log`) is removed.
- **Palette rows.** `commandPaletteRows({ extensions })`
  (`model/commandPalette.ts`) adds, for each enabled extension, one row per
  `command.palette` entry titled as the manifest writes it (`Review: Open
Current File`), and `Extension: Show Info of …` / `Show Log of …`. Their
  ids are `ext:<owner/repo>:run:<id>|info|log` (`model/commands.ts`:
  `ExtensionRowId`, `extensionRowId`, `parseExtensionRowId`,
  `PaletteCommandId`); not bindable. Listed only with a Workspace in view
  (the Agent on screen, as `show_page` finds it); `appController` holds
  every enabled extension (`enabledExtensionsValue`).
- **Running.** `run` goes to the UI host's control port: `command/run
{ workspace, extension, id }` (`ExtensionHosts.runCommand`), which is the
  broker's `runCommand` as `ext/run` is (the part started if need be; the
  approval may wait on the person; a failure is shown as an error). The
  Editor's file and cursor are `ui.active()` as always. No arguments: a
  part asks (`ui.input`/`ui.pick`).
- **Info and log.** The エディタ tab is shown and `CHANNELS.editorShowExtension`
  (`EditorShowExtensionWire`, `bridge.onEditorShowExtension`) has the page's
  `EditorController.showExtension` show what `:ext info`/`log` showed: the
  table message, or the log list buffer in a split below.
- **Left.** `command/run` for a command whose `command.part` is `machine`
  or `toolchain` needs that Workspace's hosts, which today start only with
  its Editor page (decision 16 changes that); Review's part is `ui`. Electron
  has not seen a palette row run; a Workspace without a
  ready Editor says so for info and log.

16. **Hosts always up, the heavy things follow the Workspace's activity.**
    A Workspace's hosts (and the UI host) start when it opens and stay up;
    a host alone is small. Its parts and language servers are stopped
    when the Workspace has been inactive for 5 minutes and brought back
    when it is active again, as they were: the documents reopened, the
    pages' state and the parts' storage restored. A server initializing
    again on return is fine; a connection that is cut and never comes
    back is not, and is shown, never swallowed. This replaces the "Start"
    rule (first buffer of a configured language) and LS1's "one minute
    after the last document closes" as the reason a server stops.
17. **`@devhub/api` is published to npm as types only.** An extension's
    bundle keeps `@devhub/api` external — the host provides it and its
    `std/*` at run time — so building one needs only `devhub.d.ts` and the
    std modules' declarations. They are published from this repository to
    the public npm registry, versioned with `apiVersion`, by CI with npm's
    trusted publishing (OIDC: no stored token); extensions depend on that
    version instead of a git commit, and need no secret to build.
18. **Extensions are never bundled with DevHub.** Every extension, Review
    included, is named in the person's settings (`[extensions."owner/repo"]`
    with `version` a GitHub Release's tag name) and downloaded from that
    release's assets, locked by sha256: the one install path ([Packaging,
    versions, updates](#packaging-versions-updates)). DevHub's build fetches
    and ships no extension, there is no `extensions/bundled.json`, and no
    extension is loaded without the person's lock or granted its
    capabilities without the question: Review is asked about like any other.
    This replaces the bundled-extension parts of decision 5 and XT2, and
    the earlier plan "DevHub pins and bundles Review" (decision 11).
19. **Extensions install only from immutable releases**, verified against
    the release attestation. An extension's release is a GitHub immutable
    release: its workflow creates a draft, uploads every asset, then
    publishes it, never uploading after and never touching a release
    already published (a fix is a new tag). DevHub refuses a release that
    is not immutable and checks `devhub-extension.tgz` against the
    release's attestation with `gh release verify-asset`; the sha256 lock
    stays as a second check ([Packaging](#packaging-versions-updates)).
    No escape setting: turning on immutability is a free repository
    setting, and a fork made to try a change can turn it on too and cut
    its own release, so local development does not need DevHub to install
    a mutable one.
20. **Language servers installable like Neovim's Mason**, from
    mason-registry: `[editor.language_servers.<name>] package = "…"`.
    The server's place may have no internet, so DevHub downloads the
    package on this machine, locks each artifact by sha256, and delivers
    it to the place by digest, once ([Language servers from
    mason-registry](#language-servers-from-mason-registry)).

21. **mason-registry follows its latest release**, not a date pinned in
    DevHub. DevHub asks GitHub for the registry's latest release at start
    (when the settings name a package) and periodically, keeps it, works
    offline from the copy it has, and records which release each package
    was installed with. The supply-chain risk of trusting the registry's
    latest data is accepted; packages stay pinned by `version` and the
    sha256 lock, so updating one is still an explicit version change (or
    the settings window's Update action) ([Language servers from
    mason-registry](#language-servers-from-mason-registry)).

22. **DevHub delivers Python as it delivers Node**, for mason's `pkg:pypi`
    packages: python-build-standalone's CPython, pinned with its sha256
    per target (OS, architecture, C library), delivered to the server's
    place by digest. pip runs on this machine with that Python and
    installs the place's wheels into the package
    (`~/.devhub-server/language-servers/<sha>/` once delivered); a native
    build for another target is refused, saying so ([Language servers
    from mason-registry](#language-servers-from-mason-registry)).

23. **A Workspace's settings layer.** DevHub reads the Workspace's
    `.vscode/settings.json` (JSONC) and `.devhub/editor-settings.toml`, merged
    with `.devhub` winning, as the Workspace's settings. Every language
    server is answered from them (`workspace/configuration`, and the
    section it takes as `initializationOptions`), DevHub's explicit
    per-server `settings`/`init_options` on top (`settings` since moved
    under, by decision 24). Extensions read and
    write them through the API (`workspace.settings.get/set/onDidChange`,
    capability-checked; writes go to `.devhub/editor-settings.toml`), and may
    resolve a declared server's command and environment before it starts
    (`languages.resolveLaunch`), beside decision 14's middleware. DevHub
    itself honours the simple interpreter settings (`ruff.path`,
    `ruff.interpreter`, `python.defaultInterpreterPath`); the rest is the
    extension's ([The Workspace's settings](#the-workspaces-settings-decision-23)).
24. **The settings tree has a user layer, and the servers' settings live
    only there and below.** The person's `editor-settings.toml`, beside
    DevHub's `settings.toml`, is the lowest layer the person writes:
    a part's own defaults (its `servers[].settings`) < `editor-settings.toml`
    < `.vscode/settings.json` < `.devhub/editor-settings.toml`. Keys are VS Code's:
    a top-level dotted key and a table are the same path. A server's
    `settings` in `[editor.language_servers.<name>]` is gone (refused,
    pointing there): `settings.toml` says how a server is run,
    `editor-settings.toml` what it is told. This supersedes decision 23's
    "the server's own `settings` on top" ([The settings
    tree](#the-settings-tree-decision-24)).
25. **mason's `pkg:golang` packages are built with the place's own `go`.**
    A Go language server runs only where Go is used, so DevHub does not
    provide Go: the package is built on the place it runs on (this
    machine, an SSH host, a container) with the `go` found there, and a
    place with none cannot have it, saying so. No package is special-cased
    (gopls is one golang package among them).

#### As built (decision 14)

The wire is Microsoft's; everything above it is still DevHub's.

- **The packages.** `vscode-jsonrpc` 10.0.2 and
  `vscode-languageserver-protocol` 3.18.7, pinned exactly in
  `apps/desktop/package.json` (with `vscode-languageserver-types` 3.18.6,
  the protocol's own dependency, one copy of each in the lockfile). The
  host imports them only by their `/node` entries; `purity.test.ts` allows
  these two and no other package, never in the modules shared with the
  page (`LSP_FEATURE_METHODS` stays strings in `ipc/`), and checks that
  the bundle holds no package but the three. `out/extension-host/host.js`
  grew from 234,157 to 551,807 bytes (jsonrpc about 139 kB, protocol
  114 kB, types 66 kB): the packages are CommonJS and esbuild cannot drop
  what is not used.
- **`connection.ts`** is a thin `LspConnection` over
  `createMessageConnection(StreamMessageReader(stdout),
StreamMessageWriter(stdin))`, keeping LS1's behaviour where the
  library's differs: a server's death fails every call waiting with
  DevHub's `LSP_GONE` (-32099) and "… before it answered `method`" (the
  library's own close leaves calls hanging and its dispose has other
  words); a call after the end is refused and a notification dropped, not
  thrown; a request nothing answers is said and refused (MethodNotFound,
  "DevHub does not answer …"); a notification nothing hears is said unless
  it is `$/`; `$/progress` the library keeps for itself comes back through
  `onUnhandledProgress`; one star handler each way, so a handler is given
  the params as sent (the library hands a handler of a request with no
  params its cancellation token instead); a failed write and the
  library's logger go to the server's log as `[anomaly]`; stdout that is
  not LSP (the reader's error) kills the server, as before. Params are
  sent as given (`ParameterStructures.byName` for an object, by position
  for a list, none for `null`): the library's `auto` would send `null` as
  `[null]`. A notification resolves once it is written: `exit` is awaited
  before stdin is ended, since the library writes a turn later.
- **Cancellation** is the library's: `lsp/request` makes a
  `CancellationTokenSource` per page token, `lsp/cancel` cancels it, and
  the library sends `$/cancelRequest` with the request's id (also for a
  cancel that came before the request was written).
- **Back-pressure** (LS1's `WriteGate`) is a second `data` listener on the
  server's stdout, after the reader's: the chunk is read, then stdout is
  paused while the host's own way out is congested and resumed on its
  drain.
- **The protocol's names and types.** `server.ts` names every method it
  sends and answers by the protocol's `…Request.method` and
  `…Notification.method`, `initialize`'s params are `InitializeParams` and
  `CLIENT_CAPABILITIES` is `ClientCapabilities`; errors are the library's
  `ResponseError` with `ErrorCodes`/`LSPErrorCodes`. What a server sends
  is still read by `convert.ts`' checks: the protocol's types check
  nothing at run time.

#### A part talks to its own servers (decision 14)

`ctx.languages` (`languages`) reaches the servers **the calling part's own
manifest entry declares** (`parts.<role>.servers`, by `id`), in its own
Workspace, on the host that runs both the part and the server. A `ui`
part's servers are the UI host's own, DevHub's rather than a Workspace's
(LS14: the broker reaches them over an in-process port, the same wire);
another part's, another extension's and the settings' servers are refused.

- **`sendRequest`, `sendNotification`**: a message to the server as given,
  no conversion (paths are the part's place's, which are the server's). The
  server must be running (it starts with a document of its languages); one
  that is not is refused with its state. rust-analyzer's
  `rust-analyzer/expandMacro` and clangd's `textDocument/switchSourceHeader`
  are `sendRequest`s.
- **`onRequest`** answers a request of the server that DevHub's client
  does not answer itself (its own are never handed over);
  **`onNotification`** hears a notification, beside DevHub where DevHub
  hears it too (`textDocument/publishDiagnostics`).
- **`middleware(server, methods, { send, receive })`** sees DevHub's own
  traffic with the server for the named methods only, so the rest never
  leaves the host: `send` is given each request or notification DevHub's
  client sends and returns the params to send (`undefined` leaves them);
  `receive` is given a result of DevHub's request (before the client reads
  it into the core's `Answer`) and a notification the server sends (before
  DevHub hears it), and returns what DevHub reads. A server's messages
  keep their order through a hook (one queue each way per server). A hook
  that fails fails that message, and the server's log says so: a request
  answers with its error, a notification it sends is not heard; a
  notification DevHub sends goes unhooked instead (a dropped
  `textDocument/didChange` would leave the server's copy behind).
  `initialize`, `initialized`, `shutdown`, `exit` and `$/cancelRequest`
  take no hook. Two hooks on one method run in the order they were set.
- **The route.** A part → its host → the broker (capability, the server is
  the part's own) → the same host's LSP client (the server is the part's
  extension's, `source.kind` `part`). Back: the host → the broker → the
  part's subscriptions. The broker holds which methods are heard, answered
  and hooked, and sends the host the whole set for a server each time it
  changes (`lsp/part/hooks`), so a part that ends takes its hooks with it.
  The call log names the server and the method, never params.
- **As built.** `API_MEMBERS`: `languages.sendRequest` (call),
  `sendNotification` (notify), `onRequest` and `middleware` (register),
  `onNotification` (subscribe), all `languages`; `BROKER_MESSAGES`:
  `languages.notification`, `languages.serverRequest`, `languages.send`,
  `languages.receive` (the renamed `request`/`notify` were never built).
  The wire (`ipc/extensionBroker.ts`, `EXTENSION_HOST_PROTOCOL` 3): the
  broker → the host `lsp/part/request`, `lsp/part/notify`,
  `lsp/part/hooks` (`LspPartHooks`); the host → the broker
  `lsp/part/notification`, `lsp/part/asked`, `lsp/part/hook`, each an
  `LspPartMessage` (`extension`, `server`, `method`, `params`). The
  broker's side is `broker/languages.ts` (`BrokerLanguages`; a host is
  believed about a server only when it runs the part that declares it);
  the host's is `LspClient.attachBroker` on its port to the UI host and
  `LanguageServer`'s `PartLink` (`partRequest`, `partNotify`, the two
  queues). A subscription the broker refuses is no longer held by it
  (`#extCall`). Tested by `client.test.ts` (the fake server's `fake/echo`,
  `fake/ping` → `fake/pong` and `fake/ask`, hooks on `didOpen`,
  diagnostics and hover), `broker.test.ts` and `parts.real.test.ts` (the
  sample's `toolchain` part and its fake server, for real).

#### The Workspace's settings (decision 23)

Decision 24 ([The settings tree](#the-settings-tree-decision-24)) puts
the person's `editor-settings.toml` under these two files, a server's own
`settings` under all of them (no longer on top), and takes only a top-level
key as a dotted path; read what follows with that.

A Workspace has settings of its own, read from its folder on its machine:
VS Code's `.vscode/settings.json` (JSON with comments and trailing commas)
and DevHub's `.devhub/editor-settings.toml`, merged into one tree with `.devhub`
winning (`model/workspaceSettings.ts`, `main/extensionHosts/workspaceSettings.ts`).

- **One tree.** A dotted key (`"python.analysis.typeCheckingMode"`), a
  nested object, a TOML table (`[python.analysis]`) and a quoted TOML key
  are the same path. Objects merge key by key; any other value (a list
  too) is replaced whole by the winning file's. A language override
  (`"[python]": { … }`) is not read: servers ask by section, not by
  language; each is said in main's log. A file that cannot be read or
  parsed is said and stands at what it last gave (decision 24, "What
  could not be taken"), so the servers still start.
- **Every language server** (the settings', a part's, a package's) is
  answered from it. `workspace/configuration` answers each `section` from
  the Workspace's tree with the server's own `settings` on top (a
  settings server's `settings`, a part's `servers` entry's `settings`
  since CP2), and the
  whole merged tree is sent as `workspace/didChangeConfiguration` after
  `initialized` (when it is not empty) and again when DevHub changes the
  settings (`host/workspaceSettings` → `LspClient.setWorkspaceSettings` →
  `LanguageServer.settingsChanged`). `initializationOptions` is the
  section the server names, `init_options_section` in
  `[editor.language_servers.<name>]` or `initOptionsSection` in a part's
  `servers` entry (`""` the whole tree), over a part's own
  `initializationOptions`, the section's lowest layer. DevHub keeps no table of which server reads settings where: there
  are no built-in server definitions, so the person (or the extension)
  says it, as with `rust-analyzer`, `gopls` or Ruff's `settings`.
- **What DevHub honours itself** (`extensionHost/lsp/interpreters.ts`), of
  the VS Code settings that name a program or an interpreter, where it is
  simple: `ruff.path` (a server whose program is `ruff` runs the first of
  that list that exists; none existing fails the server, naming them),
  `ruff.interpreter` (with no `ruff.path`, the `ruff` beside that
  interpreter when there is one, else the server's own, as the Ruff
  extension falls back to its bundled one), and
  `python.defaultInterpreterPath` (answered as `python.pythonPath` when
  that is not set, which Pyright and basedpyright read). `${workspaceFolder}`
  and a relative path are the Workspace's folder as the server's place
  names it. The rest (`python.venvPath`, a Python extension's own
  interpreter discovery, `ruff.importStrategy`, `mypy-type-checker.path`,
  …) is an extension's job, through `resolveLaunch` below.
- **Person-only keys.** These keys name a program to run
  (`PROGRAM_SETTINGS` in `model/workspaceSettings.ts`: the three above
  and `python.pythonPath`). A cloned repository that set one would run
  its own program when a file of it is opened. So they are taken from a
  Workspace's own files (`.vscode/settings.json`, `.devhub/editor-settings.toml`)
  only when its folder is trusted (`main/agent/folderTrust.ts`: the
  person's grant for its repository, the folder or a parent, as Settings
  ▸ Trust lists them; nothing is asked for it). Otherwise the key is left
  out and said as a problem of the file (`key`), and `set` refuses to
  write it. The rule is kept in one place, the merge
  (`workspaceSettings()`). A change of trust re-reads every Workspace
  already read.
- **A program in the folder.** No program in a folder or repository the
  person has not trusted runs, by whatever layer or path it is named. It is
  decided in one place, `FolderTrust.programsCovered`
  (`main/agent/folderTrust.ts`), and relied on at one point: **just before
  a host spawns a server** (`host/program`, `LanguageServer.#run`). The
  host finds the program (an absolute path as given, or a bare name looked
  for in `PATH`'s absolute folders only: a `.` or `./node_modules/.bin` in
  `PATH` is skipped; a relative path is refused), asks main about that
  absolute path and about each program its settings give the server, and
  spawns exactly the path asked about only when main allows it, with a
  `PATH` of absolute folders only (a server's `#!/usr/bin/env node` would
  otherwise find the folder's `node_modules/.bin/node`), whichever of the
  host's environment, the server's own `env` or a `resolveLaunch`'s set
  it, and `/usr/bin:/bin` when none is left; otherwise the
  server is failed, with why, and starting it again (`:lsp restart`) asks
  again. No answer (main's port gone, no answer in time, a failure) is a
  refusal, so a program that appeared, or a trust taken back, since the
  servers were sent is refused all the same. A judgement during which
  trust changed is made again (three times at most, then refused), and a
  host told of a change while it waited for an answer asks again once it
  has spawned, or once it was refused.
  Main judges, in the frame of the place that runs it (a container's own
  paths, taken to the machine through its binds; in a container the
  Workspace's folder is not mounted in, every program counts as in the
  folder, by its trust; the UI host has no folder):
  - the program, `argv[0]`: a `settings.toml` server's, absolute or a bare
    name found on `PATH` (the person's own choice is judged too), a
    part's, and one a part's `resolveLaunch` gave;
  - every other word that is an absolute path, a data path too (jdtls's
    `-data <dir>`, a log file) and not only a program, and every word that
    is one of the words of a part's command that named `${root}`
    (`rooted`), found by its text wherever it stands (a `resolveLaunch`
    may put words before it). Other words of a command a `resolveLaunch`
    gives (`--flag=./x`, a module name) are not judged;
  - DevHub's own words are judged only for being in the Workspace's
    folder, not for the repository they are in (a home that is a dotfiles
    repository holds them): the leading words of a delivered server, as
    many as `delivered` on the wire counts (a `package`'s
    `python -I <launcher>` three, `node <file>` two, a bare file one; `${node}`,
    DevHub's own Node, one), each where it was sent; and a word that is
    `${extension}` or under it (none with a `..`, which a manifest's server
    command may not have), expanded to the extension's delivered
    directory (`extensionWords`, by its text, wherever a `resolveLaunch`
    puts it). A `rooted` word is never DevHub's own, nor is any word the
    person's `args` add after the delivered ones;
  - the value of each of these keys the server is given, from any layer
    (the person's `editor-settings.toml` too: a relative `.venv/bin/python`
    there would otherwise run each untrusted clone's own), as the host
    gives it (`honouredSettings` makes each an absolute path:
    `${workspaceFolder}` and a relative path are the folder's; another
    `${…}` or a leading `~` is not expanded, so it names a path in the
    folder and is judged so), and as it runs it (`programTarget`:
    `ruff.interpreter` is the `ruff` beside it). A change of one of them
    starts the server again, asking again.

  The same is judged earlier, when a host's servers are built and sent
  (`#gated`), to say it as a problem before anything starts: a
  `settings.toml` server's program given as a relative path (resolved in
  the Workspace's folder as its place names it, and sent as that absolute
  path), each `rooted` word, and such a value among the defaults
  (`servers[].settings`) of a part's server, which is left out (a `ui`
  part's server: one in "the folder", relative or `${workspaceFolder}`, is
  left out; an absolute one is judged with no folder). That is not what
  keeps one from running; the spawn is.

  Each is looked at where it runs (its machine, or its container), in one
  run there (`programPlaces.ts`): the directory of the path as written, of
  its real path (its links followed) and of its parent's real path (a
  virtual environment's `python` links out, but runs with the environment
  it is in), each the deepest that exists. One that is the Workspace's
  folder or under it (`[ a -ef b ]`, the same file, so no spelling, case
  or Unicode form counts) is refused while the folder is not trusted. For
  the rest, git says which repository's work tree it is in, tracked or
  not: one not trusted (its own grant, its top's, or a parent's) is
  refused. That is the rest of a monorepo whose subfolder is the
  Workspace, another clone, or a clone inside a trusted folder; the
  Workspace's own repository, trusted, is taken. A directory in no
  repository outside the folder is the machine's own, and taken. In a
  container, each directory is taken to the machine through its binds and
  judged there; one under no mount is the container's own, and taken; one
  under a mount that is not a bind (a volume) cannot be told. While its
  container is not open, where a program in it is cannot be told: a
  settings read never opens it.

  Git is asked as trust needs it (`folderIdentity.ts`): its messages in
  `C`, its search across file systems, and none of `GIT_DIR`,
  `GIT_WORK_TREE`, `GIT_COMMON_DIR`, `GIT_CEILING_DIRECTORIES` and the
  rest of git's repository-locating variables from DevHub's own
  environment (`runGit` drops them for every git). Only "not a git
  repository (or any of the parent directories)" is no repository; any
  other failure (a `.git` that does not read, a bare repository, a
  directory inside `.git`, a repository git will not read) cannot be told.
  A `.git` file can name any git directory, so the one git found must
  point back at the work tree: a `.git` directory, or a git directory
  whose `core.worktree` names it (a submodule's, under its superproject's
  `.git/modules`), or a linked work tree's `<common>/worktrees/<name>`
  whose `gitdir` file names a `.git` in it (its folder compared with the
  work tree, since a hard link of that `.git` file elsewhere is the same
  file to `[ -ef ]`); and the folder asked about must be
  in that work tree, and its `.git` no symbolic link (`[ -ef ]` would
  follow one to the work tree it names, and lend its identity). One that does not (a forged `.git` file, one naming a
  submodule's git directory from elsewhere, a `--separate-git-dir`
  repository with no `core.worktree`, which git does not set for it)
  cannot be told; the refusal says that
  `git --git-dir=<its git directory> config core.worktree <the folder>`
  lets such a repository of the folder's own be told. A submodule is its own repository: trusting its superproject
  does not take its programs; its own grant, or a parent folder's, does.

  A repository's work tree counts whether git tracks the program or not,
  and a bare name is judged as the path it was found at, so a program the
  person installed is refused when it sits in a work tree they have not
  trusted: a tool installed as a clone (`pyenv`, `asdf`, `~/.nvm`),
  Homebrew on Apple silicon (`/opt/homebrew` is its repository, `bin`
  in its work tree), or a home directory that is a dotfiles repository.
  Trusting it (Settings ▸ Trust, its repository or a parent folder)
  takes it.

  What cannot be looked at or told (git not there outside the folder, git
  failing, a link that cannot be followed, an answer cut short) counts as
  in an untrusted folder. Every value or server refused when its servers
  are built is said as a problem (`program`) of the Workspace whose
  servers would run it, which file set it or not; one refused at its spawn
  is the server's failure, with why, and a problem of the Workspace
  (`<roles> host spawn:<server>`) until it is allowed. A program refused
  for a repository outside the Workspace's folder says which folder to
  trust (Settings ▸ Trust, a parent folder) to run it. `settings check` of
  one file alone judges no program, since it is in no Workspace.

  Only these keys and commands are judged. A setting an extension declares
  (`person`, `personOnly`) or a `person_only` key of `settings.toml` that
  holds a path is not: it is person-only, so a repository cannot set it
  while untrusted, but a relative one in the person's own file is resolved
  by its server, not by DevHub. Nor does this gate stop a server that runs
  the repository's code itself: `python -m` from the folder it starts in,
  `npx`, `bundle exec` or `poetry run` as its program (which run what the
  folder's lockfile names), rust-analyzer's `build.rs` and proc macros,
  tsserver plugins, ESLint's config. A path says nothing of those (below).

- **When trust goes** (`trustChain.ts`). Changes are followed in turn,
  each after the last: first each host's servers are built again and sent
  (`host/servers`: one whose command or default is now refused, or
  allowed, is started again on what it is now) and each host asks again
  about every server it has spawned (`host/recheck`), stopping one now
  refused; a host that fails at it is said for its Workspace, and the
  others are still told. Then, whatever the hosts did, every Workspace's
  settings are read again: a value taken only because the folder was
  trusted (a person-only key from its files), or a program value taken
  before, that a re-read no longer takes starts that Workspace's servers
  again on the new tree (`host/workspaceSettings` with `restart`), each
  host first sent its servers built again under the trust now. A read
  during which trust changed is read again; one whose trust changed each
  of 3 times is read as untrusted, with no program named by any layer,
  and said, until the read after the last change.
- **Settings a repository may not choose.** A server of `settings.toml`
  says its own person-only keys as `person_only = [...]` in its
  `[editor.language_servers.<name>]` (an extension's server says
  `personOnly`); a key covers everything under it. They limit what a
  repository's settings choose; they do not make a server that builds the
  project safe on an untrusted clone (cargo runs `build.rs` and proc
  macros, `go list` runs what `go.mod` and the toolchain say, ESLint runs
  its config). From each server's own settings reference, the keys with
  which it runs a program or connects elsewhere:
  - **rust-analyzer** (`configuration_generated.md`):
    `rust-analyzer.cargo.buildScripts.overrideCommand`,
    `rust-analyzer.cargo.buildScripts.useRustcWrapper`,
    `rust-analyzer.cargo.extraArgs`, `rust-analyzer.cargo.extraEnv`,
    `rust-analyzer.cargo.metadataExtraArgs`, `rust-analyzer.cargo.configPath`,
    `rust-analyzer.cargo.sysroot`, `rust-analyzer.cargo.sysrootSrc`,
    `rust-analyzer.check.command`, `rust-analyzer.check.extraArgs`,
    `rust-analyzer.check.extraEnv`, `rust-analyzer.check.overrideCommand`,
    `rust-analyzer.procMacro.server`, `rust-analyzer.rustfmt.extraArgs`,
    `rust-analyzer.rustfmt.overrideCommand`,
    `rust-analyzer.workspace.discoverConfig`, and `rust-analyzer.runnables`
    (commands a client runs). `rust-analyzer.server.path` and
    `server.extraEnv` are VS Code's client's; DevHub reads neither.
  - **gopls** (`gopls/doc/settings.md`): `gopls.buildFlags` and
    `gopls.env` (`-toolexec`, `GOFLAGS`, `GOPROXY`), and the same under
    `gopls.build`, the name VS Code shows them by.
  - **Pyright, basedpyright** (`docs/settings.md`): `python.pythonPath`
    (already DevHub's own), `python.venvPath`.
  - **lua-language-server** (its settings schema): `Lua.runtime.plugin`,
    `Lua.runtime.pluginArgs` (a Lua file it runs), `Lua.misc.executablePath`,
    `Lua.misc.parameters`.
  - **terraform-ls** (`docs/SETTINGS.md`, initializationOptions only):
    under its `init_options_section`, `terraform.path`,
    `terraform.logFilePath`, and the deprecated `terraformExecPath`.
  - **nimlangserver** (`ls.nim`'s `NlsConfig`): `nim.nimsuggestPath`,
    `nim.projectMapping` (which nimsuggest runs).
  - **deno** (vscode_deno's settings, those its language server reads):
    `deno.unsafelyIgnoreCertificateErrors`, `deno.certificateStores`,
    `deno.tlsCertificate` (where it connects); `deno.path`, `deno.env`,
    `deno.envFile` and the test arguments are its VS Code client's.
  - **tsgo, csharp-ls, clangd**: no setting of the tree runs a program;
    clangd reads the repository's own `.clangd`, as a build does.
- **Extensions read and write them** (`Workspace.settings`):
  `get(section?)` and `onDidChange(fn)` need `settings.read`, `set(key,
value)` needs `settings.write`; a part reaches its own Workspace's, and
  another's only with `workspaces`, as every Workspace member does. `set`
  writes **only** `.devhub/editor-settings.toml`, edited in place with
  `tomlDocument.ts` (comments and the person's layout kept; the dots of
  a setting's name are its tables, as TOML says, so `ruff.path` is
  written as `path` in `[ruff]`);
  `undefined` removes a key (left out on the wire), and `null` is refused
  (TOML has none).
  `.vscode/settings.json` is never written. Main answers both
  (`ExtensionServices`, `workspace.settings.get`/`set`), the broker
  forwarding with the caller's Workspace.
- **When a change is seen.** A write through the API is read back at once
  and told to each of the Workspace's hosts (their servers: a machine host
  runs the `machine` parts') and to the broker (`broker/workspaceSettings` → `workspace.settings.didChange`).
  An edit of either file by hand is seen at the next read: the hosts'
  next start, or an extension's next `get`, which tells the listeners when
  what it read differs. There is no file watch: a remote place has none
  (`runtime.ts`), and the Editor's own saves are not yet routed here
  ("Left").
- **A part controls its server's launch** (`languages.resolveLaunch(server,
fn)`, `languages`, the part's own declared servers only, as decision
  14's): before **each** start of a part's server, the host asks the
  broker (`lsp/part/launch`), which first starts the declaring part (its
  `activate` run, as any call starts it, the approval included), so a hook
  `activate` registers is held even for the first start, the one a
  document of its language causes while that same document activates the
  part; then it gives each hook in turn the launch
  (`LspLaunchWire`: `command`, `env`, `root`, the merged `settings`) as the
  one before left it; a hook returns `{ command?, env? }` or nothing. The
  launch it is given is DevHub's: the declared command, or the package's
  delivered bin, after `ruff.path` and the like. A hook that throws, or
  returns something that is not a launch, fails the server with that
  sentence; with no hook the launch is DevHub's. A `ui` part's server
  serves every Workspace and is DevHub's, so the broker answers its launch
  with none and refuses `resolveLaunch` to a `ui` part. A host whose broker port
  is not attached yet waits for it up to 30 s, then fails the server,
  saying so: a part's server never starts without its launch asked. A
  Python extension's
  `.venv/bin/ruff` when there is one, else DevHub's delivered `ruff`, is
  one hook.
- **A part's server may name a package**: `servers[].package` (with
  `version`, as the settings') is installed and delivered by DevHub as a
  settings server's is (`partServersWire` with `LanguageServerPackages`),
  its command's first word one of the package's bins and the rest with
  `${extension}` and `${root}` resolved; its source stays the part's, so
  its hooks are the part's. A `ui` part's server cannot name one.
- **Wire** (`EXTENSION_HOST_PROTOCOL` 6). `HostConfiguration.workspaceSettings` (for the UI host,
  whose servers serve every Workspace, the person's layer alone since
  decision 24); `host/workspaceSettings`;
  `LspServerConfigWire.initOptionsSection`; `lsp/part/launch`;
  `broker/workspaceSettings`; `API_MEMBERS`
  `workspace.settings.get`/`set` (call), `onDidChange` (subscribe),
  `languages.resolveLaunch` (register); `BROKER_MESSAGES`
  `workspace.settings.didChange`, `languages.launch`; capabilities
  `settings.read`, `settings.write`. `model/workspaceSettings.ts` is pure
  and shared with the hosts (`purity.test.ts` allows it).
- **Tests.** `workspaceSettings.test.ts` (JSONC: comments, trailing
  commas, a `//` in a string, the line of an error; dotted and nested keys
  one tree; `.devhub` winning; a language override said; writes in place
  keeping a comment and a flat key, a new key as tables, removal, `null`
  refused, `.vscode/settings.json` untouched, the listeners told of a
  write and of a hand edit found at a read), `client.test.ts`
  (`workspace/configuration` and `initializationOptions` from the
  Workspace's settings under the server's own, a change told; the
  `ruff.path` program run, `python.pythonPath` answered, a missing
  `ruff.path` failing the server; a part's `resolveLaunch` starting its
  server with another command, and failing it when the hook fails),
  `broker.test.ts` (a launch starting the declaring part, whose hook
  registered in `activate` answers the first time; what a hook returns
  checked; a server no part declares refused; `get`
  and `set` forwarded with the part's Workspace, refused without the
  capability, `onDidChange` told for its Workspace only), `services.test.ts`,
  `servers.test.ts` (a part's server's package), `hosts.test.ts` (the
  broker told).
- **Left.** The Editor's own save of either file (and an external edit)
  told at once; the Settings window showing a Workspace's settings.

#### The settings tree (decision 24)

Decision 23's Workspace settings with a layer under them that is the
person's, and the one place a server's settings are written. What follows
supersedes decision 23 where they differ; the rest of it stands.

- **The layers**, lowest first, merged as decision 23 merges (objects key
  by key, any other value replaced whole):
  1. a part's own defaults for its server (`servers[].settings` of its
     manifest, `LspServerConfigWire.settings`): the extension's, below
     everything the person writes;
  2. `editor-settings.toml` in DevHub's settings directory, beside
     `settings.toml` (`USER_SETTINGS`; `~/.config/devhub/`,
     the profile's directory for another profile, which is seeded with it
     as with `settings.toml`): the person's, for every Workspace;
  3. the Workspace's `.vscode/settings.json`;
  4. the Workspace's `.devhub/editor-settings.toml`, named as the
     person's file is, since it is the same kind of file (it was
     `.devhub/settings.toml`, the name of DevHub's own file; one left at
     that name is not read and is said, `RETIRED_LAYER_FILES`, and
     `settings check --file` refuses it naming the new one).

  Main reads 2–4 (`WorkspaceSettings`, `model/workspaceSettings.ts`'s
  `workspaceSettings({ person, vscode, devhub })`, in `SETTINGS_LAYERS`'
  order) and sends them as one
  tree; the host puts 1 under it (`LanguageServer.#settings`), so
  `workspace/configuration`, `didChangeConfiguration`, the
  `init_options_section` and DevHub's own `ruff.path` and the like are
  all answered from the whole. A part's `initializationOptions` is the
  section's lowest layer, under the tree.

- **TOML, VS Code's keys.** `editor-settings.toml` is TOML like the rest
  of DevHub's files, and a key there means what TOML says: VS Code's
  setting id is written as TOML's dotted key or tables
  (`rust-analyzer.check.command = "clippy"` and `[rust-analyzer.check]
command = "clippy"` are the same path). A quoted `"rust-analyzer.check.command"`
  is one key with dots in it, which names no setting: it is left out and
  said, with the spelling that is the path. Only VS Code's JSON reads a
  **top-level** dotted key as a path, as VS Code does; a key inside a
  value is the server's own and kept whole in every file
  (`[deno.suggest.imports.hosts] "https://deno.land" = true`). This
  supersedes decision 23's "every dotted key a path, at every depth";
  `withSetting` writes a key's dots as tables. What a file gives that names no setting is
  said, never taken quietly (`settingsTree`): a key with an empty part
  (`"a..b"`, `""`) or a part `__proto__` is left out, a setting VS Code's
  file gives twice (`"a.b"` and `"a": { "b" }`) takes the later one, and
  a language override is left out (in
  `.vscode/settings.json` as what DevHub does not read; in the two TOML
  files as a key it does not take).
- **Out of `settings.toml`.** `[editor.language_servers.<name>] settings`
  is refused on load (`unknown_key`, the hint naming
  `editor-settings.toml` and its spelling), never read: one fact in one
  place, and no shim. What says how a server is run stays there:
  `command`, `package`, `version`, `languages`, `root_markers`,
  `root_required`, `disable` and `init_options_section`. A server's
  `initializationOptions` are a section of the tree, which
  `init_options_section` names (rust-analyzer's is its settings section;
  a csharp-ls's `AutomaticWorkspaceInit` is a section of its own,
  `[csharp-ls]`): `init_options` is refused as `settings` is, the hint
  naming that spelling, so nothing is written twice and there is one
  place a server's options are written. A settings server's
  `LspServerConfigWire.settings` and `initOptions` are `{}`.
- **Watched.** `editor-settings.toml` is read on this Mac and watched as
  `settings.toml` is: its folder (and a link's target's) through
  `watchSettingsFile` (`runningSettings.ts`), which calls
  `WorkspaceSettings.checkUser`; an edit re-reads every Workspace already read, and
  each whose tree changed is told as a write is (`host/workspaceSettings`
  → `workspace/didChangeConfiguration`, `broker/workspaceSettings`). It is
  never written by DevHub; `workspace.settings.set` still writes
  `.devhub/editor-settings.toml` alone, in place, and `null` is still refused.
- **What could not be taken** (any of the three files: one DevHub could
  not open or parse, a key that names no setting, a person-only key of an
  untrusted folder) is said in main's log, in the log of each of the
  Workspace's hosts as it starts (`the settings: …`), where the Editor
  shows it, and to the person as a standing condition, one per scope (the
  person's file, or one Workspace: `settings-tree:<id>`, through
  `publishCondition`), up while it holds and taken down when it is
  mended or the Workspace closes; a broken `editor-settings.toml` is said
  when its watch fires, whether or not a Workspace reads it. A file that
  does not read, or a Workspace whose folder is not found on its machine,
  stands at what each file last gave that did, as `settings.toml` does,
  and is empty only if it never read; a file that is removed is gone.
  Whether a folder is trusted not told counts as not trusted. A host
  whose tree could not be read at all keeps the tree it last had, and
  that is said (`failed`). A language override in `.vscode/settings.json`
  is only logged: it is VS Code's file, where it is not wrong. Every read
  of a layer's file goes through one parse (`parseLayer`, by the table's
  `format`); `settings check` reads with it and, for `--workspace`,
  through `WorkspaceSettings.inspect`, which says and tells nothing.
  `--file` knows a file by its path in the folder or its own name, and a
  draft by `--as <name>`; any other name is refused.
- **What has no Workspace reads up to the person's layer.** A `ui` part's
  server (in the UI host, serving every Workspace) is given the tree of
  `editor-settings.toml` alone over its part's defaults
  (`WorkspaceSettings.personState`, `ExtensionHostsPorts.personSettings`),
  and is told its change (`host/workspaceSettings` to the UI host, from
  `onDidChangePerson`), as a Workspace's servers are told theirs.
- **Wire** (`EXTENSION_HOST_PROTOCOL` 7): `HostConfiguration.workspaceSettings`
  is always sent; the meaning of `LspServerConfigWire.settings` (now
  under the tree) and of `HostConfiguration.workspaceSettings` (now with
  the user layer) changes.
- **Tests.** `workspaceSettings.test.ts` (the three files layered; a
  top-level dotted key a path and a nested one not; `withSetting` below the
  top level; `editor-settings.toml` read, its edit told, a broken one said
  and empty, removed), `client.test.ts` (the tree over a server's own
  defaults, a default back when the tree drops the key), `config.test.ts`
  (`settings` refused with the hint), `servers.test.ts`,
  `profileSeed.test.ts`.

#### As built (decision 16)

- **Hosts follow the Workspace, not the page.** `ExtensionHosts.sync(open,
active)` (`main/extensionHosts/hosts.ts`), called from
  `AppController.publishLayoutState` with every open Workspace (not
  closing) and the active ones: `model.selectedWorkspaceId()` and the
  Orchestrator's Editor tab's Workspace. A Workspace opened has its hosts
  (and the UI host) started; one closed has them ended. A host started
  with no Editor page keeps its end of the page port unstarted
  (`Run.pageEnd`, queued as a port is) and hands it, with each host's
  state and the placing failure, to the page that attaches; side pages
  never needed the Editor page (their port is the UI host's). `detachPage`
  leaves the hosts running; a page that attaches after another one (reload,
  `:restart`) has its Workspace's hosts made again, since a link's ports
  are fixed when it starts. Relied on, not checked in Electron here: a
  `MessagePortMain` transferred before `start` carries what was queued
  (a host says nothing on it before the page asks).
- **Activity.** `INACTIVE_STOP_MS` = 5 minutes, a named constant (no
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
  `failed` with why, in the status bar like any. The idle stop
  (`IDLE_STOP_MS`, `idleStopMs`) is gone.
- **Parts** (`Broker.suspend`/`resume`): the Workspace's `machine` and
  `toolchain` instances not `down` are stopped as `broker/configure` stops
  one (`part/stop`: `deactivate`, killed 5 s after), each noted in its
  call log and remembered; `startup` is held while suspended. Resume
  waits for the stops, `#ensure`s each remembered part and runs `startup`;
  each that does not start is in `failures`, which main shows as an app
  error (`ExtensionHostsPorts.failed` → `publishError`, "An extension").
  `ExtensionHostsPorts.failed` also says a host `down` while no Editor
  page is attached to show it. Pages keep their state in the renderer; a
  part's storage is main's and is untouched; a page's `ui` part is
  DevHub's, not a Workspace's, and runs on (a call it makes into a
  suspended Workspace starts that part, as any call does).
- **Measured** (Linux, VmRSS a few seconds after start, idle):

  | Process                                               | Node 22    | Electron 43 as Node |
  | ----------------------------------------------------- | ---------- | ------------------- |
  | a machine+toolchain host                              | 48 MB      | 106 MB              |
  | a machine host / a toolchain host                     | 48 MB each | 106 MB each         |
  | an idle part process (`--part`, `parts.real.test.ts`) | 49 MB      | —                   |
  | bare `node -e` (for scale)                            | 37 MB      | —                   |

  The UI host is a utility process (`--ui` needs Electron's
  `parentPort`), so it was not run alone: it is the same program, ~the
  Electron row. A stop frees each part's and server's whole process (here
  49 MB per part, plus a server's own); the hosts, ~48 MB each with Node,
  stay.

- **Tests.** `hosts.test.ts` (hosts with no page, ends handed later; a
  page after a page gets new hosts; closing ends them; suspend after the
  delay and not before, resume, a part that did not come back said; a host
  down with no page said), `lsp/client.test.ts` (stopped, the same
  documents again, diagnostics again; a server whose program went is
  `failed`), `broker.test.ts` (parts stopped, started again, answering
  again; a failure returned).

## Open questions

None is left open: the two this design had (where the Review extension
lives, and its keys in the file) are decisions 11 and 12.

## What this changes elsewhere

- `editor.md`: its decision row "LSP, extensions" and its section "Later:
  language servers, extensions, Copilot" point here.
- `bundled-binaries.md`: the delivered Node; language servers among "the
  person's programs"; the extension download exception (XN, XT2).
- `remote-ssh.md`: `~/.devhub-server/{node,extension-host,extensions}/`
  (XN, X1, XT2).
- `process-model.md`: the UI, machine and toolchain hosts in "What runs
  where today" (X1), and the broker and the UI part runner (XT3, XT4).
- `review.md`: rewritten for the Review extension, and the in-tree tab's
  files removed (RV4). `[orchestrator.texts]`' `review_*` keys move to the
  extension's settings (RV4).
