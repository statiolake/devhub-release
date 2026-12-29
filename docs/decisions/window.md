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

1. **One shell document per main window** draws the title bar, the Sidebar,
   the Agents page, conversations, terminals, the board and task pages, the
   Workspaces' trees and their panes, the Editor (Monaco), toasts, the row tooltip, the
   picker, popups, sheets and every divider. Layout is the document's own
   DOM and CSS. A divider is an element with a grab area that overlaps its
   neighbours and holds the pointer (`setPointerCapture`). The views,
   their z-order, the seam grabs, popup lifting, the toast, tooltip and
   picker views, two-step moves and the 1.5 s late load are gone.
2. **A browser tab is a `<webview>`** in that document. Only the shell may
   have `webviewTag`, and each container has a partition. The rules (a)–(f)
   are in one place (`src/main/browser/webviews.ts`) and an Electron suite
   tests them (`docs/browser.md`, "A tab is a webview").
3. **Nothing heavy runs on the document's thread.** A conversation's
   Markdown (KaTeX, DevHub's links) and Shiki run in a pool of two workers,
   per settled block, and their answers are drawn as they come. Mermaid runs in
   a hidden, sandboxed frame at an origin of its own
   (`devhub-app://diagrams`), so it gets a process of its own. The drawing
   asks a service it is given (`RenderContext`), not a module.
4. **One bridge** (`preload/shell.ts`), typed from the IPC contract, with a
   region's routes keyed by an explicit instance id. The shell runs with
   `sandbox: true` under a real CSP.
5. **A crash of the shell's renderer reloads the document.** Main keeps the
   Editor's buffers, the conversations' transcripts and the terminals'
   sessions, so the reloaded document attaches to them again.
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

A conversation in a cross-origin frame has a process of its own. The spike
measured it as slightly better again (42/48/50). It was not built, because
the workers already meet the bound and a frame adds a second document to
keep in step: its own bridge, focus, drag and drop, and theme.

The drawing is provider-based so that the frame stays one step away. A
frame's document would provide its own `RenderService` (`RenderContext`)
and mount the same `ConversationSurface`. If the latency guard ever fails
with the workers in place, the conversations move into such a frame.

### The latency guard

`apps/desktop/test/latency` repeats the spike, the last of `test:pty` (locally
the `latency` stage, after the suites and on its own: beside them its pace
fell with their load, below). It uses the
real `ConversationSurface`, the real fold, the real render workers, Monaco,
and a terminal stand-in whose key goes through a worker. Keys are typed
through X while the three conversations are still, and again while they
stream, each over a history of 1500 entries. Each conversation is fed every
20 ms on the document's thread (30 characters a delta, above an Agent's
real rate), so the pace it keeps is what that thread has to spare. Each
answer is the spike's (prose with inline and display math, code in three
languages, a table, a list, a Mermaid diagram every third answer) plus a
160-line code block and a 60-row table (`LATENCY_LOAD=big`, the default).

