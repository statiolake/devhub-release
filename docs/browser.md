# The browser: a tab per pane, signed in once, driven by Agents

DevHub's Agents need a browser that is signed in where the person is signed
in: a staging console behind SSO, a dashboard, a GitHub page that needs a
session. DevHub has one of its own, built in rather than driving the
person's Chrome:

- the person signs in inside DevHub's browser **once**, and the session is
  kept in DevHub's own profile;
- Agents drive that same browser and so see the same sessions — when the
  person has switched Agents' access on;
- the person watches what an Agent does as it does it, and can **take over**
  (a sign-in, 2FA, a captcha) and **hand back**.

The principles it keeps: DevHub never knows an individual plugin or MCP and
runs only what it carries; the person's input comes first, and nothing is
mouse-only; no compatibility shims; every decision has a stated meaning.

## The decisions, in one table

| Question            | Decision                                                                                                                                                                                                                                                                                                                                                                                                                                                                  | Why                                                                                                                                               |
| ------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------- |
| Where it lives      | Each tab is a **pane** of its Workspace's tree, beside its terminals and Agents                                                                                                                                                                                                                                                                                                                                                                                           | One place for what is beside an Agent: its Workspace's terminal and its Workspace's browser, as the Orchestrator screen has グラフ and ターミナル |
| Whose               | **One browser per Workspace**, shared by its Agents, as its terminal is                                                                                                                                                                                                                                                                                                                                                                                                   | The Agents of a Workspace work on one thing; the person looks at one browser beside any of them                                                   |
| Profile             | **One** persistent partition, `persist:devhub-browser`, per DevHub profile                                                                                                                                                                                                                                                                                                                                                                                                | "Sign in once" is the requirement; a Workspace is a transient worktree                                                                            |
| Containers          | A tab lives in a **container**. **Secret containers** 1, 2, 3 … (`Cmd+Shift+N` opens the next free one) are each an in-memory profile of their own, shared by every tab in them and by popups, gone with the container's last tab: sign in as different accounts side by side. The **full-session container** (0) is the kept profile above. New tabs (`Cmd+T`) open in the front tab's container (the full session beside a folder's local files: **A local HTML file**) | Several accounts at once; testing a sign-in flow from scratch                                                                                     |
| Which are on        | One **mode** per Workspace, for Agents only: **Full**, **Secret Only** or **Off** (three choices in the status bar, below). `[browser] mode = "full" \| "secret" \| "off"` (default **off**) is what a new Workspace starts in. The person may always open any container                                                                                                                                                                                                  | The kept profile holds the person's real sign-ins: an Agent gets it only when the person says                                                     |
| Agents' access      | **Each Workspace starts at `[browser] mode`** (default Off) whenever DevHub starts, one mode per Workspace, kept nowhere (the status bar's three choices while a browser pane has the keys; and the command line's)                                                                                                                                                                                                                                                       | Nothing drives the person's signed-in browser until they say so                                                                                   |
| Off                 | Stops Agents at once and **touches no tab**: pages, sessions, incognito tabs stay as they are; the person goes on using them                                                                                                                                                                                                                                                                                                                                              | Off is an emergency brake for Agents, not a shutdown                                                                                              |
| How Agents drive it | **`devhub --tell browser <verb>`**: Playwright MCP's tools by name and argument, and **a CDP endpoint** for Playwright itself on this Mac                                                                                                                                                                                                                                                                                                                                 | An Agent that knows Playwright MCP knows the verbs; one that wants Playwright has it                                                              |
| Scripting           | **`devhub --tell browser run <script.js\|->`**: a subset of Playwright's `page`/`locator` API, run in DevHub in a worker of its own with no Node in reach, through the same gateway                                                                                                                                                                                                                                                                                       | A flow of many steps in one command, here and from a host, in an API Agents already know                                                          |
| Waiting             | **None of its own**: a verb does what it says when it is called; `wait-for` is the explicit wait                                                                                                                                                                                                                                                                                                                                                                          | The person's words: implicit waits make an action not do what was asked                                                                           |
| Stability           | **The connection**: one debugger attachment per tab, kept; a hidden tab, a tab no pane shows and an unselected Workspace are driven the same                                                                                                                                                                                                                                                                                                                              | That is what being inside Electron buys                                                                                                           |
| The OS focus        | **Never taken for an Agent**: driving, a tab opened or brought to the front, a popup, the Agent's cursor leave DevHub where it is among the person's apps; the page still behaves as the focused one                                                                                                                                                                                                                                                                      | The person's apps are theirs: nothing of the browser raises DevHub (**Never in the person's way**)                                                |
| CDP exposure        | **Never** `remote-debugging-port`; a browser-level endpoint DevHub synthesises over each tab's debugger, through an allowlist                                                                                                                                                                                                                                                                                                                                             | A page's own debugger reaches DevHub's UI and quits the app (below)                                                                               |
| Remote Agents       | The CLI over the control socket already forwarded; CDP refused                                                                                                                                                                                                                                                                                                                                                                                                            | A TCP port on a shared host is anyone's on it                                                                                                     |
| Comments on a page  | The person **picks elements** of the page in front (Chromium's own picker, `Cmd+Shift+C`), writes a comment on each in a **drawer under the toolbar**, and **Send** delivers them as **one message** to the Workspace's Agent, a picture of each element attached; numbered **pins** over the page mark them. Nothing of it is in the page                                                                                                                                | "Make this button's padding tighter", with what finds the button, said once                                                                       |
| Cookies from Chrome | **Imported by the person only**, once in a while: the command line's **Import Cookies from Chrome or Edge…** reads one profile of Google Chrome or Microsoft Edge on this Mac or Linux machine, and the person picks the sites (banking, mail and sign-in sites start unchecked) to set into the full session                                                                                                                                                             | "Sign in once" without signing in again; Agents never bring the person's own browser in                                                           |
| Who acts            | **The person takes over explicitly**: an operated page takes none of their input; only the take-over (the button, `Cmd+Q Cmd+T`) hands it to them                                                                                                                                                                                                                                                                                                                         | A stray click or scroll never interrupts an Agent                                                                                                 |

## Where it lives: a browser view in a pane

A **browser view** is a pane of the Workspace's one layout tree
([decisions/layout.md](decisions/layout.md)), as its terminals and Agents
are: placed, split, moved, zoomed and closed by the same pane commands. The
Workspace's web tabs are inside it: every view lists them all in its strip
and shows one. A web tab is not owned by a view: it lives in its
Workspace's browser, and two views showing one web tab in the tab on screen
draw it at one — the one that took it last — with the other a dimmed
placeholder that takes it back when pressed. Closing a view leaves its web
tabs; closing a web tab (the strip's cross, `Cmd+W` in it, an Agent's
`tabs close`) leaves the view showing another, and the view goes with the
last web tab. Its rules:

- **The strip**: each web tab by its title, with its container's mark when
  it is not the full session; the one shown is marked. A press shows that
  web tab in this view (`devhub pane switch <pane> <web tab id>`). Under it
  the toolbar of the web tab shown — Back, Forward, Reload, the address,
  who has the browser, a new tab (`Cmd+T`), what Agents may do and close —
  and under that the page.
- **A web tab comes forward for the person inside a view**: a link, a new
  tab, `show_browser`, an Agent asking the person (`browser ask`), the
  person's press in its page. Where is the tree's one rule
  (`TreeLayout.show`): the pane showing it, else the browser view of the
  tab on screen (the one with the keys, else the one used last), else a
  new view right of the pane with the keys. A second view is made only on
  purpose: a split, or the picker. An Agent merely driving does not: the person's layout is theirs.
- **Each tab keeps its id across a restart** (`browser.json`), so the panes
  showing it find it again. The kept tabs are opened again by the browser
  itself as it is made (`WorkspaceBrowserImpl.reopen`), one after another,
  each at its own place in the strip. Nothing else waits for them: a link
  clicked while no view was open (from the Orchestrator's screen) makes the
  browser and opens at once, in front, its tab after the kept ones — not
  after every kept page has committed — unless a kept tab already shows the
  page, which it then is.
- **Back and Forward: whose history** is said in one place
  (`historyOwner`, `main/shell/historyKeys.ts`). In a browser view — its
  page, and its own chrome (the address, the strip, the toolbar) — they are
  the web tab's own history, by every way of asking: the toolbar's
  buttons, the platform's keys, the mouse's side buttons over the page, the
  trackpad's swipe on macOS. All of them call one function
  (`BrowserHost.history` / `walk`); a tab with nowhere to go back to stays
  where it is, and never falls through to the window's history. The
  window's places — a Workspace and the tab of its tree on screen, never
  the panes of one tab (`NavigationPlace`, `model/appModel.ts`) — are walked by
  the same inputs in the app's own regions, by the title bar's arrows, and
  from anywhere by `Cmd+Q ,` / `Cmd+Q .`. An arrow is enabled exactly when
  pressing it changes the place on screen, and every press does
  (`AppModel.samePlace`; `test/app/history-back.mjs` presses the real
  buttons). A page opened beside another in the same tab (a file from a
  terminal) is not a place: what was there is still on screen.
- **The keys of a browser view are its page's.** The keyboard placed on a
  view lands in the page (`shell/window/keyboard.ts`), from wherever in
  the view it was, except an address being typed in; a blank tab's address
  is the view's home. A page not on screen yet (a link opened in a new tab,
  a view gone to another of its tabs) takes the keys as it comes on screen.
  The toolbar's Back, Forward, Reload and Stop, an address entered or left
  with `Esc`, and a tab closed hand the keys back to the page, so the next
  key is the page's.
- **A view going to another of its tabs does not flicker.** Main lays
  every page in one pass (`TabViews.lay`): the page that comes is shown at
  its slot first, and the one that was there is hidden in the same pass.
  A page not seen keeps the size it was last laid at, so it comes at the
  view's size; a view is never laid where no slot of the document is, so
  no page shows in the status bar's band (#243).

The regions: the pane's own region (`page`, `BrowserPage.tsx`) draws its
toolbar, the browser's notes and the comments drawer, and leaves its page
slot (`.browser-page-slot`) empty; the tab's view is laid over that slot by
main.

**A tab is a view.** Each tab's page is a `WebContentsView` of main's,
attached to the window's `contentView` over the document
(`main/browser/tabViews.ts`), in the tab's partition, as VS Code lays its
webviews. The window's document holds no `<webview>` (its `webviewTag` is
off) and can make no page. The rules, held by `test/browser`:

- (a) a view is made with DevHub's preferences (`pagePolicy.ts`:
  sandboxed, isolated, no Node, no preload, `focusOnNavigation` off), in
  its container's partition, and ended with its tab, never before;
- (b) where it is: the document says where each page is seen
  (`browserPlaces`, `shell/pageHost/browserPlaces.ts`): each shown browser
  pane's slot, measured in one animation frame however many things moved
  (a `ResizeObserver` on the slots, the window's resize, and a
  `MutationObserver` on what puts a region away or lifts the Sidebar), and
  sent only when it changed. Main scales it by the document's zoom and lays
  every view in that one pass. Nothing polls;
