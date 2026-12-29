# Pane motion

How DevHub's panes move when their layout changes. The layout is DevHub's own
(`docs/decisions/layout.md`): a tree of panes per Workspace, each pane's page
drawn in a region of the window's one document. Read this with
`docs/motion.md`, the rules for the whole app, of which this is the panes' part.

The scene is the tree as laid out (`shell/window/paneScene.ts`), the planner says
what moves from where to where (`shell/window/paneMotion.ts`), and
`shell/window/paneGlide.ts` draws it on the regions.

## The rules

1. **The layout is final at the commit.** Every region, edge and handle is laid
   at its resting rectangle, and the keys are where they belong, before anything
   moves. Motion only fills the time between what was seen and that layout. It
   never predicts one.
2. **Endpoints are exact.** A transition starts from what is on screen and ends
   on the layout to the device pixel: once a track's time is up it answers its
   resting place itself, never a value of the curve.
3. **Input is never held for a motion.** A key typed during a transition is the
   new layout's.
4. **Content never stretches or reflows mid-motion.** A page is laid out at its
   final size from the first frame and shown through a moving clip.
5. **Nothing warps.** A new layout during a transition starts a new transition
   from where each pane is drawn.
6. **Short and decisive.** 83 to 250 ms on one curve that brakes hard and does
   not overshoot. Under Reduce Motion nothing moves.

## What each change does

