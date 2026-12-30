# The Editor's extensions: decision records

Why `docs/language-servers.md`, `docs/extensions.md` and `docs/copilot.md`
are as they are. How a record is kept: [README](../README.md#decision-records).

## Decisions 1–25

The design's open questions, as answered. Recorded in the specification from
2026-11-29 (`fcbaec42`, decisions 1–12) to 2026-12-05 (`9b5468a0`, decision 25),
as its section "Decisions"; moved here on 2026-12-05. A decision's number is how
commits and other documents name it.

1. **The trust model.** Trust what the person names and pins by sha256;
   Node's flags guard `machine` and `toolchain` parts against accidents
   and are called a seat belt, not a sandbox; ask once per version. `ui` parts
   and pages are sandboxed for real
   ([Permissions](../extensions.md#permissions-capabilities-the-broker)).
   _The asking became Allow in the settings window (decision 28)._
2. **Third-party credentials, and Copilot.** A third-party server that writes
   its own credential file is accepted: the one stated exception to "keys only
   in the secret store". Copilot's server is in the `ui` role, since its README
   asks only for text document sync. Why that role comes first, what one that
   must run remotely does, and why DevHub has no generic secret sync:
   [Third-party credentials](../extensions.md#third-party-credentials).
3. **The docker extension uses the machine's Docker**: a `machine` part,
   the Docker beside the Workspace's files.
4. **A page about DevHub as a whole** is a `page` buffer in whichever
   Editor opens it. _Since overturned: a page is a pane
   ([layout.md](layout.md))._
5. **Pinned versions**: a tag and a sha256 lock, an update by a press. _Nothing
   is bundled any more (decision 18)._
6. **Repositories: one per extension** (`statiolake/docker.devhub`,
   `statiolake/copilot.devhub`), not a shared repository with `vscode/` and
   `devhub/` directories: the VS Code and DevHub versions are far apart, and no
   code sharing between them is forced. The exceptions are those whose logic
   core is shared: Pahcer, `statiolake/pahcer-ui` (renamed from
   `vscode-pahcer-ui`) holding `core/`, `vscode/` and `devhub/`, and Review,
   `statiolake/review-relay` (decision 11). Code shared among DevHub extensions
   belongs in DevHub, as [the standard
   library](../extensions.md#the-standard-library). `docker-container.devhub` is
   archived.
7. **The Editor's defaults follow stock Neovim**: `editor.autocomplete` is off
   by default, as Neovim's `'autocomplete'` is, where this decision first had it
   on, as VS Code's habit.
8. **Every role may read the `ui` side**, unlike VS Code. What that opens is met
   by [the broker](../extensions.md#the-broker): capabilities per extension and
   per host, a remote part less trusted than the Mac, and a log of every call.
9. **WASM** is not the main extension runtime now; the API stays
   capability-based and message-passing only so that a WASM part kind can
   be added later without an API change, and WASM modules inside a part
   are allowed now ([WASM](../extensions.md#wasm-not-now-but-not-precluded)).
10. **The Review tab is the first extension carved out**, before Pahcer, on code
    views DevHub draws ([Code in a page](../extensions.md#code-in-a-page)): an
    extension never bundles Monaco. The in-tree tab went once it was replaced.
11. **The Review extension lives in `statiolake/review-relay`**, the one home of
    Review Relay: its Go core and every front-end (the viewer, VS Code, Neovim,
    DevHub's), released from one tag ([review.md](../review.md)).
    `review-relay-ui.devhub` is archived.
12. **Review's keys in the file lie over read-only Vim**, and a few override
    Vim's in that view ([review.md](../review.md)).

13. **Extension pages are an activity bar, with no "close"**, in the right area,
    and only an Editor extension may stand in the Editor. _Overturned: a page is
    a pane, closed as one ([layout.md](layout.md))._ **No default keys**, which
    stands: an extension declares no chord, and a page is a command
    (`show_page:<owner/repo>`) the person binds. `q` in a page is the page's own
    key: a page holds no text to record a macro in.

14. **The LSP client: official wire, DevHub's own client** (Neovim's shape, not
    coc.nvim's). The framing, JSON-RPC and the protocol's types are Microsoft's
    official `vscode-jsonrpc` and `vscode-languageserver-protocol`, bundled into
    the host (official packages are allowed; unofficial ones are not).
    Everything above them — sync, capabilities, restarts, path mapping, the
    core's `FeatureAnswer` — is DevHub's. `vscode-languageclient` is not ported:
    it is shaped by VS Code's API, which DevHub does not run, and coc.nvim's
    port shows the cost of following it. What coc.nvim's language extensions did
    need, such as rust-analyzer's `expandMacro` and clangd's header switch, is
    given instead: [a part talks to its own
    servers](../language-servers.md#a-part-talks-to-its-own-servers).

15. **The Editor's `:` is the Editor's own; extensions are reached from the
    palette** (`Cmd+:`). The Editor is one component of DevHub, not its centre,
    so its ex commands stay closed over the Editor (`:lsp` stays). An
    extension's commands and its management are palette entries
    ([Commands](../extensions.md#commands)), in place of a `:Name` of each
    extension's own; only an Editor extension may add an ex command.

16. **Hosts always up, the heavy things follow the Workspace's activity.**
    ([Hosts always
    up](../extensions.md#hosts-always-up-the-heavy-things-follow-activity)). A
    host alone is small. A server initializing again on return is fine; a
    connection that is cut and never comes back is not. This replaces the
    "Start" rule (first buffer of a configured language) and "one minute after
    the last document closes" as the reason a server stops.
17. **`@devhub/api` is published to npm as types only**, by CI with trusted
    publishing, so that building an extension needs no commit of DevHub's and no
    secret. _Since overturned: an extension takes the package at a commit of the
    public mirror ([What an extension
    is](../extensions.md#what-an-extension-is))._
18. **Extensions are never bundled with DevHub**, Review included: there is one
    install path ([Packaging, versions,
    updates](../extensions.md#packaging-versions-updates)), and none is loaded
    without the person's lock or granted its capabilities without Allow. This
    replaces the bundled extensions of decision 5 and of the install as first
    built, and the earlier plan "DevHub pins and bundles Review" (decision 11).
19. **Extensions install only from immutable releases**, verified against the
    release attestation
    ([Packaging](../extensions.md#packaging-versions-updates)). No escape
    setting: turning on immutability is a free repository setting, and a fork
    made to try a change can turn it on too and cut its own release, so local
    development does not need DevHub to install a mutable one.
20. **Language servers installable like Neovim's Mason**, from mason-registry
    ([Language servers from
    mason-registry](../language-servers.md#language-servers-from-mason-registry),
    for 21, 22 and 25 too). The server's place may have no internet, so DevHub
    downloads on this machine and delivers.

21. **mason-registry follows its latest release**, not a date pinned in DevHub.
    The supply-chain risk of trusting the registry's latest data is accepted:
    packages stay pinned by `version` and the sha256 lock, so updating one is
    still an explicit version change.

22. **DevHub delivers Python as it delivers Node**, for mason's `pkg:pypi`
    packages. pip runs on this machine, for the place's wheels, and a native
    build for another target is refused, saying so.

23. **A Workspace's settings layer**: its `.vscode/settings.json` and
    `.devhub/editor-settings.toml`, for every server and extension ([The
    settings tree](../language-servers.md#the-settings-tree)). DevHub itself
    honours only the simple interpreter settings; the rest is the extension's,
    which may resolve a server's command before it starts.
24. **The settings tree has a user layer, and the servers' settings live only
    there and below.** `settings.toml` says how a server is run,
    `editor-settings.toml` what it is told, so a server's `settings` in
    `[editor.language_servers.<name>]` is gone. This supersedes decision 23's
    "the server's own `settings` on top".
25. **mason's `pkg:golang` packages are built with the place's own `go`.** A Go
    language server runs only where Go is used, so DevHub does not provide Go,
    and a place with none cannot have the package, saying so.

## Decisions from 26

Recorded here directly, from 2026-12-06.

26. **DevHub ships only the contribution points that must blend into the
    UI DevHub manages.** As asked: 「devhub側で共通部品として
    用意するのはdevhub側が管理するUIの中に溶け込ませる必要があるcontribution
    pointのみです。（e.g. サイドバー、コンテキストメニュー、devhub側の機能の
    呼び出し、エディタコンポーネントを丸ごと取り込むなど）」. What an
    extension draws inside its own area — a chart, for one — is its own
    business ([The API](../extensions.md#the-api)). This removes the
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

28. **Extensions are installed and allowed in the settings window, by a press,
    never at launch.** As asked: 「設定画面に拡張機能一覧とか出すべきだし、起動
    時に勝手にはいるより設定画面で明示的にインストールするほうがいいな。いきな
    りallow ? みたいなの来ても困る」. A declared
    `[extensions."owner/repo"] version` had been installed at DevHub's start,
    and its first activation asked "Allow …?" in the quick pick, out of nowhere;
    dismissed unseen, the extension never ran and its page never appeared, with
    nothing to say why. So DevHub's start installs nothing and asks nothing
    ([Packaging](../extensions.md#packaging-versions-updates)). This replaces
    the approval asked at the first activation (decision 1's "ask once per
    version") and the install at start; the lock, the immutable-release check
    and the attestation (decision 19) are unchanged.

29. **An extension follows a `devhub:` link as DevHub's chips do.** As asked:
    「review-relayの「送り先」みたいなところは他と同じpill styleのリンクにしてほ
    しい」. The Review page drew the Agent its review goes to as a pill like
    DevHub's `devhub:` link chip, but its frame could not follow it, so the pill
    was a dead click. The API gains `links.open` ([Agents, links and the
    Editor's open](../extensions.md#agents-links-and-the-editors-open)), one
    generic call into DevHub's own link opener rather than an Agent-specific
    reveal, so a link an extension follows goes where a chip goes. It is a
    capability of its own, `links.open`, since `links` is the one file-link
    holder's and reusing it would make every extension that opens a link that
    holder; and host-sensitive, since a reopen resumes an Agent's session, and
    the Agents are the Mac's.

30. **An extension has the person pick an element in DevHub's browser.** As
    asked: 「devhub: ブラウザ内で要素を選択してコメントできる機能
    をreview-relayに実装してほしい。これは contribution pointをdevhubに実装する
    必要がある」. DevHub's browser already let the person pick an element and
    send a comment on it to the Agent (its drawer, `browser.md`'s "Comments on a
    page"); the Review extension's comments on the code went in a review of
    their own, so a review could not say "and this button". Picking is drawn in
    UI DevHub manages — the browser, Chromium's highlight, the drawer — so by
    decision 26 it is DevHub's to offer, and the comment, drawn in the
    extension's own frame, is the extension's. The API gains
    `browser.pickElement` ([browser.md](../browser.md), "For an extension"): the
    drawer's own picker, not a second one. It is a capability of its own,
    `browser.pick`, and host-sensitive, since it reads the person's pages:
    nothing of a page goes without the person's click, and nothing of a secret
    container's tab goes at all. The extension's comment is not added to
    DevHub's drawer nor pinned: the drawer and its pins are DevHub's own
    comments, and the same comment in two lists would be one fact in two places,
    sent twice. No `apiVersion` change, for a member and a capability added
    break no extension (nor for 32, 33 and 35).

31. **An extension starts when it is used; the person decides what is shown;
    DevHub's start compares the settings with what is installed** (2026-12-07):
    - **Lazy by default.** The manifest's `page` and `command` events, which
      every extension listed, are implied, and listing them is refused:
      activation is a tool for the cost of starting, not for deciding what is
      shown ([Activation](../extensions.md#activation-and-processes)).
    - **No `when` on the extension side.** `files` (file kinds), `page.when` and
      a palette entry's `when` are removed with the machine host's file-kind
      tracker and key scanner, for the reasons in [What is shown is the
      person's](../extensions.md#what-is-shown-is-the-persons).
    - **A page's presence is the person's setting**, the key `page` of
      `[extensions."o/r"]`: a tab always in the right area, or one that
      comes with `show_page` and closes. _Since overturned: a page is a pane,
      there while it is open ([layout.md](layout.md)), and the setting is
      refused._
    - **The start checks the settings against what is installed**, as lazy.nvim
      does ([Packaging](../extensions.md#packaging-versions-updates)). Nothing
      installs or is allowed without a press (decision 28).

32. **`startup` and `language:<id>` start every part they name, and an
    Editor page opens beside the buffer.** Two corrections of how decision
    31 was built, found using copilot.devhub and swagger-viewer.devhub
    (2026-12-07):
    - **What starts a part earlier starts the `ui` part too**
      ([Activation](../extensions.md#activation-and-processes)). `startup` ran
      only when a Workspace's host connected, which a `ui` part never waits for,
      and nothing sent `language:<id>`: Copilot's `["startup"]` started nothing
      until its page was opened, so its part missed the server's first status.
    - **An Editor page opens beside the current window**, as the Markdown
      preview does, not at the far left with the keys, and every one the same
      way: one way to open a page is simpler to learn than a choice each
      extension makes. _Since overturned: a page opens as a pane right of the
      focused one, with the keys ([layout.md](layout.md))._

33. **A form in a web frame fires its `submit`, and is sent nowhere**
    (2026-12-22). A frame's sandbox had no `allow-forms`, so Chromium fired no
    `submit` in it: an extension that handles the event in its script, as any
    web page does, had a form whose button and `<CR>` did nothing, with the
    reason on a console nobody reads. Two ways were open: leave the sandbox and
    say the refusal where the extension's log is, or allow the event. The
    sandbox flag guards against a form being sent somewhere, and in a web frame
    that is not the sandbox's to guard: every file of a frame carries DevHub's
    own policy, which has `form-action 'none'`, so with `allow-forms` the event
    fires for the script and no form is sent, not to the network and not to the
    frame's own origin (measured in Chrome, by a button and by `<CR>` in a
    field). So it is allowed: the ordinary way to write a form works, and
    nothing more can leave the frame than before. An HTML preview in a
    conversation is not an extension's page: what it shows was written by a
    model, no script of it runs that could handle the event, and its sandbox
    keeps no permission at all.

34. **An extension's frame has DevHub's own parts, as a sheet and a script**
    (2026-12-22). A web frame had the theme's colours and nothing to draw with,
    so each extension drew its own buttons, menus and trees, in another language
    than DevHub's and with no keys or motion. Three forms were weighed. A
    stylesheet alone gives the looks and leaves each page to write the keys of a
    tree, the focus of a menu and the placement of a popover again, which is
    most of what makes a part feel right. DevHub's React components would tie
    every extension to a framework and to its version. So: the sheet, and a
    script that needs no framework, acting on ARIA roles and offering the few
    parts that are more than a class as elements. Menus, popovers and dialogs
    are the platform's (`popover`, `<dialog>`), which open, place and close
    themselves. Both are built from DevHub's own sheets and components, so there
    is no second design to keep alike ([The UI
    parts](../extensions.md#the-ui-parts)).

35. **An extension hears that Agents changed, and asks again** (2026-12-22). A
    page that offers Agents to send to could only poll `agents.list` or show who
    was there when it opened. `agents.onDidChange` says only that the answer
    would differ: `list` and `beside` stay the one answer, with their own check
    of what a part may reach ([Agents, links and the Editor's
    open](../extensions.md#agents-links-and-the-editors-open)).