The guard fails when streaming adds more than 35 ms to either surface's
median, when the three conversations fall below 70 events/s or 60 drawn
frames/s, or when **the document's thread is held over 250 ms at once**
while they stream (the longest task, from Chromium's long-task timing). It
streams until each conversation has come to the end of an answer, where its
long blocks settle.

**A task's time on the clock is not all its own.** Beside three processes
that kept the CPUs busy, the same work was held 80–500 ms on the clock, and
over 250 ms in 5 of 12 runs. So what the thread waited for a CPU in the
middle of a task, as Linux counts it (`schedstat`), is taken off. In 9 runs
with the pipeline on, at 51–100% busy, the longest was then 51–199 ms, of up
to 801 ms on the clock; in 7 with it off whose blocks settled, 256–405 ms.
Work, a collection of garbage and a wait for another thread or process
stay counted. A trace of the renderer was no measure of it: it lost the very
task that held the thread longest.

**Its bounds are a quiet machine's.** The stream is fed by timers on the
document's thread, so its pace is that thread's share of the CPUs, and a
busy machine lowers it as surely as a slow pipeline does. In the local
suite the guard ran beside vitest (one process per CPU), the other
Electron suites and the app stage; in 31 of those runs, kept from several
worktrees, its pace fell as the load stretched its run: 117–131 events/s
and 1–4 long tasks in the runs of 66–83 s (the guard nearly alone),
105–119 in those of 105–127 s, and 60–98 with 9–66 long tasks in those of
131–194 s, where every failure was (the pace under 70, and twice a
terminal key +55 and +60 ms while streaming, its still keys measured
earlier under another load). Nothing of DevHub's differed between
them. So locally it runs after the suites, on its own (the `latency`
stage), as CI runs `test:pty` after vitest, one suite at a time; and its
report says how busy the CPUs were in each phase (`# machine:`), so a
failure on a busy machine says so.

`LATENCY_PIPELINE=off` takes the pipeline away: the drawing in place on the
document's thread. Measured on this machine's 4 CPUs (12 keys a surface; ms).
The rows marked † were measured while the pipeline also drew in React
transitions (each frame's publish, and each worker's answer), with
`workers` and `transitions` keeping one half each; the transitions are gone
since (below).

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

**What each half bought, and the transitions removed.** The workers halve
the longest task (303–433 → 94–209 ms) and keep the pace; the transitions
changed nothing measurable. Alone they left the longest task where drawing
in place has it (311–350 against 303–433 off). With the workers, taking the
publish's transition away (`workers †`, 8 runs) and then the worker answers'
too (`on, no transitions`, 6 runs) kept every number inside the range of the
pipeline with them: the longest task 94–168 and 104–138 against 109–209,
key to paint p90 at most 50 ms in the terminal and 47 in Monaco while
streaming, max at most 56 and 76. The pace was 125–129 events/s against
132–136 in the same session, about 5 % less, far over the 70 floor. So the
transitions went: `ConversationPane` publishes each frame's transcript as it
is, and a worker's answer is drawn when it comes (`useRendered.ts`).

A long derivation was tried as part of the stream (one paragraph of 24
clauses, 48 inline formulas, drawn again at each delta while it grows): on
59 events/s, off 33 and +78 ms to the terminal. On failed the pace as well,
and a profile of it spent 89 % of the document's thread in Chromium's own
work (style, layout, paint of the growing paragraph), not in script, which
no worker takes away. With 10 clauses both were under the pace (on 65–68,
off 53–61) with the keys within bound. Keeping a formula already drawn out
of React's comparison did not change it (65). The stream was left as it
was; this is a decision (`docs/process-model.md`).

### Measured while building it

Each of these was found by measurement, and the design follows from it.

- **A guest's keys and `Page.reload` sent over its debugger reached the
  embedder.** CDP `Input.dispatchKeyEvent` sent to a `<webview>`'s
  debugger typed into DevHub's focused element, and `Page.reload` reloaded
  DevHub's document (the guest was destroyed). Both now go to the guest's
  own `webContents` (`guestCommands.ts`).
- **Loading into a guest while its element's `about:blank` was still
  loading crashed the guest** (SIGSEGV). Loading before that blank page
  committed was aborted. `attachGuest` waits for it to commit and stop.
- **A debugger attached to a guest while its first page loads crashed the
  guest** (SIGSEGV, exit code 11; `Emulation.setFocusEmulationEnabled`, the
  first command on every attachment, was enough). Playwright's `newPage`
  crashed one every few tabs, calm or loaded; on Electron 44.12.2, a
  debugger attached while the element's `about:blank` loaded, then a load,
  crashed 7 guests of 40. A tab is handed to Agents only
  once its first page has committed (`loadFirst`), though it is the
  person's, on screen, as soon as its element's empty page has settled; the browser suite's "a tab
  touched the moment it is made" pins it for an upgrade.
- **A page at `opacity: 0` is throttled** to a few frames a second. A
  hidden tab is instead laid out under the shell's ground (z −1, no pointer
  events), never `display: none` and never moved; it is drawn there only
  while an Agent works on it, `visibility: hidden` otherwise (a kept page
  drawn unseen took a sixth of a core each, measured).
- **The page zoom is the element's CSS `zoom`.** A preload's
  `webFrame.setZoomFactor` left a new guest's first document at
  `devicePixelRatio` 1. CSS `zoom` on the `<webview>` passes to the guest
  as device scale. Even then, a same-process navigation's first _script_
  saw the old ratio in 2 of 5 runs. Its first _frame_ was always right, so
  that is what the test reads. Tabs have no preload at all.
- **The render worker first loaded packages' `browser` builds, which use
  `document`.** Vite resolved the worker's imports with the document's
  conditions. A pre-resolve plugin now takes a package's `worker` export
  (`vite.config.ts`, `workerEntries`).
- **An input sent to the embedder's `webContents` is not hit-tested into a
  guest.** The tests press through X (xdotool) where they need the real
  route.
