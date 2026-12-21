# DevHub from a phone: the web UI

DevHub can serve itself to a browser — above all a phone's, over
Tailscale — so that the person can do from the phone nearly what they do at
the desk: see the Agents, read and talk to one in its conversation (pictures
included, both ways), answer its questions and permission prompts, follow
the Orchestrator, open every row's menu, and set — or stop — what the
Workspace's Agents do with its browser and its terminals. It is **off by
default**.

It is DevHub's own renderer, not a second app. The page is built from the
same React components the window's pages draw — the Sidebar, the
conversation pane, the Orchestrator board — and it
reaches main through the same bridge calls those pages make, carried over
HTTP instead of Electron's IPC, each one on an explicit list of what a phone
may ask (below).

## The panes

The window shows the Sidebar and the selected Workspace's panes side by
side. A phone shows **one pane at a time**, each filling the screen:

- **Sidebar** (`/agents`): the Workspaces and their Agents as the window's
  Sidebar draws them, with the Orchestrator row. Tapping an Agent opens its
  conversation; tapping the Orchestrator opens its board.
- **Conversation** (`/agent/<id>`): the Agent's pane as on the desktop — a
  GUI Agent's conversation (entries, questions, the composer, interrupt,
  held messages, permission prompts). A back arrow at the top left returns to
  the Sidebar; the pane's status bar is a sheet from its foot (see "The
  status sheet").

The Orchestrator (`/orchestrator`, a task `/task/<id>`) is the window's
Orchestrator board in the place of the conversation.

