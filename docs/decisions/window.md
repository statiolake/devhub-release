# The window as one document: decision records

Why `docs/window-and-pages.md` and `docs/process-model.md` say a main window
is one document. How a record is kept: [README](../README.md#decision-records).

## 1. One document per main window (2026-12)

### The requirements

As given:

- 「ウィンドウを複数のwebcontentsに分けるっていうのはvscode埋め込み時代の遺産だよね。…別に今となっては素直にレンダリングできるんじゃないか？」
  (Splitting a window into several webContents is a legacy of the VS Code
  embedding; it can simply be rendered now.)
- 「単一レンダラ化するとしても処理は別のスレッドなりプロセスなりにちゃんと移譲し、会話やエージェントとのやり取りや計算処理が入力等をブロッキングしないようにしてください。…マルチスレッドでうまくできるならプロセスを分ける必要はないと思います。」
  (With one renderer, hand the work to another thread or process so that
  conversations, Agents and computation never block input; if threads do
  it, no process of its own is needed.)
- 「ブラウザのために表現力を損失したり（ブラウザの上には出せないとかね）実装を複雑化させるのは避けたいです。」「重ねの順序やさっきの線のゴチャゴチャとかさえうまくやれば大丈夫です。」
  (Lose no expressiveness for the browser — nothing that cannot be drawn
  over it — and add no complexity for it; only the stacking order and the
  divider lines must be right.)
- 「必要ない複雑性は消し、同じ本質を実現できるなかで最も単純な設計と実装こそが正しいです。」
  (Remove complexity that is not needed: the simplest design that achieves
  the same essence is the right one.)
- 「ユーザーのインタラクションに反応しないのは最も良くないです。」
  (Not responding to the person's interaction is the worst thing.)

The change was made at once, with no staged coexistence and no
compatibility layer. The pre-change commit is `19fd7342`.

### What was decided

1. **One shell document per main window** draws all of it, laid out by its own
   DOM and CSS. The views, their z-order, the seam grabs, popup lifting, the
   toast, tooltip and picker views, two-step moves and the 1.5 s late load are
   gone.
2. **A browser tab is a `<webview>`** in that document. Overturned: a tab is a
   native view of main's now (`docs/browser.md`, "A tab is a view"), and what is
   measured of guests below was measured on `<webview>`s.
3. **Nothing heavy runs on the document's thread**
   ([window-and-pages.md](../window-and-pages.md), "Nothing heavy on the
   document's thread"). Mermaid measures text in a DOM, so no worker can run it:
   it has a frame at an origin of its own, and so a process of its own.
4. **One bridge**, typed from the IPC contract, in a sandboxed renderer.
5. **A crash of the shell's renderer reloads the document**, which attaches
   again to what main keeps.
6. **Left as they were:** the Settings, Task Manager and Token Manager
   windows; extension frames and the UI runner; the phone's web UI; the pty
   host.

### The spike's numbers

These are from the spike that settled the design (`wt-spike`,
`spike/results/pooled.txt`). They were measured on 4 CPUs under Xvfb, with
the key typed through X and timed from the event's own time stamp to the
frame that painted it. The figures are p50/p90/max in ms.

| Where the conversations draw                | n   | terminal key→paint | Monaco key→paint |
| ------------------------------------------- | --- | ------------------ | ---------------- |
| no conversation                             | 1   | 41/49/49           | 30/37/39         |
| one document, parse on the thread           | 3   | **117/149/168**    | 64/126/145       |
| one document, parse in workers, transitions | 3   | **46/58/100**      | 30/43/49         |
| a cross-origin frame (own process)          | 3   | 42/48/50           | 28/34/43         |

With the parse on the thread, three streaming conversations nearly tripled
a terminal key's time to the screen. Moving the parse to workers brought it
back to within a few ms of no conversation at all.

### What it saved

At idle, an isolated instance (`test/harness/app.mjs`, one Workspace and
its terminal, 15 s after it was shown): 23 Electron processes with 13
renderers (2879 MB page) before, 11 with one renderer (1120 MB) after.
With a GUI Agent on screen: 23 → 12, 2828 → 1215 MB.

### The frame fallback

A conversation in a cross-origin frame was slightly better again (the table's
last row). It was not built, because the workers already meet the bound and a
frame adds a second document to keep in step: its own bridge, focus, drag and
drop, and theme.

The drawing is provider-based so that the frame stays one step away. A
frame's document would provide its own `RenderService` (`RenderContext`)
and mount the same `ConversationSurface`. If the latency guard ever fails
with the workers in place, the conversations move into such a frame.

### The latency guard

`apps/desktop/test/latency` repeats the spike on the real drawing, so that the
workers cannot stop paying without a failure
([process-model.md](../process-model.md), "Measuring", says what it feeds and
what fails it).

**A task's time on the clock is not all its own.** Beside three processes that
kept the CPUs busy, the same work was held 80–500 ms on the clock, and over 250
ms in 5 of 12 runs. So what the thread waited for a CPU is taken off. In 9 runs
with the pipeline on, at 51–100% busy, the longest was then 51–199 ms, of up to
801 ms on the clock; in 7 with it off whose blocks settled, 256–405 ms. Work, a
collection of garbage and a wait for another thread or process stay counted. A
trace of the renderer was no measure of it: it lost the very task that held the
thread longest.

**Its bounds are a quiet machine's.** The stream is fed by timers on the
document's thread, so its pace is that thread's share of the CPUs, and a busy
machine lowers it as surely as a slow pipeline does. In the local suite the
guard ran beside vitest (one process per CPU), the other Electron suites and the
app stage; in 31 of those runs, kept from several worktrees, its pace fell as
the load stretched its run: 117–131 events/s and 1–4 long tasks in the runs of
66–83 s (the guard nearly alone), 105–119 in those of 105–127 s, and 60–98 with
9–66 long tasks in those of 131–194 s, where every failure was (the pace under
70, and twice a terminal key +55 and +60 ms while streaming, its still keys
measured earlier under another load). Nothing of DevHub's differed between them.
So it runs on its own, after the suites, and its report says how busy the CPUs
were.

The pipeline against the drawing in place on the document's thread
(`LATENCY_PIPELINE=off`), measured on this machine's 4 CPUs (12 keys a surface;
ms). The rows marked † were measured while the pipeline also drew in React
transitions (each frame's publish, and each worker's answer), with `workers` and
`transitions` keeping one half each; the transitions are gone since (below).

| Load  | Pipeline           | Runs | Terminal p50 still → streaming | Monaco p50 still → streaming | Events/s | Longest task |
| ----- | ------------------ | ---- | ------------------------------ | ---------------------------- | -------- | ------------ |
| spike | on †               | 3    | 41–43 → 42–45                  | 26–31 → 32–34                | 131–136  | 63–66        |
| spike | off                | 3    | 42 → 49–50                     | 28–31 → 32–33                | 132–139  | 65–71        |
| big   | on †               | 7    | 41–46 → 37–48                  | 24–31 → 25–32                | 128–136  | 109–209      |
| big   | on †               | 6    | 37–46 → 38–47                  | 26–32 → 25–34                | 132–136  | 115–139      |
| big   | workers †          | 8    | 38–46 → 36–49                  | 26–33 → 24–35                | 121–131  | 94–168       |
| big   | transitions †      | 2    | 39 → 36                        | 32 → 27                      | 126–127  | 311, 350     |
| big   | on, no transitions | 6    | 42–46 → 37–42                  | 26–32 → 24–35                | 125–129  | 104–138      |
| big   | off                | 7    | 39–44 → 38–49                  | 27–30 → 29–36                | 111–122  | **303–433**  |

p90 while streaming stayed under 57 ms in every run, and so did the
terminal's max; Monaco's max reached 76–112 ms in a few runs (one key each,
with and without the transitions): twelve keys a dozen seconds apart rarely
land on the one long task. That task is three
long blocks settling in the same frame (the three streams are in step). In
place it is their Markdown parse and Shiki colouring (300–430 ms); with the
workers what is left is React's commit of their DOM (110–210 ms), which no
worker takes away. So the medians do not separate the pipeline from
drawing in place, and the longest task does: it is bounded itself.

**The spike's answer alone no longer separates them** (the first two rows).
Parsed block by block, only the growing block is parsed again at each
frame, and that is cheap on the document's thread. The spike's 117 ms
"parse on the thread" (the table above) was measured with a stand-in that
made a new function for each action at each read, so the context of every
path link changed at every frame and React looked through whole subtrees
for its readers (1.9 s of 8 s in `propagateParentContextChanges`); the
real `ConversationPane` makes its actions once, and so does the guard's
stand-in now. The follow-the-bottom layout per commit (12 % of the thread)
went too (`followScroll.ts`, from the box's resize).

**What each half bought, and the transitions removed.** The workers halve the
longest task (303–433 → 94–209 ms) and keep the pace; the transitions changed
nothing measurable. Alone they left the longest task where drawing in place has
it (311–350 against 303–433 off). With the workers, taking the publish's
transition away (`workers †`, 8 runs) and then the worker answers' too
(`on, no transitions`, 6 runs) kept every number inside the range of the
pipeline with them: the longest task 94–168 and 104–138 against 109–209, key to
paint p90 at most 50 ms in the terminal and 47 in Monaco while streaming, max at
most 56 and 76. The pace was 125–129 events/s against 132–136 in the same
session, about 5 % less, far over the 70 floor. So the transitions went.

A long derivation was tried as part of the stream (one paragraph of 24 clauses,
48 inline formulas, drawn again at each delta while it grows): on 59 events/s,
off 33 and +78 ms to the terminal. On failed the pace as well, and a profile of
it spent 89 % of the document's thread in Chromium's own work (style, layout,
paint of the growing paragraph), not in script, which no worker takes away. With
10 clauses both were under the pace (on 65–68, off 53–61) with the keys within
bound. Keeping a formula already drawn out of React's comparison did not change
it (65). The stream was left as it was.

### Measured while building it

Each of these was found by measurement, and the design follows from it.

- **A guest's keys and `Page.reload` sent over its debugger reached the
  embedder.** CDP `Input.dispatchKeyEvent` sent to a `<webview>`'s debugger
  typed into DevHub's focused element, and `Page.reload` reloaded DevHub's
  document (the guest was destroyed).
- **Loading into a guest while its element's `about:blank` was still loading
  crashed the guest** (SIGSEGV). Loading before that blank page committed was
  aborted.
- **A debugger attached to a guest while its first page loads crashed the
  guest** (SIGSEGV, exit code 11; `Emulation.setFocusEmulationEnabled`, the
  first command on every attachment, was enough). Playwright's `newPage` crashed
  one every few tabs, calm or loaded; on Electron 44.12.2, a debugger attached
  while the element's `about:blank` loaded, then a load, crashed 7 guests of 40.
  So a tab is handed to Agents only once its first page has committed.
- **A page at `opacity: 0` is throttled** to a few frames a second, and a kept
  page drawn unseen took a sixth of a core.
- **A preload's `webFrame.setZoomFactor` left a new guest's first document at
  `devicePixelRatio` 1**; CSS `zoom` on the `<webview>` passed to the guest as
  device scale. Even then, a same-process navigation's first _script_ saw the
  old ratio in 2 of 5 runs, its first _frame_ never.
- **The render worker first loaded packages' `browser` builds, which use
  `document`.** Vite resolved the worker's imports with the document's
  conditions.
- **An input sent to the embedder's `webContents` is not hit-tested into a
  guest.** The tests press through X (xdotool) where they need the real
  route.
- **A click sent in the same frame that a menu was drawn over a page reached the
  page.** Chromium hit-tests the frame it has drawn. This is never a person's
  case, who clicks only what is on screen. Two `requestAnimationFrame`s in the
  document do not put a frame on the screen: the frame with a menu just added
  was presented after them in about half of 32 runs (by up to 20 ms; Element
  Timing's `renderTime`). So a test presses only what is presented.
- **Re-sending a CSS transition's duration as 0 cancels it.**

### Left open then

- On macOS, for a person to look at, since Linux cannot show it: an input method
  in a conversation, the traffic lights and the drag region, the 1 px seams on
  Retina, a drop from Finder, a popup's window (OAuth), the launch flash,
  recovery from a crash.
- A popup's own window is drawn at 100 %, not at its opener's zoom.

## 2. Drawing in the background (2026-12)

### The requirement

"In general there is battery life to think of, so drawing that can be
saved may be saved." The problem is the built-in browser. A page must not
stop because DevHub is in the background or its tab is hidden while an
Agent is working on it: that becomes an error.

### What was decided

- **By default, everything DevHub draws follows the platform's power saving**:
  Chromium's background throttling and occlusion, and macOS's App Nap.
- **A built-in browser page an Agent is working on is a page in front**, and let
  go it is at once as the platform has it ([browser.md](../browser.md),
  "Operated pages").
- It was first made for `<webview>`s, whose `visibilityState` is Electron's own
  and had to be told over a private channel; tabs are native views of main's now,
  and nothing of that is left.

### Read and measured

- **One unthrottled web contents makes Chromium draw and swap frames for its whole
  window** (Electron's documentation). A page let go in a window where another is
  still held keeps drawing frames, though it is told `hidden`.
- **`setBackgroundThrottling(false)` shows the page's widget** in a hidden window,
  and the window's hide does not reach it while throttling is off. Set back to
  `true`, it hides the widget again when its web contents is hidden, and
  Electron's Blink, which takes every visibility sent meanwhile as `visible`,
  applies the last one the browser sent (Electron 44.12.2's source).
- **Let go in a hidden window** (300 ms after the Agent went, a shown tab, a kept
  tab and a popup's window alike): 0 frames and 1 tick of a 10 ms timer a second,
  `visibilityState` `hidden`.
- **A page that is never shown** (`main/sandboxedPage.ts`) is unthrottled for
  another reason. The UI part runner's 1 s watch for hung Workers runs on its
  timers. Throttled, it killed a Worker that answers at once as hung.
- **Nothing else is.** The shell window's `backgroundThrottling: false` ("a
  terminal still drains, a conversation still streams") was removed: minimized,
  the document drew nothing, the terminal's program kept printing, and once shown
  the stream was drawn at once, every round in order
  (`test/app/background-drawing.mjs`).

CPU over 20 s on Xvfb, across all of DevHub's processes, as a percent of
one CPU. One Workspace was shown with its terminal. A window manager's
minimize was reproduced with `test/app/x-minimize.py`.

| State                                     | Everything unthrottled (5205f111) | This rule |
| ----------------------------------------- | --------------------------------- | --------- |
| Idle, in front                            | 2.3                               | 3.0       |
| Idle, minimized                           | 0.4                               | 0.1       |
| The person's own tab animating, in front  | 13.6                              | 14.75     |
| The person's own tab animating, minimized | 13.35                             | 0.45      |

### For a person to check

- **macOS:** whether the power-save blocker keeps App Nap off a hidden app
  while an Agent works on a page, and whether occlusion of a covered
  window, minimizing and other Spaces leave a held page `visible` and
  running.
- **Windows:** native occlusion (`CalculateNativeWinOcclusion`).
- **On each Electron upgrade:** what `setBackgroundThrottling(true)` undoes (the
  browser suite fails if it moves).

## 3. One wait for every surface (2026-12)

### The requirement

Waiting looks the same everywhere and is never mistaken for a result. Before
this a wait was said at once, after 300, 320 or 600 ms depending on the
surface; some only spun; a file being read was an empty Editor, a folder being
listed an empty folder, and a picker's preview the row before.

### What was decided

How a wait is drawn, and how each ends, is
[design-language.md](../design-language.md), section 12.

1. **One component and one number.** 320 ms is what most of the places that held
   back already used.
2. **"Nothing at all to show" is read of the document, not of the area.** Read
   of the area, every new terminal, every file opened and every row's preview
   would say its wait at once and take it away a few frames later, which is the
   flash the threshold is for.
3. **An area is cleared for a new thing at once, and named late.** Keeping the
   old content until the new comes stays only where the old is still true of
   what the area names. A preview of another row, or another file's text under
   this one's name, is wrong for as long as it stands, however short.
4. **What is typed at a file being read is held only where it needs the file**
   ([editor.md](../editor.md)). Holding everything would make a file that never
   comes a window that cannot be left by its own keys.
5. **After a held `i`, `:q` is text.** Someone who types ahead means what they
   would have typed at the file: `ihttp://…` must not open a command line.
6. **"Try again" is where the failure is said.** A reading whose only second try
   is to close the window and open it again is a dead end, and one said by a
   notice alone leaves its place looking as if there were nothing. So a file not
   opened is said where its text would be: over an empty editor it reads as an
   empty file.
7. **A wait without a limit says why it has none.** A limit was not given to
   every wait: a search over a large tree or a question to the person is right
   to last, and a limit there would be a failure DevHub made up. A file and a
   folder are not of that kind on any machine: a disk of this Mac can stop
   answering too (a network drive), so they have the limits another machine's
   have.
8. **A sheet is left at any moment, and leaving it cancels nothing.** The keys
   were refused before, so that no Escape could cancel a clone, while a press
   outside left all the same and the clone's end was said nowhere. A clone
   nobody waits for has no Cancel: it writes one new folder, and stopping it is
   worth less than the risk of stopping it by a key that meant "let me out".
   Work that ends after the person has gone on takes them nowhere.
9. **A read or a save of this machine that did not answer is let go, and what it
   holds is bounded.** Nothing takes back a file call the system has not
   answered: it keeps one of Node's four file threads, which every file DevHub
   reads or saves shares, and four stuck reads stop all of them. Refusing
   further reads at the bound would take every healthy disk's files away for as
   long as one drive is dead, and more threads would only put it off, so they
   are done by the command another machine's are. That command is let go and not
   ended: ended, it could leave half a file. Known, and left: what else main
   asks of this machine's disks (`stat`, `realpath`) has no limit.
10. **A folder is followed only once it has just answered.** Following one here
    asks its disk on main's own thread (`fs.watch`), so a folder of a drive that
    has gone since it was listed would stop DevHub.

## 4. A list of its own for the inputs that are not the Editor's (2026-12)

### The requirement

There is one completion menu, Monaco's suggest widget, in the Editor and on
the command line. The composer's commands, the group page's handles and the
MCP panel's servers were three more lists, each with its own rows and keys.

### What was decided

1. **Those three are one component** (`components/OptionList.tsx`), and every
   later input that is not the Editor's takes it. Two lists are what the two
   kinds of input need; a third is a defect.
2. **They do not join Monaco's menu.** It draws only inside a Monaco editor.
   The composer holds pictures, grows with what is typed, sends with a key
   the person sets and is typed into through an input method; as an Editor it
   would have to be given each of those again, on every platform and on the
   phone, to gain a menu that looks the same as this one does now.
3. **The Editor does not join this list.** Its menu is asked for by language
   servers, filters and ranks as Monaco does, and has a details panel beside
   it, none of which a list of a dozen commands needs.
4. **The input owns the highlight, the list draws it**, because what Escape
   means differs with what else the input would do with it.

## 5. One density for the Sidebar, and the rail stays (2026-12)

### The requirement

The Sidebar had two densities (`appearance.sidebar_density`) and, for them,
sizes of its own: a glyph of 14 or 16 in a column of 16 or 18, a stroke for
each, count badges of 17 × 16 and 14 × 13, marks of 9, 11 and 14. Every other
list has one row and two sizes of glyph. The design language, for its part,
hid the Sidebar in a narrow window and showed it over the content, which the
app never did.

### What was decided

1. **One density, and the setting is retired.** Both densities had come to the
   same row height, the one every list has, so what was left to choose was a
   glyph two pixels larger and a little air. A density is a property of all
   lists or of none: if one is ever wanted it is one switch over the row heights
   (`docs/design-language.md`, "One density").
2. **Every row is one line.** The branch stands beside the Workspace's name.
   With a second line under it a Workspace would take the room of two rows to
   say what is read once, in the list where the number of rows in sight is
   what matters.
3. **The marks and the counts are the language's two sizes.** A pull request's
   two marks were 9 and 11 and had holes cut for them in the drawing under them,
   at offsets worked out for one size; hung past the button's corners they leave
   the drawing whole.
4. **The Sidebar folds to the rail and is never hidden.** The rail answers the
   two questions the Sidebar is there for, what is open and which Agent wants
   the person; a hidden Sidebar answers neither until it is asked for, and with
   no title bar it would leave the traffic lights on a page. 40 px is a small
   price for that at 720.
5. **No rule is added at a width.** The Sidebar is open or folded as the
   person left it, in a narrow window as in a wide one, which is how it was.

## 6. A Workspace is on screen from the ask (2026-12)

### The requirement

A folder on another machine was a row once its machine had answered: an SSH
connection, a password, a Tailscale sign-in. Until then the sheet was all that
said it had been asked for, and once that was left, nothing did.

### What was decided

How it works is [window-and-pages.md](../window-and-pages.md), "A Workspace being
opened".

1. **The state is the Workspace's**, the same one a launch is of its Agent
   ([`agents.md`](agents.md), "A launch is a state of the Agent").
2. **What needs the folder does not see it.** Nobody is handed a Workspace that may
   have no folder and left to check.
3. **What it waits for is said by its machine**, whose words every row on it
   already has, so the opening has none of its own.
4. **One the person asked for stays when it fails; one a program asked for goes**,
   and the refusal is the program's.
5. **After a restart it is not opened again by itself**: that would ask for a
   password nobody is waiting to be asked for.

## 7. A worktree made for a Workspace is a step of its opening (2026-12)

### The requirement

A branch taken in the Workspace picker has its worktree made first when it has
none. That may fetch, and it waits for its turn while another git runs in the
same clone ([`agents.md`](agents.md), "Git that writes a clone takes turns").
The Workspace was on screen once all of that was over.

### What was decided

1. **The Workspace has its row at once, on this computer too**, under the path the
   worktree is expected at. Git's answer is the one that counts. Where a Workspace
   is open on that path already there is no row of its own meanwhile: which branch
   that folder holds is git's to say.
2. **Closing the row cancels it, but a git that is running is not cut off**: half a
   worktree stops every later git in the clone, and a fetch may be the answer
   others wait for. What was being made is taken away in the same turn, never by
   force: what somebody has put there in between is theirs.
3. **A worktree git was stopped in the middle of is told apart by git's own mark**
   (`beingMade`), and the refusal it causes says how to remove it.
4. **A session resumed in a worktree that is gone is carried to the folder before
   its CLI starts**, because the CLI looks for it there.

## 8. Every worktree a Workspace is asked for on is made by its opening (2026-12)

### The requirement

Section 7 left out the ways that made the folder before they asked for its
Workspace: `agent new --branch`, `workspace open --worktree`, Assign Issue, a
session resumed or a Workspace reopened in a worktree that is gone. While a fetch
ran, or another git held the clone, the window showed nothing of any of them, and
the Orchestrator's starts are most of them.

### What was decided

1. **There is one way: the opening finds or makes the worktree.** What each of
   them asks for differs in its terms alone (`WorktreeWanted`).
2. **The asker's answer, deadline and refusal are what they were.** It is answered
   once the Workspace is open; the making has a git command's time and not an
   operation's.
3. **Assign Issue's Workspace is there before its Agent question**, which needs
   the folder for the sessions kept of it. Going back from the question leaves it,
   as it left the worktree on disk, but where the person sees it and can close it.
4. **A Workspace prepared for an Agent whose start waits is held by that start.**
   The Orchestrator's starts wait for a run slot, and a Workspace of its own with
   no Agent in it is closed after a minute, its worktree with it.

## 9. Only words written for the person are drawn of a failure (2026-12)

### The requirement

A failure's notice showed the program's own words: a serialised failure, an
id, an exception's message in English. The person can act on none of these,
and what they could act on, the sentence written for them, stood beside them
or behind them. A failure has to read as a sentence, whatever failed and
wherever it is drawn, and what the program said has to stay at hand for a
report.

### What was decided

What is drawn, kept and copied is [window-and-pages.md](../window-and-pages.md),
"Whose words a failure is".

1. **The kind of the error says whose words it carries**, and `Refusal`, which
   existed for what DevHub declines, was taken for all of them. Telling the two
   apart by the message's language or its form was not taken: an exception's
   message may be in Japanese (a file's name is in it) and a sentence may hold
   English.
2. **What nobody worded is one sentence, and it says that the failure is
   DevHub's own**, so that the person does not look for it in what they did. A
   sentence that quoted an exception (`…できませんでした: ENOENT…`) keeps the sentence
   alone. The words of a tool the person uses (git, ssh, Docker) are quoted:
   they are written for its user, and say what to fix.
3. **One place decides it, for the desktop and the phone.** Each boundary used
   to word what crossed it in its own way.
4. **What a command answers keeps the program's words.** Its reader, an Agent or
   a person in a terminal, has the answer and nothing else.
5. **A reason that is kept is kept for both readers.** Making the person's words
   of it where it is drawn was not taken: by then the failure is a text, and who
   worded it is lost.
6. **What can be done about it decides which failures are worded.** One the
   person can act on (a program not installed, a permission, a full disk, a
   container stopped, a host key that changed) says what to do next. For a
   broken assumption, a stream cut mid-way or an answer in a shape DevHub does
   not read a sentence could only say again that it is DevHub's.
7. **A failure drawn in place, under a field, has no 「詳細をコピー」**: it is about
   what the person is typing.
8. **An extension's refused requests stay English.** Their reader is the
   extension's author.

## 10. What the person asked for comes to the front where it is put up (2026-12)

### The requirement

A command pressed in the menu bar with the main window behind another, or by a
key or a button in Settings, asked its question in the main window, out of
sight: nothing was seen to happen. Each command that was found doing so was
given a call of its own to bring the window forward, and the next one was found
without it.

### What was decided

What comes forward and what is told is
[window-and-pages.md](../window-and-pages.md), "What the person asked for is in
front of them".

1. **The place that puts it up brings the window forward, not the command.**
   Each thing is put up in one place, so a command added later has nothing to
   remember.
2. **What is put up says whose act it is of**, because the act itself does not
   reach the place: the row that adds a Workspace has the page open the picker,
   and a close asks once the close has been tried, each a turn or more later.
3. **A notice does not say it, so the answer has a call of its own**: a failure
   reads the same whether a press or a sweep met it.
4. **What DevHub or an Agent puts up by itself never comes forward**, as before.
5. **Not over another app: the person is told there.** Else the question would
   stand unseen, with the act they asked for undone. A failure of their act is
   told too, since they think it done.

### What was not chosen

- _Every command brings the window forward as it runs._ A move by a key pressed
  in Settings, a copied link and a refresh ask nothing there, and would take the
  person from what they are doing.
- _A mark carried from the command to what it puts up._ It would have to pass
  through the page and through every wait on the way, and be lost in one.

## 11. What nothing brings back goes only by the person's answer (2026-12)

### The requirement

A worktree with commits no branch has (made with HEAD detached, as in the
middle of a rebase) was removed with them, clean as it looked. Then it was kept
whatever was answered: a close the person had agreed to stopped at its last
step, its Agents ended already, and could not be made to go on.

### What was decided

How it is counted and refused is [window-and-pages.md](../window-and-pages.md),
"A close asks once, then acts".

1. **The person closing it is asked, with how many there are**, and the close
   goes through.
2. **The answer covers what it was given to**: of more than that at the removal
   nobody was asked.
3. **Nobody else is asked, so nobody else removes them.** There is no flag for
   it: a flag would be an Agent's to give.
4. **A refusal comes before anything is stopped.**

### Added after

5. **The person deleting a task with its worktrees is asked too**, where 3 had
   them refused: it is their own act, as closing the worktree is.
