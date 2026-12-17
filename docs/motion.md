# Motion and stability

How anything in DevHub may move on screen, and what must hold still. Every
page follows it: the conversation, the Sidebar, the Orchestrator, the
pickers, the notices, Settings — and the terminal surface, whose
own design (`docs/pane-motion.md`) is these rules applied to panes.

Motion is one part of the design language (`docs/design-language.md`); its
durations and easings are its tokens.

What the person asked for:

> 全体としてちょっとずつガタガタ感というか不安感があるところがあると思う。たとえばメッセージを送信したあとアニメーションではいるのにその後（追加の要素が入って？）clsみたいにガタついたり。アニメーションの始点と終点がしっかり一致して停止しなきゃいけない。手になじむ道具であるためには不安にならない、例えばワープしないとか驚かないとか、そういう一貫した手触りがすごくだいじ

## The rules

1. **Nothing moves unless the person caused it, or new information arrives
   in a predictable place.** A sent message, an answer growing at the end
   of a transcript, a card that changed lanes because its escalation did:
   these move. A row that a late element pushed, a column that narrowed
   because a scrollbar appeared, the transcript sliding because a button
   left: these do not, ever.
2. **Everything moves once per cause.** One change, one motion. An element
   that lands and then is nudged by something that arrived a frame later
   has moved twice; the second motion is a bug, and its cause is fixed
   where it starts (below), never covered by an animation.
3. **Start and end are real layout positions.** An animation starts where
   the element was _seen_ and ends where the layout _put_ it, to the
   pixel, and then stops. Its last frame is the layout at rest, not a curve
   value; nothing snaps at the end of a motion.
4. **Only transform and opacity animate.** Never `top`, `left`, `width`,
   `height`, `margin`, `padding`, `max-height`, `grid-*`, `flex-*` or
   `font-size`. A `transform` animation goes on an HTML element, never on
   an `<svg>` or anything inside one: to turn a drawing, turn a box around
   it. DevHub's Chromium (150) cannot run it on the compositor there
   (`compositeFailed: 1024`), so the main thread repaints every frame for
   as long as it moves. A change of place or size is laid out at once, at its final
   value, and _shown_ moving with FLIP (below). The exceptions are
   written beside their rules and in `motionRules.test.ts`: a disclosure's
   own height (`details::details-content`, which moves only what is under
   the person's click), a sidebar row collapsing as it leaves (`row-exit`,
   which ends at zero, where the layout ends too), and the Smart Buttons'
   box settling onto the spot it was dropped near (absolutely placed, so
   its place moves nothing else).
   A pane's handle widening from its mark is the fourth in a stylesheet
   (absolutely placed, its right edge fixed). Motion made from script has
   its own stated exceptions, all in the pane motion: a region's clip, the
   edge box's geometry and a region's stacking context while it moves
   (`docs/pane-motion.md`, "What is not transform and opacity").
   Three one-shot signals keep durations of their own, because they are
   signals and not transitions: the browser agent's ripple and its look
   (`browser-agent-ripple`, `browser-agent-look`) and a plan node's
   arrival light (`orchestrator-node-arrive-light`); they are named in
   `designLanguage.test.ts`.
5. **Input is never delayed.** No key, click or scroll waits for a motion.
   Filter results, a typed character, a selection: drawn in the frame they
   happen. A motion is decoration over a layout that is already final.
6. **Reduce Motion is respected.** The motion tokens take every distance
   and scale to nothing (`tokens.css`), so arrivals only fade; glides do
   not run; loops stop. State changes stay visible.

## What may animate

The tokens in `apps/desktop/src/shell/styles/tokens.css` are the only
durations and curves:

