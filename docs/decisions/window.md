# The window as one document: decision records

Why `docs/window-and-pages.md` and `docs/process-model.md` say a main window
is one document. Append-only, the oldest first: a record is never edited to
match a later change; a later decision is a new record that names the one it
changes.

## 1. One document per main window (2026-12)

### The owner's rulings

Quoted as given:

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
With a GUI Agent on screen: 23 → 12, 2828 → 1215 MB. The table is in
`docs/process-model.md`, phase 8.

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
while they stream (the longest task, from Chromium's long-task timing).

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
was; this is an owner decision (`docs/process-model.md`).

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
  divider's drag shield is pressed only once the lit divider is.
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

### Left for the owner

- A popup's own window is drawn at 100 %, not at its opener's zoom.
- A tab-style `window.open` (no features) becomes a new tab without
  `window.opener`, as a browser's tab opened from a link is.
- `frame-src` admits `devhub-app://diagrams`, alongside extension frames
  and pages.
- A same-process navigation's first script may see the previous zoom's
  `devicePixelRatio`; its first frame is drawn at the new one.

## 2. Drawing in the background (2026-12)

### The owner's ruling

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
false`). It is a window that is never shown, and its 1 s watch for hung
  Workers runs on its timers. Throttled, it killed a Worker that answers at
  once as hung (the pty stage's XT4, measured 2026-12).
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
