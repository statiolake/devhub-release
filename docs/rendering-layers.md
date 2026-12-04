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

1. **Every surface is a layer, an element of its own**: each tmux pane,
   popup, prompt, menu, chooser, tab strip and border. It clips with
   `overflow: hidden`, scrolls by `transform`, and has an explicit z-order.
2. **Cell text is drawn only into its leaf's own canvas**, which is opaque,
   and every leaf is sized and placed on whole device pixels.
3. **Chrome is never painted into a cell canvas** — borders, outlines,
   badges, tabs — so a scroll or a grid redraw cannot touch it.
4. **Overlays stack by declared z-order** (prompts, menus, popups,
   choosers). Nothing hides or clears another layer to make room.
5. **A layer's colours come from its own data**, never from sampling its
   neighbours.

What follows the rule in code:

- `GridPainter.level(z)` (`grid/painter.ts`): one stacking element per
  `GridBox.z` (`grid/state.ts`). Inside a level its parts stack by
  `PART_Z` — a pane's ground (out to the borders beside it), a picture
  under the grids (a pane's last picture as it leaves, `controlMotion.ts`),
  then the grids (a canvas, or a grid's scroll port holding canvas over
  ghost) — never by which element was appended last. A guard test fails
  on `prepend` or `lastElementChild` in `painter.ts`.
- The control surface's order is one table, in tmux's order
  (`control/stacking.ts` `CONTROL_Z`), as CSS custom properties on the
  surface (`--control-z-*`) and as the painter's levels: the panes and
  what is on them, a pane's modes (the chooser and its preview,
  `display-panes`), a popup (frame, grid, its cursor), a menu, then the
  prompt — tmux's status line, which no popup or menu covers — and its
  completion menu. A guard test holds the order and fails on a numeric
  z-index in the surface's CSS. A prompt raised from a popup's shell is
  drawn over the popup and typed into while the popup stays open.
- Panes and boundaries (`grid/borders.ts` `borders`, `rowBleed`; the
  painter's `placeGrounds` and `setGridReach`; the lines in
  `ControlTerminalSurface.tsx`): tmux keeps a cell between panes, and a TUI
  can only draw a `│` or `─` in it; a GUI shows two regions meeting at an
  edge (VS Code's editor groups, Zed's panes). So:
  - **Each pane's ground goes on to the line.** The border cell is split
    exactly in half, on device pixels, so panes split across and down line
    up. Each of a pane's rows goes on in the ground of its edge cell
    (`setGridReach`); its ground is the pane's default background.
  - **One hairline on the shared edge.** One element per line, over the
    panes (`CONTROL_Z.borders`), traced over the border cells (`borders`):
    lines join at a T and cross at a +, so no junction has a gap. It is
    one CSS pixel on whole device pixels, centred on the border cell; the
    active pane's (and synchronized panes') outline is that stretch of it
    recoloured and two pixels thick (dashed for the synced), so it too
    sits where the panes meet. tmux's border cells are not drawn. A zoomed
    pane has no boundary.
  - Everything from tmux's layout, never from what is drawn in the
    borders; nothing a pane scrolls or redraws touches the lines. While
    panes move each draws the lines on its own edges
    (`docs/pane-motion.md`); the shared ones are placed again at rest.
- Every grid is an opaque canvas (`alpha: false`), tmux popups and the
  chooser's preview included: their text is set as the panes' is, with
  subpixel smoothing on macOS. The scroll ghost holds a copy of an opaque
  canvas's pixels, already rasterised, so no text is set on it.
- The cursor (`grid/cursorInk.ts`): a shape over the text, never a carrier
  of it. Its element holds its ground and its _ink_, an opaque canvas of
  the grid's own cells around it painted by the grid's painter in the
  cursor's colours (`paintCursorInk`), placed on those cells inside the
  cursor and cut by its shape. What moves the text moves the ink: copy
  mode's glide (the canvas's `translateY(-off)`), a pane's motion group;
  what moves the cursor alone — its glide — is undone for the ink by the
  opposite `translate` on the same clock. Only transforms move, and at
  rest the ink is on the grid's device pixels, so the cursor's text is the
  grid's to the pixel.
- A pane's selections and its hovered link (copy mode's, and DevHub's own,
  `docs/terminal-mode.md`, "The mouse"): not a layer at all. They are
  highlights of the pane's own cells (`setMarks`, `paneGrids.ts`: the
  cell's look on the selection colour, or underlined), painted by the
  grid's painter with its text, so they are cell-aligned, crisp and move
  with whatever moves the grid; no element sits over the text.
- Positions: the hairlines' and outlines' edges and the panes' grounds are
  snapped with `Math.round(v × dpr) / dpr`, so a 2 px outline on a
  16.5 px cell at 2× is 4 device pixels, not 3 or 5. Canvases and scroll
  offsets (`grid/scrollGlide.ts`) are on whole device pixels.
- Each pane and popup has its own canvas; the ghost copies only from its
  own canvas, inside its text area.

## One stacking order

Everything DevHub draws stacks in one order, lowest first. It is declared
once per level and nothing outside the declaration picks a z:

| Tier    | What                                                                      |
| ------- | ------------------------------------------------------------------------- |
| content | the page itself (a `behind` decoration and a `raised` part stay local)    |
| sticky  | a header that sticks while what it heads scrolls                          |
| chrome  | a page's fixed furniture: a seam, a find widget, a pane's status, a panel |
| sidebar | the Sidebar, its hover-expanded card included                             |
| popover | a floating panel beside what opened it: a board node's details, a card    |
| menu    | a menu, a dropdown from a button, a completion list                       |
| sheet   | a modal: a scrim and its sheet, a picker, a picture opened large          |
| toast   | a notification, over a sheet so it is never missed                        |
| tooltip | a few words that take no click, over everything                           |

- **Inside a page** the tiers are the `--z-*` tokens in
  `shell/styles/tokens.css`, and they are the only z-indexes a stylesheet
  or a page's script sets. `shell/styles/zIndex.test.ts` fails on a number
  anywhere else (a `PART_Z`, `PORT_Z` or `CONTROL_Z` entry from a table is
  not a number in place), and on a `--z-*` that `tokens.css` does not
  define. A part that must stay over a sibling is `--z-raised`, never a
  bigger number.
- **Across pages** the tiers are the window's child views, stacked by
  `windowLayout` (`main/shell/windowLayout.ts`): the content's views, then a
  page with a popup open on it (`shell/popups.ts`), then compact mode's
  floating Sidebar, then the layers — the picker (the sheet), the toasts, the
  tooltip. A sheet drawn inside a page (a picture opened large) is the top
  of its page, so a lifted page's sheet is under the floating Sidebar; the
  picker is the window's modal. No z-index in a page can lift it over
  another view, which is why the Sidebar's hover card going under an
  Orchestrator popover was a matter of the child list, not of CSS.
- **A popover under the floating Sidebar stays open where it is.** The card
  is transient, summoned by the pointer; moving the popover would make it
  jump twice for a glance at the Sidebar. A click in the card is the
  Sidebar view's, not the board page's, so it does not close the popover
  either; the popover is seen again as the card folds away.
- **Surfaces with a scale of their own** keep it inside an element that
  isolates it (`isolation: isolate`): the control-mode terminal
  (`.control-terminal-shell`, `CONTROL_Z` above, whose `state` — connecting,
  failed — covers the dead surface whole) and Monaco (`.monaco-editor`
  inside `.devhub-editor-window`, which also isolates an extension's page
  over it). Their internal numbers never meet the page's.