| Change                                                                                                  | What moves                                                                                                                            | Time   |
| ------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------- | ------ |
| Split                                                                                                   | Every edge of the row (or column) travels to its even place, and those that were over the new pane uncover it in place                | 167 ms |
| Close                                                                                                   | The panes of the row (or column) grow to their even places, over the gone pane's ground                                               | 167 ms |
| Equalize, swap, move, a pane dropped                                                                    | Every edge that moved, on one clock; a dropped pane travels from where its drag was                                                   | 167 ms |
| A resize step by key (an edge moved by one press's cells)                                               | The edges that moved                                                                                                                  | 83 ms  |
| Zoom                                                                                                    | The zoomed pane grows over the others from its own rectangle; they move away from it, 30% of its edge's travel, and fade out under it | 250 ms |
| Unzoom                                                                                                  | The zoomed pane shrinks to its rectangle; the others come back from 30% away, fading in, under it                                     | 250 ms |
| Resize steps less than 250 ms apart (a held key), however many a late frame draws as one; a resize drag | Nothing: placed at once                                                                                                               | 0      |
| Another tab, the window or the Sidebar resized, a first view, Reduce Motion                             | Nothing: placed at once                                                                                                               | 0      |

A glance (a page opened over a pane's page) arrives inside the card, which does
not move.

## The model

A **transition** is one clock and one curve shared by every pane of the tree.
Each pane has one of three roles, matched by its id:

- **keep**, in both layouts: its page travels with its card's top left corner,
  inside a clip that goes from the rectangle it was seen in to its own box.
  Where it was larger, its ground stays under the edge that travels, so what the
  edge leaves is uncovered by it.
- **new**, only in the new layout: it is at its final rectangle from the first
  frame, uncovered by the edges that leave it (between two panes, one to each
  side), and its edge's ring with it. It does not slide or scale.
- **gone**, only in the old layout: its card's ground stays where it was, under
  the panes that grow over it.

Keep is over new, new over gone, and the pane with the keys over the others. At
rest no pane overlaps another, so the order matters in motion only.

What is interpolated is each pane's four edges, not its place and size, all on
the same eased progress and each snapped to device pixels every frame. Two panes
that share an edge in both layouts share it in every frame: no seam, no overlap.
That holds however late a frame is, because nothing of a transition runs by
itself: its animations are paused, and once a frame one progress is worked out
and every animation and every clip is put there (`paneGlide.ts`, `runTogether`).
A late frame moves nothing; the next one moves it all. It starts at the first
frame drawn after the commit.

A layout committed during a transition starts a new one from each pane's drawn
place, with the roles worked out again: a pane gone and back within the motion is
a keep from where it was. Position is continuous and speed is not carried over;
the curve starts at moderate speed, so a reversal reads as a turn and not a jolt.

## The card first

A pane key changes the layout tree in main before any round trip to a
backend, so the frame after the key shows it and the motion starts there
(`main/pane/treeLayout.ts`, `main/pane/paneService.ts`):

- **A request that only arranges** (the keyboard to another pane, a zoom,
  a tab chosen, a move, a swap, a resize) reads the tree as it is known
  (`PaneLayout.known`), not the pages. What a page is (its program, its
  folder) is read only by a request that reads or writes it.
- **A new terminal's pane is laid out, then its PTY is made**
  (`PageKindPort.paneIsPage`, `TreeLayout.placed`). Where it starts is
  read just before the PTY is made (`FreshWhat`: the folder its pane of
  origin is in then). Its view attaches once the PTY is there
  (`TreeLayout.made`, asked at the attach); what is typed meanwhile is
  held by the surface and sent then. A PTY that could not be made takes
  its pane out again, and the failure is said. The view of a PTY the
  layout made a moment ago does not ask the server whether it is there
  (`made` says it is, once): that listing was 90 ms of the way to the
  first prompt.
- **A new pane is an empty card, then its prompt.** The terminal's input is
  in the commit that draws the card (a layout effect), so a key typed at
  once is held by it and not lost on the bare region. "Connecting" is
  the one wait (`docs/design-language.md`, "The wait"): said once it has
  lasted `--wait-after`, over the empty card on a first view and over the
  picture it had on a view attached again (its host restarted, a Retry). The pane's page is drawn from the tree
  its region was laid from (the window's arrangement, `PageApp`), and
  starts from what the document holds (`documentModel.ts`), so the
  input is never a message behind the card.
- **A new terminal waits for two tmux clients and one reading.** Where it
  starts is its pane of origin's folder as it is now: that pane's kind's
  pages are read, and no other kind's (`TreeLayout.placed`, `fresh`). What
  is not worked out from that pane (what the person chose, the file tree,
  a browser tab) is made without that reading. The
  PTY is then one look at the server (whose it is, its sessions, its
  windows) and one queue that makes the window, marks it and reads it
  back (`TmuxTerminalRuntime.ptySpawn`).
- **A key typed after the keyboard moved is the new place's.** Main places
  the keyboard and the document's focus follows a little later; a key in
  between would be the pane's the person left. Main takes it
  (`main/shell/heldKeys.ts`) and types it again, in order, when the
  document says the placement landed (`keyboardLanded`): never lost,
  never the old pane's. The rule is one: a key is delivered only after
  every placement before it has landed. The keys held are typed again one
  at a time, each in a task of its own, so one that itself moves the
  keyboard (a second split) holds those after it behind its own
  placement.
  - **The wait is bounded** (`LANDING_BOUND_MS`, the slowest motion,
    `--motion-slower`): a keyboard that does not answer is worse than a
    key in the wrong pane. Past it the keys go where the focus is, in
    order. That is no failure of anything the person did, and nothing
    they can act on, so it is no notice: when keys waited, main's log
    says the region, the placement's number and how many. A region slow
    to be drawn (a Workspace opening) lands late with no key waiting, and
    nothing is said.
  - **The bare region holds nothing** (`shell/window/keyboard.ts`,
    `reached`). A region takes the focus itself only while nothing of it
    can (a pane laid out before its page is drawn); a key there reaches
    nothing. So a region registered or shown, and a home drawn in it (a
    terminal's input mounted or shown, `homeShown`), complete the
    placement whenever the focus is on the bare region, on what of it is
    hidden, or nowhere. A surface never decides by itself that it takes
    the keys (a pane focused in the tree is not where the keyboard is
    placed): it says its input is drawn, and the placement decides.
    A button that goes while it has the focus (a row withdrawn) leaves
    the focus nowhere: the placement lands again on its region.
  - **A landed placement is checked** (`shell/window/keyboard.ts`,
    `FOCUS_SETTLE_MS`): once the focus has settled, it must still be on the
    placed region's input (a terminal's, a composer) in a document that
    has the focus. One that is not (a new pane drawn as placed, its
    cursor hollow, the keys going elsewhere) is not placed again behind
    the person's back: main's log says the region, the placement's
    number, where the focus was and when, and the notice
    「キーがペーンに届いていません。」 with 「もう一度」 stands until a
    check holds. A pointer pressed since is the person's move, and ends
    the check; an unfocused window defers it to when it has the focus.
  - **A move made with the pointer is a move like a key's**: a tab
    pressed, a pane pressed (`paneAct`) begin the same wait as a pane
    command by key (`keyCommandBegan`), so what is typed after the press
    waits for where it puts the keyboard.
  - **What a terminal is typed while its view is coming is one wait**
    (`shell/terminal/control/attachHold.ts`): from the first attempt, or
    the host's restart, until a view is attached, however many attempts
    that takes. An attempt made again by itself keeps what was typed
    before it.
  - **Keys under an input method's composition are not held.** Chromium
    hands them to the input method before `before-input-event`
    (`main/shell/keyboard.ts`), so main never sees them and cannot take
    one or type it again: they go where the document's focus is. Nothing
    works around this; a composition begun within the few frames between
    a placement and its landing starts in the pane the person left.
  - A key main cannot say as an input event (a dead key) is not held
    either, and only the window's own document's keys are (not a browser
    tab's page's).
- **A Workspace's tree is said once**, on the window's arrangement
  (`WindowArrangementWire`: `trees` for the Workspaces in the window,
  `others` for the rest; `treeOf` reads either). The snapshot does not
  carry it: a key that only arranges panes is one message to the
  document, and a region and its page are never two messages apart.
- **A close takes the panes out once nothing refuses**, and their pages end
  behind them. Whether one refuses (a program in front of a shell) is
  read first, from the kinds that have a page ending and no other: what
  runs in a terminal changes without main hearing of it, so a terminal's
  close waits for one listing of the terminals, and a close that ends none
  (the file tree's) waits for none.

`test/app/pane-latency.mjs` (the `latency` stage) bounds the key's way to
the first frame that shows it, and a split's first picture against what
tmux alone takes from `split-window` to the new pane's first byte.

## What is not transform and opacity

The window's panes are regions of one document, and their motion is made
from script (`shell/window/paneGlide.ts`, the Web Animations API). Three
things in it are outside the rule that only transform and opacity move
(`docs/motion.md`, rule 4). Each is stated here and nowhere hidden:

- **A region's clip.** A pane that grows or shrinks shows its final
  layout, clipped to the rectangle it has at that instant: the clip
  (`clip-path: inset(... round ...)`) moves with the transform. It is
  written to the element's style a frame at a time, by the transition's
  clock, and is not itself an animation: an animation of
  `clip-path` beside one of transform or opacity stopped DevHub's Chromium
  (152) for good on the first split (the renderer's main thread never came
  back). Nothing is laid out again by the clip; the page under it is
  repainted where the clip's edge passes.
- **The edge box's geometry.** The focus edge and a pane's border are one
  absolutely placed box over the panes (`.pane-edge`). It animates `left`,
  `top`, `width` and `height`, because a scaled box would scale its 1px
  line and its radius. It has no children and nothing is laid out after
  it, so its geometry moves nothing else.
- **A region's stacking context, for the motion only.** A region that is
  transformed or clipped is a stacking context while it moves, so a float
  drawn inside it is ordered within it for those milliseconds. Floats of
  the window's own layer (a picker, a dialog, a notice) are outside every
  region and are not affected.

A browser pane's page is a native view laid by its slot, not an element:
it takes its final rectangle at once in every pane motion, and it is gone
at once when a glance leaves. There is no still of it to move.

A page of any other kind that a glance took away keeps its region, inert,
over the page that was under it, for `--motion-exit`, and then goes
(`ShellDocument.tsx`, `paneScene.ts` `glanceLeft`).

An Editor's page is the second exception: the Editor draws every window on
its one surface and stops drawing a window the moment it closes, so the
file's text is gone at once although the page's region lingers for the
exit. There is nothing of it left to fade.

## Why these values

The curve is WinUI's point to point, `cubic-bezier(0.55, 0.55, 0, 1)`, and the
durations WinUI's `ControlFast` (167 ms), `ControlNormal` (250 ms) and
`ControlFaster` (83 ms); Microsoft Learn, "Motion in Windows 11" and "Timing and
easing". The curve leaves at moderate speed, travels, then brakes to rest: at
167 ms it is half way at 47 ms, 90% at 77 ms and 99% at 129 ms. Nothing crawls at
the end and nothing bounces.

- **167 ms for a structural change**: 90% of the way is done at 77 ms, so the new
  layout is there essentially at once for someone typing, while the eye can still
  follow where the space went.
- **250 ms for a zoom**: its travel is the whole tree, about twice a split's.
- **83 ms for a key's step**, done in about 40 ms; steps that repeat are placed at
  once, so a held key never trails. A late frame draws several of them as one:
  any other places of the same panes that soon after a step are taken as more of it.

What was not taken:

- **A spring or a long ease-out** (Hyprland's defaults). An ease-out of 479 ms is
  90% there at 173 ms and creeps for the rest, which makes it hard to tell when
  the move is over; a spring passes its endpoint.
- **Scaling a page or a picture of it.** It stretches glyphs, and the picture has
  to be swapped for the live page at the end, a visible change at the moment the
  motion should be settling; what is typed meanwhile is hidden until the swap.
- **Crossfading** the old layout and the new, which doubles the text.
- **Moving a terminal's lines by where they are in the new picture.** The page
  moves as a whole, glued to its card's corner. A copy of the rows would be
  frozen while the program goes on drawing, and what is typed would not show
  where it stays.