**A Workspace's other panes are not on the phone** — no Review, browser
tab, terminal or Editor. Of them the phone keeps only what the Workspace's
Agents may do with its browser and its terminals, in the status sheet. What the phone asks that such a pane would show (a file
opened in the Editor, say) is shown there, on the desktop ("What a phone
may do").

Below a width of 900 CSS pixels one pane is shown at a time. At or above it
(a tablet, a desktop browser) the Sidebar stays beside the other pane.

## Addresses and Back

The page is one document whose address follows what is on screen, with the
History API: every pane above has its own path, opening one pushes it, and
the browser's Back and Forward move between them — Back from a conversation
returns to the Sidebar, Back from a task returns to the board, rather than
leaving the page. Each path is a deep link:
reloading it, or opening it from a bookmark, shows the same pane. The server
answers every one of these paths with the page itself (unknown paths too:
the page then shows the Sidebar and says the address named nothing).

What the phone shows is the phone's alone. Choosing an Agent on the phone
does not change what the window at the desk shows, and the window's
selection does not move the phone: the page's router is its selection.

## How the page reaches DevHub

- **One page.** `web.html` is an entry of the same Vite build as the window's
  pages (`src/web/`), served by the web server from the built `dist/shell`
  directory with the palette written in as the window's pages are
  (`shellPageProtocol.served`). The components read `window.devhub` as on the
  desktop; on the web it is a bridge (`src/web/bridge.ts`) whose every member
  is either a call to the server, a subscription to its stream, something the
  phone answers itself (the selection, the clipboard, links, its menus), or
  — only for what has no way to the phone yet — refused with a message
  saying it is not available on the phone. Nothing is silently answered
  with a default.
- **Calls**: `POST /api/call` with `{ call, args }`. The server answers only
  a call on its table (`main/web/webCalls.ts`), each mapped to the window's
  own handler when that handler reads nothing of who asked, else to the
  service in main it reaches: some IPC handlers decide by which page sent a
  request (`event.sender`), and the phone is none of them. Every argument is
  checked as the IPC handler checks it.
- **Bytes**: the calls and the stream are JSON, so a `Uint8Array` (a
  picture an answer embeds, a deck's slides) travels as
  `{ "$bytes": "<base64>" }` and is a `Uint8Array` again on the other side
  (`ipc/webWire.ts`).
- **Pushes**: `GET /api/events`, one server-sent-events stream per open page,
  carrying the projection's pushes (`AppController.send` hands each to the
  web as it does to the window's pages) and the events of the conversations
  the page attached. Each push is made JSON once for every stream, and a
  stream opened (again) is sent the latest of each first. A stream has
  backpressure (`main/web/sseWriter.ts`): past 1 MB in its socket, a push
  that is a whole state (the snapshot, the board, a Workspace's browser…)
  waits as the latest of its kind only, a conversation's events wait in
  order, and once those pass 1 MB too — or the socket has not drained for
  60 s — the stream is closed, said in main's log; the page's `EventSource`
  opens it again and attaches its conversations afresh, so nothing is
  silently lost and a phone gone quiet costs main at most about 2 MB. TCP
  keepalive is on, so a phone that vanished is found.
- **Conversations**: a conversation the engine runs is followed by main
  itself over a port of its own to the engine (as a window's page would be),
  and relayed to the page; one run in main is read from its registry.

### What a phone may do (the allowlist)

**What the phone asks does exactly what the desktop does.** A call on the
list is never refused because it came from the phone (a command line other
than the phone's commands is: below). A call whose effect is drawn on the
desktop — a sheet (`openModal`) or the quick pick (choosing a container,
dropping an Orchestrator fork with the person's words), a native dialog
(saving slides), a
file in the Editor, an Agent carried on in a terminal — runs there, the
desktop shows it, and the phone says that it happened on the desktop. The
security model is the sign-in, the origin and Host checks, and no secret in
an address; a call is refused only when it would be unsafe, and none of the
window's asks is.

On the list:

- **Reads**, and their pushes: the snapshot (Workspaces, Agents, statuses),
  the appearance and theme, the repository status, the usage limits, the
  agent profiles, the Orchestrator board, the configured agent actions.
- **Intents**: every intent the window dispatches, through the window's own
  `dispatch` (stopping, renaming, starting Agents, the Workspace picker…).
  The selection intents (`select_context`, `show_orchestrator_view`,
  `leave_orchestrator_view`, `navigate_history`) never leave the phone: they
  move its router, so a tap on the phone never moves the window.
- **Conversation**: everything the window's conversation pane reaches but
  attaching (which is the stream's): commands (messages with pictures and
  MCP included), rewind, drafts, the CLI's defaults, `/resume`, MCP sign-ins,
  continuing in a terminal or the GUI, restarting a session, the 5-hour
  limit's answer, and an answer's files: resolving paths, reading embeds,
  opening a file (on the desktop).
- **Not an Agent's goal.** A `conversation.command` of kind `goal` (set,
  pause, resume or clear, from the composer's `/goal` or the goal bar's
  buttons) is refused before anything runs (`PHONE_GOAL_REFUSAL`,
  `main/web/webCalls.ts`), with words that say to do it in the desktop's
  DevHub, and that ordinary messages still go from the phone. The goal came
  after the phone's surface, which gains no capability: the bar is still
  drawn, a press says so.
- **Sidebar and Agents' pages**: `openModal`, `closeWorkspace`,
  `continueAgent`, `attachContainer`, `runAgentAction`, `answerAgentFailure`
  (a remedy on an Agent's failure notice), `devhubSessionAgent`,
  `openLinkedFile`, saving slides (`saveSlidesPdf`, `saveSlideImages`).
- **Orchestrator**: answer an open question, send a request or an
  instruction, direct mode, resume a task's Agent, start and restart it, its
  mode, its forks, pins, a file it names (on the desktop), an escalation's
  pictures.
- **The Workspace's switches** (`setAgentAccess`): the browser's mode and
  the terminals' access, on the Workspace the phone's page shows (the
  window's status bar runs their commands, which act on the desktop's
  selection; below).
- **A press's command** (`runCommandLine`): the buttons of the pages the
  phone shares run their commands (`shell/window/runCommandLine.ts`), and
  the phone's line runs only those of `model/phoneCommands.ts`, each the
  act of a call above (the Workspace picker and the Issue assignment on the
  desktop, the Orchestrator's start, its re-check and its modes), named alone. Any other
  line — another command, words, a range, `--help` — is refused, saying
  so, before anything is read or run: the line gives the phone nothing it
  did not have.
- **The page's own, by its stream**: the escalations it has an answer being
  typed for (`setEscalationDrafts`), held for the person with the window's
  own — the Orchestrator holds the union — until the stream closes; and
  what Copy Link or Copy Markdown Link copies for a `devhub:` link
  (`devhubLinkText`), put on the phone's clipboard.
- A call that may stop to ask on the desktop (closing a Workspace with
  work in it, dropping a fork holding the person's words, the Workspace
  picker) says on the phone that DevHub asks there.

Not on it — answered by the page itself, or with no way to the phone yet:

- what the window's pages tell main about themselves: tooltips, the
  pointer, focus, popups and lightboxes over views, the window's title, its
  layout;
- a terminal (an Agent's or the Workspace's) and dictation: see "Not done
  yet";
- making a sign-in code: only DevHub's own window does.

## Menus, files and the desktop

- **Row menus.** A **long press** is a right click (`src/web/longPress.ts`):
  held still for half a second, a finger raises a `contextmenu` where it
  is, so every row that has a menu on the desktop opens it on the phone.
  Android raises one by itself and iOS does not; one menu opens per press
  either way. A press that opened a menu is not also a tap; one on words
  nothing answers leaves them to the browser to select. The menu the window
  shows natively is drawn on the page as a sheet from the bottom
  (`phoneUi.tsx`): its items, separators, greyed items, a submenu's items
  under its name; arrows move, Escape or a tap outside closes it.
- **Pictures** in an entry, an answer's embeds and an escalation's draw as
  on the desktop: read where the window reads them, and a picture by its
  `https` address is let in by the page's policy (`img-src … https:`).
- **Links**: an `http(s)` link opens in the phone's own browser. A DevHub
  file link (an answer's path, a `devhub:file` link, a file the
  Orchestrator names) shows the file and lines it would open, with **Open
  on the desktop**: the file opens in the Editor there, and the phone says
  so.
- **Attachments**: the composer's picture button (the phone's page only:
  the window attaches by paste and drop) picks PNG, JPEG, GIF or WebP
  pictures from the phone's library or camera — the types listed, so iOS
  hands a photo over as JPEG — and they are sent with the message as the
  desktop sends them. The same button is in the composer at the foot of a
  task's popover on the Orchestrator screen, for an instruction or an
  answer (`docs/orchestrator.md`, "Pictures with the person's words").

## The status sheet

The window's status bar is on the phone as a sheet (`StatusSheet.tsx`):
**a swipe up from the bottom edge**, or a press or swipe on the handle at
the pane's foot, opens it; the scrim, Escape or 閉じる closes it. It lists
the items the pane on screen registered (`shell/statusBar/registry.ts`) —
the same items, from the same pages, as the window's bar draws — stacked,
left side first, each usable there: a set of choices as a segmented
control, a switch, a command, a card opened under its row. A finger has no
tooltip, so each row says its item's under it.

An Agent's page's items are its conversation's switches (hold the
Orchestrator's instructions while it is held) and what the Agent may do
(statiolake/project-items#239):

- its Workspace's **terminals' access**, **Full access**, **Text only** or
  **Off** (`docs/terminal-permission.md`) — on the phone only: it has no
  terminal to focus, where the window's bar shows it (#312);
- the Agent's own **browser grants** (`docs/browser.md`, "What an Agent
  may do"), the same item as on its page in the window: its card checks
  **フルセッション** and **プライベート** for this Agent. Unchecking both
  stops this Agent at once — a command or `browser run` script of its in
  flight stops at its next step, its held commands are refused, its ask is
  answered, its CDP connections close; the tabs stay as they are. The
  third grant, sending files without the person confirming, is set on the
  desktop only: the phone sets no more than the Workspace's browser mode
  let it before grants were per Agent. The row says whether the Agent is
  acting on a browser page now.

Both are set with the window's own call (`setAgentAccess`, naming the
Workspace, and the Agent for a grant), and the snapshot says them back
(`WorkspaceWire.agentAccess`, `AgentWire.grants`), so the phone and
the window draw them from the one fact.

## When the page cannot start, or stops

**The page is never empty.** From its first moment it says it is connecting
to DevHub, and every way its start can end is drawn (`src/web/main.tsx`,
`pageStart.ts`):

- **Signed in**: DevHub's panes.
- **Signed out**: only when DevHub itself says so — a 401 from
  `/api/session`, or a code `/api/signin` refused (400, 401). The page says
  why and how to sign in.
- **DevHub cannot be reached**: the request failed (no network yet — a phone
  reloading the page as it comes back from the background often asks before
  Tailscale is back), did not answer within 15 seconds, or was answered with
  any other status (`tailscale serve` answers 502 while DevHub restarts). The
  page says which, with **Try again** (it loads the page again). It does not
  send the person to a QR code for it: their sign-in is likely fine.

A page that waited on that first request without a word, or whose request
failed with nothing to draw it, was an empty page: on a phone in dark mode, a
black screen that said nothing.

Once DevHub's panes are drawn, what nothing caught (`error`,
`unhandledrejection`) is shown at the page's bottom edge, with whatever was
raised before the panes were drawn; a pane that threw while drawing is
replaced by the page's last catch (`shell/PageBoundary.tsx`), which fills
the screen with the failure, its technical details and **Reload**. A stream
the server closed is checked the same way as the start: a sign-in that ended
shows the sign-in, DevHub out of reach or a stream that stopped is said with
the advice to reload. The phone has no way to main's log; what it shows is
the report.

## Signing in a phone

1. In DevHub, open **Settings → General → Phone** and choose **Show QR code**.
2. Scan it with the phone's camera and open the link.

The code works **once, for 5 minutes**; while it is shown, a new one takes
its place when it runs out. It is made only in DevHub's own window: nothing
the page or the network can send makes one. It travels in the address's
fragment (`#signin=…`), which a browser does not send in a request, and the
page removes it from the address bar and the history (`replaceState`) as it
signs in.

The phone then stays signed in for **7 days**, also across DevHub restarts.
Within the last day the page says when the sign-in ends and how to renew it
— read a new QR code the same way; nothing extends a sign-in by itself.
**Sign out** in the page's menu ends that phone's sign-in; **Sign out every
phone** in Settings ends them all.

## Turning it on

In `settings.toml` (there are no fields for it in Settings yet):

```toml
[web]
enabled = true
host = "127.0.0.1"   # the default
port = 8787          # the default
url = "https://<machine>.<tailnet>.ts.net"   # what the phone opens; see below
```

Restart DevHub.

## Reaching it over Tailscale

Two ways, in the order to prefer:

1. **`tailscale serve`** (recommended). Keep `host = "127.0.0.1"` and run
   `tailscale serve --bg 8787` on the machine. The phone opens the
   `https://<machine>.<tailnet>.ts.net` address; Tailscale terminates TLS and
   only devices of the tailnet can connect. Do not use `tailscale funnel`: it
   puts the page on the public internet.
2. **Listen on the Tailscale address.** Set `host` to the machine's `100.x`
   address (`tailscale ip -4`). The page is then plain HTTP, though inside
   Tailscale's own encrypted tunnel, and the session cookie has no `Secure`.

`host = "0.0.0.0"` is accepted and is the person's own risk: it listens on
every network the machine is on.

## Authentication and exposure

- Every request but the page's own files and `/api/signin` needs a session:
  256 random bits in an HttpOnly, `SameSite=Strict` cookie (`Secure` behind
  `tailscale serve`). DevHub keeps the sessions in its user-data directory,
  in `web-sessions.json` (mode 0600), each by the SHA-256 of its secret —
  the file signs nobody in — and compares them in constant time. A sign-in
  code is 192 random bits, kept only in memory, good once for 5 minutes. The
  event stream is a request like the others: no session, no stream, and a
  session ended (signed out, or every phone signed out) closes the streams
  it had open.
- No secret is ever in an address: the session is the cookie, the sign-in
  code the fragment.
- The `Host` header must be `localhost`, an address, or a `*.ts.net` name:
  a web page elsewhere cannot reach the server by pointing its own name at it
  (DNS rebinding).
- A POST must be `application/json` and, when it carries an `Origin`, from
  the same host: no cross-site form or script can send a call. The stream is
  a GET that changes nothing.
- Only a call on the table is answered (above); an unknown call, or an
  intent not on it, is refused with 403 and changes nothing.
- Responses carry a content-security-policy: scripts only from the page's
  own files (`script-src 'self'`, workers `'self' blob:`), connections only
  to itself, pictures of its own, `data:`, `blob:` and `https:` (a message's
  picture by its address, as the window draws it), nothing framed and no
  framing. Styles also allow inline ones
  (`'unsafe-inline'`): the palette is written into the page as the window's
  pages have it, and the conversation's renderers (diagrams, code
  highlighting) insert their own. Plus `no-store` and no referrer.
- A sign-in's body is limited to 4 KB; a call's, from a phone signed in,
  to 48 MB — room for a message's photos (base64) and a deck's slides.
- Whoever holds a signed-in phone can talk to the Agents — and an Agent can
  run commands — **answer their permission prompts** (allow a command, an
  edit, a tool), and answer the Orchestrator's questions: what the person
  could do at the desk in those panes. Sign a lost phone out from Settings.

## Where it lives

- `apps/desktop/web.html`, `src/web/`: the page — its router (`router.ts`),
  its bridge (`bridge.ts`), the layout (`WebApp.tsx`) around the desktop's
  components, the status sheet (`StatusSheet.tsx`), menus and the
  desktop's notices (`phoneUi.tsx`), the long press (`longPress.ts`),
  where the page stands as it starts (`pageStart.ts`).
  `src/ipc/webWire.ts`: bytes on the wire.
- `apps/desktop/src/main/web/`: `webServer.ts` (serving the page,
  authentication, `/api/call`, `/api/events`), `webCalls.ts` (the allowlist:
  each call and what it reaches), `webConversations.ts` (following the
  conversations a phone attached), `webSessions.ts` (sign-in codes and
  sessions), `webSignIn.ts` (Settings → Phone's QR code, `ipc/web.ts`).
- The Settings group is `settings/PhoneGroup.tsx`. The server is started
  from `main/shell/bootstrapShell.ts` when `[web] enabled`, with what it
  reaches from `AppController` (`webCallTargets`, `webConversations`,
  `onWebPush`). The config is `model/config.ts`
  (`WebConfig`); the wire carries it so that saving Settings keeps it.

## Not done yet

- Settings fields for `[web]` (Settings → Phone shows the QR code and the
  phones signed in; the values are edited in the file).
- A terminal Agent's pane: the page says to open it on the desktop. A
  terminal's tmux control client runs in the pty host and talks to its page
  over a port of its own, attached by the page's web contents
  (`TERMINAL_CHANNELS.attach`, keyed by the sender). The phone needs a port
  to the pty host held by main, as the conversations have to the engine
  (`webConversations.ts`), its messages relayed on the stream and its input
  sent as calls, and the window's terminal renderer (`shell/terminal/`)
  drawn over that relay; plus a size of its own, since tmux sizes a client
  by its page.
- Dictation: the phone's microphone would have to be carried to the
  desktop's recogniser.
- A photo from the phone is sent whole, as a pasted picture is on the
  desktop: nothing scales it down first.
