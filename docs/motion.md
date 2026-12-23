# Motion and stability

How anything in DevHub may move on screen, and what must hold still. Every
page follows it: the conversation, the Sidebar, the Orchestrator, the
pickers, the notices, Settings — and the terminal surface, whose
own design (`docs/pane-motion.md`) is these rules applied to panes.

Motion is one part of the design language (`docs/design-language.md`); its
durations and easings are its tokens.

A tool that fits the hand is never unsettling: nothing warps, nothing startles,
and a motion's start and end are exactly where things are.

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
6. **Reduce Motion is respected, in one place.** The end of `tokens.css` is
   the only rule that asks for it: every distance and scale token goes to
   nothing, so arrivals and leavings only fade, and so does
   `--motion-travel` (1 otherwise), by which whatever travels, turns,
   changes size or repeats with no end multiplies its time or its own
   distance. So a thing that moves is there at once, a loop stands in its
   resting look, and a look that turns in place (a colour, an edge, an
   opacity) turns as ever: state changes stay visible. A new motion needs
   no Reduce Motion rule of its own, and a sheet that writes one is refused
   (`motionRules.test.ts`); the two that remain swap a picture that turns by
   itself (the spinner, the caret of a growing answer) for a still one.
   Script that moves a thing itself (a glide, a pane, a scroll) asks
   `reducedMotion.ts` and puts it at its end; script that only waits a
   stylesheet's motion out reads the same tokens (`motionMs`) and asks
   nothing.

7. **A thing is placed by its box, never by what motion moves.** `translate`,
   `scale` and `rotate` belong to the arrival and the leaving, which animate
   them: a panel centred by `translate: -50% 0` flies out of its place as it
   leaves. Insets, margins and alignment place it (`motionRules.test.ts`).
8. **What arrives with a motion leaves with one.** A float drawn by a
   condition is given to `Lingers` (`shell/motion.tsx`), which keeps it, inert,
   for its leaving. Opened again before it has left, it turns round where it is
   and stays itself; it is not cut, and does not arrive a second time
   (`useLeave`). What its closing gives back (the keys, Back and Forward) is
   given at once, not after the fade. The one exception is the command line:
   it is typed into at once, so it is there, and gone, in one frame.
9. **What would be laid out anew on every frame is not animated.** Folding the
   docked Sidebar is a cut: every terminal and page beside it changes width
   with it, and would be laid out again for each frame of a glide. The floating
   Sidebar covers what is beside it and glides.
10. **What is already there answers where it is.** A refused key pressed again
    while its notice is up moves that notice once (`nudge`), and adds no second
    one.

## What may animate

The tokens in `apps/desktop/src/shell/styles/tokens.css` are the only
durations and curves, and script reads them there (`motionMs`,
`shell/motion.tsx`):

