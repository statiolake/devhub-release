# Copilot

Copilot is one extension, `statiolake/copilot.devhub`, in a
repository of its own. It uses only what
`@github/copilot-language-server`'s README documents (checked at 1.575.0,
MIT). It is an extension as any other
([`extensions.md`](extensions.md)), and its server a language server as any
other ([`language-servers.md`](language-servers.md)). Why it is so is in the
decision records
([`decisions/editor-extensions.md`](decisions/editor-extensions.md)).

- **One part, `ui`**, and its server runs on this Mac. The README asks of
  a client only the LSP's text document synchronization
  (`textDocument/didOpen`, `didChange` and `didClose`, "required, using
  incremental sync"), `textDocument/didFocus`, and the requests below;
  it documents no need for the files themselves. So the server needs the
  document text, which the Editor already sends over the RPC, and the
  network to GitHub, which the Mac has. Placed on the Mac:
  - the sign-in exists once, on the Mac, and no token goes to an SSH host
    or a container ([Third-party credentials](extensions.md#third-party-credentials));
  - a container needs no network to GitHub, and an SSH host no Node for
    it;
  - the part itself stays a sandboxed Worker: the server is declared in
    its manifest and started by the UI host, which Allow's list shows as
    `host.exec` with its command.
- **The server.** The release vendors the pinned npm package's `dist/`
  under `server/` ("it is necessary to retain the entire `dist` directory
  contents"), run as `dist/language-server.js --stdio` on Electron as Node
  (`nodeProgram()` on this Mac; the README says Node ≥ 20.8, but 1.576.0's
  `language-server.js` refuses below 22.13; Electron 44 has 24.23). Nothing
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
  folder URI.
  **Checked (1.576.0, signed out):** an `initialize` naming a folder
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
- **Ghost text** is DevHub's
  ([Ghost text](language-servers.md#ghost-text-monacos-inline-completions)): an item's `command`
  runs in the server once it is accepted (acceptance telemetry, per the
  README). The part tells the server what the README asks for beside it:
  `didShowCompletion` when an item is shown, and
  `didPartiallyAcceptCompletion` when a word of it is accepted, with
  `acceptedLength` from the start of `insertText`. Next Edit Suggestions and
  panel completions are not built.
- **Settings and commands.** `copilot.enabled` (global, language,
  buffer) gates the server per document ([Serving per
  document](language-servers.md#serving-per-document)); `:Copilot enable|disable|toggle`
  set it globally, `--language` for the current buffer's language, and
  `:setbuffer copilot.enabled false` for one buffer. `:Copilot
status|signin|signout` do what they say.
- **The token.** The server keeps its own sign-in, the stated exception.
  The README documents neither where it keeps the token nor a way to
  supply one, so no path is named here, and DevHub never reads it.

What it uses of the API is any extension's:

- **A server's options in the manifest** (`initializationOptions`,
  `settings`, `${devhub.version}`, `${extension.version}`: the manifest's
  notes in [What an extension is](extensions.md#what-an-extension-is)). Copilot's: `editorInfo { name: "DevHub", version:
"${devhub.version}" }`, `editorPluginInfo { name: "copilot.devhub",
version: "${extension.version}" }`; `http.proxyStrictSSL` as the base
  settings, the part's `send` hook adding `http.proxy` and
  `github-enterprise.uri` from its settings, and the part sending
  `workspace/didChangeConfiguration` again when they change.
- **A web page a server shows** opens in the Workspace's browser
  (`window/showDocument` in [What the client does](language-servers.md#what-the-client-does)):
  Copilot's sign-in page.
- **Its word in the status bar** (`setStatus`), and its page in a card
  over it (`statusPage`):
  [A server's word in the status bar](extensions.md#a-servers-word-in-the-status-bar).

The part: `didChangeStatus` → `setStatus` (`Error` withholds), sign-in by
`signIn` and `workspace/executeCommand` of its command (the code on the
clipboard and on the page, the command not awaited by `:Copilot signin`,
which would hold the Editor's keys), `signOut`, `didFocus` from
`onDidChangeActive`, `didShowCompletion`/`didPartiallyAcceptCompletion`
from `LSP_INLINE_EVENTS`, its page (`:Copilot`). `showMessageRequest` is
DevHub's (`lsp/ask`).

Per document: `enabled` is the server's gate (`enabledBy`), with global,
language and buffer values, so "off for Markdown, on for TypeScript" is
`[copilot] enabled = false` and `[language.typescript.copilot] enabled =
true` in `editor-settings.toml`, and the extension holds no on/off of its
own. `didChangeStatus`'s `busy` is shown: the part's word on its server
is `copilot: working` while it works (`setStatus`, tone `info`), and its
page and `:Copilot status` say `(working)`. Not built: `debounce_ms` (the page's
debounce stays 75 ms). Before the first document opens the server is not
running and a sign-in is refused, said.
