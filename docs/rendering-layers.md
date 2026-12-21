# Rendering layers

How the control-mode terminal (`apps/desktop/src/shell/terminal/control/`)
and its grid painter (`shell/grid/painter.ts`) put pixels on the screen,
and the rule they are held to. Read with `docs/terminal-mode.md` ("The
surface"). The app stays on Electron: the browser's compositor is the
layer system. (The Editor, `docs/editor.md`, is Monaco's own DOM and is not
drawn by this painter. The Neovim editor these rules were first worked out
for is gone.)

## Why a rule

Many rendering bugs had one shape: a feature worked out for itself where it
draws, how far it may draw and what it stacks over, and when that
computation was off by one something else broke:

- borders garbled while a pane scrolled (a scroll blit crossing the
  border's cells);
- one view cleared to make room for another;
- the glyph under the cursor a pixel off (page text, not the row's painter),
  then sliding in with the gliding cursor and standing still while text
  slid under it (a copy of the cell carried by the cursor, not the grid's
  text recoloured where the cursor covers it);
- a transparent canvas turning subpixel antialiasing off;
- a border's colour borrowed from the cells scrolling past beside it
  (a7ea595f);
- an overlay stuck small after a resize (3fe9146e).

## The rule

1. **Every surface is a layer, an element of its own**: each terminal,
   page, popup, menu, tab strip and border. It clips with
   `overflow: hidden`, scrolls by `transform`, and has an explicit z-order.
2. **Cell text is drawn only into its leaf's own canvas**, which is opaque,
   and every leaf is sized and placed on whole device pixels.
3. **Chrome is never painted into a cell canvas** — borders, outlines,
   badges, tabs — so a scroll or a grid redraw cannot touch it.
4. **Overlays stack by declared z-order** (the scrollback mode's label,
   the cursor, the preedit, the surface's state). Nothing hides or clears another layer to make room.
5. **A layer's colours come from its own data**, never from sampling its
   neighbours.

What follows the rule in code:

- `GridPainter.level(z)` (`grid/painter.ts`): one stacking element per
  `GridBox.z` (`grid/state.ts`). Inside a level the grids stack by
  `PART_Z` (a canvas, or a grid's scroll port holding canvas over ghost),
  never by which element was appended last. A guard test fails on
  `prepend` or `lastElementChild` in `painter.ts`.
- The terminal surface's order is one table (`control/stacking.ts`
  `CONTROL_Z`), as CSS custom properties on the surface (`--control-z-*`)
  and as the painter's levels: the terminal's grid, the scrollback mode's
  label over it (`notice`; what the terminal answers of a moment is its
  page's notice, said as DevHub's notice: `docs/page-notices.md`), the
  cursor, the IME's preedit, then the surface's state (a failure, a
  restart). A guard test holds the order and fails on a numeric z-index in
  the surface's CSS.
- Panes and boundaries are the layout's (`docs/decisions/layout.md`): a
  terminal surface draws one terminal, and the splits and tabs around it
  are DevHub's own elements, never cells. (The surface used to draw tmux's
  panes, with each pane's ground carried on to a hairline over tmux's
  border cells; that went with tmux's layout in Step 3.)
- Every grid is an opaque canvas (`alpha: false`): its text is set with
  subpixel smoothing on macOS. The scroll ghost holds a copy of an opaque
  canvas's pixels, already rasterised, so no text is set on it.
- The cursor (`grid/cursorInk.ts`): a shape over the text, never a carrier
  of it. Its element holds its ground and its _ink_, an opaque canvas of
  the grid's own cells around it painted by the grid's painter in the
  cursor's colours (`paintCursorInk`), placed on those cells inside the
  cursor and cut by its shape. What moves the text moves the ink: a scroll's
  glide (the canvas's `translateY(-off)`); what moves the cursor alone — its glide — is undone for the ink by the
  opposite `translate` on the same clock. Only transforms move, and at
  rest the ink is on the grid's device pixels, so the cursor's text is the
  grid's to the pixel.
- A terminal's selection and its hovered link (`docs/terminal-mode.md`,
  "The mouse"): not a layer at all. They are highlights of the terminal's
  own cells (`setMarks`, `terminalView.ts`: the
  cell's look on the selection colour, or underlined), painted by the
  grid's painter with its text, so they are cell-aligned, crisp and move
  with whatever moves the grid; no element sits over the text.
- Positions: canvases and scroll offsets (`grid/scrollGlide.ts`) are on
  whole device pixels.
- Each terminal has its own canvas; the ghost copies only from its own
  canvas, inside its text area.

## One stacking order

Everything DevHub draws stacks in one order, lowest first. It is declared
once and nothing outside the declaration picks a z.

The window stacks in **layers**: the panes, then the status bar, then the
Sidebar, then the window's own modal, notices and tooltip. A popup is in the
layer of what opened it, never at a tier of its own kind: a pane's menu is
under the status bar, the status bar's card is under the Sidebar, and
nothing a pane draws (a site's question over its page, a Smart Button, the
Editor's hover) is over the status bar or the Sidebar.

| Tier               | What                                                                                   |
| ------------------ | -------------------------------------------------------------------------------------- |
| content            | the page itself (a `behind` decoration and a `raised` part stay local)                 |
| sticky             | a header that sticks while what it heads scrolls                                       |
| chrome             | a page's fixed furniture: a seam, a find widget, a pane's status, the Smart Buttons    |
| pane-popover       | a pane's floating panel: a board node's details, the Editor's hover, a site's question |
| pane-menu          | a pane's menu, dropdown or completion list, the Editor's question                      |
| status-bar         | the window's status bar, over every pane                                               |
| status-bar-popover | a status item's card                                                                   |
| sidebar            | the Sidebar, docked or floating, and everything it draws                               |
| sheet              | a modal: a scrim and its sheet, a picker, the command line, a picture opened large     |
| toast              | a notification, over a sheet so it is never missed                                     |
| tooltip            | a few words that take no click, over everything                                        |

- **The tiers are the `--z-*` tokens** in `shell/styles/tokens.css`, and
  they are the only z-indexes a stylesheet or a page's script sets.
  `shell/styles/zIndex.test.ts` fails on a number anywhere else (a
  `PART_Z`, `PORT_Z` or `CONTROL_Z` entry from a table is not a number in
  place), and on a `--z-*` that `tokens.css` does not define. A part that
  must stay over a sibling is `--z-raised`, never a bigger number; a popup
  takes its owner's layer (`--z-pane-menu`, `--z-status-bar-popover`), never
  a higher one to win.
- **The window is one document** (`window/ShellDocument.tsx`). No region
  makes a stacking context but the Sidebar's (`window/document.css`), so a
  pane's popup is at its layer over every pane's region, and everything the
  Sidebar draws is in the Sidebar's layer. `window/stacking.test.ts` holds
  the regions, the popups and the layers' order to this.
- **A browser's page is a native view** over the whole document
  (`main/browser/tabViews.ts`): nothing the document draws can be seen over
  it. The same order holds by one rule: while anything is shown in the
  float layer (`window/floats.ts`: a pane's float, the status bar's card, a
  sheet) or the Sidebar is lifted over the content, every page on screen is
  covered: its view hidden at once, whether or not its still has come, and
  its place drawn in the document as its still, or as a plain surface until
  then (`pageHost/browserPlaces.ts`, `tabViews.ts` rule f), and so under
  every layer.
  A site's question is a float of its pane, at `--z-pane-popover`: under the
  status bar's card and the floating Sidebar, as any pane's popup is.
- **A popover under the floating Sidebar stays open where it is.** The card
  is transient, summoned by the pointer; moving the popover would make it
  jump twice for a glance at the Sidebar. A click in the card is the
  Sidebar's, not the board's, so it does not close the popover
  either; the popover is seen again as the card folds away.
- **Surfaces with a scale of their own** keep it inside an element that
  isolates it (`isolation: isolate`): the control-mode terminal
  (`.control-terminal-shell`, `CONTROL_Z` above, whose `state` — connecting,
  failed — covers the dead surface whole) and Monaco (`.monaco-editor`
  inside `.devhub-editor-window`, which also isolates an extension's page
  over it). Their internal numbers never meet the page's.
