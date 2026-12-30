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
    or a container;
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
  Code or copilot.vim: `{ name: "DevHub", version: "${devhub.version}" }` and
  `{ name: "copilot.devhub", version: "${extension.version}" }`, a server's
  options in the manifest
  ([What an extension is](extensions.md#what-an-extension-is)).
  `http.proxyStrictSSL` is in the base settings; the part's `send` hook adds
  `http.proxy` and `github-enterprise.uri` from the extension's settings, and
  the part sends `workspace/didChangeConfiguration` again when they change.
- **`textDocument/didFocus`** goes when the current window's buffer changes
  (`onDidChangeActive`).
- **Sign-in.** `signIn` returns `userCode` and the command
  `github.copilot.finishDeviceFlow`. The code is put on the clipboard and
  shown on the extension's page (`y` copies it), with a Sign in button that
  runs the command (`workspace/executeCommand`; `:Copilot signin` does not
  await it, which would hold the Editor's keys). The server's
  `window/showDocument` opens GitHub's page in the Workspace's browser
  ([What the client does](language-servers.md#what-the-client-does)); without
  it, the README says, the server opens the URL natively. Sign out is
  `signOut`. Before the first document opens the server is not running and a
  sign-in is refused, said.
- **Status.** `didChangeStatus` (`Normal`, `Error`, `Warning`,
  `Inactive`, `busy`, and an optional `command`) becomes the server's word in
  the status bar (`setStatus`; `Error` withholds its features; busy, it is
  `copilot: working`, tone `info`), and its page, which `:Copilot` opens, hangs
  in a card over that word (`statusPage`):
  [A server's word in the status bar](extensions.md#a-servers-word-in-the-status-bar).
  While it works the page and `:Copilot status` say `(working)`.
  `window/showMessageRequest`, which the README calls "essential … for account
  and billing", is answered by DevHub (`lsp/ask`).
- **Ghost text** is DevHub's
  ([Ghost text](language-servers.md#ghost-text-monacos-inline-completions)): an item's `command`
  runs in the server once it is accepted (acceptance telemetry, per the
  README). The part tells the server what the README asks for beside it, from
  `LSP_INLINE_EVENTS`:
  `didShowCompletion` when an item is shown, and
  `didPartiallyAcceptCompletion` when a word of it is accepted, with
  `acceptedLength` from the start of `insertText`. Not built: Next Edit
  Suggestions, panel completions, and `debounce_ms` (the page's debounce stays
  75 ms).
- **Settings and commands.** `copilot.enabled` (global, language,
  buffer) gates the server per document (`enabledBy`, [Serving per
  document](language-servers.md#serving-per-document)), and the extension holds
  no on/off of its own. `:Copilot enable|disable|toggle`
  set it globally, `--language` for the current buffer's language, and
  `:setbuffer copilot.enabled false` for one buffer. `:Copilot
status|signin|signout` do what they say.
- **The token.** The server keeps its own sign-in, the one stated exception
  ([Third-party credentials](extensions.md#third-party-credentials)). DevHub
  never reads it.
