# Notices: the app's, and a page's

DevHub says what is wrong in one place, the notice (the toast at the
window's top right, kept in the notification history), whoever's trouble it
is. What differs is who declares it (and, for a document the person looks
at instead of the window, where: "Where it is said", below):

| Whose trouble                                                                                                                                                                                                         | Who says it                                                                                                                                 |
| --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------- |
| **DevHub's as a whole** (a sweep that failed, `gh` not on the PATH, a machine's sign-in, a failed intent)                                                                                                             | main, on its notice board (`main/shell/noticeBoard.ts`; `docs/window-and-pages.md`, "Failures go one way")                                  |
| **One page's** (this Agent stopped, this conversation is rate-limited, this file changed on disk under this Editor, this extension's page binds keys it cannot use, this browser's download, Settings refused a save) | the page, as a **page notice** (`shell/pageNotices/registry.ts`), said on the same board, naming its page (`main/shell/pageNoticeRelay.ts`) |

Nothing is drawn in the page's pane: a band there pushed the page down and
laid a terminal out again under it, and a float over the page would turn a
browser's live page into a still for as long as a notice stood
(`docs/browser.md`, "Floats and the pages"). And a page's trouble is
seldom only for while its page is in view: the notice reaches the person
wherever they are, and takes them to the page.

A page notice is for what is wrong with, or stands about, the page as a
whole. It is not:

- a field's or a form's own answer (a rule under a field, a picker's
  refusal, a composer's send that failed): that is said where it was typed;
- the content of the page (a conversation's own notices from the CLI in its
  flow, a list's empty state);
- the whole surface's state: a page that cannot show anything at all is the
  surface's state (`components/shell/SurfaceState.tsx`: `Failure`, `Empty`,
  `Waiting`), which takes the page's place;
- a question that must be answered (a site asking for a permission over its
  page): that is a question.

## The interface

A page declares its whole set of notices, keyed by trouble, whenever its
facts move; nothing raises or withdraws one by hand:

```ts
usePageNotices(part: string, notices: readonly PageNotice[], shown = true): void

interface PageNotice {
  key: string;          // the trouble: the same key updates in place
  level: NoticeLevel;   // "error" | "info", the app's levels (NOTICE_LEVELS)
  summary: string;      // what is wrong, in a sentence, in the person's terms
  detail?: string;      // why, and the one thing to do
  actions?: { label: string; run: () => void }[]; // reading order, its own answer last
  close?: () => void;   // the person may put it away (×, Escape): what the page does then
}
```

- **Key.** The same key is the same notice: its words and buttons are
  updated in place, it never stacks. Keys are unique within a page (two
  under one key throw).
- **Lifetime.** A notice is there exactly while the page declares it: a key
  the page stops declaring is resolved. A part that unmounts, or is not
  `shown`, withdraws its notices: they go, and declared again as they were
  they return rather than arrive (below). Without `close` it holds until resolved; with it the
  person can put it away, and the page decides what that means (forget the
  refusal, drop the thrown errors, end the transient answer).
- **Actions** are closures read when pressed (the latest the page gave);
  where an action is a command, its `run` runs that command.
- **Words.** Japanese, in the person's terms, never an internal code or a
  transport prefix (`docs/design-language.md`, "Content"). A program's own
  words for a bug report go to the log, as elsewhere.
- **Where.** The notices are registered under the page's key — the
  `StatusPage` context, the one the page's status items are registered
  under (`page:<workspace>:<kind>:<page>`, `settings`). A part declares under
  its own name (`conversation:<agent>`, `agent:<agent>`, `browser:<tab>`,
  `extension-page`, `terminal:<surface>`, `editor:files`, `settings`), so the parts of a page
  are one page's notices. A notice declared where there is no page has
  nowhere to be said: it throws, it never says nothing.
- **In view or not.** A page declares its notices for as long as it is
  made, whether it is on screen or in another tab of the layout or another
  Workspace: the notice is how the person learns of it from wherever they
  are. A pane whose pool holds several Agents (the Orchestrator's leader
  and its forks) declares the notices of the Agent whose page it is now; the
  others withdraw theirs. A page that is discarded (`main/shell/livePages.ts`)
  withdraws its notices until it is made again.
- **Said once.** A page's trouble is its page notice only, never also a
  notice of main's. What has no page of its own is said by the page the
  person reaches it from: an Editor buffer no window shows (a conflict, a
  failed `:wa` write) is said by the Editor's current window, else its
  first.

## Where it is said

The window's document tells its whole set through its bridge whenever it
moves (`ShellBridge.tellPageNotices`, connected once by its entry,
`connectPageNotices`). A notice declared in a document that connected
nowhere is said as the window's failure, never nothing.

Each of the window's page notices is a keyed fact of main's notice board
(`main/shell/pageNoticeRelay.ts`, the board's rules in
`main/shell/noticeBoard.ts`):

- **Its page named.** The summary starts with the page's name (an Agent's
  name and its Workspace; a Workspace's ターミナル, ブラウザ, エディタ, ...),
  and its first button is **「そのページを表示」**, which brings the page in
  front with the keys: the pane of its Workspace's tree that holds it, its
  tab and its Workspace in front. Its own buttons follow, its own answer
  last.
- **On screen once, then in the history.** It is a toast as it is first
  declared, which leaves by the notice time like any other; it is in the
  notification history, its buttons pressable there, for as long as the page
  declares it. The same key with new words updates it in place (on screen or
  in the history) and never stacks; the same words told again are nothing
  new.
- **A standing condition is not a toast on every return.** A notice its
  part withdrew (it unmounted, or its pane's pool shows another Agent's page)
  and declares again as it was is the same notice returning (`again` on the
  wire): its entry in the history is open again, read, and nothing is drawn
  on screen. An Agent billed to its API key is a toast once, not every time
  its page is made again. A trouble that ended (a key the page stopped
  declaring) and comes again is new, and a toast again.
- **Resolved.** A key the page stops declaring is resolved: its entry stays
  in the history as what was, without its buttons. A document that goes (a
  window closed, a reload) takes all of its notices with it.
- **Close.** A notice with `close` is put away by the person as every toast
  is (×, Escape, `Cmd+Q Shift+D`), or by clearing the history while it
  stands: the page's close runs, and it stops declaring it. Without `close`,
  putting the toast away leaves it in the history until resolved.
- **The buttons stay in the page.** Main holds their labels; a press is sent
  back to the document (`onPageNoticePress`), which runs the closure the
  page gave last. A press that crosses its notice's resolution answers
  nothing.

**A document the person looks at instead of the window says its own**
(`shell/pageNotices/PageNoticesHere.tsx`): the Settings, Task Manager and
Token Manager windows, whose notices on the window behind them would be read
by nobody (`docs/window-and-pages.md`, "Failures go one way"), and the
phone, which has no notification history. There each notice is drawn as a
toast is — the notice's own parts (`toasts/NoticeParts.tsx`) on the float's
ground — in a stack at the window's top right (the phone's under its bar,
with its other notices), for as long as its page declares it: no clock, its
close where it has one (×, Escape). None of these documents holds a live
page, so the float stops nothing under it. An error is `role="alert"`, the
rest `role="status"`. On the phone a notice without `close` (an Agent billed
to its API key) stands over the top of the page for as long as it holds.

## Extensions

An extension's page is drawn by DevHub (`editor/page/extensionPage`), and
what DevHub says about it — it binds keys the page cannot use, a frame's
files could not be read, a frame's script threw — are its page notices. A
page that could not start is the surface's `Failure`.

An extension's page declares its own with `Page.setNotices(notices)`
(`packages/extension-api/devhub.d.ts`): its whole set, replacing the last,
each `{ key, level: "error" | "info", summary, detail?, actions?: { label,
action }[], close? }`. It is data DevHub says among the page's notices, as
decisions 26 and 27 of `docs/decisions/editor-extensions.md` ask of a
contribution that blends into DevHub's UI: the extension draws no notice of
its own. The broker checks the set whole (`page.setNotices` is
refused for a level that is not one of the two, an empty key or summary,
two notices under one key, a button without its action); a button pressed,
or the close, is `onAction(name, {})` of the page. A part that stops takes
its notices with it. What is wrong with the extension rather than one of its
pages is `ui.notify`, the app's notice.