| what                                                                                      | duration                                                          | easing                                                        | moves                                                                                                                  |
| ----------------------------------------------------------------------------------------- | ----------------------------------------------------------------- | ------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------- |
| a response that follows a level as it moves (the dictation ring, a smart button's press)  | `--motion-instant` 80 ms                                          | `linear`                                                      | `box-shadow`, colour                                                                                                   |
| hover, press, focus edge                                                                  | `--motion-fast` 120 ms                                            | `--ease-standard`                                             | colour                                                                                                                 |
| something arriving (an entry, a card, a notice, a line)                                   | `--motion-base` 180 ms / `--motion-slow` 240 ms                   | `--ease-enter`                                                | rises `--motion-rise` (6px), grows from `--motion-scale-in`, fades in                                                  |
| a popover                                                                                 | `--motion-base`                                                   | `--ease-enter`                                                | from `--motion-scale-popover`, half a rise                                                                             |
| a small control popping in (Stop, the way back to the end, a check)                       | `--motion-slower` 320 ms                                          | `--ease-pop`                                                  | from `--motion-scale-pop`                                                                                              |
| something leaving                                                                         | `--motion-exit` 140 ms                                            | `--ease-exit`                                                 | fades, half a rise, in place                                                                                           |
| a change of place (FLIP glide)                                                            | `--motion-slow` 240 ms (`glide.ts`)                               | `--ease-standard`                                             | `translate()` only                                                                                                     |
| a transcript following an entry that arrived (`followGlide.ts`)                           | `FOLLOW_GLIDE_MS`                                                 | WinUI's point to point `(0.55, 0.55, 0, 1)`                   | the transcript's `translateY()` only                                                                                   |
| a disclosure opening or closing                                                           | `--motion-slow`                                                   | `--ease-standard`                                             | its own block size                                                                                                     |
| a scroll by the wheel in a terminal ("Scrolling")                                         | `GLIDE_MS`                                                        | ease-out cubic `1 - (1 - t)³` (`glideOn`), taken on at speed  | the content's `translateY()` only                                                                                      |
| panes as their layout changes (`docs/pane-motion.md`)                                     | 167 ms (zoom 250, a key's step 83, a drag 0)                      | WinUI's point to point `(0.55, 0.55, 0, 1)` (`paneMotion.ts`) | `translate()`, `opacity`, a clip and the edge box ([its exceptions](pane-motion.md#what-is-not-transform-and-opacity)) |
| the グラフ diagram gliding to a node a count or a mark goes to (`revealNode.ts`)          | 240–480 ms by distance (`revealMs`)                               | `--ease-standard`                                             | the scroll box's real scroll, landing exactly                                                                          |
| that node's one beat on arrival                                                           | 640 ms swell, 1.2 s light                                         | `--ease-enter` up, `--ease-standard` back                     | `scale(1.12)` and back; under Reduce Motion the edge and glow alone                                                    |
| the browser Agent's cursor going to where it acts (`docs/browser.md`, "Seeing the Agent") | 120–300 ms by distance (`glideMs`); the act waits for its arrival | `--ease-standard`                                             | the cursor's `translate()` only; under Reduce Motion a jump, and the act at once                                       |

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

The rules, on the terminal's history:

1. **The wheel moves the history by its pixels, and rests where they end**
   (`shell/grid/wheelPixels.ts`). A trackpad is followed to the pixel, its
   momentum as the OS sends it, and the view stops wherever it stops,
   between two rows if that is where it is. A mouse's notch (lines, pages,
   a delta of 50 px or more, or Chromium's notch count `wheelDeltaY` in
   multiples of 120 — a Mac's slowly turned notch is a few pixels) moves
   its own pixels, at least a row, and glides there; it too rests between
   rows. A movement's first event decides which it is, to its end
   (`WheelKind`), so a flick's fast events are never taken for notches. The engine scrolls by whole rows; the page holds the rows under
   the screen as well (`VtFrame.below`, `BELOW_ROWS`) and moves the
   display by the rest, a row ahead of the wheel the way it goes, so the
   row it comes to is drawn before it gets there.
2. **What moves glides, and only by a transform, ending on what the engine
   drew.** The engine's view moves by whole rows; DevHub draws the new
   grid moved back by the rows it scrolled, with a snapshot of what was on
   screen (the "ghost") beside it, and lets it go on to its rest
   (`grid/scrollGlide.ts`, `GridPainter`). The display never stands where
   neither the grid nor the snapshot drew: a wheel faster than the rows
   come waits at the edge of what is drawn for the next frame.
3. **What is line-based by protocol stays in lines**: a key or a paste
   (the view comes down to where the program writes), the scrollback mode,
   a view put back where it was — the display lands on the grid's row.
   A program that scrolls itself gets the wheel in steps
   (`shell/grid/wheelLines.ts`: every tick at least a step, no pixel lost).

**Timings.** A notch glides **on an ease-out cubic** (`GLIDE_MS`), the curve a
scroll decelerates by. It leaves at three times its mean speed, so its first 16
ms frame covers 36% of the way, half in 25 ms and 90% in 65 ms; a glide from
rest sets off as of the frame before, so the frame a scroll lands in already
moves.

**Fastest first, and taken on at speed.** One curve does all of it
(`shell/landing.ts`'s `glideOn`): whenever a glide's end changes — a key
mid-glide, the next notch — it is taken on
from where the content is, at the speed it has or faster. Velocity never
drops at a retarget.

**A momentum's tail in lines** (a program that takes the mouse; the history follows the momentum's own pixels instead). A trackpad's momentum (after a lift, or
dying away) is modelled once (`shell/wheelMomentum.ts`, `WheelMomentum`):
its speed, its decay fitted as a Mac's (exponential, τ ≈ 220 ms, to the
speed where its events stop), and so where it will stop. In whole lines: a line is given a glide ahead of the momentum (and once all but
reached), a stop nearer the line already shown moves nothing more, and a
momentum's line glides as long as the momentum takes to its next line or
its stop (`WheelLines.glideMs`), so the pane slows continuously onto its
last line as the momentum ends. **A movement never gives a line back**: a
lead the momentum falls short of stays owed to its later pixels, or it would be
seen as a scroll and then a correction (`wheelLines.test.ts`, "a movement never
scrolls back"). The momentum's first speed is its first
event's pixels over the gap since the finger's last event (`LIFT_GAP_MS`
or more), not over one frame, which would read a 33 ms lift as twice the
speed.

**Per surface.**

- **The terminal's history** (the pty host's engine, `VtPane.scroll`): rules 1 and 2. A trackpad's display is where the fingers put
  it in the wheel's own frame (the events of a frame are added up and
  taken in it, `HistoryScroll.requestTick`), the rows the engine has to move
  asked for in the same frame as one `wheel` message; each frame says how
  many `wheel` messages it took (`VtFrame.wheels`), so the page knows
  which lines it asked for are in the picture (`WheelsOwed`) and never
  asks twice. Hit-testing, the selection, the cursor and a preedit move
  with the display: a click on the half row at the foot is that row.
- **A program that takes the mouse** (less `--mouse`, htop, vim or
  Neovim): a wheel report for three rows of the wheel's pixels (rule 3),
  since three rows is what most programs scroll for one: the text moves
  about as far as the history would, and a tick is at least one report.
  It is not smooth, and cannot be: DevHub only forwards the wheel; the
  program decides how far to scroll and redraws its screen as text, and
  nothing says by how many rows it moved (guessing it from the rows would
  slide a screen that changed for another reason). The step is the
  program's own.
- **A full-screen program that takes no mouse** (less, man): an arrow key
  for each row, so it moves as far as the history would, a row at a time.

**Reduce Motion:** a notch lands on its rest at once, and a key's scroll
is drawn at once; a trackpad is still followed, which is the person's own
hand, not an animation.

Checked end to end by `apps/desktop/test/app/terminal-scroll.mjs` (the
`app` stage of `scripts/test-local.sh`): the harness's DevHub, a pane of
colour-coded lines, notches and three Mac flicks replayed at their own times;
per frame the content's place from the canvas and ghost the page placed. Each
moves one way, a notch is one glide, the old and new pictures meet on
consecutive lines, and it rests where its pixels end.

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
for its rows when which rows there are, or their order, changes (a lane
change, a row dropped elsewhere, a Workspace or an Agent arriving): `cause` says which commits may move things,
and no other commit is measured — a commit that moves nothing forces no
layout, and `dimBeyond` dips a row that passes
over others to faint on the way (`docs/orchestrator.md`, "The
orchestrator's work in the Sidebar").

What goes out and comes back (the floating Sidebar's card) is a transition
between its two resting values, never a keyframe animation for each way: a
keyframe starts at its own beginning, so one that begins while the other is
running jumps to it, and a transition starts from where the thing is drawn
and takes only the time that part of the way needs. The card's trailing edge
and the Agents' indent move by one registered number (`--sidebar-fold`,
`shell.css`), so they turn round together.

Anything positioned from a measurement (the Smart Buttons on the
composer) is placed in the frame the measurement changes in — a
`ResizeObserver` answer is rendered with `flushSync` — or it trails what it
stands on by a frame through every resize.

## Regions move with their document

The window is one document (`docs/window-and-pages.md`), and every region
of it — the Sidebar, the Agents, a conversation, a terminal, the Editor — is laid out by the same style pass and painted in
the same frame. A change of arrangement (the Sidebar collapsing, a split's
Agent half coming or going, the Orchestrator's conversation beside its
board), a divider being dragged and the window being resized move and
resize every region together, with no picture of an old size drawn at a new
place. The one exception is a browser tab's page, a view of main's over the document
(`docs/browser.md`): it is laid once the document has said the new place, and
its own renderer draws it again at the new size; until it has, Chromium shows
its last frame.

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
- **What leaves is the same glide, the other way.** An answered request folds
  to its line, and everything above comes down to the end: drawn up where it
  was, and let down to its place. Only a change of the transcript does this; a
  disclosure folding under the person's click is followed frame by frame.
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
- **What has no size until it is drawn keeps no room.** A diagram is its code
  until it is drawn, and how tall the picture is is known only then. A room
  guessed for it (a fixed shape, the code's own height) would be wrong for
  nearly every diagram, and either jump all the same or leave a gap for good.
  So it turns once, and what is being read holds still ("Scroll anchoring").
- **What comes and goes with a state keeps its room.** The activity line's
  room is kept while no turn runs (`conversation-activity-slot`); the
  composer's footer row keeps a line for the context readout.
- **What stands over the composer has a row of its own.** The Smart Buttons'
  room is kept above the composer whether or not one is offered, as tall as
  their row is (`--smart-buttons-room`, none where the person dragged them
  elsewhere): they lie on no words, at any width, and one coming moves
  nothing.
- **A button that comes and goes keeps its place.** Stop is the first of the
  composer's buttons, laid out unseen while no turn runs, so the microphone
  and Send are always where the hand knows them.
- **What is known is drawn with its page.** A new Agent's conversation is
  empty before anything has read it: its page arrives whole, the empty state
  and the composer together, with a line kept for what its start waits for.
  What only the CLI can say (its model, its mode, the Smart Buttons) comes
  into its own room, together.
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
  and a decode changes nothing.
- **An escalation's composer keeps its quick replies' row** while its
  question has none, so a question with options arriving fills the row
  (each reply rising in, in its place) instead of lifting the composer's
  top edge.
- **Skippable content is born visible.** `content-visibility: auto` lays a
  new element out at its placeholder size (`contain-intrinsic-size`) for a
  frame; the last chunk and the transcript's last lines are never skipped.
- **A scrollbar never takes room it did not have.** DevHub's scrollbars are
  styled, so never overlays, on the Mac too: every list that can grow
  keeps the bar's gutter (`scrollbar-gutter: stable`; `both-edges` where
  the column is centred). Content never sits under a bar: where there is
  no room to keep for one — compact mode's rail, one 28px entry in a 40px
  pane — no bar is drawn and the pointer grows the rail into the floating
  Sidebar, which has its gutter (`tokens.css`; guarded in
  `scrollbars.test.ts`). There is no exception.
- **Skeletons equal the content.** A loading state is the height of what
  loads into it, or the place is empty until the content is ready.

## Scroll anchoring

A transcript follows its end while it is at the end, and stays exactly
where it is otherwise (`followScroll.ts`). Scrolled up, the browser's own
`overflow-anchor` keeps the line being read still while things above it
change; following, the end is the anchor and `overflow-anchor` is off. A
diagram is never that line itself: its code is replaced by its picture, and an
anchor inside it would go with it and leave the text under it to jump. The
text above it in the view is, or else its foot
(`.conversation-diagram-place`): text above a diagram never moves, and the
text under it moves only when there is something above to hold instead. New
output is followed by the scroll, shown as one glide of the whole transcript
when an entry arrived ("Following new entries"); entries never move
relative to one another. Anything
that changes the transcript's length without new output (a reserve, a
status line) must not change it at all — see the reserved-space rules —
because a followed transcript moves by every pixel of it.

What the person opens or closes in it stays where they pressed it, whatever it
is (a tool's row, a thinking block, a plan, 「すべて表示」), and grows and
shrinks below. To open something is to read it, as scrolling up is: nothing
that arrives carries it away, and the end is followed again once the person
goes to it, sends a message, or closes what they opened with the end in view.
Closed at the end, the room it took is kept under it until something
fills it or they scroll up.

## No surprises

- New information arrives where the person expects it: at the end of a
  transcript, at the top of a ranked lane, in the corner for notices.
- A hint about what to press next (the digits on the Sidebar's rows while
  the prefix waits) is said after `--wait-after`, once the person has paused: a
  chord typed through changes nothing on the screen.
- A press lights nothing the keys only pass through: a Sidebar row is drawn
  as having the keys when they come by the keyboard (`:focus-visible`).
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
- `apps/desktop/src/shell/agents/orchestratorComposer.test.tsx`: the answer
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

## Known, not yet fixed

- **Quick replies that wrap.** An escalation's composer keeps one row of
  room for its question's options; options that need a second row still
  lift its top edge by that row when they arrive.