- **A click sent in the same frame that a menu was drawn over a page
  reached the page.** Chromium hit-tests the frame it has drawn. This is
  never a person's case, who clicks only what is on screen. Two
  `requestAnimationFrame`s in the document do not put a frame on the
  screen: the frame with a menu just added was presented after them in
  about half of 32 runs (by up to 20 ms; Element Timing's `renderTime`).
  So a test presses only once the frame with what it presses is presented
  (the browser suite's `presented`, `test/app/browser-clicks.mjs`), as a
  divider is pressed only once it is lit.
- **Re-sending a CSS transition's duration as 0 cancels it.** The Agent's
  cursor keeps the glide's duration until the glide ends.

### For a person to check on macOS

Linux CI cannot show these:

- IME in a conversation and in a webview;
- the traffic lights and the drag region;
- Retina 1px seams at the three kinds of divider;
- webview compositing and scrolling;
- Finder drag and drop onto the Editor and the terminals;
- popup child windows (OAuth);
- the launch flash;
- crash recovery.

### Left open

- A popup's own window is drawn at 100 %, not at its opener's zoom.
- A tab-style `window.open` (no features) becomes a new tab without
  `window.opener`, as a browser's tab opened from a link is.
- `frame-src` admits `devhub-app://diagrams`, alongside extension frames
  and pages.
- A same-process navigation's first script may see the previous zoom's
  `devicePixelRatio`; its first frame is drawn at the new one.

## 2. Drawing in the background (2026-12)

### The requirement

"In general there is battery life to think of, so drawing that can be
saved may be saved." The problem is the built-in browser. A page must not
stop because DevHub is in the background or its tab is hidden while an
Agent is working on it: that becomes an error.

### The rule

- **By default, everything DevHub draws follows the platform's power
  saving:** Chromium's background throttling and occlusion, and macOS's App
  Nap. That covers the window's document, the person's own tabs, popups,
  frames, and the Settings, Task Manager and Token Manager windows.
- **A built-in browser page an Agent is working on is a page in front.**
  This holds for as long as the Agent works on it, whatever the window's
  state (unfocused, covered, minimized, hidden, on another Space) and
  whether its tab is shown or kept.
  - Its timers and `requestAnimationFrame` run at their rate.
  - It reads `visibilityState` `visible` and is never told `hidden`.
  - It has the focus (`document.hasFocus()`).
  - It is never frozen.
- **"An Agent is working on it" is one fact DevHub already keeps:** the
  tab's debugger has a client of an Agent's road (`DebuggerMux.hasClients`).
  - It begins when the Agent takes the page: the CLI's driver's first verb
    on the tab, a script's call, or a CDP session attaching.
  - It ends when every such client has let go: the tab closed, the CDP
    session detached or its connection closed, or the Agent gone (its driver
    and CDP token go with it).
  - A popup opened from a held page is held with it.
  - It is level-triggered (`apps/desktop/src/main/browser/agentHold.ts`,
    `applyHolds`, called on every change of a tab's clients and on every tab
    made or closed).
- **Let go, a page is at once as the platform has it.** In a hidden window
  it is told `hidden`, and its timers and frames are throttled.

### What makes a held page a page in front

- **`setBackgroundThrottling(false)` on its contents.** Its frames and
  timers keep their rate in a hidden window. It is set back to `true` when
  the hold ends (below, **Let go in a hidden window**).
- **Electron's own visibility channel to a `<webview>`.**
  - A guest's `document.hidden` and `visibilityState` are Electron's, not
    Chromium's. Electron defines them on the guest's `document` from the
    embedder window's `isVisible() && !isMinimized()`, and sends them on
    `GUEST_INSTANCE_VISIBILITY_CHANGE`.
  - Throttling does not reach them. A guest unthrottled in a hidden window
    drew 60 frames a second and read `hidden` (measured). No CDP command
    changes them either.
  - So while a guest is held, `agentHold.ts` tells it `visible` on that
    channel and keeps Electron's own messages back. When the hold ends, it
    passes on what the window last said.
  - This is a private Electron interface (read in 44.12.2's source), so
    it must be checked on each Electron upgrade. The browser suite's test
    fails if it stops working.
- **Focus emulation** (`Emulation.setFocusEmulationEnabled`) is on while an
  Agent's client is open, and off once none is.
- **The whole window draws while any page in it is held.** Electron
  documents that one unthrottled web contents makes Chromium draw and swap
  frames for its whole window. A page let go in a window where another
  page is still held keeps drawing frames, though it is told `hidden`.
  That is why the browser suite runs its hold tests first, with no page
  held.
- **macOS:** while any page is held, the app holds a
  `powerSaveBlocker` (`prevent-app-suspension`), so App Nap does not slow it.
  It is released when no page is held.

### Let go in a hidden window

What undoes the hold, read in Electron 44.12.2's source
(`WebContents::SetBackgroundThrottling`, the patches `disable_hidden.patch`
and `allow_disabling_blink_scheduler_throttling_per_renderview.patch`):

- **`setBackgroundThrottling(false)` shows the page's widget** in a hidden
  window, and the window's hide does not reach it while throttling is off.
  Set back to `true`, it hides the widget again when the page's web contents
  is hidden (a guest's directly, a window's through its view).
- **Electron's Blink takes every visibility sent while throttling is off as
  `visible`,** keeping the one the browser sent; set back on, it applies
  that one.
- **A guest's `document.visibilityState` is Electron's** (above): the hold
  passes on what the window last said.

Measured in the browser suite (frames and ticks of a 10 ms timer a second,
300 ms after the Agent went, DevHub's window and the popup's hidden):

| Page                                    | Frames | Ticks | `visibilityState` |
| --------------------------------------- | ------ | ----- | ----------------- |
| The shown tab                           | 0      | 1     | `hidden`          |
| The kept tab                            | 0      | 1     | `hidden`          |
| A popup's window (held with its opener) | 0      | 1     | `hidden`          |

A guest hears `visibilitychange` twice when its window hides, held or not:
once from Electron's channel and once from Chromium (Electron's
`window-setup`); the first may still read `visible`.

### What is unthrottled for another reason

- **The UI part runner** (`extensions/uiRunner.ts`, `backgroundThrottling:
false`, as every sandboxed page's, `main/sandboxedPage.ts`). It is a window that is never shown, and its 1 s watch for hung
  Workers runs on its timers. Throttled, it killed a Worker that answers at
  once as hung (seen in the runner's own test under Electron, 2026-12).
- **Nothing else.**
  - The shell window's `backgroundThrottling: false` ("a terminal still
    drains, a conversation still streams") was removed. Measured with the
    window minimized: the document drew nothing, the terminal's program
    kept printing, and once shown the stream was drawn at once, every round
    in order (`test/app/background-drawing.mjs`).
  - The guests' `backgroundThrottling: false` was replaced by the hold.

### Measured

CPU over 20 s on Xvfb, across all of DevHub's processes, as a percent of
one CPU. One Workspace was shown with its terminal. A window manager's
minimize was reproduced with `test/app/x-minimize.py`.

| State                                     | Everything unthrottled (5205f111) | This rule |
| ----------------------------------------- | --------------------------------- | --------- |
| Idle, in front                            | 2.3                               | 3.0       |
| Idle, minimized                           | 0.4                               | 0.1       |
| The person's own tab animating, in front  | 13.6                              | 14.75     |
| The person's own tab animating, minimized | 13.35                             | 0.45      |

### Tests

- **Browser suite**, "a page an Agent works on is a page in front…":
  - Setup: a shown tab and a kept tab that an Agent holds, measured with
    another window focused, DevHub minimized and DevHub hidden.
  - While held: 60 frames and 100 timer ticks a second, `visible`, never
    told `hidden`, and focused. A script waiting on a frame, a timer and
    its visibility finishes. The screenshot and the click finish within
    5 s.
  - A popup with features opened from the shown tab, its window put in
    the background with DevHub's: the same frames, ticks, visibility and
    focus while held.
  - Once the Agent goes, in the hidden window: at once, each of the three
    told `hidden`, no frame and at most a few timer ticks a second.
- **Browser suite**, "what no Agent works on saves power…": the person's
  own tab and DevHub's document draw nothing in a hidden window, and draw
  again at once when it is shown.
- **App stage**, `test/app/background-drawing.mjs`: with the window
  minimized, the document draws nothing, a terminal's program is not held
  back, and the conversation's stream is drawn complete and in order once
  the window is seen. On 5205f111 the first check fails: 60 frames a
  second while minimized.

### For a person to check

- **macOS:** whether the power-save blocker keeps App Nap off a hidden app
  while an Agent works on a page, and whether occlusion of a covered
  window, minimizing and other Spaces leave a held page `visible` and
  running.
- **Windows:** native occlusion (`CalculateNativeWinOcclusion`).
- **On each Electron upgrade:** `GUEST_INSTANCE_VISIBILITY_CHANGE` and
  `_sendInternal`, and what `setBackgroundThrottling(true)` undoes (the
  browser suite fails if either moves).

## 3. One wait for every surface (2026-12)

### The requirement

Waiting looks the same everywhere and is never mistaken for a result. Before
this a wait was said at once, after 300, 320 or 600 ms depending on the
surface; some only spun; a file being read was an empty Editor, a folder being
listed an empty folder, and a picker's preview the row before.

### What was decided

1. **One component and one number** (`Waiting`, `--wait-after`): the rule is
   `docs/design-language.md`, section 12. The number is a token and script
   reads it; no code writes it again. 320 ms is what most of the places that
   held back already used.
2. **"Nothing at all to show" is read of the document, not of the area.** A
   wait is said at once only where the window would otherwise be blank
   (DevHub starting, the Settings window's first reading). Read of the area,
   every new terminal, every file opened and every row's preview would say it
   at once and take it away a few frames later, which is the flash the
   threshold is for. A blank area inside a window that stands is short, and
   it is drawn so that it cannot be taken for content.
3. **An area is cleared for a new thing at once, and named late.** The other
   order, keeping the old content until the new comes, is kept only where the
   old is still true of what the area names (a folder listed again, a
   terminal attached again). A preview of another row, or another file's text
   under this one's name, is wrong for as long as it stands, however short.
4. **What is typed at a file being read is held only where it needs the
   file.** Text and commands on the text are given to the file once it is
   there, and never to the empty text that stands in for it. Every other
   command (`:q`, another buffer or window, a picker, DevHub's own) runs at
   once, and what was held goes with the file it was typed at. Holding
   everything would make a file that never comes a window that cannot be
   left by its own keys. A command says itself whether it is on the text
   (`apart` in the Editor's registry); no list of them is kept elsewhere.
5. **After a held `i`, `:q` is text.** Someone who types ahead means what
   they would have typed at the file: `ihttp://…` must not open a command
   line. `<Esc>` ends it, as it always does, and the next `:q` leaves.
6. **"Try again" is where the failure is said**, for every reading: a file, a
   folder, a preview, a group of Settings, a page. A reading whose only
   second try is to close the window and open it again is a dead end, and one
   said by a notice alone leaves its place looking as if there were nothing.
7. **A wait without a limit says why it has none.** A limit was not given to
   every wait: a search over a large tree or a question to the person is
   right to last, and a limit there would be a failure DevHub made up. What
   is required is that it can be left. A file and a folder are not of that
   kind on any machine: a disk of this Mac can stop answering too (a network
   drive), so they have the limits another machine's have.
8. **A file not opened is said where its text would be**, not by a notice
   over an empty editor, which reads as an empty file. Its button takes no
   keyboard: the window's keys stay the Editor's, so `:e` and `:q` work.
9. **A sheet is left at any moment, and leaving it cancels nothing.** Once a
   row is taken Escape, Ctrl-C and a press outside all take the sheet away
   and what was asked for goes on. The keys were refused before, so that no
   Escape could cancel a clone, while a press outside left all the same and
   the clone's end was said nowhere. Leaving is therefore not the question's
   Cancel (which in the clone sheet is one question back) but the sheet's
   own. How it ended is said by whoever still can: the sheet, under the field
   that would answer the failure, or, once nobody waits there, a notice.
   Work that ends after the person has gone on takes them nowhere: the
   Workspace is opened beside what they are doing and the notice offers to
   show it. A clone nobody waits for has no Cancel. It writes one new folder,
   and stopping it is worth less than the risk of stopping it by a key that
   meant "let me out".
10. **A read or a save of this machine that did not answer is let go, and what
    it holds is bounded.** Nothing takes back a file call the system has not answered:
    it keeps one of Node's four file threads, which every file DevHub reads
    or saves shares, and four stuck reads stop all of them. Without a bound,
    a limit with "try again" beside it is the way there. So reads and saves
    have two of the four at most, and while both are kept, further ones are
    done by the command another machine's are (`fileThreads.ts`). Refusing
    them instead would take every healthy disk's files away for as long as
    one drive is dead; more threads would only put it off. A save let go may
    still land, so it says what another machine's lost save says, and the
    next save of that file begins once it has ended: one is under way however
    often it is tried, and an older text never lands over a newer. Its
    command is let go too and not ended, which could leave half a file.
    Known, and left: what else main asks of this machine's disks (`stat`,
    `realpath`) has no limit, and keeps a
    thread for as long as the disk is silent.
11. **A folder is followed only once it has just answered**, each time it comes
    to be shown. To follow one here asks its disk on main's own thread
    (`fs.watch`), so a folder of a drive that has gone since it was listed
    would stop DevHub. Opened again, it is listed again and its last listing
    stays meanwhile, which also shows what changed while nothing followed it.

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
4. **The input owns the highlight, the list draws it.** The keyboard never
   leaves the input, so what a key does is a function the input asks
   (`optionKey`), and Escape, whose meaning differs with what else the input
   would do with it, stays the input's.

## 5. One density for the Sidebar, and the rail stays (2026-12)

### The requirement

The Sidebar had two densities (`appearance.sidebar_density`) and, for them,
sizes of its own: a glyph of 14 or 16 in a column of 16 or 18, a stroke for
each, count badges of 17 × 16 and 14 × 13, marks of 9, 11 and 14. Every other
list has one row and two sizes of glyph. The design language, for its part,
hid the Sidebar in a narrow window and showed it over the content, which the
app never did.

### What was decided

1. **One density, and the setting is retired.** Both densities had come to
   the same row height, the one every list has, so what was left to choose was
   a glyph two pixels larger and a little air. A density is a property of all
   lists or of none: if one is ever wanted it is one switch over the row
   heights (`docs/design-language.md`, "One density"). A `settings.toml` that
   still has the key is told so, like every retired key, and the rest of the
   file applies.
2. **Every row is one line.** The branch stands beside the Workspace's name.
   With a second line under it a Workspace would take the room of two rows to
   say what is read once, in the list where the number of rows in sight is
   what matters.
3. **The marks and the counts are the language's.** 16 for what a row is, 12
   for a mark on it, the shared badge for a count. A pull request's two marks
   were 9 and 11 and had holes cut for them in the drawing under them, at
   offsets worked out for one size; at 12 they hang past the button's corners,
   where the row has air, and the drawing stays whole.
4. **The Sidebar folds to the rail and is never hidden.** The rail answers the
   two questions the Sidebar is there for, what is open and which Agent wants
   the person; a hidden Sidebar answers neither until it is asked for, and
   with no title bar it would leave the traffic lights on a page. 40 px is a
   small price for that at 720. It follows that an Agent's row leads with its
   status mark and not with a glyph, because the rail is that column alone,
   and that the Sidebar's column stands where the rail centres it and not on
   the gutter, so folding moves no mark.
5. **No rule is added at a width.** The Sidebar is open or folded as the
   person left it, in a narrow window as in a wide one, which is how it was.

## 6. A Workspace is on screen from the ask (2026-12)

### The requirement

A folder on another machine was a row once its machine had answered: an SSH
connection, a password, a Tailscale sign-in. Until then the sheet was all that
said it had been asked for, and once that was left, nothing did.

### What was decided

1. **The state is the Workspace's** (`WorkspaceState`: `under_way`,
   `failed`), the same one a launch is of its Agent (`Making`;
   [`agents.md`](agents.md), "A launch is a state of the Agent"). Its row is
   there, selected, in the frame after the ask, under the path that was asked
   for. The path becomes the machine's own when it is known; when another
   Workspace has that folder already, that one is what was asked for, and the
   Agents asked for meanwhile are its.
2. **What needs the folder does not see it.** `AppModel.workspaces` are the
   open ones, which git, the Editor, the terminals and the CLI's list go by;
   `rows` has the others too, for what is drawn. Nobody is handed a Workspace
   that may have no folder and left to check.
3. **An Agent can be asked for in it at once.** Its launch waits for the
   folder, and its pane says so. Nothing else can be opened there until then,
   and is refused in words.
4. **What it waits for is said by its machine.** Connecting, a password, a
   sign-in: `Runtime.silence` has those words for every row on the machine, so
   the opening has none of its own beyond that it is being opened.
5. **One that fails stays, with its reason, 再試行 and 閉じる, when the person
   asked for it.** Trying again tries the Agents that waited for it too. One a
   program asked for without going there goes, and the refusal is the
   program's. A notice says the end only to a person who is somewhere else.
6. **Closing it asks nothing and is at once**: nothing runs in it. The machine's answer, if one still comes, is dropped.
7. **Whoever asks for an open Workspace waits for it**: `workspace open`,
   `issue assign`, a session resumed there.
8. **One that stays is there after a restart, not open**, with the Agents
   that waited for it, its reason, 再試行 and 閉じる, as an Agent that had not
   started is; one that was still being opened says that DevHub ended
   meanwhile. It is not opened again by itself: that would ask for a password
   nobody is waiting to be asked for. One a program asked for is not kept,
   unless an Agent that stays is in it.
9. **A folder on this computer has no such state**: it is open before a frame
   could show it. Nor has a path that starts with `~`, whose place is the
   machine's to say: there is nothing yet to call the row by.

## 7. A worktree made for a Workspace is a step of its opening (2026-12)

### The requirement

A branch taken in the Workspace picker has its worktree made first when it has
none. That may fetch, and it waits for its turn while another git runs in the
same clone ([`agents.md`](agents.md), "Git that writes a clone takes turns").
The Workspace was on screen once all of that was over.

### What was decided

1. **The Workspace has its row at once, on this computer too, and the opening
   says how far it is** (its state's `step`): waiting for a git in the same
   clone, DevHub's or somebody else's, then making the worktree, then opening
   the folder. A branch that has its worktree goes straight to the last. The
   row and the panes say it, an Agent's asked for with the branch too. A
   refusal of git's stands there as any other reason does, and 再試行 asks for
   the same worktree.
2. **The row is under the path the worktree is expected at**, from the
   branch's name or from where the list had it. Git's answer is the one that
   counts. Where a Workspace is open on that path already there is no row of
   its own meanwhile: which branch that folder holds is git's to say.
3. **Closing the row cancels it, and leaves no worktree and no branch.** The
   wait for a turn ends at once. A git that is running is not cut off: half a
   worktree stops every later git in the clone, and a fetch may be the answer
   others wait for. So a fetch ends as it would have and nothing follows it,
   and a worktree that was being made is taken away in the same turn, with the
   branch if it was made for it. Never by force: what somebody has put there
   in between is theirs. A close that comes after the worktree is made and
   before the folder is read leaves it, complete, as that branch's.
4. **A restart in the middle leaves the row, to be tried again, and what git
   had finished.** A worktree that is there is that branch's and is used the next time it is
   asked for. One that git was stopped in the middle of is told apart by git's
   own mark (`beingMade`), and the refusal it causes says how to remove it.
5. **What makes its folder before its Workspace is asked for stays so.** Assign
   Issue asks which Agent after the folder is there, since the answers are the
   sessions kept for it. A session resumed in a worktree that is gone is
   carried to the folder first, because its CLI looks for it there. Both say
   it in their own sheet. A worktree the command line or the Orchestrator asks
   for (`workspace open --worktree`, `agent new --branch`) is made before the
   Workspace is asked for: nobody waits at the screen for it, and a refusal is
   the asker's alone.

## 8. Every worktree a Workspace is asked for on is made by its opening (2026-12)

### The requirement

Section 7 left out the ways that made the folder before they asked for its
Workspace (its point 5): `agent new --branch`, `workspace open --worktree`,
Assign Issue, a session resumed or a Workspace reopened in a worktree that is
gone. While a fetch ran, or another git held the clone, the window showed
nothing of any of them, and the Orchestrator's starts are most of them.

### What was decided

1. **There is one way: the opening finds or makes the worktree.** What each of
   them asks for differs in its terms alone (`WorktreeWanted`): the work it is
   for, a folder it is to have, whether an old copy of `origin` will do. The
   row, its steps, the cancel and the retry are section 7's for all of them.
2. **One a program asks for takes no focus.** Its row is where that program's
   Workspaces are: under the Orchestrator, or among the person's.
3. **The asker's answer, deadline and refusal are what they were.** It is
   answered once the Workspace is open. The making has a git command's time
   and not an operation's, row or no row. A refusal reaches the asker in git's
   words and is said nowhere beside it, and the row goes; one the person is
   looking at stays and says why.
4. **Assign Issue's Workspace is there before its Agent question.** The
   question still needs the folder, for the sessions kept of it. The Workspace
   is not selected meanwhile. Going back from the question leaves it, as it
   left the worktree on disk, but where the person sees it and can close it.
   Work in the clone's own folder opens as it did, with the Agent.
5. **A session is carried to its worktree between the opening and the launch.**
   Its CLI looks for it there, and git says only then where that is.
6. **A worktree that stays after its Workspace was closed is told.** Section
   7's point 3 leaves one that a hook or somebody put files in. A notice gives
   its path and git's reason, and opens it, so that closing it again asks
   about it and can delete it.
7. **A Workspace prepared for an Agent whose start waits is held by that
   start.** The Orchestrator's starts wait for a run slot, and a Workspace of
   its own with no Agent in it is closed after a minute, its worktree with it.
   The start holds it open instead, and its row says what is waited for
   (キュー待ち), until the Agent is there, the start fails or the task ends.

## 9. Only words written for the person are drawn of a failure (2026-12)

### The requirement

A failure's notice showed the program's own words: a serialised failure, an
id, an exception's message in English. The person can act on none of these,
and what they could act on, the sentence written for them, stood beside them
or behind them. A failure has to read as a sentence, whatever failed and
wherever it is drawn, and what the program said has to stay at hand for a
report.

### What was decided

1. **The kind of the error says whose words it carries.** `Refusal` existed
   for what DevHub declines; it carries every sentence written for the person,
   and no second kind was made. Telling the two apart by the message's
   language or its form was not taken: an exception's message may be in
   Japanese (a file's name is in it) and a sentence may hold English.
2. **What nobody worded is one sentence.** It says that the failure is
   DevHub's own, so that the person does not look for it in what they did.
   The words the program gave are in 「詳細をコピー」 and the log.
3. **A sentence does not lean on the program's words.** One that quoted an
   exception (`…できませんでした: ENOENT…`) keeps the sentence and gives the
   exception as its cause. The words of a tool the person uses (git, ssh,
   Docker) are quoted: they are written for its user, and say what to fix.
4. **One place decides it, for the desktop and the phone.** A boundary used to
   word what crossed it, each in its own way. All of them now hand on the same
   wire, and what draws it asks one function which words to draw.
5. **What a command answers keeps the program's words.** Its reader, an Agent
   or a person in a terminal, has the answer and nothing else. A refusal's
   answer is what it was; an error nobody worded says first whose failure it
   is.
6. **A reason that is kept is kept for both readers.** An Agent's failed start
   and a task's failed step held one text, the program's, which both the page
   and `--tell` gave. Making the person's words of it where it is drawn was not
   taken: by then the failure is a text, and who worded it is lost. The two
   are written down together, in the shape a `Refusal` already has, and an
   older file's one text is read by the rule every other failure is.
7. **What can be done about it decides which failures are worded.** A port's or
   a runtime's failure that the person can act on (a program not installed, a
   permission, a full disk, a container stopped, a host key that changed)
   says what to do next. A broken assumption, a stream cut mid-way or an
   answer in a shape DevHub does not read stays the program's: a sentence for
   it could only say again that it is DevHub's.
8. **Every notice of a failure can be handed on.** The windows that draw their
   own notices had the sentence alone. They have the same 「詳細をコピー」, by the
   same rule of what it copies. A failure drawn in place, under a field, has
   none: it is about what the person is typing.
9. **An extension's refused requests stay English.** Their reader is the
   extension's author.
10. **A test holds the rule** for what the source shows: a plain error made
    with a sentence in Japanese fails it.

## 10. What the person asked for comes to the front where it is put up (2026-12)

### The requirement

A command pressed in the menu bar with the main window behind another, or by a
key or a button in Settings, asked its question in the main window, out of
sight: nothing was seen to happen. Each command that was found doing so was
given a call of its own to bring the window forward, and the next one was found
without it.

### What was decided

1. **The place that puts it up brings the window forward, not the command.**
   A sheet, a question, a notice that is the answer and the command line are
   all there is, and each is put up in one place. A command added later has
   nothing to remember.
2. **What is put up says whose act it is of.** A sheet by its kind, a question
   by who asks. The act itself does not reach the place: the row that adds a
   Workspace has the page open the picker, and a close asks once the close has
   been tried, each a turn or more later. A new kind of sheet does not compile
   until it is said of it.
3. **A notice does not say it, so the answer has a call of its own.** A failure
   reads the same whether a press or a sweep met it. The commands' failures all
   pass one place and take that call there; the few acts whose whole answer is a
   notice take it themselves.
4. **What DevHub or an Agent puts up by itself never comes forward**, as before
   (record 1, and `docs/browser.md`, "Never in the person's way"). A sheet that
   either may put up stays: the person's own presses that lead to it are made in
   the main window.
5. **Not over another app: the person is told there.** The window comes
   forward only while one of DevHub's has the keys, or its menu bar. A question
   that took its time and found the person elsewhere waits, as one an Agent
   asks does, and is told as that one is: the same notification, under the same
   setting. Else it would stand unseen, with the act they asked for undone. It
   is said in the one place that finds the window may not come. A failure of
   their act is told too, since they think it done; that something came about
   is not, and nothing DevHub reports by itself.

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

1. **The person closing it is asked, with how many there are.** They are counted
   from git before the question, of a clean worktree too, whose close asks
   nothing else. The answer is theirs, and the close goes through.
2. **The answer covers what it was given to.** The count goes with the close.
   More than that at the removal, and the worktree stays.
3. **Nobody else is asked, so nobody else removes them.** The command line, the
   sweeps, `task cleanup --discard` and the deletion of a task with its worktrees
   are refused, with the `git branch` command that keeps the commits. There is
   no flag for it: a flag would be an Agent's to give.
4. **A refusal comes before anything is stopped.**

### Added after

5. **The person deleting a task with its worktrees is asked too**, where 3 had
   them refused. It is their own act, as closing the worktree is: its question
   counts these commits, 「変更を破棄して削除」 takes them, and 2 holds for it.
   What stays refused is the task's cleanup by anybody else.