| what                                                                                      | duration                                                                            | easing                                                        | moves                                                                            |
| ----------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------- | ------------------------------------------------------------- | -------------------------------------------------------------------------------- |
| a response that follows a level as it moves (the dictation ring, a smart button's press)  | `--motion-instant` 80 ms                                                            | `linear`                                                      | `box-shadow`, colour                                                             |
| hover, press, focus edge                                                                  | `--motion-fast` 120 ms                                                              | `--ease-standard`                                             | colour, `scale()` on press                                                       |
| something arriving (an entry, a card, a notice, a line)                                   | `--motion-base` 180 ms / `--motion-slow` 240 ms                                     | `--ease-enter`                                                | rises `--motion-rise` (6px), grows from `--motion-scale-in`, fades in            |
| a popover                                                                                 | `--motion-base`                                                                     | `--ease-enter`                                                | from `--motion-scale-popover`, half a rise                                       |
| a small control popping in (Stop, the way back to the end, a check)                       | `--motion-slower` 320 ms                                                            | `--ease-pop`                                                  | from `--motion-scale-pop`                                                        |
| something leaving                                                                         | `--motion-exit` 140 ms                                                              | `--ease-exit`                                                 | fades, half a rise, in place                                                     |
| a change of place (FLIP glide)                                                            | 240 ms (`GLIDE_MS`)                                                                 | `--ease-standard`                                             | `translate()` only                                                               |
| a transcript following an entry that arrived (`followGlide.ts`)                           | 167 ms (`FOLLOW_GLIDE_MS`)                                                          | WinUI's point to point `(0.55, 0.55, 0, 1)`                   | the transcript's `translateY()` only                                             |
| a disclosure opening or closing                                                           | `--motion-slow`                                                                     | `--ease-standard`                                             | its own block size                                                               |
| a scroll by the wheel in a terminal ("Scrolling")                                         | 120 ms (`GLIDE_MS`)                                                                 | ease-out cubic `1 - (1 - t)³` (`glideOn`), taken on at speed  | the content's `translateY()` only                                                |
| panes as their layout changes (`docs/pane-motion.md`)                                     | 167 ms (zoom 250, a key's step 83, a drag 0; a window switch WinUI's slide, 300 ms) | WinUI's point to point `(0.55, 0.55, 0, 1)` (`paneMotion.ts`) | `translate()` of nested clips and content, `opacity`                             |
| the グラフ diagram gliding to a node a count or a mark goes to (`revealNode.ts`)          | 240–480 ms by distance (`revealMs`)                                                 | `--ease-standard`                                             | the scroll box's real scroll, landing exactly                                    |
| that node's one beat on arrival                                                           | 640 ms swell, 1.2 s light                                                           | `--ease-enter` up, `--ease-standard` back                     | `scale(1.12)` and back; under Reduce Motion the edge and glow alone              |
| the browser Agent's cursor going to where it acts (`docs/browser.md`, "Seeing the Agent") | 120–300 ms by distance (`glideMs`); the act waits for its arrival                   | `--ease-standard`                                             | the cursor's `translate()` only; under Reduce Motion a jump, and the act at once |

Repeating motion (the activity dots, a spinner, the ripple of a グラフ node
awaiting the person's answer) is what something is doing now; it is the
only motion with no end, and it stops under Reduce Motion. The ripple is
slow (2.4 s), scales and fades an absolutely placed `::after` (nothing
moves), and every node ripples in step; under Reduce Motion its glow
stays, still (`docs/orchestrator.md`, "The screen").

The spinner and the caret of a growing answer are animated images, not CSS
animations: an animated WebP (full alpha, drawn at 2x) used as the mask
over the colour token, so the theme's colour is theirs as a glyph's is
(`scripts/motion_images.py` draws them from the tokens;
`shell/styles/motion/`). A CSS animation that never ends costs the
document's thread on every frame drawn for anything else (its style,
pre-paint and layerisation are worked out again), and React's
`animationiteration` listener at its root makes each turn a frame of its
own; an image is turned by the compositor alone. Measured on Xvfb (software
compositing) with one conversation streaming, three spinners and the caret:
the document's thread 258 ms/s with the CSS loops, 217 ms/s with the
images, 213 ms/s with no loop at all; at rest, 11.5 ms/s and 12.5 frames/s
against 2.6 ms/s and 2 frames/s. A loop that stays a CSS animation keeps
to `transform` and `opacity`.

A theme change is not a motion: the new colours land in one frame
(`applyPalette` turns transitions off while the variables change).

## Scrolling

What the person said: scrolling with the wheel caught, and looked as if
the content were being rewritten. Two rules, on the terminal's panes:

1. **Every wheel tick scrolls at least one line, and no pixel is lost**
   (`shell/grid/wheelLines.ts`). A mouse notch is a few pixels on a Mac
   (4 for a slow turn), 120 on Linux, and a trackpad's first event of a
   swipe one or two: an event that starts a movement — the first after a
   pause of 50 ms (`TICK_GAP_MS`), or the first the other way — is a tick,
   and moves a whole line however small it is. Inside a movement the
   pixels add up and every whole line is given as it is reached; the line
   a tick took ahead of its pixels is paid back by the pixels after it, so
   a swipe moves by exactly the lines its pixels make. 50 ms is the gap
   that tells them apart: a trackpad (momentum included) sends an event
   every frame, 8–17 ms; a slowly turned wheel sends its notches 60 ms and
   more apart.
2. **What moves glides, and only by a transform, ending on the program's
   own picture.** The program (tmux) scrolls by whole lines in its
   own grid; DevHub draws the new grid moved back by the rows it scrolled,
   with a snapshot of what was on screen (the "ghost") beside it, and lets
   it go to rest (`grid/scrollGlide.ts`, `GridPainter`). Only what the program
   drew is ever shown; its last frame is the grid as the program drew it.

**Timings.** Every scroll of a tmux pane's copy mode glides in **120 ms on an ease-out cubic** (`GLIDE_MS`): VS Code's
smooth wheel scroll (125 ms), on the curve a scroll decelerates by. It
leaves at three times its mean speed, so its first 16 ms frame covers 36%
of the way, half in 25 ms and 90% in 65 ms; a glide from rest sets off as
of the frame before, so the frame a scroll lands in already moves.

**Fastest first, and taken on at speed.** The person: 「最初よりも中間のほう
が移動量が多くて、典型的な詰まった感じがする」. One curve does all of it
(`shell/landing.ts`'s `glideOn`): whenever a glide's end changes — a key
mid-glide, the next tmux scroll — it is taken on
from where the content is, at the speed it has or faster. Velocity never
drops at a retarget.

**A momentum's tail in tmux.** A trackpad's momentum (after a lift, or
dying away) is modelled once (`shell/wheelMomentum.ts`, `WheelMomentum`):
its speed, its decay fitted as a Mac's (exponential, τ ≈ 220 ms, to the
speed where its events stop), and so where it will stop. In whole lines: a line is given a glide ahead of the momentum (and once all but
reached), a stop nearer the line already shown moves nothing more, and a
momentum's line glides as long as the momentum takes to its next line or
its stop (`WheelLines.glideMs`), so the pane slows continuously onto its
last line as the momentum ends. **A movement never gives a line back**: a
lead the momentum falls short of stays owed to its later pixels. Before,
when the prediction fell, the lines taken ahead were given back the other
way — tmux scrolled back, and the person saw a scroll and then a
correction — on 68% of the Mac flick fixtures (`wheelLines.test.ts`, "a
movement never scrolls back"). The momentum's first speed is its first
event's pixels over the gap since the finger's last event (`LIFT_GAP_MS`
or more), not over one frame, which had read a 33 ms lift as twice the
speed: a gentle flick went 14 lines up and then 7 back.

**Per surface.**

- **tmux, a shell's history (copy mode):** drawn by the page in the
  wheel's own frame, from lines of the history tmux sent ahead, when the
  binding is a plain scroll (`docs/terminal-mode.md`, "The wheel, drawn
  ahead"); tmux's turn follows and lands on the same picture. One
  WheelUpPane/WheelDownPane
  binding turn per line, the person's own binding (`-N 1` is a line). The
  tick that puts the pane into copy mode scrolls it too (tmux's
  `copy-mode -e` alone only enters). Lines that come while the last ones
  are being scrolled are merged into one `send-keys -X -N n` when the
  binding is a plain scroll (`scaledWheel`), so a flick does not queue a
  round trip per line. One wheel event's lines are one message
  (`lines`) and one turn: sent a message a line, a notch's first line was
  scrolled on its own and the rest a round trip later, and the pane glided,
  all but stopped, and glided again. The page knows how far the mode scrolled from its
  state (`history - scroll`, `copyScrolled`) and slides the next picture in
  from there (`copyShift`); leaving copy mode by scrolling to the end
  slides down to the live screen — by the live history less the mode's top
  line (`copy-mode-closed`'s `history`), so output that came while the
  mode's copy stood still is slid past, not snapped in after the glide.
- **tmux, a program that takes the mouse** (less `--mouse`, htop, vim or
  Neovim): a wheel report per line, by the same rule, so a tick is at least
  one. It is not smooth, and cannot be: DevHub only forwards the wheel;
  the program decides how far to scroll and redraws its screen as text,
  and nothing says by how many rows it moved (guessing it from the rows
  would slide a screen that changed for another reason). The step is the
  program's own.

**Reduce Motion:** a tick lands on its line at once, and a tmux pane's
scroll is drawn at once; a trackpad is still followed, which is the
person's own hand, not an animation.

Measured on Xvfb at deviceScaleFactor 2, 60 fps screen captures, the
content's offset frame by frame: over a shell's history nothing moved at
all before (the wheel's binding never reached the pane: its
`if-shell` arm aimed at `=` was run outside a mouse event); after, a 4 px
tick is one line, gliding 8, 27, 30, 32, 33 px (dpr 2) and
resting; a 120 px notch is 7 lines in one glide, never back.

Checked end to end by `apps/desktop/test/app/terminal-scroll.mjs` (the
`app` stage of `scripts/test-local.sh`): the harness's DevHub, a pane of
colour-coded lines, notches, three Mac flicks replayed at their own times
and leaving copy mode after output; per frame the content's place from
the canvas and ghost the page placed. Each moves one way, a notch is one
glide, the old and new pictures meet on consecutive lines, and the rest is
tmux's view to the pixel.

## Start and end equal the layout

An enter animation is a keyframe _from_ an offset _to_ nothing: it ends on
whatever the layout is when it ends, so content arriving during it is
followed. What is forbidden is an animation whose end is a number computed
before the layout settled.

A change of place uses FLIP, measured against the committed layout:
`apps/desktop/src/shell/glide.ts` (`useGlide`). A commit that brings a new
`cause` (for a list, its keys in order) is the only one measured: the render
that brings it reads where each keyed leaf is while the document still
shows the commit before, and after its commit each one is measured where
the layout put it — in its container's _content_,
so a scroll is not a move, and with its own transform taken off, so a
running glide is not mistaken for the layout. One that was elsewhere is
translated back to where it was _seen_ (its last place plus how far a glide
still running had it) and let go. A change mid-glide therefore starts from
exactly where the element is drawn, and every glide ends on the layout.
What arrives comes into a place that is clear: while rows are still gliding
out of its slot to make room for it, it is not drawn (opacity 0, held by the
arrival's delay), and it rises in once the last of them has landed — so in no
frame is a new row over one still passing through. Name leaves, never their
containers, or a child glides twice. The
Orchestrator board uses it for its cards and lane headings, and the Sidebar
for its rows when the Orchestrator row's group changes shape (a lane
change, an arrival, a fold): `cause` says which commits may move things,
and no other commit is measured — a commit that moves nothing forces no
layout (it did on every Sidebar commit, a forced style and layout of the
whole document each time, statiolake/project-items#275), and `dimBeyond` dips a row that passes
over others to faint on the way (`docs/orchestrator.md`, "The
orchestrator's work in the Sidebar").

Anything positioned from a measurement (the Smart Buttons on the
composer) is placed in the frame the measurement changes in — a
`ResizeObserver` answer is rendered with `flushSync` — or it trails what it
stands on by a frame through every resize.

## Regions move with their document

The window is one document (`docs/window-and-pages.md`), and every region
of it — the Sidebar, the Agents, a conversation, a terminal, the Editor, a
browser tab's `<webview>` — is laid out by the same style pass and painted in
the same frame. A change of arrangement (the Sidebar collapsing, a split's
Agent half coming or going, the Orchestrator's conversation beside its
board), a divider being dragged and the window being resized move and
resize every region together, with no picture of an old size drawn at a new
place. The one exception is a browser tab's page, which its own renderer
draws again at the new size: until it has, Chromium shows its last frame
(not measured frame by frame yet).

It was not always so. The window used to be several pages, each in its own
view, laid out by main; a view moved and resized at once drew its old
picture at its new place until its page caught up (209px off for one to
three frames, measured on Xvfb at deviceScaleFactor 2, 60 fps captures), so
main moved such a view in two steps and held back a new view until its page
had drawn at its size (the content growing out of the window's top-left
corner on the Mac before that: 「スクラッチとかを最初に開いた時、左上一点から右下に伸びるような
アニメーションになるが、このアニメーションはなくしたい」). Both went with the views
(`docs/decisions/window.md`).

## Following new entries

Each entry that arrives in a conversation — a message, a Bash command, a
tool call, an answer, a request — comes in from below, and the transcript
following it is shown moving, not jumping. Two motions, one per cause, each
with a deliberate curve:

- **The entry appears**: `conversation-rise-in`, the arrival every DevHub
  card and notice makes — it fades in from nothing while rising
  `--motion-rise` and growing from `--motion-scale-in`, on `--ease-enter`
  over `--motion-slow` (240 ms). An arrival decelerates: it is fastest when
  it is least visible and settles gently, so the eye lands on it at rest.
  Only entries `useFreshEntries` marks rise in: output arriving, a few at a
  time, never a history loading; and the mark is put on the element once,
  so text streaming into an entry afterwards never starts it again.
- **The transcript follows it** (only while it is following the end): the
  scroll position is set to the end at once — the real `scrollTop`, so the
  person's next scroll, find and "at the bottom" read the true layout — and
  the transcript is drawn translated back down by exactly how far the
  scroll moved, then let go to `none` (FLIP, `followGlide.ts`). The motion
  is a change of place, so it is the one DevHub's panes make
  (`docs/pane-motion.md`): WinUI's point to point curve, 167 ms. It starts
  at speed, so the follow reads as the lines being pushed up by what
  arrived rather than a pause and a scroll, and stops hard on the layout
  with no overshoot. It is shorter than the fade, so the entry is in its
  place while it is still finishing appearing; together the entry slides up
  from under the composer and fades in.

The rules that keep it exact:

- **Interrupted, it starts where it is drawn.** Entries arriving in quick
  succession each start a new glide from the transform the running one has
  at that moment (read off the computed style) plus the new scroll
  distance, and every glide ends on `none`. Nothing jitters, nothing warps,
  and the end is the layout to the pixel.
- **Not following, nothing moves.** A transcript the person has scrolled up
  in is held by scroll anchoring as before; what arrives rises in at the
  end, out of view, and "New output" says so.
- **Streaming is followed by the scroll alone.** An answer growing token by
  token is not an arrival; the end is followed as it was, under any glide
  still running.
- **The glide never lengthens the scroll.** A translated box counts towards
  its scroller's overflow, so the transcript sits in `.conversation-follow`,
  which clips its block overflow (`overflow-y: clip`, not a scroll
  container): what the glide moves past the end is under the composer.
- **A jump is a jump.** The way back to the end, a send from far up, a pane
  shown again: any running glide ends on the layout first, and nothing
  that arrived while the pane was set aside glides when it is shown.
- **Reduce Motion:** the tokens take the rise and scale to nothing, so an
  entry only fades, and the follow is the jump it always was.

## Reserved space for late content

What will appear later has its room already, at its final size:

- **A placeholder is the size of what replaces it.** The "sending" bubble
  carries the empty actions row and the spacing its echo will have, so the
  echo takes its place without moving anything.
- **What comes and goes with a state keeps its room.** The activity line's
  room is kept while no turn runs (`conversation-activity-slot`); the
  composer's footer row keeps a line for the context readout.
- **What floats keeps no room.** The Smart Buttons on the composer and the
  way back to the end float over the transcript's last lines; the
  transcript ends right above the composer. (A reserve for the buttons,
  held at the most they had ever taken, was a gap at the foot of every
  conversation, and was removed.)
- **A row's parts are there from the row's first frame.** An answer's
  Copy row is drawn with its first block of text, empty or not.
- **Images have a size before they are decoded.** A thumbnail is a fixed
  tile with the picture scaled down inside it. Every other picture is drawn
  by `Picture.tsx`: one drawn from its own bytes has its size read off its
  header (`imageSize.ts`: PNG, GIF, JPEG, WebP, BMP, SVG) and is given
  `width` and `height`; one whose size is not known yet — a file an answer
  embeds while it is read, a picture in a line or a table cell, a Markdown
  image from the web — is a box of a fixed shape (4:3, the shape most
  charts a script draws have) from its first frame, with the picture
  scaled down into it. Its one rule: a picture taller than the box deepens
  it, once, at its foot, to at most a square; nothing else ever changes it,
  and a decode changes nothing. Measured with an answer embedding a 4:3
  PNG and a portrait screenshot in a table: what followed them jumped 488
  and 706px in one frame before; after, nothing below them moves.
- **An escalation's composer keeps its quick replies' row** while its
  question has none, so a question with options arriving fills the row
  (each reply rising in, in its place) instead of lifting the composer's
  top edge 32px in one frame; measured, its layout shift went from 0.0027
  to 0.
- **Skippable content is born visible.** `content-visibility: auto` lays a
  new element out at its placeholder size (`contain-intrinsic-size`) for a
  frame; the last chunk and the transcript's last lines are never skipped.
- **A scrollbar never takes room it did not have.** DevHub's scrollbars are
  styled, so never overlays, on the Mac too: every list that can grow
  keeps the bar's gutter (`scrollbar-gutter: stable`; `both-edges` where
  the column is centred). Content never sits under a bar: where there is
  no room to keep for one — compact mode's rail, one 26px entry in a 40px
  pane — no bar is drawn and the pointer grows the rail into the floating
  Sidebar, which has its gutter (`tokens.css`; guarded in
  `scrollbars.test.ts`). There is no exception: the one there was, the
  tmux prompt's completion menu, went with the prompt (Step 3 of
  `docs/decisions/layout.md`).
- **Skeletons equal the content.** A loading state is the height of what
  loads into it, or the place is empty until the content is ready.

## Scroll anchoring

A transcript follows its end while it is at the end, and stays exactly
where it is otherwise (`followScroll.ts`). Scrolled up, the browser's own
`overflow-anchor` keeps the line being read still while things above it
change; following, the end is the anchor and `overflow-anchor` is off. New
output is followed by the scroll, shown as one glide of the whole transcript
when an entry arrived ("Following new entries"); entries never move
relative to one another. Anything
that changes the transcript's length without new output (a reserve, a
status line) must not change it at all — see the reserved-space rules —
because a followed transcript moves by every pixel of it.

## No surprises

- New information arrives where the person expects it: at the end of a
  transcript, at the top of a ranked lane, in the corner for notices.
- Nothing appears from nowhere: what arrives rises and fades in, in its
  final place. Nothing leaves by teleporting others: what leaves fades in
  place, and what was under it closes up once, by a glide where the
  surface has one.
- Coming back to a page does not replay its arrivals (`useNoReplayOnShow`).
- A history loading is drawn as it is, not animated in.

## Guard tests

- `apps/desktop/src/shell/styles/motionRules.test.ts`: no `@keyframes`
  and no `transition` in a DevHub stylesheet moves a layout property,
  outside the written exceptions. Motion made from script is held where
  the test can see it: only `glide.ts`, `motion.tsx`, `followGlide.ts` and
  `window/paneGlide.ts` call `animate`, and only the last names a layout
  property or a clip in a keyframe. The terminal's stylesheets are
  held to it too: the terminal's cursor glides
  by a `translate` from where it was seen to its cell, and its ink (the
  text under it in its colours, `grid/cursorInk.ts`) by the opposite
  `translate` on the same clock, so the shape moves over still text. The same test holds the gutter rule:
  `scrollbar-gutter: auto`, the declaration that would give the gutter
  up, is written nowhere. Panes moving as a layout changes are
  `docs/pane-motion.md`'s, held by `paneMotion.test.ts`: every transition
  ends on the resting placement exactly.
- `apps/desktop/src/shell/glide.test.tsx`: a glide starts where the
  element was and ends on its place; what is new rises; Reduce Motion moves
  nothing.
- `apps/desktop/src/shell/conversation/picture.test.tsx`: a picture's size
  is read off its header; a picture whose size is known has it on the
  element, and one whose size is not is a box of the same shape before and
  after it arrives, deepened only by a taller picture.
- `apps/desktop/src/main/shell/shellWindow.test.ts` and
  `windowLayout.test.ts`: a view moved and resized by a change of
  arrangement waits off the window at its new size until its page has
  drawn, then lands at that size; a drag is followed at once.
- `apps/desktop/src/shell/agents/orchestratorScreen.test.tsx`: the answer
  composer keeps its quick replies' row while there are none.
- `apps/desktop/src/shell/conversation/followGlide.test.tsx`: following an
  entry that arrived glides from where the transcript was seen to `none`,
  on the point to point curve; an interrupted glide starts from the drawn
  offset plus the new distance; streaming growth, a transcript scrolled up
  and Reduce Motion do not glide.
- `apps/desktop/src/shell/conversation/stability.test.tsx`: the "sending"
  bubble has its echo's structure (so its height), an answer's Copy row is
  there from its first block, the activity line's room is kept, and Copy
  keeps its place when Rewind comes and goes.

Measured in the running app — layout-shift entries and every element's
place frame by frame, plus the screen — sending a message in a GUI
conversation went from a cumulative layout shift of 0.596 to 0.034 (what
remains is the answer growing at the transcript's end), with no entry
above the end moving after it has landed.

## Known, not yet fixed

- **Quick replies that wrap.** An escalation's composer keeps one row of
  room for its question's options; options that need a second row still
  lift its top edge by that row when they arrive.
