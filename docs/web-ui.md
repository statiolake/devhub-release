# DevHub from a phone: the web UI

DevHub can serve itself to a browser — above all a phone's, over
Tailscale — so that the person can do from the phone nearly what they do at
the desk: see the Agents, read and talk to one in its conversation (pictures
included, both ways), answer its questions and permission prompts, follow
the Orchestrator, open every row's menu, and set what an Agent may do with
the browser. It is **off by default**.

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
tab, terminal or Editor. What the phone asks that such a pane would show (a
file opened in the Editor, say) is shown there, on the desktop ("What a phone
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
- **A copy begins in the press that asks for it.** A phone's browser writes
  its clipboard only for a write that begins there, and takes one whose words
  are still being made (a `ClipboardItem` of promises): so the write begins at
  once, and is given what it copies when it is there (`CopyMaking`,
  `ipc/clipboard.ts`) — a part of a long conversation still being drawn
  (`shell/conversation/copyAcross.ts`), a picture, a link's words or a file's
  path, asked of the desktop. What could not be made is said with its reason.
  A save needs none of this: the desktop asks where, and writes it there.
- **Calls**: `POST /api/call` with `{ id, call, args }`, the id made by the
  page for that call alone (_When the phone is out of touch_, below). The
  server answers only a call declared to be a phone's (_What a phone may do_,
  below), by its channel: with the handler that answers the window's pages, or,
  where that one lets in the window's document alone, with the phone's own
  beside it, which does the same work. Every argument is checked as the
  window's is, by the declaration. A refusal is the page's to say; what DevHub
  did not expect is said on the desktop too.