- (c) a page not seen is hidden (`setVisible(false)`): it draws no frames.
  One an Agent works on (`agentHold.ts`) must keep drawing — a hidden view
  draws nothing (measured: no `requestAnimationFrame`, and CDP's
  screenshot never comes) — so it is **parked**: moved into a window of
  its own off the screen (frameless, never focused, not in the taskbar,
  shown inactive), where it draws at its rate and is driven as on screen
  (measured: frames, `capturePage` and CDP's screenshot all come). It goes
  back to DevHub's window when it is seen again. On macOS the view is only
  hidden, the throttling off (to verify there);
- (d) its `before-input-event` feeds the chord router;
- (e) the tab's session, debugger, `capturePage`, downloads, permissions,
  find, zoom, devtools, context menu, audio and a crashed page's reload are
  the view's web contents';
- (f) a `window.open` with features opens a small window of DevHub's that
  keeps its opener; every other open is a new tab, beside its opener,
  without one (`setWindowOpenHandler`).

A new tab is made at once (`make`, the one place): its view, then the page
it is for loaded in it. It is the person's tab at once — in the strip, in
front when it was opened so, its address the page it is loading — so a
link clicked is on screen at once, never after its server's first byte
(#330). It is handed to Agents — their lists, the CDP endpoint, the CLI —
only once that page has committed, or its load ended without
(`loadFirst`): a debugger attached while the first page loads crashed it
every few tabs (measured when tabs were `<webview>` guests; kept until
measured otherwise), so no debugger of DevHub's own (the comments' picker)
touches it either. A first page that does not commit in 15 s is stopped,
and the tab is there with that as its problem. The window's document
starting over (a reload, a crash) leaves every tab as it was: the views are
main's.

**The keys.** A document cannot focus a native view, so the keyboard placed
on a browser page is asked of main (`focusBrowserPage`), which focuses the
view only while DevHub's window may take the keys, and says which page
holds them (`browserPageFocus`). A page hidden while it holds them hands
them back to the document, as the window's own focus does. Keys held while
the keyboard moves (`HeldKeys`) are replayed to the focused page. One rule
says who holds the keys: **where the document puts its focus**, and main
follows it. The document focusing one of its own elements (the command
line or the status bar, reached from a page that holds the keys) asks main
for the keys (`documentTookKeys`); its focus going back to a browser pane's
bare region, which holds nothing (the line closed with `Esc`), puts them in
that pane's page again. So the rule holds the other way too: a page that
takes the keys (pressed, or placed) takes the document's focus to its
pane's bare region (`browserPageFocused`). Left where it was, the element
the person was in before (the Sidebar's row) still looked as if it had the
keys, and the line opened from the page gave them back to that as it
closed, not to the page. The line closes as it always has: `Esc` is its
normal mode, a second `Esc` there closes it (`docs/keybindings.md`, "The
command line"), whatever had the keys. This is read from every `focus()` the document
makes (`shell/window/keyboard.ts`), not from its `focus` events: a
document without the window's keys gets none for what it focuses, so a
line opened from a page used to leave the keys in the page. The keys typed
between `Cmd+Q :` in a page and the document asking for them wait in main
(`documentToTakeKeys`) and are typed again in the line. Why `focus()` and
not a call of its own: the document's focus moves are made by many owners
(the command line, a popover's field, the Editor, xterm, a library), most
of them on their own and not through a placement, so one wrap of
`HTMLElement.prototype.focus` per window, installed by `keyboard.ts`, is
the one place that sees every one of them; routing each through a
placement would be a second channel each new owner could miss. What it
does not see: an `autofocus` element and `SVGElement.focus` (no DevHub
surface uses either while a page holds the keys).

### What is over a page

A view is native: nothing the document draws can be seen over it, and a
view takes every press in its box (Electron has no pass-through for one).
So each thing drawn over a page has one mechanism, by whose it is:

- **What DevHub draws over a live page for the page** — the guard, the
  Agent's cursor, the comment pins — is the page's **overlay**: a view of
  DevHub's own (`page-overlay.html`, `src/pageOverlay/`, its own preload
  `preload/pageOverlay.ts`: sandboxed, isolated, no Node, a CSP of its own,
  a clear ground) that main lays over the page (`tabViews.ts`, rule e),
  from the very place the page is laid from (`PagePlace.overlay`: one
  geometry for both), and puts on top of every page view. It is laid in
  **boxes**, each a view drawing the same overlay cut to its rectangle,
  and a box is only where the overlay may take the person's pointer
  (Electron 44's views have no `setIgnoreMouseEvents`: that is a
  window's). Over a page an Agent operates, one box, the whole place: the
  guard, which takes every press, scroll and drag and shows, as the person
  reaches for the page, who has it and 引き継ぐ, with the cursor and the
  pins. Over the tab in front of a browser no Agent operates, one box per
  comment pin's mark, cut to the page (`model/pinMark.ts`, the one place
  the mark's geometry is, which the overlay draws it by and main lays its
  box by): the mark takes the presses on it, the element's corner it sits
  on, and every press beside it reaches the page. There the outline round
  the element is not drawn: a box round the element would take the very
  presses meant for it. The boxes are kept as the marks move (one more
  made, one fewer ended), never loaded again. Main still refuses the person's pointer to an
  operated page (`before-mouse-event`, `workspaceBrowser.ts`) as the
  boundary under it. The overlay is shown only while its page is live (a
  page under a still has nothing native over it) and ended when nothing is
  drawn over the page. It **never keeps the keys**: a press that focused
  a box hands them back to the document (`focusHost`) once the press is
  done focusing it (asked from within that focus, the box kept them,
  measured on Linux), whose placement lands
  them where they belong (`shell/window/keyboard.ts` stays the one owner).
  What it says — listening, the cursor arrived, the person moved, the
  take-over — is about the page main knows it is over, never one it names
  (`PageOverlayAct`). The Agent's cursor is on screen exactly while its
  overlay is its one box over the whole place, shown and listening
  (`overlayOnScreen`): a hidden view runs no transition, so an Agent's act
  never waits for a glide nobody draws. The pins are worked out while the
  page in front is live (`pageOnScreen`), whoever operates it.
- **Floats and the pages: one rule.** Whatever floats out of a pane's
  frame — a menu, a popover, a hover, a sheet or picker, a dialog, the
  command line with its completion menu, the menu's details and its hovers,
  the tooltip, a lightbox, the Editor's float and question, a status bar
  card, a pane's drag, the question a site asks over its page — is drawn
  in **one float layer** (`#floats`, after the document's root:
  `shell/window/floats.ts`). **While that layer shows anything, every page
  on screen is a still** of itself: main captures it (`capturePage`), the
  document draws it in its place (`#browser-stills`, under every region),
  and the view is hidden once the still is drawn. When the layer is empty
  again the views are shown again, and the stills linger a moment under
  them (150 ms). Nothing is listed and nothing is measured: being in the
  layer is what makes a thing a float, and "shows anything" is one check
  (an element of the layer rendered, seen — not `display: none`,
  `visibility: hidden` or transparent at rest, as Monaco hides the widgets
  it keeps; one fading in from transparent, as the lightbox does, is shown
  from its first frame — with an area in the window), heard in the task
  that drew it, so the still is asked for before the float's first frame. A float laid out
  in a region's box (the bar's card, the Editor's float) is drawn in a
  slot of the layer over that box, and hidden with it. Monaco's own
  floats (its context views: a menu, a hover of its own) are drawn in
  the layer too: `editor/monaco/load.ts`, the one place Monaco is
  configured, gives Monaco a layout service whose every container is one
  box of the layer before any of its services is made (and says it if one
  was), never an editor's frame or the body. Its screen-reader live region
  (`.monaco-aria-container`) stays under the body: it is read, never
  seen, and is no float. Every rule that
  gives a float its tier is written for the layer
  (`:where(#floats) …`, held by `floats.test.ts`): a float mounted anywhere
  else is not drawn as one. A popup inside one pane's frame (a
  conversation's menu) is clipped to that frame by its region and never
  reaches another pane's page: it is no float of the window's.
  Two things float and are not in the layer:
  - **the notices** stay up while the person goes on working, so they
    never freeze the page they work in. The stack stands beside the live
    pages (`toasts/besidePages.ts`): at the window's top right, or, where
    a page's place is there, left of it, the gutter from its edge. Only
    where the window leaves no room beside the pages is it drawn in the
    float layer, over a page that is then a still while it is there.
  - **the floating Sidebar** is a region, never moved: the pages are
    stills while it is lifted over the content (`state.sidebar.overlay`).

The keyboard: `LayoutState.keyboard` names the area's part — its terminal,
its browser's page, or its own chrome (the address being typed). `Cmd+Q X` with the keys in the area hides it
(the terminal is the Workspace's; a browser tab closes with `Cmd+W`).

## The browser

**Tabs.** A row of tabs under the strip: each its title; an incognito tab
with its mask and a darker ground; the Agent acting on one named on it while
it acts. At its end one split button: **+** is a new tab in the front tab's
container (`Cmd+T`), and the chevron beside it opens a menu with **New Full
Session Tab** (the full-session container, 0, whatever the front tab's is)
and **New Incognito Tab** (the next free secret container,
`Cmd+Shift+N`). The menu is a native one, put up by main
(`main/shell/contextMenu.ts`), as every context menu of DevHub's is; the chevron opens it from the keys with
Return, Space or `↓`, and the menu answers the keys as every menu does; `Ctrl+Tab` / `Ctrl+Shift+Tab` walk them, `Cmd+W` closes the one in
front, a middle click anywhere on one closes it (the cross's own close). A tab is moved by a drag along the row (the
tab in the air goes faint, an accent line marks the gap, as the Sidebar's
rows) or, with the keys in the row, by `Alt+←` / `Alt+→`; `←` / `→`, `Home`
and `End` walk the row. When the tab in front closes — the person's `Cmd+W`,
an Agent's `close`, a popup's own `window.close()` — the next one is laid in
its place at once (`relayout`), never left parked out of sight. A popup with features — `window.open(url, name, "width=…")`, the shape an
OAuth sign-in takes — opens in a small window of DevHub's own over the main
one, the very web contents Chromium made for it, so it keeps
`window.opener` (an OAuth popup posts back to it; measured) and is a tab of
the strip while it is open (rule f). DevHub makes every tab's view itself (`tabViews.ts`), so every other open — a `target=_blank`
link, `window.open` with no features, a link opened in a background tab
(middle click, `Ctrl`/`Cmd`+click) — is a tab DevHub makes and sends to the
link itself, beside its opener, in its container, and without
`window.opener`.

**Where a new tab goes: its disposition, Chrome's rule.** Every road that
opens a tab says its disposition (`TabDisposition`): `foreground` or
`background`. A page's open says it through Chromium's (`popupDisposition`,
the one mapping): `background-tab` — middle click, `Cmd`/`Ctrl`+click — is
behind; everything else — a `target=_blank` link, `window.open` with no
features, `Cmd`/`Ctrl`+`Shift`+click — in front. DevHub's own roads say
theirs in their call: a link from the terminal, the Editor, the board or a
conversation, **+** (`Cmd+T`), 内蔵ブラウザで開く are in front; an Agent's
`browser tabs new --background` is behind. In front is one thing in one
place (`WorkspaceBrowserImpl.make`): the strip's tab in front and, for a tab
the person opened (not an Agent's act, nor a pane making its own tab), shown
at its pane with the keys (`cameForward`, `TreeLayout.show`) — so a page's
new tab is on screen, not only marked in the strip.

A right click on a link puts up a native menu (`linkMenuTemplate`): **リンクを
システムブラウザで開く** hands an `http` or `https` link to the system
browser (`shell.openExternal`); any other scheme gets no menu.

**Loading.** A tab whose page loads — from `did-start-loading` to
`did-stop-loading`, a load that fails too — has the spinner before its
title in the tabs, and the toolbar's Reload is Stop. Both read the tab's
`loading` (`contents.isLoading()`, main's state); nothing else says it.

**The toolbar.** Back, Forward, Reload (Stop while loading), the address
(`Cmd+L`; a host is read as `https://`, there is no search engine to send
words to), **システムブラウザで開く** (`Cmd+Shift+O`, over the page or the
toolbar: the page in front handed to the system browser), and the switch
for Agents' access. While an Agent operates the page in front (**Operated
pages**), the toolbar takes the accent and names it, with **Take over** (`Cmd+Q Cmd+T`);
while the person has it, the waiting colour, with **Hand back**, and under
the toolbar what the Agent asked. Nothing is drawn round the page itself.

**A page that shows nothing says why.** Electron draws neither case
itself: a navigation that fails (DNS, refused, a certificate refused, …)
leaves an empty white document, and a renderer that goes (`render-process-gone`)
leaves no picture at all. So each is the tab's `problem`: its view is kept
out of the page's place, and its pane says there what happened — the
address and Chromium's error (`ERR_NAME_NOT_RESOLVED (-105)`), or the crash's
reason — with **Reload**, which has the keys. The tab's mark and title take
the error colour. The next navigation clears it. An Agent's verb on a crashed
tab is refused with the reason, but `reload`, rather than left waiting on a
renderer that is not there.

**Each Workspace's own, kept across a restart.** Tabs, their order, the tab
in front and each tab's history are its Workspace's browser's; a link opens
in its Workspace's browser only; an Agent sees its own Workspace's tabs only;
switching Workspaces swaps whose tab is laid in the page's place, never one
web contents for another; closing a Workspace ends its tabs and clears its
secret containers. A page's zoom is its Workspace's too (**Zoom**, below).
Shared on purpose: the full session — one profile, for "sign in once" —
with its cookies, storage, cache and kept permissions. The full-session tabs of each Workspace, in order,
and which was in front, are kept in `<profile>/browser.json` and opened
again in that Workspace's browser, by the ids they had, when it is next
made (a pane showing one, a link, an Agent); a tab still loading its first
page is kept by the address it loads, as its strip says it; a secret
container's tab is never kept, and a
closed Workspace's are dropped.

**Links in DevHub open here.** A web link clicked anywhere in DevHub — the
board, a question or a gate, an Orchestrator popover, an Agent's
conversation, the Sidebar, a notice, a terminal's hyperlink, a page's
`target=_blank` — opens in front, on the full session, in the browser of
the link's Workspace — in the tab there that already shows the page, else
in a new tab (**A link brings forward the tab showing it**, below) (`AppController.openLink`, routed by
`linkWorkspace` in `main/shell/linkRoute.ts`). Which Workspace a link belongs to
is one answer (`linkWorkspace`), read from where it came from, never from
what was on screen: the Workspace it is about (a task's, a Sidebar row's
Issue or pull request, a Workspace's terminal or editor); else the
Workspace whose page it was clicked in (a pane's, the terminal's);
else the Workspace of the Agent it came from (its conversation, its
terminal); else, for a GitHub Issue or pull request, the one open
Workspace whose checkout is it (its branch names it, `owner/repo#N`
included, or it is the Issue or pull request read for the branch); else,
for any other page of a GitHub repository, the one open checkout of that
repository (several — worktrees — name none); else Scratch. The
Orchestrator's own links are about the tasks it runs: for them the GitHub
checkout comes before the Orchestrator's Workspace. The browser belongs to
the Workspace, not to an Agent, so a link is routed by Workspace. On the
Orchestrator screen a link of a task or a question (its links and gate
targets, Issue and pull request rows, in the popover and on the task's
page, the text of its request and questions) names the task's Workspace
(`taskLinkTarget`), whether or not an Agent of it is open: the Workspace of
the question's Agent, else of the one `%N` names, else of the latest open,
else of the latest bound (a stopped one's is the open Workspace at its
folder); with none of those open, the one open Workspace of the repository
its Issues and pull requests are in (several — worktrees — name none).
Its tab is shown at its pane in the Workspace's tree, the Workspace
selected — the one rule every Workspace page follows (`TreeLayout.show`). A task
with no Workspace, and a link outside a task (a gate's own popover, the
GitHub card's Project, a row's tooltip), go by the same answer — the
GitHub checkout they name, else Scratch. Any scheme but `http(s)` (`mailto:`…) goes
to the system's handler. `devhub:` links (a file: the editor, the レビュー tab)
are DevHub's own and unchanged.

**A local HTML file.** An Agent often writes its report as a local `.html`
file; a link to one (a path in a conversation, a Markdown link to a file, a
`devhub:file` chip) still opens it in the Editor on a click, and its
right-click menu adds **内蔵ブラウザで開く** and **システムブラウザで開く**
beside **エディタで開く** (`fileOpenItems` in
`shell/conversation/linkMenu.ts`, the one place that says what a file link
offers; which files are HTML — `.html` / `.htm`, any case — is
`model/fileOpeners.ts`). The same two are commands, `open_in_builtin_browser`
and `open_in_system_browser`, reached from the command line (or a binding the
person adds): they act on the Editor's current file, which must be HTML.

A URL's right-click menu offers the same two (`urlMenu`, built by the same
`browserItems`, the same labels): 内蔵ブラウザで開く is what a click does;
システムブラウザで開く hands an `http` or `https` link to the system through
`outsideLinks.ts`, and refuses any other scheme.

- **Only a file the person trusts.** A page is code, and a local one can
  read what is beside it, so either browser opens a file only when its
  real path (symlinks and `..` resolved) is inside the real path of the
  folder of the Workspace it is opened from, and that folder is trusted —
  the same trust an Agent starts under (`agent/folderTrust.ts`, 設定 ▸ 信頼,
  or the question at an Agent's start). Anything else is refused, with
  why, where the person asked (the link's failure notice); nothing is
  trusted on the spot (`main/shell/fileInBrowser.ts`).
- **内蔵ブラウザで開く** loads the file's `file:` URL in a tab of the
  Workspace's browser — the link's Workspace, as a web link's (an Agent's
  file: its Workspace; the Orchestrator's: the open Workspace that holds
  it, else the Orchestrator row's) — shown at its pane in the Workspace's tree. It opens in a profile of that folder's own
  (`devhub-local-…`, in memory, never the signed-in one, so it sees no
  sign-in's cookies), in a container of its own: numbered among the secret
  containers, so an Agent can name it, but not one of them. The strip and
  the address bar name it as the folder's local files (a folder glyph and
  "ローカル <folder>"), and an Agent is told the same, from one definition
  (`model/browserContainer.ts`). A new tab (`Cmd+T`) beside one goes in the
  full session, not in the folder's container. **Every other profile
  refuses `file:`** at its own handling of the scheme
  (`browser/localFiles.ts`), so no page, frame, redirect, popup or
  debugger navigation loads a local file anywhere else, and an Agent's
  `navigate` and `page.goto` refuse it before that. The folder's profile
  serves `file:` inside the folder only, each load's path resolved first:
  the report's pictures, styles, scripts and its links to other files of
  the folder load, and nothing outside it does. Opening it again brings its
  tab forward and reloads it, since the Agent may have written it again
  (`tabReuse.ts` takes `file:` addresses as pages). A `file:` tab is not
  kept across a restart (`keptTabs`).
- **システムブラウザで開く** hands the same `file:` URL to the system
  (`shell.openExternal`), which opens it with what opens HTML files there.
- **Only a file on this Mac.** A Workspace on another machine (SSH,
  Tailscale) has its files there, which neither browser can load: its
  links offer neither (`LinkableWorkspace.local`, the Workspace's location
  for a conversation), and the command line's commands on such a Workspace's
  Editor are refused, saying so. A file that has gone since the link was
  drawn is said as gone.

**A link brings forward the tab showing it.** Opening a task's pull request
from the board, then from its popover, then from the conversation is one
tab, not three: a link whose page a tab of its browser already shows brings
that tab to the front (and to its pane, with the keys) instead
of opening another (`openOrActivate`, the one rule in
`main/browser/tabReuse.ts`). Every road a link takes in DevHub comes through
it (`AppController.openLink`). The same page is the same address once what
does not change the page is set aside: the case of the scheme and host, a
default port (`:443`, `:80`), a trailing slash on a path that is not the
root, and the fragment. The query is kept: `?tab=files` is another page.
The fragment is a place on the page: a link to `#issuecomment-1` brings the
tab forward and goes there (an in-page navigation, no reload); a link with
none brings it forward where the person left it. Matched in the browser the
link opens in only — its Workspace's, as above, never another Workspace's —
and in the full session only: a secret container's tab never answers for
it. With several, the tab in front, else the first in the row. A tab whose
page failed is loaded again as it comes forward. A tab is matched by the
page it is for from the moment DevHub decides it, not once Chromium has
loaded it (`knownTabs`): one a click just opened whose page the document
has not made yet, one being made again after the document started over,
and one kept from the last run still being opened again are each that tab
— the link waits for it and brings it forward — so neither a second quick
click nor the first link after launch opens a second. What is a new tab by its own words stays one: **+**
and its menu (`Cmd+T`, `Cmd+Shift+N`), a page's popup and its background
tab (middle click, `Cmd`+click), an Agent's `browser tabs new` and a
script's `newTab`.

**Zoom: per Workspace and site, DevHub's.** `Cmd+=` (or `Cmd+Shift+=`,
`Cmd+Shift+-`) zooms the page in, `Cmd+-` out, `Cmd+0` back to 100 % (Ctrl
off the Mac; `browser_zoom_in` / `_out` / `_reset`, bound by the character
as every key of the table is: `<D-=>` `<D-+>` `<D-_>`, `<D-->`, `<D-0>`
`<D-)>`, so the same keys zoom on a JIS keyboard), and so do Ctrl and the wheel,
along Chrome's ladder (25 % … 500 %). A zoom is the **site's in that
Workspace**: every tab of the Workspace on the site (its host, without the
port), in the same container, is drawn at it, and a document of the site
opened later starts at it — a new tab, a navigation, a popup, a tab opened
again after a restart. Another Workspace's tabs of the same site keep their
own. Per site rather than per tab, because that is what a browser's zoom
is (Chrome's too) and what the person means by zooming a site; per
Workspace, because a Workspace's browser is its own. The full session's
zooms are kept in `browser.json` (`zoom`: Workspace → site → factor, 100 %
not written) and dropped with a closed Workspace; a secret container's are
this run's only and go with the container, since nothing of one is kept.

Why DevHub's and not Chromium's: Chromium keeps a page's zoom per host in
the profile, and the full session is one profile, so a zoom made in one
Workspace zoomed the same site in every other (measured on this Electron:
`webContents.setZoomFactor` and the `zoomFactor` web preference both write
that map). DevHub never writes it: every tab's page is in Chromium's
isolated zoom mode (`setZoomMode("isolated")`, `tabViews.ts`), where a
factor is that page's alone (measured: a factor set in one tab left the
same site in another tab at 100 %, and it holds across a cross-site
navigation). The Ctrl-and-wheel zoom Electron only reports
(`zoom-changed`) is made by DevHub. Main sets the tab's factor as it is
made, as each navigation starts (a factor set before the first navigation
was measured lost), and when the person zooms (`applyZoom`,
`main/browser/zoom.ts`). A tab therefore has no preload and no DevHub
channel at all. A popup's own window (rule f) is drawn at 100 %. The Agent's cursor scales by the zoom (below).

**Keys over the page** are commands of the one table (`docs/keybindings.md`),
as everything a browser pane does: `browser_back`, `browser_forward`,
`browser_reload`, `browser_stop`, `browser_focus_address`,
`browser_pick_element`, `browser_new_tab`, `browser_new_secret_tab`,
`browser_new_full_session_tab`, `browser_close_tab`, `browser_next_tab`,
`browser_previous_tab`, `browser_open_in_system_browser` and the three zooms
(`model/commands.ts`, the category **ブラウザ**; what each may do now is
`model/browserCommands.ts`'). Each is bound in two places: `browser`, a
browser tab's page, and `pageHost`, the pane's toolbar, address and strip;
each is remapped as any key is, runs from `Cmd+Q :`, and the toolbar's
buttons and the **+** menu run the same commands, their tooltips naming the
keys that answer on this platform (`Cmd+[` on a Mac, `Alt+Left` off it;
`Cmd+R`, `Ctrl+R`: rows of the one table with `on`, `docs/keybindings.md`
"The rule", which the person's own rows may name as well). A command acts on the tab whose page has the keys, else
on the front tab of the Workspace's browser; with no browser page, or with
nothing it could do there (Back with no history, Stop with nothing
loading), it is a disabled item of the command line, and its key travels on
to the page. `Cmd+[` / `Cmd+]` (`Alt+←/→` off the Mac, and `Super+[` /
`Super+]` there for hands that learned them on one) are the page's own Back
and Forward, also while the view's address or strip has the keys;
`Alt+←/→` are bound only over the page, so in the address they stay its
word motion. `Esc` over the page is `browser_stop`: it stops picking or a
load, and otherwise is the page's. DevHub's history stays on `Cmd+Q ,` /
`Cmd+Q .` and the title bar's arrows. A blank tab's first page takes the
blank page's place in the tab's history, so Back from it does not show the
empty page. `Cmd+C/X/V/A/Z` edit (the menu registers none). The chord
prefix is DevHub's before the page sees it, so no page can bind `Cmd+Q`.

**The profile** (`main/browser/session.ts`):

- **Permissions**: camera, microphone, geolocation, MIDI, clipboard read,
  screen capture are asked of the person under the toolbar (Block / Allow on
  this site / Allow once), what they say for good kept per site in
  `<profile>/browser.json`. An Agent cannot answer one. Notifications are
  refused always (attention is the Dock), fullscreen too.
- **Storage access is granted without asking** (`storage-access` and
  `top-level-storage-access`: the Storage Access API, `requestStorageAccess()`).
  What it lets is an embedded site — a sign-in or SSO frame — use its own
  cookies, in the person's own profile; sign-in flows need it, and a prompt
  every time asked the person nothing they could weigh. The same in an
  incognito tab's profile, and for a page an Agent drives: nothing is asked,
  so nothing waits for the person.
- **Downloads** are saved without a dialog in every profile, never over a
  file: an Agent's in its Workspace's folder, the person's in the
  Downloads folder (**Files: downloads and uploads**, below).
- **Other schemes** (`mailto:`, `zoommtg:`): asked of the person, refused
  while an Agent drives. The app opens only from the yes, by DevHub
  (`shell.openExternal`), never before it and never after a no. Every road
  a page has to another app is that one question: a link, a script's
  `location`, a `<meta refresh>`, a redirect, a `window.open`, a frame
  (a launcher page — "Slack にリダイレクトしています…" — sends a hidden one),
  and Chromium's own launch for a load none of those heard (the profile's
  `openExternal` permission: refused, and its link asked the same way,
  `handlePermissions`). Each guard stops the navigation at once, as it
  hears it, and only then asks: the page never waits on the answer to
  stay put, so nothing leaves while the question is up — the page itself
  goes on (a launcher page moves on to the web client), which is not the
  app opening. The guards are the tab's from its making (`wire`, in
  `adopt`), before its first load, a tab opened again at start included.
  One link is one
  question: asked again while it waits, from anywhere, it is the question
  already shown. A tab's page has one question at a time: while one of its
  links waits, every other it tries by itself (a launcher page retrying
  with a new deep link each time, a Slack tab opened again at start) is
  that question, not one more queued after it (#370). A page asking by
  itself about what the person already answered — the same link or
  another from the same tab — is not asked again until the person does
  something in a page, or opens a link in DevHub
  (`main/browser/outsideQuestions.ts`). A page's question is shown in its
  Workspace's pane but never takes the keys, and a page asking again
  changes nothing on screen: typing elsewhere is never an answer, and
  DevHub is not pulled to the browser on every retry. The person's own
  click in DevHub brings its question forward with the keys. The
  question names the whole link however long, wrapped and, past a few
  lines, scrolled to. A tab made for a page whose only
  navigation went to another app (a `target=_blank` link redirected to
  `slack:`) closes, whatever the answer: it has no page of its own to show
  (`WorkspaceBrowserImpl.handOut`). A tab opened again from the last run
  never closes so: it is the person's page, kept whatever its first load
  does. The question is a float over the
  top of the page, never a band above it: the page does not move under the
  pointer. `devhub:`, `file:`, `javascript:` are never followed
  from a page (a local HTML file is opened by main alone, from DevHub's own
  menu or palette: **A local HTML file**, above). A certificate error is refused, with no "proceed anyway".
- **Handed to the system** (`main/shell/systemHandoff.ts`, #344, #365):
  one rule for every session and one call for every URL DevHub opens
  outside itself.
  - Every Electron session is held at its creation (`session-created`, and
    the default session before anything else runs, `shimEntry.ts`):
    Chromium's own launch of another app (the `openExternal` permission)
    is refused in it whatever handler the session is given later, or none
    (Electron grants every permission of a session that has none; a
    session nobody gave a handler now refuses them all). A profile's
    handler still hears the ask, to put the link to the person as above.
  - `openOutside(url, by)` is the only call to `shell.openExternal`; each
    road names itself (`by`).
  - Both are said, never swallowed: each URL DevHub hands to the system,
    and each launch Chromium asked for, is a notice (「DevHub の外で開きました」
    or 「ページが別のアプリを直接開こうとしたので止めました」) and a log line
    (`[devhub] handoff: …`), with its road: who opened it, or the page,
    frame and session that asked. Each link out of a tab's page is also on
    the log with its page and road (`will-navigate`, `will-frame-navigate`,
    `will-redirect`, `window.open`, Chromium's own launch) and whether it
    was asked or refused (`[devhub] browser: tab …`). Every navigation of
    any page of the process (a tab's or not), in any frame, started by the
    page or by the browser, to another app's scheme is on the log as it
    starts, with its page, frame, initiator and whether its session is held
    (`[devhub] handoff: a navigation to … starts in …`, #370). If another
    app reacts to a page with no such notice, DevHub handed it nothing: the
    page or its service reached that app by another way.
- **The user agent** is Chromium's, without `Electron/…`.

**Incognito** is per tab: `devhub-incognito-N`, a partition with no
`persist:`, shared with the popups the tab opens. Its cookies, storage and
cache are cleared when its last tab closes. An Agent opens one with
`browser tabs new <url> --incognito` (when Agents' access is on).

## On and off

One **mode** per Workspace says what its Agents may do, and it is the only
control for that (whether a file of the person's may go to a page is apart:
**ファイル送信**, under **Files: downloads and uploads**): the switch in the window's status bar, with the browser's
glyph, while a browser pane of the Workspace has the keys (not a
terminal's or a conversation's: each switch stands where its surface has
the keys) — Full, Secret Only and Off side by side, the
one in force filled, one press to change it, as the Orchestrator's run mode
(`model/browserModes.ts` holds the three, their words and what each does;
the phone's status sheet and the Agents' refusal say them from it; the
terminals have the same switch, `docs/terminal-permission.md`) — and
the command line's **Toggle Agent Browser Control** (Off, or `[browser]
mode`, or Secret Only if that is Off too), both acting on the current
Workspace. Each of the three choices is a command of its own,
`browser_access_full` / `_secret` / `_off`, which the status bar's
choice runs as the line does; the phone's sheet sets its page's
Workspace's mode directly, since a command names no Workspace and the
phone's page need not show the desktop's selection. `browser status` tells an Agent the mode and what it reaches.

| Mode            | Agents may                                                                                        |
| --------------- | ------------------------------------------------------------------------------------------------- |
| **Off**         | nothing                                                                                           |
| **Secret Only** | use secret containers (1, 2, 3 …); the full-session container's tabs and cookies are out of reach |
| **Full**        | use every tab, the full session (the person's kept sign-ins) too                                  |

It is **Off whenever DevHub starts and for every new Workspace** (unless
`[browser] mode` says otherwise), and kept nowhere (an `agentsOn` left in an
old `<profile>/browser.json` is ignored and dropped). **The person is never
held to it**: they open any container, always — the mode is about Agents only.
A mode in one Workspace gives no Agent of another Workspace anything; an
Agent in no Workspace, or whose Workspace is gone, is refused.

Secret Only is enforced where Agents reach the browser (the CLI
driver, scripts and the CDP endpoint all go through `AgentBrowser`): tabs in
the full-session container are not listed, in front, opened, selected or
closed, `Storage.getCookies` and friends see nothing of it, a tab an Agent
opens is in a secret container of its own, and `--container full` is
refused. Lowering the mode from Full closes that Workspace's Agents'
CDP connections.

**Whose a container is.** A secret container has an owner and a name,
`<owner>:<name>`. The person's are numbered (1, 2, 3 …). An Agent's are in
its own namespace: `tabs new --container <name>` (a script's
`browser.newTab({ container: "<name>" })`) opens a tab in its container of
that name, made when it has none, so one Agent signs in as several accounts
side by side (`admin`, `guest`); `--incognito` is a fresh one, named 1, 2,
3 …; with neither, a new tab goes where the Agent's tab in front is, else
the full session in Full and its own container `1` without. Each
Agent has its own view of the browser (`AgentBrowser`, one per Agent): it
lists, selects, drives and closes the tabs of its own containers only —
never another Agent's, nor the person's secret ones, in any mode — and the
index of a tab is its place in that list. A folder's local files' container
is the Workspace's Agents' as the folder is, and the full session in Full
Access only. The person sees and uses every tab: the strip marks each web
tab that is not in the full session with whose container it is in and
which. An Agent's containers end with it: when the Agent ends, their tabs
close and nothing of them is kept.

**Where an Agent's browsing is seen.** When an Agent starts using the
browser and the tab of its pane holds no browser view, one opens right of
the Agent's pane at its web tab, without taking the keys; with a view
there, the web tab is simply in its strip. It is opened once per Agent and
never closed for the person: a view the person closed stays closed.

Choosing Off **stops that Workspace's Agents at once** (no other
Workspace's):

- a CLI verb in flight is refused at its next CDP command (every Agent
  command passes the gate, `debuggerMux.ts`), and a new one is refused with
  "the person has this workspace's browser switched off for agents"
  (`OFF_MESSAGE`): the refusal tells the Agent not to fall back to a browser
  of its own and gives it the words, in Japanese, to ask the person to
  switch it on; and a `browser run` script running is stopped;
- that Workspace's Agents' CDP connections are closed, and a command held for the person is
  refused;
- an `ask` is answered ("switched off").

**Nothing else changes.** Tabs, pages, their sessions and incognito tabs
stay exactly as they are — nothing is closed, reloaded or navigated, and a
page that is loading or running goes on. The person closes tabs by hand.
Switched on again, Agents find the same tabs, and refs into pages that did
not change are still good.

## Files: downloads and uploads

A page's save dialog and file chooser are native UI that nobody driving the
page can answer, so an Agent that met one was stuck. **No dialog is ever
shown for an Agent's act**; what it is, is said to the Agent in words, and
the person's consent is the gate for a file of theirs leaving for a site.

**Downloads.** Every profile — the kept one, a secret container's, an
incognito tab's, a local folder's — saves every download without a dialog
and never over a file (`saveDownloads`, `main/browser/session.ts`). Where
is one rule (`BrowserHost.downloadHooks`): a download that begins **during
an Agent's act** (an Agent is acting in the browser and the person has not
taken it over) or in a tab of an Agent's container is saved in its
Workspace's folder, **`<workspace>/.devhub/downloads/`**
(`model/browserFiles.ts`, beside the Workspace's settings, kept out of
git by the folder's own `.gitignore`, `model/devhubFolder.ts`), where the
Agent works and never the person's own Downloads; every other
one, and one of a Workspace on a host, in the Downloads folder. The person
sees each in the toolbar's strip as always, and the last one still
downloading as the page's notice (`page-notices.md`). The Agent learns of its own:

- every answer ends with `### Downloads` while one is new to it — `saved:
<path> (N bytes)`, `downloading: <path> (…)`, or `failed: <url> — why`
  (interrupted, cancelled, or its folder could not be made) — each that
  ended said once;
- `browser downloads` lists them all (an Agent's view lists the Agents'
  downloads only: the person's own are no Agent's business).

**Uploads.** While an Agent has a page (a client of its road is open,
`DebuggerMux`), the page's file chooser is DevHub's: Chromium is told to
intercept it (`Page.setInterceptFileChooserDialog`) and shows no dialog.
A chooser opened by the Agent's act is held for it — the answer's
`### Modal state` says `[File chooser]` — and the Agent names the file:

    devhub --tell browser click --ref e12 --element "Attach"
    devhub --tell browser file-upload --path ./report.pdf

(`--ref eN` sends to that input instead; `--path` once per file.) A chooser
the person's own click opened then gets DevHub's open dialog, as it would
Chromium's. With no Agent on the page, Chromium's own dialog, as ever.

Which file goes is the person's, on an axis apart from the mode:
**ファイル送信**, per Workspace, the status bar's popup (ファイル送信:
「送る前に確かめる」 or 「確かめずに送る」, the shared select, `mac-popup`)
beside the mode while a browser pane has the keys (also the
command line's **Toggle Agent File Sending**, each choice its own
command, `browser_file_sending_ask` / `_agent`, which the popup runs,
and `devhub --tell
file-sending [ask|agent] [--workspace W]`, the person's only). It is
「送る前に確かめる」 at every start and for every new Workspace, kept nowhere.

| ファイル送信         | A file an Agent names                                                                                                                                                                            |
| -------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| **送る前に確かめる** | is asked of the person (ファイルの送信: the Agent, the site, the paths): 「このファイルを送る」, 「別のファイルを選んで送る…」 (DevHub's open dialog, at the Workspace's folder) or 「送らない」 |
| **確かめずに送る**   | is sent as named if it is inside the Workspace's folder (by real path, so no link leads out); any other is refused, with why                                                                     |

The question is the pane service's (`PaneService.question`): in the window,
and through `pane asks` / `pane answer <id> send|choose|deny`, which only the
person may answer; unanswered in 90 s it is no. The Agent is told plainly
what became of it (`the person chose not to send the file(s): nothing was
sent`). Each file must be a file on this Mac: a host Agent's are refused.

One gate for every road: no Agent's command sets an input's files —
`DOM.setFileInputFiles` and `Page.setInterceptFileChooserDialog` are refused
by the policy (`policy.ts`) — and DevHub sets them itself once the gate
passes (`WorkspaceBrowser.sendFiles`). The CDP endpoint answers
Playwright's `setInterceptFileChooserDialog` itself (the chooser is
intercepted already) and takes its `DOM.setFileInputFiles` — what
`setInputFiles` sends — through the same gate.

## How Agents drive it: the CLI

`devhub --tell browser <verb>` from Bash, on the asking Agent's Workspace's
browser. **It is how an Agent looks at a page**: every text an Agent reads
(`/devhub-browser`, `/devhub`, `/devhub-member`, the charter, `--help`)
says to look at or screenshot a web page or a local dev server here, and
never to install Playwright or puppeteer or write a script that starts a
browser of its own (#326). The shortest road to a picture:

    devhub --tell browser navigate http://localhost:5173/
    devhub --tell browser wait-for --load
    devhub --tell browser take-screenshot --full-page     # the answer names the PNG; the Agent reads it

A local HTML file is not navigable (`file:` is the person's, below): an Agent
serves its folder over http (`python3 -m http.server`) and opens it on
localhost, and the refusal of a `file:` URL says so.

The verbs are **Playwright MCP's tools**, with `browser_` dropped,
`_` as `-`, and the arguments as flags of the same names:

| Playwright MCP                                                 | DevHub                                                                                                     | Notes                                                                                                      |
| -------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------- |
| `browser_navigate {url}`                                       | `browser navigate <url>`                                                                                   | http(s) and about:blank only; answers at once (`wait-for --load`)                                          |
| `browser_navigate_back`                                        | `browser navigate-back`                                                                                    | also `navigate-forward`, `reload`                                                                          |
| `browser_snapshot`                                             | `browser snapshot`                                                                                         | the same YAML, `[ref=eN]`                                                                                  |
| `browser_click {element, ref, doubleClick, button, modifiers}` | `browser click --ref e6 [--element …] [--double] [--button right] [--modifiers Shift,Alt]`                 |                                                                                                            |
| `browser_type {element, ref, text, submit, slowly}`            | `browser type --ref e5 --text <t\|-> [--submit] [--slowly]`                                                | replaces the value (Playwright's `fill`); `--slowly` presses key by key                                    |
| `browser_press_key {key}`                                      | `browser press-key Enter`                                                                                  | Playwright's names: `a`, `Control+a`                                                                       |
| `browser_hover {element, ref}`                                 | `browser hover --ref e6`                                                                                   |                                                                                                            |
| `browser_drag {startRef, endRef, …}`                           | `browser drag --start-ref e1 --end-ref e2`                                                                 |                                                                                                            |
| `browser_select_option {ref, values}`                          | `browser select-option --ref e7 --value a [--value b]`                                                     |                                                                                                            |
| `browser_fill_form {fields}`                                   | `browser fill-form --fields <json\|->`                                                                     | textbox, checkbox, radio, combobox, slider                                                                 |
| `browser_wait_for {time, text, textGone}`                      | `browser wait-for [--time S] [--text T] [--text-gone T] [--load]`                                          | the only waiting; `--load`: the page has loaded; also `--handed-back`                                      |
| `browser_tabs {action, index}`                                 | `browser tabs [list \| new [url] [--incognito \| --container NAME] [--background] \| select N \| close N]` |                                                                                                            |
| `browser_take_screenshot {type, filename, ref, fullPage}`      | `browser take-screenshot [--type jpeg] [--filename F] [--ref e6] [--full-page]`                            | written on this Mac (F, else a temporary file), the answer names it; on a host, `--json` carries the bytes |
| `browser_evaluate {function, ref}`                             | `browser evaluate --function <js\|-> [--ref e6]`                                                           | runs in the page                                                                                           |
| `browser_console_messages`                                     | `browser console-messages`                                                                                 | since the tab's last navigation                                                                            |
| `browser_network_requests`                                     | `browser network-requests`                                                                                 | the same                                                                                                   |
| `browser_handle_dialog {accept, promptText}`                   | `browser handle-dialog --accept\|--dismiss [--prompt-text T]`                                              |                                                                                                            |
| `browser_file_upload {paths}`                                  | `browser file-upload --path F [--path G] [--ref e9]`                                                       | the chooser the page opened, or the input by ref; as the person allows; this Mac only                      |
| —                                                              | `browser downloads`                                                                                        | the Agents' downloads: saved where, or why not                                                             |
| `browser_resize`                                               | refused                                                                                                    | the pane's size is the person's                                                                            |
| `browser_close`                                                | `browser close`                                                                                            | closes the Agent's current tab                                                                             |
| —                                                              | `browser ask <text\|->`                                                                                    | hand the browser to the person and wait                                                                    |
| —                                                              | `browser status`, `browser log`, `browser cdp-endpoint`                                                    |                                                                                                            |

Every verb takes `--tab N` (by index, from 0). **The Agent's current tab**
is the default: the one it opened or selected last — not the one the person
has in front, so the person moving between tabs never redirects an Agent.

**The answer** is Playwright MCP's: `### Result`, then `### Page state` with
the URL, the title and the snapshot — taken the moment the verb was
dispatched — and a `### Modal state` while a dialog is open.

**No waiting of its own.** A verb does exactly what it says when it is
called. A click is a press and release at the element's centre now (scrolled
into view first, as pressing it needs); a type replaces the value now; a
navigate starts the navigation and answers. Playwright MCP waits inside some
tools — for actionability before a click or a type, for a navigation and the
network to settle after — and DevHub does not: where an Agent needs the page
to have changed, it calls `wait-for`:

    devhub --tell browser click --ref e6 --element "Sign in"
    devhub --tell browser wait-for --text "Two-step verification"
    devhub --tell browser snapshot

**Refs are stable**: `e<backendNodeId>`, Chromium's own id for the DOM node,
the same in every snapshot while the node is in the page. A ref whose node
has gone is refused with 「スナップショットを取り直す」, never resolved to whatever is
there now.

**Errors are said**: a ref not in the page, an element with no box, a key
that is not one, a dialog in the way, the browser off or taken over — each
is the verb's refusal, exit 1.

## How Agents drive it: a script

    devhub --tell browser run sign-in.js [--timeout <ms>]
    devhub --tell browser run - < sign-in.js

A script is a flow of many steps in one command, written against
**Playwright's API** — the subset below — and run in DevHub. `page` (the
Agent's current tab), `browser`, `context` and `console` are **globals**,
and the script may `await` at the top; what it `return`s comes back as
`### Result` (JSON), with what it logged under `### Console`. A script that
throws exits 1 with the error, the stack's frames in the script (by its
file name and line) and what it logged. Globals rather than an ESM default
export: a script is a list of steps, as one types them into Playwright's
REPL, and there is nothing to import.

The file is read **where the command runs** — on a host, the host's file,
sent with the request as `--attach` sends a file — so a remote Agent runs
scripts as a local one does. `--timeout` (default 60 000 ms, at most ten
minutes) ends the run wherever it is.

    // sign-in.js
    await page.goto("https://console.example.test/login");
    await page.getByLabel("Email").fill("me@example.test");
    await page.getByLabel("Password").fill(secret);   // logged as its length only
    await page.getByRole("button", { name: "Continue" }).click();
    await page.waitForURL("**/dashboard");
    await page.getByRole("heading", { level: 1 }).waitFor();
    return { title: await page.title(), user: await page.locator(".who").textContent() };

    // A popup: waited for explicitly, as in Playwright.
    const [popup] = await Promise.all([
      page.waitForEvent("popup"),
      page.getByRole("button", { name: "Sign in with Acme" }).click(),
    ]);
    await popup.waitForLoadState();

    // From scratch, in a profile of its own:
    const fresh = await browser.newTab({ incognito: true });
    await fresh.goto("https://console.example.test/");

**What there is.** Anything else is not undefined but an error that says so:
`page.keyboard は DevHub のブラウザでは使えない`.

| Object    | Members                                                                                                                                                                                                                     | DevHub's notes                                                                                                                                                   |
| --------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `page`    | `goto(url, { waitUntil, timeout })`, `reload()`                                                                                                                                                                             | resolve at `waitUntil`: `load` (the default), `domcontentloaded` or `commit`; return `null`, not a Response                                                      |
|           | `locator(css)`, `getByRole(role, { name, exact, level, checked, disabled, includeHidden })`, `getByText(text, { exact })`, `getByLabel(text, { exact })`                                                                    | `locator` takes CSS only (no `text=`, `>>`, XPath); text matches as Playwright's do: substring, case-insensitive, whitespace-normalised, or `exact`, or a RegExp |
|           | `waitForURL(glob \| RegExp, { timeout })`, `waitForLoadState('load' \| 'domcontentloaded')`, `waitForTimeout(ms)`, `waitForEvent('popup' \| 'close')`                                                                       | the waits; `networkidle` is not offered                                                                                                                          |
|           | `evaluate(fn \| expression, arg)`                                                                                                                                                                                           | runs in the page, `arg` as JSON                                                                                                                                  |
|           | `screenshot({ path, fullPage, type })`                                                                                                                                                                                      | returns the image as **base64** (no Buffer here); `path` writes on this Mac only                                                                                 |
|           | `url()`, `title()`, `content()`, `ariaSnapshot()`                                                                                                                                                                           | `ariaSnapshot` is the CLI's snapshot, with its refs                                                                                                              |
|           | `on('popup' \| 'close', fn)`, `once`, `off`, `bringToFront()`, `close()`, `context()`, `isClosed()`                                                                                                                         |                                                                                                                                                                  |
| `locator` | `click({ button, clickCount, modifiers })`, `dblclick()`, `hover()`, `fill(v)`, `clear()`, `press(key)`, `type(t)` / `pressSequentially(t)`, `check()`, `uncheck()`, `setChecked(b)`, `selectOption(v \| [v] \| { label })` | act on the one element matched **now**; none or more than one is the error (Playwright's strictness)                                                             |
|           | `textContent()`, `innerText()`, `inputValue()`, `getAttribute(n)`, `isVisible()`, `isChecked()`, `count()`                                                                                                                  | reads, now                                                                                                                                                       |
|           | `locator()`, `getByRole()`, `getByText()`, `getByLabel()`, `nth(i)`, `first()`, `last()`                                                                                                                                    | narrowing                                                                                                                                                        |
|           | `waitFor({ state: 'visible' \| 'hidden' \| 'attached' \| 'detached', timeout })`                                                                                                                                            | the wait for an element                                                                                                                                          |
| `browser` | `tabs()`, `newTab({ url, incognito })`, `contexts()`                                                                                                                                                                        | the Workspace's tabs, as pages                                                                                                                                   |
| `context` | `pages()`, `newPage()`, `cookies(urls?)`                                                                                                                                                                                    | the kept profile's cookies                                                                                                                                       |

**No implicit waits**, as on the CLI. Playwright waits before an action for
its element to be attached, visible, stable, enabled and to receive events;
here an action finds its element now — `いま getByRole(…) に一致する要素がない`
when it is not there yet, `strict mode violation … resolved to 3 elements`
when it is not one — and presses it where it is. Where the page is still
getting there, the script says so: `await locator.waitFor()`,
`page.waitForURL()`, `waitForLoadState()`. `goto` and `reload` waiting for
their `waitUntil` is their own contract, said in the call, and `commit` asks
for none.

**The same gateway.** Each call goes the CLI's way: through the tab's one
debugger attachment and its allowlist (`page.goto` to `file:` is refused, as
`navigate` is), and nothing else — a script has no CDP of its own, so it
cannot name a target, a context or the browser. Off refuses the whole run;
**switching off stops a run at once**, mid-statement; a **take-over pauses**
it at its next action, which runs when the person hands back (the run's
timeout still counts). The audit log has **one entry for the run** (`cli`,
`run`, the file) and **one per action** (`script`, `locator.fill`, …), typed
text by its length only.

**No Node.** A script runs in a `vm` context in a worker thread of its own:
JavaScript's own objects and the API, nothing else — no `require`, `import()`,
`process`, `Buffer`, timers, `fetch`. Every object it can reach was made in
its context, so `constructor.constructor` climbs to the context's
`Function`, which has no Node to give either. The worker is the run's edge:
a loop that never yields stops it, never DevHub, and the timeout or the
switch ends it by terminating the worker.

## How Agents drive it: the CDP endpoint

For an Agent on this Mac that wants Playwright itself:

    devhub --tell --json browser cdp-endpoint   # ws://127.0.0.1:<port>/devtools/browser/<token>

and `chromium.connectOverCDP(url)`, or Playwright MCP's `--cdp-endpoint`.
Playwright then brings its own semantics (its waits are the Agent's choice).
The endpoint shows the Agent's Workspace's tabs only.

`connectOverCDP` wants a **browser-level** endpoint: `Browser.getVersion`,
`Target.setAutoAttach {flatten}`, `Target.getTargetInfo`,
`Browser.setDownloadBehavior`, then a `Target.attachedToTarget` per page and
commands by `sessionId`; `newPage()` is `Target.createTarget`, `cookies()`
is `Storage.getCookies`. Electron's `webContents.debugger` is a page
session, and `remote-debugging-port` would name every web contents in the
process, DevHub's own pages included. So DevHub **synthesises** the browser
target (`cdpEndpoint.ts`): it answers the browser-level methods itself,
knowing only the Workspace's tabs, and sends every page-session command to
that tab's debugger, child sessions (OOPIFs, workers) included. Two details
matter: a tab's target id is Chromium's own (Playwright keys the main frame
by it), and a popup is announced with its `openerId`.

**Why every command is filtered, on both roads.** Measured on this
Electron, through a browser pane's own `webContents.debugger`, unfiltered:

- `Target.getTargets` lists DevHub's UI window;
- `Target.attachToTarget` on it succeeds, and `Runtime.evaluate` in that
  session rewrote DevHub's UI;
- `Browser.close` quit DevHub.

So one allowlist (`policy.ts`), applied in the one place both roads pass
(`DebuggerMux`): whole domains that act inside the page (`Page`, `Runtime`,
`DOM`, `Input`, `Network`, `Emulation`, `Accessibility`, …), and from
`Target` only `setAutoAttach`, `getTargetInfo` and `detachFromTarget`.
`Browser.*`, `Storage.*`, `SystemInfo.*` and every other `Target.*` are
refused; so are `Page.close`, `Page.crash` and a `Page.navigate` that is not
http(s). The tests hold the three attacks refused through both roads
(`test/browser`).

**Worlds: the page's own, never Electron's.** A tab has no preload, but
Electron's sandbox bundle still runs in an isolated world of the page's
frame, "Electron Isolated Context", where `ipcRenderer` is in scope.
`Runtime` and `Debugger` are page domains, and measured on this Electron
before the rule below, while every tab still had a preload of DevHub's, an
Agent over the endpoint: was told that world's
context (`Runtime.executionContextCreated`) and its scripts
(`Debugger.scriptParsed`: `node:electron/js2c/sandbox_bundle` and the
preload); evaluated in it by `contextId` and by `uniqueContextId`; resolved
a node into it (`DOM.resolveNode` with `executionContextId`) and called a
function on it there; bound a function into it by name (`Runtime.addBinding`
with `executionContextName`); and — with a breakpoint in the preload
(`Debugger.setBreakpointByUrl`) and `Debugger.evaluateOnCallFrame` —
called `ipcRenderer.send` and `ipcRenderer.invoke`, which reached handlers on
DevHub's `ipcMain`. (`Page.createIsolatedWorld` named like Electron's world
makes a new world, not Electron's; and a world's global holds no
`ipcRenderer`: the bundle's own scope does.)

So the mux holds every command, on both roads, to the page's worlds
(`worlds.ts`):

- **A context** named by `contextId`, `executionContextId` or
  `uniqueContextId` must be one the mux has heard of and the Agent may
  reach: a frame's main world (`auxData.isDefault`), a context with no frame
  (a worker's), or a world the Agent made (`Page.createIsolatedWorld`, or
  `Page.addScriptToEvaluateOnNewDocument` with a `worldName`). A command that
  names a context makes the mux enable `Runtime` first, so it is judged
  against contexts Chromium reported, never a guessed number.
- **An object or a call frame** (`objectId`, `prototypeObjectId`,
  `promiseObjectId`, `callFrameId`) carries its context — V8 spells them
  `<isolate>.<context>.<n>` — and is held to the same rule; an object
  `HeapProfiler.getObjectByHeapObjectId` finds in another world is released,
  not handed over.
- **A script** of Electron's world is not readable, editable or breakable by
  id or by URL; a pause in one (a pattern breakpoint, pause on exceptions,
  an instrumentation breakpoint) is resumed by DevHub at once and never told.
- **A world name** that is Electron's is not the Agent's to create, to run
  scripts in, or to bind into.
- **Never told**: that world's contexts, scripts, console calls, exceptions
  and pauses are kept from every client.

What Playwright and the CLI need is untouched: the page's main world (by
default or by id), Playwright's own utility world, `Runtime.addBinding`
with no context, the debugger in the page's own scripts. And behind this,
DevHub's IPC answers DevHub's own pages only (`main/pageIpc.ts`,
[`window-and-pages.md`](window-and-pages.md)), so code that did run in a
tab's isolated world would reach no handler at all. The tests attempt
each road (`test/browser`, `worlds.test.ts`, `pageIpc.test.ts`).

**One attachment per tab, shared.** Chromium refuses a second `attach` on a
web contents (measured), and one attachment's commands run concurrently. So
each tab's debugger is attached once and kept, and the CLI's driver and
every CDP connection are clients of it, each hearing every event. One
command answers by who asked first: Chromium reports a page's execution
contexts when `Runtime.enable` turns Runtime on, and says nothing to an
attachment already on. Playwright connecting after the CLI's driver would
never learn the page's main world and wait for it for ever (measured: its
`page.evaluate` hung). So the shared attachment keeps the contexts it has
heard of and tells them to each client that enables Runtime later, after
that client's earlier commands have answered, as Chromium would; and it
never forwards `Runtime.disable`, which would take Runtime from the others.

**The connection is the stable part.** The attachment is kept for the tab's
life and re-made on the next command if Chromium lets go; nothing depends on
the window's focus (the attachment turns `Emulation.setFocusEmulationEnabled`
on each time it is made, below) or on the tab being on screen: a page an
Agent works on is a page in front (`agentHold.ts`), so a tab that is not in
front, a tab no pane shows, a Workspace that is not selected and
a window that is covered or minimized are driven the same (timers,
`requestAnimationFrame`, visibility, screenshots — `test/browser`). A page no
Agent works on follows the platform's power saving, at once when an Agent
lets it go (`docs/decisions/window.md`, 2).

**`Page.bringToFront` is DevHub's.** Chromium's activates the web contents
and focuses it, which moves the keyboard into the page inside DevHub's window
and, measured on this Electron under Xvfb, takes the OS focus from the window
that had it. So no road sends it on (it is refused at the page, `policy.ts`),
and on a page's own session the endpoint answers it as `Target.activateTarget`
is answered: the tab is put in front of DevHub's browser, and nothing is
focused. Playwright's `page.bringToFront()` and a script's do the same.

## Importing cookies from Chrome or Edge

The person can bring sign-ins they already have in their own browser into
the full session (`persist:devhub-browser`), so the sites they use are
signed in in DevHub's browser too. It is the command line's **Import
Cookies from Chrome or Edge…** (`import_browser_cookies`), and nothing
else: no first-run prompt and no reminder. It is the person's alone: the
`devhub` CLI refuses it (`run import_browser_cookies`), and no Agent route
names it.

- **What it reads.** Google Chrome and Microsoft Edge (their stable
  channels) on macOS and Linux; no other browser, and not on Windows. The
  person picks **one profile** (from each browser's `Local State`, named as
  the browser names it); only that profile's store is read
  (`<profile>/Network/Cookies`, else `<profile>/Cookies`).
- **Which sites.** A sheet lists the store's sites — each registrable
  domain once (`model/cookieSites.ts`), with how many cookies it has — as
  checkboxes, with a filter and select all / none. **Banking and finance,
  mail, and sign-in (identity provider) sites start unchecked** and say
  which they are (a list by name, and `bank` in a bank's name; Google's and
  Microsoft's sign-in are their parent domains, so Gmail is unchecked with
  them); every other site starts checked, since the import is for the
  dashboards, consoles and code hosts the person signs in to, and a list of
  hundreds the person ticked one by one would be ticked wholesale anyway.
  The sheet says, before anything is imported, that Agents with the
  Workspace's browser at **Full** use these cookies; the notice after it
  says it again.
- **How it is read.** The store is copied (the browser may hold it) into a
  directory of its own under the system's temporary folder, read with
  `node:sqlite`, and the copy deleted before anything else is done
  (`main/browser/chromiumStore.ts`). The values stay encrypted until the
  person has chosen; then the key is fetched and the chosen sites' values
  are decrypted **in main** and set with `cookies.set` into the kept
  profile (`main/browser/cookieImport.ts`). A decrypted value goes to no
  page, no file, no log and no argument; the window sees site names and
  counts only.
- **The key** (`main/browser/cookieKeys.ts`, `cookieCrypto.ts`). On macOS,
  the Keychain's `Chrome Safe Storage` / `Microsoft Edge Safe Storage`
  password, through `/usr/bin/security` (macOS asks the person first). On
  Linux, `v10` values use Chromium's fixed `peanuts`, and `v11` values the
  keyring's `Chrome Safe Storage` (Edge's is `Chromium Safe Storage`): the
  Secret Service through `secret-tool`, else KWallet through
  `kwallet-query`. AES-128-CBC with PBKDF2-SHA1 keys, as Chromium's
  `os_crypt`; from the store's version 24 the host's SHA-256 before each
  value is checked and taken off.
- **What is said.** One notice: how many cookies of how many sites came in;
  expired and partitioned (CHIPS, which Electron cannot set) cookies left
  out, counted; and, as a failure, how many could not be decrypted and why
  (which keyring tool gave nothing), or were refused by the profile. A key
  that could not be had (a Keychain refusal) is a failure said as one.

## Never in the person's way

**An Agent never brings DevHub to the front.** The person is in another app
while an Agent drives; nothing an Agent does — a verb, a script, a CDP
command, a tab it opens or selects, a popup its page opens, its cursor
appearing — raises DevHub's window or activates the app. What does is
`ShellWindow.raise`, the one place DevHub comes forward, called for the Dock,
a notification clicked and a `devhub` command line asking to be shown
something (a file, a folder, `focus`) — never from the browser. Where an Agent's
act could do it, and what stops it:

- **`webContents.focus()`** focuses the window it is in, on macOS and Linux
  (Electron's own, measured on Linux). DevHub calls it only through
  `ShellWindow.placeKeyboardIn`, which does nothing unless DevHub's window
  already has the focus; an Agent's act never asks for the keyboard
  (`browser ask` shows ブラウザ without it).
- **CDP `Page.bringToFront`** — answered by DevHub, never sent to Chromium
  (above).
- **The Agent's cursor.** It is drawn by the window's document over the
  page (**Seeing the Agent**): there is no window of its own to show, so
  nothing about it can order a window to the front.
- **The page's own `window.focus()`** reaches Electron as "activate
  contents", which on this Electron only hides an auto-hidden menu bar
  (measured on Linux: the other window keeps the focus).

**An Agent never takes the keyboard inside DevHub's window either** (#335).
The person types in a terminal or a composer, an IME composition open,
while an Agent drives a tab on screen or off it:

- **A press.** Chromium answers a trusted press on a guest — CDP's
  `Input.dispatchMouseEvent`, `sendInputEvent`, a touch, left or right, on a
  field or on nothing focusable, the page's `mousedown` prevented, the
  webview `inert` (measured when tabs were `<webview>` guests) — by
  focusing the guest: the document's field loses the
  focus and its composition ends mid-word (measured, `test/browser`). So
  `DebuggerMux` never sends a press to Chromium, by any road: the press, its
  release and a move while it is held are done in the page
  (`pagePress.ts`), at the node at the point, with the events, the focus
  and the click the page would have had, as a user gesture. Their cost:
  `isTrusted` is false, and a dragged text selection or a native drag and
  drop does not start. Touches and taps are refused, said. A move with no
  button held, a wheel, a scroll or pinch gesture, a drag event, keys and
  text (`guestCommands.ts`), `DOM.focus` and the page's own `focus()` take
  nothing (measured, on screen and off it), and go as they are.
- **A popup's window.** A window shown is a window focused; one an Agent's
  act opened (its input in flight, or its tab operated) is made hidden and
  shown with `showInactive` (`popupWindowOptions`).

**The page still behaves as the focused one.** While an Agent's client is
open on a tab, focus emulation (`Emulation.setFocusEmulationEnabled`) is on
for its debugger attachment, whichever road attached it, so
`document.hasFocus()` is true and `:focus` and the caret behave while DevHub
is in the background. Once no Agent has the page, the emulation is turned
off. While an Agent has the page, it is also told it is `visible` and its
timers and `requestAnimationFrame` run (`agentHold.ts`; **The connection is
the stable part**). `Page.setWebLifecycleState` stays refused, so no
Agent freezes a page either. `test/browser` drives every road with another
window focused and checks that it keeps the focus, that no window was raised
or focused meanwhile, and the page's focus, visibility and frames over a raw
CDP client that turns no emulation on of its own.

## Security

- **Only the Workspace's tabs.** A site's pages run sandboxed and
  isolated, with no preload and no DevHub channel (**Zoom**, above), in
  views made with DevHub's preferences (`main/browser/pagePolicy.ts`,
  `tabViews.ts`, rule a); the window's document holds no `<webview>`. Nothing either road
  forwards names a target, the browser, or a context that is not the
  page's own or the Agent's (**Worlds**, above).
- **A local file only as granted** (**A local HTML file**, above): every
  profile refuses `file:` but a trusted folder's own, which serves that
  folder only (`main/browser/localFiles.ts`).
- **The window's document never navigates** and opens no window: its
  `will-navigate` and `setWindowOpenHandler` refuse everything, a link out
  going to the link opener (`main/shell/externalLinks.ts`), the one rule
  of `openLink` (`outsideLinks.ts`: another app's scheme only once the
  person says so). One let go of before the app has set it, right after
  start, waits for it and goes that way then: never to the system's
  handler unasked, whatever the timing. It runs
  sandboxed and isolated under a policy with no inline or evaluated script
  (`index.html`, `shell/window/documentPolicy.test.ts`).
- **DevHub's IPC answers DevHub's pages only.** Every `ipcMain` handler is
  registered through one guard (`main/pageIpc.ts`) that refuses a sender
  that is not the main frame of a DevHub page (`devhub-app://shell`, the
  default session) — so a browser tab, whatever runs in it, reaches no
  handler; a test fails on any handler registered another way.
- **Localhost, a token, no page.** The endpoint listens on `127.0.0.1`, on a
  port the system chooses, at `/devtools/browser/<token>`: 128 bits per
  Agent, revoked when the Agent goes or its Workspace's Agents' access is switched off. An
  upgrade with an `Origin` header is refused (every browser sends one;
  Playwright sends none), as is a `Host` that is not this address; there is
  no `/json` discovery. The trust boundary is the user account, as for the
  control socket.
- **Remote Agents** use the CLI, over the control socket DevHub already
  forwards; `cdp-endpoint` is refused on a host. Files (screenshots,
  uploads) are this Mac's; on a host a screenshot comes back in `--json`.
- **A file leaves this Mac for a site only as the person allows**
  (**Files: downloads and uploads**, above): asked each time, or from
  inside the Workspace's folder when they left it to Agents. An Agent's
  downloads land in its Workspace's folder, never elsewhere.
- **The audit log**, `<profile>/browser-audit.jsonl`: every Agent action on
  both roads — time, Agent, road, tab, URL, verb or method, what it acted on,
  outcome. **Typed text is logged by its length only.** A burst of reads is
  one line. Kept 30 days. `browser log` prints the Agent's own.
- **Visible driving**: the toolbar and the strip say an Agent operates a
  page, and which tab, for as long as it does (**Operated pages**).
- **The kill switch** is the off switch: it stops every Agent at once — a
  script mid-statement — and leaves the person's tabs alone.
- **Cookies from the person's browser come in only by their hand**
  (**Importing cookies from Chrome or Edge**, above): one profile, the
  sites they check, decrypted in main and set straight into the profile;
  the store's copy is deleted as soon as it is read.
- **Scripts** (`browser run`) have no road of their own to Chromium: each
  call is one the CLI could make, through the same allowlist, and the script
  runs with no Node in reach, in a worker DevHub can end at any moment.

## Seeing the Agent

While an Agent drives the tab in front, **a cursor of its own** shows where
it looks and acts (`main/browser/agentCursor.ts`):

- it glides from where it was to each target — a press, a field it types
  into, a hover, a select, a scroll, the element of a ref it names — over
  120 ms plus a quarter of a millisecond per pixel, at most 300 ms
  (`glideMs`; `--ease-standard`, a change of place in `docs/motion.md`);
  a move of under 8 px, and its first appearance, are at once;
- a press is a ripple; typing is a small "typing" caret on the cursor;
- the element pressed or typed into gets a soft outline (a ring, no side
  bar) with its role and name as a small label, for a second;
- a read — a snapshot, a screenshot — is a brief frame round the page.

**The cursor gets there first, then the act.** Each input of an Agent's —
a mouse move, press, release or wheel (`Input.dispatchMouseEvent`), a key
or typed text — is held at the tab's one attachment (`DebuggerMux`) until
the cursor has arrived where it acts: the person sees it go to the button,
then the press land there with its ripple, not a press and a cursor
catching up. Arrived is what the window's document drew, not a clock in
main: each glide is numbered, and the document says when its transition
has drawn the cursor at the glide's end (at once under Reduce Motion, where
it jumps), however late it got the state or drew it. A document that does
not say so within 2 s past the glide is an anomaly, said in main's log,
and the act goes then. One mechanism for every road (a CLI verb, a script, a CDP
client) and every pointer act (`click`, `hover`, `drag` — each end of it —,
a wheel, a checkbox of `fill-form`); a key or typed text waits for the
cursor to reach the field it types into, on its way since the field was
focused. The verb still answers once its act
is done, so a click across the page takes up to 300 ms longer, and a click
where the cursor already is no longer at all. It waits only while the
cursor is on the person's screen: a tab not in front, a browser not shown,
wait for nothing. Switched off while the cursor glides,
the act is refused at once and never reaches the page; the person taking
over or moving over the page hides the cursor, which ends the wait there,
and what follows is as for any take-over (the CLI's verb in flight runs
on; the CDP road holds its next command).

With reduced motion the glide is a jump — the act waits for nothing — and
the ripple and frame are still. Which it is, is the overlay's own
`prefers-reduced-motion`, read at each move.

**Drawn by DevHub, never in the page.** The cursor is drawn by the page's
overlay, a view of DevHub's own over the operated page
(`src/pageOverlay/PageOverlayApp.tsx`, **What is over a page**): a page can
neither see it nor break it — the test checks nothing is added to the page.
The person's pointer does not reach an operated page at all
(**Take-over and hand-back**; the test presses on it with a real pointer
under Xvfb and the page hears nothing). Element boxes come
from the debugger (`DOM.getContentQuads`) in the page's CSS pixels and are
scaled by the page's zoom, the one DevHub set (**Zoom**), into the
document's; the screen's pixel ratio does not enter. Chromium sends the
page a mouse move when content changes under a pointer at rest, at the last
place it knows, which after an Agent's press is the press: only a move away
from there is the person's, and takes the cursor away. The element followed is measured again every 120 ms
while the cursor shows, so it stays on it while the page scrolls.

**When.** Only while an Agent operates the tab in front (**Operated
pages**). It goes at once
on a take-over, when switched off, and at the end of the Agent's turn. A
tab not in front draws nothing.

**Every road.** It is fed by the commands an Agent sends through the tab's
one debugger attachment, which the CLI's verbs, scripts and CDP clients all
go through, after the allowlist:

| Road                  | Cursor and ripple                     | Box and label                                                                                                                                                                                           | Typing                               | Reads                                                   |
| --------------------- | ------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------ | ------------------------------------------------------- |
| CLI verbs             | yes                                   | yes (by ref)                                                                                                                                                                                            | yes                                  | `snapshot`, `take-screenshot`                           |
| `browser run` scripts | yes                                   | yes (by locator)                                                                                                                                                                                        | yes                                  | `ariaSnapshot`, `screenshot`                            |
| CDP (Playwright)      | yes: every `Input.dispatchMouseEvent` | when Playwright measures the element first (`DOM.getContentQuads` / `scrollIntoViewIfNeeded` by object, as its `click` does); not for an action done in the page's own JS (`dispatchEvent`, `evaluate`) | yes (`Input.insertText`, key events) | `Page.captureScreenshot`, `Accessibility.getFullAXTree` |

What a CDP client does inside a frame's own session (an out-of-process
iframe) is not drawn: its coordinates are the frame's, not the page's.

## Operated pages

An Agent **operates** a page from its first act on it in a turn — a verb of
the CLI, a script's call, a CDP command — until that turn ends: the prompt
is the person's again (its status moves into idle, background or an
error). Not act by act: an Agent's acts come seconds apart, and a page that
flickered between "the Agent's" and "nobody's" between them is what the
person cannot work with. It is one fact, kept in the model with the other
pages an Agent touches in its turn (`AppModel.touchPage`, `touches`), and
everything an Agent at work on a page changes reads it:

- the page is **held in front** (`main/browser/agentHold.ts`): unthrottled,
  drawn while its tab is kept (parked, rule c of **A tab is a view**);
- the toolbar takes the accent and names the Agent (「<Agent> が操作中」),
  the strip's tab and every pane showing the page wear the Agent's colour;
- what in the toolbar acts on the page (back, forward, reload or stop, the
  address, a comment) is disabled until the person takes
  it over, as the page itself takes none of their input;
- the Agent's cursor is drawn over it (**Seeing the Agent**);
- its downloads land in the Workspace's folder and its file chooser is held
  for the Agent, and a link of it to another app is refused.

**Operated off screen.** While a page of a Workspace's browser is
operated and no pane on screen shows it (another Workspace in front,
another tab of the layout, another web tab in its pane), a notice at the
window's top right says 「<Workspace> のブラウザをエージェントが操作しています。」
with 「開く」, which brings the page on screen, and 「引き継ぐ」, which
brings it on screen and takes it over (the toolbar's 引き継ぐ and
`Cmd+Q Cmd+T`, `BrowserHost.takeOver`). One notice per browser, bound to
the operation (`main/browser/operatedNotices.ts`, `NoticeBoard.conditions`):
it is out of sight once the page is on screen however the person got there,
drawn again when they leave it while the Agent still operates it, and gone
at the turn's end or the take-over. Its close puts it away until that
operation ends; the next operation is a new notice. It is not in the notice
history.

A popup opened from an operated page is operated with it. It ends early
when the person takes the browser over, when an Agent asks them
(`browser ask`), when the Workspace's browser is switched off for Agents,
and with the Agent. An Agent whose turns DevHub cannot read (a plain
command with no detector for its screen, status `unknown`) operates a page
until the person takes it over or the Agent ends: there is no end of a turn
to read, and a timer would be a guess.

## Take-over and hand-back

**The person takes over by saying so.** An operated page (**Operated
pages**) takes none of the person's input, and no input of theirs hands it
over: an Agent's acts come seconds apart, and a click, a scroll or a key
in between that took the page away left the Agent failing half-way.

- **While a page is operated** its pane's page slot lies over it
  (`OperatedGuard`, `shell/pageHost/BrowserPage.tsx`) and takes every
  press, scroll and drag, so the page hears none; its keys are kept from it
  in `before-input-event` (`WorkspaceBrowserImpl`) once DevHub's chords
  have been read. Nothing is drawn over the page until the person reaches
  for it: then, at its foot, 「<Agent> が操作中です。ページを操作するには引き継いでください。」
  with **引き継ぐ**. The toolbar stays the person's (the address, Back,
  Reload, the tabs): it is DevHub's, not the page's.
- **Take over** is the toolbar's 引き継ぐ, the one at the page's foot, or
  `Cmd+Q Cmd+T`. A page no Agent operates is the person's as any browser
  page is.
- From then until **hand back** (`Cmd+Q Cmd+T`, the button), the CLI refuses
  the Agent's verbs ("the person has the browser", `wait-for --handed-back`
  waits) and the CDP endpoint **holds** its commands — Playwright reads a hold
  as a slow step, not a failure — and runs them in order after.
- **An Agent asks** with `browser ask "Enter the code from your
authenticator"`: the browser is the person's at once, the tab in front
  comes to its pane with the question as the page's notice (DevHub's
  notice naming the browser, `page-notices.md`), and the verb answers when they
  hand back (exit 0) or press **できない…** with their words (exit 1).
  The request lives as long as the asking command waits on it: the command
  going away (interrupted — the person's instruction to an orchestrator's
  member interrupts its turn — killed, its connection closed) or its Agent
  closing withdraws it (`BrowserDriver.ask`, told by the control socket's
  connection closing). The question's notice goes; the person keeps
  the browser, since they may be in the middle of it, and hands it back
  when done.
  An orchestrator's task member asking is also raised to the person as a
  `browser_handover` escalation on its task, which stands while the member
  waits (neither the hour nor its running turn withdraws it): handing back
  closes it and the member goes on, its 「できない」 declines the ask with
  their words, and its 「ブラウザを開く」 link opens the member beside its
  browser (`docs/orchestrator.md`, "Handing the browser to the person"). An
  Agent on no task is asked in the browser alone, as here.
- **Two Agents** of one Workspace share the browser but each has its current
  tab; they contend only for a site's session (one signing out breaks the
  other). That is declared in the plan as a scope, `browser:<site>`
  (`docs/orchestrator.md`, "Scopes and conflicts").

## Comments on a page

The person points at something on a page and says what is wrong with it,
and the Agent beside them gets the words with what finds that element:
"このボタンの余白を詰めて", on the button, sent to the Agent.

**Picking.** The toolbar's pick button (an arrow over a box), `Cmd+Shift+C`
over the page or the toolbar (Ctrl off the Mac, as a browser's own element
picker), or the command line's **Comment on an element of the browser's page**
starts picking in the tab in front. The element under the pointer is
highlighted in amber, and a click adds a comment on it — and picking goes
on, so several elements are picked one after another. **Esc** (over the page
or in the drawer), the button again, or **Done** stops it, and so does the
tab in front changing. While picking, a click is DevHub's: the page hears no
press. Only a web page (`http(s)`) is picked in; elsewhere the button is
disabled and the command says why.

**The drawer**, under the toolbar, in DevHub's own chrome (the page is laid
under it, as under the notes): while picking, what to do; then each comment,
numbered as its pin, with the element (`<button> Save`, its selector and
page on hover) and a field for the words, which takes the keys at each pick;
a ✕ removes one. Under them, **Send to <Agent>** (`Cmd+Return` in a field):
the words as written go with it. A comment with no words is sent as context
("this element"). What the last send came to is said there: sent, delivered,
or not delivered.

**Pins.** Each comment on the page in front is a numbered amber mark at its
element's corner, drawn — as the Agent's cursor is — by the page's overlay
(`commentPins.ts`, `PageOverlayApp.tsx`), never in the page; over an
operated page, a thin outline round the element too. Over a page no Agent
operates the overlay is a box at each mark alone, so the element stays the
person's to press (**What is over a page**). Where each
element is is measured again every 300 ms while the Workspace has comments
on that page, so a pin follows a scroll, a resize, a zoom and a reload.

**Nothing of it is in the page, or the Agent's.**

- The highlight and the click are Chromium's own picker
  (`Overlay.setInspectMode`), drawn by the compositor, not by a node; a
  click is told to DevHub (`Overlay.inspectNodeRequested`) and never
  reaches the page. Picking off is `Overlay.disable` as well: with the mode
  `none` alone the page heard no click any more (measured on this Electron).
- An element is named, and found again, in an **isolated world of
  DevHub's** (`DEVHUB_WORLD`, `Page.createIsolatedWorld`,
  `elementIdentity.ts`): it shares the page's DOM and nothing else, so the
  page sees no global, no node, no listener of DevHub's, and nothing the page
  redefines (`querySelectorAll`) reaches DevHub's code. The test measures it:
  the page's globals, its nodes, a `MutationObserver` on its document and
  its click listeners are the same before and after picking.
- These commands go through the tab's one attachment by a road of DevHub's
  own (`DebuggerMux.devhub`): a fixed list of methods, not gated, not drawn
  by the Agent's cursor. DevHub's world is kept from Agents as Electron's is
  (**Worlds**): its contexts are never told, it is not reachable by id, and
  no Agent may create or join a world by its name.

**What finds the element** (`elementIdentity.ts`), taken at the pick:

- **a CSS selector**: the element's test id (`data-testid`, `data-test`,
  `data-test-id`, `data-cy`), else its `id`, `aria-label` or a field's
  `name`, when it matches this element alone; else a path of child steps
  (`tag:nth-of-type(n)` where siblings share the tag) from the nearest
  ancestor that has one, or from `body`;
- **an XPath** from the root, indexed where siblings share a tag;
- **its text** (or label, alt, placeholder, title), folded, at most 200
  characters — never a field's value, which may be a secret;
- **its box** in the viewport, in CSS pixels;
- **a picture**: the element with a margin, cut from the page
  (`Page.captureScreenshot` with a clip, at most 1200×900, a JPEG), without
  the highlight.

**When the page changes.** The selector is tried first, then the XPath. A
comment whose element is found is pinned where it is now; one whose page is
in front but no longer has it is **detached**: listed as "Not on the page
now", its pin gone, still sent — said so in the message — and never dropped.
Found again (the page came back, a reload), it is pinned again. A comment on
another page says which page. Source locations (a framework's own
development data) are not looked for.

**Sending.** One message to the Workspace's Agent — the one last selected in
the Workspace (the one the area is beside), else its only Agent; with none,
Send is disabled and says so — through the same queue as every message
DevHub sends (`AgentInjectionQueue`), so it waits for the Agent's prompt.
While it waits it is the queue's alone, and not kept across a restart of
DevHub: the drawer waits to hear what became of it (to put the comments
back if it never went), and a restart ends that wait, so comments waiting
then are lost (`docs/agent-gui.md`, "What DevHub queued to say to an
Agent").
Its origin is `browser-comments`: the conversation marks it _Sent from the
browser: comments on the page_. The pictures are its image blocks (a
terminal Agent is told their paths). The text, for each comment in order:

    The person commented on 2 elements in DevHub's browser:

    1. このボタンの余白を詰めて
       - Page: https://app.example.test/settings (Settings)
       - Element: <button> "Save"
       - CSS selector: `[data-testid="save"]`
       - XPath: `/html/body/main/form/button[1]`
       - Box: x 100, y 120, 140×40 (CSS px in the viewport, when picked)
       - Picture: 1 of the attached

Sent comments leave the drawer at once. A delivery that fails (the Agent
ended, the message was cancelled) puts them back, said. The pictures one
message carries are at most 20 MB; past that a comment goes without its
picture.

**For an extension.** An extension's page may ask for one element
(`browser.pickElement`, the `browser.pick` capability;
`docs/editor-extensions.md`, "UI services and UI state"): Review Relay's
"comment on an element", say. It is the same picker on the tab in front, at
its pane, the drawer saying for whom ("Click an element
on the page for Review Relay", with **Cancel**), and one click: the element is
named in DevHub's world as above and what finds it — the page's URL and
title, the selector, the XPath, the tag, its text, its box — is the
extension's answer, and picking ends. Nothing else of the page goes: no
picture is taken, and nothing is added to the drawer or pinned, since the
comment is the extension's, in its own list; the drawer and its pins are
DevHub's own comments alone. Esc, Cancel, the toolbar's button, the drawer's
own picking, another extension's pick and the tab in front changing end it
with no element, which the extension is told. Refused, said to the
extension, are a page that is not the web and a tab in a secret container,
nothing of which leaves DevHub. The browser stays shown; the extension shows
its page again when it wants to (`pages.show`).

**Kept.** A Workspace holds at most 30 comments (one more is refused, said).
They are its own: kept in memory, and the full session's in
`<profile>/browser.json` (`comments`: Workspace → comments) across a
restart; a secret container's comments are this run's only, as nothing of a
secret container is kept. The pictures are files under
`<profile>/browser-comments/`; one goes when its comment is removed, and a
sent one is kept a day for an Agent that reads it by its path. A closed
Workspace's comments go with it.

## Out of scope

Importing from a browser other than Chrome or Edge, or on Windows;
extensions; a password manager or autofill;
DevTools on a site; a person-only browser with no Workspace; downloads and
uploads for host Agents; "proceed anyway" past a certificate error.

## What to verify on a Mac

- A page's view on Retina: its scrolling, a still taken under a menu, a
  sheet or a toast and the view back after it, and a zoomed page's
  sharpness (**Zoom**).
- A page not seen that an Agent works on: hidden with its throttling off
  (rule c); whether it draws and CDP's screenshot comes, or it must be
  parked as on Linux.
- A popup with features (rule f) opening as a small window of its own over
  DevHub's, keeping its opener, and closing with it.
- Driving a tab that is not on screen, with the window covered, minimized
  or on another Space and the display asleep: on Linux under Xvfb a page an
  Agent works on runs and reads `visible` (`test/browser`, `agentHold.ts`);
  macOS occludes windows and naps apps of its own, against which the app
  holds a `prevent-app-suspension` power-save blocker while an Agent works
  on a page.
- The traffic lights and the title bar's trailing button in both chromes.
- Permission prompts for camera and microphone (macOS asks the app first).
