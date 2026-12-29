# The Editor: language servers

How the Editor gives a language's features: diagnostics, jumps, hover,
completion, ghost text, signature help, rename, formatting, semantic
tokens. It builds on [`editor.md`](editor.md), the plain editor, and on
[`container-workspaces.md`](container-workspaces.md): a Workspace is a
machine with an optional container on it. The processes the client and the
servers run in, and what an extension adds to them, are
[`extensions.md`](extensions.md)'s; Copilot is [`copilot.md`](copilot.md)'s.
Why it is so is in the decision records
([`decisions/editor-extensions.md`](decisions/editor-extensions.md)).

- **The servers run where the Workspace's language tools are**: its
  container when it has one, else its machine.
- **Never swallow an anomaly.** A server that errors or times out says so,
  and nothing falls back silently.
- **Everything works from the keyboard.**
- **The look is VS Code's** ([decisions/editor.md](decisions/editor.md): a
  modern editor, not a terminal one). Hovers, the completion menu, ghost
  text and the status items use DevHub's UI font and VS Code's layout.
  Monospace is used only for buffer text and quoted code.

## The decisions, in one table

| Question                              | Decision                                                                                                                                                                                                                                                                                                                                                    |
| ------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Where LSP lives                       | In the Workspace's **toolchain host**, next to the servers (in its machine host for a server a `machine` part declares, and in the UI host on this Mac for a server a `ui` part declares, such as Copilot's; the page merges them). The Editor core stays pure: it has a `LanguageFeatures` port and an async-result rule ([Into the core](#into-the-core)) |
| Which servers                         | Named in `settings.toml` (`[editor.language_servers.<name>]`) or declared by an extension. They are the person's programs, resolved in the toolchain (`bundled-binaries.md`, "the person's programs"), or a mason-registry `package` DevHub downloads here and delivers                                                                                     |
| Paths                                 | The Editor's buffers are machine paths. The toolchain host maps them to the container's paths and back (`PathMap`, from the container's mounts). A path outside every mount opens as a marked **container file** (`container-workspaces.md`)                                                                                                                |
| Async results in a synchronous engine | `ChangeContext.awaitResult`: keys typed meanwhile are held, `<C-c>` cancels, there is a deadline with a message, the result joins the undo step, and macros and `.` wait and go on ([Async results](#async-results))                                                                                                                                        |
| Keys that depend on what is shown     | Insert `<Tab>`, `<C-y>` and `<C-e>` consult the insert-mode ports (`ctx.inline`, `ctx.menu`) first, as Vim's `i_CTRL-Y` does when the popup menu is visible                                                                                                                                                                                                 |
| Completion menu                       | Monaco's suggest widget driven by commands ([Completion: Monaco's widget](#completion-monacos-widget))                                                                                                                                                                                                                                                      |
| Hover, signature help, a diagnostic   | DevHub-drawn floats in VS Code's hover look ([Floats](#floats))                                                                                                                                                                                                                                                                                             |
| Diagnostics                           | Monaco markers, `]d [d ]D [D`, `gd`, counts in the status bar                                                                                                                                                                                                                                                                                               |
| Ghost text                            | Monaco's inline completions feature driven by commands, with one cursor ([Ghost text](#ghost-text-monacos-inline-completions))                                                                                                                                                                                                                              |

## Into the core

### Language facts

- `CommandContext.language`: `{ id, lineComment?, blockComment? }` of the
  buffer, from Monaco's language configuration, which one file reads
  (`monaco/languageConfig.ts`); folding reads its rules through it.
- **`'filetype'`** (`ft`, buffer scope) is the model's language id, and
  `:set editor.language rust` calls `setModelLanguage`.
- **The comment leader.** `gq` takes it from `lineComment` when there is
  one, else from the current list (`//` `#` `%`).
- **`gc`/`gcc`**, Neovim's built-in commenting, uses `lineComment`, else
  `blockComment`. A language with neither is
  `'<language>' のコメント文字列がありません`.

- `Language` (`core/languageFeatures.ts`) is `{ id, lineComment?,
blockComment?: [start, end] }`. `ctx.language` is the facts of the
  buffer's `'filetype'`, through the `Languages` port (`facts(id)`) the
  engine is given (`createEngine({ language: { languages } })`); without
  one it is `{ id }` alone. The page's is `monaco/languageConfig.ts`'s
  `monacoLanguages`, which reads the resolved configuration's `comments`
  (Monaco normalises `lineComment`, a string or `{ comment, noIndent }`,
  into `lineCommentToken`). The harness's is `languageFeatures.testKit.ts`'s
  `fakeLanguages`, a table of Monaco's own strings.
- **Lazy configurations.** Each Monarch language (`monaco/load.ts`: every
  one Monaco ships and DevHub's own, "Languages, roots and feature switches")
  loads its configuration the first time a model has the language (with an
  `import()` for Monaco's; DevHub's grammars are bundled and set then).
  Until it has, its facts are its id alone, so a `gq` in the same
  breath as `:set editor.language rust` takes Vim's default leaders. A file's model is
  made when it is read, so by the time a person types the facts are there.
- **`editor.language`** is bound to the model with `OptionStore.bind(name,
{ get, set })`: a buffer setting whose value is the page's. It admits the
  buffer scope alone, so it is no `[editor]` value. An alias names its language
  (`sh` is `shell`), and a name Monaco does not know is refused with
  E474: checked in Monaco 0.58, `setModelLanguage` with an unknown id
  quietly takes `plaintext`. A reload of the file (`retext`) keeps the
  model's language, as it keeps the indent options.
- `gq`'s leader is `lineComment` when the language has one, and only
  that one (in Python `//` is text); else Vim's list.

### `LanguageFeatures`

`core/languageFeatures.ts` holds the port: what the current buffer's servers
provide and which of them do not run, its diagnostics, their trigger
characters, and `request(feature, at)`, which answers a `PendingAnswer`
(`core/pending.ts`). The page implements it over the hosts, and the harness
takes a fake.

What is asked and answered is declared once, in
`model/languageRequests.ts`: `Requests`, each feature's question (`at`) and
answer, from which `Feature`, `RequestAt<F>` and `Answer<F>` come, and the
types the answers are made of. The core, the page, `lsp/request` on the
hosts' port and the host that asks the server all name these, so what a
server's answer is made into is checked against what the page reads. A
feature is added there, and the compiler lists the rest: its words, how
several servers' answers are one (`MERGE`), the LSP request it is asked by
(`REQUESTS`, `extensionHost/lsp/features.ts`; the capabilities it is offered
and registered by are read from the protocol package's declaration of that
request) and its parameters and answer (`EXCHANGES`,
`extensionHost/lsp/convert.ts`).

A `PendingAnswer`'s `server` names who answers (`rust-analyzer`) and `what` what is
asked, in the feature's words (`定義`): the messages and the status bar say
both. `settled` rejects with the server's error, whose `message` is shown in its
words. `cancel` sends `$/cancelRequest`; a late answer is ignored.

Positions and ranges are DevHub's (`@devhub/api`'s `Pos` and `Range`): LSP's
UTF-16 characters are their columns, minus one.

In `core/languageFeatures.ts`:

- `ctx.features` (`CommandContext`) is the port; the engine is given it
  (`createEngine({ language: { features } })`), and without one it is
  `noLanguageFeatures`, which provides nothing. The harness takes `FakeLanguageFeatures` (`languageFeatures.testKit.ts`:
  what it provides is a set, each request is kept for the test to
  `resolve`, `reject`, or see `cancelled`).
- `FileRef` (`{ on: "machine" | "toolchain", path }`,
  `model/workspaceFile.ts`) is the one name of a file, in the core, the
  page, main and the hosts.
- `Pending<T>` is here, where `awaitResult` takes it.
- **The LSP keys** are entries in files of their own,
  and each says `noLanguageServer` (`rust の言語サーバーはどれもホバーを提供していません`) where no server
  provides the feature (one that is still being started or installed, or
  does not run, is said first, by name: what it would offer is not known
  yet, `LanguageFeatures.servers`): `actions/hover.ts`
  (`hover`);
  `actions/definition.ts` (`definitionJump` `definitionSplit`
  `typeDefinition` `implementation`,
  each a jump); `actions/references.ts` (`references`
  `documentSymbols`); `actions/rename.ts` (`rename`);
  `actions/codeAction.ts` (`codeAction`);
  `motions/diagnostic.ts` (`nextDiagnostic` `previousDiagnostic`
  `lastDiagnostic` `firstDiagnostic`) and `actions/diagnostic.ts`
  (`diagnosticFloat` `diagnosticsList`); insert `<C-x><C-o>` `<C-n>` `<C-p>`
  (`insert/completion.ts` `omniComplete` `completeNext` `completePrevious`);
  insert `<M-i>` (`insert/signature.ts` `signatureHelp`),
  which does nothing without a server, as the table says. Each declares its
  own keys; [`keybindings.md`](keybindings.md) ("The Editor's own keys")
  lists those that are not Neovim's. The inline keys (`<C-]>` `<M-]>` `<D-Right>` …) are under
  "Ghost text".

### Async results

`ChangeContext.awaitResult(pending, then, { deadlineMs })` makes a
command wait; it is false (with the error below) where it may not.
`then(ctx, value)` runs as a command of its own on the text as it is
then, as `ask`'s answers do, and may wait again. Its precedents are
`ChangeContext.ask` and a wait's held inputs, and the engine has one wait
for all three kinds (`engineCore.ts` `CommandWait`, one at a time editor-wide): the
shell's (`ExShell.run`, keys dropped, an undo step of its own), a
result's (keys held, the undo step joined) and a question's undo hold.
`pending.ts` has the deadlines (`DEADLINE_MS.short`, `.long`), the
`Clock` the engine is given (`CreateEngine.clock`; the core has no
timers) and `allPending` (several requests as one); the fakes are in
`pending.testKit.ts` (`FakePending`, `FakeClock`; the harness's clock is
`vim.clock`). The rule:

- **Keys typed meanwhile are held** in order and given after `then`. On a
  failure or a cancel they are dropped (as Vim flushes typeahead on an
  error), and the message says how many. IME commits are held with them; a click
  moves nothing. A held
  `:` opens the command line and the held keys after it type into it; the
  page's input opens with what they typed (`Engine.lineStart`). The page
  gives every key to the waiting engine (`Engine.waiting`), page-wide.
- **`<C-c>` cancels**: `$/cancelRequest`, and the command fails with
  `割込まれました`.
- **A deadline** (`DEADLINE_MS`): shorter for a jump, `K` and a rename's
  prepare than for formatting, rename and code actions. Missing it fails with
  `rust-analyzer が 定義 に 10 秒以内に応答しませんでした`. After
  `--wait-after` (`Clock.waitAfterMs`) the status bar shows the wait
  (`Engine.waitingFor`, `StatusBar.waiting`: VS Code's spinning item, its
  tooltip saying Ctrl+C cancels).
- **A stale answer is refused.** If the buffer's version moved meanwhile
  (an external reload, or a server's `workspace/applyEdit`
  landing meanwhile), the command fails with
  `<server> を待つ間にバッファが変更されました`. A server's error is the
  command's error, in the server's words: `<server>: <message>`.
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
  `ここでは答えを待つコマンドを実行できません` (`CANNOT_WAIT`), and the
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
is `{ pos, file?: FileRef, buffer? }`:
the motion maps a `Location` to it (its range's start). A machine path
opens through `addBuffer`; a container file opens as its own marked buffer
(`addBuffer(…, "toolchain")`). With
several cursors the primary's request is awaited and the others
cancelled. No built-in motion defers: `gd` and `gD` are a text search
only, as Neovim's are.

### Keys that depend on what is shown

`InsertContext` has two ports, implemented by the page:

```ts
interface InlineSuggestions {
  shown(): boolean;
  accept(part: "all" | "word" | "line"): AcceptedItem | undefined;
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
}
```

What asks them:

- `insert/basic.ts`'s `<Tab>` accepts the ghost text when it is
  `shown()`. **This is the whole `<Tab>` rule in insert mode:** ghost text
  shown, accept it; else the key itself (a tab, or spaces under
  `'expandtab'`). The completion menu does not take it (`<C-y>` accepts),
  and there is no snippet session for it to jump in: a snippet a server
  sends is inserted as plain text ("Completion: Monaco's widget"), so
  Neovim's `vim.snippet` `<Tab>`/`<S-Tab>` jumps have nothing to jump.
- `insert/keys.ts`'s `<C-y>` and `<C-e>` accept or cancel the menu
  when it is `visible()`. That is Vim's own rule
  (`:help popupmenu-keys`).

`ctx.inline` and `ctx.menu` (`InsertContext`) are the
window's ports, given to its engine (`createEngine({ language: { inline,
menu } })`). The page gives `noInlineSuggestions` and `noCompletionMenu`
(never shown) to a page with no ghost text or completion ("Completion: Monaco's widget", "Ghost text"). **While keys are fed or `.` replays**
both read as hidden, whatever the page shows: a macro, `:normal` and `.`
type what they recorded, so a replayed `<Tab>` is a tab. `<C-y>` with the
menu visible and no item selected fails and copies nothing. Accepted text
in the insert log (below) is the completion's and the ghost text's.

The keys that drive them:

- insert `<C-n>` `<C-p>` (the menu);
- insert `<C-x><C-o>` (omni completion);
- insert `<C-]>` (dismiss);
- insert `<M-]>` `<M-[>` (cycle, every platform) and, on the Mac,
  `<D-]>` `<D-[>`. The Cmd forms are there because Option keys do not
  arrive as Meta on a Mac.
- insert `<D-Right>` on the Mac (accept a word, VS Code's). On Windows and
  Linux VS Code's `<C-Right>` is insert mode's WORD forward, so no key
  accepts a word there by default (a row of the person's can bind
  `insert:inlineAcceptWord`);
- insert `<M-i>` and, on the Mac, `<C-s>`, Neovim's (signature help; off
  the Mac `<C-s>` is the GUI write).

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
([The settings tree](#the-settings-tree)), VS Code's settings in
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

`model/configTables/editor.ts` declares the table. A change reaches every running
host at once ("What the client does"). A command the toolchain cannot resolve
is said once per Workspace, naming the directories searched. There are no
built-in server definitions: nothing runs that is not in the person's file.

#### Adding a server

DevHub knows the common servers (`model/knownLanguageServers.ts`: one table
of name, package, command, languages and root markers), only to write their
table for the person. Settings ▸ エディタ lists those not configured, each
with 追加, which writes `[editor.language_servers.<name>]` with its
`package`; the program is downloaded when a file of its language is next
open, as any package is (below). The heading says so before the press.

A buffer whose language has no server, and which DevHub can add one for,
says 言語サーバーなし in the status bar, once every host has said its
servers (`HostsStatus.addable`), and never as a notice. Pressing it is
`:lsp add`: Settings, with that server's 追加 holding the keys, so Return
adds it. Nothing is written or fetched before that. `K`, `gd` and the other
commands that ask a server say the same line where the language has none
(`noLanguageServer`), and so does `:lsp info`.

#### Language servers from mason-registry

A server may name a package of
[mason-registry](https://github.com/mason-org/mason-registry) (Neovim
Mason's registry, Apache-2.0) instead of a program the place already has.
DevHub downloads it **on this machine**, keeps it, and delivers it to the
server's place, because that place (an SSH host, a container) may have no
internet; it is downloaded once and reused, like DevHub's delivered Node.
A `pkg:golang` package is the exception: it is built **on the place**, with the place's own `go`.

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
  (`languageServers/registryFeed.ts`):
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
  was last asked (`checkedAt`; one that does not read is set aside, said in
  main's log, and GitHub is asked again); the release before it is removed.
  - **When it is asked**: at DevHub's start when the settings name a
    `package`, at the first need otherwise, and every
    `REGISTRY_CHECK_MS` after. A DevHub that starts with a copy reads it at
    once and asks again in the background only when `checkedAt` is 6
    hours old or more.
  - **Offline** DevHub works from the kept copy; a check that fails is said
    in main's log ("… could not ask GitHub …, and keeps `<tag>`"). With no
    copy and no network the package's server is `unavailable`, saying the
    list could not be had and to check the network.
  - **The registry used is recorded**: each lock entry and each installed
    package's `devhub-package.json` say the release (`registry`) whose
    recipe installed it, and main's log says it at the install.
  - **The trust**: the registry's data comes from whatever its latest
    release says, a supply-chain risk accepted. What it moves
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
    refuse packages whose script only checks a prebuilt binary). An `npm:` or
    `node:` bin runs on the place's DevHub Node (`Runtime.nodeProgram()`,
    its environment the server's `env`): the place may have no `node`.
  - `pkg:pypi`: wheels installed
    here by pip, run on the Python DevHub delivers. See **DevHub's
    Python** below.
  - `pkg:golang`: built on the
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
    `registry.json` (a few fewer with the `.tar.xz` refusal, which is made
    from the recipe).
- **DevHub's Python** (`languageServers/python.ts`,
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
    package with no wheel is refused, quoting pip's own line.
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
  - **Checked for real** (on Linux x64, with the real build and PyPI,
    not in the tests): the build unpacked by `archive.ts` runs pip;
    `basedpyright` 1.40.2 installed for `linux_x64_gnu` (with its
    `nodejs-wheel-binaries`) and `basedpyright --version` ran through its
    launcher; `python-lsp-server[all]` 1.15.0 installed for
    `linux_arm64_musl` and its pure launcher ran here.
- **Go packages** (`languageServers/golang.ts`), as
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
    `unavailable`, naming the machine to install Go on and where it was
    looked for.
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
    their host, quoted as go's; nothing is left of it. A
    build must finish within `SERVER_INSTALL_TIMEOUT_MS`, as an install
    by pip or npm must, inside the host's 10-minute wait.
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
  install. Updating is writing `version` in `settings.toml`: the settings
  window has no action for it.
- **Delivery.** This machine runs the package from its directory. Any
  other place is given the tree as one gzipped tar, the same bytes for
  the same tree, at `~/.devhub-server/language-servers/<sha256>/`
  (`deliverArchive` in `extensions/deliver.ts`, which delivers the
  extensions too: once per place per digest, staging and rename, present
  when `devhub-package.json` is there; the place is asked first, with no
  bytes, so an archive already there is not sent again).
  Nothing on the place reaches the internet, except a golang package's
  build there (its `go` fetches modules as the person's would).
- **Running.** Main resolves the settings' servers when a toolchain host
  asks (`host/configuration`: `languageServersWire` with
  `LanguageServerPackages`, `main/languageServers/packages.ts`), the
  packages concurrently, so the host (which waits up to 10 minutes) gets
  every server; the command is the delivered bin. The rest (a server's
  lifecycle, its stop and resume, `:lsp info`) is any server's. **Never
  swallowed**: a package that could not be had makes the server's wire
  carry `unavailable` (`HostedServer.unavailable`: the package, the
  place, the target and what failed, in the person's words); the host never
  starts it and shows it `failed` with that sentence (status item, `:lsp
info`), and main's log has the program's words. A package DevHub cannot
  install (`cannotInstall`, `languageServers/registry.ts`) says what is left:
  a server the person installed, named by `command` with no `package`.
- **Attribution.** mason-registry is Apache-2.0; its licence is
  `apps/desktop/src/main/languageServers/LICENSE.mason-registry`. DevHub
  ships none of its data: the registry is downloaded from its release.
- **Not checked against real packages**: npm's `--libc` flag, the
  platform's optional packages for another target, and real release
  archives (a tar.gz, a `.gz`, a zip) have gone through the code only with
  fakes. `planPackage` was run over every package of a real registry
  release for three targets, with no error but a `PackageRefused`.

#### Languages, roots and feature switches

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
  - `gitcommit` (`COMMIT_EDITMSG`, `MERGE_MSG`, `TAG_EDITMSG`,
    `NOTES_EDITMSG`, `EDIT_DESCRIPTION`, Vim's names and id):
    `monaco/grammars/gitcommit.ts`, the `#` lines Git leaves out as
    comments and `#` as the comment fact. It is there so a commit message
    has a language of its own for `[language.gitcommit.editor]`
    (`text_width = 72`, as Vim's ftplugin sets it; `editor.md` "Settings").
  - DevHub's grammars are bundled with `load.ts` (they are small); their
    tokens are made and their configuration set the first time a model has
    the language, as Monaco's own. Large-file mode is Monaco's and
    unchanged: a model past the threshold is not tokenised, whatever its
    language.
  - **A file's language** (`languageForPath`, `languageConfig.ts`): a
    language naming the file exactly wins, else the longest extension the
    name ends in, the first registered on a tie (`.pp` is pascal's, ahead
    of ruby's), in any case; else plain text.
- **Glob root markers.** A `root_markers` entry holding `*`, `?`, `[` or
  `{` (`isGlob`, `model/languageServerTable.ts`) is a glob of one name,
  matched (`globRegex`, LSP's glob syntax, `watchedFiles.ts`) against the entries
  of each directory while walking up; a directory that is missing or may
  not be listed holds none, any other failure is thrown. A glob with a `/`
  is refused in the settings (`model/configTables/editor.ts`). A plain marker is looked for as a path
  (`existsSync`), so `.vim/` works.
- **`root_required = true`** (lspconfig's `workspace_required`): a file
  under no marker is given no server of that name: no fallback to the
  Workspace's folder or the file's directory (`#serverFor` answers none).
  It needs `root_markers` (refused otherwise). With no instance, `:lsp info`
  shows the configured server `idle`.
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
    that server once DevHub has them. There is no global switch: a feature
    off for every server is a `disable` on each.
- **Where they reach.** `LanguageServerConfig.rootRequired`/`disable`
  (declared in `model/configTables/editor.ts`), the settings window (its help names them),
  `HostedServer.rootRequired`/`disable` (`languageServersWire`,
  `packages.ts`; a part's servers have `false` and none) and
  `model/diagnosticReason.ts`.

#### Serving per document

A part's server may be gated by one of its extension's boolean settings:
its manifest entry names it (`servers[].enabledBy`, e.g. Copilot's
`"enabledBy": "enabled"`), and DevHub's LSP client gives a document to
that server **if and only if the setting's effective value for that
document is `true`** — the one resolver's value, the buffer's, its
language's, or the global one ([`editor.md`](editor.md) "Settings").

- **The page decides, per document**: the setting's buffer value is the
  page's, so at each sync (`HostDocuments.sync`, after every command and every
  change of the layers) it resolves each gate for each buffer
  (`HostDocument.offBy`) and says which servers a document is withheld
  from: `doc/open`'s `withheld` and, when that changes, `doc/withheld
{ doc, withheld }` (`PageHosts.#sendWithheld`), the whole list each
  time.
- **The host follows the level**, not edges: a document withheld from a
  server is never opened on it (`LspClient.#serve` skips it, so a server
  whose every document is withheld is not even started); a server newly
  withheld gets `didClose`, its diagnostics of the document are cleared
  and its features leave the page's `lsp/provides`, so nothing more is
  asked of it for that document; one freed gets `didOpen` with the text
  as it is now (`#withhold`). `lsp/request` for a withheld server is
  refused (`… does not serve …`), as for any server not given the
  document.
- **Status**: the language item names a gated-off server `copilot: オフ`
  and, in its tooltip, where it is set off (`オフ: typescript、
editor-settings.toml`, `このバッファ`, `この実行のあいだ`), the words
  `:set` shows for its sources (`settingSourceLabel`). `ActiveEditor.settings`'
  `from` keeps the English words (`sourceWords`), a value an extension
  may compare.
- **Composition with `setStatus`**: the part's `serving: false` stays the
  server-wide switch (signed out: the whole server provides nothing).
  Serving is both: the server serves a document only when it is serving
  and the document is not withheld.

`[editor.language_servers.<name>]` has no `enabled_by`. Its `disable` is a
different fact (features never asked of a server, for every document),
and a person's own server has no setting of its own to name: its
on/off would be a new DevHub setting per server, which is
`[editor.language_servers.<name>]` itself (remove the table). A gate is
one extension's own declared fact.

### The settings tree

A language server's settings, and an extension's, are one tree: the
person's file and a Workspace's two files, layered over a server's own
defaults (`model/workspaceSettings.ts`,
`main/extensionHosts/workspaceSettings.ts`). It is the one place a
server's settings are written.

- **The layers**, lowest first, merged key by key for objects, any
  other value (a list too) replaced whole by the higher layer's:
  1. a part's own defaults for its server (`servers[].settings` of its
     manifest, `HostedServer.settings`): the extension's, below
     everything the person writes;
  2. `editor-settings.toml` in DevHub's settings directory, beside
     `settings.toml` (`USER_SETTINGS`; `~/.config/devhub/`,
     the profile's directory for another profile, which is seeded with it
     as with `settings.toml`): the person's, for every Workspace;
  3. the Workspace's `.vscode/settings.json`;
  4. the Workspace's `.devhub/editor-settings.toml`, named as the
     person's file is, since it is the same kind of file. A `.devhub/settings.toml`
     there is not read and is said (`RETIRED_LAYER_FILES`), and
     `settings check --file` refuses it naming this one.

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
  (`[deno.suggest.imports.hosts] "https://deno.land" = true`).
  `settingWritten` writes a key's dots as tables. What a file gives that names no setting is
  said, never taken quietly (`settingsTree`, `workspaceSettings`): in the
  two TOML files a value `settings.toml` declares (`editor.tab_width`,
  `appearance.mode`, `version`; `TreeRules.own`), which DevHub reads there
  and nowhere else, is left out, unless an extension of its table's name
  declares settings, and any other value in such a table (`editor.tabSize`)
  is given to the servers, and only logged and listed by `settings check`; a key with an empty part
  (`"a..b"`, `""`) or a part `__proto__` is left out, a setting VS Code's
  file gives twice (`"a.b"` and `"a": { "b" }`) takes the later one, and
  a language override is left out (in
  `.vscode/settings.json` as what DevHub does not read; in the two TOML
  files as a key it does not take). A key of any other name is not judged:
  which sections a server or a part asks for is its own to say.
- **Out of `settings.toml`.** `[editor.language_servers.<name>] settings`
  is refused on load (`retired_key`, the sentence naming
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
  `HostedServer.settings` and `initOptions` are `{}`.
- **Watched.** `editor-settings.toml` is read on this Mac and watched as
  `settings.toml` is: its folder (and a link's target's) through
  `watchSettingsFile` (`runningSettings.ts`). It is held as `settings.toml`
  is (`main/shell/heldFile.ts`, `docs/decisions/settings-reload.md`): the
  store reads the text DevHub runs on, and an edit made outside DevHub
  that changes a key waits for the person's 「再読み込み」, asked with the
  diff by key. Accepted (or made by DevHub's own `--persist`), it calls
  `WorkspaceSettings.checkUser`: every Workspace already read is read again, and
  each whose tree changed is told as a write is (`host/workspaceSettings`
  → `workspace/didChangeConfiguration`, `broker/workspaceSettings`). DevHub
  writes it only for `--persist` (`WorkspaceSettings.setPerson`);
  `workspace.settings.set` writes `.devhub/editor-settings.toml` alone,
  in place, and refuses `null`.
- **What could not be taken** (any of the three files: one DevHub could
  not open or parse, a key that names no setting, a program it may not
  name) is said in main's log, in the log of each of the
  Workspace's hosts as it starts (`the settings: …`), where the Editor
  shows it, and to the person as a standing condition, one per scope (the
  person's file, or one Workspace: `settings-tree:<id>`, through main's
  keyed `report`), up while it holds and resolved when it is
  mended or the Workspace closes, with what is wrong in the file itself
  drawn in it; a broken `editor-settings.toml` is said
  when its watch fires, whether or not a Workspace reads it. A file that
  does not read, or a Workspace whose folder is not found on its machine,
  stands at what each file last gave that did, as `settings.toml` does,
  and is empty only if it never read; a file that is removed is gone.
  A Workspace's own file that is not read for want of trust is not wrong,
  and is said apart (below). A host
  whose tree could not be read at all keeps the tree it last had, and
  that is said (`failed`). A language override in `.vscode/settings.json`
  is only logged: it is VS Code's file, where it is not wrong. The same
  notice says each server of `[editor.language_servers]` that does not run:
  its program not found, or ended until the restart limit (its host tells
  main, `host/serverFailures`), and why, in a few words drawn in the notice
  (`reason`: 「プログラム gopls が PATH にありません」), with the paths
  behind 「詳細をコピー」 (`message`); it goes when the server runs. A **package
  that could not be installed** is one alert for every Workspace that wants
  it (`language-server-packages`, `main/shell/failedPackages.ts`): it names
  the servers and the cause, 「再試行」 installs again without DevHub being
  reopened, and it goes when they have it. A package is installed on a place
  once at a time for every Workspace. One that failed stands, and is tried
  again, once for all, when somebody wants it anew: a Workspace is opened, a
  file of its language is opened a minute or more after it failed
  (`host/serversWanted`, `LanguageServerPackages.lookAgain`), 「再試行」 is
  pressed or the settings change; never by a timer. When it is had, or fails
  for another reason, every host is told its servers again. An extension's own server that does not run is in the
  status bar alone. Every read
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
- **Every language server** (the settings', a part's, a package's) is
  answered from it. `workspace/configuration` answers each `section` from
  the tree, and the whole tree is sent as `workspace/didChangeConfiguration` after
  `initialized` (when it is not empty) and again when DevHub changes the
  settings (`host/workspaceSettings` → `LspClient.setWorkspaceSettings` →
  `LanguageServer.settingsChanged`). `initializationOptions` is the
  section the server names, `init_options_section` in
  `[editor.language_servers.<name>]` or `initOptionsSection` in a part's
  `servers` entry (`""` the whole tree), over a part's own
  `initializationOptions`, the section's lowest layer. DevHub keeps no table of which server reads settings where: there
  are no built-in server definitions, so the person (or the extension)
  says it.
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
- **In a folder that is not trusted, no language server starts**, and
  its settings files are not read. A folder is trusted by the person's grant
  for its repository, the folder or a parent, as Settings ▸ Trust lists them
  (`FolderTrust.trustOf`, `main/trust/folderTrust.ts`); whether it is not
  told counts as not trusted. The rule is whole: no server is named as a safe
  one and no key as a harmless one, since what a server runs of the
  folder, and what it does with a key, are that server's to say and change
  with its releases ([decision](decisions/settings.md), 17 and 18). It is
  the machine's folder that is asked about, so it is the same on an SSH host
  and in a container. The file itself opens, is highlighted and is edited
  as in any other folder. One place decides it, where the files are read
  (`WorkspaceSettings`), for
  - **its own files** (`.vscode/settings.json`,
    `.devhub/editor-settings.toml`): a file that is there is left unopened,
    and `set` refuses to write it. What was read while the trust could be
    told stands until trust changes;
  - **its servers** (`WorkspaceSettings.whyUntrusted`): each server of a
    `machine` or `toolchain` host is sent with why it waits
    (`HostedServer.untrusted`), and is asked about once more just
    before a host spawns it (`host/program`), so that a trust taken back
    since is a refusal all the same. A server is started for the root
    nearest its document, which is another folder than the Workspace's when a
    file of another repository is open: that folder's trust is asked too, by
    the same check and the rule of a program ("A program in a folder"), so
    one in no repository outside the Workspace's (a library's sources) is the
    machine's own, and taken. Not trusted, the server waits as one of the
    Workspace's own folder does: 未信頼 on that document, its press asking
    about that folder (`LspStanding.folder`, which main takes only as the name
    of one it has on record as waited for), a row of its own in Settings ▸
    Trust, and its start by itself once trusted (`host/recheck`). A library a
    server led to needs none of this: it stays with that server ("Roots").
    A `ui` part's servers are DevHub's own
    place's, hold nothing of the folder, and run;
  - **an extension's part that can run the folder's code**
    ([extensions.md](extensions.md), "Activation and processes").

  **What the person is told is one fact** (`WorkspaceSettings.untrusted`):
  which files are not read, which servers and extensions a document of the
  folder wanted (`host/serversWanted`, `ext/deliver`), and why. None of it
  is a problem of a server or of a setting. 未信頼 in the Editor's status
  bar says it, and puts the question on the trust sheet (`FolderTrust.askFolder`), where alone it is answered; Settings ▸
  Trust lists the Workspace first, with the button that trusts its
  repository or folder. A folder whose own settings are
  not read has a standing note too, since nothing else would show that they
  are left out (`folder-untrusted:<folder>`,
  `main/shell/untrustedFolders.ts`: once, while an Editor of the folder is
  in view, with 「今はしない」 and the same question; one more server that
  waits changes its words and tells nobody again); servers alone that wait
  get none. A key that asks a server (`K`, `gd`), `:lsp` and
  `:diagnostics` answer with the same; what comes by itself while typing is
  silent. `settings check --workspace` says it to whoever runs it, an Agent
  included, which has no way to give it. Once the folder is trusted the
  servers start for the documents that are open, with nothing to reopen.

- **A program in a folder.** No program in a folder or repository the
  person has not trusted runs, by whatever layer or path it is named. It is
  decided in one place, `FolderTrust.programsCovered`
  (`main/trust/folderTrust.ts`), and relied on at one point: **just before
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
  or Unicode form counts), or a path that passes a link standing there,
  wherever it ends, is refused while the folder is not trusted. For
  the rest, git says which repository's work tree it is in, tracked or
  not: one not trusted (its own grant, its top's, or a parent's) is
  refused. That is the rest of a monorepo whose subfolder is the
  Workspace, another clone, or a clone inside a trusted folder; the
  Workspace's own repository, trusted, is taken. A directory in no
  repository outside the folder is the machine's own, and taken. In a
  container, each directory is taken to the machine through its binds and
  judged there; one under no mount is the container's own, and taken; one
  under a mount that is not a bind (a volume) cannot be told. A parent
  folder's trust takes one only where it really is on the machine, since a
  mount's source may be a link. While its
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

  In a folder that is not trusted nothing starts, so this decides for a
  trusted one: a program that sits in another folder needs that folder's
  trust too. Only these keys and commands are judged. Another setting that holds a path is not: a
  repository's own is taken only when its folder is trusted, and a relative
  one in the person's own file is resolved by its server, not by DevHub.

- **When trust goes, or comes** (`trustChain.ts`). Changes are followed in turn,
  each after the last: first each host's servers are built again and sent
  (`host/servers`: all of a folder that is trusted now start for the
  documents that are open, those of one that is not any more stop, and one
  whose command or default is now refused, or allowed, is started again on
  what it is now), the broker asks again for each extension's part that runs
  by its folder's trust and starts those that waited
  (`broker/trustChanged`), and each host asks again
  about every server it has spawned (`host/recheck`), stopping one now
  refused; a host that fails at it is said for its Workspace, and the
  others are still told. Then, whatever the hosts did, every Workspace's
  settings are read again. Its files taken before and no longer, or not
  read before and now taken, or a program value no longer taken, start that
  Workspace's servers again on the new tree (`host/workspaceSettings` with
  `restart`: some of what a server is told it takes only as it starts), each
  host first sent its servers built again under the trust now. A read
  during which trust changed is read again; one whose trust changed each
  of 3 times is read as untrusted, with no program named by any layer,
  and said, until the read after the last change.
- **Extensions read and write them** (`Workspace.settings`):
  `get(section?)` and `onDidChange(fn)` need `settings.read`, `set(key,
value)` needs `settings.write`; a part reaches its own Workspace's, and
  another's only with `workspaces`, as every Workspace member does. `set`
  writes **only** `.devhub/editor-settings.toml`, edited in place with
  `tomlDocument.ts` (comments and the person's layout kept; the dots of
  a setting's name are its tables, as TOML says, so `ruff.path` is
  written as `path` in `[ruff]`, or with its dots beside others of `ruff`
  that are written so);
  `undefined` removes a key (left out on the wire), and `null` is refused
  (TOML has none). It writes over exactly what it read: a file longer than
  1 MiB, with bytes that are no UTF-8, or changed meanwhile is left as it is
  and the refusal says so.
  `.vscode/settings.json` is never written. Main answers both
  (`ExtensionServices`, `workspace.settings.get`/`set`), the broker
  forwarding with the caller's Workspace.
- **When a change is seen.** A write through the API is read back at once
  and told to each of the Workspace's hosts (their servers: a machine host
  runs the `machine` parts') and to the broker (`broker/workspaceSettings` → `workspace.settings.didChange`).
  A Workspace's file the Editor saves, or sees changed while it has it open,
  is read again at once (`WorkspaceSettings.fileChanged`): what is wrong in
  it is said then, and a change is told to the hosts. An edit made elsewhere
  while no Editor has the file open is seen at the next read: the hosts'
  next start, or an extension's next `get`, which tells the listeners when
  what it read differs. A Workspace's files have no watch of their own: a
  remote place has none (`runtime.ts`).
- **A part controls its server's launch** (`languages.resolveLaunch(server,
fn)`, `languages`, the part's own declared servers only, as "A part talks
  to its own servers" says): before **each** start of a part's server, the host asks the
  broker (`lsp/part/launch`), which first starts the declaring part (its
  `activate` run, as any call starts it), so a hook
  `activate` registers is held even for the first start, the one a
  document of its language causes while that same document activates the
  part; then it gives each hook in turn the launch
  (`@devhub/api`'s `ServerLaunch`) as the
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
- **The wire.** `HostConfiguration.workspaceSettings` (for the UI host,
  whose servers serve every Workspace, the person's layer alone); `host/workspaceSettings`;
  `HostedServer.initOptionsSection`; `lsp/part/launch`;
  `broker/workspaceSettings`; `API_MEMBERS`
  `workspace.settings.get`/`set` (call), `onDidChange` (subscribe),
  `languages.resolveLaunch` (register); `BROKER_MESSAGES`
  `workspace.settings.didChange`, `languages.launch`; capabilities
  `settings.read`, `settings.write`. `model/workspaceSettings.ts` is pure
  and shared with the hosts (`purity.test.ts` allows it).

### What the client does

- **One server per (name, root).** It starts at the first `didOpen` of one
  of its languages under that root. Closing its documents does not stop
  it; its Workspace going inactive does (below).
- **Sync.** Incremental `didChange` comes from `TextBuffer`'s
  `ContentChange`, with `didSave` and `didClose`, in the `utf-16`
  encoding.
  - URIs are the toolchain's paths: the host maps each machine path
    through the `PathMap` and maps every path in an answer back.
  - A path in an answer outside every mount is a container file.
  - A `list` or `page` buffer is never sent, and neither is a buffer in
    Monaco's large-file mode (its status says so).
- **Server → client.**
  - `window/showMessage` is a message in the Editor, an error DevHub's
    notice; `logMessage` is in the server's trace ("The LSP trace").
  - `window/showMessageRequest` is a quick pick question.
  - `$/progress` is a status item.
  - `workspace/configuration` answers from `settings`.
  - `workspace/applyEdit` goes to the edit applier.
  - `window/showDocument` is an Editor open, or the browser for a URL.
  - `client/registerCapability` covers dynamic features and file
    watching: `fs.watch` where the host runs. In a container that is the
    bind mount's view, so a machine change is seen through it. A watch that
    ends begins again by the rule of every folder DevHub follows
    (`main/runtime/followedFolder.ts`, one part for main and the host).
    Folders that cannot be watched are compared about once a minute, their
    changes told then, and said in `:lsp info` and the status item for as
    long as that is so.
- **The LSP trace.** Each server's conversation with DevHub, its stderr
  and its process are kept in memory and drawn as a chat by `:lsp trace`
  ("The LSP trace", below). Nothing of it is written to disk.
- **Status and commands.** The status bar has an item for each server,
  showing its state. `:lsp add` opens Settings at the server to add
  ("Adding a server"). `:lsp info`, `:lsp restart [name]` and
  `:lsp stop [name]` follow Neovim 0.12's `:lsp`.

- **Where it runs.** `src/extensionHost/lsp/` (`client.ts` the page's side
  and the servers by (name, root), `roots.ts` that root, `partServers.ts`
  the parts' hold on their servers, `server.ts` one server, with what it
  provides (`provided.ts`), the files it asked to be told of
  (`watchedFiles.ts`), its messages through its parts' hooks
  (`partHooks.ts`) and where its program is found (`program.ts`), `connection.ts`
  LSP's framing and JSON-RPC, Microsoft's `vscode-jsonrpc` ("Microsoft's
  wire, DevHub's client"), `features.ts` what each feature is
  in the protocol, `convert.ts` positions, paths, requests and answers,
  `docText.ts` the host's copy of each document, `writeGate.ts`). Every
  host runs the client; a host is given the servers of its roles.
- **Configuration: `host/configuration`.** The host asks main on its
  control port once, at its start (`HostConfiguration`: `folder`, the
  Workspace's on its machine, `null` for the UI host; `servers`,
  `HostedServer[]`; `mounts`, the toolchain's `docker inspect`
  mounts or `null` for the machine). Main answers from
  `ExtensionHostsPorts.languageServers(workspace, roles, place)` (async;
  `main/extensionHosts/servers.ts`: the settings' table, to a host with
  the `toolchain` role), `WorkspacePlaces.info.folder` and the
  place's `paths.mounts`. Each server carries its `source` (`settings`, or
  `part` with its extension). **A part's declared servers** (the
  manifest's `servers`) are joined after the settings' by
  `partServersWire` (`servers.ts`, through `HostsExtensions.config` and
  `deliver`): each runnable extension's `machine`/`toolchain` part of the
  host's roles, approved for that role (declaring a server is
  in what Settings ▸ Extensions shows before Allow; `languages` is the part's API to its own
  servers, not their running), named by its `id`, `${extension}` the
  extension delivered on the place and `${root}` the folder as the place
  sees it; no root markers, settings or init options. A name already
  taken (settings first) is not run, and said in main's log and the
  host's; so is a part whose extension could not be delivered. The host
  waits up to 10 minutes for the answer (a delivery over ssh). The UI host
  gets the `ui` parts'. Every page message waits for the answer, in order, so
  `lsp/servers` lists each configured server `idle` before any starts.
- **Roots.** The nearest ancestor of the file (as the server names it)
  holding a `root_markers` entry, looked for in the host's own file
  system; else the Workspace's folder mapped into the toolchain; else the
  file's directory. A file outside the Workspace's folder that a server
  named (by a jump to a definition, a list of references) is given to that
  server, as stock Neovim gives a library's file to the client that led to
  it, and none is started for it, whatever markers or repository the library
  has; one that nothing led to (opened by its path, or restored) goes by
  its own markers. A glob marker, and `root_required` (no marker: no
  server), are under "Languages, roots and feature switches". A server stops
  (`shutdown`, waited for `SHUTDOWN_MS`, `exit`, a kill `EXIT_MS` later) when
  its Workspace has been inactive (not the one on screen) for `INACTIVE_STOP_MS`
  (`main/extensionHosts/hosts.ts`), with documents open or none, and starts
  again with its documents when the Workspace is active again.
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
- **Sync.** `doc/*` as the page sends them. A document opened while its server
  starts is sent at `initialized` with its text and version as they are
  then (changes meanwhile are in it). `didChange` is incremental, the
  page's ranges less one; a server whose `textDocumentSync` is full is
  sent the whole text, one that syncs none nothing. `didSave` carries the
  text when the server's `save.includeText` asks.
- **Paths.** `PathMap` both ways (`pathMapFromMounts` of the mounts): a
  machine file in through the binds, a `toolchain` file as it is; a
  machine file no mount holds is never sent, and said as how its servers
  stand for it (`none`, `lsp/standing`) as long as it is open, and in the
  host's log. In an answer a path maps out, or is
  `{ on: "toolchain" }`. Diagnostics are matched to documents by the
  decoded path, not the URI's spelling.
- **Requests.** `lsp/request` → the feature's entry of `EXCHANGES`
  (`convert.ts`: its parameters and its answer; its method is `features.ts`') → the
  feature's `FeatureAnswer`: `Location | Location[] |
LocationLink[]`; hover's `MarkupContent`, `MarkedString` or a list (plain
  text escaped as Markdown, a list joined by `---`); completion's list or
  array (the text edit's text and range, kinds by LSP's name in lower
  case); `DocumentSymbol` or `SymbolInformation`; a `Command` or a
  `CodeAction` (a code action's context is the server's own diagnostics
  overlapping the range); `WorkspaceEdit`'s `documentChanges` or
  `changes`, its version the page's, and its file operations (`create`,
  `rename`, `delete` with their options). `prepareRename`'s placeholder, when the server gives a
  bare range or `defaultBehavior`, is read from the host's copy of the
  text. **Formatting's options** are the request's `tabSize` and
  `insertSpaces`, the buffer's.
- **Cancellation.** `lsp/cancel` sends `$/cancelRequest` for the token's
  request; the server's `RequestCancelled` (`-32800`) is the answer. A
  server's errors keep their codes on the page's port.
- **Server → client.** `window/logMessage` and stderr to the server's
  trace; `window/showMessage` → `lsp/message` (a message on the page; an
  error is DevHub's notice, `EditorPagePorts.failed`); `$/progress` → `lsp/progress` (the status
  item: `rust-analyzer: Indexing 40%`, until it ends);
  `window/showMessageRequest` → `lsp/ask` (DevHub's quick pick, the
  actions as rows); `window/showDocument` → `lsp/showDocument` (a file
  opens in the current window at the selection, a container file as one;
  a web page, `http:` or `https:`, through DevHub's one
  link opener: `EditorBridge.openEditorLink` →
  main, the Workspace's own browser for a web
  page, the system's for another scheme, a `devhub:` link refused; the
  answer is `success: false` with the failure said when it fails);
  `workspace/applyEdit` → `lsp/applyEdit`, converted as an answer's edit,
  carried out by the page's edit applier;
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
  `MethodNotFound`, said in the server's trace.
- **Restarts and logs.** A server that dies is started again under the
  hosts' `RestartBudget` (`EXTENSION_RESTARTS`, `model/restartBudget.ts`), its documents opened again as
  they are now; past it, `failed` with the last lines of its stderr. Its
  diagnostics are cleared at its death. Its starts, exits and restarts are
  lines of its trace. One that stays up and has not answered `initialize`
  for `INITIALIZE_LATE_MS` is not ended, since a big project's
  may need longer: it stays `starting`, `late`, with the words that offer
  `:lsp restart`, and a line of its trace; what it answers later is taken.
- **Back-pressure.** A link host's `process.stdout.write`
  answering false closes the `WriteGate` until `drain`; each server's
  stdout reader pauses after a chunk while it is closed, so a server's
  volume waits in its pipe. The UI host's ports (a utility process's
  `MessagePort`s) give no such signal and are not gated.
- **The host's end.** On stdin's EOF, and on any exit, the host kills its
  servers.
- **`:lsp`** (`core/ex/commands/lsp.ts`, the core's `ExContext.lsp:
LspHost`, given as `createEngine({ lsp })`; the page's in
  `page/languageServers.ts` over `PageHosts.view`/`act`):
  `:lsp [info]` is how every server stands for the current buffer
  ("How a server stands for a document" below), in its output buffer
  (`editor.md` "Command output"), kept up to date while it is open;
  `:lsp restart [name]`, `:lsp stop [name]` (every server without a
  name; the status bar shows it, and with none running it says
  `再起動する言語サーバーが動いていません`),
  `:lsp trace [name]` the LSP trace ("The LSP trace"). Each
  waits as `:terminal` does; an unknown name is `ここに … という言語サーバーはありません`. The rows: `host/configuration`, `lsp/info`,
  `lsp/restart`, `lsp/stop`, `lsp/trace/*`, `lsp/ask`, `lsp/showDocument`,
  `lsp/applyEdit` (requests), `lsp/message`, `lsp/progress`
  (notifications).
- **How a server stands for a document** (`lsp/standing`, `LspStanding`).
  What decides whether a server serves a document — the host's
  `LspClient` (`#serve`, `#placement`, `#standing`), the page's
  `HostDocuments.sync` (which buffers are sent at all) and main (which servers a
  host is given) — also says so, and `:lsp info` and the status item show
  what it said; nothing works it out again. For each open document the
  host tells its page, whenever it changes, every server of the document's
  language with its state and why it is not serving it:
  - `running` / `starting` / `stopping`, with the root, pid, documents and
    restarts of its instance for the document's root (`disable: …` beside a
    running one that has features switched off); a `starting` one that is
    `late` says so and what to do;
  - `failed`: its program not found on `PATH` (the directories searched),
    its program in another folder that is not trusted (main's
    `host/program` refusal, `ProgramRefused`), past the
    restart rule (its last stderr), or made `unavailable` by main (a package
    that could not be installed, an extension not delivered, `${root}` not
    mounted, `${node}` not there);
  - `untrusted`: the folder it would start for is not trusted, with why and
    where to trust it (`folder`, when it is not the Workspace's own).
    Only a server that would serve the document says so, and its program is
    not looked for; the page's item is 未信頼, as quiet as `off`;
  - `installing`: main is installing its package (what, where, since when);
    main sends `host/servers` again when the install ends, with its outcome
    (`languageServersWire`);
  - `stopped`: by `:lsp stop` (`:lsp restart` starts it again for the
    documents it had), or its Workspace inactive (`host/suspend`);
  - `off`: its `enabledBy` setting is false for the buffer (the page says
    where it is set so), or its extension withholds it (`serving: false`,
    its words);
  - `none`: no root (`root_required`: which markers, from which folder),
    the file in no mount of the container, the same path open in another
    Workspace (a UI host's server), or (the page's) the buffer not a file,
    not read yet, or in the large-file mode; or not for its language.

  Beside the servers, `LspServers.problems` (`HostConfiguration.problems`,
  `host/servers`) says what keeps servers away while it holds: the
  settings file refused (the servers are those DevHub runs on instead),
  an extension's server whose name is taken. The page adds the hosts lost
  or down (`LspInfoView.problems`), and says apart from them what comes by
  itself (`LspInfoView.waits`): a host starting, one that has not said
  its servers yet. The status bar has an item for every server configured
  for the buffer's language (one `言語サーバー N` item for more than two):
  its name and its state's icon — serving, at work (starting, installing,
  `$/progress`), off (`untrusted` too), a warning (`none`, `late`, a part's warning), an error
  (`failed`, a part's error); the language item warns while something
  keeps servers away, and never for what only has to be waited for: a
  warning is something the person can act on. The words are the tooltip's and `:lsp info`'s, which
  a press on the item opens (`docs/design-language.md`, "Status bar").

- **Settings reach every host at once.** A change of
  `[editor.language_servers]` (or of the extensions) is sent to every
  running host (`ExtensionHosts.reconfigure`, `host/servers`): a server
  whose definition changed is restarted, a new one given the open
  documents; a refused settings file is said with them.
- **Imports from `main/`.** The host imports one pure `main/` module,
  `main/runtime/pathMap.ts` (one fact in one place); `purity.test.ts`
  allows exactly it and checks that it imports nothing but `node:`. The
  restart rule is `model/restartBudget.ts`, main's too.
- **Checked against a real server.** pyright 1.1.414 (`pyright-langserver
--stdio`, offline): diagnostics, hover and a definition mapped back to
  the machine path; `client.test.ts` runs it where the program is on
  `PATH`, and the fake server everywhere.

A `ui` part's servers, in the UI host on this Mac:

- **Which.** Main's `uiServersWire` (`main/extensionHosts/servers.ts`):
  each runnable extension's `parts.ui.servers`, approved for
  `ui` (Allow's list shows each as `host.exec` with its command), `source`
  `part`, no root markers, settings or init options. `${extension}` is the
  extension's directory here, `${node}` this Mac's Node
  (`ExtensionHostsPorts.uiNode()`, `localRuntime().nodeProgram()`: the
  app's Electron, `{ ELECTRON_RUN_AS_NODE: "1" }`); a command using
  `${root}` is `unavailable` with why (the host shows it `failed` for each
  document of its languages), and a name already taken is one of the
  host's `problems`. `partServersWire` resolves `${node}` too, with the
  place's `nodeProgram()`; a Node unavailable there makes the server
  `unavailable`. `HostedServer.env` carries the program's environment,
  set on top of the host's for that server only (the host
  deletes `ELECTRON_RUN_AS_NODE` from its own). The UI host's
  `host/configuration` is `{ folder: null, servers, mounts: null }`.
- **Live.** Main sends
  `host/servers` (main → every running host) after `reconfigure()` (an
  install, an Allow, a change of the extensions or the settings). `LspClient.reconfigure(servers)`: a server no longer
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
  next start. They do not follow a Workspace's activity: they
  are DevHub's, as a page's `ui` part is, and run on through
  `broker/suspend`. A server's `window/showMessage` and progress go to the
  pages holding its documents (every page when it holds none).
- **One path, one document.** Two Workspaces may hold the same path (two
  machines, or the same folder twice). A server is sent one `didOpen` per
  URI: the second page's document is not given to it, which is how the
  server stands for it there (`none`, `lsp/standing`), and the server's
  trace says so.
- **A part's messages to them**. The broker is in the UI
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
- **The page** does nothing of its own for them: `PageHosts` sends each
  buffer to every host with a server taking its language, the UI host's
  included, and merges the UI host's answers last.

The jumps over `LanguageFeatures`:

- `gD` is a text search, with a server or without, as in
  Neovim, whose LSP definition is `CTRL-]` (`tagfunc`). The declaration
  is the `declarationJump` action, on no key (Neovim maps
  `vim.lsp.buf.declaration()` to none). A server's error is the jump's
  error (`<server>: <words>`); the text is never searched instead. No
  answer is `<server>: 定義が見つかりません`; several, the first.
- `definitionJump` and `definitionSplit` go to the first definition;
  `typeDefinition` and `implementation`
  with several answers open a read-only result list below the window
  (`core/locations.ts` `showLocationList`). Its lines are every result
  list's, `path:line:column:text` (`core/listLine.ts`), a container file's
  path as `container:/…`, and `<CR>` on one opens the place, in the file on
  that side; the column is the Editor's (UTF-16). Text is on the lines
  of the current buffer only: the other files' lines have none.
- `ChangeContext.jumpTo(JumpLocation)` is a deferred motion's jump, for
  an action's answer; `core/locations.ts` writes every list of locations.
- A container file (`on: "toolchain"`) opens as its own marked buffer,
  as for a deferred motion.

References and symbols:

- `references` (`actions/references.ts`) asks `references` with
  `includeDeclaration: true` and always opens the result list below the
  window, even for one answer (`参照: N 箇所`); no answer is
  `<server>: 参照が見つかりません`. `showLocationList` (`core/locations.ts`)
  is the list the jumps share.
- `documentSymbols` asks `documentSymbol` and hands the answer to `Pickers.showSymbols`
  (`page/picker/pickers.ts`), a port of the engine's. The picker has a source `symbols` and an item `symbol`
  (`page/picker/symbols.ts` `symbolItems`): the tree in document order, a
  nested symbol with its containers' names (`S.f`) and LSP's kind beside it
  (dim), fuzzy-ranked by name, the preview on the buffer at the symbol.
  `<CR>` `<C-v>` `<C-x>` open the file at the symbol's name (the jump list
  told). The buffer needs a file. Flat `SymbolInformation` answers are
  already tree-shaped by the host (`convert.ts` `documentSymbolsOf`).
- Keys typed while it waits are held and given to the window after the
  answer, not to the picker's query.

Rename, and the two seams code actions share:

- `rename` (`actions/rename.ts`): with `prepareRename` provided, it asks it
  (short deadline; `null` is `<server>: ここでは名前を変更できません`) and starts
  from its placeholder; without it, from the word under the cursor (letters,
  digits, `_`; none is
  `カーソル位置に名前を変更する単語がありません`). The name is
  typed in DevHub's quick pick (`ports.ask` with `input`, title
  `名前の変更`,
  default the name); a cancel, an empty or an unchanged name does nothing.
  Then `rename` at the original position (long deadline) and
  `ctx.edits.apply(edit, ctx)`; the three waits are one command and one undo
  step.
- **A wait for a person.** `awaitResult(..., { deadlineMs: "person" })`
  (`Engine.suspendForResult`): no deadline timer and no busy status; keys
  typed meanwhile are held as for any wait. Never a large `deadlineMs`
  (timers over 2^31-1 ms fire at once).
- **A wait that ignores the text.** `awaitResult(..., { ignoreChanges:
true })` skips the check that the buffer has not changed meanwhile (for
  `executeCommand`).
- **`Prompts`** (`core/languageFeatures.ts`; `CommandContext.prompts`,
  `LanguagePorts.prompts`, `noPrompts`, `FakePrompts`): `choose({ title,
question, rows })` and `input({ title, question, default })` as
  `PendingAnswer`s that answer `undefined` on a cancel; the controller's are
  `ports.ask` (DevHub's quick pick). They start when waited on and cannot be
  taken back (`cancel` is a no-op: a late answer is ignored).

`codeAction` (`actions/codeAction.ts`):

- Normal mode asks at the cursor (an empty range); visual mode at the
  selection (the character under its end included, `V` whole lines) and
  returns to normal mode. The answer goes to the quick pick (`Prompts.choose`,
  title 「コードアクション」): the preferred ones first, LSP's kind as the row's
  detail, a disabled one with its reason as `unavailable` (not choosable). No
  action is said (「コードアクションはありません」).
- A chosen action's edit goes to `ctx.edits.apply` in the command's undo
  step; its command runs afterwards (an edit and a command: the edit
  first). The command is the request `executeCommand` (`Requests`;
  `workspace/executeCommand`; provided by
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

Formatting (`core/formatting.ts`):

- `rangeFormatting` and `formatting` take `tabSize` and `insertSpaces` in
  `at`: the buffer's effective `'shiftwidth'` and `'expandtab'`, as
  Neovim's `make_formatting_params` does (`formatOptions`). The host sends
  them as given: a request without them is an `AnswerError`.
- `=` (`operators/shift.ts`) and `gq` (`operators/format.ts`) with a
  `rangeFormatting` provider ask it once per run of whole lines (the lines
  of the targets, overlapping and adjacent runs one; N cursors are one
  request per run), wait for every answer (`allPending`, long deadline) and
  make all the edits through `ctx.edit` in the command's undo step and `.`.
  Edits that overlap fail the command with `フォーマッタの編集が重なっています`, nothing changed. Cursors: `=` on the first line of each target
  at its indent, `gq` on the first non-blank of the last line, both mapped
  through the edits. Without a provider `=` keeps the previous line's
  indent and `gq` is Vim's formatter.
- **`gw`** is never the server's: `:help gw` says
  "'formatprg' and 'formatexpr' are not used" (Vim 9.1's `change.txt`,
  checked).
- `:lsp format` formats the whole buffer with `formatting` (edits as one
  undo step; no argument; no provider is `noLanguageServer`'s error). It takes no range.

Diagnostics:

- **The list.** A buffer's diagnostics are its servers' (`PageHosts`) joined
  with an extension's (`ExtensionDiagnostics.set(source, file, items)` in
  `page/diagnostics.ts`, what the API's `editor.diagnostics(source).set`
  calls), each
  extension item named by its source, sorted by `sortDiagnostics`
  (`model/languageRequests.ts`: start, then the worst). `LanguageFeatures.provides("diagnostics")`
  is a server's, or any diagnostic present.
- **On screen, as `editor.diagnostics.*` say.** Three settings
  (`options/diagnosticopt.ts`, `[editor.diagnostics]` or `:set`, global or
  a buffer's) are `vim.diagnostic.config`'s drawing switches, with
  Neovim's defaults: `underline` (`true`), `signs` (`true`) and
  `virtual_text` (`off`; `all`, or `current_line`: Neovim's
  `virtual_text = { current_line = true }`). Nothing more than Neovim
  draws is drawn unless asked.
  - _Underline_: Monaco markers. `page/markers.ts` `MarkerSync` sets them
    on every loaded model after each state change (`controller.changed`),
    owner `devhub-diagnostics`, only when what is drawn changed; without
    `underline` it sets none. The roles are `editorError`,
    `editorWarning`, `editorInfo.foreground` (blue) and
    `editorHint.foreground` (the comment colour) in
    `editorRoles`/`monacoTheme`: wavy for an error and a warning, Monaco's
    three dots under the start for a hint, as VS Code draws them. A
    diagnostic tagged `Unnecessary` fades its range and one tagged
    `Deprecated` strikes it through (LSP `tagSupport`, Monaco's marker
    tags).
  - _Signs_: a line's worst severity as its icon (`.mac-severity`, a
    codicon in the severity's colour, `docs/design-language.md`), in
    Monaco's glyph margin. The margin is there only while the window has
    a sign (Neovim's `signcolumn=auto`).
  - _Virtual text_: after the line's end, well clear of the code, the
    worst severity's icon and the first line of the worst one's message
    in its colour on a faint ground of it, then `+N` for the others on
    the line (Neovim writes the last one's; the worst is the one to
    read). With `current_line`, only on the primary cursor's line.
  - Signs and virtual text are per window (`WindowDiagnostics`, one
    decorations collection per Monaco editor), drawn after each
    command. They follow the text in insert mode too (Neovim waits for
    the insert to end: `update_in_insert = false`).
- **The Workspace's list: `:diagnostics`** (`ex/commands/diagnostics.ts`)
  shows every file's diagnostics, open or not, in the result list buffer
  `references` uses (`showLocationList`), each row `<severity>: <message>
(<source(code)>)`. The page asks every host (`lsp/allDiagnostics`: each
  server's last published diagnostics, by file) and joins them with the
  extensions' (`languageServers.ts` `joinFileDiagnostics`). None is `ワークスペースに診断はありません`.
  It is Neovim's `vim.diagnostic.setqflist()` (which Neovim gives no key
  or command, only the right-click menu's "Show All Diagnostics"); here the
  action `diagnosticsList` runs it, and the right-click menu has it and
  `diagnosticFloat`, as Neovim's PopUp menu has both.
- **Status bar.** The error icon and the count of errors, the warning icon
  and the count of warnings (nothing without an error or a warning), after
  the name; its tooltip adds information and hints, and a press runs
  `:diagnostics`.
- **`]d [d`** (count, wrapping) and **`]D [D`** (first and last, count
  ignored) are exclusive jump motions per cursor over the distinct start
  positions (one past a line's last character is on it); landed, what the
  primary's says is open there, in `gd`'s float (`MotionSpec.landed`), as
  Neovim's `vim.diagnostic.jump` with `float`; no server is `noLanguageServer`'s
  error, none published 「移動できる診断はこれ以上ありません」.
- **`gd`** opens the float below the cursor with the diagnostics of the
  cursor's line (`**エラー** · rustc(E0308)`, then the message; several joined
  by a rule; a message is plain text, shown as it is), `カーソル位置に診断はありません` when none; again it focuses the
  float. Positions are as published: a text change moves nothing until the
  server publishes again.

#### The LSP trace

What a server and DevHub said to each other, drawn as a chat and copied as
text an assistant can read: one record, of which the server's log is
part.

- **One recording point.** The connection (`extensionHost/lsp/connection.ts`)
  records each JSON-RPC message as it is read from the server's stdout or
  written to its stdin (`TracedReader`, `TracedWriter` over
  `vscode-jsonrpc`'s stream reader and writer), whatever sent or answers it:
  DevHub, the library (`$/cancelRequest`, `MethodNotFound`), a part's
  `languages.sendRequest`. The same holds in every host: a Workspace's
  toolchain host (on the machine, over SSH, in a container) and the UI host
  on this Mac for a `ui` part's servers (Copilot). Each line
  (`LspTraceEntry`, `ipc/extensionHost.ts`) has its direction, the host's
  time, its kind (request, response, error, notification, malformed), the
  method, the id, a one-line summary and the payload; a response names its
  request (`answers`) and how long it took (`elapsedMs`), a
  `$/cancelRequest` the request it cancels (`cancels`), and a line about a
  document its URI (`doc`). Around them, `system` lines: what DevHub did
  (`started: …`, the exit code or signal, `restarting (n)`, the program a
  setting chose), each stderr line, and every anomaly (a message nothing
  hears and no part declares it ignores, a request DevHub does not answer,
  stdout that is not LSP, a response to no request in the record, a
  message that is not JSON-RPC).
- **An anomaly said again** word for word is one line, at its first time,
  counting the times (`repeats`) and the last (`lastAt`): the view shows
  `× N, last <time>`, a transcript `× N, last +t`. So a notification nothing
  hears is one finding per (server, method) however often it comes, and
  none is dropped; once its line has left the record the next one is a new
  line. Anomalies on a message (a response to no request) stay on their
  messages, which are content.
- **One record per server**, by (name, root), in the host's memory
  (`extensionHost/lsp/trace.ts`, `TraceRing`): the last
  `LSP_TRACE_ENTRIES` lines or `TRACE_CHARS` of payload and text, whichever is
  less, the oldest let go. A string past 4,096 characters, an array past 100
  items and anything past 20,000 values of one payload are cut, saying so in
  place (`…[120345 characters in all]`, `…[4900 more
items]`), with the payload's whole JSON length (`size`). A method named in
  the view's "省略せず残すメソッド" is kept whole (still redacted). What is
  nested deeper than 200 levels is cut either way. The
  record outlives a server's stop (`:lsp stop`), not its host.
- **The level.** Messages are recorded while some page wants them: while
  a trace view is open, or with `editor.lsp_trace` (`:set
editor.lsp_trace true`, or `lsp_trace = true` under `[editor]` in
  `settings.toml`), which records from the start, so a failure while a
  server starts is in it. The page tells each host (`lsp/trace/level`,
  first on each new end, before any document opens). Off, a message costs
  one check; what the server says to the person (`window/logMessage`,
  `window/showMessage`), its stderr and its process are kept all the
  same, as the server's log always was, each at the time it came (a
  transcript counts from its first line). So is the server's last
  `initialize` in short (`LspTraceInit`, one per start, sent with the
  record): the client, the root, the keys of `initializationOptions` (not
  their values), the server's name and version and its capabilities'
  names, redacted as the record is. The transcript's header is read from
  it, so a record from before recording began still says what the server
  is. Each record says when recording starts and stops, so a response to
  a request from before is understood.
- **Redaction, by one rule** (`redact`, `redactText`): before anything is
  kept, a value is replaced with `[redacted]` when
  its key names a secret (in lower case without separators, it ends in
  `token`, `secret`, `password`, `passwd`, `passphrase`, `authorization`,
  `credential(s)`, `cookie`, `apikey`, `privatekey`, `devicecode` or
  `usercode`; LSP's own progress tokens `token`, `workDoneToken` and
  `partialResultToken` are ids, not secrets), when it is a value of an
  environment (`env`, `environment`: the names kept), when a string has a
  credential's shape (`model/secretShapes.ts`, as in a failure's words: a
  vendor's token, `Bearer …`, a URL's `user:password@`, `…token=…`), and, in the UI host, when it is a
  secret DevHub handed an extension (the broker's `Redactions`). So the
  Copilot server's sign-in (its device code, its user code, a GitHub
  token) never reaches the record, the page or a copy. A document's text
  is summarised in its line (`main.go v1 go, 412 chars, fnv1a 9f3c21aa`)
  and shown, cut as any string, only when its message is expanded.
- **To the page.** `lsp/trace/read` answers the host's records; while the
  page wants the trace, what is added comes every 100 ms
  (`lsp/trace/entries`), over the host's existing port to the page: for
  an SSH or container Workspace the host's link, so an open view adds
  each message's kept payload (cut as above) to that link, and opening the
  view sends the records whole (up to 8 MiB a server). The page's copy
  (`page/lspTrace/store.ts`) keeps at most 20,000 lines a server; a host
  started again is a new copy, the old one kept to be read.
- **The view: `:lsp trace [name]`** (`page/lspTrace/TraceView.tsx`; the
  session's one `lspTrace` buffer, `session/lspTrace.ts`, in a split below,
  or the window showing it). DevHub's messages are on the right, the
  server's on the left, each a bubble with its method, id, time, kind, the
  response's elapsed time and its summary (`textDocument/completion` →
  `42 items, incomplete`, a position → `main.go:12:5`,
  `publishDiagnostics` → `main.go v3: 2 error, 1 warning`); errors,
  cancellations and anomalies are marked; a request still waiting counts
  its seconds, and is `no answer in …` past `TRACE_ANSWER_MS`, or
  `never answered: the server started again`. `system` lines are in the
  middle. A click picks a message and lights its partner (request ↔
  response, request ↔ its cancellation); ⌘/Ctrl-click and Shift-click pick
  more; `{ }` shows the payload as formatted JSON. Filters: the servers
  (`name` shows that server alone; it completes from the hosts' servers),
  the kinds, text (method, summary, a line) and a document's URI. It
  follows the newest line; scrolled up it stays, saying how many came
  since. Only the rows in sight are drawn, each measured once drawn.
- **Copies** (`page/lspTrace/transcript.ts`): the picked messages, the
  view, or its last N seconds as a transcript; the view as JSON Lines (one
  `LspTraceEntry` a line, with its server, root and host). The clipboard
  is the only way out: nothing is written to disk. A payload is in a copy
  when it is expanded in the view. The transcript:

  ```
  # DevHub LSP trace
  # server: gopls (gopls v0.20.0)
  # root: /home/me/project
  # host: machine+toolchain
  # client: DevHub 0.1.0; initializationOptions: (none)
  # capabilities: codeAction, completion, definition, hover, …
  # DevHub 0.1.0, Electron 44.12.2
  # → DevHub to the server, ← the server to DevHub, · DevHub, ! stderr or an anomaly (× N: said N times); …
  +0.000 · devhub: started: /usr/bin/gopls (pid 4242) in /home/me/project
  +0.004 → initialize #0 file:///home/me/project, DevHub
  +0.161 ← initialize #0 157ms gopls v0.20.0, 31 capabilities
  +1.204 → textDocument/completion #7 main.go:5:3
  +1.246 ← textDocument/completion #7 42ms 42 items, incomplete
  +1.250 ← window/logMessage warning: go.work: 2 modules replaced
      | go.work: 2 modules replaced
      | example.com/a => ../a
      | example.com/b => ../b
  +1.300 ! anomaly: the notification gopls/progressReport, which nothing here hears × 12, last +9.880
  ```

  With several servers each line names its own (`[gopls]`). What the
  server says in words (`window/logMessage`, `showMessage`,
  `showMessageRequest`, an error's message) and a system line follow
  whole, as the host kept them (cut past 4,096 characters), on `   |`
  lines when the line's one-line summary does not hold them.

### Features, keys and how each is drawn

| Feature                         | Entry (each declares its keys)                                                                                                                        | Drawn as                                                                                       | Without a provider                                            |
| ------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------- | ------------------------------------------------------------- |
| Diagnostics                     | `nextDiagnostic` `previousDiagnostic` `lastDiagnostic` `firstDiagnostic` (motions, per cursor), `diagnosticFloat`, `diagnosticsList` (`:diagnostics`) | as `editor.diagnostics.*` say (underline, signs, virtual text); a float; a list; status counts | none shown                                                    |
| Definition, declaration         | `definitionJump`, `definitionSplit`; `declarationJump`                                                                                                | a jump                                                                                         | E (`gD` is a text search, never the server's)                 |
| Type definition, implementation | `typeDefinition` `implementation`                                                                                                                     | a jump; several answers are a result list                                                      | E                                                             |
| References                      | `references`                                                                                                                                          | a result list buffer (`addList`)                                                               | E                                                             |
| Hover                           | `hover`; again, it focuses the float                                                                                                                  | a float                                                                                        | E                                                             |
| Signature help                  | insert `signatureHelp`, and the server's trigger characters                                                                                           | a float above the cursor                                                                       | nothing                                                       |
| Rename                          | `rename`                                                                                                                                              | prepareRename, the command input with the name, the edit applier                               | E                                                             |
| Code actions                    | `codeAction` (normal, visual)                                                                                                                         | the quick pick; an edit to the applier, a command to the server                                | E                                                             |
| Formatting                      | `=` and `gq` (range formatting), `:lsp format`                                                                                                        | edits, one undo step                                                                           | `=` keeps the previous line's indent; `gq` is Vim's formatter |
| Completion                      | insert `omniComplete` `completeNext` `completePrevious`; as typed when `editor.completion.auto` is on                                                 | Monaco's suggest widget, driven by commands ([Completion](#completion-monacos-widget))         | E                                                             |
| Document symbols                | `documentSymbols`                                                                                                                                     | the picker, VS Code's Go to Symbol look                                                        | E                                                             |
| Semantic tokens                 | —                                                                                                                                                     | a full-document provider on the model, theme rules from `editorRoles`                          | Monarch colours                                               |

Notes on the table:

- **`gw` is not formatting.** It keeps Vim's formatter.
- **`=` differs from Neovim.** Neovim's `=` is the filetype's indenter
  (`'indentexpr'`), never the server. DevHub has no indenters, so a
  server's range formatter is its stand-in, and without one each line
  takes the indent before it.
- **`editor.completion.auto`** is Neovim 0.12's `'autocomplete'`. It is off by default, as
  Neovim's is: the menu opens on `<C-x><C-o>` `<C-n>` `<C-p>` until it is
  set.
- **`editor.completion.preselect`** is off by default, as `'completeopt'`
  with `noselect` (unlike Neovim's default, `docs/editor.md` "Settings"):
  the menu opens with nothing selected and nothing typed; `<C-n>` `<C-p>`
  select (the first press the first item, or the last). On, the first
  item is selected as the menu shows (each time it is refiltered).
- **The menu's keys** (`:help popupmenu-keys`): `<C-y>` accepts the
  selected item, `<C-e>` closes the menu, and `<CR>` accepts the selected
  item (no line break) or, with none selected, is a line break: an item
  nobody chose is never typed. `<Tab>` is not the menu's by default
  (`insert:tab`: the ghost text when shown, else a tab). The place
  `completion` in `[[keybindings]]` is insert mode while the menu shows
  ([`keybindings.md`](keybindings.md) "Places"), looked up before
  `insert`, so a key bound there is the menu's and the same key keeps its
  `insert` binding without the menu. Its commands: `insert:acceptCompletion`
  (the selected item, or the first when none is: blink.cmp's
  `select_and_accept`), `insert:cancelCompletion`, and `insert:completeNext`
  / `insert:completePrevious` (`<C-n>` `<C-p>`). One rule decides `<Tab>`
  when both the menu and the ghost text show: `completion` is looked up
  first, so `<Tab>` bound there takes the menu's item; unbound, `<Tab>` is
  insert mode's and takes the ghost text.

### Completion: Monaco's widget

The menu is Monaco's suggest widget, driven by commands
([decisions/editor.md](decisions/editor.md), 6). Nothing in it fights the
engine.

How it is loaded (`monaco/load.ts`, `monaco/options.ts`):

- **The suggest widget** is `editor/contrib/suggest/browser/suggestController.js`,
  imported directly. Monaco 0.58's `features/suggest/register.js` loads
  only the bridge that offers suggestions as inline completions, not the
  widget.
- **Inline completions** are `features/inlineCompletions` (ghost
  text). They import the suggest controller and the snippet controller
  themselves.
- **Semantic tokens** need `documentSemanticTokens.js`, imported directly
  for the full-document provider. `features/semanticTokens` loads only the
  viewport range provider, and it is loaded too.
- **Markers** need no feature.
- **What starts nothing by itself**:
  - no quick suggestions and no trigger characters (`editor.completion.auto` and
    trigger characters go through the port);
  - `acceptSuggestionOnEnter: "off"` and
    `acceptSuggestionOnCommitCharacter: false`. The engine types through
    `type` with the keyboard's source, so a commit character would accept;
  - `tabCompletion: "off"` and `snippetSuggestions: "none"`;
  - no status bar and no preview. The focused row's detail stays, at its
    right, as VS Code draws it;
  - `inlineSuggest: { enabled: false, showToolbar: "never" }`. Ghost text
    comes only from an explicit trigger: typing asks for none, and none is
    asked again after an accept;
  - `"semanticHighlighting.enabled": true`;
  - `renderValidationDecorations: "on"`. Monaco draws squiggles only while
    the editor is editable, and outside insert mode it is `readOnly`.

What holds, checked in DevHub's Electron (`test/editor/editor-under-electron.mjs`,
with fake providers from `page/probeFeatures.ts`):

| Concern                           | Found                                                                                                                                                                                                                                                                                                                                                                                                                                               |
| --------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Keys                              | The page's capture listener takes every key first. `<CR>`, `<Tab>` and `<Down>` with the widget open are the engine's (a line break, a tab, a cursor move), and nothing reaches Monaco's textarea. The control: without the listener, `<Down>` moves the widget                                                                                                                                                                                     |
| Commands                          | `editor.action.triggerSuggest`, `selectNextSuggestion`, `acceptSelectedSuggestion` and `hideSuggestWidget` open, move, accept and hide it, run inside an engine call (no change counted outside the engine). The input keeps the focus throughout                                                                                                                                                                                                   |
| Insert-mode authority, `readOnly` | Outside insert mode a trigger opens nothing (the editor is `readOnly`). `<Esc>` closes the widget and the ghost text, and leaves only DevHub's block carets                                                                                                                                                                                                                                                                                         |
| Windows                           | With `:vs`, the widget opens in the current window's editor                                                                                                                                                                                                                                                                                                                                                                                         |
| IME                               | With the widget open, a composition leaves it open and unfiltered (after `fo`, composing `o` still lists `fob`), the commit refilters it (`fob` gone), and the engine hears the commit once                                                                                                                                                                                                                                                         |
| N cursors                         | VS Code's rule. At a cursor whose text before it is the primary's prefix, the item replaces the prefix. Elsewhere the whole item is inserted (`fo`, `ba`, `fo` with `foo` accepted give `foo`, `bafoo`, `foo`)                                                                                                                                                                                                                                      |
| Undo stops                        | An accepted item alone is one `u`. Inside an insert the stops are Monaco's typing stops (editor.md "Undo"), so an item followed by typing is two `u`, as `x<CR>y` is. `acceptSelectedSuggestion` pushes a stop of its own before the item, so the item is inserted without it (`_insertSuggestion` with `NoBeforeUndoStop \| NoAfterUndoStop`): `o` typed, then an item, is one `u`                                                                 |
| The mouse                         | A press on a row selects it and gives the engine `<C-y>` (`page/completion.ts`), so a click is the key                                                                                                                                                                                                                                                                                                                                              |
| The theme                         | `monacoTheme.ts` gives `editorSuggestWidget.*`, `editorWidget.*` and `list.hoverBackground` their colours, light and dark, for the Editor and the command line alike, and `editorError` / `editorWarning.foreground` the roles                                                                                                                                                                                                                      |
| The look                          | VS Code's own widget: kind icons (codicons, under the page's CSP), the typed part highlighted, the focused row's detail at its right. Monaco sets the editor's monospace on each row's label inline and sizes the widget by it; the labels are not the buffer's text, so one rule in `editor.css` (`.suggest-widget .monaco-list-row > .contents > .main`) puts them in the UI font. The widget, sized for monospace, is wider than its labels need |
| Ghost text                        | Shown by `editor.action.inlineSuggest.trigger` and accepted by `editor.action.inlineSuggest.commit`. Drawn as VS Code draws it, in the item's own token colours, italic, at 0.7 opacity (`syntaxHighlightingEnabled`). Only while editable: Monaco drops the inline model while the editor is `readOnly`. Two ghost text changes within 50 ms leave a `CancellationError` unhandled (its accessibility signal), which the page drops                |
| Semantic tokens                   | A full-document provider's token takes the theme's rule for its type (`type` drew `greet` in the `type` rule's colour). The legend's types are matched to the Monarch token rules                                                                                                                                                                                                                                                                   |
| Markers                           | Drawn in the roles' error and warning colours, in normal mode as in insert mode. `editorInfo` and `editorHint` have roles of their own                                                                                                                                                                                                                                                                                                              |

Completion over Monaco's widget:

- **The port** (`core/languageFeatures.ts`):
  `CompletionMenu.open(how?: { auto?, trigger? })` (`auto`: opened by
  typing, so an empty answer shows nothing; `trigger`: the character typed)
  and `accept(): AcceptedItem | undefined`, where `AcceptedItem` is
  `{ text, before, after }`: the item's text and what of the primary's line
  it replaced before and after the cursor. `LanguageFeatures` answers
  `triggerCharacters(feature: TriggeredFeature)` (`"completion"` and
  `"signatureHelp"`).
- **The core** (`insert/completion.ts`): `<C-x><C-o>` opens the menu,
  `<C-n>` `<C-p>` open it or move it; without a server, `noLanguageServer`'s
  error. `<C-y>` `<C-e>` (`insert/keys.ts`)
  accept and cancel it while `visible()`. `editor.completion.auto` (Neovim's `'ac'`,
  `options/autocomplete.ts`, global, off as in Neovim): a word character a person typed (a key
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
  applies its own rule at each cursor (the table above), `.` the primary's
  text at each.
- **Hooks see the ports.** `HookContext` has `features` and `menu` (the
  menu as shown, even while keys are fed), and `inputDone` carries
  `typed`: the character or commit a person typed in insert mode (not fed,
  not a special key), which `editor.completion.auto` reads.
- **The page** (`page/completion.ts`): `registerCompletion` is the page's
  one completion provider for every language, asking the model's buffer's
  `LanguageFeatures` (`hosts.ts` merges the servers) with the trigger
  character Monaco passes. Items keep the server's range, or else the word
  before the cursor (VS Code's default: pyright gives no range).
  Monaco's cancel is
  `$/cancelRequest`; a server's error is said as `<server>: <message>`.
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
- **Resolving the item** (`completionItem/resolve`). DevHub advertises
  `resolveSupport` for `documentation`, `detail` and
  `additionalTextEdits`, and a server whose `completionProvider` says
  `resolveProvider: true` (or whose registration does) provides
  `completionResolve`. `hosts.ts` marks each item of such a server with
  `resolveBy`; the page's `resolveCompletionItem` asks that server once per
  item (`Requests.completionResolve`, the item as the server sent it) and
  merges the three fields, so the focused row's documentation and detail
  arrive when it is focused, as Monaco asks. A failure is said once
  (`<server>: …`) and the item stays as it was.
- **`additionalTextEdits`** (an import, say). An item that has them, or
  that needs no resolve, is inserted with them in one Monaco edit inside
  the engine call. One whose resolve has not answered yet is inserted
  alone, and its edits are applied when the answer comes
  (`page/completion.ts` `applyLateEdits`, through the edit applier). Neither
  is applied where the buffer changed since the servers were asked so that one
  would go to another place (`page/changesSince.ts`: a change over it, before
  it in its line, or one that adds or removes lines above it): the item goes
  in alone, and that is said. Monaco's own late path (outside
  the engine) is never taken: `suggestInternals.insert` empties the
  item's edits first. `.` repeats the text, not the edits.
- **Documentation beside the menu: `editor.completion.documentation`**
  (Neovim's `'completeopt'` `popup`, `options/autocomplete.ts`, on by default as
  in Neovim's `menu,popup`): the selected item's details pane is shown
  beside the menu; `:set editor.completion.documentation false` hides it.
- **Snippets are plain text.** DevHub keeps `snippetSupport: false`, and
  an item that is a snippet anyway (`insertTextFormat` 2; or an inline
  completion's `StringValue` snippet) is converted to the text it would
  leave if every tabstop were left empty (`convert.ts` `snippetText`:
  placeholders keep their text, a choice its first option, a variable its
  default or its name, `$0` and tabstops nothing, escapes undone). Real
  snippets are not sound in this engine: their placeholders would be
  selections outside visual mode (the engine has none, and no select
  mode), and jumping between tabstops is not something the insert log
  can repeat with `.`.
- **The mouse.** A capture listener on the editor's DOM keeps every press
  on a row from the widget: on `mousedown` the row is focused and the page
  gives the engine `<C-y>`, so a click is the key (logged, `.`-repeated,
  one undo step, no change outside the engine). Pointer events are only
  stopped, since cancelling `pointerdown` would cancel the `mousedown`.
- **The wire.** `lsp/provides` gives each server's `triggers?:
LspTriggers` (by feature: `completion`), from its capabilities'
  `completionProvider.triggerCharacters` and a registration's
  `registerOptions.triggerCharacters` (kept per registration id,
  `features.ts` `triggersOf`, `triggersOfRegistration`). `PageHosts`
  `triggerCharacters(doc, feature)` joins those of the servers that
  provide the feature. The fake server provides `.` and answers completion;
  pyright's test asks for completion after `gr`.

### Ghost text: Monaco's inline completions

The items of the servers that provide `inlineCompletion` (Copilot's,
[`copilot.md`](copilot.md)), drawn as ghost text (`insert/inline.ts`,
`page/inline.ts`, `inlineInternals` in `monaco/load.ts`):

- **The port** (`core/languageFeatures.ts`):
  `InlineSuggestions.accept(part)` answers the `AcceptedItem` it typed (as
  `CompletionMenu.accept` does), or `undefined`. `inlineCompletion` is a
  request feature (`Requests.inlineCompletion`, at `{ pos, invoked,
tabSize, insertSpaces }`, answering `InlineCompletions { items:
InlineItem[] }`: `insertText`, `range?`, `command?`, `filterText?`,
  `source` (the item as the server sent it) and `server`, set by the
  page's hosts). `HookContext` has `inline` (as shown, even while keys
  are fed).
- **The core** (`insert/inline.ts`): a character or IME commit a person
  typed in insert mode, with one cursor and a server providing
  `inlineCompletion`, calls `request()`; a macro, `:normal` and `.` ask
  nothing. `<Tab>` (`insert/basic.ts`) accepts all of it, `<D-Right>` (the
  Mac's) a word; `<M-]>` and `<M-[>` (and the Mac's `<D-]>` `<D-[>`) cycle (asking when none is
  shown; without a server, `noLanguageServer`'s error); `<C-]>` dismisses.
  Accepting a line is on the port,
  on no key. A move (an input that moved the primary cursor without
  typing), a second cursor and leaving insert mode dismiss it (a buffer
  state `inline.at` remembers where it was asked). Accepted text is
  logged by `acceptedLog`, so `.` types it again without asking;
  the keys that only cycle or dismiss, and a `<D-Right>` with nothing
  shown, are logged as nothing. With keys fed or `.` replaying the port
  reads as hidden, so a replayed `<Tab>` is a tab; the replay's `<Esc>`
  still dismisses what the page shows.
- **The page** (`page/inline.ts`): `registerInline` is the page's one
  inline completions provider for every language, asking the model's
  buffer's `LanguageFeatures` (`hosts.ts` merges every server's items,
  `MERGE.inlineCompletion = "inline"`) with how it was asked (Monaco's
  explicit trigger or a cycle: `invoked`) and the model's indent options.
  `debounceDelayMs` is `INLINE_DEBOUNCE_MS`; a cancel and a server's error
  are completion's (above), so a new request supersedes the last. `inlineSuggest.enabled` stays off:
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
  item's `insertText`). DevHub sends nothing to the server itself: the
  extension's part sends Copilot's `textDocument/didShowCompletion` and
  `didPartiallyAcceptCompletion` from them (it lists both methods in its
  `notifications` hooks).
- **The LSP client** (`extensionHost/lsp/convert.ts`): the capability
  `textDocument.inlineCompletion`; the request carries
  `textDocument.version`, `context.triggerKind`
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

### The edit applier

`page/workspaceEdit.ts` applies a rename, a code action or
`workspace/applyEdit`:

- **A loaded buffer** gets one batch, one undo step. It goes through
  `ChangeContext` when a command made the edit, else through the reload
  path. Marks and cursors map through it.
- **A file not loaded** is opened as a hidden buffer and edited the same
  way. It is left modified and is not written, as VS Code leaves it.
- **Text it was not made for** refuses the whole edit, with a message. An
  edit names the version it was made for. Where the server names none (a
  `changes` map, a `null`), the host names the one that server had when it
  was asked, or, for its own `workspace/applyEdit`, the one last sent to it.
  A file that server was never given has none: the edit was made from the
  file on the disk, and a buffer with unsaved changes refuses it.
- **File operations** (create, rename, delete) go through
  `EditorFiles` `create`, `rename` and `remove`.

- **Its shape.** `WorkspaceEdit` (`model/languageRequests.ts`) is
  `WorkspaceEditStep[]`, in order: `FileTextEdit` (`{ file, version?,
edits }`) or `FileOperation` (`create` `{ file, overwrite?,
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
  sent refuses too, and with none a buffer with unsaved changes; ranges; overlapping edits; a buffer read-only, a list,
  refused) and only then applied: all or nothing. With file operations the
  steps run in order, each checked at its turn, stopping at the first
  failure (LSP's `abort`); a later step on a buffer is for the text the
  steps before it left there. The message says how many steps were carried
  out. A container file anywhere refuses the whole edit. Edits are applied
  sorted by start, stably (LSP's inserts at one place keep their order).
- **One undo step per buffer**: `EditTarget.edit` (the controller's
  `editBuffer`) pushes the batches between two stack elements, outside any
  engine (`outside`), every window's cursors carried through
  (`cursorsThrough`), marks by the engines' content listener. A buffer
  with two text steps gets both batches in its one step (only its first is
  checked up front).
- **File operations**: `EditorPagePorts.createPath`/`renamePath`/
  `removePath` (the bridge's `createEditorPath`…). Main's create and
  rename refuse a taken path, so `overwrite` removes the target first and
  `ignoreIfExists` skips; what is at a path is read from its folder's
  listing (`listDirectory`). Main's remove deletes a tree, so a delete
  without `recursive` of a folder with entries is refused. A rename moves
  the buffers at or under it (`movedBuffers`, `session/buffers.ts`, as the
  tree's rename does), and is refused, before anything is removed, onto the
  path of a buffer with unsaved text (`unsavedAt`).
- **`workspace/applyEdit`**: `pageServerPorts.applyEdit` →
  `controller.applyWorkspaceEdit` → `EditApplier.apply`; the answer is
  `applied`, or `applied: false` with the failure, which is said as
  `<server> (<label>): E: …`.
- **For commands: `ChangeContext.edits`** (`WorkspaceEdits`,
  given as `createEngine({ language: { edits } })`; default
  `noWorkspaceEdits` refuses). In `awaitResult`'s `then`:
  `const error = ctx.edits.apply(edit, ctx); if (error) ctx.error(error)`.
  The command's own buffer's edits go through `ctx.edit` (the command's
  undo step, its `.`, cursors and marks); with every file loaded and no
  file operation the whole edit is checked and made at once; otherwise
  the own buffer's step is checked and made at once and the rest follows on
  the page's path once the command is over (a microtask: loading a file
  applies a session step, never inside a command), a failure said. A file operation naming the command's
  file, or two text steps for it, puts the whole edit on the page's path.
  The harness takes `FakeWorkspaceEdits(path)` (`languageFeatures.testKit.ts`):
  the steps for `path` through the context, every edit kept, `refuse` for
  the next.

### Floats

`page/Float.tsx` draws one float in VS Code's hover look: the UI font,
Markdown through the conversation view's renderer, and code coloured with
`monaco.editor.colorize`. It is anchored at a position of a window. Its
keys:

- `K` again focuses it, and `gd` again a diagnostic's: a float takes the
  keys of the command it is of, never of another (`about`), and what a key
  could not do and signature help take none. A press in it focuses any;
- `j k <C-d> <C-u> <C-f> <C-b> gg G` scroll it, and `y` copies;
- `<Esc>` or `q` closes it, and so does any edit or cursor move; `<Esc>`
  closes one that is not focused too;
- any other key is the text's: the float closes and the key is typed there.

While it is open it is drawn where its text is, frame by frame
(`PageFloat.follow`): a pane zoomed, resized or moved takes it along, and
text that leaves the window closes it. A scroll of the window closes it.

Monaco's hover feature is never loaded.

The seam for a hover, a diagnostic and signature help is the page's `PageFloat`
(`page/pageFloat.ts`), not in the core:

- `open({ at: Pos, parts, prefer? })` opens the one float at a
  position of the current window, unfocused (the editor keeps the keys),
  replacing an open one. Opened by a command (`]d`) it is there once the
  command is done, where the cursor ended, and it goes along with the scroll
  that brings that place into view. `parts` is `floatParts(markdown)` (`page/floatParts.ts`:
  a fenced block is a `code` part with its language, the rest `markdown`),
  or parts built directly (a signature's label as `code`). `prefer` is
  `"above"` (default; a hover, signature help) or `"below"`; it flips when
  that side has no room, and is shortened to the larger side when neither
  fits (VS Code's limits: 500 wide, 250 tall, then it scrolls).
- `focus(about): boolean` is what `K` again calls (false when none of
  `about` is open); `close()` closes it. A float closes by itself when the
  buffer's version, the primary cursor, the current window or the window's
  scroll changes (`check` after each command, a scroll listener), so a
  second `K` that changes nothing keeps it. Core actions reach these
  through the page, as the others in this document do.
- **The core's port.** `Floats` (`core/languageFeatures.ts`:
  `open`, `focus`, `close`) is
  `CommandContext.floats`, given by `createEngine`'s `language.floats`
  (`noFloats` by default; `FakeFloats` in tests). The page's is
  `PageFloat`'s `open` (with `floatParts(markdown)`), `focus`,
  `close`. Diagnostics and signature help use it too: signature help builds its markdown
  with a fenced block for the label.
- **`K` (`actions/hover.ts`).** `floats.focus("hover", "diagnostic")` first (a
  second `K`, or
  `K` over a diagnostic's float, takes the keys). Else the diagnostics the
  cursor stands on open at once, and the server's hover comes under them;
  nothing below is said then. Else with no server for
  hover: `rust の言語サーバーはどれもホバーを提供していません`. Else a hover
  request at the primary cursor, waited for (`DEADLINE_MS.short`); `null` or
  an empty answer says `情報はありません` at the cursor; the float opens
  at the cursor, unfocused, with the server's Markdown. An error is the
  server's own words.
- Keys while focused are `floatKey` (`page/floatParts.ts`), a pure reducer that
  answers an action (`scroll` by line, half or page, or to an end; `copy`;
  `close`), applied to the float's pixel scroll. The element carries
  `FLOAT_INPUT`, which the page's listeners let through, so the
  float has the keys and the engine hears none of them. `focus()` does not
  take the keys from a focused float; a click into it focuses it.
- `y` copies the float's Markdown (`floatText`, code parts fenced again)
  to the system clipboard as `"+y` does (`floatPorts`).
- Prose is the conversation view's `Markdown`, which needs a
  `ConversationActions`: a float gives it copy and failure reporting; a
  link or an image of a file **rejects with an error** (a float opens
  nothing), a context menu
  is dismissed, paths name no file. Code parts are coloured with
  `monaco.editor.colorize` (language by `resolveLanguage`; unknown ones
  are plain text); a fenced block _inside_ a Markdown part is not
  produced, as `floatParts` splits them out.
- The renderer's stylesheet inlines KaTeX's fonts, so the Editor page's CSP
  has `data:` in `font-src`.
- Floats use only `monaco.editor.colorize`, which needs the
  languages' tokenizers loaded, and `getScrolledVisiblePosition`; `hover`
  and `parameterHints` stay unloaded.

### Signature help

`insert/signature.ts` and `page/signature.ts`, drawn as a float
([Floats](#floats)):

- **The port.** `SignaturePopup` (`core/languageFeatures.ts`:
  `visible()`, `open({ auto?, trigger? })`, `close()`) is
  `InsertContext.signature` (never shown while keys are fed, as `menu`) and
  `HookContext.signature` (as shown); `LanguagePorts.signature`, `noSignaturePopup`,
  `FakeSignature`. A server's `retriggerCharacters` are joined into the one
  list with its `triggerCharacters` (`convert.ts`).
  `Floats.open` and `FloatRequest` have `follows`: the float stays while
  the text and cursor change (the window changing or scrolling still closes
  it).
- **The keys.** `<M-i>` (and `<C-s>` on the Mac) asks (nothing at all without a provider, as the table
  says; logged as nothing, so `.` does not repeat it). The `inputDone`
  hook asks with `auto` when the typed character is a trigger character, and
  again, without the trigger, for any typed character while it shows (the
  active parameter follows the commas; a server answering `null` after `)`
  closes it). Leaving insert mode closes it (a `mode` hook).
- **The page.** `windowSignature` asks `LanguageFeatures.request("signatureHelp")`
  at the primary cursor, never holding keys; an answer for an older ask or
  after `close` is dropped; an asked (not `auto`) `null` says
  `シグネチャヘルプはありません`; a server's error is `<server>: <message>`. The float
  (`prefer: "above"`, `follows`) is `signatureMarkdown`: `n/m` when the server
  has several signatures, the label as a fenced block in the buffer's
  language, the active parameter in bold with its documentation, then the
  signature's documentation. The label is not coloured per parameter (a code
  part has no inline marks): the bold line names it.

### Semantic tokens

`page/semanticTokens.ts`, over what the servers answer:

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
  `workspace/semanticTokens/refresh` is answered and ignored: Monaco
  asks again after each edit.
- **The request** is `semanticTokens` in `Requests`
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
  model in its large-file mode (`isLargeModel`, in `loaded.ts`, which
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
  `string` …) already have one.

### Microsoft's wire, DevHub's client

The wire is Microsoft's; everything above it is DevHub's.

- **The packages.** `vscode-jsonrpc` 10.0.2 and
  `vscode-languageserver-protocol` 3.18.7, pinned exactly in
  `apps/desktop/package.json` (with `vscode-languageserver-types` 3.18.6,
  the protocol's own dependency, one copy of each in the lockfile). The
  host imports them only by their `/node` entries; `purity.test.ts` allows
  these two and no other package, never in the modules shared with the
  page, and checks that
  the bundle holds no package but the three. They are some 320 kB of
  `out/extension-host/host.js` (jsonrpc about 139 kB, protocol 114 kB,
  types 66 kB): the packages are CommonJS and esbuild cannot drop what is
  not used.
- **`connection.ts`** is a thin `LspConnection` over
  `createMessageConnection(StreamMessageReader(stdout),
StreamMessageWriter(stdin))`. Where DevHub needs what the library does
  not do: a server's death fails every call waiting with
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
  not LSP (the reader's error) kills the server, and so does a message said to
  be larger than 256 MiB (`MESSAGE_BYTES`), before it has come. Params are
  sent as given (`ParameterStructures.byName` for an object, by position
  for a list, none for `null`): the library's `auto` would send `null` as
  `[null]`. A notification resolves once it is written: `exit` is awaited
  before stdin is ended, since the library writes a turn later.
- **Cancellation** is the library's: `lsp/request` makes a
  `CancellationTokenSource` per page token, `lsp/cancel` cancels it, and
  the library sends `$/cancelRequest` with the request's id (also for a
  cancel that came before the request was written).
- **Back-pressure** (`WriteGate`) is a second `data` listener on the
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

### A part talks to its own servers

`ctx.languages` (`languages`) reaches the servers **the calling part's own
manifest entry declares** (`parts.<role>.servers`, by `id`), in its own
Workspace, on the host that runs both the part and the server. A `ui`
part's servers are the UI host's own, DevHub's rather than a Workspace's
(the broker reaches them over an in-process port, the same wire);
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
- **`ignoreNotifications(server, { method: why })`** declares the server's
  notifications the part deliberately does not hear, each with its
  reason, rather than an empty handler: DevHub takes them as heard, so
  they are no anomaly in the trace, and `:lsp info` lists them with their
  reasons (its `Ignored` column, there when a part says some). The whole
  set, each call replacing the last; the broker holds it for the part, as `setStatus`, and drops it
  when the part ends. A notification neither heard nor declared is an
  anomaly. Copilot's server says each status change three times
  (`didChangeStatus`, `statusNotification`, `didChangeStatus/v2`): its
  part hears the first and declares the other two.
- **`middleware(server, methods, { send, receive })`** sees DevHub's own
  traffic with the server for the named methods only, so the rest never
  leaves the host: `send` is given each request or notification DevHub's
  client sends and returns the params to send (`undefined` leaves them);
  `receive` is given a result of DevHub's request (before the client reads
  it into the core's `FeatureAnswer`) and a notification the server sends (before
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
- `API_MEMBERS`: `languages.sendRequest` (call),
  `sendNotification` and `ignoreNotifications` (notify), `onRequest` and
  `middleware` (register), `onNotification` (subscribe), all `languages`; `BROKER_MESSAGES`:
  `languages.notification`, `languages.serverRequest`, `languages.send`,
  `languages.receive`.
  The wire (`ipc/extensionBroker.ts`): the
  broker → the host `lsp/part/request`, `lsp/part/notify`,
  `lsp/part/hooks` (`LspPartHooks`, with `status` and `ignored`); the host → the broker
  `lsp/part/notification`, `lsp/part/asked`, `lsp/part/hook`, each an
  `LspPartMessage` (`extension`, `server`, `method`, `params`). The
  broker's side is `broker/languages.ts` (`BrokerLanguages`; a host is
  believed about a server only when it runs the part that declares it);
  the host's is `LspClient.attachBroker` on its port to the UI host and
  `LanguageServer`'s `PartLink` (`partRequest`, `partNotify`, the two
  queues). A subscription the broker refuses is not held by it
  (`#extCall`). Tested by `client.test.ts` (the fake server's `fake/echo`,
  `fake/ping` → `fake/pong` and `fake/ask`, hooks on `didOpen`,
  diagnostics and hover), `broker.test.ts` and `parts.real.test.ts` (the
  sample's `toolchain` part and its fake server, for real).
