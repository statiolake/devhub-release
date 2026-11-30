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

| Question | Decision |
| --- | --- |
| Where things run | By **role**, the same for DevHub's own pieces and for extensions: `ui` (DevHub's processes on this Mac), `machine` (where the Workspace's files are: this Mac or its SSH host), `toolchain` (its container when it has one, else the machine) ([Roles](#roles-where-each-part-runs)) |
| Where LSP lives | In the Workspace's **toolchain host**, next to the servers (in its machine host for a server a `machine` part declares, and in the UI host on this Mac for a server a `ui` part declares, such as Copilot's; the page merges them). The Editor core stays pure: it gains a `LanguageFeatures` port and an async-result rule ([Into the core](#into-the-core)) |
| How a host is started | One way on every machine: `Runtime.nodeProgram()` (Electron as Node here, a delivered Node on a host or in a container) and a **duplex** `spawnStream`. `kind === "ssh"` stays in `registry.ts` alone ([Hosts](#hosts-and-the-one-rpc)) |
| Who carries the bytes | Ports between the page and the hosts, and between the UI host and the other hosts, made by main and bridged by the process host over remote pipes. **Main is on none of it**; the broker is in the UI host, not main. This supersedes editor.md's "the page talks to them only through main": main is on every key's path (`process-model.md`, "The data paths") |
| Which servers | Named in `settings.toml` (`[editor.language_servers.<name>]`) or declared by an extension. They are the person's programs, resolved in the toolchain (`bundled-binaries.md`, "the person's programs") |
| Paths | The Editor's buffers are machine paths. The toolchain host maps them to the container's paths and back (`PathMap`, from the container's mounts). A path outside every mount opens as a marked **container file** (`container-workspaces.md`) |
| Async results in a synchronous engine | `ChangeContext.awaitResult`: keys typed meanwhile are held, `<C-c>` cancels, there is a deadline with a message, the result joins the undo step, and macros and `.` wait and go on ([Async results](#async-results)) |
| Keys that depend on what is shown | Insert `<Tab>`, `<C-y>` and `<C-e>` consult the new insert-mode ports (`ctx.inline`, `ctx.menu`) first, as Vim's `i_CTRL-Y` does when the popup menu is visible |
| Completion menu | Monaco's suggest widget driven by commands, if a spike finds that it causes no trouble (editor.md decision 6). Otherwise E7's `CompletionMenu` |
| Hover, signature help, a diagnostic | DevHub-drawn floats in VS Code's hover look ([Floats](#floats)) |
| Diagnostics | Monaco markers, `]d [d ]D [D`, `CTRL-W d`, counts in the status bar |
| Ghost text | Monaco's inline completions feature driven by commands, with one cursor ([Copilot](#copilot)) |
| What an extension is | A GitHub repository whose release asset `devhub-extension.tgz` holds a manifest and one bundled file per part. It is named and pinned to a tag in `[extensions."owner/repo"]`, fetched with the person's `gh`, and locked by sha256 ([Packaging](#packaging-versions-updates)). One repository per extension; a repository may also hold a VS Code front-end over a shared core when the logic really is shared (Pahcer) ([Re-made extensions](#re-made-extensions)) |
| Its process | A `machine` or `toolchain` part: one Node process per part instance in its place, under Node's permission model with flags from the manifest (a seat belt, not a sandbox). A `ui` part: a Web Worker in a sandboxed renderer on this Mac, with no Node and no network ([Permissions](#permissions-capabilities-the-broker)) |
| Calls between parts and into DevHub | Messages only, through the **broker** in the UI host (DevHub's own code on this Mac). Every capability is declared in the manifest, granted per extension, and, for a part on an SSH host or in a container, per host. Each call is logged to the extension's log buffer ([The broker](#the-broker)) |
| What a part may read | Unlike VS Code, a `machine` or `toolchain` part may read the `ui` side: the active editor, buffer and selection, open files, the theme, the Workspace's facts, and may notify and ask through the quick pick. Reads of UI state are granted by default; host-sensitive capabilities never are for a remote part ([Capabilities](#capabilities)) |
| Shared code | DevHub's **standard library**: `@devhub/api` and its `std` modules, provided by the hosts at run time and versioned with the API. Third-party libraries through npm, bundled and pinned by the extension ([The standard library](#the-standard-library)) |
| WASM | Not the extension runtime now. The API stays capability-based and message-passing only, so a WASM part kind can be added later without an API change. WASM modules inside a part, for pure computation, are allowed now ([WASM](#wasm-not-now-but-not-precluded)) |
| Its page | Data, not HTML: a tree of DevHub components that DevHub draws and keys, in a `page` buffer of the Editor. Third-party web content is a sandboxed **web frame** inside the page ([The page](#the-page)) |
| Secrets | Named in settings, held by `SecretStore` (the `[claude] api_key_secret` pattern), and given to the part that asks over private channels. Never to a page, an argv or a log. Never to a remote part without a per-host grant. The one exception: a third-party server that writes its own credential file (Copilot's) keeps it ([Third-party credentials](#third-party-credentials)) |
| Copilot | A `ui` extension: its server runs on this Mac, fed document text over the RPC, so the sign-in exists only on the Mac and no token goes to a remote machine ([Copilot](#copilot)) |

## Roles: where each part runs

The master's concern was that "DevHub extension (host)", "Workspace
extension (host or remote)" and "Editor extension (host, remote, or docker
on remote)" would be three mechanisms. There is one. Each part of an
extension declares the role it needs, like VS Code's `extensionKind` but
per part. DevHub's own pieces are placed by the same three roles:

| Role | Where | One instance per | DevHub's own pieces in it | What an extension part does there |
| --- | --- | --- | --- | --- |
| `ui` | this Mac: the **UI host** (a utility process: the broker, and the servers `ui` parts declare) and the **UI part runner** (a sandboxed renderer: the `ui` parts, as Workers) | DevHub | pages and floats (drawn by the Editor page), the palette, notifications, the broker | its page, its sign-in, anything about DevHub as a whole, a server that needs only document text (Copilot's) |
| `machine` | the Workspace's machine: this Mac or its SSH host, the **machine host** | Workspace | Editor files, hot exit, file watching, `rg` search, git, the Workspace terminal (`container-workspaces.md`) | work on the files and the machine's programs (`docker`) |
| `toolchain` | the Workspace's container when it has one, else its machine, the **toolchain host** | Workspace | language servers and the LSP client, `:!` and filters, the container terminal | work that needs the language tools (`pahcer run`, a build) |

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
Which upstream build passes, or whether the tools release builds one, is
task XN's to find and record. It is not assumed here.

**The duplex stream** is a `Runtime` interface change: `StreamRequest`
gains `from?: StreamSource`, a port whose messages are written to the
program's stdin. Today the process host's `to: StreamSink` carries bytes
outward only, and `ByteStream`'s stdin is "a pipe DevHub holds open and
never writes to". Closing the source closes stdin, which is still how a
far program learns that DevHub let go.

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

- **Start.** A Workspace's hosts start when its Editor page first needs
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
  the page, which ends the Workspace's hosts and starts new ones.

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
  request<F extends RequestFeature>(feature: F, at: RequestAt<F>): Pending<Answer<F>>;
}
type Feature = RequestFeature | "diagnostics" | "inlineCompletion" | "semanticTokens";
type RequestFeature = "definition" | "declaration" | "typeDefinition" | "implementation"
  | "references" | "hover" | "signatureHelp" | "rename" | "prepareRename" | "codeAction"
  | "rangeFormatting" | "formatting" | "documentSymbol" | "completion";
interface Pending<T> { readonly what: string; readonly settled: Promise<T>; cancel(): void }
```

Answers are in the core's own types:

- `Pos` and `Range`: LSP's UTF-16 characters are Monaco's columns, minus
  one.
- `Location`: a `FileRef`, a machine path or a container file
  (`container-workspaces.md`).
- `WorkspaceEdit`: `{ file, version?, edits: TextEdit[] }[]`.
- Hover text: Markdown.

### Async results

`ChangeContext.awaitResult(pending, then, { deadlineMs })` makes a
command wait. Its precedents are `ChangeContext.ask` and F10's held
inputs. The rule:

- **Keys typed meanwhile are held** in order and given after `then`. On a
  failure or a cancel they are dropped (as Vim flushes typeahead on an
  error), and the message says how many.
- **`<C-c>` cancels**: `$/cancelRequest`, and the command fails with
  `Interrupted`.
- **A deadline.** It is 10 s for a jump, `K` and a rename's prepare, and
  30 s for formatting, rename and code actions. Missing it fails with
  `E: rust-analyzer did not answer textDocument/definition in 10 s`. After
  300 ms the status bar shows the wait.
- **A stale answer is refused.** If the buffer's version moved meanwhile
  (only an external reload can move it), the command fails with
  `E: buffer changed while waiting for <server>`. A server's error is the
  command's error, in the server's words.
- **Undo.** `then`'s edits are in the waiting command's undo step.
- **`.` repeats** a waiting command (`=` or `gq` with a formatter), which
  waits again.
- **Macros, fed keys and `.` resume.** The replay suspends at the waiting
  command and goes on with its remaining keys after `then`, ahead of
  anything typed meanwhile. A failure stops it. This differs from a
  question (an error there) because a question needs the person and an
  answer does not.
- **Not in an ex line's middle.** Under `:g` or `:normal`, or with more
  commands after it on the line, it is
  `E: cannot wait for a language server here`. That is the question's
  rule (editor.md "The chrome"). `:lsp format` as a line's last command
  waits.
- **N cursors.** A jump, `K` and a rename ask at the primary. Formatting
  asks once per target and applies every edit in one batch.

**A deferred motion.** `MotionResult.defer: Pending<Location>` is allowed
only with no operator and outside visual mode. The executor awaits it and
jumps: the jump list, and `jumpToBuffer` for another file. S2's `gd` and
`gD` use it when `provides("definition")` / `"declaration"` is true. They
stay S2's text search otherwise, and always after an operator or in visual
mode. "No provider" is the only case that searches text. A failing server
gives its error.

### Keys that depend on what is shown

`InsertContext` gains two ports, implemented by the page:

```ts
interface InlineSuggestions { shown(): boolean; accept(part: "all" | "word" | "line"): boolean;
  dismiss(): void; cycle(by: 1 | -1): void; request(): void }
interface CompletionMenu { visible(): boolean; open(): void; move(by: number): void;
  accept(): boolean; cancel(): void }
```

These existing entries change:

- `insert/basic.ts`'s `<Tab>` accepts the ghost text when it is
  `shown()`.
- `insert/keys.ts`'s `<C-y>` and `<C-e>` (A6) accept or cancel the menu
  when it is `visible()`. That is Vim's own rule
  (`:help popupmenu-keys`).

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
settings = { "rust-analyzer" = { check = { command = "clippy" } } }   # workspace/configuration
init_options = {}                           # initializationOptions
```

`model/config.ts` validates the table. A change takes effect at the next
host start, and the page says so. A command the toolchain cannot resolve
is said once per Workspace, naming the directories searched. There are no
built-in server definitions.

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

### Features, keys and how each is drawn

| Feature | Keys (Neovim's defaults where Neovim has one) | Drawn as | Without a provider |
| --- | --- | --- | --- |
| Diagnostics | `]d` `[d` `]D` `[D` (motions, per cursor), `CTRL-W d` | Monaco markers in the theme's error/warning/info roles; a float; status counts | none shown |
| Definition, declaration | `gd` `gD` (deferred motion), `CTRL-]`, `CTRL-W ]` | a jump | `gd` `gD` are S2's search; `CTRL-]` is E |
| Type definition, implementation | `grt` `gri` | a jump; several answers are a result list | E |
| References | `grr` | a result list buffer (P2's `addList`) | E |
| Hover | `K`; `K` again focuses it | a float | E |
| Signature help | insert `<C-s>`, and the server's trigger characters | a float above the cursor | nothing |
| Rename | `grn` | prepareRename, the command input with the name, the edit applier | E |
| Code actions | `gra` (normal, visual) | the quick pick; an edit to the applier, a command to the server | E |
| Formatting | `=` and `gq` (range formatting), `:lsp format` | edits, one undo step | `=` keeps the previous line's indent (O2); `gq` is Vim's formatter (O4) |
| Completion | insert `<C-x><C-o>` `<C-n>` `<C-p>`; as typed when `'autocomplete'` is on | the menu (editor.md decision 6) | E |
| Document symbols | `gO` | the picker (P1), VS Code's Go to Symbol look | E |
| Semantic tokens | — | a full-document provider on the model, theme rules from `editorRoles` | Monarch colours |

Two notes on the table:

- **`gw` is not formatting.** It keeps Vim's formatter; LS9 checks
  `:help gw` against `'formatexpr'`.
- **`'autocomplete'`** is Neovim 0.12's name. It is on by default
  ([decision](#the-masters-decisions) 7).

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

### Floats

`page/Float.tsx` draws one float in VS Code's hover look: the UI font,
Markdown through the conversation view's renderer, and code coloured with
`monaco.editor.colorize`. It is anchored at a position of a window. Its
keys:

- `K` (or `CTRL-W d` again) focuses it;
- `j k <C-d> <C-u> gg G` scroll it, and `y` copies;
- `<Esc>` or `q` closes it, and so does any edit or cursor move.

Monaco's hover feature is never loaded.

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
  "name": "docker", "title": "Docker", "version": "1.2.0", "apiVersion": 1,
  "activation": ["page", "command", "startup", "language:rust"],
  "command": { "ex": "Docker", "palette": [{ "id": "open", "title": "Docker: Show Containers" }] },
  "page": { "title": "Docker", "icon": "container" },
  "parts": {
    "ui":      { "main": "dist/ui.js",
                 "capabilities": ["page", "ui.ask", "clipboard.write", "workspaces.attach"] },
    "machine": { "main": "dist/machine.js",
                 "node": { "exec": ["docker"], "fs": { "read": ["${root}"] } },
                 "capabilities": ["ui.read", "ui.notify", "terminal", "editor.write"] }
  },
  "secrets": [{ "slot": "token", "description": "…", "part": "ui" }],
  "settings": { "interval": { "type": "integer", "default": 5000, "description": "Poll while shown, ms" } }
}
```

Notes on the manifest:

- **Two lists per part, two different things.** `node` is the seat belt
  of the part's own Node process in its place (`machine` and `toolchain`
  parts only; a `ui` part has no Node). `capabilities` is what the broker
  grants it ([Capabilities](#capabilities)).
- **A part that runs a language server** declares it with the part:
  `"toolchain": { "servers": [{ "id", "command", "languages" }] }`. A
  server can belong to a `machine` part, for one that needs the machine
  but not the toolchain, or to a `ui` part, for one that needs only
  document text (Copilot's). A `ui` part's server is started by the UI
  host on this Mac, with the Mac's files and network, so declaring one is
  the `host.exec` capability in effect: the approval shows it as that,
  with its command.
- **`${root}`** is the Workspace's folder as that part's place sees it.
- **One API version.** DevHub supports exactly one `apiVersion`, and
  another is refused at install: `"<name>" needs DevHub's extension API N;
  this DevHub has M`. There are no shims.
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
settings = { interval = 3000 }            # checked against the manifest
secrets = { token = "docker-hub-token" }  # slot → a name in DevHub's secret store

[extensions."statiolake/docker.devhub".hosts]   # per-host grants for remote parts (Capabilities)
"build-box" = ["clipboard.read"]                # the machine part on the SSH host build-box
"build-box/toolchain" = []                      # its container's toolchain part
```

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
- **The lock.** `<userData>/extensions/lock.json` records each install:
  the repository, tag, sha256, the capabilities approved, and when. An asset
  whose bytes differ for the same tag is refused, because the tag was
  moved. `devhub --tell extensions forget <repo>` lets the person accept
  it again.
- **Updates.** Nothing updates by itself. Main lists each repository's
  releases (`gh api`) daily and when the settings window opens, and shows
  "v1.3.0 available" there. Updating is editing `version`, or the window's
  Update button writing it ([decision](#the-masters-decisions) 5).
- **Delivery.** A part's file is delivered to its place, the machine or
  the container, at `~/.devhub-server/extensions/<sha256>/`, once per
  place per sha256 (`toolDelivery.ts`'s way).
- **The bundled-binaries rule.** This is a second exception to "nothing
  downloads while DevHub runs" (the speech model is the first). The URL is
  GitHub's, through `gh`, for a repository the person named.
  `bundled-binaries.md` and its guard (`bundledBinaries.test.ts`) are
  updated to say so.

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
  runner. A crash takes down one part. Its page and `:ext info` show it,
  and the restart rule applies.

### The API

`devhub.d.ts`, in outline (XT1 writes the full signatures). Every part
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
  readonly place: { role: "ui" | "machine" | "toolchain"; root?: string };   // root: the Workspace's folder, as here
  readonly workspace?: Workspace;                       // machine and toolchain parts: the Workspace they serve
  readonly workspaces: { list(): readonly WorkspaceInfo[]; get(id: string): Workspace;   // the ui part's way to one
                         onDidOpen(fn: (w: WorkspaceInfo) => void): Disposable };
  readonly part: (role: "ui" | "machine" | "toolchain") => { call<T>(method: string, ...args: unknown[]): Promise<T> };
  handle(method: string, fn: (...args: unknown[]) => unknown): Disposable;   // what other parts may call
  readonly settings: { get<T>(name: string): T; onDidChange(fn: () => void): Disposable };
  readonly storage: { get<T>(key: string): T | undefined; set(key: string, value: unknown): Promise<void> };
  readonly secrets: { get(slot: string): Promise<string | undefined>; set(slot: string, value: string): Promise<void> };
  readonly commands: { register(id: string, run: (args: readonly string[]) => void | Promise<void>,
                                complete?: (args: readonly string[]) => readonly string[]): Disposable };
  readonly pages: { onOpen(fn: (page: Page, workspace: WorkspaceInfo) => void): Disposable };  // ui part; Page: render, onAction,
                                                        // onDidShow/onDidHide, setBadge, reveal (The page)
  readonly agents: { beside(workspace: string): Promise<{ id: string; name: string } | undefined>;   // ui.read
                     send(agentId: string, text: string): Promise<void> };              // agents.send: queued as the master's words
  readonly links: { handleFile(fn: (workspace: WorkspaceInfo, file: string, line?: number) => boolean | Promise<boolean>): Disposable };   // links
  readonly ui: { notify(kind: "info" | "warning" | "error", text: string): void;            // ui.notify
                 ask<T extends string>(question: string, answers: readonly { id: T; label: string }[]): Promise<T | undefined>;   // ui.ask
                 input(prompt: string, initial?: string): Promise<string | undefined>;      // ui.ask
                 pick<T>(items: readonly { label: string; description?: string; value: T }[]): Promise<T | undefined>;   // ui.ask
                 active(): Promise<ActiveEditor | undefined>;                                // ui.read, and the rest of this block
                 onDidChangeActive(fn: (a: ActiveEditor | undefined) => void): Disposable;
                 theme(): Promise<{ kind: "light" | "dark"; roles: Readonly<Record<Role, string>> }>;
                 onDidChangeTheme(fn: () => void): Disposable };
  readonly clipboard: { write(text: string): Promise<void>; read(): Promise<string> };      // clipboard.write, clipboard.read
  readonly browser: { open(url: string): Promise<void> };                                  // browser.open: http and https only
  readonly host: { readFile(path: string): Promise<Uint8Array>;                            // host.fs: the Mac's files, by the declared paths
                   writeFile(path: string, bytes: Uint8Array): Promise<void>;
                   exec(argv: readonly string[]): Promise<{ code: number; stdout: string; stderr: string }>;   // host.exec, by the declared programs
                   fetch(url: string, init?: { method?: string; headers?: Record<string, string>; body?: string }):
                     Promise<{ status: number; headers: Record<string, string>; body: string }> };   // host.net, by the declared origins
  readonly languages: { request<T>(server: string, method: string, params: unknown): Promise<T>;
                        notify(server: string, method: string, params: unknown): void;
                        onNotification(server: string, method: string, fn: (p: unknown) => void): Disposable };
  readonly log: { info(text: string): void; error(text: string): void };
}

interface ActiveEditor {                                 // the Editor page's current window, mapped into the part's place
  readonly workspace: WorkspaceInfo;
  readonly file: string; readonly languageId: string; readonly version: number;
  readonly selections: readonly Range[];                 // every cursor, primary first
  readonly mode: "normal" | "insert" | "visual" | "replace" | "cmdline";
}

interface Workspace {
  readonly info: WorkspaceInfo;                          // id, label, folder, machine, container?
  readonly editor: Editor;
  readonly storage: { get<T>(key: string): T | undefined; set(key: string, value: unknown): Promise<void> };   // per Workspace, kept on this Mac
  readonly terminal: { run(argv: readonly string[], o?: { title?: string; in?: "machine" | "toolchain" }): Promise<void> };
  attachContainer(ref: ContainerRef, folder?: string): Promise<void>;   // container-workspaces.md
}

interface Editor {
  open(file: string, o?: { at?: Pos; split?: "horizontal" | "vertical" | "tab"; reveal?: boolean }): Promise<void>;   // reveal: show the Editor tab
  documents(): readonly { file: string; languageId: string; version: number; modified: boolean }[];
  read(file: string): Promise<{ text: string; version: number | undefined }>;   // the buffer, else the disk
  edit(file: string, edits: readonly TextEdit[], at: { version: number }): Promise<void>;   // one undo step
  onDidChange(fn: (e: { file: string; version: number; changes: readonly TextEdit[] }) => void): Disposable;
  decorations(namespace: string): { set(file: string, items: readonly { range: Range; role: Role; after?: string; hover?: string }[]): void };
  diagnostics(source: string): { set(file: string, items: readonly Diagnostic[]): void };
  listBuffer(title: string, text: string, o?: { language?: string; follow?: boolean }):
    Promise<{ append(text: string): void; close(): void }>;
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
- **Commands are ex commands.** An extension has one user command, its
  manifest's `command.ex`, with its registered ids as subcommands
  (`:Docker stop api`). Tab completes the ids and then
  `complete`'s answers. Its `palette` entries are DevHub palette commands.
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

### The standard library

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

| Module | Is | Roles |
| --- | --- | --- |
| `std/exec` | running a program with the Runtime's semantics in the part's place: the place's login environment, `resolveProgram`'s search and its "unavailable" sentence for a missing program, argv only (never a shell string), line streams, cancellation, a non-zero exit as an error with its stderr | `machine`, `toolchain`; in a `ui` part, over `host.exec` |
| `std/watch` | file watching: `fs.watch` where it works, else a poll at the place's cadence, settled (500 ms after the last change, the Review tab's rule), and `HEAD` and refs watched for git | `machine`, `toolchain` |
| `std/pages` | page models: `list` and `tree` (sections, grouping, folders folded to one row as `src/main`, selection kept across renders), `table` (columns, sort), `form` (fields, validation, dirty state), built as the component trees of [The page](#the-page) | all |
| `std/docker` | a docker and Compose client over `std/exec`: `ps`, `inspect`, `logs -f`, start/stop/rm, `compose` by project and service, parsed from `--format json`. Its parsing is the pure module main's `container.ts` uses (CW2), one fact in one place | `machine`, `toolchain` |
| `std/lsp` | helpers for a part's own declared servers over `languages`: typed requests and notifications, `workspace/executeCommand`, a status tracker, LSP and DevHub positions | all |
| `std/log` | levelled logging into the extension's log buffer, with the broker's redaction | all |

**Third-party libraries** remain the extension's business: an npm
dependency, a git dependency included, pinned in the extension's own
lockfile and bundled into its part's file. DevHub depends on none of
them, and never installs one.

### The page

**Where.** A page has one of two placements, by the manifest's
`page.placement`:

- `editor` (the default): a buffer of kind `page`, below;
- `side`: a tab of a Workspace's right area beside a full Agent, next to
  ターミナル, ブラウザ and エディタ (`model/sideArea.ts`), with its title,
  a badge (`page.setBadge`, as the Review tab carries the number still to
  view) and a `Cmd+Q` chord the manifest names (`"chord": "R"` for
  `Cmd+Q Cmd+R`), checked free against DevHub's chords at install. The
  Review extension is the first.

In both, the page is drawn by the same renderer and key model, and
`onDidShow`/`onDidHide` tell the part when it is on screen (to follow or
poll only then).

An `editor` page is a buffer of kind `page`
(`BufferEntry.page: { extension }`, a kind `BufferEntry.kind` reserved) in
a Workspace's Editor. The `ui` part draws it for that Workspace
(`pages.onOpen(page, workspace)`). `:{Ex}` with no arguments, its palette
entry or `:ext open {name}` opens it in a vertical split at the left, like
FT1's tree. It can also be `:tabnew`'d, `:b`'d or `CTRL-W`'d like any
buffer. The session keeps it, and after a restart it is drawn again
("Starting…" until the part answers). A page about DevHub as a whole is
still shown in some Editor, a `page` buffer in whichever Editor opens it
([decision](#the-masters-decisions) 4).

**What.** The `ui` part sends whole trees (`page.render(tree)`), and the
page diffs them. A node is data: its actions are names that come back as
`page.onAction(name, item)`, never closures or HTML (the Neovim-era
lesson, below). The components, in VS Code's look:

| Component | Is | VS Code's counterpart |
| --- | --- | --- |
| `toolbar` | buttons with key hints | a view's title actions |
| `list` | rows `{ id, label, description, icon, badge, tone, children?, collapsed?, actions?, menu? }`, `sections` with sticky headings | a tree view, Explorer's look |
| `empty` | a message with buttons | `viewsWelcome` |
| `form` | `text`, `number`, `select`, `checkbox`, `button` | a webview form |
| `table` | columns and rows, sortable | — |
| `chart` | line and scatter series, axes, a legend (the dataviz rules of `themes.md`) | a webview chart |
| `markdown`, `text`, `badge`, `progress`, `kbd` | as named | — |
| `split` | two panes, sized | a panel beside a view |
| `codeView` | a read-only file or range of one, drawn by DevHub's Monaco ([Code in a page](#code-in-a-page)) | a read-only editor |
| `diffView` | a read-only diff, inline (one column, the change drawn in place, both line numbers) or side by side; line marks in a column before the numbers (Review's `•`); comment threads and a composer as view zones in the UI font | the diff editor |
| `frame` | a web frame (below) | a webview |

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
- `CTRL-W`, `:` and `q` are the Editor's.

An extension's keys may not take `CTRL-W`, `:` or `<Esc>`. The registry's
checks apply to a page's keymap too: no key twice, prefix free. In the
`side` placement there is no Editor around the page: `CTRL-W`, `:` and `q`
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
engine in a read-only view mode (`BufferEntry.kind: "view"`):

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
  Editor can come back (`:Review`, `Cmd+Q Cmd+R`), each side keeping its
  own position (The Review extension).

### Permissions, capabilities, the broker

**The trust boundary is the person naming a repository and a tag**, and
the lock pins the bytes. On top of that sit two different guards, and
DevHub says what each one is.

**Node's permission model, for `machine` and `toolchain` parts.** Its own
documentation says what it is: *"a 'seat belt' approach, which prevents
trusted code from unintentionally changing files or using resources that
access has not explicitly been granted to. It does not provide security
guarantees in the presence of malicious code."* (nodejs.org/api,
"Permissions"). DevHub says the same and claims no sandbox for these
parts ([decision](#the-masters-decisions) 1).

- Each such part process runs with `--permission` and, from its `node`
  list:
  - `--allow-fs-read`: its own directory, plus its `fs.read`;
  - `--allow-fs-write`: its `fs.write`;
  - `--allow-child-process` when `exec` is not empty;
  - `--allow-net` when `net` is true.

  `exec`'s list cannot be enforced by Node; it is shown to the person.
  Whether Electron 43's Node and the delivered Node honour each flag is
  XN's spike. Node's own caveats apply: symlinks are followed, and
  existing file descriptors bypass it.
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

| Capability | Gives | Local part | Remote part |
| --- | --- | --- | --- |
| `ui.read` | the active editor (file, language, version, selections, mode), open files, the theme, its Workspace's facts | at approval | at approval |
| `ui.notify`, `ui.ask` | notifications; `ask`, `input`, `pick` in the quick pick | at approval | at approval |
| `page` | draw its page (a `ui` part's) | at approval | — |
| `editor.read` | `documents`, `read` of its Workspace's buffers | at approval | at approval |
| `editor.write` | `open`, `edit`, `decorations`, `diagnostics`, `listBuffer` in its Workspace | at approval | at approval |
| `terminal` | `terminal.run` in its Workspace's machine or toolchain | at approval | at approval |
| `languages` | its own declared servers | at approval | at approval |
| `clipboard.write` | write the Mac's clipboard | at approval | at approval |
| `browser.open` | open an `http`/`https` URL on the Mac | at approval | at approval |
| `links` | take file links followed beside the Workspace's Agents (`links.handleFile`) | at approval | at approval |
| `workspaces` | list and reach other Workspaces | at approval | per-host grant |
| `workspaces.attach` | `attachContainer` on its Workspace | at approval | per-host grant |
| `agents.send` | queue text for the Workspace's Agent as the master's words | at approval | per-host grant |
| `clipboard.read` | read the Mac's clipboard | at approval | per-host grant |
| `secrets` | its declared slots from DevHub's secret store | at approval | per-host grant |
| `host.fs` | the Mac's files, by the declared paths | at approval | per-host grant |
| `host.exec` | run a declared program on the Mac (a `ui` part's server counts as this) | at approval | per-host grant |
| `host.net` | HTTP from the Mac, as the Mac, to the declared origins | at approval | per-host grant |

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
`:ext log {name}` as a `list` buffer. It holds the part's own `log.*`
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
([Re-made extensions](#re-made-extensions)). It is **still bundled** with
DevHub, at a pinned release (below), so the review works out of the box
on every Mac with no fetch, approval or update, as the earlier
recommendation (`extensions/review/` in this repository) wanted.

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

| Directory | What |
| --- | --- |
| the core (Go, today's `internal/`, no cgo) | the diff of a scope against the work tree, untracked files, statuses, a file's view with both line numbers, marks with snapshots and changed since, the comment threads and their store, the agent CLI, and the stdio boundary (`review-relay attach`, JSON lines) every front-end uses; vscode-review-relay's comments-only core is merged back into it |
| the viewer (today's `main.go`, `window_*.go`, `internal/{app,macapp,server/assets}`) | the standalone window, a front-end of the core like the others |
| `vscode/` | the VS Code extension, moved from vscode-review-relay |
| `nvim/` | the Neovim plugin, moved from vscode-review-relay as it is. Whether it stays maintained is the master's: his dotfiles load it only inside DevHub's GUI (`cond = env.is_devhub_gui`), which is gone, so today it runs nowhere; its plain-text drawing for a terminal Neovim is what is left |
| `devhub/` | the DevHub extension: a `machine` part running the core on the Workspace's machine, and a `ui` part, the page, drawing the file through `diffView`/`codeView` |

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
is the one DevHub supports. DevHub pins it: `extensions/bundled.json`
names the repository, the tag and the asset's sha256, DevHub's build
fetches that asset and checks the digest (as the tools release is
fetched; nothing downloads while DevHub runs), ships it in the app and
delivers it to hosts by digest, and it is loaded without `gh` or the
person's lock, its capabilities listed in `:ext info` and granted without
a question (the pin is DevHub's commit's). It still goes through the
manifest, the broker and the call log, and a purity test in
`devhub/` holds it to `@devhub/api` (no `electron`, nothing of DevHub's
`main/` or `model/`). Lockstep, the cost of the move: one API version and
no shims, so a DevHub change to an API the extension uses lands with a
review-relay release built against it and the pin bumped in the same
DevHub commit; DevHub's suite loads the pinned release against the API
of that commit and fails on an `apiVersion` that is not its own. For work
across both repositories, DevHub's build takes a local `devhub/` build in
place of the pinned asset when told to (`scripts/build-extensions.mjs
--review <dir>`), never by default.

**The in-tree tab goes** once the pinned extension does everything
`review.md` says (RV4): `shell/side/ReviewTab.tsx`, `main/review/*`, what
is left of `model/review.ts` and the side pieces are removed, there is no
coexistence, and `<userData>/review.json` is converted once.

### What it needs from the API

These are the first XT tasks, in `editor-tasks.md`'s order:

| Piece | Task |
| --- | --- |
| the manifest, `@devhub/api`'s types, capabilities | XT1 |
| `std/exec`, `std/watch`, `std/log` | XS1 |
| `std/pages` (the file list as tree or paths) | XS2 |
| bundled loading (a pinned release named in `extensions/bundled.json`, delivered by digest) | XT2 |
| parts, the broker, the call log | XT3 |
| the UI part runner (its `ui` part) | XT4 |
| `:Review` | XT5 |
| the `side` placement, its chord `R` and badge; `onDidShow`/`onDidHide` | XT6 |
| `list`, `toolbar`, `empty` | XT7 |
| `form` (the composer, the revision field) | XT8 |
| `diffView`, `codeView` | XT9 |
| the engine's read-only view mode | XV1 |
| `ui.active`, `ui.ask`, `clipboard.write` | XT10 |
| `workspace.storage` | XT11 |
| `agents.beside`/`send`, `links.handleFile`, `editor.open … reveal` | XT12 |

### What it keeps

Everything `review.md` describes, behaviour unchanged unless said here:
the scopes (ブランチ, 未コミット, 指定 with `X` and `X...`, recent
revisions), tree or paths (`t`), statuses, the whole file with its change
drawn in place, viewed marks with snapshots under `refs/devhub-review/<id>`,
changed since viewed (`•`, `s`), 未確認のみ (`u`), 確認済みを消去 (`X`),
refreshing while shown, pending and single comments, `?` questions,
sending to the Agent beside the area, the keys, and `Cmd+Q Cmd+R`.

### Its parts

- **`machine`**: runs the core on the Workspace's machine, the build of
  that machine's platform from the extension's own directory, over its
  stdio boundary: the scope's files, a file's view, the marks and the
  changed-since comparison come from it (the core runs git), and it
  follows the folder and `HEAD` with `std/watch`, asking the core again.
  It runs where the files are, so an SSH Workspace is watched natively
  there, with the place's cadence poll only where `fs.watch` gives
  nothing. Capabilities: `ui.read`. `node`: `exec: ["${extension}/bin/review-relay", "git"]`,
  `fs.read: ["${root}"]`.
- **`ui`**: the page in the `side` placement (title レビュー, chord `R`,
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
  first change. Both show the エディタ tab beside the same Agent
  (`editor.open(file, { at, reveal: true })`).
- **Editor → Review.** `:Review` (the extension's ex command with no
  subcommand), and `Cmd+Q Cmd+R` pressed in the Editor, show the review of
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
  and nothing else changes.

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
  (`nodeProgram()` on this Mac; the README needs Node ≥ 20.8). Nothing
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
  folder costs only quality and raises no error, is CP2's check, recorded
  here when it is done.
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
- **Settings and commands.** `enabled_languages` and `debounce_ms`.
  `:Copilot` toggles it for the buffer, and `:Copilot
  status|signin|signout` do what they say.
- **The token.** The server keeps its own sign-in, the stated exception.
  The README documents neither where it keeps the token nor a way to
  supply one, so no path is named here, and DevHub never reads it.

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

| Extension | Repository | Shape |
| --- | --- | --- |
| Docker Containers | `statiolake/docker.devhub` (new) | the DevHub extension alone, on `std/docker`; `statiolake/vscode-docker-container` read as a reference |
| Pahcer UI | `statiolake/pahcer-ui` (renamed from `statiolake/vscode-pahcer-ui`; GitHub redirects the old name) | a pnpm workspace: `core/`, `vscode/`, `devhub/`, released from one tag as a VSIX and `devhub-extension.tgz` |
| Review | `statiolake/review-relay` | Review Relay's one home: the Go core, the viewer, `vscode/`, `nvim/`, `devhub/`, released from one tag; bundled with DevHub at a pinned tag ([The Review extension](#the-review-extension-the-apis-proving-ground)) |
| Copilot | `statiolake/copilot.devhub` (new) | the DevHub extension alone ([Copilot](#copilot)) |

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

| VS Code | DevHub page |
| --- | --- |
| Views: Running, Exited / Created, Resources | one `list`, three sticky `sections` (Running, Inactive, Resources with totals and reclaimable) |
| Items grouped by Compose project, icons by state, tooltips | rows grouped by project; `icon` + `tone`; image and status as `description`; ID, ports and compose files on the focused row's detail line |
| `view/item/context` menus, disabled items | the row's `menu` (`m`, `<S-F10>`), disabled entries with the reason |
| Title actions | the `toolbar`, `R`, `gp` |
| Start, Stop, Restart, Rebuild, Down, Down -v, Remove, Prune | row `actions` `S` `s` `r` `B` `d` `D` `X` `p` `P` (the `.devhub` plugin's keys); destructive ones through `ui.ask` |
| Logs (`TextDocumentContentProvider`) | `editor.listBuffer(…, { follow: true })` on `docker logs --tail N -f`; closing it stops the follow |
| Execute Bash | `terminal.run(["docker", "exec", "-it", id, "bash"])`: a window in the Workspace's terminal |
| — | **Open as Workspace's container** (`W`): `attachContainer` (`container-workspaces.md`) |
| Copy name | `clipboard.write` |
| Poll while visible | while the page is shown; refreshed after every action |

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

| VS Code | DevHub page |
| --- | --- |
| `pahcerInitialization` webview | the page's `empty`/`form` state while not initialised |
| `pahcerRunOptions` webview | a `form` region the toolbar's Run with options… (`O`) shows above the list |
| `pahcerResults` tree, by execution or seed, sort, comments | one `list`: `g` the grouping, `o` the sort; AC/WA badge, score, relative score, time; `c` a comment |
| Run (a VS Code task) | `terminal.run(["pahcer", "run"], { in: "toolchain" })`; the results file watched |
| Open input/output/error | `editor.open` in a split |
| Show diff (git) | a unified diff in a `listBuffer` (no diff view in phase 2) |
| Comparison webview (Chart.js) | a `chart` in a `split` (`C`), the series from `executionStatsAggregator`; `chartVariables.ts`/`expression.ts` stay in the core |
| Visualizer (AtCoder's HTML) | a `frame` in the `split`, `frame.serve(".pahcer-ui/visualizer")`, the seed and files through `frame.post` |
| Open GitHub, Copy source | `browser.open`, `clipboard.write` |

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
    through `codeView`/`diffView`), released from one tag. DevHub bundles
    it at a pinned tag and sha256; the in-tree tab is removed once it
    replaces it. `review-relay-ui.devhub` is archived, and merging
    vscode-review-relay in is the master's act in those repositories
    ([The Review extension](#the-review-extension-the-apis-proving-ground)).
12. **Review's keys in the file** over read-only Vim: `e`, `?` and
    `<Space>` override Vim's in that view; `]c`/`[c` changes, `]f`/`[f`
    files, `x` viewed and next, `v` stays visual, `t` on the file list
    and the toolbar ([The code is a
    `diffView`](#the-code-is-a-diffview)).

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
