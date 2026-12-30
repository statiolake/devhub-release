# Extensions

What an extension of DevHub is, where its parts run, what it may do, and
how DevHub runs it. What an author writes against, member by member, is the
package `@devhub/api` (`packages/extension-api/devhub.d.ts` and its `std`
modules), which is read alone; this document says what the package does not:
the hosts, the broker, trust and grants, installing, and why. Language servers
(the client, their settings, how each feature is drawn) are
[`language-servers.md`](language-servers.md)'s, the plain editor
[`editor.md`](editor.md)'s, and a Workspace's machine and container
[`container-workspaces.md`](container-workspaces.md)'s. The decision records are
[`decisions/editor-extensions.md`](decisions/editor-extensions.md).

To write one, start from `packages/extension-api/examples/parts/`, a whole
extension: its manifest, a `ui` part, a page in a web frame, and the build that
packs it. Then read [What an extension is](#what-an-extension-is) for the
manifest, [Roles](#roles-where-each-part-runs) for which part does what,
[Capabilities](#capabilities) for what to ask the person for, and
[The page](#the-page) or [Web frames](#web-frames) for what it draws. It is
installed from an immutable GitHub release
([Packaging](#packaging-versions-updates)).

An extension is a GitHub repository named in `settings.toml`. It is made of
parts, and each part says by **role** where it runs. DevHub places each part,
and every call between parts, or into DevHub, goes through one **broker** in
DevHub's own process on this Mac, which holds it to the **capabilities** the
manifest declares, the person allowed and, for a part off this Mac, the
settings grant its host.

## Roles: where each part runs

One mechanism, whatever the extension is about and wherever its parts run,
like VS Code's `extensionKind` but per part. DevHub's own pieces are placed by
the same three roles:

| Role        | Where                                                                                                                                                                       | One instance per | DevHub's own pieces in it                                                                                   | What an extension part does there                                                                           |
| ----------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------- | ----------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------- |
| `ui`        | this Mac: the **UI host** (a utility process: the broker, and the servers `ui` parts declare) and the **UI part runner** (a sandboxed renderer: the `ui` parts, as Workers) | DevHub           | pages and floats (drawn by the Editor page), the command line, notifications, the broker                    | its page, its sign-in, anything about DevHub as a whole, a server that needs only document text (Copilot's) |
| `machine`   | the Workspace's machine: this Mac or its SSH host, the **machine host**                                                                                                     | Workspace        | Editor files, hot exit, file watching, `rg` search, git, the Workspace terminal (`container-workspaces.md`) | work on the files and the machine's programs (`docker`)                                                     |
| `toolchain` | the Workspace's container when it has one, else its machine, the **toolchain host**                                                                                         | Workspace        | language servers and the LSP client, `:!` and filters, the container terminal                               | work that needs the language tools (`pahcer run`, a build)                                                  |

- **Without a container, `toolchain` is `machine`.** The two are one host
  process, and no part knows the difference.
- **A `machine` or `toolchain` part's Node is the place.** It uses
  `node:fs` and `node:child_process` where it runs, under its seat-belt
  flags ([Permissions](#permissions-capabilities-the-broker)).
- **A `ui` part has no Node**, no filesystem and no network ([The `ui` part
  runner](#the-ui-part-runner)): what it does on the Mac goes through a
  capability. A server it declares is started by the UI host, DevHub's own
  code, not by the part. It is DevHub-wide, so it reaches one Workspace's
  services through `ctx.workspaces`, where the other two have their own.
- **Unlike VS Code, every role may read the `ui` side**: the active editor
  and its selection, the open files, the theme, the Workspace's facts, and may
  notify and ask, with no `ui` part of its own to relay them. In VS Code a
  workspace extension must ship a UI extension for that; here the cost is
  designed instead ([Capabilities](#capabilities)).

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

**One host program**, `apps/desktop/src/extensionHost/`, is built into one
file, `out/extension-host/host.js`, and started with its roles (`--ui`, or
`--machine`, `--toolchain` or both, with `--workspace=<id>`). It imports
neither `electron` nor `main/` (`purity.test.ts` holds its imports and its
bundle). With `--ui` it is the broker and the LSP client of the servers `ui`
parts declare, a utility process of main's, and runs no extension code. A
Workspace's hosts are the same program run by the Node of the place, here
too: main starts each one way, `Runtime.nodeProgram()` for the Node and
`spawnStream` with a link for the bytes, and only the place differs. Off this
Mac the program is delivered first ([`remote-ssh.md`](remote-ssh.md)), and
which Node a host or a container gets, and where there is none, is
[`bundled-binaries.md`](bundled-binaries.md#node-on-a-host)'s.

- The program is **CommonJS with a `package.json` saying `"commonjs"` beside
  it**, here and on every place: the app's own `package.json` says `"module"`,
  a host's home says nothing, and neither then decides how Node reads it.
- At start it sends `console.log`/`info`/`debug` to stderr, since stdout is
  the frames, and deletes `ELECTRON_RUN_AS_NODE` from its own environment, so
  nothing it starts inherits it.

**The build is the protocol.** There is no protocol number: a host says the
sha256 of the `host.js` it runs in `host/hello`, and main holds it to its own.
A host of another build is told nothing, is stopped, and is `down`, with why,
and not started again. On this Mac that is a `host.js` rebuilt under a running
DevHub, which reopening it ends; on a host or in a container it is a copy
changed after it was delivered, and removing its `extension-host/<digest>`
directory has it delivered again.

**The duplex stream.** `spawnStream` carries a program's output to a `sink`.
Its stdin is a pipe DevHub holds open and never writes to, unless the request
has one of two ends for it, never both:

- **`source`**: one port whose messages are its stdin (`StreamEnds`,
  `main/terminal/streamRun.ts`, says what each does). The port is started where
  the child runs, so main never sees a byte.
- **`link`**: several ports by the number the far program knows each by,
  framed onto its stdin and stdout by the process host
  (`terminal/streamLink.ts`; the frame is `src/ipc/frames.ts`'s), so a remote
  host's ends cost main nothing. `stdout` then yields none.
  - A port closed here sends its `end`; an `end` from the program closes the
    port here; once every port is closed, from either side, stdin is closed;
    stdout over closes every port. A frame for a port already closed here is
    dropped: it crossed the `end`.
  - A frame that breaks the rules, or names a port the link does not have,
    ends the stream, and `ended` rejects saying why. Stdout that ends inside a
    frame is weighed last (`StreamFault`): only a program that ended on its own
    fails for it.
- **Checked on Electron 44.** The link reads a port's `close` as its
  `end`, so it relies on a `MessagePortMain`'s messages posted just before
  `close()` arriving before the close event. They do, in order, in each
  case `test/extensionHost/` holds: both ends in main with the far end
  started only after the close; the far end in a utility process that
  starts it 300 ms late (50 messages); and the far end transferred to a
  utility process only after its peer had closed.

The conversation engine's brokered streams refuse `source` and `link`.

**The port mesh.** Main is on none of the traffic: for each Workspace it makes
a pair of ports between every two participants that talk (the Editor page and
each host, the Editor page and the UI host, the UI host and each host, and the
UI host and each `ui` part's Worker) and hands each its end; a remote host's
ends are held by the process host, as a link. Extensions' pages have a port of
their own to the UI host ([Drawing a page, and its
surfaces](#drawing-a-page-and-its-surfaces)). It keeps one control port per
host. A link's ports are fixed when the host starts (`HOST_LINK_PORTS`).

There is no port between the machine host and the toolchain host, nor
between two Workspaces' hosts. A `machine` part's call to its `toolchain`
part goes through the broker on this Mac, a round trip through the Mac for
a container on an SSH host. That is accepted: parts' calls are control,
and bulk bytes travel as files or `frames.serve`. The direct pair would be
the one path a compromised host could use without meeting the broker.

What is said on every port is one JSON-RPC 2.0, typed in
`src/ipc/extensionHost.ts` (`RpcMethods` and `RpcNotifications`, with
`ipc/extensionBroker.ts`'s rows), which the hosts, main and the
pages share, and is JSON on every port. Anything malformed or unanswered is
said, never dropped.

**Lifecycle.** When a host starts and stops is the next section's. When one
ends:

- **A link that drops.** An `ssh` or a `docker exec` that drops gives its
  host EOF on stdin: it ends its children and exits. The page shows its
  servers and pages as disconnected. So is a host that could not be started
  at all (no Node, a program that could not be written, a place that was
  refused), and one that says no `host/hello` within `HELLO_MS` (`hosts.ts`)
  of its start: it is ended, and whoever waits for it is told so with the last
  lines of its stderr. Main starts a disconnected host again on a wake, when a
  machine connects, or on the next request, and the page opens its documents
  in it again.
- **Restarts.** A host, part or server that dies on its own is restarted as
  often as `EXTENSION_RESTARTS` allows (`model/restartBudget.ts`; VS Code's
  rule), then stays down with the last lines of its stderr in the message. A
  page that goes, or starts again, is never charged to it.
- **The UI host.** Since a link's ports are fixed, a UI host started again
  starts every Workspace's hosts again, not charged to them. One that says no
  hello is `down` until 再試行 ("Drawing a page, and its surfaces") starts it once
  more.

**Documents and the language servers' answers** go between the Editor page
and the hosts directly (`editor/page/hosts.ts`, `hostDocuments.ts`,
`hostAnswers.ts`). An open document is named by an id new at each open, never
by a buffer number, so an answer that crossed its close is dropped.

- **Which buffers.** A file buffer with a path that has been read and is not
  in Monaco's large-file mode; never a list, a page, or an untitled, loading or
  refused one. Each goes to every host with a server that takes its language,
  the Workspace's and the UI host alike, so a `ui` part's server is fed like
  any other.
- **The version is the page's**, one count per buffer that only grows
  (`PageHosts.version`): Monaco's version id starts again with a new model. A
  language server's edit, `editor.edit` and what every member tells of a
  document count by this one.
- A file read again into a new model and a change of line ends are sent as the
  whole text; a new language or a new name closes the document and opens it
  again; a `doc/save` follows a write that landed.
- **Merging** (`MERGE`, `hostAnswers.ts`). A request goes to every server that
  provides the feature for the buffer, the Workspace's hosts' first, the UI
  host's last. Jumps, references and code actions are every answer in that
  order, hover the texts one after another, completion every item; where two
  answers would not make one (a rename, a formatting, an outline, signature
  help), only the first server is asked. It fails only when every server
  fails, with the first error. Diagnostics are every server's, sorted by start
  then severity.
- **A host that went** is asked for again at the next request or the next
  document opened, once per drop. What a closed port's host provided and
  diagnosed is forgotten at once. The status bar says it as an item of its own
  (「ホスト切断」, 「ホスト停止」), its tooltip saying which and why.

### Hosts always up; the heavy things follow activity

- **Hosts follow the Workspace, not the page.** Every open Workspace has its
  hosts from when it opens until it closes (`ExtensionHosts.sync`,
  `main/extensionHosts/hosts.ts`). The UI host starts with the first of them,
  whether or not a part runs, since it must be there when a link's ports are
  made, and lives until DevHub quits.
- **The page that attaches takes what waits.** A host started with no Editor
  page keeps its end of the page's port unstarted, and hands it, with its
  state, to the page that comes (`generation`, `ipc/extensionHost.ts`, says which
  of two ends stands). A page that goes leaves the
  hosts running. A page that attaches after another one (a reload, `:restart`)
  has its Workspace's hosts made again, for the fixed ports' reason.
  Extensions' pages need no Editor page. Relied on, not checked in Electron: a
  `MessagePortMain` transferred before `start` carries what was queued (a host
  says nothing on it before the page asks).
- **Activity.** A Workspace not on screen for `INACTIVE_STOP_MS` has its
  language servers and its `machine` and `toolchain` parts stopped; its hosts
  stay. The constant has no settings key: `[editor]` has no natural place for
  it.
  - Each server is kept with its documents, and starts again with them when the
    Workspace is on screen again. One that does not come back is `failed` with
    why, in the status bar like any.
  - Each part that was running is stopped as any part is (`deactivate`, then
    killed), remembered, and started again, then the `startup` ones; one that
    does not start is shown as an error. A page's `ui` part is DevHub's, not a
    Workspace's, and runs on; a call it makes into a suspended Workspace starts
    that part, as any call does. Pages and storage are untouched.
- **Measured** (Linux, VmRSS a few seconds after start, idle):

  | Process                                               | Node 22    | Electron as Node |
  | ----------------------------------------------------- | ---------- | ---------------- |
  | a machine+toolchain host                              | 48 MB      | 106 MB           |
  | a machine host / a toolchain host                     | 48 MB each | 106 MB each      |
  | an idle part process (`--part`, `parts.real.test.ts`) | 49 MB      | —                |
  | bare `node -e` (for scale)                            | 37 MB      | —                |

  The UI host is the same program, so about the Electron row; it was not run
  alone. A stop frees each part's and server's whole process; the hosts stay.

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

The extension's own release workflow builds it: into a draft release, published
once every asset is uploaded, since an immutable release takes none after (a fix
is a new tag). DevHub never runs `npm` or a build. `@devhub/api` and its `std`
modules are marked external in the bundle: the hosts provide them ([The standard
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

Each field is declared once, with its type and why a value is refused, in
`src/model/extensions/manifestShape.ts`; the rules between fields are in
`manifestCheck.ts`. An unknown key anywhere is refused. What each is for:

- **`parts`**, by role, each with its `main`, and two lists that are two
  different things. `node` is the seat belt of the part's own Node process in
  its place (`machine` and `toolchain` only): the paths it may read and write
  (`fs`), the programs it runs (`exec`), `worker` to start Workers and `net`
  ([Permissions](#permissions-capabilities-the-broker) says which of them Node
  holds it to). `capabilities` is what the broker grants it
  ([Capabilities](#capabilities)).
  - A path of `node` is absolute or starts with `${root}` (the Workspace's
    folder as the part's place sees it) or `${extension}` (the extension's
    directory there). `fs.read` may also hold `${git}` as a whole entry: the
    git directories of the repository the folder is in, found by the part's
    host before it starts it (`flags.ts`, `gitReadPaths`: the `.git` from the
    folder upwards, and for a linked worktree its git directory and common
    directory, which are in the main checkout), none outside a repository.
  - A part reaching this Mac through `host.*` declares what it reaches in
    `host`, `{ fs: { read, write }, exec, net }` (paths, programs, origins); the
    capability without its list, or the list without the capability, is
    refused.
- **A part's `servers`**: the language servers it runs, each an `id` (unique
  across the parts), a `command` and its `languages`, or a mason-registry
  `package` DevHub installs, with its `version` (`machine` and `toolchain`
  only). A server belongs with the part whose place it needs: `toolchain`
  as a rule, `machine` for one that needs the machine but not the toolchain,
  `ui` for one that needs only document text (Copilot's). A `ui` part's server
  is started by the UI host on this Mac, with the Mac's files and network, so
  declaring one is the `host.exec` capability in effect: Allow's list shows it
  as that, with its command.
  - In `command`, `${extension}` and `${root}` are as above and `${node}` is
    the place's Node. `${root}` is not for a `ui` part's server, which serves
    every Workspace: such a server is not run, and said.
  - `initializationOptions` and `settings` are its defaults, the lowest layer
    of [the settings tree](language-servers.md#the-settings-tree);
    `initOptionsSection` names the section of the tree laid over the first
    (alone without one). Their strings may hold `${devhub.version}` and
    `${extension.version}`; any other `${…}` is refused at install.
  - `enabledBy` names one of the extension's own boolean settings that gates
    its serving ([Serving per
    document](language-servers.md#serving-per-document)). `statusCommand` and
    `statusPage` say what a press on its word in the status bar does ([A
    server's word in the status bar](#a-servers-word-in-the-status-bar)).
- **`page`**, `{ title, icon? }`: it needs a `ui` part with the capability
  `page`, and the capability needs it. **`command`**: `palette`, `task` and
  `fileTree` entries, each `{ id, title }` (a task's also `key` and `when`, a
  row's `when`) and what is said of it under
  [Commands](#commands); an `id` is a subcommand of its own, so two entries
  with one are refused. `command.part` names the part that registers them (the
  `ui` part, else the first). `ex`, a name as a Vim user command's, is an
  Editor extension's (`"editor": true`) alone.
- **`activation`** lists only what starts the extension before it is used:
  `startup` and `language:<id>` ([Activation](#activation-and-processes)).
  Opening its page and running its command start every extension, so `page` or
  `command` there is refused, saying to remove it.
- **`secrets`**: each slot names the part that may read it, which must declare
  `secrets`; and `secrets` needs a slot.
- **`settings`**: `{ type, default, description, scopes? }`, declared as
  DevHub's own are. `scopes` is where a value may be held (`global`,
  `language`, `buffer`; default `["global"]`; `global` required, `window`
  refused: an extension's setting is a fact of a document, never of a pane).
  An extension says nothing of whether a repository's files may set one: they
  are read only in a trusted folder, whatever they hold ([Settings](#settings)).
  A server's `personOnly` and a setting's `scope`, which did, are read by
  nothing: a manifest that has one loads, and Settings ▸ Extensions says so in
  its row.
- **What it may not say**: when its page or a palette entry is shown
  (`page.when`, an entry's `when`, `files`; [What is shown is the
  person's](#what-is-shown-is-the-persons)), or where its page stands
  (`page.placement`, a `chord`). Each is refused, saying to remove it.
- **One API version**, `apiVersion`. DevHub supports exactly one, with no
  shims, and another is refused at install, saying which API it is written
  for, which this DevHub has, and which of the two to update. One already
  installed is not run, and that is said (in the log, as a notice, and in
  Settings ▸ Extensions, as 「API が古い」 or 「API が新しい」, with no Install
  button: installing it again would not help).

**The package** `@devhub/api` is this repository's `packages/extension-api/`.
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

**The `hosts` table.** A key is an SSH host's DevHub name (its machine host:
the `machine` part, and the `toolchain` part of a Workspace with no
container), `<name>/toolchain` (its containers' `toolchain` part), or
`local/toolchain` (this Mac's Docker, remote as every container is). `local`
alone is refused, since a part on this Mac has its capabilities once allowed.
A grant of a capability that is not host-sensitive, or that no part at that
key declares, grants nothing and is a diagnostic. `secrets` and `hosts` are
checked against the installed manifest, each problem said in the settings
window (`main/extensions/checks.ts`; the whole access rule is
`model/extensions/capabilities.ts`').

An extension's own settings are not in this table (a `settings` key here is
refused, with where they moved): their values are those of the [settings
tree](language-servers.md#the-settings-tree), under the name in its manifest, as
a server's are, a language's in its `[language.<id>]` section (the notation of
[`editor.md`](editor.md) "Settings"):

```toml
# ~/.config/devhub/editor-settings.toml, or a Workspace's .devhub/editor-settings.toml
[docker]
interval = 3000                           # a value of the type the manifest declares

[copilot]
enabled = false

[language.typescript.copilot]             # a setting whose manifest declares the language scope
enabled = true
```

**They are settings like DevHub's own**: main reads each enabled extension's
declarations into the Editor's kind (`extensionSettingDeclarations`, key
`<name>.<setting>`), so the one resolver, `:set` and its kind, their
completion, `--persist` and `--help` take them as they take `editor.*`, and
their layers are DevHub's: the files, this run's one layer (gone when DevHub
quits), and a buffer's own value.

A part's `settings.get` answers from the files and the run's layer: its
Workspace's tree, or for a `ui` part, which serves every Workspace, the
person's file alone. A buffer's value is the Editor page's, told by
`ui.active()`. The broker holds what each part was given and tells
`settings.onDidChange` when what `get` gives would change; a part that does
not subscribe keeps what it started with. `settings.set` needs no capability:
it changes only the extension's own settings, and only for this run.

**Trust and the layers.** A repository's own files are read only when its
folder is trusted ([language-servers.md](language-servers.md)), so what they
hold needs no other rule. A value the declared type refuses is left out and
said, each language's copy of a setting (`[language.go.copilot] proxy`) as the
plain key is. The run's and a buffer's values are the person's own (typed by
them, or set by the extension itself through `settings.set`), so they are
taken as they come; a repository cannot reach them.

### Packaging, versions, updates

- **Nothing installs, updates or asks by itself.** `settings.toml` is the
  declaration, dotfiles' to manage. DevHub's start reads the lock and runs what
  is installed at the declared tag and allowed, and nothing else. Nothing is
  bundled either: the app carries no extension, and the install below, through
  the person's `gh`, is the only path.
- **Fetch.** `gh release download <tag> -R owner/repo -p
devhub-extension.tgz`: the person's own GitHub sign-in, so it works for
  private repositories with no token of DevHub's. It is an exception to
  "nothing downloads while DevHub runs" (`bundled-binaries.md` lists them
  all): the URL is GitHub's, for a repository the person named. A tag is an
  argument to `gh`, so one that is not `[A-Za-z0-9][A-Za-z0-9._+-]*` is refused.
- **Only immutable releases** (`main/extensions/install.ts`). Before
  downloading, the release must be one GitHub reports as immutable
  (`immutable: true`; an absent field is a refusal): once published, its tag
  cannot move and its assets cannot change, and GitHub signs a release
  attestation (Sigstore) naming each asset's sha256. After downloading, `gh
release verify-asset` checks the asset against that attestation, and DevHub
  reads the attested statement itself: a release attestation of this repository
  and this tag, naming `devhub-extension.tgz` with the downloaded bytes' sha256.
  A failure is a refusal naming the repository, the tag and what failed (gh's
  own words when gh refused); a `gh` with no `verify-asset` is told to update.
  `gh release verify` is not run as well: `verify-asset` already verifies the
  release's attestation. There is no setting that skips this. Only installing
  checks the release: what is installed and locked is loaded at start without
  asking GitHub again.
- **What an asset must be**, asked before anything is unpacked or locked: a
  manifest DevHub takes, every part's `main` in the asset, the manifest's
  `version` equal to the tag without its `v`, and nothing one extension alone
  may hold that an enabled one already does. That is `links` and a task entry's
  `key` (`extensionConflict`): a conflict refuses the install, and at load
  keeps the later one in the settings' order from running, which is said. The
  archive holds files and directories only: `..`, an absolute path, a
  backslash, a link, a device, a pax header, a duplicate or a file inside a
  file refuses the whole of it before anything is written (`tgz.ts`).
- **The lock**, `<userData>/extensions/lock.json`, records each install: the
  repository, tag, sha256, the capabilities approved by part, and when. An
  asset whose bytes differ for the same tag is refused, because the tag was
  moved, until the person has DevHub forget the extension (`devhub --tell
extensions forget <owner/repo>`, or its row of the command line); its next
  install is then asked about again. It stays as a second check beside the
  attestation: it also holds what an earlier install saw. A lock that cannot be
  read is said in the settings window and never replaced by an empty one; until
  it reads, no extension runs and none is installed.
- **An approval is of the bytes the person was shown.** The same tag with the
  same sha256 installed again keeps it; any other bytes, a new version's
  included, clear it and wait for Allow, whether or not they ask for more. It
  holds only while it covers every capability the manifest asks for
  (`approvedFor`).
- **On disk.** The asset is unpacked, through a staging directory, to
  `<userData>/extensions/<owner>/<repo>/<tag>-<sha256>/`, from which this Mac's
  parts run, and is kept beside it. Off this Mac it is delivered to
  `~/.devhub-server/extensions/<sha256>/` in the part's place, the machine or
  the container, once per place per sha256; the bytes must be the digest
  (`deliver.ts`).
- **Newer releases.** Main asks for each repository's releases daily and when
  the settings window opens, and offers the newest published one that carries
  the asset. One that is not immutable is still offered: Update then refuses it
  with its reason, rather than the window saying nothing.

**Settings ▸ Extensions** (`src/settings/ExtensionsGroup.tsx`,
`main/extensions/service.ts`, `presses.ts`) shows every extension
`settings.toml` declares, those that do not match it first, each with its
switch (`enabled`) and its state, one fact read in one place
(`ExtensionService`: the lock, the unpacked directory, the manifest, the
approval, and the broker's instances):

- **not installed**, or "v0.6.0 is installed; the settings name v0.7.0":
  **Install v…** or **Update to v…**;
- **not allowed**: installed at the declared tag and not allowed; it does not
  run. What it asks for is listed under it, part by part, with **Allow v…**;
- **installed and allowed**: "starts when used", **running**, or **failed** (a
  part whose `activate` threw, one `down` past the restart rule, or one
  restarting after a crash, with the part's own words) with **Retry**, which
  has the broker let go of those parts so the next event starts them afresh;
- **damaged** (its directory gone, its manifest unreadable): **Install v…
  again**; **written for another extension API**: no button
  ([What an extension is](#what-an-extension-is), its `apiVersion`); **in
  conflict** with an enabled extension before it: no button,
  turning one of the two off helps;
- the manifest's problems with the person's `secrets` and `hosts`; "v1.3.0
  available", with **Update**, or why GitHub could not be asked. A manifest key
  nothing reads any more is a remark for the extension's author, not a problem
  of the person's;
- last, an installed extension the settings do not name, "not in settings",
  which does not run.

The rows are a state of main's, told again whenever the lock, the settings, a
press or a part moves it. They never wait on GitHub: they are what is on this
Mac, and its answer only adds to them. Until the first rows come the screen is
already this one, its state lines saying so, never a different first screen.

**The presses.** **Install** fetches the tag, checks it, locks and unpacks it,
and answers what it asks for: the row shows that list with **Allow v…** and
**Not now**. **Allow** records the approval in the lock, and the broker, the
pages and the command line hear it at once. **Update** to a newer release is
the same, and its Allow also writes `version` to `settings.toml`; it is refused
before anything is replaced while that file cannot be written. (Editing
`version` by hand, then the window's "Update to v…", is the other way.)

A press asks main for one act, which main runs to its end, one after another in
the order pressed, whether or not the window stays open; how far it is, is part
of the state. One that fails half way says what is done and what is not, in the
refusal's own sentence beside the row, and the same press again does the rest.
A press names the version that was on screen: if the settings name another by
then, nothing is done and that is said. The button says that it is working and
cannot be pressed again meanwhile.

**The start compares, as lazy.nvim does.** DevHub's start holds each declared,
enabled extension against what is installed (`extensionMismatch`): not
installed, another tag, damaged, or not allowed. If any differ, or the lock
cannot be read, it opens Settings ▸ Extensions, where they are listed first,
each with why, under one **Install / update all**. That press installs and
allows each in turn (one installed at its tag is allowed alone), each with its
progress and then its result: what it was allowed, or the refusal's own
sentence; one failing does not stop the next. Nothing is installed or allowed
without that press, and each row's own Install and Allow stay. The check is
level: closed with differences left, the window opens again at the next start.

**The hints.** While an enabled extension waits on Install or Allow, the
menu's Settings… says "Settings… (1 extension to install)" and opens the window
at Extensions, and `show_page:<owner/repo>` of such an extension says why it
has no page, with a button that opens the window there.

**`devhub --tell extensions list | update | forget <owner/repo>`**: `list` is
the settings window's status as lines; `update` is `list` with GitHub asked
again (it never changes `version`, which is the person's line to edit);
`forget` is the lock's. All three are the person's, refused to an Agent.

### Activation and processes

**Activation is lazy.** Every extension starts when it is first used: its page
is opened, or its place in the layout drawn for the first time (the `ui`
part), or one of its commands runs (the command's part). What must start it
earlier is the manifest's `activation`:

- `language:<id>`: a file buffer of that language in a Workspace's Editor. The
  parts whose servers take the language start, else every part: a `ui` part at
  once, a `machine` or `toolchain` part in that Workspace's host, now or when
  the host connects;
- `startup`: every part, the `ui` part when DevHub starts (it waits for no
  Workspace), the others when each Workspace's hosts do.

An event activates the part that handles it, and a call from another part the
part it calls. `activate(ctx)` runs once per instance, and `deactivate()` when
its host stops, or when the extension is disabled, updated or removed. The
process is killed (a `ui` part's Worker terminated) `DEACTIVATE_MS` after that,
and the part's next start on that host waits for its end.

**A part that can run the folder's code starts only where the folder is
trusted**, by the same check as a language server
([language-servers.md](language-servers.md), "In a folder that is not
trusted"). Which part can is read from what it declares
(`runsFolderCode`, `model/extensions/manifest.ts`): it is given the folder
(a path of `node.fs` that is `${root}`, `${git}`, in the folder or around
it) **and** starts programs (`node.exec`, or the `terminal` capability). A
part that only reads the folder and draws starts anywhere, as does one that
starts programs and is given nothing of the folder, and every `ui` part.

- A path of `node.fs` is in the folder when its text is, when its real place
  is, or when any link it passes stands in the folder, wherever that leads:
  the machine or container the part would run in is asked, by the rule a
  program is judged by (`main/trust/programPlaces.ts`). One of which that
  cannot be told counts as in the folder, and main's log says why. What the
  path itself names is what is asked about: a link somewhere below a granted
  folder is not looked for. It is asked at each start, again once the
  extension is delivered: a link that changes while the part runs is judged
  at its next start.
- Main answers the broker with why it does not start, which the person sees
  in 未信頼 beside the servers that wait, not as a failure of the extension; a
  part or page that calls it gets those words as the refusal. It starts by
  itself once the folder is trusted, and is stopped when it is not any more. A
  page on screen whose part was refused so is then told `onDidShow` again, so
  what it follows recovers without the person leaving it and coming back.

**One process per part instance** for a `machine` or `toolchain` part
(`extensionHost/parts/processes.ts`, `runner.ts`): the host program run with
`--part` by the place's Node, under its seat-belt flags, talking to its host
over Node IPC, in the place's login environment, with the folder as its
directory. A crash takes down one part: its page and its info say so, and the
restart rule applies. A host that ends stops its parts first; parts are forked
`detached`, so that the signal that ends a stream reaches only the host, and a
part whose IPC channel closes exits.

- **A part's `.js` is read by what is inside the extension's directory alone**
  (`parts/format.ts`): a `package.json` it ships, else its syntax (CommonJS
  that does not parse is an ES module). `main` is loaded with `require` (an ES
  module too), and with `import()` only when it has a top-level `await`.
  **`--permission` does not stop Node reading a `package.json` above the
  extension** (a `~/package.json` saying `"module"` made a CommonJS part ESM),
  which is why the load hook decides; and an `import()` of CommonJS source a
  hook gave resolves that file's `require`s outside the hooks, through lookups
  the permission model refuses, which is why `main` is required.
- Checked on Node 22 and Node 24: a forked child keeps its IPC under
  `--permission` without `--allow-child-process`; the hook serves both
  `import` and `require`; repeated `--allow-fs-read` flags add up, except that
  Node (22.23) denies a directory granted after a path inside it, so a path
  inside another is left out (`flags.ts`, `outermost`).

#### The `ui` part runner

- **The page.** Every `ui` part is a dedicated Worker in one **sandboxed page**
  (`main/extensions/uiRunner.ts`, `src/extensionUiRunner/`;
  `main/sandboxedPage.ts`, which an Agent's `browser run` script has one of
  too), made when the first part needs it. It is an **unattached
  `WebContentsView`**, not a hidden window: one would keep DevHub from quitting
  on Linux when its last window closes.
- **What confines it.** `sandbox: true`, context isolation, no Node in the page
  or its Workers, a preload that is the bridge for main's messages and their
  ports alone, and a session of its own, in memory, which serves the runner's
  files with **`UI_RUNNER_CSP` as a response header on every file**:
  `connect-src 'none'`, so no network, not even its own origin's; `blob:`
  modules and WebAssembly from bytes, never `'unsafe-eval'`. The session
  refuses every permission and cancels every http(s)/ws(s) request as a second
  guard. `backgroundThrottling` is off, since its timers find hangs.
- **A Worker ends alone.** An uncaught error, an unhandled rejection, or no
  answer to its pings for `HANG_MS` terminates that Worker. The page holds the
  part's port and relays it, so it can say why; the broker takes it as a
  crash. A part the broker stopped ends with no crash.
- **The page made again.** One whose process is gone, or that could not load,
  is dropped, and the broker's restart of each part makes it again, charged to
  its own restart rule, past which every `ui` part is refused saying why. A UI
  host that exits ends every Worker, not charged to the runner.
- **The part's code.** Main reads the bundle inside the extension's directory
  on this Mac and hands it over with the part's port. It is imported from a
  `blob:` module (Workers have no import maps), its `@devhub/api` specifiers
  rewritten to modules of DevHub's own (`moduleSource.ts`); CommonJS is wrapped
  with a `require` of `@devhub/api` alone. What needs Node (`std/watch`,
  `std/docker`) is refused by name, and anything else a bundle imports with "a
  ui part is one bundled file with only @devhub/api external".
- **WebAssembly** is compiled from bytes the bundle carries (esbuild's `binary`
  loader): `connect-src 'none'` refuses a `fetch` of the part's own
  `dist/*.wasm`, and no API member reads a part's file.
- **Checked in Electron** (`test/extensionHost/extension-host-under-electron.mjs`):
  a `fetch` to the runner's own origin and to a local server refused with the
  server never reached, so the Worker's own response-header policy is in
  force; `require`, `process` and `module` undefined; WebAssembly instantiated
  from bytes; a hung Worker and a throwing one terminated alone while another
  answers, the reason arriving before the port's close (a port closed from the
  renderer delivers its last message first); the renderer crashed and the UI
  host killed, each made again.

#### What is shown is the person's

An extension says what it contributes; it does not say when. Its page and
its palette entries carry no condition, and there are no file kinds.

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
- **Per task or row.** A `command.task` entry's `when: { taskHas }` and a
  `command.fileTree` entry's `when: { pathIs }` stay: they say which task or
  row an action applies to, as a context menu's entry is offered on what it was
  opened on, and read no file.

### The API

Every part gets the same `ExtensionContext`; what differs is its place and
which capabilities it has. Each member, what it does and the capability it
needs is `packages/extension-api/devhub.d.ts`'s. This section is what DevHub
does behind them.

**What is offered.** DevHub provides only contribution points that must blend
into the UI it manages (a sidebar view, context menus, calls into DevHub's
functions, the Editor's component embedded whole). What an extension draws in
its own area, such as a chart, is its own business: it draws it in its own
`frame` with whatever library it likes, and DevHub ships no component for it.

**Every member is a message to the broker**; none reaches into DevHub's
internals. `API_MEMBERS` (`src/model/extensions/apiMembers.ts`) has each one's
path, its kind and the capability the broker checks, `BROKER_MESSAGES` the
other direction; a test holds the first equal to the d.ts's members. So what
crosses is JSON (bytes as base64), and what needs the broker is async:
`settings.get` alone answers at once, from what the part was given. A `ui`
part, a process part and a later WASM kind see the same API, which is why the
d.ts is compiled with ES2022 alone: no Node, DOM or Worker types.

#### Commands

- **On the command line.** Each `command.palette` entry of an enabled
  extension is a command of the line (`Cmd+Q :`), named as a binding names it,
  `ext:<owner/repo>:<id>`, and titled as the manifest writes it
  (`model/commandLineEntries.ts`). Beside them are the extension's info and its
  log (`extension_info:<owner/repo>`, `extension_log:<owner/repo>`, not
  bindable). They are named only with a Workspace in view.
- **Running one** goes to the broker, which starts the manifest's
  `command.part` for the Workspace if need be and runs what it registered
  under that id. An id nothing registered is refused, naming the ids that are;
  the part's own failure is the error, in its words. An entry is run with no
  arguments: a part that needs input asks.
- **Info and log** are output buffers of the Workspace's Editor (`editor.md`
  "Command output"), which is brought to the screen with the keys where they
  were: for each part its place, state, Workspace, what it wants and what is
  approved; and the grants.
- **One `defineEx` per extension.** Only an Editor extension (`"editor":
true`) may have `command.ex`: `:Name sub args…`, its registered ids as
  subcommands. The page's registry is the built-in one with these, made as the
  page starts, so an extension installed while a page is open has its ex
  command at the next page. `:Name` alone opens the extension's page, or, with
  no page, is refused with the list of subcommands. The first word completes to
  the registered ids, the later ones to the part's `complete(args)`; a part with
  nothing approved completes nothing.
- The person's own commands (`commands.ts`, `user:`) are named from what their
  part registers, with the `title` each `register` gave.

#### Task entries (`command.task`)

An extension adds actions to a task's action area: the Orchestrator's popover
for a node, in the row of its quick replies, beside the recommended answer,
and the command line, for the task of the Agent in view. The Review
extension's 差分を開く is one. It is a point that blends into UI DevHub
manages: the entry is DevHub's button and key; what it opens is the
extension's own page.

- **The manifest.** `[{ id, title, key?, when?: { taskHas: "workspace" | "pr"
} }]`. `key` is one lower-case letter or digit, refused when it is the action
  area's own (`RESERVED_TASK_KEYS`) or another entry's of the manifest; of two
  enabled extensions taking the same key, one does not run
  ([Packaging](#packaging-versions-updates)). No capability gates an entry: the
  context is given only when the person chooses it on that task, and carries
  only ids.
- **Offered.** `model/taskCommands.ts` is the one rule, for the shell and main
  alike: the offers in the extensions' order and each manifest's, those whose
  `when` does not hold hidden, not greyed. Each key works anywhere in the
  popover but a field.
- **Running.** The shell sends ids only. Main builds the context again from
  the task, refuses an entry not offered on it, and runs it in the task's
  Workspace (else the one selected). The broker refuses a context for an id
  that is not an entry of its kind.
- What a task entry needs to bring a page that was never opened on screen is
  `pages.show`, the path of the person's `show_page:<owner/repo>`:
  `page.reveal` needs a page the part was already given.

#### File tree entries (`command.fileTree`)

The same, in the file tree's right-click menu (`docs/editor.md`, "Files: what
the tree does with them"): `[{ id, title, when?: { pathIs: "file" | "folder" }
}]`, after the tree's own items and a separator. The paths are given only when
the person chooses the item on a row, so no capability gates it either.

The page sends the repository, the id, the tree's root and the row's path. Main
refuses a path not under the root and an entry no enabled extension has; the
broker refuses a row beyond the part's reach ("Which files",
[below](#the-editor-api)), and a root above the Workspace's folder is given as
that folder. A failure is a notice under the tree.

#### UI services and UI state

- **Who answers.** The broker answers what it holds (`broker/services.ts`),
  the Editor page what is on it, and main the rest (`ext/service`,
  `main/extensions/services.ts`).
- **Another Workspace than its own needs `workspaces`**, and a `ui` part has
  none of its own. That rule is one function (`workspaceRefusal`,
  `ipc/extensionAccess.ts`), asked by the process that answers, before the
  member runs: main asks it of every member it is sent, whatever the broker has
  asked, and the broker of those it answers, or begins, itself. Whether a part
  may use the member at all is `memberRefusal`, the broker's. The members on an
  Agent, on the browser's page and on an open page of the part's go by
  **reach** instead, `workspaces` or not: a host part's own Workspace, a `ui`
  part's those it has a page open in.
- **`ui.active()`** is the current window of the Workspace's Editor page (a
  `ui` part's: of the page that last activated it), sent by the page when it
  differs from the last. A change goes to a host part of that Workspace and to
  every `ui` part. With no current window it is `undefined`.
- **Which Workspaces** `workspaces.list` and `get` know: every open one whose
  hosts run, Scratch and the Orchestrator row's included, since a page opens in
  their trees. For a part in a container its `PathMap` names them; a Workspace
  or a file outside every mount is left out of the list, and a refusal for
  `get`.
- **What a part asks the person** (`ui.ask`, `input`, `pick`) is DevHub's
  quick pick, titled with the extension's name. While a command of the
  extension the person ran is running, and they have pressed no key since but
  to answer it, what it asks is theirs and has the keyboard at once; anything
  else it asks comes up by itself, and waits for the keys to stop
  ([`window-and-pages.md`](window-and-pages.md), "The keyboard").
- **`ui.notify`** is a notice: an error in the error look, the others as a
  status. `browser.open` refuses anything but `http`/`https` before the system
  is asked. `browser.pickElement` is the browser's own picker, for one element
  ([`browser.md`](browser.md), "Comments on a page", "For an extension").
- **`workspace.terminal.run`** opens a terminal of the Workspace
  (`docs/panes.md`), labelled `title` until the program sets its
  own. In a container it is `docker exec` with the argv as arguments, never a
  shell string. Where a part may start one is under
  [Capabilities](#capabilities).
- **`ui.theme()`** is the published theme's kind, its roles
  (`model/themes/extensionRoles.ts`: from the Editor's diagnostic and focus
  colours, `added` the string green, `removed` as `error`, `changed` as
  `warning`) and the Editor's font, from the one place the Editor reads it, so a
  page that draws code in a `frame` wears the same font as a `codeView`. No
  ligature setting exists, so none is answered.

#### A server's word in the status bar

The status bar has an item for each language server
([`language-servers.md`](language-servers.md#what-the-client-does)). For the
server its part declares, an extension says more there:

- **A part's word on its own server** (`languages.setStatus`), kept by the
  broker until the part ends: its tone as the item's icon, its text and detail
  in the tooltip, never in the bar (`docs/design-language.md`, "Status bar").
  `serving: false` withholds the server's features from the page while it is
  running: signed out, the page asks no ghost text rather than say
  `copilot: Not authenticated` at each key.
- **A click on a server's word**: a server may name one of its extension's
  `command.palette` ids as `statusCommand` (Copilot's `"dashboard"`), and its
  item runs it when pressed, as a key bound to it would, its failure said. It
  is a declaration, so the item runs it whether or not the part has said a
  status. One that names no palette id is refused at install.
- **Its page over its word** (`"statusPage": true`): instead of a command, a
  press opens the extension's page in the card the status bar hangs over the
  item (Copilot's dashboard, read and acted on where it was asked for,
  rather than as a pane). It is drawn, sandboxed and keyed as in its pane; only
  its place differs. It is a page of its own, beside a pane of the same page if
  one is open, opened as the card opens and closed as it closes, so its part
  draws it afresh each time. It needs a `page` and excludes `statusCommand`, or
  the manifest is refused.

  How the card opens and closes, its size and where the keys go is
  `docs/design-language.md`'s ("Status bar", an item's card). An extension
  declares no size: a size it could ask for would be one more thing to bound,
  and a page laid out for a pane already reads at any size.

Such a server is always an item of its own, never folded into
`言語サーバー N`.

#### Secrets, settings and storage for parts

- **Secrets** are under [Secrets](#secrets), an extension's settings under
  [Settings](#settings).
- **Storage** (`main/extensions/storage.ts`) is kept by main on this Mac, a
  file per extension under `<userData>/extensions/storage/`: its DevHub-wide
  keys and, per Workspace, keys by the machine and the folder (so a container
  attached or not is the same Workspace). Values are JSON up to 1 MiB; a write
  is staged and renamed, one at a time per file; a file that cannot be read is
  an error naming its path, never an empty store, whose next write would
  destroy what the person may still repair. A stored `null` reads back as
  absent. Forgetting an extension's approval does not touch it. A Workspace
  whose folder the person says went elsewhere (Locate…) takes its keys along;
  one the new place had already stays under the old place.

#### Agents, links and the Editor's open

- **`agents.*`.** `beside` is the Agent a comment on a page of the browser goes to
  ([`browser.md`](browser.md), "Sending"): the page asking is what has the keys
  while the person acts in it, so it goes by which Agent had them last. A
  page keeps the person's choice of Agent itself (its Workspace
  storage) and sends to it while it is in `list`. `onDidChange` is main's
  comparison of each open Workspace's Agents at every change of the model, so a
  page never polls; what an Agent is doing is not part of it.
- **`agents.send`** queues the text as the master's words, with no review
  sheet: the extension's own send is the decision, as `devhub --tell`'s. It is
  refused unless the Agent belongs to a Workspace in the part's reach (the
  Orchestrator belongs to none).
- **`links.open`** goes through the one opener (`openDevhubUrl`): the window
  to the front, the place selected as an explicit move (Back returns), a closed
  Agent reopened when it can be, and a link that leads nowhere said as that
  click's one notice.
- **`links.handleFile`.** One enabled extension holds it
  ([Packaging](#packaging-versions-updates)); a `toolchain` part may not
  (machine paths). Main offers it a `devhub:file` link followed beside an Agent
  before the Editor. A file beyond the holder's reach is not offered, a holder
  whose part is not running is not asked, and its failure is the link's error.
- **`workspace.editor.open`** hands the file to the Workspace's Editor, by a
  link's check that it is there and no folder. With `reveal` that Editor is
  shown with the focus; without it the Editor gets the file and the screen
  stays as it is. `split` is as `:sp {file}`, `:vs {file}` and a new tab page
  open. It is not a navigation move of the person's.

#### The Editor API

A Workspace's `editor` is the broker's (`extensionHost/broker/editor.ts`),
which has main open a file and asks the Workspace's Editor page the rest over
its port (`page/extensionEditor.ts`).

- **Which files.** In the Editor a part reaches the files of its Workspace's
  folder; a `toolchain` part in a container, those of the folders its container
  mounts (without a container its toolchain is the machine, and it reaches the
  folder). What counts is where a file really is on the Workspace's machine:
  links followed, `..` gone, the case the disk has. It is one question,
  `PartFiles` (`extensionHost/broker/partFiles.ts`), which main answers
  (`ext/files`, `main/extensions/partFiles.ts`), asked by every member that
  takes a file (`open`, `read`, `edit`, `decorations.set`, `diagnostics.set`,
  `settings.set` at a file) or gives one (`documents`, `onDidChange`,
  `ui.active`, `ui.onDidChangeActive`, a link offered to `links.handleFile`, a
  `command.fileTree` entry's rows). It also names the file in the place it goes
  to: the machine's for the page, the part's own coming back. A file beyond the
  reach is refused going in, saying the rule and what the person can do (open
  the folder it is in as a Workspace; mount it in the container), and left out
  coming back: a buffer the person opened from elsewhere, a library's file a
  language server led to included, is not listed, read, changed or heard of, and
  while its window is the current one `ui.active()` is `undefined`, told once. A
  file named in is absolute, else refused (a relative name would resolve against
  the session's root on the page and elsewhere on the disk). An answer about a
  file coming out is kept for a moment (`KEPT_MS`, `partFiles.ts`), because each
  change and each cursor move asks and the machine may be an ssh round trip
  away.
- **A language server's documents are `languages`' grant.** A part's own
  server is given the documents of its languages the person opens, also files
  outside the Workspace's folder, because hover and definition in a library
  live from it: the server and its part's hooks see their text, and Allow's
  list says so. No other member reaches those files.
- **`read`** answers the text as the hosts have it
  (`PageHosts.sent`), so an edit's positions and the changes told are of the
  same text. With no buffer of the file, or no Editor page, main reads the
  machine's file as the Editor would open it, where it really is, by the same
  answer that let it be read. `ui.active` says version `0` for a buffer the
  hosts do not have (Monaco's large-file mode), and `documents` does not list
  one.
- **`edit`** is refused with no Editor page, and for a file with no buffer the
  hosts have. Everything else is the edit applier's to refuse, in its words, as
  for a language server's edit: a buffer that cannot be changed, another
  version (both are named), a range out of the text, an overlap; then it is one
  undo step, the reload path's.
- **`onDidChange`** is told at each change the hosts are sent, under the same
  version; a whole text (a file read again, a line-end change) is one edit over
  the old text's extent.
- **Decorations and diagnostics** take a theme role, never a colour, in the
  colours `ui.theme()` answers. Each item of a set, and each edit of
  `editor.edit`, is read as the API declares it before the page has any
  (`arguments.ts`): one that is not refuses the whole call by its place and
  field (`decorations[2].range.startColumn must be a whole number of 1 or
more`), and what stood before stays. Monaco's mouse hover is off in the
  Editor, so a decoration's `hover` joins `K`'s float, after the servers'
  answer. Diagnostics are kept by extension and source, so two extensions'
  sources of one name do not replace each other.
- **Kept by the broker** (the hosts are up before any Editor page): the latest
  decorations and diagnostics are given to each Editor page of the Workspace as
  it attaches; an extension configured away has its own cleared. The page drops
  every extension's at each new end to the UI host, so a UI host started again
  leaves nothing its broker does not know.
- **`listBuffer`** is a `list` buffer (editor.md "Buffers, windows, tab pages")
  in a split below the current window. With `follow`, each window whose cursor
  was on the last line goes to the new last line; the others stay. An `append`
  or `close` of another extension's is refused. With no Editor page it is
  refused (show the Editor first), and it dies with its page (a reload).

### The standard library

**Rule:** std holds only what Node does not have and what is
DevHub's own — page models, Runtime/container-aware placement, LSP helpers
DevHub's API needs. Never a wrapper of something Node already provides; a
part uses Node's own modules for that. `std/exec` and `std/watch` stay
because they carry the toolchain path mapping and the permission checks;
no further std module starts without checking it against this rule.

Code that DevHub extensions share belongs in DevHub, not in a library
every extension pins differently.

- **Shipped with DevHub, versioned with the API.** The hosts and the UI
  part runner provide `@devhub/api/std/*` at run time, as they do
  `@devhub/api`, so the std an extension runs with is the DevHub it runs in. A
  breaking change to a std module is an `apiVersion` bump, with no shim.
- **Built on the API and the part's place.** A std module uses only what
  the part could use itself: its place's Node for a `machine` or
  `toolchain` part, the granted capabilities for any part. It is not a
  way into DevHub's internals.
- **No Node or DOM types**, like the d.ts: Node is reached at run time, so an
  extension compiles them with ES2022 alone, a `ui` part's Worker included.

What each module exports and how it behaves is said in it
(`packages/extension-api/std/<module>/index.ts`):

| Module       | Is                                                                                                                      | Roles                                                    |
| ------------ | ----------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------- |
| `std/exec`   | running a program with the Runtime's semantics in the part's place                                                      | `machine`, `toolchain`; in a `ui` part, over `host.exec` |
| `std/watch`  | following a folder or a worktree's git state, by `fs.watch` where it works, else a poll                                 | `machine`, `toolchain`                                   |
| `std/pages`  | models for a page's lists, trees, tables and forms: collapse, focus, sort, values and validation, rendered as its nodes | all                                                      |
| `std/docker` | a docker and Compose client over `std/exec`                                                                             | `machine`, `toolchain`                                   |
| `std/log`    | levelled logging into the extension's log                                                                               | all                                                      |

Why they are as they are, where the module does not say:

- **`std/exec` looks a program up by starting it.** Node's permission model
  refuses `fs.access` on a `PATH` directory the part's `fs.read` does not grant,
  so a lookup by reading directories could not answer in a part, while a
  `spawn` under `--allow-child-process` searches freely. Only a start that
  failed is then asked about, by `command -v` in the same environment. A
  program is started without the part's Node flags; that this gives a part
  nothing it had not is under [Permissions](#permissions-capabilities-the-broker).
- **`std/watch` polls by an interval of its own**, not the Runtime's cadence
  (`ctx` has no member for it): in the part's place the poll is local file
  reads, not round trips.
- **`std/docker`'s parsing is main's too**: `main/runtime/dockerJson.ts` is a
  symlink to `std/docker/parse.ts`, because main is emitted with `rootDir: src`
  and cannot name `packages/`. **Not checked against a real daemon**: the exact
  `--format` fields of the Docker versions in use, `compose ps`'s line format
  across Compose versions. Its tests run against a `docker` that is a script.
- `test/extensionApi/stdPlace.test.ts` runs a bundled part on DevHub's
  Electron as Node under the part's flags, here and over the fake ssh.

**Third-party libraries** remain the extension's business: an npm
dependency, a git dependency included, pinned in the extension's own
lockfile and bundled into its part's file. DevHub depends on none of
them, and never installs one.

### The page

<a id="a-page-is-a-pane"></a>**Where.** A page has one placement: a pane of its
own in its Workspace's layout tree (`docs/panes.md`), beside the
Workspace's terminals, Agents and Editor windows. Its subject is the
extension: one page per extension in a Workspace, with one live place; any
other place of it is a dimmed placeholder that takes it back when focused.

The page is the command `show_page:<owner/repo>` (or an Editor extension's
`:{Ex}` with no arguments): where it opens is the layout's one rule
([panes.md](panes.md), "Where a page goes"), with the keys. There is no default
key and no manifest chord: the person binds the command in `[[keybindings]]`
(`docs/keybindings.md`). `devhub --tell command list` names it, and `run`
refuses it, saying that it moves the person's keys. The setting
`[extensions."owner/repo"] page` is refused, naming the fix.

Closing its pane closes the page (`page.onDidClose`): what was drawn goes with
it. Its part runs on, and the command, or the pane picker, opens a new page of
it (`onOpen`). While it is open, what it draws stays as it is: in another tab,
or with another Workspace on screen, it is hidden (`onDidHide`, and `onDidShow`
when it is back, so that a part follows or polls only then) and takes no input.
It is gone with the page, with DevHub, and when the Workspace closes: what the
person typed or chose and must not lose is kept by the part or in a frame's own
storage.

**What.** The `ui` part sends whole trees (`page.render`), and the page diffs
them. A node (`PageNode`, `devhub.d.ts`) is data: its actions are names that
come back as `page.onAction(name, item)`, never closures or HTML. DevHub draws
each in VS Code's look: a `list` as a tree view, a `toolbar` as a view's title
actions, an `empty` as `viewsWelcome`, a `diffView` as the diff editor.

**Keys.** A page's keys are the page's own, one pure model for every page
(`page/extensionPage/model.ts`), and everything on it works from them:

- `j k gg G <C-d> <C-u>` and counts move the focused row or field
  (`page/rowKeys.ts`, the same in every list, the file tree's too);
- `<CR>`/`o` activate, `<Tab>`/`<S-Tab>` move between the regions;
- `i` enters a field, and `<Esc>` leaves it;
- a row's `actions` bind their keys (several keys, as `]c`, are a sequence); a
  button's or a select's `key` is bound wherever the page has the keys, after
  the focused row's and list's: a view's title actions;
- `g?` lists the keys in the quick pick, from the tables they are read by: the
  part's first (taking one runs it), then DevHub's;
- `CTRL-W`, `:` and `q` are free for the page's actions: there is no
  Editor around it, and the panes' keys are DevHub's `Cmd+Q` chords.

What each component adds is with it below. An action's key may never be
`<Esc>`, which leaves a field and a filter: such an action is not bound and the
page says so (`refusedActions`). No key is bound twice, and none is the prefix
of another.

#### Drawing a page, and its surfaces

- **The surface.** A page is drawn on its Workspace's page host, which has a
  port of its own to the UI host, made again when the UI host restarts. The
  messages are `src/ipc/extensionBroker.ts`'s; the page's own instance and the
  card over a status item are pages of their own on it.
- **The broker** (`extensionHost/broker/pages.ts`) keys a page by its surface's
  port and the surface's id. Each open page is told to every `pages.onOpen`
  registration of its extension once, so a part that starts again is told every
  page still open. A page on screen when `onDidShow` is subscribed hears it at
  once. A part may touch only its own extension's pages. A surface's port
  closing closes its pages.
- **When it cannot be drawn.** The page says "Starting…" until the part
  renders. An `onOpen` that failed before anything was drawn, and a UI host
  that is down, are said in the page's place, with 再試行.
- **Its badge** (`page.setBadge`) stands on the tab the page is the focused page
  of ("Tab strip and tab" in `docs/design-language.md`); a status item's card
  has no tab, so its page's is not drawn. `model/pageBadge.ts` is the one rule
  of what is drawn: a number is a count (none under 1, `99+` over 99), a text is
  one line, cut at `BADGE_CHARS` with a `…`, and a blank one is none. It is
  drawn as text, never as markup. It goes with the page and, as the page's
  notices do, with the part's run: a part that is stopped, turned off or crashed
  has none, and one that starts again sets it again.
- **A new tree.** Each list's focus, filter and opened rows are kept by node and
  row id: a gone row's focus goes to the row now at its place; a row's open
  state is the person's until the part changes its `collapsed`; a changed
  `focus` is the part's move. What the keys act on is marked only while the
  page has them; a press of a button of the page brings them.
- **Heights.** The regions stand one under another; a `list` that is the
  page's last takes the room left, one with regions after it is as tall as
  its rows. Too tall for the page, a list's rows scroll, down to eight of
  them; then the page scrolls. A row too narrow for its words cuts its
  `description` first, then its `label`.

#### Lists: sections and rows

- **Rows.** `/` filters; `za`, `l` and `h` open and close; `<CR>`/`o` on a row
  with children opens or closes it, on any other row is the action `activate`.
- **Sections.** Each section is a sticky heading row with its rows as children,
  so the focus, the open and closed sections, the filter (a heading stays while
  a row under it matches) and a new tree are the rows' own. Its rows stand at
  the heading's depth (no indent). A heading opens and closes as a parent
  does, is never the `activate` action, and has no actions or menu; `h` on a
  row of a section goes to its heading.
- **Row menu.** `m` and `<S-F10>` on a row with a `menu` ask it in the quick
  pick; a `disabled` entry is there with its reason, and choosing it does
  nothing. A row with no menu: the bell.
- **What a page asks in the quick pick** (a menu, `g?`, a select's options) is
  DevHub's one picker, titled with the extension; the page's keys wait
  meanwhile, and a cancel does nothing.
- **`toolbar` and `empty`.** The buttons and selects are one _strip_: the region
  takes the keys when it has one, `h`/`l` (or the arrows) move between them,
  `<CR>`/`<Space>`/`o` press. A disabled button does nothing and says why in its
  tooltip.

#### Splits, forms and tables

- **Splits.** The panes of a `split` are regions of their own, side by side
  (`horizontal`) or stacked (`vertical`), each state of a node kept by its pane;
  the `split` itself takes no keys.
- **`form`.** `i`, `a` or `<CR>` enter a text or number field, `<Esc>` leaves it
  (`<CR>` too in a one-line field; in a `multiline` one it is a newline); a
  checkbox toggles on `<Space>`, `<CR>` or `i`; a select asks its options; a
  button presses on `<CR>` or `<Space>`. A click on a field is `<CR>` on it. A
  change is reported **on leaving a field**, not per key, and the person's value
  is drawn until the part renders again, which is the part's word. A number
  outside `min`/`max` is brought inside; one that is not a number is dropped on
  leaving, with the bell. A field's `error` is drawn under it.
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
- **`table`.** `h`/`l` move the column; `s` sorts by it: ascending, then
  descending, then as the part gave the rows (a click on a sortable heading is
  the same). The sort is the person's and local, with no action; the part's own
  `sort` is where the table starts and what it becomes when the part changes
  it.
- **Display.** `markdown` is GFM with no HTML; a link in it is drawn but not
  followed (a click would navigate the renderer), and an image is its alt text.
  A `tone` is drawn in one table's colours wherever a page has one
  (`tone.ts`), and a key as every key DevHub shows is written (`displayKeys`,
  `model/keyNotation.ts`).

### Code in a page

**Extensions never bundle Monaco.** Code is shown by the page API's two
components, `codeView` and `diffView`, declared as data like every other
node: the text, the language, the range, the marks and the threads. DevHub
draws them, read-only, with the Editor's own Monaco, theme and fonts, in the
window's own document, never an iframe and never an extension's copy, and they
are read with the Editor's own keys
([below](#a-views-keys-the-view-mode)).

A view knows its file and line, so the page can open the Editor there
(`editor.open` with `at` and `reveal`) and the Editor can come back (the
command line's "Review: Open Current File", or the person's binding of
`show_page:statiolake/review-relay`), each side keeping its own position.

#### Code and diff views

- **The views** (`editor/page/extensionPage/`, `CodeView.tsx`, `DiffView.tsx`,
  `viewParts.tsx`) have folding, wrapping and the line highlight off. A model is
  made once per drawn view and given new text only when it changed, since a part
  draws its whole tree often. A `codeView`'s `lines` shows that range, numbered
  from its first line.
- **`diffView` inline** is one read-only model of the merged lines (unchanged,
  deleted and added, in order; `diffModel.ts`), not Monaco's diff editor,
  because the cursor must stand on a deleted line to comment on it. The gutter
  shows both numbers, as Monaco's line numbers, so a copy never has one. The
  added and deleted grounds are the theme's diff roles (`editorRoles.ts`,
  `themes.md`).
- **`diffView` side by side** is Monaco's diff editor over two read-only
  models, with no inline fallback, revert icons or hidden regions; each side has
  its own numbers, marks and zones.
- **Marks** stand in Monaco's glyph margin, before the numbers, and only a node
  that has marks has the margin; a mark's `hover` is its glyph's tooltip.
- **Threads and the composer** are view zones in the UI font, as tall as their
  content, a filled box with no side bar. The composer takes the keys when a new
  composer id comes (its zone scrolled into sight first: Monaco draws only the
  zones in sight) and on `i` in the view. Its text is reported as a form field's
  is ("What the person writes" in [Splits, forms and
  tables](#splits-forms-and-tables)); the page place's `field:submit`
  (`docs/keybindings.md` "Places": a field DevHub draws is DevHub's UI, so its
  key is a row of the one table) or the submit's key submits, the text reported
  first, and the cancel's key cancels. Its keys never reach Monaco's keybinding
  service.
- **Sizing**: a view's region and Monaco's host are sized by the page, never by
  Monaco's own size, and a zone is laid out on the frame after its content
  resized: either way round Chromium says "ResizeObserver loop".

#### A view's keys: the view mode

- **The mode** (`core/view/mode.ts`, `viewRegistry`) is the Editor's built-in
  registry reshaped. Every built-in action, alias and operator is in one of its
  lists, and one in none throws, so a new entry is classified when it lands.
  - **Kept**: what moves, searches, selects, scrolls and marks, the jump list,
    and the yank, which with no register named goes to the clipboard too: a
    view has no put. `<D-f>` in normal mode, the Editor's live grep, searches
    the view, which has no pickers.
  - **Changing**: what changes text keeps its keys and shape (an operator still
    takes its motion, `r` its character) and only says `E21:
読み取り専用のため変更できません`, as Vim does, leaving visual mode. The
    engine is made read-only besides, so a change past the lists is refused as
    well.
  - **Dropped**, a beep: folds, windows, buffers, tabs, git's changes, the language servers,
    macros, `:`, the pickers and the cursors after the first.
- **The page's actions on a view** (`checkViewActions`) bind keys of their own:
  not `g?` or `<Tab>`, not an earlier action's, and clashing (equal, or a prefix
  either way) with no key the view keeps unless `overrides` names it. An action
  takes every changing binding at, under or over its key (`c` takes `cs` too).
  It binds in normal and visual mode, in normal mode alone when its first key is
  the grammar's in visual mode (`i`, `a`). It ends visual mode, and is given the
  cursor and the visual range in the view's own lines, a diff's with both
  numbers or the side. One refused is said in the view's region and in `g?`,
  with why.
- **Who hears a key** (`model.ts`): a focused view takes every key before the
  page's count, pending keys and bindings; a toolbar's keys do not reach into
  it. Only `<S-Tab>` and `<Tab>` are the page's, and in a side by side diff
  `<Tab>` goes to the other side, to the line drawn beside the cursor. Monaco
  never hears one. A click or a drag is the engine's cursor or visual selection.
- **The engine** (`viewKeys.ts`): one per side over the view's Monaco, not a
  session's buffer, with its own registers; made again, the cursor kept, only
  when the node's actions change. New text from the part puts the cursor back
  inside it. `i`, `a`, `I` and `A` enter the composer, unless an action of the
  node's took them.
- **Under the view** is the line `/` and `?` wait for, the one command line
  (`docs/keybindings.md` "Where it is typed"). The caret is filled in the one
  view that has the keys and hollow in every other, the other side of a
  comparison included.

### Web frames

A `frame` is a sandboxed iframe (`sandbox="allow-scripts allow-same-origin
allow-forms"`) loading `devhub-frame://<token>/<path>`, with no network. Its
origin is its own token's, never its page's, so it cannot reach the page, and
its own scripts are of its origin, so what they throw reaches its error
listeners in their own words (in an opaque origin every file is another
origin's, and Chromium says only "Script error." and drops the rejections).

- **It lives as long as its page is open**, so it is not loaded again when the
  person comes back to it, and its scripts run on while the page is off screen.
  Its document says so as a tab's does in a browser (`document.hidden`,
  `visibilitychange`): what it polls or draws by a timer is the frame's to stop
  then and to make fresh when it is shown. It cannot have the keys then:
  `window.focus()` gives them back to what had them. The UI parts' own motion
  stops by itself.
- **A `<form>`** works as far as its script: its `submit` event fires, from the
  button and from `<CR>` in a field, and what it does is what the frame's script
  does with it (`devhub.post`). DevHub sends a form nowhere, the frame's own
  files included: a `submit` no script handles (`preventDefault`) ends in a
  refusal on the frame's console and nothing else.
- **What its scripts throw or reject and leave unhandled** (`preventDefault` on
  the `error` or `unhandledrejection` event is how a frame says it did handle
  one) is said as the page's notice: each error in the order it came (the first
  is most often the cause) with its stack, one that comes again counted, until
  the person dismisses it; a new document of the frame starts with none. A file
  that could not be had is said there too, with the reason.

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

- **Whose bytes.** Main's protocol handler (`main/shell/framesProtocol.ts`)
  asks the page for each resource. The page asks the UI host, which reads the
  extension's `page/`, or asks the part that served a directory
  (`frames.serve` from a `machine` or `toolchain` part: Pahcer's downloaded
  visualizer; a `ui` part has no files, and its call is refused). The bytes
  travel the port mesh, never main's file reads.
- **What may be read** (`extensionHost/frames.ts`). A served file is read by the
  part's own process, under its `--permission`, so its `fs.read` must cover the
  directory. Both readers refuse what is not under the directory they were
  given. A served id is read only for a page of the same extension in the
  Workspace whose part served it; it is the same for one directory every time,
  so a part started again serves it again. A part that is stopped with its
  inactive Workspace, or not running, is said, and not waited on.
- **The token.** The page makes a random token and registers it with main before
  its iframe loads; main asks only that page, and takes its answer alone. An
  unknown token is a 404 saying the frame is closed and to open the page again.
  A token unregistered, or whose page is gone, has what its origin stored
  cleared, as no frame will have that origin again. The tokens are the
  document's, which holds a surface per Workspace, and one listener hands each
  read to the surface whose frame it is: one answer per surface would have
  another Workspace's say the frame was gone before its own read the file.
- **The policy** (`frameCsp`) is on every answer, a refusal too: `default-src
'none'`; scripts, styles, images, fonts and media from the frame's own token
  (plus inline, `wasm-unsafe-eval`, and `data:`/`blob:` images and media);
  **`connect-src` its own token** (a visualizer fetches its own `.wasm`:
  DevHub's bytes over the mesh, not the network); `frame-src`, `child-src`,
  `worker-src`, `object-src`, `form-action` and `base-uri` `'none'`; `nosniff`,
  `no-store`. `form-action 'none'` is what lets the sandbox have
  `allow-forms`, without which Chromium fires no `submit`
  ([why it is allowed](decisions/editor-extensions.md#decisions-from-26)). A
  navigation of the frame is refused unless it is to a token that page
  registered. WebRTC's constructors are deleted from its window, as its traffic
  is outside CSP.
- **The UI parts' files.** `/.devhub/` on a frame's origin is answered by
  main from `out/frame-parts/`, never by the extension's part, under the
  same policy as every file of the frame.
- **The frame script** is put into each HTML file after its doctype, so the
  document keeps its mode. It gives the frame its theme, `devhub`
  (`{ post, onMessage }` alone; a `frame.post` before the document's `load`
  waits for it), the visibility above, the keys and the pointer below, and says
  the unhandled errors, once the event's dispatch is over.
- **The theme.** A frame has its page's appearance (`APPEARANCE_PROPERTIES`,
  `model/palette.ts`), given with the token, so the document's first paint is
  in it, and at each change, set with every transition off for that frame, so a
  page recolours at once with everything around it. Each property is the UI
  parts' token, `--dh-<name>`. A page that has a colour of its own per scheme
  says `light-dark(…, …)`: the scheme is the property `color-scheme`, which
  `@media (prefers-color-scheme)` does not follow.
- **Keys in and out.** The keyboard placed on a page (opened, shown by command,
  its pane chosen) whose current region is a frame lands in the frame, or, placed
  before the frame's document was loaded, as it is. From inside the page a
  frame's region is entered by `<CR>` on it or a click, never by `<Tab>` making
  it the current one. While focused, the frame takes every key: `<Esc>` is its
  own, and a second `<Esc>` with no other key between gives the keys back to the
  page without reaching it. The page a status item opens over itself
  (`statusPage`) keeps them until its frame is entered: `<Esc>` there closes the
  card, and a frame would keep it. A press in a frame makes its pane the focused
  one (`docs/window-and-pages.md`, "A press in a frame").
- **DevHub's own chords are not the frame's**: main reads each key before the
  frame does. A key goes to the focused frame's widget, on Linux and on a Mac,
  and every widget of the window's `WebContents` asks that `WebContents` first
  (`before-input-event`); one main takes never reaches the frame, nor does
  its character. (Read in the source of Chromium and of Electron at the
  versions DevHub has; `test/app/extension-frame-keys.mjs` types them as X
  input.) What is typed right after `<D-q>:` is the command
  line's, not the frame's: main holds it until the document says it has the
  keys (`ShellWindow.documentToTakeKeys`), as over a browser page. One key is
  lost: a letter typed after the keyboard was placed on the page and before it
  landed, which main holds and types again (`main/shell/heldKeys.ts`) with
  `sendInputEvent`, which reaches the window's main frame alone; a chord typed
  then still works.
- **The pointer.** The window around a frame hears no pointer over it, so the
  frame script says each move and the view says it as a `pointermove` over the
  iframe's element: a pane's handle, asked for from the gap, goes as the pointer
  moves on into the frame.
- **Checked in Electron** (`test/extensionHost/extension-host-under-electron.mjs`):
  a page's `ui` part draws a frame of its `machine` part's served directory:
  `parent.document` refused, no `RTCPeerConnection`, its own `.wasm`
  instantiated by `WebAssembly.instantiateStreaming(fetch(…))`, a file outside
  the directory a 404, another token's file and a local server refused by CSP,
  an image, a beacon and a navigation to that server never reaching it; the
  keys in and out; an unhandled error said with its stack. Electron's
  `sendInputEvent` does not reach a web frame (a frame of its own process), so
  the test types through DevTools' `Input.dispatchKeyEvent`, which goes to the
  focused frame as the keyboard does.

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
  - `--allow-fs-read`: its own directory, the host program's, and its
    `fs.read` (`extensionHost/parts/flags.ts`, one flag per path);
  - `--allow-fs-write`: its `fs.write`;
  - `--allow-child-process` when `exec` is not empty;
  - `--allow-worker` when the part declares `worker`.

  `exec`'s list and `net` cannot be enforced by Node; both are shown to
  the person. An existing file descriptor bypasses the model.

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
    the manifest's `net` becomes a flag only on a Node that has one.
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

**A `ui` part and a page are sandboxed for real**: the part by [its
runner](#the-ui-part-runner), touching the Mac only through capabilities; the
page because its components are data that DevHub draws and its frames are
[confined iframes](#web-frames).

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

How a capability is granted goes by where the part that declares it runs:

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
  needs a line under `[extensions."o/r".hosts]` naming the host and the
  capability ([Settings](#settings) has what a host is called there).
- **A program is started where the part runs, or by a grant.** What starts
  one goes by where it starts, not by which member starts it
  (`broker/programs.ts`). A part on this Mac may start one in any place its
  Workspaces have. A container's part starts them in its own container, an
  SSH host's on that host and in its own Workspace's container; anywhere else,
  another Workspace's container among it, takes `host.exec` in the manifest,
  naming the program, and the host's grant. A `layout.pane` line is read for what it
  would start: a pane with a command, or an Agent, needs `terminal` and is
  held to the same places; a pane with a shell, an Editor or a page starts
  nothing of the part's. `terminal.run` without `in` runs where the part
  runs.
- **A Workspace's panes are its own parts'.** `layout.pane` acts on the
  Workspace the part serves (a `ui` part's: the one on screen); `--workspace`
  with another, by its id, and the window's questions (`pane asks`) need
  `workspaces`, as every other member that names a Workspace does.
- **What Allow's list says** (`main/extensions/approval.ts`): each part's role,
  where it runs, its `node` flags, its servers and its capabilities, with the
  host-sensitive ones of remote parts marked "not on remote hosts unless
  granted". Under each stands everything the manifest declares for it, none
  left out: `host.fs`'s paths (read and written apart), `host.exec`'s programs,
  `host.net`'s origins, the secrets' slots, a server's command, package,
  languages and options. A long list scrolls in its own place, beside the
  question and **Allow**. The manifest's own words are quoted where they could
  read as DevHub's, and a character that is not seen (a control, one that turns
  the direction) is spelled (`\u{202e}`). When it is shown,
  what Allow records, and which bytes it holds for, is under
  [Packaging](#packaging-versions-updates); the per-host grants are settings.

#### The call log

Each extension has one log, in memory (the last `CALL_LOG_BYTES`), never on
disk, shown by its log row ([Commands](#commands)). It holds the part's own `log.*`
lines and one line per brokered call: the time, the part (`machine@build-box`),
the capability and method, the outcome (done, refused with the reason,
failed), and the time taken.

- **Arguments are summarized, never copied.** File paths, ids, URLs'
  origins, sizes and counts are logged. Buffer text, clipboard contents,
  edit texts, request and response bodies are not. Text the person sees
  anyway, such as a notification or a quick pick's items, may be. What is said
  of each member is a table (`callLog.ts`); anything else, and every unknown
  member, is its type and size.
- **Secrets never.** The hosts and the broker mask every value they handed
  out, in the call log and in the part's own lines, in each form
  [secrets.md](secrets.md#masking) names.

#### Secrets

`secrets.get(slot)` works only for a declared slot, only in the part the
manifest names for it, with a settings mapping to a secret reference, and,
for a remote part, a per-host `secrets` grant. The value goes from main
(the resolver) through the broker to that part's host and process
over their private channels. It never goes to a page, an argv, an
environment variable DevHub sets or a log. `secrets.set` writes through
main to the mapped reference, a `devhub://` one only; a value too short to be
masked is refused there ([secrets.md](secrets.md#masking)).

#### Third-party credentials

A third-party server may write its own credential file: Copilot's
language server keeps its own sign-in, and its README documents neither
where nor a way to supply a token. DevHub accepts that, as **the one
stated exception** to "keys only in the secret store". The token never
passes through DevHub.

- **Prefer the `ui` role for such a server** when it needs only document
  text: its sign-in then exists only on the Mac, once, and no token is copied
  to a remote machine. Copilot is placed so ([Copilot](copilot.md)).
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

Each message, who sends it and what it carries is a row of
`src/ipc/extensionBroker.ts`. What a table cannot say:

- **Only what is allowed is configured.** `broker/configure` has the enabled
  extensions installed at their tag and allowed, with what the lock approved
  and the per-host grants (`main/extensions/running.ts`), and is sent again on
  each settings change; one removed or re-tagged by it stops.
- **Who calls.** `UiHostConnect` has `place` (`HostPlaceWire`: the
  machine, local or the SSH host's name, and whether the host is in the
  container), sent by main with a host's port: the broker never reads a
  place or a host key from a message. `HostPeer`'s `uiPart` is a `ui`
  part's Worker (its port is its identity). A host's claim of
  extension and role is believed only for a part the broker sent it
  `part/start` for, and never for `ui`; anything else is refused.
- **Refusals.** One for want of a capability has the capability and, where a
  grant would do, the `hosts` line to write, and is a `PermissionError` in the
  part. A member nothing serves is refused, saying so.
- **A `ui` part's call** (`part(role)`) reaches the Workspace whose page last
  activated it, or the one it names, which must have one of the extension's
  pages open; a `machine` or `toolchain` part may name only its own.
- **Starting early.** A Workspace's `startup` parts wait for both its host and
  main's configuration, and each `language:<id>` its Editor page said before
  that host was up is run then.
- **`ext/activate` can wait on a host starting and a delivery**: the page calls
  it with a long timeout, not `RpcPeer`'s own.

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
- **Where a sandbox does help**, DevHub already has one without WASM, for `ui`
  parts, pages and frames.

**The decision**:

- **Not now as the main extension runtime.**
- **The API is kept WASM-ready.** It is capability-based and
  message-passing only ([The API](#the-api)), and `ui` parts already run
  without Node. So a WASM part kind (WASI and the component
  model, its imports exactly the granted capabilities) can be added later
  without an API change: a new `"kind": "wasm"` for a part, nothing else.
- **WASM inside a part, now.** A part may load WASM modules for pure
  computation (a parser, a scorer, an image codec): a `machine` or `toolchain`
  part a `dist/*.wasm` of its package, a `ui` part the bytes its bundle carries
  ([The `ui` part runner](#the-ui-part-runner)).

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
to the other.
