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
   right area's strip, the Editor (Monaco), toasts, the row tooltip, the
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
renderers (2879 MB resident) before, 11 with one renderer (1120 MB) after.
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

`apps/desktop/test/latency` repeats the spike in the pty stage. It uses the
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
  crashed one every few tabs, calm or loaded. A tab is handed out only once
  its first page has committed (`attachGuest`); the browser suite's "a tab
  touched the moment it is made" pins it for an upgrade.
- **A page at `opacity: 0` is throttled** to a few frames a second. A
  hidden tab is instead drawn under the shell's ground (z −1, no pointer
  events), never `display: none` and never moved.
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
  never a person's case, who clicks only what is on screen.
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