- **Bytes**: the calls and the stream are JSON, so a `Uint8Array` (a
  picture an answer embeds, a deck's slides) travels as
  `{ "$bytes": "<base64>" }` and is a `Uint8Array` again on the other side
  (`ipc/webWire.ts`).
- **The stream**: `GET /api/events`, one of server-sent events per open page,
  carrying the states a phone hears (the snapshot, the board, the usage
  limits…; `PHONE_STATES`, `ipc/phone.ts`) and the events of the conversations
  the page attached. A state reaches a phone as it does the window's pages
  ([window-and-pages.md](window-and-pages.md)): as the stream opens, main is
  asked how each stands (`stateNow`, `main/pageStates.ts`) and it is said, then
  each change as it is read for the window (`onPhoneState`), so the page asks for
  none of them. It is made JSON once for every stream. A stream has
  backpressure (`main/web/sseWriter.ts`): past 1 MB in its socket, a state
  waits as the latest of its kind only, a conversation's events wait in
  order, and once those pass 1 MB too — or the socket has not drained for
  60 s — the stream is closed, said in main's log; the page opens another
  (`src/web/link.ts`) and goes on with its conversations there, so nothing is
  silently lost and a phone gone quiet costs main at most about 2 MB. TCP
  keepalive is on, so a phone that vanished is found.
- **Conversations**: a conversation is followed by main itself over a
  port of its own to the engine (as a window's page would be), and relayed to
  the page. It is sent once, its end first, and after that only what is new of it (_A
  conversation is sent once_, below).

### What a phone may do (the allowlist)

**What the phone asks does exactly what the desktop does.** A call on the
list is never refused because it came from the phone (a command line other
than the phone's commands is: below). A call whose effect is drawn on the
desktop — the quick pick (choosing a container, dropping an Orchestrator fork
with the person's words), a native dialog
(saving slides), a
file in the Editor, an Agent's CLI opened in a terminal — runs there, the
desktop shows it, and the phone says that it happened on the desktop. The
security model is the sign-in, the origin and Host checks, and no secret in
an address; a call is refused only when it would be unsafe, and none of the
window's asks is.

A call or state is on the list when its declaration says so
(`phone`, [window-and-pages.md](window-and-pages.md)) and `ipc/phone.ts`
names its family. What only the phone's page asks is declared the same way, in
`ipc/webWire.ts`: what it asks of its stream (`PHONE_STREAM_CALLS`), and the
parts of a conversation that are sent after its end, a line of the command and
a link to copy (`PHONE_PAGE_CALLS`). What is not
declared a phone's is refused before anything runs (`main/web/webCalls.ts`),
and `main/web/webCalls.test.ts` holds the whole list, so that nothing joins it
unseen.

On the list:

- **States**: the snapshot (Workspaces, Agents, statuses), the appearance and
  theme, the repository status, the usage limits, the agent profiles, the
  Orchestrator board, the configured agent actions. Nothing else main tells
  the window is said to a phone.
- **Intents**: every intent the window dispatches, done as the window's is
  (stopping, renaming, starting Agents, the Workspace picker…). Only the
  window's moves its own keyboard, so the phone's is a call of its own
  (`PHONE_INTENT_CALLS`).
  The selection intents (`select_context`, `show_orchestrator_view`,
  `leave_orchestrator_view`) never leave the phone: they move its router, so a tap on the phone never moves the window.
- **The page's stream** (`PHONE_STREAM_CALLS`): attaching to a conversation
  (`attach`) and letting go of it (`detach`), and whether the
  stream is alive (`streamAlive`). Each names the stream, which must be one the
  same sign-in opened, and is answered knowing it.
- **A waiting message opened to change, and given up** (`PHONE_EDIT_CALLS`,
  `ipc/conversation.ts`): answered knowing the sign-in, whose edit it is. The
  stream breaking, as the phone is locked, does not give it up; its page
  leaving the conversation, the phone being signed out, or its having been away
  too long to go on from what it has does.
- **Conversation** (`PHONE_CONVERSATION_CALLS`, `ipc/conversation.ts`):
  everything else the window's conversation pane reaches: messages with
  pictures, stopping, answering, settings, MCP, rewind, drafts, the CLI's
  defaults, `/resume`, MCP sign-ins, restarting a session, the 5-hour
  limit's answer, and an answer's files: resolving paths, reading embeds,
  opening a file (on the desktop). A phone's draft says which one it began
  from, and is not kept over another.
- **A question on the side** (`askAside`, `clearAsides`, among the
  conversation's): `/btw` works on the phone as in the window; its pane fills
  the page ([agent-gui.md](agent-gui.md), "A question on the side").
- **Not an Agent's goal or loop.** Setting, pausing, resuming or ending one (the
  composer's `/goal` and `/loop`, the buttons over the composer) is no call of the phone's, so
  the server refuses it; the page asks nothing, and a line typed says to do it
  in the desktop's DevHub, and that ordinary messages still go from the phone: the
  phone is given no capability it does not need. How both
  stand is still drawn, without the buttons (`useStandingRequests`).
- **Sheets** (`PICKER_CALLS`, `WORKSPACE_OPENING_CALLS`, `findWorkspaces`):
  what the sheets the phone opens ask ("Sheets", below): the profiles that can
  start, earlier sessions, folders, branches and clones, opening a Workspace,
  assigning an Issue, and the answers to a close, a restart and a reviewed
  message. A Workspace opened from the phone is opened as from the window, and
  selected there.
- **Sidebar and Agents' pages**: `closeWorkspace`,
  `openCliInTerminal` (on the desktop), `attachContainer`, `runAgentAction`, `answerAgentFailure`
  (a remedy on an Agent's failure notice), `devhubSessionAgent`,
  `openLinkedFile`, saving slides (`saveSlidesPdf`, `saveSlideImages`).
- **A look at a Workspace** (`lookedAtWorkspace`): an Agent opened on the
  phone has what is known of its Workspace's branch, pull request and Issue
  read again if it is old, as the pointer on its row does in the window. It
  answers nothing; what was read comes with the repository status.
- **Orchestrator**: answer an open question, send a request or an
  instruction, direct mode, resume a task's Agent, start and restart it, its
  mode, its forks, pins, a file it names (on the desktop), an escalation's
  pictures.
- **An Agent's browser grants** (`setAgentAccess`): the two of
  `PHONE_BROWSER_GRANTS` (`model/grants.ts`), of the Agent the phone's page
  shows ("The status sheet", below).
- **A press's command** (`runCommandLine`): the buttons of the pages the
  phone shares run their commands (`shell/window/runCommandLine.ts`), and
  the phone's line runs only those of `model/phoneCommands.ts`, each the
  act of a call above (the Workspace picker and the Issue assignment, whose
  sheets the page opens without asking, the Orchestrator's start, its re-check and its modes), named alone. Any other
  line — another command, words, a range, `--help` — is refused, saying
  so, before anything is read or run: the line gives the phone nothing it
  did not have.
- **A link's words** (`devhubLinkText`): what Copy Link or Copy Markdown Link
  copies for a `devhub:` link, put on the phone's clipboard.
- A call that may stop to ask on the desktop says on the phone that DevHub
  asks there. One that is held until the answer (choosing a container,
  deleting a task, dropping a fork holding the person's words, saving
  slides) says so for as long as it is asked (`mayAskOnDesktop`).

Not on it — answered by the page itself, or with no way to the phone yet:

- what the window's pages tell main about themselves: tooltips, the
  pointer, focus, popups and lightboxes over views, the window's title, its
  layout;
- a terminal (an Agent's or the Workspace's) and dictation: see "Not done
  yet";
- making a sign-in code: only DevHub's own window does.

## Sheets

**What the phone asked is asked and answered on the phone.** A new Agent, a
Workspace to open, an Issue to assign, a name to change, an Agent's actions:
the page opens the window's own sheet (`shell/picker`) over itself
(`PhoneSheets.tsx`, `phoneModals.ts`), and the window shows nothing. An Agent
started from one is opened on the phone.

**So is what DevHub has to ask first.** Closing or restarting something at
work, or sending a message that is reviewed before it goes, raises a question
in main. Raised while a phone's call is carried out, it goes back with the
call's answer (`CallAnswerWire.asks`, `main/shell/phoneAsks.ts`) and is drawn
by the same sheet there.

Still the desktop's alone: whether to trust a folder, an import of cookies and
passwords, voice input's download, and the system's own dialog for a folder
(the Workspace picker's その他…, which the phone does not offer: a path can be
typed). The phone's Workspace picker lists no branches, which are of the
desktop's selection.

## Menus, files and the desktop

- **The on-screen keyboard comes by a finger.** Opening an Agent's
  conversation, or answering its question, does not put the keyboard in the
  composer as it does in the window (`mayTakeFocus`, `raisesKeyboard`): it
  would cover half of what was opened to be read.
- **A finger presses only what it sees.** What the window shows only under
  the pointer is either always there on a touch screen (a queued message's
  buttons, a table's copy) or not at all, where a press beside it means
  something else: a Sidebar row's new and close, an unpinned task's pin. The
  row's menu and the task's details have those.
- **Row menus.** A **long press** is a right click (`src/web/longPress.ts`):
  held still for half a second, a finger raises a `contextmenu` where it
  is, so every row that has a menu on the desktop opens it on the phone. An
  item that is a command is there only when the phone runs that command
  (`model/phoneCommands.ts`, "What a phone may do"): グループを開く and
  グループにする… are not, since the phone has no group chat.
  Android raises one by itself and iOS does not; one menu opens per press
  either way. A press that opened a menu is not also a tap; one on words
  nothing answers leaves them to the browser to select. One on a button
  shows no tooltip: the phone has none. The menu the window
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
  the window attaches by paste and drop) picks the pictures
  DevHub knows (`model/pictures.ts`; no HEIC) from the phone's library or
  camera — the types listed, so iOS
  hands a photo over as JPEG — and they are sent with the message as the
  desktop sends them. The same button is in the composer at the foot of a
  task's popover on the Orchestrator screen, for an instruction or an
  answer (`docs/orchestrator.md`, "Pictures with the person's words").

## The status sheet

The window's status bar is on the phone as a sheet (`StatusSheet.tsx`):
**a swipe up from the bottom edge**, or a press or swipe on the handle at
the pane's foot, opens it; the scrim, Escape or 閉じる closes it. Opened,
it takes the keys, and closed it gives them back where they were, as every
sheet of the phone's does. It lists
the items the pane on screen registered (`shell/statusBar/registry.ts`) —
the same items, from the same pages, as the window's bar draws — stacked,
left side first, each usable there: a set of choices as a segmented
control, a switch, a command, a card opened under its row. A finger has no
tooltip, so each row says its item's under it. An item is as wide as the
sheet whatever it holds: that sentence wraps, and a card (a menu of checked
rows, each with what it does as a wrapped second line) is the sheet's
width at most.

An Agent's page's items are its conversation's switches (hold the
Orchestrator's instructions while it is held) and what the Agent may do.
The Sidebar's item is the phone's own sign-out.
A terminal's grants (`docs/terminal-permission.md`) stand on the
terminal's page, which the phone does not have: it shows and sets none.

- the Agent's own **browser grants** (`docs/browser.md`, "What an Agent
  may do"), the same item as on its page in the window: its card checks
  **Full Session** and **プライベート** for this Agent. Unchecking both
  stops this Agent at once — a command or `browser run` script of its in
  flight stops at its next step, its held commands are refused, its ask is
  answered, its CDP connections close; the tabs stay as they are. The
  other grants (sending files without the person confirming, say) are set on
  the desktop only. The row says whether the Agent is acting on a browser
  page now.

They are set with the window's own call (`setAgentAccess`, naming the
Workspace and the Agent), and the snapshot says them back
(`AgentWire.grants`), so the phone and the window draw them from the one
fact.

## When the phone is out of touch

A phone sleeps, changes networks and goes through tunnels, and its browser
says nothing of it: a stream that will never speak again looks open, and a
request that will never be answered looks on its way. So neither side is ever
silent for longer than the other knows (`ipc/webWire.ts`), and a longer
silence means one thing, that the way between them is broken.

**What is on screen is current, or says it is not.** DevHub says `alive` on
the stream every 20 seconds, and once when a stream opened has been sent all
there was to send. The page (`src/web/link.ts`) is behind

- when the stream has been silent for 30 seconds, or was closed;
- from the moment there is a reason to doubt it: the page is shown again (the
  phone unlocked, the browser brought back), the phone's network came or
  went, a call got no answer. The page then asks DevHub to say a word back on
  the stream (`streamAlive`), and a stream that does not is lost. The word
  names the question, so what the network still had in store from before the
  phone slept is not taken for an answer.

**It is current about a second after unlocking.** After a sleep the
connections the browser kept still look open and carry nothing, and the
browser asks the next thing on one of them. So the page asks that question on
six connections at once, as many as a browser opens to one address, takes the
first answer and gives up the others (`src/web/reach.ts`). What nobody answers
within a second is asked again on new ones, with 2 seconds to answer and then
5, which a slow network needs. DevHub says its word on the stream before it
answers, so a stream that has not brought it a quarter of a second after the
answer (on a slow network, as long after as the answer took) is lost, and the
next one is opened at once. The network coming back asks anew, whatever was
being asked.

This is so where the browser speaks HTTP/1.1: to DevHub itself, and through a
`tailscale serve` that only takes the TLS off ("Reaching it over Tailscale").
Over HTTP/2 it puts everything it asks one address on one connection, and a
page cannot make it open another. When that one was closed at the other end
meanwhile, the first question finds out and the page is as quick. When it
carries nothing and nothing says so, the page waits until the browser itself
gives it up (Chrome after 10 seconds).

Every limit counts only the time in which the page was listening
(`src/web/listenedFor.ts`): what came while the phone slept waits in the
browser, and is not to be taken for something that never came.

While it is behind, each pane's bar says so in the place of its second line,
with the time of what is on screen: _DevHub に接続中… 12:34 時点の表示_. It
is the one wait, so a short one is never drawn (`docs/design-language.md`,
"The wait").
After 8 seconds a notice says why, with **今すぐ再接続**. Meanwhile the page
tries by itself, at once and then ever less often, up to every 15 seconds,
and at once when DevHub answers anything the page asks; a page that is not on
screen waits to be. It is current again when a new stream
has said everything it had to and every conversation the page follows has gone
on from where it was, or was read anew.

**A state is sent once.** Together they grow with what DevHub holds, and most
of them have not changed when the phone is unlocked. The stream says each with
a version made of what it says and nothing else. The page keeps what it heard
from one stream to the next (`link.ts`), names the versions it has as it opens
another (`/api/events?has=…`), and is told only what it lacks. A state told
again while it is the same (the repository status, looked at every minute) is
not said on an open stream either. Nothing is counted and nobody remembers
what a phone was sent: it holds across a DevHub started again, and for a page
away for a day. So what main answers for a state is the same for as long as
nothing changed: the snapshot is the last one told (`Projection.standing`),
and what moves by itself is no part of a larger state. How GitHub stands
(`GitHubStanding`) moves with every request DevHub makes of it, so it is
beside the board and not in it. Each Agent's prompt cache moves with every
request to its model, so it is beside the snapshot, and a phone, which has no
tooltips to draw it in, is not told it.

**A conversation is sent once.** A long one is megabytes, and the phone is
back in touch many times a day.

- **Its end comes first**: its last 50 entries, or more when the view was left
  above them (`model/conversationEnd.ts`). They are drawn with the line that
  says the conversation is being read, and stand still. The rest comes behind
  them, and with it everything since. What is on screen does not move, and is
  not drawn again.
- **The rest comes in parts** of about 256 KB, two at a time
  (`PHONE_PAGE_CALLS.earlier`). They are of no stream: when the line breaks,
  the page keeps those it has and asks for the others on the next one, beside
  what it missed. DevHub holds them until the page has not asked for one in
  ten minutes; after that the conversation is read anew. When the line has
  broken three times before a conversation is there, a notice says that this is
  why it takes long, and that what has come is kept.
- **After a break the page says what it has** (`src/web/conversations.ts`):
  the following it is part of, by its name, and its last event. DevHub keeps
  the last events of each conversation a phone follows, up to 1 MB, and
  answers with those the page lacks; the pane goes on as if nothing had
  happened. For that it follows a conversation on when the page's stream
  breaks, until a page that went away could not go on any more
  (`main/web/webConversations.ts`).
- **When it cannot go on, DevHub says so and sends the conversation anew**, in
  the same answer: the page was away for more than is kept, the Agent or
  DevHub's engine was started again. The page reads all of it before the pane
  draws it, so what was there stays there until then. A conversation taken
  back or compacted is none of these: that is an event like any other.

**A call is waited for only as long as it may take.** DevHub answers every
call within 5 seconds, if only to say it is still at work on it (a question
open on the desktop, a slow machine), and the page asks again for as long as
that goes on. Without an answer in 15 seconds (longer for photos, by their
size) the request is let go; one whose stream was lost and found, at once. A
browser opens only six connections to one address, so the page has four calls
on their way at most: the stream has its own, and the question whether it is
alive never waits behind a slow call.
What was asked may have arrived all the same, so what the page asks next is
only what became of it, by its id: DevHub keeps each call's answer for some
ten minutes (`main/web/askedCalls.ts`) and runs a call once however often it
is asked for. What is then sent again:

- What only reads, a message to an Agent, which DevHub knows by its own id,
  and the draft, which is said whole each time (the newest only): always, by
  itself. A draft is said with the one it began from, and DevHub takes it only
  while that is still the draft: words typed here while the page was out of
  touch never replace what was typed on the desktop since. The desktop's
  stays, the phone keeps its own in the field, and a notice says so until
  they are sent or taken away.
- Anything else that DevHub never received: by itself within 30 seconds of
  the press. Later it waits for the person, in a notice with **再試行** and
  **やめる**: an Agent stopped or a permission given minutes after it was
  meant could be the wrong one.

What nobody can know is said as that: a call given up, or one DevHub was
restarted in the middle of, fails with a sentence saying that it may or may
not have been done, and to look before doing it again.

**When DevHub itself was started again**, the page is still of the DevHub
before it, and loads itself again. What is being written in a field
DevHub keeps (`docs/drafts.md`) holds that up only until DevHub has it as the
draft, a moment after the last key; it is in the field again afterwards
(`src/web/unsent.ts`). If something would be
lost (words in any other field, a picture DevHub does not keep, a draft the desktop's took the
place of, a call not answered, a failure not read) the page says so instead,
with **再読み込み**.

## When DevHub is another build

What the page and DevHub say to each other is one build's: the names of the
calls, what a state looks like, all of it. A page left open on a phone while
DevHub was replaced speaks the build before, and would be refused here, take
a wrong shape there, and miss what is told in a new name without a word. So
no call is looked at before it is known whose it is.

- **The page says which build it is of** with everything it asks, on the
  address (`?build=…`). It is the digest of the page as it was built, which names each of
  its files by their content, so nobody keeps a number
  (`main/web/pageBuild.ts`). DevHub writes it into the page as it serves it.
- **DevHub answers a page of another build one thing**, whatever it asks, its
  sign-in included, and in one place (`route`, `main/web/webServer.ts`): a
  412 (`ANOTHER_BUILD`), with a sentence that says the page is of another
  build, that nothing it asks is taken, and to load it again. No other answer
  is a 412. The build DevHub is of is that of the page it started with: one put
  in its place on disk while it runs is the next DevHub's.
- **The page then loads itself again**, as after a restart and under the same
  condition: nothing of the person's would be lost. A draft is DevHub's
  already, and is in the field again. Otherwise the notice says that
  DevHub is new and that this page takes and shows nothing any more, with
  **再読み込み**. Until then the page asks nothing more: what it was reading
  waits, and what the person presses fails with DevHub's sentence.
- **Once.** A page loaded again asks first how it stands, before it draws
  anything. If it is another build all the same, it says so and stops, with
  what to do: the new DevHub is on disk and the old one still runs, and is
  to be opened again. One the browser had kept, and shows without asking
  DevHub for it, is loaded again first (`web/build.ts`).
- **A page older than this** says no build, and is answered the same. It knows
  nothing of a 412, and shows the sentence as it shows any refusal: on a call,
  in the notice that DevHub is not reached, or in place of the page as it
  starts.

## When the page cannot start, or stops

**The page is never empty.** From its first moment it says it is connecting
to DevHub, and every way its start can end is drawn (`src/web/main.tsx`,
`pageStart.ts`):

- **Signed in**: DevHub's panes.
- **Signed out**: only when DevHub itself says so — a 401 from
  `/api/session`, or a code `/api/signin` refused (400, 401). The page says
  why and how to sign in. Nothing tells it DevHub's theme then: it is loaded
  again when the browser's light or dark changes.
- **Another build than DevHub's**: loaded again once, then said, with what to
  do (_When DevHub is another build_, above).
- **DevHub cannot be reached**: the request failed (no network yet — a phone
  reloading the page as it comes back from the background often asks before
  Tailscale is back), did not answer within 15 seconds, or was answered with
  any other status (`tailscale serve` answers 502 while DevHub restarts). The
  page says which, with **再試行** (it loads the page again). It does not
  send the person to a QR code for it: their sign-in is likely fine.

Once DevHub's panes are drawn, what nothing caught (`error`,
`unhandledrejection`) is a notice in the page's one stack of them, with
whatever was raised before the panes were drawn; a pane that threw while drawing is
replaced by the page's last catch (`shell/PageBoundary.tsx`), which fills
the screen with the failure and **再読み込み**. A failure, this page's or an
answer of DevHub's, says what it says on the desktop
(`docs/window-and-pages.md`, "Whose words a failure is"), and its notice
copies the program's words with **詳細をコピー**. Before a
lost stream is opened again the sign-in is checked as it is at the start: one
that ended shows the sign-in. The phone has no way to main's log; what it
shows is the report.

## Signing in a phone

1. In DevHub, open 設定 → 一般 → **スマートフォン** and choose **QR コードを表示**.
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
Opened again on a phone that is signed in, the link goes to the page.
**サインアウト** in the sheet of the page's Sidebar ends that phone's sign-in;
**すべてのスマートフォンをサインアウト** in Settings ends them all.

## Turning it on

設定 → 一般 → **スマートフォン** has the switch. Beside it stands what it
opens, before it is turned on too: the addresses the page answers on, which
are this machine's own and Tailscale's, and that nobody gets in without
signing in. It is `[web] enabled`; the other keys are set in
`settings.toml`:

```toml
[web]
enabled = true
port = 8787   # the default
url = "https://<machine>.<tailnet>.ts.net"   # what the phone opens; see below
```

A change takes effect at once, from the switch or from the file once it is
reloaded: the page is served, served no more, or served on another `host` or
`port` (`main/web/phonePage.ts`). A page open on a phone meanwhile is out of
touch, as over a restart of DevHub ("When the phone is out of touch"). Turned
off, the page answers nobody; the phones signed in stay so, until their 7 days
end or Settings signs them out, and are in again when it is turned on.

## Reaching it over Tailscale

Two ways, in the order to prefer:

DevHub listens on this machine's loopback and its Tailscale addresses, and on
no other network the machine is on ("What it listens on", below).

1. **`tailscale serve`** (recommended). Run
   `tailscale serve --bg --tls-terminated-tcp 443 tcp://127.0.0.1:8787` on the
   machine and set `url`. The phone opens the
   `https://<machine>.<tailnet>.ts.net` address; Tailscale terminates TLS and
   only devices of the tailnet can connect. Do not use `tailscale funnel`: it
   puts the page on the public internet.
   `tailscale serve --bg 8787` opens the same address, over HTTP/2: the page
   works, but can take 10 seconds longer to be current after the phone slept
   ("When the phone is out of touch", above).
2. **The Tailscale address itself.** Nothing to set: with no `url`, the QR code
   opens `http://<the machine's 100.x address>:<port>`. The page is then plain
   HTTP, though inside Tailscale's own encrypted tunnel, and the session
   cookie has no `Secure`.

What stands in front of DevHub gives the page's address, port included, to
DevHub alone, never to another server under a path of it: that server's pages
would be of the page's origin, and could read what it keeps.

## What it listens on

One listener per address (`main/web/webAddresses.ts`; the reasons are in
`docs/decisions/web-ui.md`):

- the loopback, `127.0.0.1` and `::1`;
- every address of the machine in `100.64.0.0/10` (IPv4) or
  `fd7a:115c:a1e0::/48` (IPv6): the ranges Tailscale gives addresses from. An
  interface is known by its address, not its name, which on a Mac says
  nothing (`utun4`).

The addresses are read again every 5 seconds, since Node tells of no change:
when Tailscale comes up or its address changes, DevHub listens on the new one;
one that is gone is closed, and the connections on it. An address it cannot
listen on (another program has the port) does not stop the others, and is
tried again each time.

設定 → 一般 → **スマートフォン** says where the page is, follows it, and says
when a phone cannot open it and why: no Tailscale address on this machine, an
address that could not be listened on, a `host` that keeps it on the
loopback, or a `host` that was refused (said while the page is off too). A QR
code on screen is replaced when the address changes.

`100.64.0.0/10` is the shared range of carrier-grade NAT, not Tailscale's
alone: a machine whose own interface has such an address from its carrier (a
cellular modem, say) or from another VPN is listened on there too. Set `host`
on such a machine.

`[web] host` pins the page to one address in place of all of these:
`"127.0.0.1"` for `tailscale serve` only, with no plain HTTP on the tailnet.
It takes a loopback address or one in Tailscale's ranges above, and nothing
wider: `"0.0.0.0"`, `"::"`, a LAN's address, a public one and any name are
refused at the key, with what to do. While such a value stands, the page
listens on `127.0.0.1` alone (`docs/decisions/web-ui.md`, record 2).
A `host` in the file always wins: the page stays where it says until the line
is removed and the file reloaded.

## Authentication and exposure

- Every request but the page's own files says the page's build, or is answered
  that it is another's and nothing else.
- Every request but the page's own files and `/api/signin` needs a session: two
  secrets of 256 random bits, asked for together, the event stream included.
  One is an HttpOnly, `SameSite=Strict` cookie (`Secure` when the page was
  opened over https), which no script can read. A browser sends a cookie to
  every server at the address, whatever its port, so the other is kept by the
  page (`localStorage`, `src/web/pageSecret.ts`), which is its origin's alone,
  port included, and sent in a header of the page's own (`PAGE_SECRET`). Either
  alone is answered as no sign-in at all, and a phone that has only the
  cookie is told why it signs in again. DevHub keeps the sessions in its
  user-data directory, in `web-sessions.json` (mode 0600), each by the SHA-256
  of both secrets — the file signs nobody in — and compares both in constant
  time. A sign-in
  code is 192 random bits, kept only in memory, good once for 5 minutes. The
  event stream is a request like the others: no session, no stream, and a
  session ended (signed out, or every phone signed out) closes the streams
  it had open.
- No secret is ever in an address or a log: the session is a cookie and a
  header, the sign-in code the fragment.
- **Nothing but the page is of its origin**, so nothing else reads what it
  keeps. DevHub serves there the page, the files of its build and the API, whose
  answers no browser runs or draws as a page. What an Agent or an extension made
  is never served at an address of it: a file shown in a conversation comes as a
  call's answer and is drawn as a picture, as text, or, being HTML, in a frame
  with no permission at all (`HTML_SANDBOX`), which has an origin of its own and
  runs no script; a diagram is drawn by the page's own code from its source; an
  extension's pages and frames are the window's alone. Whatever is added to what
  the phone is served keeps to this: content that is not DevHub's own gets an
  origin of its own.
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
  highlighting) insert their own. Plus no referrer.
- A browser keeps the page and its files, which hold nothing of the person's
  and are the same for whoever asks: compressed once by DevHub (gzip), a file
  named by its content for good (`immutable`), the page itself asked about on
  each open (`no-cache` and an `ETag`, so a 304 when nothing changed). What
  `/api/` answers is `no-store`. A page the browser brings back whole (its
  back/forward cache) reloads, and so asks whether the sign-in still stands
  (`docs/decisions/web-ui.md`, record 3).
- What a call answers is compressed as it is sent (`webEncoding.ts`: brotli
  over https, gzip otherwise), a long conversation to about a third.
  Nothing with a secret of DevHub's in it is: the session is in a header and
  in no body, and a sign-in, the session's state and every refusal go as they
  are. Nor is the event stream (`docs/decisions/web-ui.md`, record 10).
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
  where the page stands as it starts (`pageStart.ts`), which build it is of
  (`build.ts`), its half of the sign-in (`pageSecret.ts`), its stream
  (`eventStream.ts`) and whether it is current (`link.ts`), its calls (`calls.ts`), the conversations it
  follows (`conversations.ts`), the limits on both
  (`listenedFor.ts`), what it says while it is out of touch (`OutOfTouch.tsx`), and what a reload would lose
  (`unsent.ts`). `src/ipc/webWire.ts`: what the page and the server agree on.
- `apps/desktop/src/main/web/`: `webServer.ts` (serving the page,
  authentication, `/api/call`, `/api/events`), `pageBuild.ts` (which build a
  page is of), `webEncoding.ts` (what is sent compressed), `webFiles.ts` (the page and
  its files, compressed and as a browser may keep them), `webAddresses.ts`
  (which addresses it listens on; what `[web] host` may name is
  `model/webHost.ts`), `webCalls.ts` (a call run,
  or refused when it is not declared a phone's), `phoneParts.ts` (what answers
  what only a phone asks), `phoneStream.ts` (the stream, as that is told it),
  `askedCalls.ts` (each call run once, and
  its answer kept), `webConversations.ts` (following the
  conversations a phone attached, and what each phone has of them),
  `webSessions.ts` (sign-in codes and sessions), `webSignIn.ts` (the QR code
  of Settings ▸ 一般 ▸ スマートフォン, `ipc/web.ts`).
- The Settings group is `settings/PhoneGroup.tsx`. The server is started
  and stopped as the settings say by `main/web/phonePage.ts`, which
  `main/shell/bootstrapShell.ts` makes with what the page reaches from
  `AppController` (`answerPhone`, made in `phoneParts.ts`). The settings are declared in
  `model/configTables/web.ts`.

## Not done yet

- Settings fields for `[web] host`, `port` and `url` (edited in the file).
- A terminal: the page of an Agent that runs in one (a `custom` profile's)
  says to open it on the desktop. A terminal is read in the pty host, which
  talks to its page over a port of its own, attached by the page's web contents
  (`TERMINAL_CALLS.attach`, keyed by the sender). The phone needs a port
  to the pty host held by main, as the conversations have to the engine
  (`webConversations.ts`), its messages relayed on the stream and its input
  sent as calls, and the window's terminal renderer (`shell/terminal/`)
  drawn over that relay; plus a size of its own, since tmux sizes a client
  by its page.
- Dictation: the phone's microphone would have to be carried to the
  desktop's recogniser.
- A photo from the phone is sent whole, as a pasted picture is on the
  desktop: nothing scales it down first.
