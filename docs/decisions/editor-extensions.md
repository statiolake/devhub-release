# The Editor's extensions: decision records

Why `docs/language-servers.md`, `docs/extensions.md` and `docs/copilot.md`
are as they are. Append-only, the oldest first:
a record is never edited to match a later change; a later decision is a new
record that names the one it changes. They say only what is,
and name no record.

## Decisions 1–25

The design's open questions, as answered. Recorded in the
specification from 2026-11-29 (`fcbaec42`, decisions 1–12) to 2026-12-05
(`9b5468a0`, decision 25), as its section "Decisions"; moved
here, unchanged, on 2026-12-05. A decision's number is how commits and
other documents name it.

1. **The trust model.** Trust what the person names and pins by sha256;
   Node's flags guard `machine` and `toolchain` parts against accidents
   and are called a seat belt, not a sandbox; ask once per version,
   listing each part's role, flags and capabilities. `ui` parts and pages
   are sandboxed for real ([Permissions](../extensions.md#permissions-capabilities-the-broker)).
2. **Third-party credentials, and Copilot.** A third-party server that
   writes its own credential file is accepted: the one stated exception to
   "keys only in the secret store". To avoid a sign-in per machine, such a
   server is placed in the `ui` role when it needs only document text, so
   the sign-in exists only on the Mac and no token is copied to a remote
   machine. Copilot's is (its README asks only for text document sync).
   A server that must run remotely may have its extension sync its own
   credential file; DevHub provides no generic secret sync to remote
   machines, for the reasons in [Third-party
   credentials](../extensions.md#third-party-credentials). Copilot's release vendors the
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
   library](../extensions.md#the-standard-library)); third-party libraries through npm,
   pinned by the extension. `docker-container.devhub` is archived. The API
   types come from this repository at a tag, not from npm.
7. **The Editor's defaults follow stock Neovim**: `editor.autocomplete`
   (Neovim's `'autocomplete'`) is off by default, as Neovim's is; a
   person who wants the menu as they type sets `[editor] autocomplete =
true` (editor.md "Settings"). Earlier this decision had it on by
   default, as VS Code's habit.
8. **Every role may read the `ui` side**, unlike VS Code: the active
   editor, buffer and selection, the theme, notifications, the quick
   pick, open files, the Workspace's facts. The trade-off is designed: a
   broker in DevHub's process on the Mac for every cross-role call,
   capabilities declared and granted per extension and per host, remote
   parts less trusted than the Mac, host-sensitive capabilities never
   granted to them by default, UI-state reads granted by default, and
   every call logged without secrets or text bodies ([The
   broker](../extensions.md#the-broker), [Capabilities](../extensions.md#capabilities), [The call
   log](../extensions.md#the-call-log)).
9. **WASM** is not the main extension runtime now; the API stays
   capability-based and message-passing only so that a WASM part kind can
   be added later without an API change, and WASM modules inside a part
   are allowed now ([WASM](../extensions.md#wasm-not-now-but-not-precluded)).
10. **The Review tab is the first extension carved out**, before Pahcer:
    its code through the page API's `codeView`/`diffView`, rendered by
    DevHub with the Editor's Monaco bundle (extensions never bundle
    Monaco), read-only Vim in those views by the Editor's engine, two-way
    navigation with the Editor, and the in-tree tab removed once it is
    replaced ([The Review
    extension](../review.md)).
11. **The Review extension lives in `statiolake/review-relay`**, the one
    home of Review Relay: its Go core (what the レビュー tab does about the
    repository — scopes as diff arguments, changed files, a file's view,
    viewed marks with snapshots, changed since viewed — moved into it)
    and its front-ends, the viewer, VS Code, Neovim and DevHub's
    (`devhub/`: a `machine` part running the core, a `ui` part drawing
    through `codeView`/`diffView`), released from one tag. It is not
    bundled (decision 18): the person's settings name it at a release; the
    in-tree tab is removed once it replaces it. `review-relay-ui.devhub` is archived, and merging
    vscode-review-relay in is done in those repositories
    ([The Review extension](../review.md)).
12. **Review's keys in the file** over read-only Vim: `e`, `?` and
    `<Space>` override Vim's in that view; `]c`/`[c` changes, `]f`/`[f`
    files, `x` viewed and next, `v` stays visual, `t` on the file list
    and the toolbar ([The code is a
    `diffView`](../review.md)).

13. **Extension pages are an activity bar, with no "close"** (VS Code's
    activity bar): each page is a view in the right area's strip, badge
    and all; showing one switches to it, and never hides (the area has its
    one toggle, `toggle_side_area`). Hidden is not closed: the page keeps its state
    and its part keeps running under the usual lifecycle. So a page has
    no close command, and `q` in a page is not "close" — nor Vim's macro
    recording, since a page holds no text: it is the page's own key like
    any other. **No default keys**: an extension declares no chord; each
    page is a command (`show_page:<owner/repo>`) the person binds in
    `[[keybindings]]` if they want one, checked against the other bindings
    as any binding is. **Placement**: a page is in the right area. Only
    an Editor extension — one whose page works on the Editor's own
    buffers and windows — may use the `editor` placement, and there the
    same command shows its split; every other page declaring
    `editor` is refused at install. This replaces a manifest's `side`
    chord, and the rule that `q` in a page goes to the engine and `:q` hides
    the page.

14. **The LSP client: official wire, DevHub's own client** (Neovim's
    shape, not coc.nvim's). The framing, JSON-RPC and the protocol's types
    are Microsoft's official `vscode-jsonrpc` and
    `vscode-languageserver-protocol`, bundled into the host (official
    packages are allowed; unofficial ones are not). Everything above them
    — sync, capabilities, restarts, path mapping, the core's `FeatureAnswer` — is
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
    This replaces a `:Name` of each extension's own; Review's `:Review` becomes
    a palette entry. A page placed in the Editor follows the Editor's
    habits (`:q`, `CTRL-W` act on its window as on any window).

16. **Hosts always up, the heavy things follow the Workspace's activity.**
    A Workspace's hosts (and the UI host) start when it opens and stay up;
    a host alone is small. Its parts and language servers are stopped
    when the Workspace has been inactive for 5 minutes and brought back
    when it is active again, as they were: the documents reopened, the
    pages' state and the parts' storage restored. A server initializing
    again on return is fine; a connection that is cut and never comes
    back is not, and is shown, never swallowed. This replaces the "Start"
    rule (first buffer of a configured language) and "one minute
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
    versions, updates](../extensions.md#packaging-versions-updates)). DevHub's build fetches
    and ships no extension, there is no `extensions/bundled.json`, and no
    extension is loaded without the person's lock or granted its
    capabilities without the question: Review is asked about like any other.
    This replaces the bundled extensions of decision 5 and of the install
    as first built, and the earlier plan "DevHub pins and bundles Review"
    (decision 11).
19. **Extensions install only from immutable releases**, verified against
    the release attestation. An extension's release is a GitHub immutable
    release: its workflow creates a draft, uploads every asset, then
    publishes it, never uploading after and never touching a release
    already published (a fix is a new tag). DevHub refuses a release that
    is not immutable and checks `devhub-extension.tgz` against the
    release's attestation with `gh release verify-asset`; the sha256 lock
    stays as a second check ([Packaging](../extensions.md#packaging-versions-updates)).
    No escape setting: turning on immutability is a free repository
    setting, and a fork made to try a change can turn it on too and cut
    its own release, so local development does not need DevHub to install
    a mutable one.
20. **Language servers installable like Neovim's Mason**, from
    mason-registry: `[editor.language_servers.<name>] package = "…"`.
    The server's place may have no internet, so DevHub downloads the
    package on this machine, locks each artifact by sha256, and delivers
    it to the place by digest, once ([Language servers from
    mason-registry](../language-servers.md#language-servers-from-mason-registry)).

21. **mason-registry follows its latest release**, not a date pinned in
    DevHub. DevHub asks GitHub for the registry's latest release at start
    (when the settings name a package) and periodically, keeps it, works
    offline from the copy it has, and records which release each package
    was installed with. The supply-chain risk of trusting the registry's
    latest data is accepted; packages stay pinned by `version` and the
    sha256 lock, so updating one is still an explicit version change (or
    the settings window's Update action) ([Language servers from
    mason-registry](../language-servers.md#language-servers-from-mason-registry)).

22. **DevHub delivers Python as it delivers Node**, for mason's `pkg:pypi`
    packages: python-build-standalone's CPython, pinned with its sha256
    per target (OS, architecture, C library), delivered to the server's
    place by digest. pip runs on this machine with that Python and
    installs the place's wheels into the package
    (`~/.devhub-server/language-servers/<sha>/` once delivered); a native
    build for another target is refused, saying so ([Language servers
    from mason-registry](../language-servers.md#language-servers-from-mason-registry)).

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
    extension's ([The Workspace's settings](../language-servers.md#the-settings-tree)).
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
    tree](../language-servers.md#the-settings-tree)).
25. **mason's `pkg:golang` packages are built with the place's own `go`.**
    A Go language server runs only where Go is used, so DevHub does not
    provide Go: the package is built on the place it runs on (this
    machine, an SSH host, a container) with the `go` found there, and a
    place with none cannot have it, saying so. No package is special-cased
    (gopls is one golang package among them).

## Decisions from 26

Recorded here directly, from 2026-12-06.

26. **DevHub ships only the contribution points that must blend into the
    UI DevHub manages.** As asked: 「devhub側で共通部品として
    用意するのはdevhub側が管理するUIの中に溶け込ませる必要があるcontribution
    pointのみです。（e.g. サイドバー、コンテキストメニュー、devhub側の機能の
    呼び出し、エディタコンポーネントを丸ごと取り込むなど）」. So the API
    offers a sidebar view, context menus, calls into DevHub's functions,
    the Editor's component embedded whole, and the like; what an
    extension draws inside its own area — a chart, for one — is the
    extension's own business, drawn in its own frame with whatever library
    it likes, and DevHub ships no component for it. This removes the
    page's `chart` component, which was built, and changes
    Pahcer's comparison of runs from a `chart` in a `split` to its own
    frame. The `chart` came from the design of the page API, which
    mapped Pahcer's Chart.js webview onto a DevHub component after the
    Neovim era's lesson "the webview is the escape hatch"; no decision
    asked for it.

27. **What blends into DevHub's UI stays, Markdown included.** As
    asked: 「markdownはたとえばdevhubのUIとして（ホバーなど）使うので
    あればdevhub側から提供してもよいです。どのみちdevhubはmarkdownをレンダリング
    するわけだし、拡張が個別にkatexとかに対応する必要も別にないです。もちろん
    拡張独自のwebviewを使ってるなら単にじゃまになりそうだけど。それ以外も
    devhubのuiとの融合であれば残して構いません。」 So decision 26 is read
    by where a thing is drawn, not by its kind: a component DevHub draws
    in UI it manages (a sidebar view's page, a hover, a popup) is DevHub's
    to offer, and Markdown is one, since DevHub renders Markdown anyway
    (KaTeX and all) and an extension should not carry its own renderer
    for that. Inside an extension's own frame DevHub offers nothing: the
    extension draws there with what it likes. The page's components
    (`list`, `form`, `table`, `markdown`, `text`, `badge`, `progress`,
    `kbd`, `split`, …) stay on this reading; only `chart`, which drew an
    extension's own content, went (decision 26).

28. **Extensions are installed and allowed in the settings window, by a
    press, never at launch.** As asked: 「設定画面に拡張機能
    一覧とか出すべきだし、起動時に勝手にはいるより設定画面で明示的に
    インストールするほうがいいな。いきなりallow ? みたいなの来ても困る」.
    A declared `[extensions."owner/repo"] version` had been installed at
    DevHub's start, and its first activation asked "Allow …?" in the quick
    pick, out of nowhere; dismissed unseen, the extension never ran and its
    page never appeared, with nothing to say why. So `settings.toml` stays
    the declaration, and DevHub's start installs nothing and asks nothing:
    Settings ▸ Extensions lists every declared extension with its state
    (not installed, not allowed, running, failed, an update), and its
    Install shows what the version asks for, part by part, with Allow,
    which records the approval in the lock as the quick pick's answer did.
    An installed version not allowed is not configured and does not run.
    A `show_page` of such an extension says so and opens that screen; the
    menu's Settings… is the one quiet hint. This replaces the approval
    asked at the first activation (decision 1's "ask once per version") and
    the install at start; the lock, the immutable-release check and the
    attestation (decision 19) are unchanged.

29. **An extension follows a `devhub:` link as DevHub's chips do.** As
    asked: 「review-relayの「送り先」みたいな
    ところは他と同じpill styleのリンクにしてほしい」. The Review page drew
    the Agent its review goes to as a pill like DevHub's `devhub:` link
    chip, but its frame could not follow it, so the pill was a dead click.
    The API gains `links.open(url)`, one generic call into DevHub's own link
    opener (`openDevhubUrl`), rather than an Agent-specific reveal: a link
    an extension follows goes where a chip goes, a closed Agent reopened,
    one that leads nowhere said as the same `link_unavailable` notice. Only
    `devhub:` links: the web is `browser.open`'s. It is a capability of its
    own, `links.open`, since `links` is the one file-link holder's and
    reusing it would make every extension that opens a link that holder;
    and host-sensitive, since a reopen resumes an Agent's session, and the
    Agents are the Mac's. Settings ▸ Extensions lists it at Allow.

30. **An extension has the person pick an element in DevHub's browser.**
    As asked: 「devhub: ブラウザ内で要素を
    選択してコメントできる機能をreview-relayに実装してほしい。これは
    contribution pointをdevhubに実装する必要がある」. DevHub's browser
    already let the person pick an element and send a comment on it to the
    Agent (its drawer, `browser.md`'s "Comments on a page"); the Review
    extension's comments on the code went in a review of their own, so a
    review could not say "and this button". Picking is drawn in UI DevHub
    manages — the browser, Chromium's highlight, the drawer — so by
    decision 26 it is DevHub's to offer, and the comment, drawn in the
    extension's own frame, is the extension's. The API gains
    `browser.pickElement(workspace)`: the drawer's own picker (one
    mechanism, not a second one), for one click, answering what finds the
    element (the page's URL and title, a selector, an XPath, the tag, its
    text, its box) or nothing when the person ends picking without one.
    It is a capability of its own, `browser.pick`, listed at Allow, and
    host-sensitive, since it reads the person's pages; nothing of a page
    goes without the person's click — no read, no script, no picture
    (pictures go to an Agent only with DevHub's own comments, and an
    extension's message is text) — and nothing of a secret container's tab
    goes at all. The extension's comment is not added to DevHub's drawer
    nor pinned: the drawer and its pins are DevHub's own comments, and the
    same comment in two lists would be one fact in two places, sent twice.
    The drawer only says, while picking, for which extension. No
    `apiVersion` change: a member and a capability added break no
    extension, and one that declares `browser.pick` is refused by an older
    DevHub at install, as `links.open` was.

31. **An extension starts when it is used; the person decides what is
    shown; DevHub's start compares the settings with what is installed.**
    As asked (2026-12-07): activation is lazy by default, the
    extension side has no `when`, a page's visibility is the person's
    per-extension setting, and the start checks the declared extensions as
    lazy.nvim does. Four changes, one reason each: - **Lazy by default.** An extension starts the first time its page is
    opened (its tab clicked, `show_page:<owner/repo>`) or one of its
    commands runs (a palette entry, an Editor extension's ex command, a
    `command.task` entry). Those were the manifest's `page` and `command`
    events, which every extension listed; they are implied now, and
    listing them is refused at install with a sentence saying to remove
    them, no shim. `activation` lists only what must start an extension
    earlier (`startup`, `language:<id>`): activation is a tool for the
    cost of starting, not for deciding what is shown. A right-area tab
    that has never been in front no longer starts its `ui` part.
    `apiVersion` 3: every manifest written for API 2 listed the implied
    events, so it is refused either way, and "written for API 2" says
    the fix in one sentence. - **No `when` on the extension side.** `files` (file kinds),
    `page.when` and a palette entry's `when` are removed with the machine
    host's file-kind tracker and key scanner, the `host/files` wire and
    main's facts. Visibility is the person's choice; scanning a
    Workspace's tree for globs and keys is heavy (a walk and a watch of
    every directory in every Workspace) for a tab; and "the current
    file", the other condition one would add, is ambiguous in DevHub (the
    Editor's buffer, the browser's page, the Agent's diff). A manifest
    carrying them is refused naming the fix. A `command.task` entry's
    `when: { taskHas }` stays: it says which task an action applies to,
    as a context menu's entry does, and reads no file. - **A page's presence is the person's setting**, `[extensions."o/r"]
page = "always" | "on_demand"` (absent: `always`, so no tab
    vanishes). `always`: the tab is always in the right area, the
    extension still starting at the first open. `on_demand`: no tab
    until `show_page:<owner/repo>` opens it, then a tab with a close
    button and the command `close_page:<owner/repo>` (bindable, in the
    palette). This changes decision 13 for `on_demand` pages only: an
    `always` page is still an activity-bar view with no close. An Editor
    page is a buffer already, shown by its command and closed as a
    window, so `page` on an extension whose page is placed in the Editor
    (or that has no page) is refused as a settings diagnostic. - **The start checks the settings against what is installed**, as
    lazy.nvim does: a declared, enabled extension that is not installed,
    installed at another tag, or installed and not allowed opens
    Settings ▸ Extensions at DevHub's start, those listed first with why
    ("not installed", "v0.7.0 → v0.9.0", "not allowed", in the UI's
    language) and one **Install / update all**, which runs them in order
    (install, then allow) with each one's progress and result in place.
    Nothing installs or is allowed without that press; each row's own
    Install and Allow stay (decision 28's explicit press). Installed
    extensions the settings do not name are listed as "not in settings"
    and do not open the window. It is level-triggered: closed with
    mismatches left, the window opens again at the next start.

32. **`startup` and `language:<id>` start every part they name, and an
    Editor page opens beside the buffer.** Two corrections of how decision
    31 was built, found using copilot.devhub and swagger-viewer.devhub
    (2026-12-07):
    - **What starts a part earlier starts the `ui` part too.** Decision 31
      kept `startup` and `language:<id>` for what must start before it is
      used, and the manifest says `startup` is every part; but the broker
      ran `startup` only when a Workspace's host connected, which a `ui`
      part never waits for, and nothing sent `language:<id>`. Copilot's
      `["startup"]` started nothing until its page was opened or a command
      ran, so its part missed the server's first status. Now `startup`
      starts each `ui` part that declares it when main's configuration
      reaches the broker (DevHub's start; a `ui` part is DevHub's, not a
      Workspace's) and each `machine` and `toolchain` part when its host
      connects, as before. `language:<id>` is sent by the Editor page for
      each language it has a file buffer of, once per port to the UI
      host: the `ui` part starts at once, and a Workspace's part in its
      host, now or when the host connects (a page may say a language
      before its host is up; that is not a failure). The lazy default
      (first page open, first command) is unchanged, and no manifest
      changes: no `apiVersion` change.
    - **An Editor page opens beside the current window**, in a split right
      of it that the current window keeps the keys beside, as the
      Markdown preview does, not in a split at the far left that takes
      the keys. A page in the Editor is mostly about the buffer being
      edited (Swagger previews it; Copilot's status is the Editor's), so
      it goes where a preview goes; a window of the tab page already
      showing it is used, and nothing moves. It is the behaviour of every
      Editor page (`show_page:<owner/repo>`, an Editor extension's
      `:{Ex}`), not an API option: one way to open a page is simpler to
      learn than a choice each extension makes, and an extension that
      wants the keys in its page has no case yet. No `apiVersion` change.

33. **A form in a web frame fires its `submit`, and is sent nowhere**
    (2026-12-22). A frame's sandbox had no `allow-forms`, so Chromium
    fired no `submit` in it: an extension that handles the event in its
    script, as any web page does, had a form whose button and `<CR>` did
    nothing, with the reason on a console nobody reads. Two ways were
    open: leave the sandbox and say the refusal where the extension's log
    is, or allow the event. The sandbox flag guards against a form being
    sent somewhere, and in a web frame that is not the sandbox's to guard:
    every file of a frame carries DevHub's own policy, which has
    `form-action 'none'`, so with `allow-forms` the event fires for the
    script and no form is sent, not to the network and not to the frame's
    own origin. So it is allowed: the ordinary way to write a form works,
    and nothing more can leave the frame than before. An HTML preview in a
    conversation is not an extension's page: what it shows was written by
    a model, no script of it runs that could handle the event, and its
    sandbox keeps no permission at all. No `apiVersion` change: what an
    extension has keeps working; one that handles `submit` needs a DevHub
    that has this.

34. **An extension's frame has DevHub's own parts, as a sheet and a script**
    (2026-12-22). A web frame had the theme's colours and nothing to draw
    with, so each extension drew its own buttons, menus and trees, in
    another language than DevHub's and with no keys or motion. Three forms
    were weighed. A stylesheet alone gives the looks and leaves each page to
    write the keys of a tree, the focus of a menu and the placement of a
    popover again, which is most of what makes a part feel right. DevHub's
    React components would tie every extension to a framework and to its
    version. So: the sheet, and a script that needs no framework, acting on
    ARIA roles and offering the few parts that are more than a class as
    elements. Menus, popovers and dialogs are the platform's (`popover`,
    `<dialog>`), which open, place and close themselves. Neither file is
    written by hand: both are built from DevHub's own sheets and components,
    so there is no second design to keep alike. A frame takes them by
    linking them, from its own origin, and its policy and sandbox are what
    they were. A page asks a question through `ctx.ui`, which DevHub draws,
    and not through a part.

35. **An extension hears that Agents changed, and asks again**
    (2026-12-22). A page that offers Agents to send to could only poll
    `agents.list` or show who was there when it opened. `agents.onDidChange`
    says the Workspace alone, not its Agents: `list` and `beside` stay the
    one answer, with their own check of what a part may reach. It is told
    when either would answer something else, not when an Agent works or
    stops, which neither says. No `apiVersion` change: what an extension has
    keeps working; one that subscribes needs a DevHub that has this.
